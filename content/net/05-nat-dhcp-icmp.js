(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'nat-dhcp-icmp', line: 'N', no: 5, freq: 2,
    name: 'NAT、DHCP 与 ICMP', short: 'NAT 与 DHCP', en: 'NAT, DHCP & ICMP', kw: 'ping traceroute 端口映射 打洞 内网穿透 租约 DORA CGNAT',
    sum: '几十台设备怎么共用一个公网 IP，IP 是谁发的，ping 和 traceroute 又做了什么。',
    lead: '这三个协议撑起了日常上网的地基：插上网线，DHCP 发给你一个内网地址；出门时 NAT 把它换成公网地址；出了问题，用 ICMP 做的 ping 和 traceroute 找故障点。',
    tldr: [
      'NAT（NAPT）用「公网 IP + 端口」区分内网设备，路由器维护一张**映射表**。',
      'NAT 默认只允许由内向外发起；外面主动进来查不到映射就丢弃，要靠端口映射或打洞。',
      'NAT 表项会超时：TCP 长连接长时间没数据就可能被悄悄删掉，所以应用层要**心跳**。',
      'DHCP 四步 DORA：**Discover、Offer、Request、Ack**，走 UDP 67/68，前两步客户端还没有 IP。',
      '租约过半（T1）时单播续租，87.5%（T2）时改成广播续租。',
      'ICMP 装在 IP 包里，**没有端口**；{ping} 用回显请求 / 应答（类型 8 / 0）。',
      '{traceroute} 利用 TTL 从 1 递增，让沿途路由器逐个回「超时」（类型 11）暴露自己。',
      '==ping 不通不代表主机挂了，ping 通也不代表服务正常。==',
    ],
    body: String.raw`
## NAT：一个公网 IP 养活全家

IPv4 地址不够用，家庭和公司内部用私有地址，出口处统一换成公网地址。问题是回来的包都写着同一个公网 IP，怎么分给不同设备？答案是**借用端口**。

@demo nat

### NAT 带来的后果

- **外部无法主动连入**。想在家里开服务，得配端口映射，或用 frp、Tailscale 这类内网穿透。
- **表项超时**。很多 NAT 设备对 UDP 映射只保留 30 秒到几分钟，对空闲 TCP 连接可能几分钟到几小时。连接两端都以为还活着，中间的映射已经没了，包发出去石沉大海。这就是移动端推送、WebSocket、数据库连接池都要做**心跳**的原因。
- **端口有上限**。一个公网 IP 对同一个目的地址和端口最多约 6 万个并发映射。云上大量短连接访问同一个下游时会遇到 **SNAT 端口耗尽**，表现为偶发连接超时。
- **破坏端到端**。协议如果把 IP 写在载荷里（FTP 主动模式、SIP），NAT 需要专门的 ALG 去改内容。

:::deep 两台都在 NAT 后面的设备怎么直连：UDP 打洞
视频通话和 P2P 下载要解决的就是这个。双方先各自连上公网的 STUN 服务器，得知自己被映射成了什么公网地址和端口，再通过信令服务器交换。然后**同时**向对方的公网地址发 UDP 包：自己发出去的包会在自己的 NAT 上建立映射，等对方的包到达时就能进来了。如果某一方是「对称型 NAT」（对不同目的地使用不同端口），猜不中端口，就只能通过 TURN 服务器中转。WebRTC 的 ICE 框架把这套流程自动化了。
:::

## DHCP：IP 地址是怎么发下来的

刚开机的电脑什么都没有：没有 IP，不知道网关，连 DHCP 服务器在哪都不知道。只能喊。

@demo dhcp

- 前两步客户端没有 IP，所以源地址写 {0.0.0.0}，目的地址写 {255.255.255.255}。
- 第三步 Request 仍然是**广播**，因为可能有多台 DHCP 服务器都给了 Offer，广播可以让没被选中的那几台收回地址。
- 除了 IP，还会下发掩码、网关、DNS 服务器、租期。
- 服务器不在本网段时，由路由器做 **DHCP 中继**，把广播转成单播送过去。

## ICMP：网络层的信使

| 类型 | 含义 | 什么时候出现 |
|---|---|---|
| 8 / 0 | 回显请求 / 回显应答 | {ping} |
| 3 | 目的不可达 | 代码 0 网络不可达、1 主机不可达、3 端口不可达、4 需要分片但 DF 置位 |
| 11 | 超时 | TTL 减到 0；{traceroute} 靠它 |
| 5 | 重定向 | 告诉主机有更好的下一跳，出于安全常被禁用 |

差错报文会带上**出错包的 IP 首部和后面至少 8 个字节**，正好包含 TCP/UDP 端口，源主机据此知道是哪个连接出了问题。为了防止风暴，ICMP 差错报文自己出错时不会再产生差错报文。

## traceroute：故意让包死在路上

@demo traceroute

不同实现探测包不一样：Linux 默认发 UDP 到不太可能有人监听的高端口（从 33434 开始），到终点时收到「端口不可达」；Windows 的 {tracert} 发 ICMP 回显；{traceroute -T -p 443} 用 TCP SYN，最容易穿过防火墙。

:::warn 看懂 traceroute 的星号
某一跳显示 {* * *} 但后面的跳正常，说明那台路由器只是不回 ICMP 或做了限速，**不是故障**。真正的故障是从某一跳开始后面全是星号。还要记住去程和回程可能走不同的路，延迟突增也可能是回程造成的。
:::
`,
    myths: [
      { s: 'ping 不通某台服务器，说明它宕机了。', v: false, w: '可能只是防火墙或安全组禁了 ICMP，很多云主机默认如此。要确认服务是否活着，应该测端口：{nc -vz host 443} 或 {curl}。' },
      { s: 'ping 使用的是 TCP 协议的 7 号端口。', v: false, w: 'ping 用 ICMP，ICMP 直接装在 IP 里，**没有端口**。7 号端口是另一个早已不用的 echo 服务。' },
      { s: 'NAT 就是防火墙，所以内网是安全的。', v: false, w: 'NAT 顺带挡住了外部主动连入，但它不检查内容，也挡不住由内向外的连接，木马主动外连照样畅通。' },
    ],
    qa: [
      { lv: 3, q: 'NAT 是怎么工作的？内网两台机器用了相同的源端口怎么办？', a: '出方向时，网关把「内网 IP:端口」换成「公网 IP:新端口」，并记录映射；回方向时按目的端口查表换回来。\n\n两台机器源端口相同也没关系，网关会给它们分配**不同的公网端口**，表里是两条不同的记录。', f: [
        { q: 'NAT 改了 IP 和端口，TCP 校验和怎么办？', a: 'TCP/UDP 校验和覆盖伪首部（含 IP 地址）和端口，所以 NAT 必须同步更新 IP 首部校验和与 TCP/UDP 校验和，用增量算法，不用重新扫整个包。' },
        { q: '服务器端看到大量不同用户来自同一个 IP，会有什么问题？', a: '按 IP 限流或封禁会**误伤**：一个学校、一个运营商 CGNAT 后面可能有成千上万用户。所以限流要结合用户 ID、设备指纹、Token 等维度。' },
      ] },
      { lv: 2, q: '说说 DHCP 的过程。', a: '1. **Discover**：客户端广播找服务器\n2. **Offer**：服务器给出一个可用 IP 和参数\n3. **Request**：客户端广播说要用哪台服务器给的地址\n4. **Ack**：服务器确认，客户端开始使用\n\n基于 UDP，服务器 67，客户端 68。', f: [
        { q: '为什么 Request 还要广播？', a: '让其他也给过 Offer 的服务器知道自己没被选中，把预留的地址收回。此时客户端也还没正式拥有 IP。' },
        { q: '收到 Ack 就直接用这个地址吗？', a: '规范建议先发 ARP 探测确认没人在用；有冲突就发 Decline 重新申请。' },
        { q: '租期内 DHCP 服务器挂了会断网吗？', a: '不会马上断。租约没到期地址照用；50% 时向原服务器单播续租失败，87.5% 时广播向任意服务器续租，都失败才在到期时放弃地址，退回 {169.254.x.x}。' },
      ] },
      { lv: 2, q: 'ping 的原理是什么？能 ping 通但是访问不了网页，可能是什么原因？', a: 'ping 发 ICMP 回显请求，对方内核直接回回显应答，用时间差算 RTT，用序号统计丢包。\n\n能 ping 通说明三层可达。网页打不开要往上查：Web 服务没启动或没监听对应网卡；80/443 被防火墙或安全组挡住；DNS 正常但证书错误；应用返回 5xx；或 **MTU 问题**，小包能过大包过不去。', f: [
        { q: 'ping 127.0.0.1 和 ping 本机 IP 会经过网卡吗？', a: '都不会真正出网卡。内核发现目的地址是本机，就走环回设备直接交给协议栈的接收路径。拔掉网线 ping 127.0.0.1 照样通。' },
        { q: '为什么网断了，ping 本机还能通？', a: '同上，本机地址的路由指向环回接口，数据只在内核里绕了一圈。它只能证明协议栈正常。' },
      ] },
      { lv: 1, q: 'traceroute 是怎么得到沿途每一跳的？', a: '依次发送 TTL = 1、2、3… 的探测包。第 n 跳路由器把 TTL 减到 0，丢包并回 ICMP 超时，源地址就是它自己。到达终点后，UDP 版收到「端口不可达」，ICMP 版收到回显应答，于是停止。', f: [
        { q: '为什么同一跳有时显示几个不同的 IP？', a: '路由器做了 **ECMP** 等价多路径，每个探测包源端口或校验和不同，被哈希到了不同路径。{paris-traceroute} 通过固定五元组来避免。' },
      ] },
    ],
    refs: [['RFC 2131：DHCP', 'https://www.rfc-editor.org/rfc/rfc2131'], ['RFC 792：ICMP', 'https://www.rfc-editor.org/rfc/rfc792'], ['RFC 3022：传统 NAT', 'https://www.rfc-editor.org/rfc/rfc3022'], ['RFC 8489 / 8445：STUN 与 ICE', 'https://www.rfc-editor.org/rfc/rfc8445']],
  });

  /* ---------- NAT ---------- */
  CS.demo('nat', {
    title: 'NAPT：用端口区分内网设备', size: [920, 460],
    intro: '两台内网设备同时访问同一台服务器，而且碰巧都用了源端口 5000。',
    setup(s) {
      s.panel(20, 20, 300, 260, '内网 192.168.1.0/24');
      s.n.a = s.host(110, 96, 'laptop', { label: '笔记本', sub: '192.168.1.10', tone: 'blue' });
      s.n.b = s.host(110, 212, 'phone', { label: '手机', sub: '192.168.1.11', tone: 'green' });
      s.n.r = s.host(400, 150, 'wifi', { label: 'NAT 网关', sub: '公网 203.0.113.5', k: 1.4, tone: 'yellow' });
      s.n.w = s.host(810, 110, 'server', { label: '服务器', sub: '93.184.216.34:80' });
      s.n.x = s.host(810, 232, 'hacker', { label: '陌生主机', sub: '198.51.100.9' }).set({ o: 0.35 });
      s.link(s.n.a, s.n.r); s.link(s.n.b, s.n.r); s.link(s.n.r, s.n.w);
      s.d.t = s.table(120, 312, { title: 'NAT 映射表', cols: [{ w: 200, t: '内网地址' }, { w: 220, t: '公网地址' }, { w: 260, t: '远端' }], min: 3 });
      s.hdr = (x, y, a, b, tone) => { const n = s.box(x, y, 210, 46, { label: '源 ' + a + '\n目 ' + b, size: 12.5, weight: 500, mono: true, tone, r: 5 }); if (!s.instant) n.pop(220); return n; };
    },
    steps: [
      { t: '笔记本发出请求，源地址是私有地址', d: '{192.168.1.10} 在公网上不可路由，服务器就算收到也没法回。必须在出口处换掉。', async run(s) { s.d.h = s.hdr(256, 60, '192.168.1.10:5000', '93.184.216.34:80', 'blue'); await s.fly(s.n.a, s.n.r, { label: 'GET', tone: 'blue' }); } },
      { t: '网关改写源地址，并记一条映射', d: '源地址换成公网 IP，源端口换成一个空闲端口 {40001}。同时更新 IP 和 TCP 校验和，再把对应关系写进表里。', async run(s) { s.d.r1 = s.d.t.add(['192.168.1.10:5000', '203.0.113.5:40001', '93.184.216.34:80'], { tone: 'blue' }); s.d.h.out(); s.d.h = s.hdr(604, 60, '203.0.113.5:40001', '93.184.216.34:80', 'blue'); await s.n.r.pulse(1); await s.fly(s.n.r, s.n.w, { label: 'GET', tone: 'blue' }); } },
      { t: '手机也用源端口 5000，分到不同的公网端口', d: '内网端口相同不冲突，因为网关给它分配的是 {40002}。服务器看到的是==同一个 IP 的两个不同端口==。', async run(s) { s.d.h.out(); s.d.h = s.hdr(604, 60, '203.0.113.5:40002', '93.184.216.34:80', 'green'); await s.fly(s.n.b, s.n.r, { label: 'GET', tone: 'green' }); s.d.r2 = s.d.t.add(['192.168.1.11:5000', '203.0.113.5:40002', '93.184.216.34:80'], { tone: 'green' }); await s.fly(s.n.r, s.n.w, { label: 'GET', tone: 'green' }); } },
      { t: '响应回来，按目的端口查表', d: '服务器把响应发给 {203.0.113.5:40002}。网关查表，发现属于手机，把目的地址改回 {192.168.1.11:5000} 送进内网。', async run(s) { s.d.h.out(); await s.fly(s.n.w, s.n.r, { label: '200 OK → 40002', tone: 'orange' }); if (!s.instant) await s.d.r2.to({ x: 8 }, 120).then(n => n.to({ x: 0 }, 160)); await s.fly(s.n.r, s.n.b, { label: '200 OK', tone: 'orange' }); s.check(168, 196); } },
      { t: '陌生主机主动连进来：查不到映射，丢弃', d: '目的端口 {8080} 在表里没有记录，网关不知道该给谁，只能丢掉。想让它进来，要手工配**端口映射**：公网 8080 固定转给某台内网机器。', async run(s) { s.n.x.dim(1); await s.fly(s.n.x, s.n.r, { label: 'SYN → 8080', tone: 'red', lost: 0.86, ms: 1000 }); } },
      { t: '长时间没有数据，映射被回收', d: '表的容量有限，空闲条目会超时删除。之后服务器再推数据就进不来了，==而两端的 TCP 连接状态都还是 ESTABLISHED==。应用层心跳就是为了不断刷新这个计时器。', async run(s) { s.d.r1.tone('gray'); await s.wait(500); s.d.t.del(s.d.r1); await s.wait(300); await s.fly(s.n.w, s.n.r, { label: '推送 → 40001', tone: 'orange', lost: 0.86, ms: 1000 }); } },
    ],
  });

  /* ---------- DHCP ---------- */
  CS.demo('dhcp', {
    title: 'DHCP 四步拿到 IP', size: [920, 500],
    intro: '刚连上 Wi-Fi 的电脑没有 IP，也不知道服务器在哪。',
    setup(s) { s.q = s.seq([{ id: 'c', x: 250, label: '新电脑', sub: '0.0.0.0', icon: 'laptop', tone: 'blue' }, { id: 's', x: 670, label: 'DHCP 服务器', sub: '192.168.1.1', icon: 'wifi', tone: 'orange' }], { top: 38, slope: 22, gap: 34 }); },
    steps: [
      { t: 'Discover：有没有 DHCP 服务器？', d: '源 IP 填 {0.0.0.0}，目的 IP 填 {255.255.255.255}，目的 MAC 也是广播。UDP 源端口 68，目的端口 67。报文里带着自己的 MAC。', async run(s) { s.q.state('c', '没有 IP', 'gray', { mono: false }); await s.q.msg('c', 's', 'Discover', { sub: '广播 0.0.0.0:68 → 255.255.255.255:67', tone: 'blue' }); } },
      { t: 'Offer：给你一个，要不要？', d: '服务器从地址池挑一个空闲 IP 预留，连同掩码、网关、DNS、租期一起回复。局域网里若有多台服务器，会收到多个 Offer。', async run(s) { s.q.note('s', '预留 192.168.1.23', { tone: 'orange', side: 1 }); await s.q.msg('s', 'c', 'Offer', { sub: '192.168.1.23，租期 24 小时', tone: 'orange' }); } },
      { t: 'Request：我选这台服务器给的', d: '==仍然是广播==。这样其他服务器也能听到自己落选了，把预留的地址放回池子。', async run(s) { await s.q.msg('c', 's', 'Request', { sub: '广播：我要 192.168.1.23，来自 .1', tone: 'blue' }); } },
      { t: 'Ack：确认，开始计租期', d: '客户端再发一次 ARP 探测，确认没有别人在用这个地址，然后正式启用。现在它有了 IP、掩码、网关和 DNS，可以上网了。', async run(s) { s.q.note('s', '写入租约表', { tone: 'orange', side: 1 }); await s.q.msg('s', 'c', 'Ack', { sub: '租约生效', tone: 'green' }); s.q.state('c', '192.168.1.23', 'green'); await s.q.adv(24); } },
      { t: '租约过半：悄悄续租', d: '用到 50% 租期（T1）时，客户端**单播**向原服务器续租。失败的话到 87.5%（T2）改用广播找任意服务器。所以你的手机可以好几天都是同一个 IP。', async run(s) { s.q.divider('12 小时后（T1 = 50%）', { tone: 'yellow' }); await s.q.adv(26); await s.q.msg('c', 's', 'Request', { sub: '单播续租', tone: 'blue', gap: 14 }); await s.q.msg('s', 'c', 'Ack', { sub: '再给 24 小时', tone: 'green', gap: 0 }); } },
    ],
  });

  /* ---------- traceroute ---------- */
  CS.demo('traceroute', {
    title: 'traceroute：TTL 从 1 开始往上加', size: [920, 420],
    intro: '目标是最右边的服务器，中间有三台路由器。',
    setup(s) {
      const X = [80, 280, 470, 660, 850];
      s.n.h = s.host(X[0], 110, 'laptop', { label: '我', tone: 'blue' });
      s.n.r = [1, 2, 3].map(i => s.host(X[i], 110, 'router', { label: '路由器 ' + i, sub: ['192.168.1.1', '10.20.0.1', '172.30.5.9'][i - 1] }));
      s.n.t = s.host(X[4], 110, 'server', { label: '目标', sub: '93.184.216.34', tone: 'orange' });
      const all = [s.n.h, ...s.n.r, s.n.t]; all.slice(1).forEach((n, i) => s.link(all[i], n));
      s.d.all = all;
      s.d.t = s.table(210, 226, { title: '$ traceroute -n 93.184.216.34', cols: [{ w: 70, t: '跳数' }, { w: 210, t: '地址' }, { w: 220, t: '三次往返时延' }], min: 4 });
      s.probe = async (ttl, die, tone) => { const pk = s.packet(all[0].x + 30, 72, 'TTL=' + ttl, { tone: 'blue' }); let left = ttl; for (let i = 1; i < all.length; i++) { await pk.to({ x: all[i].x }, 420, CS.EASE.lin); if (i === die) break; left--; pk.label('TTL=' + left); } if (die < all.length - 1) { pk.label('TTL=0').tone('red'); await pk.shake(); } await pk.out(120); await s.fly(all[die], all[0], { via: [[all[die].x, 176], [all[0].x, 176]], label: tone === 'green' ? '端口不可达' : 'ICMP 超时', tone: tone || 'red', ms: 900, pad: 0 }); };
    },
    steps: [
      { t: 'TTL = 1：死在第一台路由器', d: '路由器 1 把 TTL 减到 0，丢弃这个包，并用自己的地址回一个 ICMP「超时」。于是我们知道了第一跳是谁。', async run(s) { await s.probe(1, 1); s.d.t.add(['1', '192.168.1.1', '1.1  1.0  1.2 ms']); } },
      { t: 'TTL = 2：多走一跳', d: '第一台减到 1 放行，第二台减到 0。每一跳默认探测 3 次，得到三个时延，可以看出抖动。', async run(s) { await s.probe(2, 2); s.d.t.add(['2', '10.20.0.1', '6.3  6.1  6.4 ms']); } },
      { t: 'TTL = 3：这台路由器不肯回', d: '有些路由器关闭了 ICMP 或限速，等不到回应就显示星号。==只要后面的跳还能通，就不是故障==。', async run(s) { const pk = s.packet(s.d.all[0].x + 30, 72, 'TTL=3', { tone: 'blue' }); for (let i = 1; i < 4; i++) { await pk.to({ x: s.d.all[i].x }, 420, CS.EASE.lin); pk.label('TTL=' + (3 - i)); } pk.tone('gray'); await pk.out(400); s.d.t.add(['3', '*', '*  *  *'], { tone: 'gray' }); } },
      { t: 'TTL = 4：到达目标', d: '目标主机收到的是发往高位 UDP 端口的包，没人监听，于是回「端口不可达」（类型 3 代码 3）。traceroute 看到这个就知道到头了。', async run(s) { await s.probe(4, 4, 'green'); s.d.t.add(['4', '93.184.216.34', '38.2  38.0  38.5 ms'], { tone: 'green' }); } },
    ],
  });
})();
