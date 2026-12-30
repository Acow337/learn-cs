(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'tcp-reliable', line: 'N', no: 8, freq: 3,
    name: '可靠传输与滑动窗口', short: '滑动窗口', en: 'Reliability, Sliding Window & Flow Control', kw: '重传 RTO SACK 快速重传 流量控制 零窗口 Nagle 延迟确认 粘包 拆包 GBN SR 糊涂窗口',
    sum: '丢了怎么补、快了怎么等、字节流为什么会「粘包」。',
    lead: 'IP 只管尽力送，丢包、乱序、重复都会发生。TCP 靠序号、确认、重传和滑动窗口，在这样的网络上造出一条「看起来绝不出错」的字节流。这一站可以亲手把包打掉，看它怎么补回来。',
    tldr: [
      '可靠性五件套：**校验和、序号、确认应答、超时重传、滑动窗口**（再加流控与拥塞控制）。',
      '累积确认：{ack=N} 表示 N 之前的全部收到，中间丢一个 ack 也没关系。',
      '超时重传看 RTO，==RTO 由 RTT 的均值和波动动态计算==；每次超时翻倍退避。',
      '快速重传：收到 **3 个重复 ACK** 就立刻补发，不等超时。',
      'SACK 告诉对方「我还收到了哪些」，让发送方只补缺的那几段。',
      '流量控制看**接收方**的缓冲区（rwnd），拥塞控制看**网络**（cwnd）；实际窗口取两者较小。',
      '窗口为 0 时发送方启动坚持定时器，定期发**窗口探测**，防止死锁。',
      'TCP 是字节流，没有消息边界，「粘包」要由应用层解决：定长、分隔符、**长度前缀**。',
      'Nagle 算法 + 延迟确认叠在一起会产生约 40 ms 延迟，低延迟场景设 {TCP_NODELAY}。',
    ],
    body: String.raw`
## 从停等到滑动窗口

最朴素的可靠传输是**停等协议**：发一个，等确认，再发下一个。RTT 是 50 ms 时一秒只能发 20 个包，1460 字节一个，速度只有 29 KB/s，千兆网络也没用。

解决办法是==不等确认就连续发==，但要限制「已发送未确认」的数量，这个上限就是**窗口**。每确认一段，窗口往前滑一格。

下面的仿真里，可以调窗口大小和丢包率，也可以==直接点击飞行中的包把它打掉==。切换三种协议，看它们补包的方式有什么不同。

@demo sliding

| | 回退 N 步（GBN） | 选择重传（SR） | 真实的 TCP |
|---|---|---|---|
| 接收方收到乱序包 | 丢弃 | 缓存 | 缓存 |
| 确认方式 | 累积确认 | 逐个确认 | 累积确认 + SACK |
| 丢一个包后重发 | 它和它**后面所有**的 | 只有它 | 只有它（开启 SACK 时） |
| 定时器 | 一个 | 每包一个 | 一个（RFC 6298） |

## 超时重传：RTO 该设多大

设短了会误判，设长了恢复慢。RTT 又一直在变，所以 TCP 用加权平均跟踪它，并把**波动**也考虑进去（RFC 6298）：

~~~text
第一次采样 R：   SRTT = R，RTTVAR = R / 2
之后每次采样：   RTTVAR = 3/4 · RTTVAR + 1/4 · |SRTT − R|
                SRTT   = 7/8 · SRTT   + 1/8 · R
                RTO    = SRTT + 4 · RTTVAR
~~~

@demo rto

- Linux 把 RTO 限制在 **200 ms 到 120 s** 之间，RFC 建议的下限是 1 秒。
- 每超时一次，RTO **翻倍**，避免火上浇油。
- **Karn 算法**：重传过的段不拿来采样，因为收到的 ACK 分不清是确认原始包还是重传包。开启时间戳选项后，ACK 里会带回发送时间，这个歧义就消失了。

## 快速重传与 SACK

等超时太慢。TCP 规定接收方每收到一个乱序段，就==立刻重复确认当前期望的序号==。发送方连续收到 3 个相同的 ACK，基本可以断定那一段丢了，马上补发。

为什么是 3 个而不是 1 个？因为网络里轻微乱序很常见，1、2 个重复 ACK 可能只是乱序，3 个是误判和延迟之间的经验折中。

只有累积确认时，发送方知道 {5} 丢了，却不知道 {6、7、8} 到没到。**SACK** 选项让接收方附上「我还收到了 6 到 8」，最多能带 3 到 4 个区间。**D-SACK** 更进一步，告诉发送方「你重复发了」，用来判断刚才的重传是不是误判。

## 流量控制：别把对方撑爆

接收方的内核有一块接收缓冲区，应用读得慢，它就会满。接收方在每个 ACK 里告诉对方==我还能收多少（rwnd）==，发送方不得超过它。拖动应用的读取速度看看。

@demo flow

两个细节最容易被追问：

- **零窗口死锁**：接收方窗口变成 0 后又腾出空间，会发一个窗口更新。这个更新要是丢了，双方就会一直互相等。所以发送方有**坚持定时器**，定期发 1 字节的探测包，逼对方回一个带最新窗口的 ACK。
- **糊涂窗口综合征**：应用每次只读几个字节，接收方就通告几个字节的窗口，结果满网都是 40 字节头带几字节数据的包。接收方的对策是窗口小于 min(MSS, 缓冲区一半) 时先通告 0；发送方的对策是 Nagle 算法。

:::deep Nagle 算法和延迟确认为什么会互相卡住
Nagle：如果还有未确认的数据，就先不发小包，攒够一个 MSS 或收到 ACK 再发。延迟确认：收到数据先不急着回 ACK，等一小会儿（Linux 通常 40 ms，最长 200 ms），看能不能搭上响应一起发。

一方在等 ACK 才肯发下一小段，另一方在等更多数据才肯回 ACK，于是白等 40 ms。典型触发方式是「写、写、读」：把请求头和请求体分两次 write。解决办法：合并成一次写（{writev}），或者设 {TCP_NODELAY} 关掉 Nagle。Redis、Nginx、gRPC、Go 标准库都默认关闭 Nagle。
:::

## 「粘包」到底是谁的问题

TCP 提供的是**字节流**，像一根水管，不记得你是分几次倒进去的。发送方写了三条消息，接收方一次 {read()} 可能拿到一条半。==这不是 TCP 的缺陷，是应用层没有定义消息边界==。

@demo sticky

| 方案 | 例子 | 优缺点 |
|---|---|---|
| 固定长度 | 早期金融报文 | 简单，浪费空间 |
| 分隔符 | HTTP/1.1 头部的 {\r\n\r\n}、Redis 协议的 {\r\n} | 可读性好；内容里出现分隔符要转义，需要逐字节扫描 |
| 长度前缀 | gRPC、Dubbo、MySQL 协议、HTTP 的 {Content-Length} | 最常用，解析快；要校验长度上限，防止恶意超大值 |

UDP 没有这个问题：每个数据报都是独立的，{recvfrom()} 一次拿到的就是对方一次发的（缓冲区太小会截断）。
`,
    myths: [
      { s: '粘包是 TCP 协议的一个 bug，需要靠关闭 Nagle 算法来解决。', v: false, w: '关掉 Nagle 只能减少发送端合并，接收端一次 read 读到多条消息依然会发生。边界必须由应用层协议定义。' },
      { s: '收到 ACK 就说明对方的应用程序已经处理了数据。', v: false, w: 'ACK 只说明数据进了对方**内核**的接收缓冲区。应用可能还没读，甚至可能马上崩溃。业务上的「处理成功」必须由应用层自己回应。' },
      { s: 'TCP 保证可靠，所以数据一旦 send() 成功返回，就一定能送达。', v: false, w: '{send()} 返回只代表数据拷进了**本机**的发送缓冲区。之后断网、对方宕机，数据都可能丢，只是 TCP 会在后续调用中告诉你出错了。' },
      { s: '收到 3 个重复 ACK，指的是连同第一个正常的一共 3 个相同 ACK。', v: false, w: '是 1 个原始的加 **3 个重复的**，一共 4 个相同的 ACK 才触发快速重传。' },
    ],
    qa: [
      { lv: 3, q: 'TCP 是怎么保证可靠传输的？', a: '- **校验和**：发现数据损坏就丢弃\n- **序号与确认**：去重、排序，知道哪些到了\n- **超时重传、快速重传**：丢了补发\n- **滑动窗口与流量控制**：不超过接收方处理能力\n- **拥塞控制**：不压垮网络\n- **连接管理**：三次握手同步序号，四次挥手保证双向数据发完', f: [
        { q: 'TCP 校验和能保证数据绝对正确吗？', a: '不能。它只是 16 位反码求和，能检测大部分错误，但交换两个 16 位字这类错误检测不到。重要数据要在应用层做 CRC32、MD5 或签名。TLS 自带完整性校验。' },
        { q: '超时重传和快速重传分别在什么情况下触发？', a: '超时重传：RTO 到了还没收到确认，通常是连续丢包或窗口太小，后面没有足够的包触发重复 ACK。快速重传：收到 3 个重复 ACK，说明后续包还能到，网络没有完全瘫痪。' },
        { q: '如果丢的是最后一个包，怎么办？', a: '后面没有包了，不会产生重复 ACK，只能等 RTO，这叫**尾部丢包**。Linux 用 TLP（尾部丢包探测）：约 2 个 RTT 没收到确认就主动重发最后一段，诱发 SACK。RACK 算法用时间而不是个数判断丢包，进一步改善了这个问题。' },
      ] },
      { lv: 3, q: '滑动窗口是什么？和流量控制什么关系？', a: '滑动窗口规定了「不等确认最多能发多少」。发送方的字节分四类：已确认、已发未确认、可发未发、不可发，中间两类就是窗口。收到确认后左边界右移，窗口向前滑。\n\n流量控制就是接收方通过首部的窗口字段动态告诉发送方窗口大小，让发送速度匹配接收能力。', f: [
        { q: '窗口字段只有 16 位，最大 64KB，不够用怎么办？', a: '握手时协商**窗口缩放**选项，实际窗口 = 字段值 × 2^缩放因子，最多左移 14 位，到 1 GB。高带宽长距离链路必须开：1 Gbps × 100 ms 的带宽时延积是 12.5 MB。' },
        { q: '窗口变成 0 之后怎么恢复？', a: '接收方腾出空间后主动发窗口更新；同时发送方的坚持定时器会周期性发窗口探测，防止更新报文丢失造成死锁。' },
      ] },
      { lv: 3, q: '什么是粘包和拆包？怎么解决？', a: 'TCP 是面向字节流的，不保留消息边界。多条小消息可能被一次读出（粘包），一条大消息可能要读多次（拆包）。原因包括 Nagle 合并、MSS 分段、接收方读取不及时。\n\n解决要靠应用层定义边界：定长、分隔符、长度前缀。实际开发用 Netty 的 {LengthFieldBasedFrameDecoder} 这类现成的解码器。', f: [
        { q: 'UDP 会粘包吗？', a: '不会。UDP 保留报文边界，一次发送对应一次接收。但缓冲区不够时多余部分会被截断丢弃，而且可能乱序和丢失。' },
        { q: '用长度前缀方案时要注意什么？', a: '约定字节序（网络序是大端）；校验长度上限，防止对方发来一个超大长度让你分配几个 GB 内存；要处理「连长度字段都只收到一半」的情况，所以必须有缓冲区累积。' },
      ] },
      { lv: 2, q: '为什么 TCP 的 RTO 不用固定值？', a: '网络 RTT 变化很大，局域网不到 1 ms，跨洋 200 ms 以上，而且会随拥塞波动。固定值要么误重传加剧拥塞，要么恢复太慢。TCP 持续采样 RTT，用平滑均值加 4 倍波动作为 RTO。', f: [
        { q: '为什么要加 4 倍的 RTTVAR？', a: '均值只能反映平均水平，波动大时很多正常包会晚于均值到达。加上偏差的倍数，能把绝大多数正常延迟包含进来，减少误判。' },
      ] },
      { lv: 2, q: 'Nagle 算法是什么？什么时候要关掉？', a: '有未确认数据时，先攒着小包，等凑够 MSS 或收到 ACK 再发，减少网络上的小包。对交互延迟敏感的场景（SSH、游戏、RPC、数据库协议）应设 {TCP_NODELAY} 关闭它。', f: [
        { q: 'TCP_NODELAY 和 TCP_CORK 有什么区别？', a: '前者是「立刻发，别攒」。后者相反，是「塞住瓶口，攒满 MSS 再发，最多等 200 ms」，用于先写响应头再 {sendfile} 正文的场景，让头和正文合在一个包里。Nginx 的 {tcp_nopush} 就是它。' },
      ] },
    ],
    refs: [['RFC 6298：计算 RTO', 'https://www.rfc-editor.org/rfc/rfc6298'], ['RFC 2018：SACK', 'https://www.rfc-editor.org/rfc/rfc2018'], ['RFC 8985：RACK-TLP', 'https://www.rfc-editor.org/rfc/rfc8985'], ['RFC 896：Nagle 算法', 'https://www.rfc-editor.org/rfc/rfc896']],
  });

  /* ---------- 滑动窗口仿真 ---------- */
  const CW = 40, NC = 21, YS = 92, YR = 330;
  CS.demo('sliding', {
    type: 'sim', title: '滑动窗口：点击飞行中的包把它打掉', size: [920, 430],
    stats: [{ key: 'ack', label: '已确认', tone: 'green' }, { key: 'sent', label: '发送总数', tone: 'blue' }, { key: 're', label: '其中重传', tone: 'red' }, { key: 'eff', label: '有效率' }, { key: 'spd', label: '每秒确认' }],
    controls: [
      { type: 'seg', key: 'm', label: '协议', choices: [['TCP', 'TCP（SACK）'], ['GBN', '回退 N 步'], ['SW', '停等']], reset: true },
      { type: 'range', key: 'w', label: '窗口', min: 1, max: 10, value: 6 },
      { type: 'range', key: 'loss', label: '丢包率', min: 0, max: 30, step: 5, value: 0, fmt: x => x + '%' },
      { type: 'button', label: '打掉下一个包', tone: 'red', act: s => { s.d.kill = 1; } },
    ],
    intro: '上面是发送方的字节流，下面是接收方。黄框是发送窗口。蓝 = 在途，绿 = 已确认，橙 = 收到但乱序。',
    init(s, v, api) {
      const d = (s.d = { base: 1, next: 1, rcv: 1, buf: new Set(), sk: new Set(), fl: [], view: 1, st: 0, timer: 0, dup: 0, last: 0, ack: 0, sent: 0, re: 0, t: 0, hist: [], q: [] });
      s.text(24, 34, '发送方', { size: 15, weight: 700, anchor: 'start' }); s.text(24, 392, '接收方', { size: 15, weight: 700, anchor: 'start' });
      d.top = s.cells(0, YS - 17, Array(NC + 2).fill(''), { w: CW - 5, gap: 5, h: 34, mono: true, size: 13 });
      d.bot = s.cells(0, YR - 17, Array(NC + 2).fill(''), { w: CW - 5, gap: 5, h: 34, mono: true, size: 13 });
      s.n.win = s.group(0, YS, { layer: 'front' }).tone('yellow'); d.wr = CS.S('rect', { x: 0, y: -25, height: 50, width: 100, rx: 7, fill: 'none', class: 'ln', 'stroke-width': 3.5 }, s.n.win.el); s.n.win.el.style.pointerEvents = 'none';
      s.n.wl = s.text(0, YS - 38, '发送窗口', { size: 13, weight: 700, tone: 'yellow' });
      s.n.msg = s.text(460, 212, '', { size: 15, weight: 700, cls: 'halo' });
      s.n.exp = s.text(0, YR + 34, '期望收到', { size: 12.5, weight: 600, tone: 'orange' });
      s.say = (t, tone) => { s.n.msg.label(t).tone(tone); d.mt = 1.9; };
      const xOf = q => 24 + (q - d.view) * CW + (CW - 5) / 2; s.xOf = xOf;
      s.tx = (q, re) => {
        d.sent++; if (re) d.re++;
        const lost = d.kill || Math.random() * 100 < v.loss; d.kill = 0;
        const n = s.packet(xOf(q), YS + 26, String(q), { tone: re ? 'purple' : 'blue', w: 32, size: 13, mono: true });
        const f = { n, q, t: 0, up: false, lost: lost ? CS.rnd(0.3, 0.75) : 0 };
        n.el.classList.add('click'); n.el.addEventListener('pointerdown', () => { if (!f.dead) f.lost = Math.max(0.01, f.t / 1.15); });
        d.fl.push(f);
      };
      s.txAck = a => { const n = s.packet(xOf(a.q), YR - 26, a.sel ? 'ack ' + a.n : 'ack ' + a.n, { tone: 'green', size: 12, mono: true }); d.fl.push({ n, q: a.q, a: a.n, t: 0, up: true, lost: 0 }); };
    },
    tick(s, dt, v, api) {
      const d = s.d, m = v.m, W = m === 'SW' ? 1 : v.w, RTO = 3.4;
      d.t += dt; d.st += dt;
      /* 发送：先补发队列，再发新包 */
      if (d.st > 0.24) {
        if (d.q.length) { const q = d.q.shift(); if (q >= d.base) { s.tx(q, true); d.st = 0; } }
        else if (d.next < d.base + W) { if (d.next === d.base) d.timer = 0; s.tx(d.next, false); d.next++; d.st = 0; }
      }
      /* 定时器 */
      if (d.next > d.base) { d.timer += dt; if (d.timer > RTO) { d.timer = 0; d.dup = 0; if (m === 'GBN') { d.q = []; for (let i = d.base; i < d.next; i++) d.q.push(i); s.say('超时：从 ' + d.base + ' 开始，窗口内全部重发', 'red'); } else { d.q = [d.base]; s.say('超时：重发 ' + d.base, 'red'); } } } else d.timer = 0;
      /* 飞行 */
      for (const f of [...d.fl]) {
        f.t += dt; const p = f.t / 1.15, y = f.up ? YR - 26 - (YR - YS - 52) * p : YS + 26 + (YR - YS - 52) * p;
        if (f.lost && p >= f.lost) { d.fl.splice(d.fl.indexOf(f), 1); f.dead = 1; f.n.tone('red'); const c = s.cross(f.n.x, f.n.y); f.n.out(300); c.hide(700).then(() => c.remove()); continue; }
        if (p >= 1) {
          d.fl.splice(d.fl.indexOf(f), 1); f.n.remove();
          if (!f.up) {
            if (f.q === d.rcv) { d.rcv++; while (d.buf.has(d.rcv)) { d.buf.delete(d.rcv); d.rcv++; } }
            else if (f.q > d.rcv && m === 'TCP') d.buf.add(f.q);
            else if (f.q > d.rcv && m === 'GBN') s.say('接收方丢弃乱序的 ' + f.q + '，重复确认 ' + d.rcv, 'orange');
            s.txAck({ q: f.q, n: d.rcv });
          } else {
            if (m === 'TCP') d.sk = new Set(d.buf);
            if (f.a > d.base) { d.ack += f.a - d.base; d.hist.push([d.t, f.a - d.base]); d.base = f.a; d.dup = 0; d.timer = 0; if (d.next < d.base) d.next = d.base; }
            else if (f.a === d.base && d.next > d.base) { d.dup++; if (d.dup === 3 && m !== 'SW') { if (m === 'TCP') { d.q = [d.base]; s.say('3 个重复 ACK：快速重传 ' + d.base, 'purple'); d.timer = 0; } } }
          }
          continue;
        }
        f.n.set({ x: s.xOf(f.q), y });
      }
      /* 画面 */
      d.view += (Math.max(1, d.base - 4) - d.view) * Math.min(1, dt * 5);
      const i0 = Math.floor(d.view), infl = new Set(d.fl.filter(f => !f.up).map(f => f.q));
      d.top.forEach((c, i) => { const q = i0 + i; c.set({ x: s.xOf(q), o: s.xOf(q) < 8 || s.xOf(q) > 908 ? 0 : 1 }); if (c._q !== q) { c._q = q; c.label(String(q)); } const t = q < d.base ? 'green' : d.sk.has(q) ? 'green' : q < d.next ? 'blue' : q < d.base + W ? null : 'gray'; if (c._t !== t) { c._t = t; c.tone(t); } });
      d.bot.forEach((c, i) => { const q = i0 + i; c.set({ x: s.xOf(q), o: s.xOf(q) < 8 || s.xOf(q) > 908 ? 0 : 1 }); if (c._q !== q) { c._q = q; c.label(String(q)); } const t = q < d.rcv ? 'green' : d.buf.has(q) ? 'orange' : q === d.rcv ? 'yellow' : 'gray'; if (c._t !== t) { c._t = t; c.tone(t); } });
      s.n.win.set({ x: s.xOf(d.base) - CW / 2 }); d.wr.setAttribute('width', W * CW); s.n.wl.set({ x: s.xOf(d.base) - CW / 2 + W * CW / 2 }); s.n.exp.set({ x: s.xOf(d.rcv) });
      if (d.mt > 0 && (d.mt -= dt) <= 0) s.n.msg.label('');
      while (d.hist.length && d.t - d.hist[0][0] > 6) d.hist.shift();
      api.stat('ack', d.ack); api.stat('sent', d.sent); api.stat('re', d.re); api.stat('eff', d.sent ? Math.round(d.ack / d.sent * 100) + '%' : '–'); api.stat('spd', (d.hist.reduce((a, b) => a + b[1], 0) / Math.min(6, Math.max(1, d.t))).toFixed(1));
      const tip = m === 'SW' ? '停等协议大部分时间都在等。看右下角「每秒确认」，再切回 TCP 对比。' : m === 'GBN' ? '丢一个包后，后面到达的都被扔掉，超时后整窗重发。看「其中重传」涨得多快。' : W === 1 ? '窗口为 1 时就退化成了停等协议。' : '收到的乱序包变成橙色先存着；补上缺口后，确认号一下子跳过它们。';
      if (tip !== d.tip) { d.tip = tip; api.log(tip); }
    },
  });

  /* ---------- RTO ---------- */
  CS.demo('rto', {
    type: 'sim', title: 'RTO 如何跟着 RTT 变化', size: [920, 330], auto: true,
    stats: [{ key: 'r', label: '本次 RTT', tone: 'blue' }, { key: 's', label: 'SRTT', tone: 'green' }, { key: 'v', label: 'RTTVAR' }, { key: 'o', label: 'RTO', tone: 'red' }, { key: 'bad', label: '误判超时' }],
    controls: [{ type: 'range', key: 'base', label: '基础 RTT', min: 20, max: 300, step: 10, value: 150, fmt: x => x + ' ms' }, { type: 'range', key: 'jit', label: '抖动', min: 0, max: 150, step: 10, value: 40, fmt: x => '±' + x + ' ms' }, { type: 'button', label: '突然变慢一次', tone: 'red', act: s => { s.d.spike = 1; } }],
    intro: '蓝点是每次测到的 RTT，绿线是平滑后的 SRTT，红线是超时时间 RTO。',
    init(s, v) {
      s.d = { t: 0, n: 0, k: 0, bad: 0, S: null, V: 0 };
      s.d.p = s.plot(60, 34, 830, 236, { xmax: 80, ymax: 720, yt: [0, 200, 400, 600], yu: '', yl: '毫秒', xl: '最近 80 次采样' });
      s.d.p.line('s', 'green'); s.d.p.line('o', 'red'); s.d.dots = s.group(60, 34); s.d.all = [];
    },
    tick(s, dt, v, api) {
      const d = s.d, p = d.p; d.k += dt; if (d.k < 0.16) return; d.k = 0; d.n++;
      let R = Math.max(5, v.base + CS.rnd(-v.jit, v.jit)); if (d.spike) { R += 420; d.spike = 0; }
      const old = d.o; if (old && R > old) d.bad++;
      if (d.S == null) { d.S = R; d.V = R / 2; } else { d.V = 0.75 * d.V + 0.25 * Math.abs(d.S - R); d.S = 0.875 * d.S + 0.125 * R; }
      d.o = Math.max(200, d.S + 4 * d.V);
      d.all.push([R, d.S, d.o, old && R > old]); if (d.all.length > 80) d.all.shift();
      p.L.s.pts = d.all.map((a, i) => [i, a[1]]); p.L.o.pts = d.all.map((a, i) => [i, a[2]]); p.draw('s'); p.draw('o');
      d.dots.el.textContent = ''; d.all.forEach((a, i) => CS.S('circle', { cx: p.X(i), cy: p.Y(Math.min(712, a[0])), r: a[3] ? 5 : 3, fill: a[3] ? 'var(--red-e)' : 'var(--blue-e)' }, d.dots.el));
      api.stat('r', Math.round(R)); api.stat('s', Math.round(d.S)); api.stat('v', Math.round(d.V)); api.stat('o', Math.round(d.o)); api.stat('bad', d.bad);
      const m = d.o <= 200.5 ? 'RTO 贴着 200 ms 的下限（Linux 的 {TCP_RTO_MIN}）。局域网里真实 RTT 不到 1 ms，丢一个尾包却要白等 200 ms，这就是内网服务偶发 200 ms 毛刺的来源。' : v.jit > 80 ? '抖动大时，RTTVAR 变大，RTO 自动留出更多余量，避免误判。' : 'RTT 稳定时，RTO 会逐渐贴近 SRTT。点一下「突然变慢」，看它怎么反应、又花多久恢复。';
      if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- 流量控制 ---------- */
  CS.demo('flow', {
    type: 'sim', title: '流量控制：接收缓冲区与 rwnd', size: [920, 390],
    stats: [{ key: 'rw', label: '通告窗口 rwnd', tone: 'yellow' }, { key: 'buf', label: '缓冲区占用' }, { key: 'spd', label: '发送状态' }, { key: 'pr', label: '窗口探测次数', tone: 'purple' }],
    controls: [{ type: 'range', key: 'read', label: '应用读取速度', min: 0, max: 8, step: 0.5, value: 6, fmt: x => x + ' KB/s' }, { type: 'range', key: 'send', label: '发送方想发的速度', min: 1, max: 8, step: 0.5, value: 5, fmt: x => x + ' KB/s' }],
    intro: '接收缓冲区共 12 KB。把应用读取速度拉到 0，看窗口怎么一路缩到 0。',
    init(s, v) {
      const d = (s.d = { buf: 0, adv: 12, infl: 0, st: 0, rd: 0, pk: 0, pt: 0, closed: false, hist: [], ht: 0 });
      s.n.a = s.host(70, 104, 'laptop', { label: '发送方', tone: 'blue' }); s.panel(560, 40, 212, 150, '接收缓冲区 12 KB'); s.n.app = s.host(850, 110, 'service', { label: '应用', sub: 'read()', tone: 'orange' });
      d.c = s.cells(576, 72, Array(12).fill(''), { w: 26, h: 46, gap: 4 }); d.c.forEach((c, i) => c.set({ x: 589 + (i % 6) * 30.5, y: 94 + Math.floor(i / 6) * 52 }));
      s.line(130, 88, 552, 88, { tone: 'blue', lw: 1.5, dash: true }); s.line(130, 126, 552, 126, { tone: 'green', lw: 1.5, dash: true });
      s.n.st = s.text(336, 170, '', { size: 14.5, weight: 700 });
      d.p = s.plot(84, 244, 780, 110, { xmax: 120, ymax: 12, yt: [0, 6, 12], yl: '通告窗口 rwnd（KB）随时间变化' }); d.p.line('w', 'yellow', { lw: 3 });
    },
    tick(s, dt, v, api) {
      const d = s.d;
      /* 应用读取 */
      d.rd += v.read * dt; while (d.rd >= 1) { d.rd--; if (d.buf > 0) { d.buf--; s.fly([776, 110], s.n.app, { label: '', w: 14, h: 14, tone: 'orange', ms: 300 }); } }
      const free = 12 - d.buf, wnd = d.closed ? (free >= 6 ? free : 0) : free; /* 避免糊涂窗口：至少空出一半才重新打开 */
      if (!d.closed && free === 0) { d.closed = true; s.ackFly('win=0', 'red'); d.adv = 0; }
      else if (d.closed && free >= 6) { d.closed = false; d.adv = free; s.ackFly('窗口更新 win=' + free + 'K', 'green'); }
      /* 发送 */
      d.st += v.send * dt;
      if (d.adv - d.infl > 0 && !d.closed) { d.pt = 0; if (d.st >= 1) { d.st = 0; d.infl++; s.fly([130, 88], [552, 88], { label: '1K', tone: 'blue', ms: 700, size: 12, ease: CS.EASE.lin }).then(() => { d.infl--; d.buf = Math.min(12, d.buf + 1); d.adv = 12 - d.buf; if (d.buf < 12) s.ackFly('win=' + (12 - d.buf) + 'K', 'green'); }); } }
      else { d.st = Math.min(d.st, 1); if (d.closed) { d.pt += dt; if (d.pt > 2.2) { d.pt = 0; d.pk++; s.fly([130, 88], [552, 88], { label: '探测 1B', tone: 'purple', ms: 700, size: 12 }).then(() => { if (d.closed) s.ackFly('win=0', 'red'); }); } } }
      d.c.forEach((c, i) => c.tone(i < d.buf ? 'blue' : null));
      s.n.st.label(d.closed ? '窗口为 0，停止发送，定期探测' : '正在发送').tone(d.closed ? 'red' : 'blue');
      d.ht += dt; if (d.ht > 0.15) { d.ht = 0; d.hist.push(d.closed ? 0 : 12 - d.buf); if (d.hist.length > 120) d.hist.shift(); d.p.L.w.pts = d.hist.map((h, i) => [i, h]); d.p.draw('w'); }
      api.stat('rw', (d.closed ? 0 : 12 - d.buf) + ' KB'); api.stat('buf', d.buf + ' / 12 KB'); api.stat('spd', d.closed ? '暂停' : '发送中'); api.stat('pr', d.pk);
      const m = v.read === 0 ? '应用完全不读。缓冲区填满后窗口变 0，发送方停下，只发 1 字节的**窗口探测**。线上表现为：抓包看到 {[TCP ZeroWindow]}，问题在接收端应用太慢，不在网络。' : v.read < v.send ? '应用读得比收得慢，窗口逐渐缩小，最终由接收方的速度决定整体速度，这就是**反压**。注意窗口关上后，要等空出一半才重新打开，避免一点一点地开。' : '应用读得够快，缓冲区基本是空的，窗口一直很大。';
      if (m !== d.m) { d.m = m; api.log(m); }
    },
  });
  /* 供上面两处共用的 ACK 动画 */
  CS.Scene.prototype.ackFly = function (label, tone) { return this.fly([552, 126], [160, 126], { label, tone, ms: 700, size: 12, ease: CS.EASE.lin }); };

  /* ---------- 粘包 ---------- */
  const MS = [['H', 'E', 'L', 'L', 'O'], ['G', 'O'], ['B', 'Y', 'E', '!']], TN = ['blue', 'green', 'orange'];
  const FR = {
    raw: { cells: () => MS.flatMap((m, i) => m.map(c => [c, TN[i]])), cut: [7, 11], res: ['HELLOGO', 'BYE!'], ok: false },
    fix: { cells: () => MS.flatMap((m, i) => [...m, ...Array(5 - m.length).fill('·')].map(c => [c, c === '·' ? 'gray' : TN[i]])), cut: [7, 15], parse: '每 5 个字节切一刀，去掉补位' },
    sep: { cells: () => MS.flatMap((m, i) => [...m, '\\n'].map(c => [c, c === '\\n' ? 'purple' : TN[i]])), cut: [7, 14], parse: '扫描到换行符就切一刀' },
    len: { cells: () => MS.flatMap((m, i) => [String(m.length), ...m].map((c, k) => [c, k === 0 ? 'purple' : TN[i]])), cut: [7, 14], parse: '先读长度，再读这么多字节' },
  };
  CS.demo('sticky', {
    title: '字节流没有边界：三条消息怎么分开', size: [920, 430],
    options: [{ key: 'm', label: '方案', choices: [['raw', '不处理'], ['fix', '固定长度'], ['sep', '分隔符'], ['len', '长度前缀']] }],
    intro: '发送方调用了三次 write，内容是 HELLO、GO、BYE!。看接收方 read 到什么。',
    setup(s, o) {
      s.text(24, 34, '发送方：3 次 write()', { size: 14.5, weight: 700, anchor: 'start' }); s.text(24, 160, 'TCP 眼里：一串连续的字节', { size: 14.5, weight: 700, anchor: 'start' }); s.text(24, 284, '接收方：2 次 read()', { size: 14.5, weight: 700, anchor: 'start' });
      const f = FR[o.m], cs = f.cells(); s.d.cs = cs; const w = 40, x0 = 460 - (cs.length * w) / 2; s.d.x0 = x0; s.d.w = w;
      s.d.cells = []; let k = 0, gi = 0, gx = 60;
      const lens = MS.map((m, i) => o.m === 'raw' ? m.length : o.m === 'fix' ? 5 : m.length + 1);
      lens.forEach((L, i) => { for (let j = 0; j < L; j++) { const [c, t] = cs[k++]; const n = s.box(gx + j * 40 + 18, 78, 36, 36, { label: c, tone: t, mono: true, size: 15, r: 4 }); s.d.cells.push(n); } gx += L * 40 + 60; gi++; });
    },
    steps: o => {
      const f = FR[o.m];
      const a = [
        { t: o.m === 'raw' ? '应用写了三次' : '写之前先加上边界信息', d: { raw: '应用觉得自己发了三条独立的消息。', fix: '约定每条 5 字节，不够就补位。简单，但短消息浪费空间，长消息又装不下。', sep: '每条末尾加一个换行符。内容里如果本来就有换行，就要转义。', len: '每条前面加上长度。真实协议里通常是 4 字节大端整数，这里用一个格子表示。' }[o.m], async run(s) { for (const n of s.d.cells) { if (!s.instant) n.pulse(1, 1.12); await s.wait(40); } } },
        { t: '进入发送缓冲区，边界消失', d: 'TCP 只看到连续的字节，会按 MSS、窗口、Nagle 算法自行决定怎么切成段，和你 write 了几次无关。', async run(s) { await Promise.all(s.d.cells.map((n, i) => n.to({ x: s.d.x0 + i * s.d.w + 20, y: 204 }, 600))); } },
        { t: '接收方两次 read，切在任意位置', d: '一次 {read()} 返回多少字节，取决于当时缓冲区里有多少、你给了多大的数组。' + (o.m === 'raw' ? '第一次读到了 HELLO 和 GO **粘在一起**。' : '虽然还是会切在中间，但边界信息跟着一起到了。'), async run(s) { let x = 60, p = 0; const cuts = [f.cut[0], s.d.cells.length]; const ps = []; for (let r = 0; r < 2; r++) { for (let i = p; i < cuts[r]; i++) ps.push(s.d.cells[i].to({ x: x + (i - p) * 38 + 18, y: 326 }, 600)); x += (cuts[r] - p) * 38 + 50; p = cuts[r]; } await Promise.all(ps); } },
      ];
      if (o.m === 'raw') a.push({ t: '应用分不清了', d: '第一次读到 {HELLOGO}，它是一条还是两条？==TCP 没有做错任何事==，是应用层缺少约定。切到其他三种方案看看怎么解决。', async run(s) { const q = s.text(460, 394, '「HELLOGO」和「BYE!」：应该是几条消息？', { size: 16, weight: 700, tone: 'red' }); await q.pop(); } });
      else a.push({ t: '应用按约定还原出三条消息', d: '接收方自己维护一个缓冲区，把每次读到的字节追加进去，**凑够一条完整的就取出一条**，不够就继续等。规则：' + f.parse + '。', async run(s) { const ps = []; let k = 0, x = 90; const lens = MS.map((m) => (o.m === 'fix' ? 5 : m.length + 1)); lens.forEach(L => { for (let j = 0; j < L; j++) ps.push(s.d.cells[k++].to({ x: x + j * 38 + 18, y: 390 }, 600)); x += L * 38 + 60; }); await Promise.all(ps); s.check(x - 14, 390); } });
      return a;
    },
  });
})();
