(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'tcp-handshake', line: 'N', no: 6, freq: 3,
    name: 'TCP 三次握手', short: '三次握手', en: 'The Three-way Handshake', kw: 'SYN ACK ISN 半连接队列 全连接队列 SYN Flood SYN Cookie TFO backlog somaxconn',
    sum: '每一步的序号、状态、丢包后果，以及内核里的两个队列。',
    lead: '三次握手的目的不是「打个招呼」，而是让双方**确认彼此的初始序号，并排除掉网络里迟到的旧连接请求**。这一站把每一步的状态、序号、丢包后果都放给你看。',
    tldr: [
      '①SYN seq=x → ②SYN+ACK seq=y, ack=x+1 → ③ACK ack=y+1。',
      'SYN 和 FIN 各**消耗一个序号**，纯 ACK 不消耗。',
      '为什么三次：==防止历史连接被误建立==、同步双方初始序号、避免浪费资源。',
      '前两次一般不带数据；**第三次可以携带数据**。',
      '{connect()} 在收到 SYN+ACK 后返回；{accept()} 从**全连接队列**取已建好的连接，不参与握手。',
      '第三次 ACK 丢了：服务端重传 SYN+ACK；**ACK 自己从不重传**。',
      'ISN 随时间和四元组随机化，防伪造也防旧报文混入。',
      '全连接队列长度 = min(backlog, somaxconn)；满了默认丢弃第三次的 ACK。',
      'SYN Flood 打满半连接队列，用 **SYN Cookie** 应对：不存状态，把信息编进 seq。',
    ],
    body: String.raw`
## 先认识 TCP 首部

@fields tcp-header

握手阶段只需要盯住四样东西：**序号 seq、确认号 ack、SYN 标志、ACK 标志**。确认号的含义是「我==期望收到==的下一个字节的序号」，也就是说它之前的都收到了。

## 三次握手全过程

先看正常情况，再切换右上角的选项，看每一个包丢了会发生什么。

@demo handshake

## 为什么是三次，不是两次或四次

**首要原因：阻止历史连接初始化。** 网络会让旧的 SYN 迟到。两次握手时，服务端收到任何 SYN 就直接进入 ESTABLISHED 并开始发数据，它没有机会知道这个 SYN 是过期的。三次握手下，客户端看到 {ack} 对不上自己当前的序号，会回 RST 把它中止。在上面的动画里切到「旧 SYN 迟到」就能看到。

**第二：双方的初始序号都要被确认。** 可靠传输建立在序号上。客户端的 ISN 需要服务端确认（第二次），服务端的 ISN 也需要客户端确认（第三次）。两次只能确认一方。

**第三：避免白白占用资源。** 如果 SYN 在网络里滞留、客户端重发了好几个，两次握手会让服务端为每一个都建连接。

**为什么不是四次？** 逻辑上确实是四个动作：发 SYN、确认、发 SYN、确认。中间两个可以合并成一个 SYN+ACK 包，所以三次就够了。

:::warn 「确认双方收发能力正常」这个说法够不够
它没有错，但经不起追问：收发能力在后续任何一次数据交互中都能验证，不足以解释为什么**必须**三次。RFC 9293 给出的主要理由就是防止旧的重复连接请求造成混乱。面试时先答这条。
:::

## 初始序号 ISN 为什么要随机

如果每次都从 0 开始，会有两个问题：

- **旧连接的残留报文混进新连接。** 同一个四元组很快重建时，迟到的旧数据序号可能正好落在新连接的接收窗口里，被当成有效数据。
- **序号可预测，容易被伪造。** 攻击者猜到序号，就能假冒对方注入数据或 RST。

现在的算法来自 RFC 6528：ISN = M + F(源 IP, 源端口, 目的 IP, 目的端口, 密钥)。M 是每 4 微秒加 1 的计时器，F 是带密钥的哈希。对同一个四元组单调递增，对外人不可预测。

## 丢包时各自等多久

| 丢了哪个 | 谁来重传 | Linux 参数 | 默认行为 |
|---|---|---|---|
| 第一次 SYN | 客户端 | {tcp_syn_retries} = 6 | 旧内核按 1、2、4、8、16、32 秒退避，约 **127 秒**后报 {ETIMEDOUT} |
| 第二次 SYN+ACK | 两边都会 | {tcp_synack_retries} = 5 | 客户端以为 SYN 丢了，重发 SYN；服务端没等到 ACK，重发 SYN+ACK |
| 第三次 ACK | 服务端 | {tcp_synack_retries} = 5 | 客户端已是 ESTABLISHED，不会重传 ACK；它一发数据，数据包自带的 ACK 就能补上 |

:::deep 127 秒这个数字已经不总是对的
从 Linux 6.5 起多了一个参数 {tcp_syn_linear_timeouts}，默认 4：前几次重传固定间隔 1 秒，之后才开始翻倍，间隔变成 1、1、1、1、1、2、4、8、16、32 秒。最后一次重传在约 67 秒处，再等 64 秒才放弃，总共约 131 秒。改动的目的是让短暂丢包更快恢复。应用一般不会真等这么久，客户端库都有自己的**连接超时**，建议设在 1 到 3 秒。
:::

## 内核里的两个队列

握手由内核完成，应用调用 {accept()} 只是去取结果。内核用两个队列管理：

- **半连接队列（SYN 队列）**：收到 SYN、回了 SYN+ACK，等第三次 ACK，状态 SYN_RCVD。
- **全连接队列（Accept 队列）**：三次握手完成，等应用 {accept()} 取走。长度 = {min(listen 的 backlog, net.core.somaxconn)}，{somaxconn} 从 Linux 5.4 起默认 4096（以前是 128）。

拖动攻击强度和应用的处理速度，看两个队列各自怎么被打满，再打开 SYN Cookie。

@demo syn-flood

:::case 线上怎么看队列溢出
~~~bash
ss -lnt          # LISTEN 状态下 Recv-Q 是当前全连接队列长度，Send-Q 是上限
nstat -az | grep -E 'ListenOverflows|ListenDrops|TCPReqQFullDoCookies'
~~~
{ListenOverflows} 持续增长说明应用 accept 太慢或 backlog 太小。Nginx 的 backlog 默认 511，Redis 也是 511，只改 {somaxconn} 不改应用配置是没用的，两个取较小值。
:::

:::deep SYN Cookie 为什么能不存状态
服务端把关键信息编码进第二次握手的序号里，经典设计是：5 位时间计数、3 位 MSS 索引、24 位由四元组和密钥算出的哈希（Linux 的具体排布略有不同，思路一样）。客户端回 ACK 时 {ack − 1} 就是这个序号，服务端重新算一遍哈希，对得上就直接建连接。代价是 SYN 里带的 TCP 选项（窗口缩放、SACK）没地方存，只能借助时间戳选项塞进去一部分，所以 Linux 默认只在半连接队列满了时才启用（{tcp_syncookies = 1}）。
:::

:::deep TCP Fast Open：让 SYN 也能带数据
首次连接时服务端发给客户端一个加密 Cookie；以后客户端在 SYN 里带上 Cookie 和数据，服务端验证后立即交给应用，省掉 1 个 RTT。现实中因为中间设备常丢弃带未知选项的 SYN，再加上重放问题，部署很有限，这个思路后来在 [QUIC 的 0-RTT](#udp-quic) 里得到了更好的实现。
:::
`,
    myths: [
      { s: '三次握手的第三个 ACK 丢了，客户端会超时重传这个 ACK。', v: false, w: '纯 ACK 不会被重传，因为没人确认它。重传的是**服务端的 SYN+ACK**，客户端收到后再回一次 ACK。' },
      { s: '服务端没有调用 accept()，客户端的 connect() 就会一直阻塞。', v: false, w: '握手由内核完成。只要全连接队列没满，不调 accept 也能建立连接，客户端还能发数据，数据先存在接收缓冲区。' },
      { s: '一台服务器最多只能建立 65535 个 TCP 连接，因为端口只有 65535 个。', v: false, w: '连接由**四元组**标识。服务端都用同一个监听端口，客户端 IP 和端口不同就是不同连接，真正的上限是内存和文件描述符。65535（实际约 28000 个临时端口）限制的是**同一客户端 IP 连接同一个目的 IP:端口**。' },
      { s: 'SYN 报文绝对不能携带数据。', v: false, w: 'RFC 9293 允许 SYN 带数据，但接收方必须等握手完成才能交给应用；普通实现都不这么做。TCP Fast Open 则正式允许带数据并立即交付。' },
    ],
    qa: [
      { lv: 3, q: '描述三次握手的过程，以及双方状态的变化。', a: '1. 客户端发 {SYN, seq=x}，进入 **SYN_SENT**\n2. 服务端（LISTEN）回 {SYN+ACK, seq=y, ack=x+1}，进入 **SYN_RCVD**，连接放进半连接队列\n3. 客户端回 {ACK, ack=y+1}，进入 **ESTABLISHED**；服务端收到后也进入 ESTABLISHED，移入全连接队列，等 accept 取走', f: [
        { q: '哪几次可以携带数据？', a: '第三次可以，因为此时客户端已确认服务端可达、序号已同步。前两次按常规不带；若第一次就能带并交付，攻击者可以在 SYN 里塞大量数据消耗服务端。' },
        { q: 'connect() 和 accept() 分别在第几次握手后返回？', a: '{connect()} 在客户端收到第二次握手（SYN+ACK）后返回；{accept()} 要等第三次 ACK 到达、连接进入全连接队列后才能取到。' },
        { q: '第三次握手的 ACK 丢了，客户端直接发数据会怎样？', a: '数据包本身就带着正确的 ack，服务端收到后等同于收到第三次握手，转入 ESTABLISHED 并接收数据。所以通常没有任何影响。' },
      ] },
      { lv: 3, q: '为什么是三次握手，两次行不行？', a: '不行，核心原因是**防止历史连接**。旧的 SYN 迟到时，两次握手的服务端会直接建立连接并可能发送数据，而客户端根本不想要这个连接。三次握手给了客户端一次否决的机会：发现 {ack} 不是自己期望的值，就回 RST。\n\n其次，两次只能确认客户端的初始序号，服务端的初始序号没被确认，可靠传输无从谈起。', f: [
        { q: '那四次为什么不需要？', a: '服务端的「确认对方 SYN」和「发送自己的 SYN」可以合在一个包里。挥手时不能合并，是因为服务端可能还有数据没发完。' },
        { q: '两台机器同时向对方发 SYN 会怎样？', a: '这叫**同时打开**，RFC 允许。双方都从 SYN_SENT 进入 SYN_RCVD，再各回一个 SYN+ACK，最终建立**一条**连接，共交换四个包。现实中需要两端都固定源端口互连，很罕见。' },
      ] },
      { lv: 3, q: '什么是半连接队列和全连接队列？满了会怎样？', a: '半连接队列存 SYN_RCVD 状态、等第三次 ACK 的请求；全连接队列存握手完成、等 {accept()} 的连接。\n\n- 半连接满：没开 SYN Cookie 就丢弃新 SYN；开了就用 Cookie 继续服务\n- 全连接满：默认（{tcp_abort_on_overflow=0}）丢弃第三次的 ACK，服务端稍后重发 SYN+ACK，给应用一点时间；设为 1 则直接回 RST', f: [
        { q: '全连接队列满了，客户端会看到什么现象？', a: '客户端以为连接已建立，开始发数据，但服务端没有对应连接，数据被丢弃，客户端不断重传，表现为**请求卡住、延迟突刺**，最后超时或收到 RST。这种问题在客户端看是「连上了但没响应」，很有迷惑性。' },
        { q: '怎么调大全连接队列？', a: '同时调大 {net.core.somaxconn} 和应用 {listen()} 的 backlog（Nginx 的 {listen 80 backlog=4096}、Tomcat 的 {acceptCount}）。更重要的是找到 accept 慢的原因，比如 IO 线程被阻塞、GC 停顿。' },
        { q: 'SYN Flood 的原理和防御？', a: '攻击者伪造大量源 IP 发 SYN 却不回 ACK，占满半连接队列。防御：开启 SYN Cookie、增大 {tcp_max_syn_backlog}、减少 {tcp_synack_retries}，以及在上游用清洗设备或云厂商高防做 SYN 代理。' },
      ] },
      { lv: 2, q: '初始序号 ISN 为什么不能固定从 0 开始？', a: '一是避免旧连接的迟到报文落入新连接的窗口被误收；二是防止攻击者预测序号伪造报文。RFC 6528 用「计时器 + 对四元组和密钥的哈希」生成。', f: [
        { q: '序号是 32 位，会用完吗？', a: '会回绕。4 GB 数据就绕一圈，万兆网卡上只要约 3.4 秒。用时间戳选项做 **PAWS**（防序号回绕）：序号相同但时间戳更旧的报文丢弃。' },
      ] },
      { lv: 2, q: '向一个没有监听的端口发 SYN，会收到什么？', a: '主机在、端口没人监听：内核回 **RST**，客户端报 Connection refused，很快。主机不存在或防火墙静默丢包：没有任何回应，客户端一直重传直到超时，报 Connection timed out，很慢。这两种报错能帮你快速判断是「服务没起」还是「网络不通」。', f: [
        { q: '已经 ESTABLISHED 的连接又收到一个 SYN 会怎样？', a: '服务端不会断开，而是回一个 **Challenge ACK**，带着自己当前的序号。如果对方其实已经重启、没有这个连接，会对这个 ACK 回 RST，服务端收到后才释放旧连接。这样可以防止攻击者用伪造的 SYN 打断连接。' },
      ] },
    ],
    refs: [['RFC 9293：TCP（2022 年整合版）', 'https://www.rfc-editor.org/rfc/rfc9293'], ['RFC 6528：防御序号攻击', 'https://www.rfc-editor.org/rfc/rfc6528'], ['RFC 4987：SYN Flood 与防御', 'https://www.rfc-editor.org/rfc/rfc4987'], ['Linux 内核文档：ip-sysctl', 'https://docs.kernel.org/networking/ip-sysctl.html']],
  });

  CS.field('tcp-header', {
    title: 'TCP 首部（每行 32 位，点字段看说明）', at: 2,
    rows: [
      { n: '源端口', b: 16, d: '客户端通常由内核从临时端口范围里挑，Linux 默认 32768 到 60999，约 28000 个。' },
      { n: '目的端口', b: 16, d: '标识对端的哪个进程。源 IP、源端口、目的 IP、目的端口合称**四元组**，唯一确定一条连接。' },
      { n: '序号 seq', b: 32, tone: 'blue', d: '本段数据==第一个字节==在整个字节流中的编号。SYN 和 FIN 虽然不带数据，也各占一个序号。' },
      { n: '确认号 ack', b: 32, tone: 'green', d: '期望收到的下一个字节的序号，表示它之前的**全部**收到了（累积确认）。只有 ACK 标志为 1 时有效。' },
      { n: '数据偏移', b: 4, d: '首部长度，单位 4 字节。最小 5（20 字节），最大 15（60 字节），所以选项最多 40 字节。' },
      { n: '保留', b: 4, d: '未使用，必须为 0。' },
      { n: 'CWR', b: 1, tone: 'gray', d: '拥塞窗口已减小：告诉对方「你说的拥塞我知道了，已经降速」。和 ECN 配合。' },
      { n: 'ECE', b: 1, tone: 'gray', d: '回显拥塞通知：接收方看到 IP 头上的 ECN 拥塞标记后，用它告诉发送方。' },
      { n: 'URG', b: 1, tone: 'gray', d: '紧急指针有效。基本废弃，不建议使用。' },
      { n: 'ACK', b: 1, tone: 'green', d: '确认号有效。除了第一个 SYN 和部分 RST，之后所有报文都置 1。' },
      { n: 'PSH', b: 1, tone: 'gray', d: '提示接收方尽快把数据交给应用，不要等缓冲区攒满。' },
      { n: 'RST', b: 1, tone: 'red', d: '重置：立即终止连接，不走挥手。常见原因：端口没监听、连接已不存在、应用设置了 {SO_LINGER=0} 强关。' },
      { n: 'SYN', b: 1, tone: 'blue', d: '同步序号，建立连接时用。消耗一个序号。' },
      { n: 'FIN', b: 1, tone: 'orange', d: '我的数据发完了，关闭这个方向。消耗一个序号。' },
      { n: '窗口大小', b: 16, tone: 'yellow', d: '我的接收缓冲区还能装多少字节，用于**流量控制**。16 位最大 64 KB，靠握手时协商的窗口缩放选项最多再左移 14 位，达到 1 GB。' },
      { n: '校验和', b: 16, d: '覆盖伪首部（源/目的 IP、协议、长度）、首部和数据。算法较弱，不能替代应用层校验。' },
      { n: '紧急指针', b: 16, d: '配合 URG 使用，基本废弃。' },
      { n: '选项：MSS、窗口缩放、SACK 允许、时间戳…（0–40 字节）', b: 32, tone: 'purple', d: 'MSS、窗口缩放、SACK 允许这三个==只能在 SYN 报文里协商==，错过就没了。时间戳用于精确测 RTT 和防序号回绕。' },
    ],
  });

  /* ---------- 握手 ---------- */
  const mk = s => { s.q = s.seq([{ id: 'c', x: 290, label: '客户端', icon: 'laptop', tone: 'blue' }, { id: 's', x: 630, label: '服务端', icon: 'server', tone: 'orange' }], { top: 32, slope: 24, gap: 32 }); s.q.state('s', 'LISTEN', 'gray'); s.q.state('c', 'CLOSED', 'gray'); };
  const side = (s, id, str, tone) => s.q.note(id, str, { tone, side: id === 's' ? 1 : -1, dy: str.includes('\n') ? 42 : 32, size: 12.5 });
  const SYN = (o = {}) => async s => { await s.q.adv(o.pre || 14, 100); s.q.state('c', 'SYN_SENT', 'blue'); await s.q.msg('c', 's', 'SYN', { sub: 'seq=100', tone: 'blue', ...o }); };
  const S2 = (o = {}) => async s => { s.q.state('s', 'SYN_RCVD', 'orange'); await s.q.msg('s', 'c', 'SYN+ACK', { sub: 'seq=300  ack=101', tone: 'orange', ...o }); };
  const S3 = (o = {}) => async s => { s.q.state('c', 'ESTABLISHED', 'green'); side(s, 'c', 'connect() 返回', 'gray'); await s.q.msg('c', 's', 'ACK', { sub: 'seq=101  ack=301', tone: 'green', ...o }); };
  const EST = async s => { s.q.state('s', 'ESTABLISHED', 'green'); side(s, 's', '移入全连接队列\n等 accept() 取走', 'gray'); await s.q.adv(20); };

  const STEPS = {
    ok: [
      { t: '服务端先准备好：LISTEN', d: '服务端调用 {socket()}、{bind()}、{listen()} 后进入 LISTEN。之后的握手全部由**内核**完成，应用不参与。', run: async s => { await s.q.adv(20); } },
      { t: '第一次：SYN，seq = 100', d: '客户端调用 {connect()}，内核选一个随机初始序号，这里假设是 100。SYN 不带数据，但**消耗一个序号**。客户端进入 SYN_SENT 等待。', run: SYN() },
      { t: '第二次：SYN+ACK，seq = 300，ack = 101', d: '服务端为这个请求分配少量内存，放进**半连接队列**。{ack=101} 的意思是「100 号收到了，下一个我要 101」。同时把自己的初始序号 300 告诉对方。', run: async s => { side(s, 's', '放入半连接队列', 'gray'); await S2()(s); } },
      { t: '第三次：ACK，ack = 301', d: '客户端确认了 {ack} 正是自己期望的，进入 ESTABLISHED，{connect()} 返回。==这个 ACK 可以顺便带上第一批数据==。', run: S3() },
      { t: '服务端也进入 ESTABLISHED', d: '连接从半连接队列移到**全连接队列**。应用调用 {accept()} 就是从这里拿走一个连接，拿到新的文件描述符。', run: EST },
      { t: '开始传数据：序号接着往下走', d: 'SYN 占了 100，所以第一个数据字节是 101。发 200 字节后，对端回 {ack=301}，表示 101 到 300 都收到了。', run: async s => { await s.q.msg('c', 's', '数据 200 字节', { sub: 'seq=101  ack=301', tone: 'purple', pk: '数据' }); await s.q.msg('s', 'c', 'ACK', { sub: 'seq=301  ack=301', tone: 'green' }); } },
    ],
    syn: [
      { t: 'SYN 丢了：服务端毫不知情', d: '服务端什么都没收到，状态仍是 LISTEN。客户端在 SYN_SENT 干等。', run: SYN({ lost: 0.5 }) },
      { t: '客户端超时重传，序号不变', d: '初始超时 1 秒，==重传的 SYN 使用相同的 seq=100==。旧内核每次翻倍：1、2、4、8…；Linux 6.5 起前几次固定 1 秒再翻倍。', run: async s => { const y = s.q.y; await s.q.adv(46, 700); s.q.span('c', y, s.q.y, '等 1 秒', { dx: 24 }); await s.q.msg('c', 's', 'SYN（重传）', { sub: 'seq=100', tone: 'blue', pk: 'SYN' }); } },
      { t: '后续照常', d: '第二次、第三次握手正常进行。用户感受到的就是**多等了 1 秒**。监控里看到耗时集中在 1 秒、3 秒附近，多半就是握手丢包。', run: async s => { await S2()(s); await S3()(s); await EST(s); } },
      { t: '一直丢会怎样', d: '重传次数用完后 {connect()} 返回 {ETIMEDOUT}，默认要等两分钟以上。所以客户端库都应该设**连接超时**（1 到 3 秒），快速失败再换一台机器。', run: async s => { s.q.divider('若始终收不到回应：重试 6 次后放弃，约 127～131 秒', { tone: 'red' }); await s.q.adv(10); } },
    ],
    synack: [
      { t: '第一次握手正常', d: '服务端收到 SYN，进入 SYN_RCVD。', run: SYN() },
      { t: 'SYN+ACK 丢了', d: '客户端没收到确认，分不清是自己的 SYN 丢了，还是回复丢了。服务端也没等到第三次的 ACK。', run: S2({ lost: 0.5 }) },
      { t: '两边都会重传', d: '客户端重发 SYN；服务端收到重复的 SYN 后重发 SYN+ACK，它自己的定时器到点也会重发（{tcp_synack_retries} 默认 5 次）。', run: async s => { const y = s.q.y; await s.q.adv(40, 600); s.q.span('c', y, s.q.y, '1 秒超时', { dx: 24 }); await s.q.msg('c', 's', 'SYN（重传）', { sub: 'seq=100', tone: 'blue', pk: 'SYN' }); await s.q.msg('s', 'c', 'SYN+ACK（重传）', { sub: 'seq=300  ack=101', tone: 'orange', pk: 'SYN+ACK' }); } },
      { t: '连接建立', d: '重传的 SYN+ACK 使用同样的 seq=300。客户端回 ACK，一切恢复正常。', run: async s => { await S3()(s); await EST(s); } },
    ],
    ack: [
      { t: '前两次正常', d: '客户端收到 SYN+ACK，已经进入 ESTABLISHED。', run: async s => { await SYN()(s); await S2()(s); } },
      { t: '第三次的 ACK 丢了', d: '此时两边状态不一致：==客户端认为连接已建立，服务端还在 SYN_RCVD==。', run: S3({ lost: 0.5 }) },
      { t: '客户端不会重传 ACK', d: '纯 ACK 没有对应的确认，所以没有重传机制。等着的是服务端：它的定时器到点后重发 SYN+ACK，客户端再回一个 ACK。', run: async s => { const y = s.q.y; await s.q.adv(34, 500); s.q.span('s', y, s.q.y, '1 秒超时', { dx: 24 }); await s.q.msg('s', 'c', 'SYN+ACK（重传）', { sub: 'seq=300  ack=101', tone: 'orange', pk: 'SYN+ACK' }); } },
      { t: '更常见的情况：数据顺便补上了 ACK', d: '客户端往往紧接着就发数据，数据包里也带着 {ack=301}。服务端收到它就等于收到了第三次握手，直接进入 ESTABLISHED。', run: async s => { await s.q.msg('c', 's', '数据', { sub: 'seq=101  ack=301', tone: 'purple' }); await EST(s); } },
    ],
    old: [
      { t: '一个旧的 SYN 滞留在网络里', d: '客户端之前发过 {seq=90} 的 SYN，被某台路由器堵住了。随后客户端重启，那次连接早就不算数了。', run: async s => { await s.q.adv(16, 100); const y = s.q.y; s.d.oy = y; s.d.old = s.packet(300, y, '旧 SYN  seq=90', { tone: 'yellow', size: 12 }); s.arrow([298, y], [400, y + 9], { tone: 'yellow', dash: true, ms: 800, pad: 0 }); await s.d.old.to({ x: 460, y: y + 12 }, 800); s.text(460, y - 12, '滞留中', { size: 12.5, tone: 'yellow', cls: 'halo' }); await s.q.adv(40); } },
      { t: '客户端发起新连接，seq = 100', d: '新的 SYN 也上路了，但它走得比旧的慢。', run: async s => { s.q.state('c', 'SYN_SENT', 'blue'); const y = s.q.y; s.d.nw = s.packet(300, y, 'SYN  seq=100', { tone: 'blue', size: 12 }); s.arrow([298, y], [364, y + 6], { tone: 'blue', dash: true, ms: 600, pad: 0 }); await s.d.nw.to({ x: 420, y: y + 8 }, 600); s.d.ny = y; await s.q.adv(16); } },
      { t: '旧的 SYN 先到了', d: '服务端没法分辨新旧，照常回复 {ack=91}，进入 SYN_RCVD。==如果只有两次握手，它此刻已经建立了一条没人要的连接==。', run: async s => { const a = [462, s.d.oy + 14], b = [622, s.q.y + 8]; s.arrow(a, b, { tone: 'yellow', ms: 600, pad: 0 }); await s.d.old.to({ x: 600, y: s.q.y + 6 }, 600); s.d.old.out(120); await s.q.adv(12); s.q.state('s', 'SYN_RCVD', 'orange'); await s.q.msg('s', 'c', 'SYN+ACK', { sub: 'seq=300  ack=91', tone: 'orange' }); } },
      { t: '客户端发现不对，回 RST', d: '客户端期望 {ack=101}，收到的却是 91，说明对方确认的是一个历史连接，于是发 RST 中止。服务端退回 LISTEN。**第三次握手的价值就在这里：把否决权交给发起方。**', run: async s => { await s.q.msg('c', 's', 'RST', { sub: 'seq=91', tone: 'red' }); s.q.state('s', 'LISTEN', 'gray'); await s.q.adv(8); } },
      { t: '新的 SYN 到达，正常握手', d: '服务端重新回复，这次 {ack=101} 对得上，连接建立。整个过程没有产生错误的连接。', run: async s => { s.arrow([424, s.d.ny + 12], [622, s.q.y + 8], { tone: 'blue', dash: true, ms: 500, pad: 0 }); await s.d.nw.to({ x: 600, y: s.q.y + 6 }, 500); s.d.nw.out(120); await s.q.adv(12); s.q.state('s', 'SYN_RCVD', 'orange'); await s.q.msg('s', 'c', 'SYN+ACK', { sub: 'seq=400  ack=101', tone: 'orange', gap: 22 }); s.q.state('c', 'ESTABLISHED', 'green'); await s.q.msg('c', 's', 'ACK', { sub: 'ack=401', tone: 'green', gap: 6 }); s.q.state('s', 'ESTABLISHED', 'green'); await s.q.adv(8); } },
    ],
  };
  CS.demo('handshake', {
    title: '三次握手与各种丢包',
    size: o => [920, o.k === 'ok' ? 470 : o.k === 'syn' ? 440 : o.k === 'old' ? 510 : o.k === 'ack' ? 460 : 500],
    options: [{ key: 'k', label: '情况', choices: [['ok', '正常'], ['syn', 'SYN 丢'], ['synack', 'SYN+ACK 丢'], ['ack', 'ACK 丢'], ['old', '旧 SYN 迟到']] }],
    intro: '时间从上往下流。两侧的色条是各自的连接状态。序号用了好记的小数字：客户端从 100 开始，服务端从 300 开始。',
    setup: mk,
    steps: o => STEPS[o.k],
  });

  /* ---------- SYN Flood 仿真 ---------- */
  CS.demo('syn-flood', {
    type: 'sim', title: 'SYN Flood 与两个队列', size: [920, 400],
    stats: [{ key: 'ok', label: '正常用户连上', tone: 'green' }, { key: 'bad', label: '正常用户失败', tone: 'red' }, { key: 'rate', label: '最近 20 次成功率' }, { key: 'syn', label: '半连接队列' }, { key: 'acc', label: '全连接队列' }],
    controls: [
      { type: 'range', key: 'atk', label: '攻击强度', min: 0, max: 20, value: 0, fmt: x => x + ' 个/秒' },
      { type: 'range', key: 'app', label: '应用 accept 速度', min: 0, max: 6, step: 0.5, value: 4, fmt: x => x + ' 个/秒' },
      { type: 'toggle', key: 'ck', label: 'SYN Cookie', value: false },
    ],
    intro: '蓝色是正常用户，红色是伪造源地址的攻击。半连接条目等不到 ACK 要很久才超时（真实约 1 分钟，这里压缩成 7 秒）。',
    init(s, v, api) {
      s.n.a = s.host(80, 96, 'hacker', { label: '攻击者', sub: '伪造源 IP', tone: 'red' });
      s.n.u = s.host(80, 270, 'user', { label: '正常用户', tone: 'blue' });
      s.panel(250, 34, 420, 118, '半连接队列（SYN_RCVD，等第三次 ACK）'); s.panel(250, 214, 420, 118, '全连接队列（ESTABLISHED，等 accept）');
      s.n.app = s.host(810, 270, 'service', { label: '应用', sub: 'accept()', tone: 'orange' });
      s.d.sc = s.cells(270, 78, Array(9).fill(''), { w: 38, h: 50, gap: 5 }); s.d.ac = s.cells(270, 258, Array(6).fill(''), { w: 58, h: 50, gap: 7 });
      s.d.S = []; s.d.A = []; s.d.k = 0; s.d.u = 0; s.d.p = 0; s.d.ok = 0; s.d.bad = 0; s.d.hist = [];
      s.n.tip = s.text(460, 184, '', { size: 13.5, weight: 600, cls: 'halo' });
      s.line(674, 270, 770, 270, { tone: 'gray', dash: true }); s.path('M460 156V210', { tone: 'gray', dash: true });
      s.res = ok => { s.d[ok ? 'ok' : 'bad']++; s.d.hist.push(ok ? 1 : 0); if (s.d.hist.length > 20) s.d.hist.shift(); };
      s.tip = (t, tone) => { s.n.tip.label(t).tone(tone); s.d.tt = 1.6; };
      s.toAcc = async () => { if (s.d.A.length < 6) { s.d.A.push(1); s.res(true); } else { s.res(false); s.tip('全连接队列满：丢弃第三次 ACK', 'red'); } };
      s.syn = async bad => {
        const from = bad ? s.n.a : s.n.u; const y = bad ? 96 : 118;
        const fullA = s.d.A.length >= 6, fullS = s.d.S.length >= 9;
        const drop = fullA || (fullS && !v.ck);
        await s.fly(from, [252, y], { label: 'SYN', tone: bad ? 'red' : 'blue', ms: 480, size: 11, lost: drop ? 0.92 : 0 });
        if (drop) { if (!bad) { s.res(false); s.tip(fullA ? '全连接队列满：新 SYN 也被丢弃' : '半连接队列满：正常用户的 SYN 被丢弃', 'red'); } return; }
        if (s.d.S.length < 9) { const e = { bad, t: bad ? 7 : 0.7 }; s.d.S.push(e); }
        else { if (!bad) { s.tip('队列满，改用 Cookie：不存状态，凭 ACK 直接建连接', 'green'); await s.wait(700); s.toAcc(); } }
      };
    },
    tick(s, dt, v, api) {
      const d = s.d;
      d.k += v.atk * dt; while (d.k > 1) { d.k--; s.syn(true); }
      d.u += 1.3 * dt; while (d.u > 1) { d.u--; s.syn(false); }
      for (const e of [...d.S]) { e.t -= dt; if (e.t <= 0) { d.S.splice(d.S.indexOf(e), 1); if (!e.bad) s.toAcc(); } }
      if (d.A.length) { d.p += v.app * dt; if (d.p >= 1) { d.p = 0; d.A.shift(); s.fly([674, 270], s.n.app, { label: 'fd', tone: 'green', ms: 380, size: 11 }); } }
      d.sc.forEach((c, i) => { const e = d.S[i]; c.tone(e ? (e.bad ? 'red' : 'blue') : null); c.label(e ? (e.bad ? '假' : '真') : ''); });
      d.ac.forEach((c, i) => c.tone(d.A[i] ? 'green' : null));
      if (d.tt > 0 && (d.tt -= dt) <= 0) s.n.tip.label('');
      api.stat('ok', d.ok); api.stat('bad', d.bad); api.stat('syn', d.S.length + ' / 9'); api.stat('acc', d.A.length + ' / 6');
      api.stat('rate', d.hist.length ? Math.round(d.hist.reduce((a, b) => a + b, 0) / d.hist.length * 100) + '%' : '–');
      const msg = v.app === 0 ? '应用不调 accept，全连接队列只进不出，很快连新 SYN 都收不进来。**这和攻击无关，是应用自己卡住了。**' : v.atk >= 3 && !v.ck ? '假的 SYN 占满半连接队列，正常用户挤不进来。**打开 SYN Cookie 试试。**' : v.atk >= 3 ? 'Cookie 生效：队列满时不再存状态，把信息编进序号里，等 ACK 回来再验证。攻击者不会回 ACK，什么都占不到。' : '队列基本是空的，连接来了就走。把攻击强度拉高看看。';
      if (msg !== d.msg) { d.msg = msg; api.log(msg); }
    },
  });
})();
