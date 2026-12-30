(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'http-evolution', line: 'N', no: 13, freq: 3,
    name: 'HTTP/1.1 → 2 → 3', short: 'HTTP/2 与 3', en: 'The Evolution of HTTP', kw: '多路复用 队头阻塞 HPACK QPACK 二进制分帧 流 帧 服务端推送 ALPN Alt-Svc 管线化 pipelining gRPC',
    sum: '每一代都在解决上一代的队头阻塞，只是阻塞的位置越来越深。',
    lead: 'HTTP 的语义二十多年几乎没变，变的是**怎么把它搬过去**。抓住一条主线就能记住三代的区别：==队头阻塞从应用层挪到了传输层，最后在传输层也被解决掉==。',
    tldr: [
      'HTTP/1.0 每个请求一条连接；1.1 默认**长连接**，但一条连接同一时刻只能处理一个请求。',
      '浏览器对同一域名开 **6 条**连接来绕过 1.1 的限制。',
      'HTTP/2：**二进制分帧 + 多路复用 + 头部压缩（HPACK）**，一个域名只用一条连接。',
      'HTTP/2 消除了应用层队头阻塞，但==TCP 丢一个包，所有流一起等==。',
      'HTTP/3：跑在 **QUIC（UDP）** 上，流之间互不影响，握手更快，支持连接迁移。',
      '头部压缩：静态表 + 动态表 + 霍夫曼编码，重复的头第二次只要 **1 字节**。',
      '版本协商：HTTP/2 靠 TLS 的 **ALPN**，HTTP/3 靠 **Alt-Svc** 头或 DNS 的 HTTPS 记录。',
    ],
    body: String.raw`
## 同一个页面，三种协议赛跑

一个页面有 48 个小文件要加载。注意看三个现象：1.1 每条连接**一次只能取一个文件**；2 所有文件**齐头并进**；一旦有丢包，2 会整体停顿，而 3 只停受影响的文件。先用默认参数看完，再把丢包率拉到 3% 以上；拉到 10% 时，HTTP/2 甚至可能输给 1.1。

@demo h-mux

## HTTP/1.1：长连接还不够

1.0 时代每个资源都要握手一次。1.1 让连接默认保持，可以复用，但有一个根本限制：响应必须按请求的顺序返回，==前一个没回完，后一个只能等==，这是**应用层的队头阻塞**。

- **管线化（pipelining）** 允许不等响应就连发多个请求，但响应还是要按顺序返回，第一个慢了照样堵住后面，加上很多代理支持有 bug，浏览器全都默认关闭了它。
- 于是浏览器采取笨办法：同一个域名开 6 条 TCP 连接并行。每条都要握手、慢启动，还互相抢带宽。
- 前端也被迫发明了一堆技巧：雪碧图、合并 JS、域名分片。

## HTTP/2：把消息切碎，混在一起发

核心是在 HTTP 语义和 TCP 之间加了一层**二进制分帧**。

@demo h2-frames

| 概念 | 含义 |
|---|---|
| 连接 | 一条 TCP 连接，承载所有流 |
| 流（Stream） | 一对请求和响应，有唯一编号。客户端发起的用奇数，服务端用偶数 |
| 帧（Frame） | 最小单位，9 字节的头里带着流编号、类型、长度 |

其他能力：

- **流量控制**：每条流和整个连接各有一个窗口，防止一个大文件占满对方内存。初始只有 64 KB，==高带宽长距离下要调大==，否则 HTTP/2 反而跑不快。
- **优先级**：最初的依赖树方案太复杂，已被废弃，改用 {Priority} 头（RFC 9218）。
- **服务端推送**：设想很好，实际上服务器不知道浏览器有没有缓存，经常白推。Chrome 106 起移除，用 {103 Early Hints} 代替。

### 头部压缩：HPACK

每个请求都要带几百上千字节的 Cookie、User-Agent，而且几乎一模一样。HTTP/2 让两端各维护一张表，发过的头以后只发编号。

@demo hpack

:::deep 为什么不直接用 gzip 压缩头部
早期的 SPDY 用过，结果出现了 **CRIME 攻击**：攻击者往请求里塞猜测内容，观察压缩后的长度有没有变短，就能一个字符一个字符地猜出 Cookie。HPACK 只做整条匹配，不做部分匹配，堵住了这条路；敏感头还可以标记为「永不索引」。
:::

## HTTP/3：换掉底下的 TCP

HTTP/2 把所有鸡蛋放在一条 TCP 连接里。丢包率低时很快，但丢包率高时，==一个包丢失会让所有流一起等重传==，甚至不如 1.1 的 6 条连接，因为后者丢一个包只影响六分之一。

HTTP/3 改用 [QUIC](#udp-quic)，流的概念下沉到传输层，丢包只影响对应的流。头部压缩也从 HPACK 换成了 **QPACK**：HPACK 依赖两端严格按顺序更新动态表，在 QUIC 的乱序环境里会重新引入队头阻塞。

| | HTTP/1.1 | HTTP/2 | HTTP/3 |
|---|---|---|---|
| 格式 | 文本 | 二进制帧 | 二进制帧 |
| 传输层 | TCP | TCP | QUIC（UDP） |
| 并发方式 | 多条连接 | 一条连接多个流 | 一条连接多个流 |
| 应用层队头阻塞 | 有 | 无 | 无 |
| 传输层队头阻塞 | 有（仅影响该连接） | **有（影响所有流）** | 无 |
| 头部压缩 | 无 | HPACK | QPACK |
| 首次握手（含 TLS 1.3） | 2 RTT | 2 RTT | 1 RTT |
| 加密 | 可选 | 浏览器强制要求 | 协议强制 |

## 浏览器怎么知道该用哪个版本

- **HTTP/2**：TLS 握手时用 ALPN 扩展带上自己支持的列表 {h2, http/1.1}，服务器选一个。不多花 RTT。
- **HTTP/3**：第一次先用 HTTP/2 连，响应头里有 {Alt-Svc: h3=":443"}，下次就改用 QUIC。或者 DNS 的 HTTPS 记录里直接写明支持 h3，第一次就能用上。
- 浏览器会让 QUIC 和 TCP 赛跑，UDP 被防火墙拦住时自动退回 HTTP/2。

:::case 上了 HTTP/2 之后，哪些老优化该删掉
**域名分片**：会拆散成多条连接，头部压缩和优先级都失效。**合并成一个大 JS**：改一行就让整个文件缓存失效，适度拆分更好。**内联小图片**：无法单独缓存。

还有一条容易忽略：==浏览器到网关是 HTTP/2，不代表网关到后端也是==。Nginx 在 1.29.7（2026 年 3 月）之前，到后端默认是 HTTP/1.0 短连接，每个请求都重新握手，要手动配 {proxy_http_version 1.1}、清空 {Connection} 头并设置 {keepalive}；之后的版本默认就是 HTTP/1.1 长连接。
:::
`,
    myths: [
      { s: 'HTTP/2 彻底解决了队头阻塞问题。', v: false, w: '只解决了应用层的。底下的 TCP 仍要求字节有序，丢一个包，后面所有流的数据都卡在内核里。' },
      { s: 'HTTP/2 的多路复用和 HTTP/1.1 的管线化是一回事。', v: false, w: '管线化只是请求可以连发，响应仍要**按顺序完整返回**。多路复用是帧级别的交错，响应可以任意顺序、分段地返回。' },
      { s: 'HTTP/2 协议规定必须使用 HTTPS。', v: false, w: '规范允许明文（h2c），gRPC 在内网就常这样用。但主流浏览器都只在 TLS 上支持 HTTP/2，所以对网站来说等于必须。' },
    ],
    qa: [
      { lv: 3, q: 'HTTP/1.1、HTTP/2、HTTP/3 有什么区别？', a: '- **1.1**：文本协议，长连接，一条连接串行处理请求，浏览器靠开 6 条连接并发\n- **2**：二进制分帧，一条 TCP 连接上多路复用，HPACK 压缩头部，解决应用层队头阻塞，但仍有 TCP 层队头阻塞\n- **3**：基于 QUIC，流在传输层就相互独立，彻底解决流间队头阻塞；握手 1-RTT 或 0-RTT；支持连接迁移', f: [
        { q: '什么情况下 HTTP/2 反而比 HTTP/1.1 慢？', a: '丢包率高的弱网：HTTP/2 只有一条连接，一次丢包让所有流停顿，拥塞窗口也整体下降；1.1 的 6 条连接只有一条受影响。另外单个大文件下载时多路复用没有优势，流控窗口没调好还会更慢。' },
        { q: 'HTTP/3 这么好，为什么没有全面替代？', a: 'UDP 在部分网络被限速或封锁；用户态协议栈 CPU 开销更高；运维工具、负载均衡、防火墙的支持需要时间；内网低延迟低丢包，收益很小。所以常见做法是边缘用 HTTP/3，内部仍用 HTTP/2 或 1.1。' },
      ] },
      { lv: 3, q: 'HTTP/2 的多路复用是怎么实现的？', a: '把每个请求和响应拆成多个**帧**，每个帧头带有**流编号**。不同流的帧可以交错放进同一条 TCP 连接，接收方按编号重新组装。这样一条连接就能并行多个请求，互不等待。', f: [
        { q: '一条连接能同时开多少个流？', a: '由 {SETTINGS_MAX_CONCURRENT_STREAMS} 协商，常见默认 100 或 128（Nginx 是 128）。流编号是 31 位，用完就得新建连接。' },
        { q: '听说过 HTTP/2 快速重置攻击吗？', a: '2023 年曝光（CVE-2023-44487）。攻击者不停地打开流又立刻发 {RST_STREAM} 取消，流被取消后不计入并发上限，服务器却已经开始处理请求，用很小的代价耗尽后端。修复办法是统计单连接的重置频率，超限就断开。' },
      ] },
      { lv: 2, q: 'HPACK 是怎么压缩头部的？', a: '- **静态表**：61 个常见头部，比如 {:method: GET} 编号是 2，只占 1 字节\n- **动态表**：连接内首次出现的头加入表中，后续只发编号\n- **霍夫曼编码**：没法用编号的字符串按字符频率压缩', f: [
        { q: 'HTTP/3 为什么不能直接用 HPACK？', a: 'HPACK 要求两端的动态表严格同步，依赖 TCP 的有序交付。QUIC 的流之间没有先后保证，某个头块引用了还没到达的表项就得等，又变成队头阻塞。QPACK 用单独的流传递表更新，并允许编码方选择只引用已被确认的表项。' },
      ] },
      { lv: 2, q: 'gRPC 为什么选择 HTTP/2？', a: '多路复用让一条连接承载大量并发调用；二进制帧适合 Protobuf；流的概念天然支持四种调用模式（一元、服务端流、客户端流、双向流）；头部压缩减少元数据开销；还能复用现有的 TLS、代理等基础设施。', f: [
        { q: 'gRPC 在 K8s 里用普通 Service 会有什么问题？', a: '负载不均。Service 是四层负载均衡，只在**建立连接时**选一次后端，而 gRPC 长期复用一条连接，所有请求都打到同一个 Pod。要用七层代理（Envoy、Istio）、客户端负载均衡加 Headless Service，或定期断开连接重新分配。' },
      ] },
    ],
    refs: [['RFC 9113：HTTP/2', 'https://www.rfc-editor.org/rfc/rfc9113'], ['RFC 9114：HTTP/3', 'https://www.rfc-editor.org/rfc/rfc9114'], ['RFC 7541：HPACK', 'https://www.rfc-editor.org/rfc/rfc7541'], ['RFC 9218：可扩展优先级', 'https://www.rfc-editor.org/rfc/rfc9218'], ['Nginx 1.29.7：到后端默认长连接', 'https://blog.nginx.org/blog/keep-alive-to-upstreams-is-now-default-in-nginx-1-29-7']],
  });

  /* ---------- 三协议赛跑：以 RTT 为一轮，按拥塞窗口发包 ---------- */
  const N = 48, SIZE = Array.from({ length: N }, (_, i) => 1 + ((i * 7) % 4)); // 每个资源 1~4 个包
  const CH = 22;
  const P = [{ k: 'h1', name: 'HTTP/1.1', sub: '6 条 TCP', tone: 'orange', hs: 2, y: 84, c: 6 }, { k: 'h2', name: 'HTTP/2', sub: '1 条 TCP', tone: 'blue', hs: 2, y: 224, c: 1 }, { k: 'h3', name: 'HTTP/3', sub: '1 条 QUIC', tone: 'green', hs: 1, y: 364, c: 1 }];
  function round(p, loss, rtt, dice) {
    /* 返回这一轮要画的包：{conn, res, lost, blocked} */
    const out = []; p.r++;
    if (p.r <= p.hs) return out;
    const per = Math.max(6, Math.round((60 * rtt) / 100)); // 整条链路每个 RTT 能容纳的包数（带宽上限，约 7 Mbps）
    p.conns.forEach((c, ci) => {
      let w = Math.min(Math.floor(c.w), Math.floor(per / p.c)), lostAny = false;
      if (p.k === 'h1') {
        if (c.res == null) { c.res = p.queue.length ? p.queue.shift() : null; if (c.res == null) return; }
        let n = Math.min(w, SIZE[c.res] - p.got[c.res]);
        for (let i = 0; i < n; i++) { const L = Math.random() * 100 < loss; const blocked = lostAny; if (L) lostAny = true; out.push({ ci, res: c.res, lost: L, blocked }); if (!L && !blocked) p.got[c.res]++; else if (blocked) c.late = (c.late || 0) + 1; }
        if (!lostAny && c.late) { p.got[c.res] = Math.min(SIZE[c.res], p.got[c.res] + c.late); c.late = 0; }
        if (p.got[c.res] >= SIZE[c.res]) { p.got[c.res] = SIZE[c.res]; c.res = null; c.late = 0; }
      } else {
        const need = [...Array(N).keys()].filter(i => p.got[i] + p.late[i] < SIZE[i]); let k = 0;
        const plan = []; const left = need.map(i => SIZE[i] - p.got[i] - p.late[i]);
        while (plan.length < w && left.some(x => x > 0)) { const j = k++ % need.length; if (left[j] > 0) { left[j]--; plan.push(need[j]); } }
        /* 上一轮被挡住的数据，这一轮缺口补上后一次性交付 */
        for (let i = 0; i < N; i++) { p.got[i] += p.late[i]; p.late[i] = 0; }
        const hurt = new Set();
        plan.forEach(res => { const L = dice(p.sent++) * 100 < loss; const blocked = p.k === 'h2' ? lostAny : hurt.has(res); if (L) { lostAny = true; hurt.add(res); } out.push({ ci, res, lost: L, blocked }); if (!L) { if (blocked) p.late[res]++; else p.got[res]++; } });
        p.stall = p.k === 'h2' ? lostAny : false; p.hurt = hurt;
      }
      c.w = lostAny ? Math.max(4, c.w * 0.7) : Math.min(64, c.w < 32 ? c.w * 2 : c.w + 1);
    });
    p.got.forEach((g, i) => { if (g >= SIZE[i] && p.fin[i] == null) p.fin[i] = p.r * rtt; });
    if (p.got.every((g, i) => g >= SIZE[i])) p.done = true;
    return out;
  }
  CS.demo('h-mux', {
    type: 'sim', title: '加载 48 个小文件：HTTP/1.1、2、3 对比', size: [920, 440],
    stats: [{ key: 'h1', label: 'HTTP/1.1 完成 / 平均每文件', tone: 'orange' }, { key: 'h2', label: 'HTTP/2 完成 / 平均每文件', tone: 'blue' }, { key: 'h3', label: 'HTTP/3 完成 / 平均每文件', tone: 'green' }],
    controls: [
      { type: 'range', key: 'rtt', label: 'RTT', min: 20, max: 300, step: 10, value: 100, fmt: x => x + ' ms', reset: true },
      { type: 'range', key: 'loss', label: '丢包率', min: 0, max: 10, step: 0.5, value: 0, fmt: x => x + '%', reset: true },
      { type: 'button', label: '重新开始', act: (s, v, api) => api.reset() },
    ],
    intro: '左边是服务器，圆点是数据包，右边 48 个格子是文件，填满就算加载完。画面是慢动作。',
    init(s, v) {
      s.d.t = 0; s.d.dots = []; s.d.rk = 0; const R = []; s.d.dice = i => (R[i] == null ? (R[i] = Math.random()) : R[i]);
      s.d.p = P.map(q => {
        const p = { ...q, r: 0, got: Array(N).fill(0), late: Array(N).fill(0), queue: [...Array(N).keys()], conns: Array.from({ length: q.c }, () => ({ w: 10, res: null })), t: 0, stall: false, hurt: new Set(), sent: 0, fin: Array(N).fill(null) };
        s.text(24, q.y - 14, q.name, { size: 18, weight: 700, anchor: 'start', tone: q.tone }); s.text(24, q.y + 10, q.sub, { size: 13, anchor: 'start', cls: 'mut' });
        p.st = s.text(24, q.y + 34, '', { size: 13, weight: 600, anchor: 'start' });
        for (let i = 0; i < q.c; i++) s.line(150, p.y + p.off(i), 552, p.y + p.off(i), { lw: q.c > 1 ? 1.5 : 30, tone: 'gray' }).set({ o: q.c > 1 ? 0.7 : 0.16 });
        p.cells = []; for (let i = 0; i < N; i++) { const x = 574 + (i % 16) * 20.5, y = q.y - 40 + Math.floor(i / 16) * 27; const g = s.group(x, y); CS.S('rect', { width: 17, height: CH, rx: 3, class: 'bx' }, g.el); const f = CS.S('rect', { width: 17, height: 0, y: CH, rx: 3, class: 'bx solid' }, g.el); g.f = f; p.cells.push(g); }
        return p;
      });
    },
    tick(s, dt, v, api) {
      const d = s.d, SLOW = 0.16; // 真实 1 秒 = 画面 160 毫秒
      if (d.p.every(p => p.done)) { d.dots.forEach(o => o.g.remove()); d.dots = []; if (!d.end) { d.end = 1; const [a, b, c] = d.p.map(p => p.t), av = d.p.map(p => Math.round(p.fin.reduce((x, y) => x + y, 0) / N)); api.log(v.loss >= 2 ? '有丢包时，HTTP/2 只有一条 TCP，丢一个包，后面所有文件都停一轮；HTTP/3 只停受影响的那几个。所以差别主要体现在==平均每个文件多早能用==：HTTP/2 是 ' + av[1] + ' ms，HTTP/3 是 ' + av[2] + ' ms。丢包是随机的，多跑几次看趋势。' : '没有丢包时，HTTP/2 和 3 的差别主要在**握手少 1 个 RTT**，它们都远快于 1.1（' + Math.round(a) + ' ms）。把丢包率调到 3% 以上再试。'); } return; }
      const ms = dt * 1000 * SLOW; d.t += ms;
      if (d.t >= d.rk) {
        d.rk += v.rtt;
        d.p.forEach(p => {
          if (p.done) return;
          const L = round(p, v.loss, v.rtt, d.dice), by = {};
          p.t = p.r * v.rtt;
          L.forEach(o => { (by[o.ci] = by[o.ci] || []).push(o); });
          for (const ci in by) { const q = by[ci], show = q.length > 16 ? q.filter((o, i) => o.lost || i % Math.ceil(q.length / 16) === 0) : q; show.forEach((o, i) => { const g = s.group(150, p.y + p.off(+ci) + (p.c > 1 ? 0 : (o.res % 5) * 5 - 10), { layer: 'front' }).tone(o.lost ? 'red' : p.tone).set({ o: 0 }); CS.S('circle', { r: o.lost ? 5.5 : 4, fill: 'var(--e)' }, g.el); d.dots.push({ g, t: -(i / show.length) * v.rtt * 0.5, dur: v.rtt * 0.5, lost: o.lost }); }); }
          p.paint = 1;
        });
      }
      for (const o of [...d.dots]) { o.t += ms; const u = o.t / o.dur; if (u < 0) continue; if (u >= 1 || (o.lost && u > 0.6)) { if (o.lost) { const c = s.cross(o.g.x, o.g.y, {}); c.hide(700).then(() => c.remove()); } o.g.remove(); d.dots.splice(d.dots.indexOf(o), 1); continue; } o.g.set({ x: 150 + 400 * u, o: 1 }); }
      const frac = 1 - (d.rk - d.t) / v.rtt;
      d.p.forEach(p => {
        if (p.paint && (frac > 0.9 || p.done)) { p.paint = 0; p.cells.forEach((c, i) => { const h = CH * Math.min(1, p.got[i] / SIZE[i]); c.f.setAttribute('height', h); c.f.setAttribute('y', CH - h); const full = p.got[i] >= SIZE[i]; c.tone(full ? p.tone : (p.k === 'h2' ? p.stall : p.hurt.has(i)) ? 'red' : 'gray'); }); }
        const t = p.done ? '完成' : p.r <= p.hs ? '握手中（' + Math.max(1, p.r) + '/' + p.hs + ' RTT）' : p.k === 'h2' && p.stall ? '丢包，所有流都在等' : p.k === 'h3' && p.hurt.size ? p.hurt.size + ' 条流在等，其余继续' : '下载中';
        if (p.lt !== t) { p.lt = t; p.st.label(t).tone(p.done ? 'green' : /等/.test(t) ? 'red' : null); }
        const f = p.fin.filter(x => x != null); api.stat(p.k, p.done ? Math.round(p.t) + ' / ' + Math.round(f.reduce((x, y) => x + y, 0) / N) + ' ms' : Math.round(Math.min(d.t, p.r * v.rtt)) + ' …');
      });
    },
  });
  P.forEach(p => { p.off = i => (p.c > 1 ? (i - 2.5) * 13 : 0); });

  /* ---------- 二进制分帧 ---------- */
  const FL = [['index.html', 1, 'blue', 2], ['style.css', 3, 'green', 2], ['app.js', 5, 'orange', 3]];
  const ORDER = [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1], [1, 1], [2, 2], [0, 2], [1, 2], [2, 3]];
  CS.demo('h2-frames', {
    title: '三个响应怎么共用一条连接', size: [920, 430],
    intro: '服务器要同时返回三个文件。',
    setup(s) {
      s.text(90, 30, '服务器', { size: 15, weight: 700, tone: 'orange' }); s.text(830, 30, '浏览器', { size: 15, weight: 700, tone: 'blue' });
      s.d.big = FL.map(([n, id, t], i) => s.box(96, 86 + i * 62, 136, 42, { label: n, sub: '流 ' + id, tone: t, size: 14.5 }));
      s.d.fr = {};
      s.box(460, 336, 860, 54, { r: 27, dash: true, tone: 'gray' }); s.text(460, 392, '一条 TCP 连接', { size: 13.5, cls: 'mut' });
      s.d.fn = (i, k) => { const [, id, t] = FL[i]; return s.box(200 + k * 66, 86 + i * 62, 58, 40, { label: k === 0 ? 'HEAD' : 'DATA', sub: '流 ' + id, tone: t, size: 12.5, subSize: 11.5, r: 4 }); };
    },
    steps: [
      { t: '每个请求-响应占一条流', d: '流只是一个编号，==不需要真的建立什么==，发出第一个帧就算开了。客户端发起的流用奇数编号，且只增不减。', async run(s) { for (const b of s.d.big) if (!s.instant) await b.pulse(1, 1.08); } },
      { t: '每个响应切成帧', d: '头部放进 HEADERS 帧，正文切成若干 DATA 帧（默认最大 16 KB）。每个帧的 9 字节头里都写着自己属于哪条流。', async run(s) { for (let i = 0; i < 3; i++) for (let k = 0; k <= FL[i][3]; k++) { const f = s.d.fn(i, k); s.d.fr[i + '-' + k] = f; if (!s.instant) { f.pop(220); await s.wait(70); } } } },
      { t: '交错着放进同一条连接', d: '哪个流的数据先准备好就先发哪个。style.css 生成得慢一点也没关系，==不会挡住 app.js==。对比 HTTP/1.1：必须把 index.html 全部发完才轮到下一个。', async run(s) { for (let i = 0; i < ORDER.length; i++) { const f = s.d.fr[ORDER[i].join('-')]; const p = f.to({ x: 850 - i * 82, y: 336 }, 700); await s.wait(130); if (i === ORDER.length - 1) await p; } } },
      { t: '浏览器按流编号重新拼装', d: '同一条流内的帧保持顺序，不同流之间随便穿插。三个文件并行到达。', async run(s) { const cnt = [0, 0, 0]; for (let i = 0; i < ORDER.length; i++) { const [a, k] = ORDER[i]; const f = s.d.fr[a + '-' + k]; const p = f.to({ x: 620 + cnt[a]++ * 66, y: 86 + a * 62 }, 650); await s.wait(130); if (i === ORDER.length - 1) await p; } s.d.big.forEach(b => b.dim(0.35)); } },
      { t: '隐患：底下还是一条有序的字节流', d: 'TCP 不知道「流」的存在。如果第 3 个帧所在的包丢了，==后面 7 个帧虽然已经到了内核，也一个都交不上去==。这就是 HTTP/3 要换掉 TCP 的原因。', async run(s) { const L = ORDER.map((o, i) => { const f = s.packet(850 - i * 82, 336, i === 2 ? '丢失' : i < 2 ? '已交付' : '在等', { tone: i === 2 ? 'red' : i < 2 ? 'green' : 'gray', w: 66, size: 12.5 }); return f; }); if (!s.instant) for (const f of L) { f.pop(200); await s.wait(50); } } },
    ],
  });

  /* ---------- HPACK ---------- */
  const HD = [[':method: GET', 12, '静态表 #2', 1, '静态表 #2', 1], [':scheme: https', 14, '静态表 #7', 1, '静态表 #7', 1], [':path: /index.html', 18, '静态表 #5', 1, '新值，霍夫曼', 9], [':authority: www.example.com', 27, '新值，入动态表', 14, '动态表', 1], ['user-agent: Mozilla/5.0 …', 128, '新值，入动态表', 96, '动态表', 1], ['cookie: sid=8f3a… ; theme=dark', 210, '新值，入动态表', 162, '动态表', 1], ['accept-encoding: gzip, br, zstd', 31, '新值，入动态表', 14, '动态表', 1]];
  CS.demo('hpack', {
    title: '同样的头，第二次只发编号', size: [920, 400],
    intro: '先请求 /index.html，再请求 /style.css。数字是每个头部占用的字节数。',
    setup(s) {
      s.d.t = s.table(24, 14, { cols: [{ w: 300, t: '头部' }, { w: 110, t: '原文字节' }, { w: 150, t: '第一个请求' }, { w: 76, t: '字节' }, { w: 150, t: '第二个请求' }, { w: 76, t: '字节' }], rh: 34, min: 8, size: 13.5 });
      s.d.r = HD.map(h => s.d.t.add([h[0], h[1], '', '', '', ''], { anim: false }));
      s.d.sum = s.d.t.add(['合计', HD.reduce((a, h) => a + h[1], 0), '', '', '', ''], { anim: false, tone: 'gray' });
      s.n.cap = s.text(460, 352, '', { size: 17, weight: 700 });
      s.fill = async (k) => { let sum = 0; for (let i = 0; i < HD.length; i++) { const h = HD[i], r = s.d.r[i], b = h[k + 1]; r.put(k, h[k]).put(k + 1, b).tone(b === 1 ? 'green' : 'yellow'); sum += b; s.d.sum.put(k + 1, sum); await s.wait(260); } return sum; };
    },
    steps: [
      { t: 'HTTP/1.1：每次都发原文', d: '7 个头 440 字节。Cookie 稍大一点，每个请求就是一两 KB，几十个请求加起来相当可观，而且上行带宽通常比下行小得多。', async run(s) { s.n.cap.label('每个请求 440 字节，全是重复内容').tone('red'); } },
      { t: 'HTTP/2 第一个请求：能查表就查表', d: '常见的头在 61 项的**静态表**里，1 字节搞定。没见过的用霍夫曼编码发过去，同时双方都把它记进**动态表**。', async run(s) { const n = await s.fill(2); s.n.cap.label('440 → ' + n + ' 字节').tone('yellow'); } },
      { t: '第二个请求：几乎全是编号', d: '只有 {:path} 变了，其余全部命中动态表，每个 1 字节。==440 字节变成了 15 字节==。这也是为什么要把请求集中在一条连接上：动态表是按连接维护的。', async run(s) { const n = await s.fill(4); s.n.cap.label('440 → ' + n + ' 字节，省了 ' + Math.round((1 - n / 440) * 100) + '%').tone('green'); } },
    ],
  });
})();
