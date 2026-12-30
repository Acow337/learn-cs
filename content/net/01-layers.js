(() => {
  const CS = window.CS, { el, inline } = CS;

  CS.chapter({
    id: 'layers', line: 'N', no: 1, freq: 3,
    name: '网络分层与封装', short: '分层与封装', en: 'Layering & Encapsulation', kw: 'OSI TCP/IP 五层 四层 七层 MTU MSS PDU',
    sum: '一份数据怎样一层层穿上头部、过交换机和路由器、再一层层脱掉。',
    lead: '所有网络问题都可以先问一句：这件事发生在哪一层？把分层想清楚，后面 TCP、TLS、HTTP 才有地方挂。这一站跟着一个包，从浏览器走到服务器，看每一层给它加了什么、中途谁改了什么。',
    tldr: [
      '五层：**应用、传输、网络、链路、物理**；数据单位依次是报文、段/数据报、包、帧、比特。',
      '发送时逐层**加头**（封装），接收时逐层**拆头**（解封装）。链路层还会加一个尾巴 FCS。',
      '==MAC 地址每一跳都变，IP 地址端到端不变==（经过 NAT 除外）。',
      '交换机只看到二层，路由器看到三层，四层以上的内容只有两端主机关心。',
      '路由器每转发一次：TTL 减 1、重算 IP 首部校验和、换掉整个以太网头。',
      'MTU 1500 是**以太网帧的载荷上限**；MSS = MTU − IP 头 − TCP 头 = 1460。',
      'ARP 直接装在以太网帧里，ICMP 装在 IP 包里，但习惯上都归网络层。',
      'TLS 跑在 TCP 之上、HTTP 之下，不属于传输层。',
    ],
    body: String.raw`
## 为什么要分层

想象没有分层的世界：浏览器要自己处理 Wi-Fi 信号、网线电平、丢包重传、路由选择。换一块网卡，所有软件都得重写。分层把问题切成几块，每层只做三件事：**用下层的服务、给上层提供服务、和对端的同一层按协议对话**。

- **独立演进**：链路从百兆网线换成 Wi-Fi 7，HTTP 一行代码不用改；HTTP/2 换成 HTTP/3，网卡驱动也不用动。
- **各管一段**：链路层只管相邻两个节点，网络层管主机到主机，传输层管进程到进程，应用层管业务语义。
- **方便定位**：{ping} 通而 {curl} 不通，问题就在三层以上。排障时从下往上一层层排除。

代价也真实存在：每层都有头部开销；有些功能会重复（链路层和传输层都做差错检测）；层与层之间看不到彼此的信息，比如 TCP 不知道丢包是因为拥塞还是因为 Wi-Fi 信号差，这直接影响了[拥塞控制](#tcp-congestion)的判断。

## 七层、五层、四层怎么对应

| OSI 七层 | 教学五层 | TCP/IP 四层 | 数据单位 | 代表协议 | 设备 |
|---|---|---|---|---|---|
| 应用、表示、会话 | 应用层 | 应用层 | 报文 message | HTTP、DNS、SSH、SMTP | 应用网关、七层负载均衡 |
| 传输层 | 传输层 | 传输层 | 段 segment（TCP）、数据报 datagram（UDP） | TCP、UDP | 四层负载均衡、防火墙 |
| 网络层 | 网络层 | 网际层 | 包 packet | IP、ICMP、OSPF | 路由器、三层交换机 |
| 数据链路层 | 链路层 | 网络接口层 | 帧 frame | 以太网、Wi-Fi、PPP | 交换机、网桥 |
| 物理层 | 物理层 | （同上） | 比特 bit | 双绞线、光纤、无线电 | 集线器、中继器 |

OSI 是先画图纸再找实现，会话层和表示层始终没有独立的主流协议，它们的工作（会话恢复、编码、加密）被应用自己或 TLS 这样的库做掉了。TCP/IP 是先跑起来再总结，所以真实网络用的是它。面试说「五层」最稳，被追问再展开七层。

## 封装：一个包的完整旅程

盯住下方放大的那一条数据，看头部在哪一层长出来、在哪一层被换掉。

@demo encap

## 哪些字段会在路上被改掉

| 字段 | 过交换机 | 过路由器 | 过 NAT 网关 |
|---|---|---|---|
| 源/目的 MAC | 不变 | **都变**：源改成路由器出口，目的改成下一跳 | 都变 |
| 源/目的 IP | 不变 | 不变 | **改源 IP**（出方向）或目的 IP（回方向） |
| TTL | 不变 | 减 1，减到 0 就丢弃并回 ICMP 超时 | 减 1 |
| IP 首部校验和 | 不变 | 重算（因为 TTL 变了） | 重算 |
| 端口、TCP 校验和 | 不变 | 不变 | 都要改（NAPT） |

:::key 为什么 MAC 要变、IP 不能变
IP 回答「最终要去哪」，MAC 回答「这一跳交给谁」。快递单上的收件地址从头到尾不变，但每一段运输的交接人都不同。如果每跳改 IP，对端就不知道该把响应回给谁。
:::

:::deep IPv6 为什么干脆不要首部校验和了
IPv4 每一跳都要因为 TTL 变化重算校验和，这是路由器的额外负担。而链路层有 CRC，传输层的 TCP/UDP 校验和又覆盖了伪首部（含源/目的 IP），中间这层校验收益很小。IPv6 直接去掉了首部校验和，同时规定 UDP 校验和在 IPv6 上必须计算（RFC 8200，隧道场景有例外）。
:::

## 协议归位：它到底算哪一层

有些协议「装在哪里」和「归哪一层」不一致，面试官很喜欢在这里追问。点一个协议看它的真实位置。

@demo proto-layer

## MTU、MSS 与头部开销

- **MTU**（Maximum Transmission Unit）是链路层一帧能装的**最大载荷**，以太网默认 1500 字节。整帧还要加 14 字节头和 4 字节 FCS，所以最长帧是 1518 字节。
- **MSS**（Maximum Segment Size）是 TCP 一段能装的**最大应用数据**，在握手的 SYN 里各自通告。以太网上 1500 − 20 − 20 = **1460**。开了 TCP 时间戳选项（Linux 默认开）还要再占 12 字节，实际每段装 1448。
- 载荷不足 46 字节时以太网会补零到最小帧长 64 字节。

拖一下滑块，看发很小的数据有多不划算，这就是 Nagle 算法和批量发送存在的理由。

@demo overhead

:::warn 有 IP 分片，为什么还要 MSS
IP 分片后任何一片丢了，整个 IP 包作废，TCP 只能重传整段，效率很差。让 TCP 自己按 MSS 切好，每段刚好装进一帧，丢哪段就补哪段。细节见 [IP 分片](#ip-routing)。
:::
`,
    myths: [
      { s: '路由器转发数据包时，会把源 IP 改成自己的 IP。', v: false, w: '普通转发不改 IP，只改 MAC、TTL 和首部校验和。会改 IP 的是 **NAT**，它常常和家用路由器做在同一个盒子里，所以容易混在一起。' },
      { s: '以太网 MTU 是 1500，说的是一帧总共最多 1500 字节。', v: false, w: '1500 是**载荷**上限。加上 14 字节头和 4 字节 FCS 是 1518；带一个 VLAN 标签是 1522。' },
      { s: '帧经过二层交换机后，源 MAC 会变成交换机端口的 MAC。', v: false, w: '交换机对两端是透明的，只查目的 MAC 决定从哪个口出去，帧内容原样转发。换 MAC 的是路由器（三层设备）。' },
      { s: 'TLS 全称 Transport Layer Security，所以它是传输层协议。', v: false, w: '名字的意思是「保护传输层之上的数据」。TLS 跑在 TCP 之上，从 TCP 的角度看它就是普通应用数据；按 OSI 说，它做的是会话层和表示层的事。' },
    ],
    qa: [
      { lv: 3, q: '为什么网络要分层？说说每一层的作用。', a: '分层是为了**解耦**：每层只依赖下层接口、只向上层提供服务，可以独立替换和演进，也方便定位问题。\n\n- 应用层：定义业务语义，如 HTTP、DNS\n- 传输层：进程到进程，端口、可靠性、流控\n- 网络层：主机到主机，寻址和路由\n- 链路层：相邻节点之间传帧，MAC 寻址、差错检测\n- 物理层：把比特变成电、光、无线信号', f: [
        { q: '分层有什么坏处？', a: '头部开销叠加；功能可能重复；信息被隐藏。典型例子是 TCP 看不到无线链路的状态，把信号差导致的丢包当成拥塞，白白降速。所以现实里有不少「跨层优化」，比如网卡做 TSO（把 TCP 分段下放给网卡）。' },
        { q: '为什么实际用的是 TCP/IP 四层，而不是 OSI 七层？', a: 'TCP/IP 先有可用的实现并随 BSD Unix 普及，OSI 标准出得晚、实现复杂。会话层和表示层的功能差异很大，做成通用层没有意义，交给应用或库（TLS、JSON/Protobuf）更灵活。' },
      ] },
      { lv: 3, q: '一个包从 A 到 B 经过多台路由器，IP 地址和 MAC 地址分别怎么变化？', a: '**IP 不变，MAC 每跳都变。** 每台路由器收到帧后拆掉以太网头，按目的 IP 查路由表找到下一跳，再用 ARP 查到下一跳的 MAC，重新封装：源 MAC 是自己出口网卡，目的 MAC 是下一跳。同时 TTL 减 1、重算首部校验和。', f: [
        { q: 'A 发第一帧时，目的 MAC 填谁的？', a: '先用子网掩码判断 B 是否同网段。同网段填 B 的 MAC；不同网段填**默认网关**的 MAC。目的 IP 两种情况都是 B。' },
        { q: '什么情况下 IP 会变？', a: '经过 NAT（SNAT/DNAT）、四层负载均衡的 NAT 模式、以及隧道封装（外面再套一层 IP 头，内层不变）时会变。' },
        { q: '既然每个网卡的 MAC 全球唯一，为什么还需要 IP？', a: 'MAC 是平的，没有位置信息，路由器没法为几十亿个 MAC 建表。IP 有**网络前缀**，可以按前缀聚合路由。反过来只有 IP 也不行：换网络时 IP 会变，而且链路层需要一个不依赖上层协议的本地标识。' },
      ] },
      { lv: 2, q: 'MTU 和 MSS 有什么区别？', a: 'MTU 是链路层概念，指一帧能装的最大 IP 包；MSS 是 TCP 概念，指一段能装的最大应用数据，不含 TCP 头。IPv4 以太网下 MSS = 1500 − 20 − 20 = 1460。', f: [
        { q: 'MSS 是协商出来的吗？', a: '严格说是**各自通告**。双方在 SYN / SYN+ACK 里各写一个 MSS，意思是「我最多能收这么大」，发送方取对方通告值和自己出口 MTU 推出的较小值，两个方向可以不同。没写的话 IPv4 默认按 536 处理。' },
        { q: '中间某段链路的 MTU 更小怎么办？', a: '靠路径 MTU 发现（PMTUD）：IP 头置 DF 位，中途放不下的路由器丢包并回 ICMP「需要分片」，附上自己的 MTU，发送方据此调小。如果防火墙把 ICMP 全禁了，就会出现「能握手、发小包正常、发大包卡死」的 **PMTU 黑洞**。VPN 和隧道里常用 MSS clamping 规避。' },
      ] },
      { lv: 2, q: '二层交换机、三层交换机、路由器有什么区别？', a: '二层交换机按 MAC 表在同一广播域内转发；路由器按 IP 路由表在不同网络间转发，隔离广播域。三层交换机是带路由功能的交换机，用硬件（ASIC）做网段间转发，适合机房内部；路由器接口类型更丰富，支持 NAT、VPN、BGP 等广域网功能。', f: [
        { q: '集线器和交换机呢？', a: '集线器在物理层，收到比特就向所有口复制，所有口共享一个冲突域。交换机每个口是独立冲突域，全双工下没有冲突，CSMA/CD 也就用不上了。' },
      ] },
    ],
    refs: [['RFC 1122：Internet 主机要求（TCP/IP 四层的定义）', 'https://www.rfc-editor.org/rfc/rfc1122'], ['RFC 8200：IPv6', 'https://www.rfc-editor.org/rfc/rfc8200'], ['RFC 1191：路径 MTU 发现', 'https://www.rfc-editor.org/rfc/rfc1191']],
  });

  /* ---------- 封装之旅 ---------- */
  const LY = [70, 114, 158, 202, 246], X = { a: 104, sw: 350, r: 586, b: 816 };
  const W = { eth: 176, ip: 206, tcp: 146, data: 180, fcs: 74 };
  function place(s, list, ms = 420) {
    const B = s.d.blk, tot = list.reduce((a, k) => a + W[k] + 4, -4);
    let x = 460 - tot / 2;
    const ps = [];
    for (const k of ['eth', 'ip', 'tcp', 'data', 'fcs']) {
      const on = list.includes(k), n = B[k];
      if (on) {
        const cx = x + W[k] / 2; x += W[k] + 4;
        if (n.o < 0.5) { n.set({ x: cx, y: k === 'data' ? 420 : 360 }); ps.push(n.to({ y: 420, o: 1 }, ms)); }
        else ps.push(n.to({ x: cx }, ms));
      } else if (n.o > 0) ps.push(n.to({ o: 0, y: 360 }, ms));
    }
    return Promise.all(ps);
  }
  const lit = (s, k) => { Object.values(s.d.lay).forEach(n => n.tone(n.base)); if (k) s.d.lay[k].tone('yellow'); };

  CS.demo('encap', {
    title: '一个 HTTP 请求的封装、转发与解封装',
    size: [920, 540],
    intro: '主机 A 要访问服务器 B 的网页。上半部分看它走到哪一层，下半部分是放大后的数据本体。',
    setup(s) {
      s.d.lay = {};
      const names = ['应用层', '传输层', '网络层', '链路层', '物理层'];
      const stack = (id, x, from, title, sub) => {
        names.forEach((n, i) => { if (i < from) return; const b = s.box(x, LY[i], 124, 38, { label: n, size: 14, r: 5 }); b.base = null; s.d.lay[id + i] = b; });
        s.text(x, LY[from] - 45, title, { size: 15, weight: 700 }); s.text(x, LY[from] - 28, sub, { size: 12, mono: true, cls: 'mut' });
      };
      stack('a', X.a, 0, '主机 A', '192.168.1.10'); stack('sw', X.sw, 3, '交换机', '只看 MAC'); stack('r', X.r, 2, '路由器（网关）', '看到 IP'); stack('b', X.b, 0, '服务器 B', '93.184.216.34');
      s.path('M' + X.a + ' 265V292H' + X.sw + 'V265M' + X.sw + ' 292H' + X.r + 'V265M' + X.r + ' 292H' + X.b + 'V265', { lw: 3, tone: 'gray' });
      s.panel(20, 322, 880, 204, '');
      s.n.pdu = s.text(38, 344, '还没有数据', { anchor: 'start', size: 14, weight: 600 });
      s.n.len = s.text(882, 344, '', { anchor: 'end', size: 13, cls: 'mut', mono: true });
      const B = (s.d.blk = {});
      const mk = (k, label, tone, lines) => {
        const n = s.box(460, 420, W[k], 46, { label, tone, r: 4, size: 15 }); n.set({ o: 0 });
        n.lines = lines.map((t, i) => s.text(0, 40 + i * 18, t, { in: n, size: 12.5, mono: true })); B[k] = n;
      };
      mk('data', 'HTTP 数据', 'green', ['GET /index.html', 'Host: example.com']);
      mk('tcp', 'TCP 头 20B', 'orange', ['51234 → 80', 'seq / ack / 标志']);
      mk('ip', 'IP 头 20B', 'blue', ['源 192.168.1.10', '目的 93.184.216.34', 'TTL 64']);
      mk('eth', '以太网头 14B', 'purple', ['源 MAC：主机 A', '目的 MAC：网关']);
      mk('fcs', 'FCS 4B', 'purple', ['CRC32']);
      s.n.tk = s.packet(X.a, LY[0], '数据', { tone: 'green', w: 46 }).set({ o: 0 });
    },
    steps: [
      { t: '应用层：浏览器写好 HTTP 请求', d: '浏览器按 HTTP 的格式组好一段文本，调用 {send()} 交给操作系统。应用层只关心「要什么」，不关心怎么送。', async run(s) { lit(s, 'a0'); s.n.tk.set({ o: 1 }); s.n.pdu.label('报文 message：只有应用数据'); await Promise.all([s.n.tk.pop(), place(s, ['data'])]); } },
      { t: '传输层：加 TCP 头，标明是哪个进程', d: 'TCP 在前面加 20 字节头：源端口 {51234}（内核随机分配）、目的端口 {80}、序号和确认号。现在它叫**段（segment）**。端口解决的是「主机上那么多程序，交给谁」。', async run(s) { lit(s, 'a1'); s.n.pdu.label('段 segment = TCP 头 + 数据'); await s.n.tk.to({ y: LY[1] }); await place(s, ['tcp', 'data']); } },
      { t: '网络层：加 IP 头，标明是哪台主机', d: 'IP 头写上源和目的 IP、TTL、协议号 {6}（表示里面装的是 TCP）。现在叫**包（packet）**。此时查路由表发现 B 不在本网段，下一跳是网关。', async run(s) { lit(s, 'a2'); s.n.pdu.label('包 packet = IP 头 + TCP 段'); await s.n.tk.to({ y: LY[2] }); await place(s, ['ip', 'tcp', 'data']); } },
      { t: '链路层：加帧头和帧尾，标明这一跳交给谁', d: '==目的 MAC 填的是网关，不是服务器 B==，因为 B 不在同一个二层网络里。尾部的 FCS 是 CRC32 校验值。现在叫**帧（frame）**。', async run(s) { lit(s, 'a3'); s.n.pdu.label('帧 frame = 以太网头 + IP 包 + FCS'); await s.n.tk.to({ y: LY[3] }); await place(s, ['eth', 'ip', 'tcp', 'data', 'fcs']); s.n.len.label('头尾共 58 字节'); } },
      { t: '物理层：变成比特流上线路', d: '网卡把帧变成电信号、光信号或无线电波。前面还会加 8 字节前导码，用来让接收方对齐时钟，它不算在帧长里。', async run(s) { lit(s, 'a4'); await s.n.tk.to({ y: LY[4] }); s.n.tk.label('0101'); await s.n.tk.to({ y: 292 }, 200); await s.n.tk.to({ x: X.sw }, 700); } },
      { t: '交换机：只拆到二层，看完 MAC 原样转发', d: '交换机查自己的 MAC 地址表：网关的 MAC 在哪个口，就从哪个口送出去。==帧里一个字节都没改。==', async run(s) { lit(s, 'sw4'); await s.n.tk.to({ y: LY[4] }, 260); lit(s, 'sw3'); await s.n.tk.to({ y: LY[3] }, 260); await s.d.blk.eth.pulse(2, 1.05); lit(s, 'sw4'); await s.n.tk.to({ y: 292 }, 320); } },
      { t: '路由器：拆掉帧头，看 IP', d: '路由器发现目的 MAC 是自己，收下并拆掉以太网头。查路由表决定从哪个口出，**TTL 从 64 减到 63**，并重算 IP 首部校验和。它不看 TCP 端口，也不看 HTTP 内容。', async run(s) { await s.n.tk.to({ x: X.r }, 700); await s.n.tk.to({ y: LY[4] }, 200); lit(s, 'r3'); await s.n.tk.to({ y: LY[3] }, 220); await place(s, ['ip', 'tcp', 'data']); s.n.len.label(''); lit(s, 'r2'); await s.n.tk.to({ y: LY[2] }, 260); s.n.pdu.label('拆掉旧帧头，只剩 IP 包'); s.d.blk.ip.lines[2].label('TTL 63'); s.d.blk.ip.lines[2].tone('red'); await s.d.blk.ip.lines[2].pulse(2, 1.3); } },
      { t: '路由器：重新封装，换上新的 MAC', d: '源 MAC 换成路由器出口网卡，目的 MAC 换成下一跳（这里直接就是 B）。对比前面：==IP 没动，MAC 全换了==。真实互联网上这一步会重复十几次。', async run(s) { lit(s, 'r3'); const e = s.d.blk.eth; e.lines[0].label('源 MAC：路由器出口').tone('red'); e.lines[1].label('目的 MAC：下一跳 B').tone('red'); s.n.pdu.label('新的帧：以太网头和 FCS 都是重新生成的'); await s.n.tk.to({ y: LY[3] }, 260); await place(s, ['eth', 'ip', 'tcp', 'data', 'fcs']); lit(s, 'r4'); await s.n.tk.to({ y: 292 }, 260); await s.n.tk.to({ x: X.b }, 700); } },
      { t: '服务器：逐层检查、逐层拆头', d: '链路层校验 FCS，错了直接丢弃（不会通知发送方）。网络层确认目的 IP 是自己，再看协议号是 6，把里面的段交给 TCP。', async run(s) { await s.n.tk.to({ y: LY[4] }, 200); lit(s, 'b3'); await s.n.tk.to({ y: LY[3] }, 260); s.n.pdu.label('FCS 校验通过，拆掉以太网头尾'); await place(s, ['ip', 'tcp', 'data']); lit(s, 'b2'); await s.n.tk.to({ y: LY[2] }, 260); s.n.pdu.label('协议号 = 6，交给 TCP'); await place(s, ['tcp', 'data']); } },
      { t: '交到应用手里', d: 'TCP 按目的端口 {80} 找到监听的 Nginx，把数据放进它的接收缓冲区；Nginx 调用 {read()} 拿到的，就是浏览器当初写下的那段文本。响应会按同样的过程反向走一遍。', async run(s) { lit(s, 'b1'); await s.n.tk.to({ y: LY[1] }, 260); await place(s, ['data']); lit(s, 'b0'); s.n.tk.label('数据'); await s.n.tk.to({ y: LY[0] }, 260); s.n.pdu.label('和 A 发出时一模一样'); s.check(X.b + 84, LY[0]); } },
    ],
  });

  /* ---------- 协议归位 ---------- */
  const PL = [
    ['应用层', 'green'], ['TLS 夹层', 'yellow'], ['传输层', 'orange'], ['网络层', 'blue'], ['链路层', 'purple'], ['物理层', 'gray'],
  ];
  const PT = {
    HTTP: [0, '装在 TCP（HTTP/1.1、2）或 QUIC（HTTP/3）里', '最常见的应用层协议，定义请求和响应的语义。'],
    DNS: [0, 'UDP 53，响应太大或区域传送时用 TCP 53', '虽然帮助网络层工作（把域名变成 IP），但它自己是跑在 UDP/TCP 上的应用层协议。'],
    DHCP: [0, 'UDP 67/68', '用来分配 IP，听起来像网络层，其实是应用层协议：客户端没有 IP 时用 0.0.0.0 广播发 UDP。'],
    WebSocket: [0, 'TCP，先借 HTTP 完成升级握手', '握手之后就和 HTTP 没关系了，是独立的全双工应用层协议。'],
    TLS: [1, 'TCP 之上，HTTP 之下', '对 TCP 来说它是应用数据，对 HTTP 来说它像传输层。五层模型里没有它的位置，硬要归类就说应用层与传输层之间。'],
    TCP: [2, 'IP 协议号 6', '面向连接、可靠、字节流。'],
    UDP: [2, 'IP 协议号 17', '无连接、不可靠、保留报文边界。'],
    QUIC: [2, 'UDP 之上', '实现在用户态、跑在 UDP 里，但它提供的是可靠传输、流控、拥塞控制，**功能上属于传输层**，并且内置了 TLS 1.3。'],
    IP: [3, '以太网类型 0x0800（IPv6 是 0x86DD）', '主机到主机的寻址与转发，尽力而为，不保证到达。'],
    ICMP: [3, 'IP 协议号 1', '==装在 IP 包里，但不提供传输服务==，只报告网络层的差错和状态，所以归网络层。它没有端口的概念。'],
    OSPF: [3, '直接装在 IP 里，协议号 89', '自治系统内部的链路状态路由协议。'],
    BGP: [3, 'TCP 179', '跑在 TCP 上，从封装看是应用层；它服务于路由，讨论时常放在网络层讲。**答题时把两面都说出来。**'],
    RIP: [3, 'UDP 520', '和 BGP 一样，封装上是应用层，职责上是路由协议。'],
    ARP: [3, '以太网类型 0x0806，不经过 IP', '直接装在以太网帧里，没有 IP 头。教材多归网络层，也有说链路层，准确的说法是**介于二层和三层之间**，负责把 IP 翻译成 MAC。'],
    以太网: [4, '前导码之后直接是帧', '局域网里最常见的链路层协议。'],
    PPP: [4, '点对点链路', '拨号和 PPPoE 宽带用它，自带身份认证。'],
    VLAN: [4, '以太网头里插 4 字节 802.1Q 标签', '把一台交换机切成多个互相隔离的广播域。'],
    Socket: [1, '不是协议', '它是操作系统提供给应用的**编程接口**，位于应用层和传输层之间，本身不产生任何报文头。'],
  };
  CS.demo('proto-layer', {
    type: 'widget', title: '点一个协议，看它装在哪、归哪层',
    mount(root) {
      const chips = el('div.w-chips'), rows = PL.map(([n, t]) => el('div.t-' + t, { style: { display: 'flex', alignItems: 'center', gap: '14px', padding: '7px 14px', borderRadius: '6px', background: 'var(--panel)', border: '1px solid var(--rule)', minHeight: '42px', flexWrap: 'wrap' } }, el('b', { style: { width: '76px', flex: 'none' } }, n), el('span', { style: { flex: '1 1 200px' } })));
      const out = el('div.w-out', { style: { marginTop: '12px' } });
      const show = k => {
        const [i, where, why] = PT[k];
        [...chips.children].forEach(b => b.setAttribute('aria-pressed', String(b.textContent === k)));
        rows.forEach((r, j) => { const on = j === i; r.style.background = on ? 'var(--f)' : 'var(--panel)'; r.style.borderColor = on ? 'var(--e)' : 'var(--rule)'; r.lastChild.innerHTML = on ? '<b style="font-size:17px">' + k + '</b>' : ''; });
        out.innerHTML = '<p><b>装在哪：</b>' + inline(where) + '</p><p>' + inline(why) + '</p>';
      };
      Object.keys(PT).forEach(k => chips.append(el('button', { type: 'button', onclick: () => show(k) }, k)));
      root.append(chips, el('div', { style: { display: 'grid', gap: '5px', marginTop: '14px' } }, rows), out);
      show('ICMP');
    },
  });

  /* ---------- 头部开销 ---------- */
  CS.demo('overhead', {
    type: 'widget', title: '发 N 字节数据，线路上实际跑了多少',
    mount(root, api) {
      const v = {}, panel = el('div.d-panel', { style: { border: '0', padding: '0 0 14px' } }), bar = el('div', { style: { display: 'flex', height: '46px', borderRadius: '6px', overflow: 'hidden', gap: '2px' } }), grid = el('div.w-grid', { style: { marginTop: '14px' } }), note = el('p', { style: { margin: '12px 0 0' } });
      const draw = () => {
        const n = v.n, opt = v.ts ? 12 : 0, mss = 1460 - opt, segs = Math.max(1, Math.ceil(n / mss));
        let pad = 0, left = n;
        for (let i = 0; i < segs; i++) { const p = Math.min(mss, left); left -= p; pad += Math.max(0, 46 - (40 + opt + p)); }
        const parts = [['数据', n, 'green'], ['TCP 头', segs * (20 + opt), 'orange'], ['IP 头', segs * 20, 'blue'], ['以太网头+FCS', segs * 18, 'purple'], ['补零', pad, 'gray'], ['前导码+帧间隙', segs * 20, 'yellow']];
        const tot = parts.reduce((a, p) => a + p[1], 0);
        bar.innerHTML = parts.filter(p => p[1]).map(p => '<div class="t-' + p[2] + '" title="' + p[0] + ' ' + p[1] + ' 字节" style="flex:' + p[1] + ' 1 0;min-width:3px;background:var(--e);color:var(--on);display:grid;place-items:center;font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden">' + (p[1] / tot > 0.09 ? p[0] : '') + '</div>').join('');
        grid.innerHTML = [['TCP 段数', segs], ['线路上总字节', tot.toLocaleString()], ['有效载荷占比', (n / tot * 100).toFixed(1) + '%'], ['每段最多装', mss + ' 字节']].map(a => '<div class="w-cell"><span>' + a[0] + '</span><b>' + a[1] + '</b></div>').join('');
        note.textContent = n < 100 ? '键盘每敲一下就发一个包，大部分带宽都花在头部上。' : segs === 1 ? '一帧装得下，开销摊得比较薄。' : '数据越大，占比越接近上限 ' + (mss / (mss + 40 + opt + 38) * 100).toFixed(1) + '%。';
      };
      api.controls(panel, [
        { type: 'range', key: 'n', label: '应用数据', min: 1, max: 6000, value: 1, fmt: x => x + ' B' },
        { type: 'toggle', key: 'ts', label: 'TCP 时间戳选项（12 字节）', value: false },
      ], v, draw);
      root.append(panel, bar, grid, note); draw();
    },
  });
})();
