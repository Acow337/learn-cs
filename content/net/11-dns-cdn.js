(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'dns-cdn', line: 'N', no: 11, freq: 3,
    name: 'DNS 与 CDN', short: 'DNS 与 CDN', en: 'DNS & Content Delivery', kw: '域名解析 递归 迭代 CNAME A记录 TTL 根服务器 HTTPDNS DoH 劫持 边缘节点 回源 Anycast',
    sum: '域名怎么变成 IP，以及为什么同一个域名每个人解析到的 IP 都不一样。',
    lead: 'DNS 是互联网最大的分布式数据库：没有哪台机器存着全部记录，却能在几十毫秒内回答任何一个域名。CDN 则巧妙地利用了它：==解析时给不同的人不同的答案==，就能把用户带到最近的机房。',
    tldr: [
      '查询顺序：浏览器缓存 → 系统缓存 / hosts → 本地 DNS → **根 → 顶级域 → 权威**。',
      '客户端到本地 DNS 是==递归==（你帮我查到底），本地 DNS 到各级服务器是==迭代==（我告诉你去问谁）。',
      '默认走 **UDP 53**；响应太大被截断、或做区域传送时用 **TCP 53**。',
      'A → IPv4，AAAA → IPv6，**CNAME → 另一个域名**，MX → 邮件，NS → 谁负责这个域，TXT → 验证信息。',
      'TTL 决定缓存多久。**切换 IP 前先把 TTL 调小**，等旧缓存过期再动手。',
      'CDN 接入：域名 CNAME 到 CDN 厂商，由它的调度系统按用户位置返回最近的边缘节点。',
      'CDN 命中就在边缘直接返回；未命中要**回源**，再缓存下来。',
      '传统 DNS 是明文且无校验，会被劫持；对策有 DoH / DoT（加密）、DNSSEC（签名）、HTTPDNS（绕开本地 DNS）。',
    ],
    body: String.raw`
## 域名是一棵倒着写的树

{www.example.com.} 要从右往左读。最右边那个平时省略的点是**根**，然后是顶级域 {com}，再是 {example}，最后是主机名 {www}。每一级只需要知道==下一级由谁负责==，这就是它能扩展到几亿个域名的原因。

根服务器有 13 个**名字**（a 到 m），但不是 13 台机器：靠 Anycast，全球有上千个实例共用这 13 组 IP，你访问的是离你最近的那个。

## 一次完整的解析

三种情况切换着看：第一次访问、有缓存、接了 CDN。

@demo dns

### 递归和迭代到底差在哪

- **递归查询**：我只问你一次，你必须给我最终答案。客户端问本地 DNS 就是这种。
- **迭代查询**：你不知道答案，就告诉我下一步该问谁，我自己去问。本地 DNS 问根、顶级域、权威就是这种。

根服务器不提供递归，否则全世界的查询都压在它身上早就垮了。

## 记录类型

| 类型 | 内容 | 用途与注意 |
|---|---|---|
| A / AAAA | IPv4 / IPv6 地址 | 一个域名可以配多条，实现最简单的负载均衡 |
| CNAME | 另一个域名 | 接入 CDN、云负载均衡。==同名下不能再有其他记录==，所以不能放在根域名（example.com）上 |
| NS | 负责该域的权威服务器 | 把子域委派出去 |
| MX | 邮件服务器，带优先级 | 数字越小越优先 |
| TXT | 任意文本 | 域名所有权验证、SPF、DKIM |
| SRV | 主机 + 端口 + 权重 | 服务发现，K8s 里也会生成 |
| PTR | IP → 域名 | 反向解析，邮件反垃圾会查 |
| HTTPS / SVCB | 支持的协议、端口、ECH 公钥 | 让浏览器第一次就直接用 HTTP/3 |

~~~bash
dig www.example.com             # 看解析结果和剩余 TTL
dig +trace www.example.com      # 从根开始一级级地走一遍
dig @8.8.8.8 www.example.com    # 指定 DNS 服务器，排查「只有某些人解析不对」
~~~

## 为什么用 UDP，什么时候改用 TCP

一问一答，数据小，用 UDP 一个 RTT 搞定，服务器也不用维护连接。换成 TCP 要多一次握手。

必须用 TCP 的情况：

- 响应放不下。传统上限是 512 字节，EDNS0 可以协商更大（通常 1232，避免分片）。仍放不下时响应里 {TC=1}，客户端改用 TCP 重问。
- **区域传送**（主从权威服务器同步整个域），要求可靠。
- DoT、DoH 这些加密方案本身就建立在 TCP / QUIC 上。

:::warn 改了 DNS 为什么还有人访问旧机器
因为缓存有很多层：浏览器、操作系统、本地 DNS，甚至有的运营商和 JVM（装了安全管理器时默认永久缓存，否则缓存 30 秒）会无视 TTL。安全的切换流程是：==提前一两天把 TTL 从 3600 降到 60 → 等旧 TTL 全部过期 → 改 IP → 新旧机器同时服务一段时间 → 观察旧机器流量归零再下线 → 把 TTL 调回去==。
:::

## CDN：把内容搬到用户门口

CDN 要解决两个问题：**用户该去哪个节点**，以及**节点上没有怎么办**。

1. **调度**。DNS 调度：权威服务器看是谁来问（本地 DNS 的地址，或 EDNS Client Subnet 带来的用户网段），返回合适的节点 IP。Anycast 调度：所有节点宣告同一个 IP，由 BGP 把用户路由到最近的一个。
2. **缓存与回源**。节点按==缓存键==（通常是 URL，可以配置忽略某些参数）查找，命中就返回，未命中向上级节点或源站取。

下面的仿真里，三个城市的用户不停请求同一批文件，看命中率和源站压力怎么随 TTL 变化。

@demo cdn-sim

:::case CDN 命中率低，先查这几条
- URL 上带了随机参数或时间戳，每个请求的缓存键都不同。
- 源站返回了 {Cache-Control: private / no-store} 或者 {Set-Cookie}，节点不敢缓存。
- {Vary: User-Agent} 把同一个资源拆成几千份。
- TTL 太短，或者文件太冷门，被节点淘汰。

更新静态资源的正确做法不是刷新 CDN，而是==文件名带内容哈希==（{app.3f9c2a.js}）+ 一年的缓存，HTML 本身不缓存或只做协商缓存。
:::

## DNS 会被怎么攻击

| 问题 | 发生了什么 | 对策 |
|---|---|---|
| 劫持 | 运营商或路由器返回错误 IP，插广告、跳钓鱼站 | DoH / DoT 加密，App 用 HTTPDNS |
| 缓存投毒 | 抢在权威之前伪造应答，污染本地 DNS | 随机源端口 + 随机事务 ID，DNSSEC 签名 |
| 反射放大 | 伪造受害者 IP 发小查询，换来几十倍的大响应打向受害者 | 不开放公共递归，响应限速 |
| 隧道 | 把数据编码在子域名里偷偷外传 | 监控异常长、异常多的查询 |

**HTTPDNS** 是移动端常见做法：App 直接用 HTTP 向固定 IP 的服务查询域名，完全绕开运营商的本地 DNS，还能拿到真实用户 IP，调度更准。
`,
    myths: [
      { s: 'DNS 只使用 UDP 协议。', v: false, w: '响应过大被截断、区域传送、DoT / DoH 都不是 UDP。防火墙只放行 UDP 53、封了 TCP 53，会造成偶发解析失败，很难排查。' },
      { s: '全球只有 13 台根域名服务器，攻击掉它们互联网就瘫痪了。', v: false, w: '是 13 组地址，背后通过 Anycast 部署了上千个实例。而且各级都有缓存，顶级域的 NS 记录 TTL 长达两天，根短时间不可用影响也有限。' },
      { s: 'CDN 只能加速静态资源。', v: false, w: '动态请求也能受益：用户就近接入边缘节点，TCP / TLS 握手的 RTT 变短，节点到源站走优化过的专线和预热好的长连接。只是内容本身不缓存。' },
    ],
    qa: [
      { lv: 3, q: 'DNS 解析的完整过程是怎样的？', a: '1. 查浏览器缓存、操作系统缓存、hosts 文件\n2. 都没有就向本地 DNS 服务器发**递归**查询\n3. 本地 DNS 有缓存直接返回；没有就**迭代**：问根，得到 .com 服务器的地址；问 .com，得到 example.com 权威服务器的地址；问权威，得到 IP\n4. 按 TTL 缓存并返回给客户端', f: [
        { q: '本地 DNS 是怎么知道根服务器地址的？', a: '软件里内置了一份根提示文件（root hints），列着 13 组根服务器的 IP，启动时用它去获取最新列表。' },
        { q: '一个域名对应多个 IP 时，客户端怎么选？', a: '服务器通常轮换返回顺序，客户端大多取第一个，连不上再试下一个；同时有 IPv6 和 IPv4 时用 Happy Eyeballs 赛跑。DNS 负载均衡很粗糙：它不知道后端死活和负载，受缓存影响切换也慢，所以后面还要配四层、七层负载均衡。' },
        { q: '怎么优化 DNS 耗时？', a: '减少页面引用的域名数量；用 {<link rel="dns-prefetch">} 或 {preconnect} 提前解析；适当加长 TTL；移动端用 HTTPDNS 并在本地预解析；服务端内部调用使用连接池避免重复解析。' },
      ] },
      { lv: 3, q: 'CDN 的工作原理是什么？', a: '- 业务域名 CNAME 到 CDN 提供的域名\n- 用户解析时，CDN 的权威 DNS 根据用户位置、运营商、节点负载返回最优边缘节点的 IP\n- 用户请求边缘节点：命中缓存直接返回；未命中则向上级节点或源站**回源**，拿到后缓存并返回', f: [
        { q: '本地 DNS 和用户不在同一个地方，调度错了怎么办？', a: '比如用户在上海却用了 8.8.8.8。解决办法是 EDNS Client Subnet，让递归服务器把用户网段一起带给权威；或者用 HTTPDNS 直接拿到用户 IP；或者用 Anycast 让路由来决定。' },
        { q: '源站更新了，怎么让 CDN 上的内容更新？', a: '优先用带哈希的文件名，天然不需要刷新。确实要改同名文件时调用厂商的刷新接口（purge），大促前还可以**预热**，主动把资源推到各节点，避免开场时集体回源。' },
        { q: '大量请求同时未命中，会不会打垮源站？', a: '会，本质就是缓存击穿。节点要做**回源合并**：同一个文件只放一个请求去源站，其他等结果；再加一层中间源（区域缓存）收敛回源流量。' },
      ] },
      { lv: 2, q: 'CNAME 和 A 记录有什么区别？为什么 CDN 用 CNAME？', a: 'A 记录直接指向 IP，CNAME 指向另一个域名，要再解析一次。CDN 的节点 IP 随时会变，而且因人而异，让用户指向一个由厂商控制的域名，厂商就能自由调度，用户不用改任何配置。', f: [
        { q: '为什么根域名不能设 CNAME？', a: '规范要求有 CNAME 的名字不能再有其他记录，而根域名必须有 SOA 和 NS。变通办法是 DNS 厂商提供的 ALIAS / CNAME 拉平：由权威服务器在后台解析目标，直接返回 A 记录。' },
      ] },
      { lv: 2, q: 'DNS 为什么主要用 UDP 而不是 TCP？', a: '查询和响应都很小，UDP 一个来回就结束，没有握手开销，服务器不用维护状态，能承受极高并发。丢了就由客户端超时重试，或者换一台服务器问。' },
      { lv: 1, q: 'DoH、DoT 和 DNSSEC 分别解决什么问题？', a: 'DoT（853 端口）和 DoH（443 端口）给客户端到递归服务器这一段**加密**，防窃听和篡改；DoH 混在普通 HTTPS 里，更难被识别和封锁。DNSSEC 给记录**签名**，保证答案确实来自权威、没被改过，但内容仍是明文。两者解决的是不同层面的问题，可以同时用。' },
    ],
    refs: [['RFC 1034 / 1035：DNS 概念与实现', 'https://www.rfc-editor.org/rfc/rfc1034'], ['RFC 8484：DNS over HTTPS', 'https://www.rfc-editor.org/rfc/rfc8484'], ['RFC 7871：EDNS Client Subnet', 'https://www.rfc-editor.org/rfc/rfc7871'], ['root-servers.org：根服务器实例分布', 'https://root-servers.org/']],
  });

  /* ---------- DNS 解析 ---------- */
  CS.demo('dns', {
    title: '解析 www.example.com', size: [920, 484],
    options: [{ key: 'm', label: '场景', choices: [['first', '第一次访问'], ['cache', '本地 DNS 有缓存'], ['cdn', '接了 CDN']] }],
    intro: '左边是你的电脑，中间是本地 DNS，右边从上到下是根、顶级域和权威服务器。',
    setup(s, o) {
      s.n.pc = s.host(96, 210, 'laptop', { label: '你的电脑', sub: '上海', tone: 'blue', k: 1.35 });
      s.n.ldns = s.host(400, 210, 'server', { label: '本地 DNS', sub: '递归解析器', tone: 'purple', k: 1.35 });
      s.n.root = s.host(772, 62, 'globe', { label: '根', sub: '.' });
      s.n.tld = s.host(772, 190, 'globe', { label: '顶级域', sub: '.com' });
      s.n.auth = s.host(772, 318, 'globe', { label: '权威', sub: 'example.com', tone: 'orange' });
      if (o.m === 'cdn') s.n.cdn = s.host(560, 356, 'globe', { label: 'CDN 调度', sub: 'cdn.net', tone: 'green' });
      s.link(s.n.pc, s.n.ldns); for (const k of ['root', 'tld', 'auth', 'cdn']) if (s.n[k]) s.link(s.n.ldns, s.n[k], { dash: true });
      s.d.t = s.table(200, 316, { title: '本地 DNS 的缓存', cols: o.m === 'cdn' ? [{ w: 150, t: '名称' }, { w: 130, t: '值' }] : [{ w: 170, t: '名称' }, { w: 150, t: '值' }, { w: 62, t: 'TTL' }], min: 2, size: 12.5 });
      if (o.m === 'cache') s.d.t.add(['www.example.com', '93.184.216.34', '212'], { tone: 'green', anim: false });
      s.n.say = s.text(250, 84, '', { size: 15, weight: 700 });
      s.ask = async (a, b, q, r, tone = 'purple') => { await s.fly(a, b, { label: q, tone, ms: 650, off: -9 }); await s.wait(120); await s.fly(b, a, { label: r, tone: 'orange', ms: 750, off: 9 }); };
    },
    steps: o => {
      const start = { t: '先查自己的缓存', d: '浏览器缓存、操作系统缓存、hosts 文件都没有，于是问本地 DNS（一般由 DHCP 下发，比如路由器或运营商的服务器）。', async run(s) { s.n.say.label('自己不知道').tone('blue'); if (!s.instant) s.n.pc.pulse(1); await s.fly(s.n.pc, s.n.ldns, { label: 'www.example.com 的 A？', tone: 'blue', ms: 1000 }); s.n.say.label('递归：你帮我查到底'); } };
      if (o.m === 'cache') return [start,
        { t: '缓存命中，直接回答', d: '别的用户刚查过，记录还没过期（剩 212 秒），根和权威完全不知道有这次查询。==绝大多数解析都是这样结束的==，通常只要几毫秒。', async run(s) { const r = s.d.t.rows[0]; r.tone('yellow'); await s.fly(s.n.ldns, s.n.pc, { label: '93.184.216.34', tone: 'orange', ms: 900 }); s.n.say.label('拿到 IP，继续计时 212 秒').tone('green'); s.check(150, 168); } }];
      const it = [
        { t: '问根：谁负责 .com？', d: '根不知道最终答案，但知道 {.com} 归谁管，返回顶级域服务器的地址。这就是**迭代**：不替你查，只给你指路。', async run(s) { s.n.say.label('迭代：我去问，你指路').tone('purple'); await s.ask(s.n.ldns, s.n.root, 'www.example.com？', '去问 .com', 'purple'); s.d.t.add(['com 的 NS', 'a.gtld-servers.net', '2 天'].slice(0, o.m === 'cdn' ? 2 : 3).map((x, i) => (i === 1 && o.m === 'cdn' ? 'a.gtld…' : x))); } },
        { t: '问顶级域：谁负责 example.com？', d: '同样只给出下一级的地址。通常会附带对方的 IP（胶水记录），避免「为了找服务器还得再解析服务器名字」的死循环。', async run(s) { await s.ask(s.n.ldns, s.n.tld, 'www.example.com？', '去问它的权威', 'purple'); s.d.t.add(['example.com 的 NS', 'ns1.example.com', '2 天'].slice(0, o.m === 'cdn' ? 2 : 3).map((x, i) => (i === 1 && o.m === 'cdn' ? 'ns1.exam…' : x))); } },
      ];
      if (o.m === 'first') return [start, ...it,
        { t: '问权威：拿到最终答案', d: '权威服务器是这个域名的主人（或委托的 DNS 厂商），它的答案才算数。注意响应里带着 TTL。', async run(s) { await s.ask(s.n.ldns, s.n.auth, 'www.example.com？', '93.184.216.34', 'purple'); s.d.t.add(['www.example.com', '93.184.216.34', '300'], { tone: 'green' }); } },
        { t: '返回给客户端，沿途都缓存', d: '本地 DNS 缓存 300 秒，操作系统和浏览器也各自缓存。中间几级的 NS 记录 TTL 很长，下次查别的 {.com} 域名就不用再问根了。', async run(s) { await s.fly(s.n.ldns, s.n.pc, { label: '93.184.216.34，TTL 300', tone: 'orange', ms: 1000 }); s.n.say.label('4 次查询，约 50 ms').tone('green'); s.check(150, 168); } }];
      return [start, ...it,
        { t: '权威返回的不是 IP，而是 CNAME', d: '网站把 {www} 配成了指向 {www.example.com.cdn.net} 的别名。意思是：==这个名字的解析权，交给 CDN 厂商了==。', async run(s) { await s.ask(s.n.ldns, s.n.auth, 'www.example.com？', 'CNAME → …cdn.net', 'purple'); s.d.t.add(['www.example.com', 'CNAME'], { tone: 'yellow' }); } },
        { t: 'CDN 的调度系统看人下菜', d: '它看到查询来自上海电信的本地 DNS，再结合节点健康和负载，返回**上海节点**的 IP。换一个北京用户来问，得到的就是北京节点。TTL 一般很短（几十秒到几分钟），方便随时调走流量。', async run(s) { await s.ask(s.n.ldns, s.n.cdn, '来自上海', '上海节点', 'green'); s.d.t.add(['…cdn.net', '101.226.4.6'], { tone: 'green' }); } },
        { t: '浏览器连上最近的节点', d: '用户以为自己访问的是源站，其实连的是同城的边缘节点。对用户来说整个过程完全透明。', async run(s) { await s.fly(s.n.ldns, s.n.pc, { label: '101.226.4.6', tone: 'orange', ms: 900 }); s.n.edge = s.host(96, 386, 'cache', { label: '上海边缘节点', tone: 'green' }); if (!s.instant) await s.n.edge.pop(); const a = await s.arrow([96, 288], [96, 350], { tone: 'green', pad: 0 }); s.n.say.label('RTT 从 150 ms 变成 5 ms').tone('green'); } }];
    },
  });

  /* ---------- CDN 缓存仿真 ---------- */
  const CITY = [['北京', 70], ['上海', 210], ['广州', 350]];
  CS.demo('cdn-sim', {
    type: 'sim', title: 'CDN 命中率与回源压力', size: [920, 430],
    stats: [{ key: 'hit', label: '命中率', tone: 'green' }, { key: 'org', label: '每秒回源', tone: 'red' }, { key: 'lat', label: '平均延迟' }, { key: 'n', label: '请求总数', tone: 'blue' }],
    controls: [
      { type: 'range', key: 'ttl', label: '缓存 TTL', min: 1, max: 30, value: 10, fmt: x => x + ' 秒' },
      { type: 'range', key: 'qps', label: '每城每秒请求', min: 1, max: 12, value: 5 },
      { type: 'range', key: 'bad', label: 'URL 带随机参数的比例', min: 0, max: 100, step: 10, value: 0, fmt: x => x + '%' },
      { type: 'button', label: '刷新全部节点缓存', tone: 'red', act: s => { s.d.edge.forEach(e => { e.c = {}; }); } },
    ],
    intro: '每个节点能缓存 6 个文件。方块亮着表示缓存有效，变暗表示过期。',
    init(s) {
      const d = (s.d = { t: 0, hist: [], n: 0, edge: [] });
      s.n.org = s.host(828, 210, 'server', { label: '源站', tone: 'orange', k: 1.4 });
      CITY.forEach(([name, y], i) => {
        const u = s.host(74, y, 'user', { label: name + '用户', tone: 'blue', k: 1 });
        s.panel(308, y - 48, 232, 92, name + '节点', { layer: 'mid' });
        const cells = s.cells(320, y - 14, 'ABCDEF'.split(''), { w: 30, h: 38, gap: 5.5, size: 14 });
        const e = { u, y, cells, c: {}, acc: Math.random(), inn: [306, y], out: [542, y] };
        s.line(106, y, 306, y, { dash: true, lw: 1.5 }); s.line(542, y, 792, 210 + (y - 210) * 0.16, { dash: true, lw: 1.5 });
        d.edge.push(e);
      });
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt;
      d.edge.forEach(e => {
        e.acc += v.qps * dt;
        while (e.acc >= 1) {
          e.acc--; d.n++;
          const f = 'AAAABBBCCDDEF'[Math.floor(Math.random() * 13)], rnd = Math.random() * 100 < v.bad, hit = !rnd && e.c[f] > d.t;
          d.hist.push([d.t, hit]);
          (async () => {
            const lbl = rnd ? f + '?r=' : f;
            await s.fly([106, e.y], e.inn, { label: lbl, tone: 'blue', ms: 420, size: 12, ease: CS.EASE.lin });
            if (!hit) { await s.fly(e.out, s.n.org, { label: lbl, tone: 'red', ms: 520, size: 12, ease: CS.EASE.lin }); await s.fly(s.n.org, e.out, { label: lbl, tone: 'orange', ms: 520, size: 12, ease: CS.EASE.lin }); if (!rnd) e.c[f] = d.t + v.ttl; }
            await s.fly(e.inn, [106, e.y + 14], { label: lbl, tone: hit ? 'green' : 'orange', ms: 420, size: 12, ease: CS.EASE.lin });
          })();
        }
        e.cells.forEach((c, i) => { const ok = e.c['ABCDEF'[i]] > d.t; if (c._ok !== ok) { c._ok = ok; c.tone(ok ? 'green' : 'gray'); c.set({ o: ok ? 1 : 0.4 }); } });
      });
      while (d.hist.length && d.t - d.hist[0][0] > 6) d.hist.shift();
      const m = d.hist.filter(h => !h[1]).length, r = d.hist.length ? 1 - m / d.hist.length : 0;
      api.stat('hit', Math.round(r * 100) + '%'); api.stat('org', (m / Math.min(6, Math.max(1, d.t))).toFixed(1)); api.stat('lat', Math.round(r * 8 + (1 - r) * 160) + ' ms'); api.stat('n', d.n);
      const t = v.bad >= 50 ? '缓存键每次都不同，节点永远命中不了，==CDN 退化成了一个多余的中转站==。攻击者也会这样绕过缓存直打源站，所以要在节点上配置忽略无关参数。' : v.ttl <= 3 ? 'TTL 太短，热门文件刚缓存就过期，反复回源。' : v.qps <= 2 ? '访问量太低，内容还没被第二个人用到就过期了。冷门内容的命中率天生不高。' : 'TTL 越长、访问越集中，命中率越高。试试把随机参数拉满，或者点一下刷新，看源站瞬间承受多少请求。';
      if (t !== d.m) { d.m = t; api.log(t); }
    },
  });
})();
