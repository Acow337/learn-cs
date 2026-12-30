(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'tcp-congestion', line: 'N', no: 9, freq: 3,
    name: 'TCP 拥塞控制', short: '拥塞控制', en: 'Congestion Control', kw: '慢启动 拥塞避免 快速恢复 cwnd ssthresh Reno Tahoe CUBIC BBR BDP AIMD ECN Bufferbloat',
    sum: '慢启动、拥塞避免、快速恢复，以及 CUBIC 和 BBR 到底换了什么思路。',
    lead: '流量控制怕撑爆对方，拥塞控制怕压垮**中间的网络**。麻烦在于没有任何人会告诉发送方网络有多堵，只能靠丢包、延迟这些蛛丝马迹去猜。各种算法的区别，就在于拿什么当信号、猜完以后怎么走。',
    tldr: [
      '实际发送窗口 = ==min(rwnd, cwnd)==，前者来自对方，后者自己估计。',
      '**慢启动**：每个 RTT 翻倍（每个 ACK 加 1），初始窗口 10 个 MSS。',
      '到达 ssthresh 后进入**拥塞避免**：每个 RTT 加 1。',
      '**3 个重复 ACK**：ssthresh = cwnd/2，cwnd 减半，快速恢复，继续线性增长。',
      '**超时**：ssthresh = cwnd/2，cwnd 直接回到 1，重新慢启动。',
      'CUBIC 是 Linux 默认：丢包后降到 0.7 倍，用三次函数先快后慢逼近上次的最大值。',
      'BBR 不看丢包，==测量瓶颈带宽和最小 RTT==，让在途数据约等于带宽时延积。',
      '带宽时延积 BDP = 带宽 × RTT，是「管道」里能装下的数据量，也是理想窗口。',
    ],
    body: String.raw`
## 为什么需要它

1986 年 10 月，伯克利实验室到加州大学伯克利分校相距不到 400 米，中间只隔两跳，吞吐量却从 32 kbps 掉到了 **40 bps**，只剩八百分之一。原因是大家丢包后都拼命重传，网络里塞满了重复的包，越堵越传、越传越堵，这叫**拥塞崩溃**。Van Jacobson 在 1988 年提出了慢启动和拥塞避免，今天所有的 TCP 都是它的后代。

先分清两个窗口：

| | 流量控制 | 拥塞控制 |
|---|---|---|
| 保护谁 | 接收方主机 | 中间的网络 |
| 窗口 | rwnd，对方在 ACK 里明说 | cwnd，自己估计，不在报文里 |
| 信号 | 接收缓冲区剩余空间 | 丢包、延迟增大、ECN 标记 |
| 范围 | 端到端，只涉及两台主机 | 全局，影响所有共享链路的连接 |

## 亲手制造拥塞

上半部分是拥塞窗口随 RTT 的变化，下半部分是瓶颈链路：管道装满后，多出来的包就在路由器队列里排队；队列也满了就丢包。先看 Reno 自己跑，再手动触发两种事件，最后切换算法对比。

@demo cwnd

### 四个阶段的精确规则（Reno）

1. **慢启动**：每收到一个 ACK，cwnd 加 1 个 MSS，一个 RTT 下来就翻倍。名字叫「慢」，是相对于一上来就猛发而言，实际是指数增长。
2. **拥塞避免**：cwnd ≥ ssthresh 后，每个 ACK 加 1/cwnd，一个 RTT 下来加 1。
3. **快速重传**：收到 3 个重复 ACK，立刻补发。
4. **快速恢复**：ssthresh = cwnd/2，cwnd = ssthresh + 3（那 3 个重复 ACK 代表有 3 个包已经离开了网络）；之后每来一个重复 ACK 加 1；等到新数据被确认，cwnd 落回 ssthresh，进入拥塞避免。

为什么两种丢包待遇不同？==能收到 3 个重复 ACK，说明后面的包还在陆续到达，网络只是轻微拥堵==；而超时意味着连 ACK 都回不来，情况严重得多，必须从头试探。

## 从 Reno 到 CUBIC 再到 BBR

| | Reno | CUBIC | BBR |
|---|---|---|---|
| 拥塞信号 | 丢包 | 丢包 | 带宽不再增长、RTT 变大 |
| 增长方式 | 每 RTT 加 1 | 关于**时间**的三次函数 | 周期性探测带宽 |
| 丢包后 | 降到 0.5 倍 | 降到 0.7 倍 | 基本不降（v1） |
| 长肥管道 | 恢复极慢 | 好 | 很好 |
| 随机丢包（Wi-Fi） | 差 | 差 | **好** |
| 队列占用 | 总是填满 | 总是填满 | 尽量保持队列为空 |
| 现状 | 教科书 | Linux、Windows、macOS 默认 | Google、YouTube、许多 CDN 使用 |

**CUBIC 解决了什么。** 10 Gbps、RTT 100 ms 的链路，满窗约 83000 个包。Reno 丢一次包减半后，每个 RTT 加 1，要 4 万多个 RTT，也就是**一个多小时**才能恢复。CUBIC 的窗口是时间的函数：

> W(t) = C · (t − K)³ + W_max，其中 K = ∛(W_max · (1 − β) / C)，β = 0.7，C = 0.4

离上次最大值远时涨得快，接近时变平缓地试探，越过后再加速寻找新的上限。而且增长只看时间不看 RTT，RTT 大的连接不再吃亏。

**BBR 换了什么思路。** 基于丢包的算法要把路由器缓冲区填满才知道停，如今的设备缓冲区很大，于是延迟从几十毫秒涨到几百毫秒，这叫 **Bufferbloat**。BBR 直接建模：持续估计瓶颈带宽 BtlBw 和最小往返时延 RTprop，让在途数据维持在两者的乘积附近，==既跑满带宽，又不排队==。

:::deep BBR 就没有缺点吗
BBR v1 对丢包几乎不敏感，和 CUBIC 共用浅缓冲的瓶颈时会抢占过多带宽，自身重传率也高；多条 RTT 不同的 BBR 流之间也不够公平。v2、v3 加入了对丢包率和 ECN 的响应来改善。选型时要实测：高丢包、长距离的公网链路收益明显，机房内部用 DCTCP 或 CUBIC 往往更合适。
:::

~~~bash
sysctl net.ipv4.tcp_available_congestion_control
sysctl -w net.core.default_qdisc=fq
sysctl -w net.ipv4.tcp_congestion_control=bbr
ss -ti dst 1.2.3.4        # 能看到每条连接的 cwnd、ssthresh、rtt、重传数
~~~

## 带宽时延积：窗口多大才够

{BDP = 带宽 × RTT}。把链路想成一根水管，BDP 就是管子里同时能装多少水。窗口小于 BDP，管子装不满，==带宽再大也跑不上去==。

例：100 Mbps 的专线，RTT 200 ms，BDP = 100 M × 0.2 ÷ 8 = **2.5 MB**。如果没开窗口缩放，窗口最多 64 KB，吞吐量上限只有 64 KB ÷ 0.2 s ≈ 2.6 Mbps。「带宽买了很大，跨国传文件还是很慢」，先查窗口。

## 为什么「加法增、乘法减」能走向公平

两条连接共享一条链路，一开始一个占得多一个占得少。看它们在 AIMD 规则下怎样走向各占一半。

@demo aimd
`,
    myths: [
      { s: '慢启动之所以叫慢启动，是因为它的窗口增长得很慢。', v: false, w: '它是**指数**增长，每个 RTT 翻倍。「慢」是和「一开始就按对方窗口全速发送」相比，起点低。' },
      { s: '拥塞窗口 cwnd 会写在 TCP 首部里告诉对方。', v: false, w: '首部里的窗口字段是 rwnd。cwnd 是发送方自己维护的内部变量，对方看不到，抓包也看不到，要用 {ss -ti} 查。' },
      { s: '只要丢包就说明网络拥塞了。', v: false, w: '有线网络里大体成立，无线网络里信号干扰也会丢包。Reno 和 CUBIC 分不清两者，在 Wi-Fi 上会无谓降速，这是 BBR 的动机之一。' },
    ],
    qa: [
      { lv: 3, q: 'TCP 拥塞控制有哪些阶段？分别怎么调整窗口？', a: '- 慢启动：cwnd 从初始值（10 MSS）每 RTT 翻倍，直到 ssthresh\n- 拥塞避免：每 RTT 加 1\n- 收到 3 个重复 ACK：快速重传，ssthresh = cwnd/2，cwnd 降到 ssthresh 附近，快速恢复后继续拥塞避免\n- 超时：ssthresh = cwnd/2，cwnd = 1，重新慢启动', f: [
        { q: '初始窗口为什么是 10？', a: 'RFC 6928 的建议，Google 统计发现大多数网页响应在 10 个包（约 14 KB）以内能传完，这样短响应一个 RTT 就够。Linux 从 2.6.39 起采用。' },
        { q: '快速恢复里 cwnd 为什么要加 3？', a: '收到 3 个重复 ACK，意味着有 3 个段已经到达接收方、离开了网络，所以可以再放 3 个新段进来，保持在途数量不变。' },
        { q: '空闲了一段时间的长连接，再发数据时窗口还是原来那么大吗？', a: 'Linux 默认 {tcp_slow_start_after_idle=1}，空闲超过一个 RTO 后窗口会衰减，等于重新慢启动。跑长连接 RPC 的服务常把它关掉。' },
      ] },
      { lv: 3, q: '流量控制和拥塞控制有什么区别？', a: '流量控制是**点对点**的，防止发送方压垮接收方，由接收方用 rwnd 明确告知。拥塞控制是**全局**的，防止过多数据注入网络，由发送方根据丢包、延迟自行估计 cwnd。发送窗口取两者的较小值。', f: [
        { q: '如果 rwnd 很大，但传输还是很慢，你怎么判断瓶颈？', a: '{ss -ti} 看 cwnd 和重传：cwnd 小、重传多，说明网络在丢包；cwnd 大但在途少，可能是应用产生数据慢（app_limited）；rwnd 小就是接收方读得慢。' },
      ] },
      { lv: 2, q: 'CUBIC 相比 Reno 改进了什么？', a: 'Reno 每 RTT 加 1，在高带宽长距离链路上恢复太慢，而且 RTT 小的连接涨得更快，不公平。CUBIC 把窗口变成**距上次丢包时间**的三次函数，先快速回到上次最大值附近，再平缓试探，最后加速寻找新带宽，与 RTT 无关。', f: [
        { q: '为什么是三次函数？', a: '三次函数在拐点附近是平的，正好对应「接近上次出事的地方要小心」；拐点两侧又很陡，对应「离得远时要快」。二次函数的早期版本 BIC 也是类似想法，但更复杂。' },
      ] },
      { lv: 2, q: 'BBR 的核心思想是什么？适合什么场景？', a: '不再以丢包为信号，而是测量**瓶颈带宽**和**最小 RTT**，控制在途数据约等于 BDP，并按估计带宽**匀速发送**（pacing）。这样既能跑满带宽，又不会把缓冲区填满导致延迟升高。适合有随机丢包的长距离公网链路，比如视频分发、跨国传输。', f: [
        { q: '带宽和最小 RTT 能同时测准吗？', a: '不能。测最大带宽需要把管道填满，填满就会排队，RTT 就不是最小；测最小 RTT 需要管道不满，带宽就不是最大。所以 BBR **交替测量**：大部分时间用 1.25 倍和 0.75 倍的增益探测带宽，约每 10 秒把窗口降到 4 个包、持续 200 ms 左右测最小 RTT。' },
      ] },
      { lv: 1, q: '什么是 ECN？', a: '显式拥塞通知。路由器队列快满时不丢包，而是在 IP 头打上标记；接收方通过 TCP 的 ECE 标志把这个信息带回；发送方降速并用 CWR 回应。好处是不丢包就能知道拥塞，减少重传。需要两端和沿途设备都支持。数据中心的 DCTCP 根据被标记的比例精细地调整窗口。' },
    ],
    refs: [['RFC 5681：TCP 拥塞控制', 'https://www.rfc-editor.org/rfc/rfc5681'], ['RFC 9438：CUBIC', 'https://www.rfc-editor.org/rfc/rfc9438'], ['BBR: Congestion-Based Congestion Control（ACM Queue）', 'https://queue.acm.org/detail.cfm?id=3022184'], ['Van Jacobson：Congestion Avoidance and Control（1988）', 'https://ee.lbl.gov/papers/congavoid.pdf']],
  });

  /* ---------- 拥塞窗口仿真 ---------- */
  const BDP = 20, CAP = 32, SPAN = 64;
  CS.demo('cwnd', {
    type: 'sim', title: '拥塞窗口与瓶颈队列', size: [920, 500],
    stats: [{ key: 'c', label: 'cwnd（MSS）', tone: 'blue' }, { key: 's', label: 'ssthresh', tone: 'orange' }, { key: 'r', label: 'RTT', tone: 'purple' }, { key: 'u', label: '链路利用率', tone: 'green' }, { key: 'p', label: '阶段' }],
    controls: [
      { type: 'seg', key: 'a', label: '算法', choices: [['reno', 'Reno'], ['tahoe', 'Tahoe'], ['cubic', 'CUBIC'], ['bbr', 'BBR']], reset: true },
      { type: 'button', label: '3 个重复 ACK', tone: 'orange', act: s => { s.d.ev = 'dup'; } },
      { type: 'button', label: '超时', tone: 'red', act: s => { s.d.ev = 'to'; } },
      { type: 'toggle', key: 'auto', label: '队列满时自动丢包', value: true },
    ],
    intro: '管道能装 20 个包（BDP），路由器队列还能再排 12 个。为了看清楚，初始窗口画成 1，真实系统是 10。',
    init(s, v) {
      const d = (s.d = { r: 0, k: 0, c: 1, th: Infinity, ph: '慢启动', pts: [], ths: [], wmax: 0, t0: 0, mk: [], drop: 0, bb: 'up', bk: 0 });
      d.p = s.plot(52, 34, 846, 270, { xmax: SPAN, ymax: 48, yt: [0, 10, 20, 32, 48], yl: '窗口（个 MSS）', xl: '时间（每格 1 个 RTT）' });
      d.p.line('cap', 'red', { dash: true, lw: 1.5 }); d.p.line('bdp', 'green', { dash: true, lw: 1.5 }); d.p.line('t', 'orange', { dash: true, lw: 2 }); d.p.line('c', 'blue', { lw: 3 });
      d.p.L.cap.pts = [[0, CAP], [SPAN, CAP]]; d.p.L.bdp.pts = [[0, BDP], [SPAN, BDP]]; d.p.draw('cap'); d.p.draw('bdp');
      s.text(890, 34 + d.p.Y(CAP) - 9, '队列满，开始丢包', { size: 12.5, anchor: 'end', tone: 'red', cls: 'halo' }); s.text(890, 34 + d.p.Y(BDP) - 9, '管道刚好装满（BDP）', { size: 12.5, anchor: 'end', tone: 'green', cls: 'halo' });
      d.marks = s.group(52, 34, { layer: 'mid' });
      s.host(52, 416, 'laptop', { label: '发送方', tone: 'blue' }); s.host(868, 416, 'server', { label: '接收方', tone: 'orange' }); s.host(470, 416, 'router', { label: '瓶颈路由器' });
      s.box(262, 416, 330, 30, { r: 15 }); s.box(672, 416, 320, 16, { r: 8 });
      d.pipe = s.group(102, 401); d.pr = CS.S('rect', { width: 0, height: 30, rx: 15, class: 'bx solid' }, d.pipe.el); d.pipe.tone('blue');
      d.pipe2 = s.group(514, 408); d.pr2 = CS.S('rect', { width: 0, height: 16, rx: 8, class: 'bx solid' }, d.pipe2.el); d.pipe2.tone('blue');
      d.q = s.cells(302, 352, Array(12).fill(''), { w: 23, h: 26, gap: 5 }); s.text(292, 365, '队列', { size: 13, anchor: 'end', cls: 'mut' });
      s.n.dr = s.text(660, 365, '', { size: 14, weight: 700, tone: 'red', anchor: 'start' });
    },
    tick(s, dt, v, api) {
      const d = s.d; d.k += dt; if (d.k < 0.34) return; d.k = 0; d.r++;
      let ev = d.ev; d.ev = null; const prev = d.c;
      if (v.auto && d.c > CAP && !ev && v.a !== 'bbr') ev = 'dup';
      const mark = (t, tone) => d.mk.push([d.r, prev, t, tone]);
      if (v.a === 'bbr') {
        if (ev === 'to') { d.c = 4; mark('超时', 'red'); }
        else if (ev === 'dup') mark('丢包，不降速', 'gray');
        if (d.bb === 'up') { d.ph = 'STARTUP'; d.c = d.c * 2; if (d.c >= BDP * 2) { d.c = BDP * 2; d.bb = 'drain'; } }
        else if (d.bb === 'drain') { d.ph = 'DRAIN'; d.c = Math.max(BDP, d.c * 0.6); if (d.c <= BDP) { d.bb = 'bw'; d.bk = 0; } }
        else { d.bk++; if (d.bk % 40 === 39) { d.ph = 'PROBE_RTT'; d.c = 4; } else { d.ph = 'PROBE_BW'; d.c = BDP * [1.25, 0.75, 1, 1, 1, 1, 1, 1][d.bk % 8]; } }
      } else if (ev === 'to') { d.th = Math.max(2, d.c / 2); d.wmax = d.c; d.c = 1; d.ph = '慢启动'; d.t0 = 0; mark('超时', 'red'); }
      else if (ev === 'dup') {
        d.wmax = d.c;
        if (v.a === 'cubic') { d.c = Math.max(2, d.c * 0.7); d.th = d.c; d.ph = '三次增长'; d.t0 = 0; mark('丢包 ×0.7', 'orange'); }
        else if (v.a === 'tahoe') { d.th = Math.max(2, d.c / 2); d.c = 1; d.ph = '慢启动'; mark('丢包 → 1', 'orange'); }
        else { d.th = Math.max(2, d.c / 2); d.c = d.th; d.ph = '拥塞避免'; mark('丢包 ÷2', 'orange'); }
      } else if (d.c < d.th) { d.ph = '慢启动'; d.c = Math.min(d.c * 2, d.th, v.auto ? Math.max(CAP + 3, d.c) : 60); /* 翻倍途中队列就满了，不会真的冲到两倍 */ if (d.c >= d.th) { d.t0 = 0; d.wmax = d.wmax || d.c; } }
      else if (v.a === 'cubic') { d.ph = '三次增长'; d.t0 += 0.25; const K = Math.cbrt(d.wmax * 0.3 / 0.4); d.c = Math.max(d.c + 0.2, 0.4 * Math.pow(d.t0 - K, 3) + d.wmax); }
      else { d.ph = '拥塞避免'; d.c += 1; }
      d.pts.push([d.r, d.c]); d.ths.push([d.r, d.th === Infinity ? null : d.th]);
      const x0 = Math.max(0, d.r - SPAN + 2);
      d.p.L.c.pts = d.pts.filter(p => p[0] >= x0).map(p => [p[0] - x0, p[1]]); d.p.draw('c');
      d.p.L.t.pts = v.a === 'bbr' ? [] : d.ths.filter(p => p[0] >= x0 && p[1] != null).map(p => [p[0] - x0, p[1]]); d.p.draw('t');
      d.marks.el.textContent = ''; d.mk = d.mk.filter(m => m[0] >= x0); let lx = -99;
      d.mk.forEach(m => { const X = d.p.X(m[0] - x0 - 1), Y = d.p.Y(Math.min(46, m[1])); const g = CS.S('g', { class: 't-' + m[3] }, d.marks.el); CS.S('circle', { cx: X, cy: Y, r: 5, fill: 'var(--e)' }, g); if (X - lx > 74) { CS.mkText(g, Math.max(34, X), Math.max(8, Y - 14), m[2], { size: 12.5, weight: 700, cls: 'halo' }); lx = X; } });
      if (d.pts.length > 200) { d.pts.splice(0, 80); d.ths.splice(0, 80); }
      const inp = Math.min(d.c, BDP) / BDP, q = Math.max(0, Math.min(12, Math.round(d.c - BDP)));
      d.pr.setAttribute('width', 320 * inp); d.pr2.setAttribute('width', 310 * inp); d.q.forEach((c, i) => c.tone(12 - i <= q ? (q >= 12 ? 'red' : 'orange') : null));
      s.n.dr.label(d.c > CAP ? '队列溢出，丢包' : '');
      api.stat('c', Math.round(d.c)); api.stat('s', v.a === 'bbr' ? '不使用' : d.th === Infinity ? '未设' : Math.round(d.th)); api.stat('r', Math.round(40 * (1 + q / BDP)) + ' ms'); api.stat('u', Math.round(inp * 100) + '%'); api.stat('p', d.ph);
      const M = { reno: '锯齿形就是 Reno 的样子：慢慢加到丢包，减半，再加。注意 RTT 会随队列变长而上升。点「超时」看窗口直接归 1。', tahoe: 'Tahoe 不区分两种丢包，一律回到 1，利用率明显更低。它是最早的版本，没有快速恢复。', cubic: '丢包后只降到 0.7 倍，先快速爬回上次的高点附近，变平缓，再加速。', bbr: 'BBR 启动后把队列排空，之后围着「管道刚好装满」小幅上下探测，RTT 几乎不涨。周期性掉到 4 是在测最小 RTT。' };
      if (M[v.a] !== d.m) { d.m = M[v.a]; api.log(d.m); }
    },
  });

  /* ---------- AIMD 公平性 ---------- */
  CS.demo('aimd', {
    type: 'sim', title: 'AIMD：两条连接如何收敛到公平', size: [920, 400],
    stats: [{ key: 'a', label: '连接 A', tone: 'blue' }, { key: 'b', label: '连接 B', tone: 'orange' }, { key: 'f', label: '公平指数（1 为完全公平）', tone: 'green' }],
    controls: [{ type: 'seg', key: 'm', label: '规则', choices: [['aimd', '加法增，乘法减'], ['aiad', '加法增，加法减'], ['mimd', '乘法增，乘法减']], reset: true }, { type: 'button', label: '重新随机起点', act: (s, v, api) => api.reset() }],
    intro: '左图的横轴是 A 的速率，纵轴是 B 的速率。越靠近对角线越公平，越靠近斜线利用率越高。',
    init(s) {
      const d = (s.d = { a: 6 + Math.random() * 6, b: 58 + Math.random() * 20, k: 0, n: 0, tr: [] });
      d.p = s.plot(64, 30, 330, 320, { xmax: 100, ymax: 100, yt: [0, 50, 100], xt: [0, 50, 100], yl: 'B 的速率', xl: 'A 的速率' });
      d.p.line('fair', 'green', { dash: true, lw: 1.8 }); d.p.line('eff', 'red', { dash: true, lw: 1.8 }); d.p.line('tr', 'purple', { lw: 1.8 });
      d.p.L.fair.pts = [[0, 0], [100, 100]]; d.p.L.eff.pts = [[0, 100], [100, 0]]; d.p.draw('fair'); d.p.draw('eff');
      s.text(338, 70, '公平线', { size: 12.5, tone: 'green', cls: 'halo' }); s.text(150, 62, '链路跑满', { size: 12.5, tone: 'red', cls: 'halo' });
      d.dot = s.group(0, 0, { layer: 'front' }).tone('purple'); CS.S('circle', { r: 7, fill: 'var(--e)', stroke: 'var(--panel)', 'stroke-width': 2 }, d.dot.el);
      d.q = s.plot(480, 30, 410, 320, { xmax: 150, ymax: 100, yt: [0, 50, 100], yl: '各自速率随时间变化' }); d.q.line('a', 'blue'); d.q.line('b', 'orange'); d.h = [];
    },
    tick(s, dt, v, api) {
      const d = s.d; d.k += dt; if (d.k < 0.06) return; d.k = 0; d.n++;
      if (d.a + d.b >= 100) { if (v.m === 'aiad') { d.a = Math.max(1, d.a - 12); d.b = Math.max(1, d.b - 12); } else { d.a *= 0.5; d.b *= 0.5; } }
      else if (v.m === 'mimd') { d.a *= 1.05; d.b *= 1.05; } else { d.a += 1.4; d.b += 1.4; }
      d.tr.push([d.a, d.b]); if (d.tr.length > 260) d.tr.shift(); d.p.L.tr.pts = d.tr; d.p.draw('tr'); d.dot.set({ x: 64 + d.p.X(d.a), y: 30 + d.p.Y(d.b) });
      d.h.push([d.a, d.b]); if (d.h.length > 150) d.h.shift(); d.q.L.a.pts = d.h.map((h, i) => [i, h[0]]); d.q.L.b.pts = d.h.map((h, i) => [i, h[1]]); d.q.draw('a'); d.q.draw('b');
      const f = Math.pow(d.a + d.b, 2) / (2 * (d.a * d.a + d.b * d.b)); api.stat('a', Math.round(d.a)); api.stat('b', Math.round(d.b)); api.stat('f', f.toFixed(3));
      const m = { aimd: '增加时两者加一样多，轨迹平行于对角线；减半时朝原点走，**差距也跟着减半**。来回几次就贴到公平线上了。', aiad: '增加和减少都平行于对角线，两者的差距永远不变，不会变公平。', mimd: '增加和减少都沿着通过原点的直线，两者的比例永远不变，不会变公平。' }[v.m];
      if (m !== d.m) { d.m = m; api.log(m); }
    },
  });
})();
