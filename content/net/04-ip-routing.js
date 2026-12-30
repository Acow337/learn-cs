(() => {
  const CS = window.CS, { el, inline } = CS;

  CS.chapter({
    id: 'ip-routing', line: 'N', no: 4, freq: 2,
    name: 'IP 地址、子网与路由', short: 'IP 与路由', en: 'IP Addressing & Routing', kw: 'CIDR 子网掩码 最长前缀匹配 分片 OSPF BGP RIP IPv6 TTL Dijkstra',
    sum: '掩码怎么算、路由表怎么查、包太大怎么切、路由表又是谁填的。',
    lead: '网络层只做一件事：把包从一台主机尽力送到另一台主机，不保证到、不保证顺序、不保证不重复。所有的可靠性都留给上层。这一站把地址、路由、分片三件事彻底算明白。',
    tldr: [
      'IPv4 地址 32 位 = 网络号 + 主机号，{/24} 表示前 24 位是网络号。',
      '可用主机数 = 2^主机位 − 2（去掉全 0 网络地址和全 1 广播地址；{/31} 点对点链路例外）。',
      '私有地址：{10.0.0.0/8}、{172.16.0.0/12}、{192.168.0.0/16}。',
      '查路由用==最长前缀匹配==：多条都匹配时，掩码最长的最具体，优先。',
      'TTL 每跳减 1，防止环路里无限转发；减到 0 丢包并回 ICMP 超时。',
      'IPv4 分片可以在途中路由器做，**只在目的主机重组**；丢一片整包作废。IPv6 路由器不分片。',
      'RIP 距离向量、OSPF 链路状态（Dijkstra）、BGP 路径向量，自治系统之间只用 BGP。',
      'IP 协议号：ICMP=1，TCP=6，UDP=17，OSPF=89。',
    ],
    body: String.raw`
## IPv4 首部逐字段

@fields ip-header

固定 20 字节，和 TCP 首部一样长。最值得记的是三组：**标识、标志、片偏移**管分片；**TTL** 防环路；**协议**决定交给谁。

## 子网与 CIDR

早年 IP 按 A、B、C 类固定切分，要么 1677 万个地址，要么 254 个，浪费严重。CIDR 让网络号可以是任意长度，写成 {地址/前缀长度}。拖动前缀看看边界怎么移动。

@demo subnet

判断两台主机能否直接通信，就是**各自与掩码做按位与，看结果是否相等**。相等走二层直达，不等交给网关。

| 特殊地址 | 用途 |
|---|---|
| {127.0.0.0/8} | 环回，整段都指向本机，不经过网卡 |
| {0.0.0.0} | 监听时表示「所有网卡」；路由表里 {0.0.0.0/0} 是默认路由 |
| {169.254.0.0/16} | 链路本地。DHCP 失败时的自动地址；云主机的元数据服务常用 {169.254.169.254} |
| {100.64.0.0/10} | 运营商级 NAT 专用 |
| {255.255.255.255} | 本网段广播 |

:::case 监听 127.0.0.1 和 0.0.0.0 的区别
服务绑在 {127.0.0.1:8080}，只有本机能访问；绑在 {0.0.0.0:8080}，所有网卡都能进来。容器里的服务绑 {127.0.0.1} 是经典故障：宿主机做了端口映射也访问不通，因为容器内的环回和宿主机不是同一个。
:::

## 路由表与最长前缀匹配

路由器收到包后拿目的 IP 和每条路由的前缀比较。可能同时有好几条匹配，==选掩码最长的那条==，因为它描述得最具体。点选不同的目的地址试试。

@demo lpm

Linux 上 {ip route get 8.8.8.8} 能直接看内核会选哪条。相同前缀长度时再比管理距离和度量值。

## 包比 MTU 大怎么办：分片

@demo frag

- **片偏移以 8 字节为单位**，所以除最后一片外，每片数据长度必须是 8 的倍数。
- 只有第一片带着 TCP/UDP 头。按端口过滤的防火墙看不到后续分片的端口，这也是很多网络直接丢弃分片的原因。
- 重组在**目的主机**完成。中途不重组，因为各片可能走不同的路。
- TCP 靠 MSS 避免分片；UDP 应用自己控制大小，常见做法是把载荷限制在 1200 到 1400 字节。

## 路由表是谁填的

小网络手工配静态路由，大网络跑路由协议。链路状态协议 OSPF 让每台路由器都拿到全网拓扑，再各自算最短路径。看 Dijkstra 怎么一步步扩展。

@demo dijkstra

| | RIP | OSPF | BGP |
|---|---|---|---|
| 类型 | 距离向量 | 链路状态 | 路径向量 |
| 范围 | 自治系统内，小型 | 自治系统内，大中型 | **自治系统之间** |
| 告诉谁什么 | 告诉**邻居**我的整张路由表 | 告诉**所有人**我连着谁、代价多少 | 告诉对等体我能到哪些前缀、经过哪些 AS |
| 度量 | 跳数，最多 15 | 带宽换算的代价 | 策略优先，AS 路径长度等 |
| 承载 | UDP 520 | IP 协议号 89 | TCP 179 |
| 弱点 | 坏消息传得慢（计数到无穷） | 计算和内存开销大，需要划区域 | 依赖信任，配置错误会造成全球性故障 |

:::deep BGP 出错有多严重
2021 年 10 月 Facebook 一次例行维护误断了骨干网，边缘的 DNS 服务器检测到连不上数据中心，就自动撤回了自己前缀的 BGP 通告。全世界都查不到去那里的路，Facebook、WhatsApp、Instagram 断服约 6 小时。前缀劫持也时有发生：别的 AS 错误地宣告了更长（更具体）的前缀，流量就被最长前缀匹配带跑了。RPKI 用签名证明「这个 AS 有权宣告这个前缀」，正在逐步普及。
:::

## IPv6 改了什么

- 地址 128 位，写成 8 组 16 进制，连续的 0 可以缩写一次 {::}。
- 首部固定 40 字节，==去掉了首部校验和，去掉了路由器分片==，可选项移到扩展首部，路由器处理更快。
- 没有广播，用组播和任播；ARP 换成基于 ICMPv6 的邻居发现；支持无状态自动配置（SLAAC）。
- 地址足够多，不再需要 NAT 来省地址。
`,
    myths: [
      { s: '一个 /24 网段最多能接 256 台主机。', v: false, w: '主机位 8 位有 256 个地址，但全 0 是网络地址、全 1 是广播地址，可分配 254 个。再扣掉网关通常剩 253。' },
      { s: 'IP 分片会在经过下一台路由器时重新拼好。', v: false, w: '只在**最终目的主机**重组。中途路由器不重组，因为各片可能走不同路径，而且重组需要缓存和定时器，成本太高。' },
      { s: 'IP 首部校验和保护了整个 IP 包的内容。', v: false, w: '只覆盖**首部**。数据部分由 TCP/UDP 校验和负责，链路上再由以太网 CRC 负责。' },
      { s: '路由表里同时匹配 10.0.0.0/8 和 10.1.0.0/16 时，选写在前面的那条。', v: false, w: '和顺序无关，按最长前缀匹配选 {/16}。' },
    ],
    qa: [
      { lv: 3, q: '什么是最长前缀匹配？路由器为什么这么选？', a: '目的 IP 可能同时匹配多条路由，选**掩码最长**的那条，因为它覆盖的地址范围最小、描述最具体。例如去 {10.1.2.3}，同时有 {0.0.0.0/0}、{10.0.0.0/8}、{10.1.2.0/24}，选 {/24}。这样既能用大前缀聚合路由，又能对局部做精细指定。', f: [
        { q: '几十万条路由，硬件怎么做到线速查找？', a: '高端设备用 **TCAM**，每个存储位可以是 0、1、任意，一次时钟并行比较所有条目，代价是贵且耗电。软件里用压缩前缀树，Linux 内核 IPv4 路由用的是 LC-trie。' },
        { q: '默认路由是什么？', a: '{0.0.0.0/0}，前缀长度为 0，任何地址都匹配，但因为最短，只有别的都不匹配时才轮到它。' },
      ] },
      { lv: 2, q: '给你 192.168.1.130/26，算出网络地址、广播地址和可用主机范围。', a: '主机位 32 − 26 = 6 位，块大小 64。130 落在 128 到 191 这一块。\n\n- 网络地址 {192.168.1.128}\n- 广播地址 {192.168.1.191}\n- 可用 {192.168.1.129} 到 {192.168.1.190}，共 **62** 个', f: [
        { q: '把一个 /24 平均分给 4 个部门，怎么分？', a: '借 2 位主机位，掩码变成 {/26}，得到 {.0}、{.64}、{.128}、{.192} 四个子网，每个 62 台可用。' },
        { q: '/31 能用吗？', a: '能，RFC 3021 允许在点对点链路上用 {/31}，两个地址都分给主机，没有网络地址和广播地址，专门用来省地址。' },
      ] },
      { lv: 2, q: 'IP 分片是怎么工作的？为什么要尽量避免？', a: '包超过出口 MTU 且 DF 位没置位时，路由器把数据部分切开，每片带自己的 IP 头，用相同**标识**、不同**片偏移**，除最后一片外 **MF=1**。目的主机按标识收齐再重组。\n\n要避免是因为：任一片丢失整包作废；重组占内存，可被攻击；只有首片有端口号，防火墙和负载均衡处理困难。', f: [
        { q: 'TCP 怎么避免 IP 分片？', a: '握手时用 MSS 限制段大小，并默认给 IP 包置 DF 位做路径 MTU 发现，中途放不下就收到 ICMP 并调小。' },
        { q: '一个 4000 字节的 IP 包（含 20 字节头）走 MTU 1500，切成几片？', a: '数据 3980 字节。每片最多装 1480（正好是 8 的倍数）。切成 1480、1480、1020 三片，偏移字段是 0、185、370，前两片 MF=1。' },
      ] },
      { lv: 1, q: 'RIP、OSPF 有什么区别？', a: 'RIP 是距离向量：定期把**整张路由表**发给**邻居**，只知道方向和距离，跳数最多 15，收敛慢。OSPF 是链路状态：把**自己的链路信息**泛洪给**区域内所有路由器**，人人都有完整拓扑，各自跑 Dijkstra，收敛快、支持大网络，但占更多 CPU 和内存。', f: [
        { q: 'RIP 的「坏消息传得慢」是什么？', a: '某网络断了，相邻路由器可能互相拿对方的过期信息更新自己，跳数一点点加到 16 才认为不可达，这叫**计数到无穷**。缓解手段是水平分割（不把从你学来的路由再告诉你）、毒性逆转、触发更新。' },
        { q: '自治系统之间为什么不用 OSPF？', a: '规模太大，拓扑泛洪扛不住；更关键的是 AS 之间讲究**策略**，比如不愿意替竞争对手转发流量，不愿暴露内部拓扑，最短路径不是首要目标。BGP 正是按策略选路。' },
      ] },
    ],
    refs: [['RFC 791：IPv4', 'https://www.rfc-editor.org/rfc/rfc791'], ['RFC 4632：CIDR', 'https://www.rfc-editor.org/rfc/rfc4632'], ['RFC 2328：OSPFv2', 'https://www.rfc-editor.org/rfc/rfc2328'], ['Meta 工程博客：2021-10-04 故障复盘', 'https://engineering.fb.com/2021/10/05/networking-traffic/outage-details/']],
  });

  CS.field('ip-header', {
    title: 'IPv4 首部（每行 32 位，点字段看说明）', at: 8,
    rows: [
      { n: '版本', b: 4, d: '4 表示 IPv4。' },
      { n: '首部长度', b: 4, d: '以 4 字节为单位。值为 5 就是 20 字节；最大 15，即 60 字节。' },
      { n: '区分服务', b: 8, d: '服务质量标记（DSCP），末两位是 **ECN**：路由器快堵了就打标记通知两端降速，不必靠丢包。' },
      { n: '总长度', b: 16, d: '首部加数据的字节数，最大 65535。以太网载荷不足 46 字节时会补零，接收方靠这个字段知道哪些是真数据。' },
      { n: '标识', b: 16, tone: 'yellow', d: '同一个包切出来的各片共用一个标识，用来归组。' },
      { n: '标志', b: 3, tone: 'yellow', d: '第 2 位 **DF** = 不许分片；第 3 位 **MF** = 后面还有片。第 1 位保留。' },
      { n: '片偏移', b: 13, tone: 'yellow', d: '这一片在原始数据中的位置，==单位是 8 字节==。13 位 × 8 正好能表示 65535。' },
      { n: 'TTL', b: 8, tone: 'red', d: '每经过一台路由器减 1，到 0 就丢弃并回 ICMP 超时。防止环路里的包永远转下去。Linux 默认 64，Windows 默认 128。' },
      { n: '协议', b: 8, tone: 'green', d: '载荷交给谁：1 = ICMP，6 = TCP，17 = UDP，89 = OSPF。' },
      { n: '首部校验和', b: 16, d: '只校验首部。TTL 每跳都变，所以每跳都要重算。IPv6 去掉了它。' },
      { n: '源 IP 地址', b: 32, tone: 'blue', d: '发送方地址。可以伪造（反射型 DDoS 就靠这个），所以运营商应该做源地址校验（BCP 38）。' },
      { n: '目的 IP 地址', b: 32, tone: 'blue', d: '路由器就看它查表。除了 NAT，全程不变。' },
      { n: '选项（可选，0–40 字节）', b: 32, d: '记录路由、时间戳等，现实中几乎不用，很多路由器会直接丢弃带选项的包。' },
    ],
  });

  /* ---------- 子网计算 ---------- */
  const toInt = s => { const p = s.trim().split('.'); if (p.length !== 4 || p.some(x => !/^\d{1,3}$/.test(x) || +x > 255)) return null; return p.reduce((a, x) => a * 256 + +x, 0); };
  const toIp = n => [24, 16, 8, 0].map(k => Math.floor(n / 2 ** k) % 256).join('.');
  CS.demo('subnet', {
    type: 'widget', title: '子网计算器：边界在哪一位',
    mount(root, api) {
      const v = {}, a = el('input', { type: 'text', value: '192.168.1.130', id: 'sn-a', inputmode: 'decimal', autocomplete: 'off' }), b = el('input', { type: 'text', value: '192.168.1.200', id: 'sn-b', inputmode: 'decimal', autocomplete: 'off' });
      const panel = el('div.d-panel', { style: { border: 0, padding: '0 0 12px' } }), bits = el('div.w-bits'), grid = el('div.w-grid'), same = el('div.w-out', { style: { marginTop: '10px' } });
      const draw = () => {
        const n = v.n, ip = toInt(a.value), ip2 = toInt(b.value);
        if (ip == null) { same.textContent = '第一个地址格式不对，应该是四个 0 到 255 的数字。'; bits.textContent = ''; grid.textContent = ''; return; }
        const size = 2 ** (32 - n), net = Math.floor(ip / size) * size, bc = net + size - 1, mask = 2 ** 32 - size;
        const bin = ip.toString(2).padStart(32, '0');
        bits.innerHTML = [0, 8, 16, 24].map(o => '<div>' + [...bin.slice(o, o + 8)].map((c, i) => '<i class="t-' + (o + i < n ? 'blue' : 'orange') + '">' + c + '</i>').join('') + '</div>').join('');
        const usable = n >= 31 ? (n === 31 ? 2 : 1) : size - 2;
        grid.innerHTML = [['子网掩码', toIp(mask)], ['网络地址', toIp(net)], ['广播地址', n >= 31 ? '无' : toIp(bc)], ['可用范围', n >= 31 ? toIp(net) + (n === 31 ? ' – ' + toIp(bc) : '') : toIp(net + 1) + ' – ' + toIp(bc - 1)], ['可用主机数', usable.toLocaleString()], ['块大小', size.toLocaleString()]].map(q => '<div class="w-cell"><span>' + q[0] + '</span><b>' + q[1] + '</b></div>').join('');
        if (ip2 == null) same.textContent = '第二个地址格式不对。';
        else { const n2 = Math.floor(ip2 / size) * size, ok = n2 === net; same.innerHTML = inline('{' + a.value.trim() + '} 与 {' + b.value.trim() + '}：按位与掩码后得到 {' + toIp(net) + '} 和 {' + toIp(n2) + '}，' + (ok ? '**同一网段**，ARP 直接问对方的 MAC。' : '**不同网段**，要先交给默认网关。')); }
      };
      a.addEventListener('input', draw); b.addEventListener('input', draw);
      root.append(el('div.w-row', el('label.w-in', '主机 A', a), el('label.w-in', '主机 B', b)), panel, el('p', { style: { margin: '0 0 6px', fontSize: '14px' }, html: '<b style="color:var(--blue-e)">蓝色</b>是网络号，<b style="color:var(--orange-e)">橙色</b>是主机号' }), bits, grid, same);
      api.controls(panel, [{ type: 'range', key: 'n', label: '前缀长度', min: 1, max: 32, value: 26, fmt: x => '/' + x }], v, draw);
      draw();
    },
  });

  /* ---------- 最长前缀匹配 ---------- */
  CS.demo('lpm', {
    type: 'widget', title: '最长前缀匹配：同一个目的地址，谁最具体听谁的',
    mount(root) {
      const RT = [['0.0.0.0', 0, '默认网关 → 互联网'], ['10.0.0.0', 8, 'eth1 → 公司内网'], ['10.1.0.0', 16, 'eth2 → 上海机房'], ['10.1.2.0', 24, 'eth3 → 数据库网段'], ['10.1.2.128', 25, 'eth4 → 数据库备库']];
      const chips = el('div.w-chips', { style: { marginBottom: '14px' } }), list = el('div', { style: { display: 'grid', gap: '6px', overflowX: 'auto' } }), out = el('div.w-out', { style: { marginTop: '12px' } });
      const inp = el('input.w-text', { type: 'text', value: '10.1.2.200', id: 'lpm-ip', 'aria-label': '目的 IP', style: { maxWidth: '220px' }, autocomplete: 'off' });
      let timer;
      const draw = () => {
        clearInterval(timer);
        const ip = toInt(inp.value);
        [...chips.children].forEach(c => c.setAttribute('aria-pressed', String(c.textContent === inp.value.trim())));
        if (ip == null) { out.textContent = '请输入合法的 IPv4 地址。'; return; }
        const bin = ip.toString(2).padStart(32, '0');
        const rows = RT.map(([net, n, to]) => { const nb = toInt(net).toString(2).padStart(32, '0'); let hit = 0; while (hit < n && nb[hit] === bin[hit]) hit++; return { net, n, to, nb, hit, ok: hit === n }; });
        const best = rows.filter(r => r.ok).sort((x, y) => y.n - x.n)[0];
        const paint = k => {
          list.innerHTML = [{ net: inp.value.trim(), nb: bin, head: 1 }, ...rows].map(r => {
            const cells = [...r.nb].map((c, i) => { const t = r.head ? 'ink' : i >= r.n ? '' : i >= k ? 'gray' : r.nb[i] === bin[i] ? 'green' : 'red'; return '<i class="t-' + t + '" style="width:12px;height:22px;font:600 12px/22px var(--mono);text-align:center;border-radius:2px;background:' + (t ? 'var(--f)' : 'transparent') + ';color:' + (t ? 'var(--x)' : 'var(--ink3)') + ';margin-right:' + (i % 8 === 7 ? 6 : 1) + 'px">' + (!r.head && i >= r.n ? '·' : c) + '</i>'; }).join('');
            const win = !r.head && r === best && k > 32;
            return '<div style="display:flex;align-items:center;gap:12px;min-width:730px;padding:5px 10px;border-radius:6px;background:' + (win ? 'var(--green-f)' : 'var(--panel)') + ';border:1.5px solid ' + (win ? 'var(--green-e)' : 'var(--rule)') + ';font-size:14px"><b style="width:122px;flex:none;font-family:var(--mono);font-size:13px">' + r.net + (r.head ? '' : '/' + r.n) + '</b><span style="display:flex">' + cells + '</span><span style="flex:1;white-space:nowrap;color:var(--ink2);font-size:13px">' + (r.head ? '目的 IP' : k > 32 ? (r.ok ? (win ? '✓ 命中，最长' : '匹配，但不够长') : '不匹配') : '') + '</span></div>';
          }).join('');
        };
        if (CS.reduced()) paint(33); else { let k = 0; paint(0); timer = setInterval(() => { k += 1; paint(k); if (k > 32) clearInterval(timer); }, 34); }
        out.innerHTML = inline('匹配的有 ' + rows.filter(r => r.ok).map(r => '{/' + r.n + '}').join('、') + '，选最长的 {' + best.net + '/' + best.n + '}，**' + best.to + '**。');
      };
      ['10.1.2.200', '10.1.2.5', '10.1.99.1', '10.200.0.1', '8.8.8.8'].forEach(t => chips.append(el('button', { type: 'button', onclick: () => { inp.value = t; draw(); } }, t)));
      inp.addEventListener('input', draw);
      root.append(el('div.w-row', { style: { marginBottom: '10px' } }, el('label.w-in', '目的 IP（可以改）', inp)), chips, list, out);
      draw();
      return () => clearInterval(timer);
    },
  });

  /* ---------- 分片 ---------- */
  CS.demo('frag', {
    type: 'sim', title: 'IP 分片与重组', size: [920, 380], quiet: true,
    controls: [
      { type: 'range', key: 'len', label: '原包总长', min: 1000, max: 6000, step: 20, value: 4000, fmt: x => x + ' B' },
      { type: 'seg', key: 'mtu', label: 'MTU', choices: [[1500, '1500'], [1400, '1400 隧道'], [576, '576']] },
      { type: 'button', key: 'go', label: '发送', act: (s, v, api) => s.launch(false) },
      { type: 'button', key: 'loss', label: '发送并丢掉一片', tone: 'red', act: (s, v, api) => s.launch(true) },
    ],
    intro: '调整原包大小和 MTU，看切出几片、每片的偏移是多少。',
    init(s, v, api) {
      s.host(70, 70, 'laptop', { label: '发送方' }); s.host(330, 70, 'router', { label: '路由器', tone: 'orange' }); s.host(850, 70, 'server', { label: '目的主机' });
      s.line(105, 70, 298, 70, { lw: 3 }); s.line(362, 70, 815, 70, { lw: 2 }); s.text(590, 52, '出口链路 MTU 较小', { size: 13, cls: 'mut' });
      s.d.g = s.group(0, 0); s.d.busy = 0;
      const calc = () => { const data = v.len - 20, per = Math.floor((v.mtu - 20) / 8) * 8, fr = []; for (let o = 0; o < data; o += per) { const d = Math.min(per, data - o); fr.push({ o, d, mf: o + d < data ? 1 : 0 }); } return fr; };
      s.redraw = () => {
        s.d.g.el.textContent = ''; const fr = calc(), data = v.len - 20, W = 860 / data;
        s.text(30, 142, '原包：20 字节头 + ' + data + ' 字节数据', { in: s.d.g, size: 13.5, anchor: 'start', weight: 600 });
        fr.forEach((f, i) => {
          const w = Math.max(3, f.d * W - 4), x = 30 + f.o * W, t = ['blue', 'green', 'orange', 'purple', 'yellow'][i % 5];
          s.box(x + w / 2, 176, w, 34, { in: s.d.g, tone: t, label: w > 60 ? f.d + ' B' : '', size: 13, mono: true, r: 4 });
        });
        const show = fr.slice(0, 5), cw = 864 / Math.max(3, show.length);
        show.forEach((f, i) => { const t = ['blue', 'green', 'orange', 'purple', 'yellow'][i % 5]; s.box(28 + cw * i + cw / 2, 290, cw - 10, 116, { in: s.d.g, tone: t, label: '第 ' + (i + 1) + ' 片\n总长 ' + (f.d + 20) + '\n偏移 ' + f.o + ' ÷ 8 = ' + f.o / 8 + '\nMF = ' + f.mf, size: 13.5, weight: 500, mono: true }); });
        if (fr.length > 5) s.text(890, 362, '… 共 ' + fr.length + ' 片', { in: s.d.g, size: 13, anchor: 'end', cls: 'mut' });
        s.d.fr = fr;
        api.log(fr.length === 1 ? '放得下，不需要分片。' : '切成 **' + fr.length + '** 片。每片都有自己的 20 字节 IP 头，标识相同；除最后一片外数据长度必须是 8 的倍数。');
      };
      s.launch = async loss => {
        if (s.d.busy) return; s.d.busy = 1;
        const fr = s.d.fr, bad = loss ? Math.min(1, fr.length - 1) : -1;
        await s.fly([105, 70], [300, 70], { label: v.len + 'B', tone: 'ink', ms: 600 });
        const all = fr.slice(0, 6).map(async (f, i) => { await s.wait(i * 190); return s.fly([365, 70], [815, 70], { label: '#' + (i + 1), tone: ['blue', 'green', 'orange', 'purple', 'yellow'][i % 5], ms: 1100, lost: i === bad ? 0.5 : 0 }); });
        await Promise.all(all);
        api.log(bad >= 0 ? '第 ' + (bad + 1) + ' 片丢了。目的主机等重组定时器超时（Linux 默认 30 秒），**把已收到的片全部扔掉**。TCP 只能重传整段，UDP 就直接没了。' : '目的主机按标识归组、按偏移排序，拼回原包后才交给上层。');
        (bad >= 0 ? s.cross(850, 34) : s.check(850, 34)).to({ o: 0 }, 1800).then(n => n.remove());
        s.d.busy = 0;
      };
      s.redraw();
    },
    change(k, s) { s.redraw(); },
  });

  /* ---------- Dijkstra ---------- */
  const NP = { A: [110, 190], B: [310, 80], C: [310, 300], D: [540, 80], E: [540, 300], F: [740, 190] };
  const ED = [['A', 'B', 4], ['A', 'C', 2], ['B', 'C', 1], ['B', 'D', 5], ['C', 'D', 8], ['C', 'E', 10], ['D', 'E', 2], ['D', 'F', 6], ['E', 'F', 3]];
  CS.demo('dijkstra', {
    title: 'OSPF 如何用 Dijkstra 算出最短路径树',
    size: [920, 400],
    intro: '边上的数字是链路代价（带宽越大越小）。路由器 A 已经收齐全网链路状态，开始计算。',
    setup(s) {
      s.d.dist = { A: 0, B: Infinity, C: Infinity, D: Infinity, E: Infinity, F: Infinity }; s.d.prev = {}; s.d.ed = {};
      for (const k in NP) s.n[k] = s.box(NP[k][0], NP[k][1], 62, 50, { label: k, sub: k === 'A' ? '0' : '∞', size: 17, r: 25 });
      ED.forEach(([a, b, w]) => { const l = s.link(s.n[a], s.n[b], { pad: 0 }); s.d.ed[a + b] = l; const mx = (NP[a][0] + NP[b][0]) / 2, my = (NP[a][1] + NP[b][1]) / 2; const vertical = NP[a][0] === NP[b][0]; const off = { AB: [-14, -14], AC: [-14, 16], BD: [0, -14], CD: [-22, 22], CE: [0, 16], DF: [14, -14], EF: [14, 16] }[a + b] || [16, 0]; s.text(mx + (vertical ? 16 : off[0]), my + (vertical ? 0 : off[1]), String(w), { size: 15, weight: 700, cls: 'halo' }); });
      s.d.tb = s.table(808, 60, { head: false, cols: [{ w: 34 }, { w: 58 }], rh: 30, min: 6 });
      s.text(808, 44, '已确定', { size: 13, weight: 700, anchor: 'start' });
    },
    steps: (() => {
      const dist = { A: 0 }, prev = {}, done = [], out = []; for (const k in NP) if (k !== 'A') dist[k] = Infinity;
      const nb = {}; ED.forEach(([a, b, w]) => { (nb[a] = nb[a] || []).push([b, w]); (nb[b] = nb[b] || []).push([a, w]); });
      while (done.length < 6) {
        const u = Object.keys(dist).filter(k => !done.includes(k)).sort((a, b) => dist[a] - dist[b])[0]; done.push(u);
        const upd = []; nb[u].forEach(([v, w]) => { if (!done.includes(v) && dist[u] + w < dist[v]) { upd.push([v, dist[v], dist[u] + w]); dist[v] = dist[u] + w; prev[v] = u; } });
        const p = prev[u], d = dist[u];
        out.push({
          t: '确定 ' + u + '，距离 ' + d, d: (u === 'A' ? '从自己出发，距离为 0。' : '在所有未确定的节点里，' + u + ' 的距离最小，不可能再有更短的路，==一旦选出就不再改==。') + (upd.length ? '用它更新邻居：' + upd.map(([v, o, n]) => v + ' 从 ' + (o === Infinity ? '∞' : o) + ' 变成 ' + n).join('，') + '。' : done.length === 6 ? '全部确定。绿色的边就是最短路径树，A 只需把每个目的地的**第一跳**写进路由表。' : '没有邻居能被更新。'),
          run: async s => {
            const n = s.n[u]; n.tone('green'); s.d.tb.add([u, String(d)], { tone: 'green' });
            if (p) { const e = s.d.ed[p + u] || s.d.ed[u + p]; e.tone('green'); e.line.setAttribute('stroke-width', 5); }
            await n.pulse(1);
            for (const [v, , nd] of upd) { const e = s.d.ed[u + v] || s.d.ed[v + u]; const q = s.packet(s.n[u].x, s.n[u].y, String(nd), { tone: 'yellow', size: 12 }); await q.to({ x: s.n[v].x, y: s.n[v].y }, 420); await q.out(80); s.n[v].tone('yellow').sub(String(nd)); if (!s.instant) await s.n[v].pulse(1, 1.1); }
          },
        });
      }
      return out;
    })(),
  });
})();
