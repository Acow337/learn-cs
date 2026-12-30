(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'udp-quic', line: 'N', no: 10, freq: 2,
    name: 'UDP 与 QUIC', short: 'UDP 与 QUIC', en: 'UDP & QUIC', kw: '队头阻塞 连接迁移 0-RTT Connection ID HTTP/3 KCP RTP',
    sum: 'UDP 什么都不保证，为什么新一代传输协议偏偏建在它上面。',
    lead: 'UDP 只在 IP 上加了端口和校验和，其他什么都不管。正因为它几乎什么都没规定，才给了应用自己设计可靠传输的自由。QUIC 就是在这张白纸上，把 TCP 几十年来想改却改不动的问题一次性改掉。',
    tldr: [
      'UDP 首部只有 **8 字节**：源端口、目的端口、长度、校验和。',
      'UDP 无连接、不保证到达和顺序、**保留报文边界**、支持广播和组播。',
      '适合 UDP：DNS、音视频、游戏、物联网，以及「自己实现可靠性」的协议。',
      'QUIC = UDP 之上的可靠传输 + 流控 + 拥塞控制 + **内置 TLS 1.3**，运行在用户态。',
      'QUIC 每条流独立排序，==丢包只阻塞那一条流==，解决了 TCP 层的队头阻塞。',
      '首次连接 1 RTT（TCP + TLS 1.3 要 2 RTT），恢复会话 0-RTT。',
      '用 **Connection ID** 标识连接而不是四元组，Wi-Fi 切 5G 不断线。',
      '0-RTT 数据可能被**重放**，只能用于幂等请求。',
    ],
    body: String.raw`
## UDP 首部：8 个字节

@fields udp-header

对比 TCP 的 20 到 60 字节，UDP 几乎透明。它**没有连接状态**，服务端一个 socket 就能和无数客户端通信；也不做拥塞控制，应用想发多快就多快，所以滥用时会伤害整个网络。

| | TCP | UDP |
|---|---|---|
| 连接 | 面向连接，三次握手 | 无连接，直接发 |
| 可靠性 | 确认、重传、排序、去重 | 尽力而为 |
| 数据形态 | 字节流，无边界 | 数据报，**有边界** |
| 流控、拥塞控制 | 有 | 没有 |
| 首部 | 20–60 字节 | 8 字节 |
| 通信对象 | 只能一对一 | 一对一、一对多、多对多 |
| 典型应用 | HTTP/1.1、HTTP/2、SSH、数据库 | DNS、DHCP、RTP 音视频、游戏、QUIC |

:::think 视频通话为什么宁愿丢包也不用 TCP
实时音视频里，200 ms 之前的那一帧就算补回来也没用了。TCP 会坚持把它重传到位，后面的新帧全部被堵住，画面就会卡住再快进。用 UDP 可以直接跳过丢失的帧，或者用前向纠错（FEC）多发一点冗余来恢复。而点播视频可以提前缓冲几十秒，用 TCP 或 QUIC 更合适。
:::

## TCP 改不动的三个问题

1. **队头阻塞**：TCP 只认一条有序字节流，中间缺一段，后面到了也不能交给应用。
2. **握手慢**：TCP 和 TLS 是两层协议，各握各的手。
3. **换网络就断**：连接由四元组标识，IP 一变，连接就作废。

为什么不直接改 TCP？因为它实现在**操作系统内核**里，升级要等全世界的设备更新系统；沿途的防火墙、NAT 又认定了 TCP 该长什么样，遇到没见过的选项就丢弃，这叫**协议僵化**。QUIC 选择跑在 UDP 上、实现在用户态，跟着浏览器和服务端程序一起升级，并且把首部的大部分也加密，中间设备看不懂，也就没法插手。

## 队头阻塞：一个包丢了，谁要陪着等

三条流各有自己的数据，2 号包属于流 A，它丢了。对比两种传输。

@demo hol

## 握手：把两次并成一次

四种组合同时起跑，看谁先拿到响应。

@demo quic-hs

:::warn 0-RTT 的重放风险
0-RTT 数据在握手完成前就发出，服务端没有机会用新鲜的随机数证明「这是刚发的」。攻击者录下这个包再发一遍，服务端可能执行两次。所以 0-RTT 只应该承载**幂等**请求（比如 GET），下单、转账必须等握手完成。服务端可以回 {425 Too Early} 让客户端握手后重发。
:::

## 连接迁移：从 Wi-Fi 走到 5G

@demo migrate

## 在 UDP 上实现可靠传输要做哪些事

这是一道很好的综合题，答案基本就是 QUIC 的设计清单：

- **序号 + 确认 + 重传**。QUIC 的包编号==严格递增，重传也用新编号==，彻底没有 TCP 的重传歧义；数据位置另用流内偏移表示。
- **更多的 SACK**：QUIC 的 ACK 帧能携带大量区间，TCP 最多 3 到 4 个。
- **流量控制分两级**：每条流一个窗口，整个连接一个总窗口。
- **拥塞控制可插拔**：在用户态想用 CUBIC 还是 BBR 自己定，不必改内核。
- **加密**：握手内置 TLS 1.3，除了极少数字段外首部也加密。
- **防放大攻击**：客户端首个包必须填充到至少 1200 字节，地址验证前服务端最多回 3 倍流量。

:::deep QUIC 有什么代价
UDP 在内核里的优化远不如 TCP 成熟，加解密和收发都在用户态，**CPU 开销更高**，要靠 GSO/GRO 批量收发来弥补；部分企业网络会限速甚至封锁 UDP 443，所以浏览器都会准备好回退到 HTTP/2；一些排障工具看不到加密的首部，要用 qlog 之类的专门手段。
:::
`,
    myths: [
      { s: 'UDP 不可靠，所以用 UDP 的应用数据一定会丢。', v: false, w: '不可靠是指协议本身不保证。应用层可以自己加确认和重传，QUIC、KCP 就是这样做的，可靠性不亚于 TCP。' },
      { s: 'UDP 一定比 TCP 快。', v: false, w: '省掉的是握手和首部。大文件传输时 TCP 有成熟的拥塞控制、网卡分段卸载和零拷贝，通常吞吐更高、CPU 更省。' },
      { s: 'HTTP/3 彻底消除了队头阻塞。', v: false, w: '消除的是**流与流之间**的阻塞。同一条流内部仍然要按序交付，丢了照样要等重传。' },
    ],
    qa: [
      { lv: 3, q: 'TCP 和 UDP 有什么区别？分别适合什么场景？', a: 'TCP 面向连接、可靠、字节流、有流控和拥塞控制，适合要求完整准确的场景：网页、文件、数据库、邮件。UDP 无连接、不可靠、保留报文边界、首部小、支持一对多，适合对时延敏感或只有一问一答的场景：音视频、游戏、DNS、DHCP。', f: [
        { q: 'TCP 和 UDP 可以同时监听同一个端口吗？', a: '可以。内核根据 IP 头里的协议号先分到 TCP 或 UDP 模块，再在各自的端口表里查找，两者互不干扰。DNS 就同时监听 TCP 53 和 UDP 53，HTTP/3 和 HTTPS 也都用 443。' },
        { q: 'UDP 能不能 connect()？', a: '能。它不会发任何包，只是在内核记下对端地址，之后可以用 {send} 代替 {sendto}，省去每次查路由，还能收到对应的 ICMP 错误（比如端口不可达）。' },
        { q: '一个 UDP 数据报最大多大？', a: '长度字段 16 位，理论上 65535 − 8 − 20 = 65507 字节。但超过 MTU 会被 IP 分片，丢一片就全丢，所以实践中控制在 1200 到 1472 字节。' },
      ] },
      { lv: 2, q: '如何基于 UDP 实现可靠传输？', a: '照着 TCP 的机制在应用层补齐：序号与确认、超时重传（动态 RTO）、滑动窗口、拥塞控制、按序交付。再改进 TCP 的不足：单调递增的包号避免重传歧义，多流独立避免队头阻塞，更丰富的 SACK，用连接 ID 支持迁移。工程上直接选 QUIC 或 KCP。', f: [
        { q: 'KCP 和 QUIC 有什么不同？', a: 'KCP 是一个纯算法库，以多耗 10% 到 20% 带宽换更低延迟：RTO 不翻倍而是 1.5 倍、更激进的快速重传、可关闭拥塞退让，常用于游戏。QUIC 是完整的标准传输协议，包含加密、多流、迁移。' },
      ] },
      { lv: 2, q: 'QUIC 为什么能解决队头阻塞？', a: 'TCP 只有一条字节流，丢一段后面全部等待，内核不会把乱序数据交给应用。QUIC 在协议里引入了**流**的概念，每条流各自维护偏移和排序，丢包只影响该包涉及的流，其他流照常交付。', f: [
        { q: 'HTTP/2 也有多路复用，为什么还有队头阻塞？', a: 'HTTP/2 的流是应用层概念，底下仍是一条 TCP 连接。TCP 不知道哪些字节属于哪个流，丢一个包所有流一起停。丢包率高时，HTTP/2 甚至不如开 6 条连接的 HTTP/1.1。' },
      ] },
      { lv: 1, q: 'QUIC 的连接迁移是怎么做到的？', a: '连接由双方协商的 Connection ID 标识，不依赖 IP 和端口。客户端换网络后用新地址继续发包，服务端看到熟悉的 ID 就知道是同一条连接，做一次路径验证（PATH_CHALLENGE / PATH_RESPONSE）防止地址伪造后切换过去，并重置拥塞控制状态。为防止被跟踪，迁移时会换用一个新的 Connection ID。', f: [
        { q: '四层负载均衡按四元组哈希，迁移后会不会被分到另一台服务器？', a: '会，所以支持 QUIC 的负载均衡要按 Connection ID 路由。通常让服务端在自己生成的 ID 里编码服务器编号，LB 解出来转发到同一台。' },
      ] },
    ],
    refs: [['RFC 768：UDP', 'https://www.rfc-editor.org/rfc/rfc768'], ['RFC 9000：QUIC 传输', 'https://www.rfc-editor.org/rfc/rfc9000'], ['RFC 9001：QUIC 与 TLS', 'https://www.rfc-editor.org/rfc/rfc9001'], ['RFC 9002：QUIC 丢包检测与拥塞控制', 'https://www.rfc-editor.org/rfc/rfc9002']],
  });

  CS.field('udp-header', {
    title: 'UDP 首部',
    rows: [
      { n: '源端口', b: 16, tone: 'blue', d: '不需要对方回复时可以填 0。' },
      { n: '目的端口', b: 16, tone: 'orange', d: '标识对端进程。' },
      { n: '长度', b: 16, d: '首部加数据的总字节数，最小 8。' },
      { n: '校验和', b: 16, d: '覆盖伪首部、首部和数据。IPv4 里可以填 0 表示不校验；IPv6 没有首部校验和，所以 UDP 校验和**必须**计算。' },
    ],
  });

  /* ---------- 队头阻塞 ---------- */
  const PK = [[1, 'B'], [2, 'A'], [3, 'C'], [4, 'B'], [5, 'A'], [6, 'C']], TN = { A: 'blue', B: 'green', C: 'orange' }, LY = { A: 106, B: 206, C: 306 };
  CS.demo('hol', {
    title: '丢一个包：TCP 与 QUIC 的区别', size: [920, 420],
    options: [{ key: 'm', label: '传输', choices: [['tcp', 'HTTP/2 over TCP'], ['quic', 'HTTP/3 over QUIC']] }],
    intro: '三种颜色是三条流（比如三张图片）。编号是发送顺序，2 号包会在路上丢失。',
    setup(s, o) {
      s.n.a = s.host(70, 206, 'server', { label: '服务器', tone: 'orange' });
      s.line(104, 206, 428, 206, { dash: true, lw: 1.5 });
      s.panel(430, 40, 230, 336, o.m === 'tcp' ? '内核 TCP 接收队列（只有一条）' : 'QUIC 接收端（每条流各排各的）');
      s.panel(700, 40, 200, 336, '交给浏览器');
      if (o.m === 'quic') for (const k in LY) { s.line(446, LY[k] + 34, 646, LY[k] + 34, { tone: TN[k], lw: 2 }); }
      for (const k in LY) { s.text(716, LY[k] - 26, '流 ' + k, { size: 13.5, weight: 700, anchor: 'start', tone: TN[k] }); s.box(800, LY[k] + 10, 172, 44, { dash: true, r: 6, tone: 'gray' }); }
      s.d.p = {}; s.d.cnt = { A: 0, B: 0, C: 0 };
      s.slot = n => (o.m === 'tcp' ? [462 + ((n - 1) % 3) * 66, n <= 3 ? 150 : 230] : (() => { const [, f] = PK[n - 1]; const i = PK.filter((q, j) => q[1] === f && j < n - 1).length; return [490 + i * 70, LY[f] + 10]; })());
      s.recv = async n => { const f = PK[n - 1][1], [x, y] = s.slot(n); const p = s.packet(110, 206, String(n), { tone: TN[f], w: 44, size: 15 }); s.d.p[n] = p; await p.to({ x, y }, 700); };
      s.give = async n => { const f = PK[n - 1][1], i = s.d.cnt[f]++; await s.d.p[n].to({ x: 754 + i * 56, y: LY[f] + 10 }, 450); };
    },
    steps: o => [
      { t: '服务器按 1 到 6 的顺序发出', d: '三条流的数据交错着发，这就是多路复用。', async run(s) { await s.recv(1); await s.give(1); } },
      { t: '2 号包在路上丢了', d: '它属于流 A。', async run(s) { await s.fly(s.n.a, [420, 206], { label: '2', tone: 'blue', lost: 0.6, w: 44, size: 15 }); } },
      { t: '3 到 6 号包陆续到达', d: o.m === 'tcp' ? '它们都已经在内核里了，但 TCP 只认字节流的顺序：==2 号没到，后面的一个都不能交给应用==。流 B 和流 C 明明数据齐全，也得陪着等。' : '每条流独立排序。流 B 和流 C 的数据是完整的，**立刻交给浏览器**；只有流 A 的 5 号要等 2 号。', async run(s) { const h = s.slot(2); s.d.hole = s.box(h[0], h[1], 48, 28, { label: '?', tone: 'red', dash: true, size: 15 }); for (const n of [3, 4, 5, 6]) { await s.recv(n); if (o.m === 'quic' && n !== 5) await s.give(n); } if (o.m === 'tcp') s.d.w = s.text(545, 300, '全部在等 2 号', { size: 16, weight: 700, tone: 'red' }); else s.d.w = s.text(545, 352, '只有流 A 在等', { size: 14, weight: 700, tone: 'yellow' }); } },
      { t: '2 号重传到达', d: o.m === 'tcp' ? '缺口补上，积压的数据一次性放行。浏览器感受到的是**所有图片一起卡住，然后一起出现**。' : '流 A 补齐。整个过程中，流 B 和流 C 完全没有受影响。', async run(s) { s.d.hole.out(150); await s.recv(2); s.d.w.out(200); for (const n of o.m === 'tcp' ? [2, 3, 4, 5, 6] : [2, 5]) await s.give(n); s.check(884, 352); } },
    ],
  });

  /* ---------- 握手对比 ---------- */
  const COL = [
    { t: 'TCP + TLS 1.2', m: [['SYN', 'SYN+ACK', 'blue'], ['ClientHello', '证书等', 'purple'], ['密钥交换', '完成', 'purple'], ['GET', '200', 'green']] },
    { t: 'TCP + TLS 1.3', m: [['SYN', 'SYN+ACK', 'blue'], ['ClientHello', '证书 + 完成', 'purple'], ['GET', '200', 'green']] },
    { t: 'QUIC 首次连接', m: [['Initial', '证书 + 完成', 'purple'], ['GET', '200', 'green']] },
    { t: 'QUIC 0-RTT 恢复', m: [['Initial + GET', '200', 'green']] },
  ];
  CS.demo('quic-hs', {
    title: '从零到首个响应，各要几个 RTT', size: [920, 440],
    intro: '四组同时开始。左边竖线是客户端，右边是服务器，每一步是 1 个 RTT。',
    setup(s) {
      COL.forEach((c, i) => { const x = 40 + i * 222; s.text(x + 88, 26, c.t, { size: 15, weight: 700 }); s.line(x, 50, x, 420, { lw: 2.5, tone: 'blue' }); s.line(x + 176, 50, x + 176, 420, { lw: 2.5, tone: 'orange' }); });
      for (let r = 1; r <= 4; r++) { s.line(28, 50 + r * 88, 892, 50 + r * 88, { dash: true, lw: 1, tone: 'gray' }); }
    },
    steps: [1, 2, 3, 4].map(r => ({
      t: '第 ' + r + ' 个 RTT', d: ['0-RTT 在第一个包里就带上了请求，**1 个 RTT 后拿到响应**。QUIC 首次连接把传输握手和加密握手合在一起。TCP 那两组还只完成了三次握手。', 'QUIC 首次连接拿到响应。TCP + TLS 1.3 刚完成加密握手。', 'TCP + TLS 1.3 拿到响应。TLS 1.2 的密钥交换才做完。', 'TCP + TLS 1.2 最后完成，用了 **4 个 RTT**。RTT 为 150 ms 时，它比 0-RTT 慢了将近半秒。'][r - 1],
      async run(s) {
        const y = 50 + (r - 1) * 88, ps = [];
        COL.forEach((c, i) => {
          const m = c.m[r - 1], x = 40 + i * 222; if (!m) return;
          ps.push((async () => { await s.arrow([x + 5, y + 4], [x + 171, y + 42], { tone: m[2], label: m[0], ms: 700, pad: 0, ly: 2 }); await s.arrow([x + 171, y + 46], [x + 5, y + 84], { tone: m[2], label: m[1], ms: 700, pad: 0, ly: 2 }); if (r === c.m.length) { const b = s.box(x + 88, y + 112, 150, 34, { label: '完成：' + r + ' RTT', tone: 'green', size: 14 }); if (!s.instant) b.pop(); } })());
        });
        await Promise.all(ps);
      },
    })),
  });

  /* ---------- 连接迁移 ---------- */
  CS.demo('migrate', {
    title: '走出家门，Wi-Fi 切到 5G', size: o => [920, o.m === 'tcp' ? 424 : 400],
    options: [{ key: 'm', label: '协议', choices: [['tcp', 'TCP'], ['quic', 'QUIC']] }],
    intro: '正在下载文件，手机从 Wi-Fi 切换到蜂窝网络，IP 地址随之改变。',
    setup(s, o) {
      s.n.p = s.host(110, 120, 'phone', { label: '手机', sub: '192.0.2.10', tone: 'blue', k: 1.4 }); s.n.w = s.host(400, 80, 'wifi', { label: '家里 Wi-Fi' }); s.n.g = s.host(400, 236, 'cloud', { label: '5G 基站' }).set({ o: 0.4 }); s.n.s = s.host(800, 150, 'server', { label: '服务器', tone: 'orange', k: 1.4 });
      s.link(s.n.p, s.n.w); s.link(s.n.w, s.n.s); s.link(s.n.p, s.n.g); s.link(s.n.g, s.n.s);
      s.d.t = s.table(150, 312, { title: '服务器如何认出这条连接', cols: [{ w: 400, t: o.m === 'tcp' ? '四元组' : 'Connection ID' }, { w: 190, t: '状态' }], min: 1 });
      s.d.r = s.d.t.add([o.m === 'tcp' ? '192.0.2.10:5000 → 93.184.216.34:443' : '0x7f3a9c21（与 IP 无关）', '传输中'], { tone: 'green', anim: false });
    },
    steps: o => [
      { t: '通过 Wi-Fi 正常传输', d: o.m === 'tcp' ? '服务器用源 IP、源端口、目的 IP、目的端口这**四元组**来认连接。' : '服务器用握手时协商的 **Connection ID** 来认连接，它写在每个 QUIC 包里。', async run(s) { for (let i = 0; i < 2; i++) await s.fly(s.n.s, s.n.p, { via: [s.n.w], label: '数据', tone: 'orange', ms: 800 }); } },
      { t: '离开家，手机切到 5G，IP 变了', d: '新地址是 {198.51.100.77}。', async run(s) { s.n.w.dim(0.35); s.n.g.dim(1); await s.n.p.shake(); s.n.p.sub('198.51.100.77'); } },
      o.m === 'tcp'
        ? { t: '四元组对不上，连接作废', d: '服务器查不到 {198.51.100.77} 对应的连接，回 RST。应用只能重新三次握手、TLS 握手，再从断点续传。用户看到的就是**卡一下**。', async run(s) { await s.fly(s.n.p, s.n.s, { via: [s.n.g], label: 'ACK', tone: 'blue', ms: 800 }); s.d.r.put(1, '找不到').tone('red'); await s.fly(s.n.s, s.n.p, { via: [s.n.g], label: 'RST', tone: 'red', ms: 800 }); s.d.t.add(['198.51.100.77:6100 → 93.184.216.34:443', '重新握手…'], { tone: 'yellow' }); } }
        : { t: '服务器认出了 Connection ID', d: 'IP 变了但 ID 对得上，是同一条连接。密钥、流的偏移全都还在。', async run(s) { await s.fly(s.n.p, s.n.s, { via: [s.n.g], label: 'ID 7f3a…', tone: 'blue', ms: 800 }); await s.d.r.to({ x: 6 }, 100).then(n => n.to({ x: 0 }, 140)); } },
      o.m === 'tcp'
        ? { t: '断线重连的代价', d: '地铁里、电梯口、走进走出办公楼，每次切网都要来一遍。长连接应用只能在上层做重连和补偿。', async run(s) { for (let i = 0; i < 2; i++) { await s.fly(s.n.p, s.n.s, { via: [s.n.g], label: ['SYN', 'TLS'][i], tone: 'blue', ms: 500 }); await s.fly(s.n.s, s.n.p, { via: [s.n.g], label: ['SYN+ACK', '证书'][i], tone: 'orange', ms: 500 }); } s.d.t.rows[1].put(1, '重新开始'); } }
        : { t: '验证新路径后继续传', d: '服务器先发一个随机数到新地址，对方原样带回才算数，防止有人伪造地址引流。然后==从断点接着传，应用层毫无感觉==。', async run(s) { await s.fly(s.n.s, s.n.p, { via: [s.n.g], label: 'PATH_CHALLENGE', tone: 'purple', ms: 700 }); await s.fly(s.n.p, s.n.s, { via: [s.n.g], label: 'PATH_RESPONSE', tone: 'purple', ms: 700 }); await s.fly(s.n.s, s.n.p, { via: [s.n.g], label: '数据', tone: 'orange', ms: 700 }); s.check(160, 80); } },
    ],
  });
})();
