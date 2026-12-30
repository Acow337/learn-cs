(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'link-arp', line: 'N', no: 3, freq: 2,
    name: '链路层：MAC、ARP 与交换机', short: 'ARP 与交换机', en: 'Link Layer, ARP & Switching', kw: '以太网 帧 CSMA/CD CRC VLAN 广播域 冲突域 免费ARP',
    sum: '同一个局域网里，两台机器到底怎么找到对方。',
    lead: 'IP 地址告诉你目的地，但网线只认 MAC 地址。这一站讲清楚两件事：交换机怎么知道该往哪个口送，以及主机怎么把 IP 翻译成 MAC。',
    tldr: [
      'MAC 地址 48 位，前 24 位是厂商号；全 F 是广播地址。',
      '交换机**自学习**：看源 MAC 记端口，看目的 MAC 查表转发；查不到就**泛洪**。',
      'ARP 用==广播问、单播答==：谁是 192.168.1.30？我是，MAC 是 cc。',
      '访问外网时，ARP 问的是**默认网关**的 MAC，不是目标服务器的。',
      'ARP 没有任何身份验证，所以存在 ARP 欺骗；防御靠静态绑定、交换机 DAI、上层用 TLS。',
      '以太网最小帧长 64 字节，来自 CSMA/CD：发送时间必须 ≥ 2 倍最大传播时延，否则发现不了冲突。',
      '链路层 FCS 出错**直接丢帧，不重传**；可靠性由 TCP 负责。Wi-Fi 例外，有链路层确认重传。',
      '交换机隔离冲突域，路由器（和 VLAN）隔离广播域。',
    ],
    body: String.raw`
## 以太网帧长什么样

@fields eth-frame

- **目的 MAC 放在最前面**，这样交换机读完前 6 个字节就能决定转发口（直通式交换）。
- **类型字段**告诉上层里面装的是什么：{0x0800} 是 IPv4，{0x86DD} 是 IPv6，{0x0806} 是 ARP。
- **FCS** 是 CRC32。它能检测传输中的比特翻转，但检测到错误时==只是静默丢弃，不会通知发送方==。

## 交换机自学习 + ARP 解析

交换机刚上电时 MAC 表是空的，主机的 ARP 缓存也是空的。看它们怎么在一次通信里把表填满。右上角可以切换三种场景。

@demo arp

:::key 为什么请求用广播、应答用单播
发请求时不知道对方的 MAC，只能喊给所有人听。应答时已经从请求里拿到了提问者的 MAC，没必要再打扰别人。
:::

### ARP 缓存与免费 ARP

- 缓存有时效。Linux 里条目默认 15～45 秒（基准 30 秒加随机）后从 REACHABLE 变成 STALE，再用到时才重新确认；Windows 也类似。{ip neigh} 可以查看。
- **免费 ARP**（Gratuitous ARP）是主机主动广播「这个 IP 是我的」，用来检测地址冲突，也用来在**主备切换**后让全网更新缓存。Keepalived 的 VIP 漂移就靠它：新主机一广播，交换机和邻居立刻把流量转过来。

## 冲突、最小帧长与 CSMA/CD

早期以太网是一根总线，大家抢着用。CSMA/CD 的规则是：先听后发，边发边听，冲突就停，随机重试。关键问题是：**我发完了却没听到冲突，能放心吗？** 看时空图就明白了。

@demo csma

所以必须保证「发完之前，最远处的冲突信号一定能传回来」，即：

> 帧长 ÷ 速率 ≥ 2 × 最大传播时延

10 Mbps 以太网规定争用期 51.2 μs，换算出 512 bit，也就是 **64 字节**。冲突后按截断二进制指数退避：第 n 次冲突，从 0 到 2^min(n,10) − 1 里随机选一个倍数等待，16 次仍失败就放弃上报。

| | CSMA/CD（有线，历史） | CSMA/CA（Wi-Fi） |
|---|---|---|
| 思路 | 冲突了再处理 | 尽量避免冲突 |
| 为什么 | 有线可以边发边听 | 无线发射功率远大于接收，边发边听很难；还有隐藏终端问题 |
| 手段 | 检测到冲突发干扰信号并退避 | 发送前就随机退避、RTS/CTS 预约、**每帧都要 ACK** |
| 现状 | 全双工交换机下已不使用 | 一直在用 |

## 冲突域、广播域与 VLAN

| 设备 | 层 | 隔离冲突域 | 隔离广播域 |
|---|---|---|---|
| 集线器 | 物理层 | 否 | 否 |
| 交换机 | 链路层 | **是**，每口一个 | 否 |
| 路由器 | 网络层 | 是 | **是** |
| 划了 VLAN 的交换机 | 链路层 | 是 | **是**，每个 VLAN 一个 |

VLAN 在以太网头里插入 4 字节的 802.1Q 标签，其中 VLAN ID 占 12 位，可用 1 到 4094。云厂商租户太多不够用，于是有了 VXLAN：把二层帧整个装进 UDP（端口 4789），用 24 位的 VNI 支持约 1600 万个隔离网络。容器网络里 Flannel 的 vxlan 模式就是它。

:::deep 交换机之间成环怎么办
广播帧没有 TTL，环路里会无限复制，几秒内打满带宽，这叫**广播风暴**。生成树协议 STP 通过选根桥、阻塞冗余端口把物理上的环变成逻辑上的树；收敛慢（几十秒），后来有了 RSTP。数据中心现在多用三层 Clos 组网加 ECMP，从架构上避免二层大环。
:::
`,
    myths: [
      { s: '交换机收到目的 MAC 不在表里的帧，会把它丢掉。', v: false, w: '会**泛洪**到除来源口以外的所有口。目标主机回应后，交换机才学到它在哪个口。' },
      { s: '链路层用 CRC 发现帧出错后，会要求对方重传。', v: false, w: '以太网只丢弃，不重传。重传由 TCP 这样的上层负责。Wi-Fi 因为误码率高，才在链路层做了 ACK 和重传。' },
      { s: '主机访问 8.8.8.8 之前，会先用 ARP 查 8.8.8.8 的 MAC。', v: false, w: '8.8.8.8 不在本网段，ARP 广播也出不了路由器。主机查的是默认网关的 MAC。' },
    ],
    qa: [
      { lv: 3, q: '说说 ARP 的工作过程。', a: '主机要给同网段的某个 IP 发数据，先查本地 ARP 缓存；没有就在局域网内**广播** ARP 请求（目的 MAC 全 F），内容是「谁是这个 IP，请告诉我」。所有主机都收到，只有 IP 匹配的主机**单播**回复自己的 MAC。提问者写入缓存，再封装以太网帧发送。', f: [
        { q: 'ARP 属于哪一层？', a: '它直接封装在以太网帧里（类型 0x0806），没有 IP 头；但它又处理 IP 地址。通常说它介于链路层和网络层之间，教材多归到网络层。能说清封装关系比记结论重要。' },
        { q: 'ARP 欺骗是什么原理？怎么防？', a: 'ARP 无状态也无认证，主机收到应答就更新缓存，哪怕自己没问过。攻击者不断发「网关的 IP 对应我的 MAC」，受害者的流量就先经过攻击者。防御：网关静态绑定、交换机开动态 ARP 检测（DAI，配合 DHCP Snooping）、划分 VLAN，以及**用 HTTPS 保证就算被中间转发也看不到、改不了内容**。' },
        { q: 'IPv6 还用 ARP 吗？', a: '不用。IPv6 用邻居发现协议 NDP，跑在 ICMPv6 上，用**组播**而不是广播，只打扰少数主机。' },
      ] },
      { lv: 2, q: '交换机的 MAC 地址表是怎么来的？表满了会怎样？', a: '收到帧时把「源 MAC → 入端口」写进表里并刷新老化时间（常见 300 秒）；转发时查目的 MAC。表满后新地址学不进去，发往它们的帧只能泛洪，交换机退化得像集线器。**MAC 泛洪攻击**就是故意灌满表来偷听，防御手段是端口安全：限制每个口能学的 MAC 数量。', f: [
        { q: '一台机器从 1 号口拔下来插到 5 号口，会断网吗？', a: '新口一发帧，交换机就把该 MAC 更新到 5 号口，立即恢复。如果它一直不主动发包，别人发给它的帧在表项老化前会送错口；所以系统插线后通常会发免费 ARP。' },
      ] },
      { lv: 1, q: '以太网为什么规定最小帧长 64 字节？', a: '为了保证冲突能被发送方检测到。帧太短的话，冲突信号还没传回来，自己已经发完并停止监听了，会误以为发送成功。10 Mbps 下按最大往返 51.2 μs 算，正好 512 bit。', f: [
        { q: '现在都是全双工交换，不会冲突了，为什么还保留 64 字节？', a: '兼容性。帧格式已经写进所有硬件和协议里，改动收益很小。千兆半双工曾用载波扩展来兼容它，实际很少有人用。' },
      ] },
    ],
    refs: [['RFC 826：ARP', 'https://www.rfc-editor.org/rfc/rfc826'], ['RFC 7348：VXLAN', 'https://www.rfc-editor.org/rfc/rfc7348'], ['RFC 5227：IPv4 地址冲突检测', 'https://www.rfc-editor.org/rfc/rfc5227']],
  });

  CS.field('eth-frame', {
    title: '以太网 II 帧（点字段看说明）', ruler: false, bits: 32, minW: 640,
    rows: [
      { n: '目的 MAC', b: 48, span: 6, len: '6 字节', tone: 'purple', h: 58, d: '下一跳网卡的地址。第一个字节的最低位为 1 表示组播，全 {F} 表示广播。放在最前面，方便交换机尽早查表。' },
      { n: '源 MAC', b: 48, span: 6, len: '6 字节', tone: 'purple', h: 58, d: '发送这一帧的网卡。交换机靠它**学习**「这个地址在哪个口」。' },
      { n: '类型', b: 16, span: 4, len: '2 字节', tone: 'yellow', h: 58, d: '标明载荷属于哪个上层协议：{0x0800} IPv4、{0x86DD} IPv6、{0x0806} ARP、{0x8100} 表示后面跟着 VLAN 标签。' },
      { n: '载荷（IP 包）', b: 368, span: 12, len: '46–1500 字节', tone: 'blue', h: 58, d: '上限 1500 就是常说的 **MTU**。不足 46 字节要补零，保证整帧不小于 64 字节。' },
      { n: 'FCS', b: 32, span: 4, len: '4 字节', tone: 'purple', h: 58, d: 'CRC32 校验值，覆盖从目的 MAC 到载荷的所有内容。接收方网卡硬件校验，错了就丢。抓包软件里通常看不到它，因为网卡已经剥掉了。' },
    ],
  });

  /* ---------- 交换机与 ARP ---------- */
  const HP = { A: [130, 96, 'laptop', '主机 A', '.10 / aa'], B: [130, 300, 'laptop', '主机 B', '.20 / bb'], C: [760, 96, 'laptop', '主机 C', '.30 / cc'], R: [760, 300, 'router', '网关 R', '.1 / ee'] };
  const PORT = { A: 1, B: 2, C: 3, R: 4 };
  CS.demo('arp', {
    title: 'ARP 解析与交换机自学习',
    size: [920, 500],
    options: [{ key: 'm', label: '场景', choices: [['same', '同网段'], ['cross', '访问外网'], ['spoof', 'ARP 欺骗']] }],
    intro: '四台设备接在一台交换机上，网段 192.168.1.0/24。两张表一开始都是空的。',
    setup(s, o) {
      s.n.sw = s.host(445, 198, 'switch', { label: '交换机', k: 1.7 });
      for (const k in HP) { const [x, y, ic, l, sub] = HP[k]; s.n[k] = s.host(x, y, k === 'B' && o.m === 'spoof' ? 'hacker' : ic, { label: k === 'B' && o.m === 'spoof' ? '攻击者 B' : l, sub, tone: k === 'B' && o.m === 'spoof' ? 'red' : k === 'R' ? 'orange' : null }); s.link(s.n[k], s.n.sw, { pad: 6 }); }
      s.text(290, 122, '1', { size: 13, weight: 700, cls: 'halo' }); s.text(290, 276, '2', { size: 13, weight: 700, cls: 'halo' }); s.text(600, 122, '3', { size: 13, weight: 700, cls: 'halo' }); s.text(600, 276, '4', { size: 13, weight: 700, cls: 'halo' });
      if (o.m !== 'same') { s.n.net = s.host(872, 404, 'cloud', { label: '8.8.8.8', k: 1 }); s.link(s.n.R, s.n.net); }
      s.d.mac = s.table(352, 312, { title: '交换机 MAC 表', cols: [{ w: 100, t: 'MAC' }, { w: 88, t: '端口' }], min: 4 });
      s.d.arp = s.table(30, 388, { title: 'A 的 ARP 缓存', cols: [{ w: 150, t: 'IP' }, { w: 90, t: 'MAC' }], min: 2 });
      s.learn = async h => { const mac = HP[h][4].slice(-2); if (!s.d.mac.rows.some(r => r.vals[0] === mac)) { s.d.mac.add([mac, String(PORT[h])], { tone: 'green' }); await s.wait(350); } };
      s.send = (from, to, label, tone, o2 = {}) => s.fly(s.n[from], s.n[to], { label, tone, ms: 620, ...o2 });
      s.flood = async (from, label, tone) => { await Promise.all(Object.keys(HP).filter(k => k !== from).map(k => s.send('sw', k, label, tone))); };
      s.rel = async (from, to, label, tone) => { await s.send(from, 'sw', label, tone); await s.learn(from); await s.send('sw', to, label, tone); };
    },
    steps: o => {
      const who = o.m === 'same' ? 'C' : 'R', ip = who === 'C' ? '192.168.1.30' : '192.168.1.1', mac = who === 'C' ? 'cc' : 'ee';
      const base = [
        o.m === 'same'
          ? { t: 'A 要发给 C：先判断是不是一个网段', d: 'A 用子网掩码 {/24} 一比，{192.168.1.30} 和自己同网段，可以直接送达。缺的是 C 的 MAC，查 ARP 缓存：没有。', async run(s) { s.n.A.tone('blue'); s.n.C.tone('orange'); await s.n.A.pulse(2); } }
          : { t: 'A 要访问 8.8.8.8：不在一个网段', d: '掩码一比就知道对方在外面，要交给**默认网关** {192.168.1.1}。所以 A 需要的是网关的 MAC，==不是 8.8.8.8 的 MAC==。', async run(s) { s.n.A.tone('blue'); await s.n.net.pulse(1); await s.n.R.pulse(2); } },
        { t: '广播 ARP 请求', d: '目的 MAC 写 {ff:ff:ff:ff:ff:ff}，内容是「谁是 {' + ip + '}？请告诉 {192.168.1.10}（aa）」。帧先到交换机。', async run(s) { await s.send('A', 'sw', '谁是 .' + ip.split('.')[3] + '？', 'yellow'); } },
        { t: '交换机学到第一条：aa 在 1 号口', d: '交换机看**源 MAC** 就知道 aa 在 1 号口，记进表里。学习不需要任何专门的协议，来一帧学一帧。', async run(s) { await s.learn('A'); await s.n.sw.pulse(1); } },
        { t: '广播帧：从其余所有口泛洪', d: '目的是广播地址，除了来的 1 号口，其他口都送一份。这就是「广播域」：同一个二层网络里谁都会被打扰。', async run(s) { await s.flood('A', '谁是？', 'yellow'); } },
        { t: '只有被问到的主机单播回答', d: '其他主机发现问的不是自己，丢弃。' + (who === 'C' ? 'C' : '网关') + ' 顺手记下 A 的 IP 和 MAC，然后**单播**回复「我是，我的 MAC 是 ' + mac + '」。', async run(s) { ['B', 'C', 'R'].filter(k => k !== who).forEach(k => s.n[k].dim(0.4)); await s.send(who, 'sw', '我是 ' + mac, 'green'); await s.learn(who); } },
        { t: '交换机查表，精准送到 1 号口', d: '目的 MAC 是 aa，表里有，直接从 1 号口出去，B 完全不知道发生了什么。A 收到后写进 ARP 缓存。', async run(s) { await s.send('sw', 'A', '我是 ' + mac, 'green'); s.d.row = s.d.arp.add([ip, mac], { tone: 'green' }); ['B', 'C', 'R'].forEach(k => s.n[k].dim(1)); } },
        o.m === 'same'
          ? { t: '之后的数据帧直接送达', d: '目的 MAC = cc，目的 IP = {192.168.1.30}。交换机两边都学到了，后续通信全是点到点，不再广播。', async run(s) { for (let i = 0; i < 2; i++) { await s.send('A', 'sw', '数据', 'blue'); await s.send('sw', 'C', '数据', 'blue'); } } }
          : { t: '数据帧：目的 MAC 是网关，目的 IP 是 8.8.8.8', d: '==两个地址指向不同的设备==，这正是二层和三层分工的体现。网关拆掉帧头，按 IP 继续往外转发。', async run(s) { await s.send('A', 'sw', '→ 8.8.8.8', 'blue'); await s.send('sw', 'R', '→ 8.8.8.8', 'blue'); await s.fly(s.n.R, s.n.net, { label: '→ 8.8.8.8', tone: 'blue', ms: 500 }); } },
      ];
      if (o.m === 'spoof') base.push(
        { t: '攻击者主动发假应答', d: 'B 没被问也可以发 ARP 应答：「{192.168.1.1} 的 MAC 是 bb」。ARP 协议==不验证身份，也不检查自己有没有问过==。', async run(s) { s.n.B.tone('red'); await s.send('B', 'sw', '.1 是 bb', 'red'); await s.learn('B'); await s.send('sw', 'A', '.1 是 bb', 'red'); s.d.row.put(1, 'bb').tone('red'); await s.n.A.shake(); } },
        { t: 'A 的外网流量全部先到攻击者', d: 'A 以为 bb 就是网关。B 再转发给真正的网关，A 上网一切正常，毫无察觉，这就是**中间人**位置。', async run(s) { await s.send('A', 'sw', '→ 8.8.8.8', 'blue'); await s.send('sw', 'B', '→ 8.8.8.8', 'red'); await s.n.B.pulse(1); await s.send('B', 'sw', '→ 8.8.8.8', 'red'); await s.send('sw', 'R', '→ 8.8.8.8', 'red'); } },
        { t: '防御：别信二层，靠上层加密', d: '交换机开 DAI、静态绑定网关可以挡住大部分。更根本的是用 **HTTPS**：攻击者拿不出合法证书，就算流量全经过他，也读不懂、改不了。', async run(s) { s.d.row.put(1, 'ee（静态）').tone('green'); await s.send('A', 'sw', '密文', 'purple'); await s.send('sw', 'R', '密文', 'purple'); s.check(840, 262); } });
      return base;
    },
  });

  /* ---------- CSMA/CD 时空图 ---------- */
  CS.demo('csma', {
    title: '为什么最小帧长要覆盖一个往返',
    size: [920, 470],
    options: [{ key: 'f', label: '帧长', choices: [['short', '帧太短'], ['ok', '帧够长']], value: 'short' }],
    intro: '横轴是电缆上的位置，纵轴向下是时间。斜线是信号在电缆上传播。τ 是从 A 到 B 的传播时延。',
    setup(s) {
      s.d.x = [200, 700]; const [a, b] = s.d.x;
      s.host(a, 44, 'laptop', { label: '', k: 0.9 }); s.host(b, 44, 'laptop', { label: '', k: 0.9 });
      s.text(a - 60, 44, 'A', { size: 20, weight: 700 }); s.text(b + 60, 44, 'B', { size: 20, weight: 700 });
      s.line(a, 78, b, 78, { lw: 6, tone: 'gray' }); s.text(450, 62, '最长的一段电缆', { size: 13, cls: 'mut' });
      s.line(a, 78, a, 440, { lw: 2, tone: 'gray' }); s.line(b, 78, b, 440, { lw: 2, tone: 'gray' });
      for (const [y, t] of [[100, '0'], [240, 'τ'], [380, '2τ']]) { s.line(a - 8, y, b + 8, y, { dash: true, lw: 1, tone: 'gray' }); s.text(a - 116, y, t, { size: 16, weight: 700, cls: 'mut' }); }
    },
    steps: o => {
      const long = o.f === 'ok', endA = long ? 392 : 190;
      const front = (s, x0, y0, x1, y1, tone) => s.arrow([x0, y0], [x1, y1], { tone, lw: 3, ms: 900 });
      return [
        { t: 'A 听到线路空闲，开始发送', d: '信号以约 2/3 光速往 B 传，到达 B 需要时间 τ。左边的色条表示 A **正在发送**的时间段。', async run(s) { const r = s.group(192, 100, {}).tone('blue'); const q = CS.S('rect', { x: -10, width: 14, height: 0, rx: 3, class: 'bx solid' }, r.el); s.d.q = q; await Promise.all([front(s, 200, 100, 676, 233, 'blue'), s.tween(900, k => q.setAttribute('height', (endA - 100) * Math.min(1, k * (long ? 0.5 : 1))))]); } },
        { t: '信号快到时，B 也听到空闲，开始发送', d: 'A 的信号还差一点点才到 B，B 监听到的仍然是空闲，于是也发了。', async run(s) { const r = s.group(716, 228, {}).tone('orange'); CS.S('rect', { x: -10, width: 14, height: 34, rx: 3, class: 'bx solid' }, r.el); if (!s.instant) r.pop(); s.text(736, 236, 'B 开始发送', { size: 13.5, anchor: 'start', tone: 'orange' }); await s.wait(500); } },
        { t: '冲突发生在 B 附近', d: 'B 立刻发现冲突，停止发送并发出干扰信号。但冲突信号要再走 τ 才能传回 A。', async run(s) { s.cross(680, 234); s.text(736, 262, 'B 检测到冲突', { size: 13.5, anchor: 'start', tone: 'red' }); await front(s, 676, 238, 204, 378, 'red'); } },
        long
          ? { t: 'A 在发送期间收到冲突信号，能检测到', d: 'A 从开始发送到收到冲突，最坏等 **2τ**。帧够长，此时还没发完，于是知道这帧作废，退避后重发。', async run(s) { await s.tween(500, k => s.d.q.setAttribute('height', 146 + (endA - 100 - 146) * k)); s.text(170, 352, 'A 仍在发送\n检测到冲突', { size: 13.5, anchor: 'end', tone: 'green' }); s.check(228, 402); } }
          : { t: 'A 早就发完了，误以为成功', d: '冲突信号回来时，A 已经停止发送，不再监听，==它会以为这帧顺利送达==。所以帧的发送时间不能短于 2τ，切到「帧够长」对比一下。', async run(s) { s.text(170, 180, 'A 发完，不再监听', { size: 13.5, anchor: 'end', tone: 'blue' }); s.text(170, 352, '冲突回来了\n没人在听', { size: 13.5, anchor: 'end', tone: 'red' }); s.cross(228, 402); await s.wait(300); } },
        { t: '由此推出 64 字节', d: '10 Mbps 以太网把 2τ 规定为 51.2 μs。10 Mbps × 51.2 μs = 512 bit = **64 字节**。短于它的帧叫碎片，一律丢弃。', async run(s) { s.text(450, 424, '最小帧长 = 速率 × 2τ = 10 Mbps × 51.2 μs = 64 字节', { size: 16, weight: 700, tone: 'yellow', cls: 'halo' }); await s.wait(200); } },
      ];
    },
  });
})();
