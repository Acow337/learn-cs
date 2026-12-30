(() => {
  const CS = window.CS, { el, inline } = CS;

  CS.chapter({
    id: 'https-tls', line: 'N', no: 14, freq: 3,
    name: 'HTTPS 与 TLS', short: 'HTTPS 与 TLS', en: 'HTTPS, TLS & Certificates', kw: '对称加密 非对称加密 数字证书 CA 签名 前向安全 ECDHE RSA DH 中间人 会话恢复 SNI HSTS OCSP 抓包',
    sum: '在一条谁都能偷看的线路上，两个陌生人怎么商量出只有彼此知道的密钥。',
    lead: 'HTTPS = HTTP + TLS。TLS 要同时做到三件事：**别人看不懂**（加密）、**改了能发现**（完整性）、**对方不是冒牌货**（身份认证）。最后一件最难，也是证书体系存在的理由。',
    tldr: [
      '三个目标：**机密性、完整性、身份认证**。',
      '混合加密：==非对称算法负责认证和协商密钥，对称算法负责加密数据==，因为后者快几百上千倍。',
      'TLS 1.2 握手 **2 RTT**，TLS 1.3 **1 RTT**，会话恢复可 **0-RTT**。',
      '证书 = 域名 + 公钥 + CA 的**签名**；浏览器用内置的根证书逐级验签。',
      'ECDHE 每次连接用**临时密钥**，具有==前向安全==：私钥日后泄露，也解不开以前的流量。RSA 密钥交换没有，TLS 1.3 已删除。',
      '抓包工具能解密 HTTPS，是因为你**主动安装并信任**了它的根证书。',
      'HTTPS 仍会暴露目标 IP、**SNI 里的域名**、流量大小和时间，但看不到路径、参数和正文。',
      '证书最长有效期正在缩短：2026 年 3 月起 200 天，2029 年起 **47 天**，必须自动续期。',
    ],
    body: String.raw`
## 从零推导：为什么非得这么复杂

1. 明文传输，谁都能看 → 需要**加密**。
2. 用对称加密（同一把密钥加解密），很快。但==密钥本身怎么安全地送给对方==？
3. 用非对称加密：公钥公开，私钥自己留着。问题是慢，RSA 解密比 AES 慢上千倍，不能用来加密大量数据。
4. **混合**：用非对称手段商量出一把对称密钥，之后的数据全用对称加密。
5. 新问题：你收到的「服务器公钥」，真的是服务器的吗？中间人可以换成自己的 → 需要**证书**，由可信第三方（CA）签名担保。

| 工具 | 代表算法 | 在 TLS 里干什么 |
|---|---|---|
| 对称加密 | AES-GCM、ChaCha20-Poly1305 | 加密所有应用数据，并自带完整性校验（AEAD） |
| 密钥交换 | X25519、P-256（ECDHE） | 协商出对称密钥 |
| 数字签名 | ECDSA、RSA-PSS、Ed25519 | 证明「这条消息是持有私钥的人发的」 |
| 哈希 | SHA-256 | 签名前的摘要，派生密钥 |

:::why 加密和签名，钥匙的用法正好相反
**加密**：公钥加密，私钥解密，保证只有对方能看。**签名**：私钥签名，公钥验证，保证确实是他发的。记住「==私钥只有本人有==」，方向就不会搞反。

别以为每种算法都能两用：常见的只有 RSA 两样都行，**ECDSA、Ed25519 只能签名，不能加密**。在 TLS 1.3 里，证书的私钥只用来签名，对称密钥另外用 ECDHE 协商。
:::

## 不见面也能商量出秘密：Diffie-Hellman

拖动两边的私密数字，看双方怎么在完全公开的线路上算出同一个结果，而偷听者拿到所有公开数据也算不出来。

@demo dh

真实的 TLS 用的是椭圆曲线版本（ECDHE），数字大到 256 位。末尾的 E 是 ephemeral，表示==每次连接都随机生成一对新的临时密钥，用完就扔==，这就是前向安全的来源。

## 握手全过程

四种握手方式切换对比，重点看往返次数，以及从哪一步开始加密。

@demo tls

| | TLS 1.2 | TLS 1.3 |
|---|---|---|
| 握手往返 | 2 RTT | 1 RTT，恢复时 0-RTT |
| 密钥交换 | RSA 或 (EC)DHE | 只保留 (EC)DHE，==强制前向安全== |
| 证书是否加密 | 明文，旁观者看得到 | 加密 |
| 加密套件 | 几十种组合，不少已不安全 | 只剩 5 种，全部是 AEAD |
| 已删除 | – | RSA 密钥交换、CBC、RC4、SHA-1、压缩、重协商 |

## 证书：凭什么相信这个公钥

证书里写着域名、公钥、有效期、签发者，以及**签发者的数字签名**。浏览器和操作系统内置了一百多个根证书，从它们出发，一级级往下验证。

@demo cert-chain

几个容易追问的细节：

- **为什么要有中间证书**：根私钥极其重要，锁在离线的硬件里，几乎不用。日常签发由中间 CA 完成，它出问题可以单独吊销。
- **吊销怎么查**：CRL 是整份名单，太大；OCSP 实时查询，慢而且泄露隐私；**OCSP Stapling** 由服务器事先取好证明附在握手里。现在趋势是==缩短证书有效期，让吊销变得不那么重要==。
- **DV / OV / EV** 的区别在于核验身份的严格程度，加密强度完全一样。

:::warn 证书有效期正在大幅缩短
行业组织 CA/B 论坛 2025 年通过决议：最长有效期从 398 天逐步降到 **200 天（2026-03-15 起）、100 天（2027-03-15 起）、47 天（2029-03-15 起）**。手动续期不再现实，要用 ACME 协议自动化（certbot、acme.sh、cert-manager），并对到期时间做监控告警。证书过期是大厂都栽过的低级事故。
:::

## 中间人攻击：每道防线挡住了什么

@demo mitm

## 性能与排查

- 握手的非对称运算消耗 CPU，数据传输阶段有 AES-NI 硬件指令，单核每秒能加密数 GB。所以优化重点是==减少握手次数==：长连接、会话恢复、TLS 1.3。
- 证书优先选 **ECDSA**：签名比 RSA 快得多，体积也小。
- TLS 通常在网关或负载均衡上终止，后面走内网明文；安全要求高的用 mTLS 双向认证。

~~~bash
openssl s_client -connect example.com:443 -servername example.com -showcerts   # 看证书链和协议版本
openssl x509 -in cert.pem -noout -dates -subject -ext subjectAltName             # 看有效期和域名
curl -vI https://example.com 2>&1 | grep -E 'SSL|subject|expire|ALPN'
~~~
`,
    myths: [
      { s: 'HTTPS 全程使用非对称加密来加密数据。', v: false, w: '非对称算法只在握手阶段用来认证和协商密钥。真正的数据全部用对称加密（AES-GCM 等）。' },
      { s: '用了 HTTPS，别人就不知道我访问了哪个网站。', v: false, w: 'DNS 查询、目标 IP、ClientHello 里的 SNI 都可能暴露域名。看不到的是具体路径、参数和内容。加密 DNS 加上 ECH（加密的 ClientHello）能进一步隐藏。' },
      { s: '网站有小锁图标，就说明它是可信的正规网站。', v: false, w: '小锁只说明「你和这个域名之间的连接是加密的」。钓鱼网站同样可以免费申请证书，要看清域名本身。' },
      { s: '客户端生成一个随机数，用服务器公钥加密发过去，这就是现代 HTTPS 的密钥交换方式。', v: false, w: '那是 TLS 1.2 及更早的 RSA 密钥交换，没有前向安全，TLS 1.3 已经删除。现在用的是 ECDHE，双方各出一半，密钥从不在网络上传输。' },
    ],
    qa: [
      { lv: 3, q: 'HTTPS 的握手过程是怎样的？', a: '以 **TLS 1.3** 为例，先完成 TCP 握手，然后：\n\n1. 客户端发 ClientHello：支持的套件、随机数、**临时公钥（key_share）**、SNI、ALPN\n2. 服务器选定套件，发 ServerHello 和自己的临时公钥。此时==双方都能算出共享密钥==，后面全部加密：证书、对握手内容的签名、Finished\n3. 客户端验证证书链和签名，发 Finished，同时就能带上 HTTP 请求\n\n共 1 个 RTT。TLS 1.2 要等证书到了才发自己的密钥参数，所以是 2 个 RTT。', f: [
        { q: 'TLS 1.3 怎么做到少一个 RTT 的？', a: '1.2 先问「你支持什么」，再发密钥参数。1.3 里可选的密钥交换很少，客户端直接**猜**服务器会选哪种，第一个包就带上对应的公钥。猜错了服务器回 HelloRetryRequest，多一个 RTT。' },
        { q: '握手里的 Finished 消息有什么用？', a: '它是对此前所有握手消息的校验值，用刚协商的密钥计算。如果中间人篡改过 ClientHello（比如删掉强加密套件，逼双方降级），两边算出来的值就不一致，握手失败。' },
        { q: '为什么 1.2 里还需要客户端随机数和服务端随机数？', a: '参与密钥派生，保证每次会话的密钥都不同，防止重放旧的握手消息。' },
      ] },
      { lv: 3, q: '为什么要同时用对称加密和非对称加密？', a: '对称加密快，但密钥分发难；非对称加密解决了密钥分发和身份认证，但慢几个数量级，还有长度限制。所以握手阶段用非对称协商出会话密钥，数据传输用对称加密，兼顾安全和性能。', f: [
        { q: '那为什么不直接用服务器公钥加密对称密钥？', a: '老的 RSA 方式就是这样，问题是没有**前向安全**。攻击者先把加密流量存起来，将来一旦拿到服务器私钥，就能解开全部历史数据。ECDHE 用临时密钥，私钥只用来签名，泄露了也解不开过去的流量。' },
      ] },
      { lv: 3, q: '客户端怎么验证证书是真的？', a: '1. 域名是否匹配证书的 SAN\n2. 是否在有效期内\n3. 用签发者的公钥**验证签名**，逐级向上，直到系统内置的根证书\n4. 是否被吊销\n5. 对方是否真的持有私钥：服务器要用私钥对握手内容签名，客户端用证书里的公钥验证', f: [
        { q: '黑客把别人的证书整个复制过来用，可以吗？', a: '不行。证书本来就是公开的，谁都能拿到，但没有对应的**私钥**，就无法完成对握手内容的签名（CertificateVerify），第 5 步过不去。' },
        { q: '浏览器访问正常，用 curl 或 Java 客户端却报证书错误，为什么？', a: '多半是服务器**没有配置中间证书**。浏览器会缓存中间证书或自动下载，命令行工具不会。解决办法是把 fullchain（叶子加中间证书）配到服务器上。' },
      ] },
      { lv: 2, q: 'Charles、Fiddler 为什么能抓到 HTTPS 的明文？', a: '它们充当中间人：对客户端冒充服务器，对服务器冒充客户端。能成功的前提是用户**主动安装并信任了它们的根证书**，于是它们现场签发的假证书也能通过验证。', f: [
        { q: 'App 怎么防止被这样抓包？', a: '**证书锁定（Pinning）**：在 App 里内置服务器证书或公钥的指纹，不匹配就拒绝连接，不看系统信任库。代价是换证书前要先发新版，一般锁定公钥并预留一个备用。Android 7 以后 App 默认也不信任用户安装的证书。' },
      ] },
      { lv: 2, q: '什么是前向安全？', a: '即使服务器的长期私钥将来泄露，过去被录下来的加密流量依然无法解密。实现方法是每次会话用临时生成的密钥对协商（ECDHE），会话结束就销毁，长期私钥只用于签名认证。' },
      { lv: 1, q: '什么是 SNI？为什么需要它？', a: '一个 IP 上托管多个 HTTPS 网站时，服务器要在握手一开始就知道该出示哪张证书，但 HTTP 的 Host 头这时还没发（在加密之后）。SNI 扩展让客户端在 ClientHello 里明文带上域名。它也因此成为泄露隐私和被封锁的依据，ECH 正是用来加密它的。' },
    ],
    refs: [['RFC 8446：TLS 1.3', 'https://www.rfc-editor.org/rfc/rfc8446'], ['The Illustrated TLS 1.3 Connection（逐字节图解）', 'https://tls13.xargs.org/'], ['CA/B 论坛 SC-081：证书有效期缩短时间表', 'https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/'], ['Mozilla SSL 配置生成器', 'https://ssl-config.mozilla.org/']],
  });

  /* ---------- DH 计算器 ---------- */
  const powm = (g, e, p) => { let r = 1; for (let i = 0; i < e; i++) r = (r * g) % p; return r; };
  CS.demo('dh', {
    type: 'widget', title: 'Diffie-Hellman：公开的线路，私密的结果',
    intro: '例子用很小的数方便口算。这时暴力尝试立刻就能破解；真实场景中的数有几百位，穷举需要的时间比宇宙年龄还长。',
    mount(root, api) {
      const v = {}, G = 5, P = 23, panel = el('div.d-panel', { style: { border: 0, padding: '0 0 14px' } }), box = el('div.w-two', { style: { gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 230px), 1fr))' } }), out = el('div.w-out');
      const cell = (tone, h, rows) => '<div class="w-cell t-' + tone + '" style="border-color:var(--e);background:var(--f)"><b style="font:700 15px var(--sans);color:var(--x)">' + h + '</b>' + rows.map(r => '<p style="margin:8px 0 0;font-size:14px;line-height:1.7">' + inline(r) + '</p>').join('') + '</div>';
      const draw = () => {
        const { a, b } = v, A = powm(G, a, P), B = powm(G, b, P), K = powm(B, a, P), K2 = powm(A, b, P);
        let n = 1; while (powm(G, n, P) !== A) n++;
        box.innerHTML = cell('blue', '客户端', ['私密数字 a = **' + a + '**，绝不外传', '算出公钥 A = {5^' + a + ' mod 23} = **' + A + '**', '收到 B = ' + B + '，计算 {' + B + '^' + a + ' mod 23}', '==共享密钥 = ' + K + '=='])
          + cell('gray', '网络上人人可见', ['公共参数 g = 5，p = 23', '→ A = **' + A + '**', '← B = **' + B + '**', '想求密钥，必须先从 {5^? mod 23 = ' + A + '} 反推出 a，这就是**离散对数难题**'])
          + cell('orange', '服务器', ['私密数字 b = **' + b + '**，绝不外传', '算出公钥 B = {5^' + b + ' mod 23} = **' + B + '**', '收到 A = ' + A + '，计算 {' + A + '^' + b + ' mod 23}', '==共享密钥 = ' + K2 + '==']);
        out.innerHTML = '<p>' + inline('为什么两边相同？(g^b)^a = (g^a)^b = g^(ab)。偷听者从 1 开始暴力尝试，这次试到第 **' + n + '** 个就找到了 a。换成 X25519，要试约 2^125 次。') + '</p><p>' + inline('注意：DH 本身==不验证身份==。中间人可以分别和两边各做一次 DH。所以服务器还要用证书对应的私钥，对自己的临时公钥签名。') + '</p>';
      };
      root.append(panel, box, out);
      api.controls(panel, [{ type: 'range', key: 'a', label: '客户端私密数 a', min: 2, max: 21, value: 6 }, { type: 'range', key: 'b', label: '服务器私密数 b', min: 2, max: 21, value: 15 }], v, draw);
      draw();
    },
  });

  /* ---------- TLS 握手 ---------- */
  const side = (s, id, str, tone, dy = 0) => s.d.q.note(id, str, { tone, side: id === 'c' ? -1 : 1, dy, size: 12.5 });
  CS.demo('tls', {
    title: 'TLS 握手的四种方式', size: o => [920, { t13: 420, e12: 480, r12: 530, z0: 336 }[o.m]],
    options: [{ key: 'm', label: '方式', choices: [['t13', 'TLS 1.3'], ['e12', '1.2 + ECDHE'], ['r12', '1.2 + RSA'], ['z0', '1.3 会话恢复 0-RTT']] }],
    intro: 'TCP 连接已经建好，从 TLS 的第一条消息开始看。紫色是明文握手，绿色表示已经加密。',
    setup(s) { s.d.q = s.seq([{ id: 'c', x: 330, label: '客户端', icon: 'browser', tone: 'blue', side: -1 }, { id: 's', x: 690, label: '服务器', icon: 'server', tone: 'orange', side: 1 }], { slope: 24, gap: 26 }); s.rtt = async (y0, t) => { s.d.q.span('c', y0, s.d.q.y - 8, t, { dx: 222, side: -1 }); }; },
    steps: o => ({
      t13: [
        { t: 'ClientHello：把能带的都带上', d: '支持的加密套件、随机数、SNI（要访问的域名）、ALPN（h2 / http/1.1），最关键的是==直接附上自己的临时公钥==，赌服务器会接受这种曲线。', async run(s) { const q = s.d.q; s.d.y0 = q.y; side(s, 'c', '生成临时密钥对 a / A', 'purple', 4); await q.adv(8); await q.msg('c', 's', 'ClientHello', { sub: '套件列表 + SNI + 公钥 A', tone: 'purple', pk: 'Hello' }); } },
        { t: 'ServerHello：服务器选定套件，给出自己的临时公钥', d: '服务器拿到 A，加上自己的私钥 b，已经能算出共享密钥。所以==从这条消息之后，全部内容都加密==。', async run(s) { const q = s.d.q; side(s, 's', '生成 b / B，算出密钥', 'green', -6); await q.adv(14); await q.msg('s', 'c', 'ServerHello', { sub: '选定套件 + 公钥 B', tone: 'purple', pk: 'Hello', gap: 6 }); side(s, 'c', '算出相同的密钥', 'green', 0); await q.adv(10); } },
        { t: '同一批数据里：证书、签名、Finished', d: '**Certificate** 是证书链；**CertificateVerify** 是用证书私钥对整个握手内容的签名，证明「我真的是证书主人」；**Finished** 防止握手被篡改。它们都已加密，旁观者看不到证书。', async run(s) { const q = s.d.q; await q.msg('s', 'c', '证书 + 签名 + Finished', { sub: '已加密', tone: 'green', pk: '证书' }); side(s, 'c', '验证书链、域名、\n有效期、签名', 'yellow', 6); await q.adv(34); s.rtt(s.d.y0 + 8, '1 个 RTT'); } },
        { t: 'Finished 和 HTTP 请求一起发', d: '客户端只等了 **1 个 RTT** 就可以发送业务数据。', async run(s) { const q = s.d.q; await q.msg('c', 's', 'Finished + GET /', { sub: '已加密', tone: 'green', pk: 'GET' }); await q.msg('s', 'c', '200 OK + 会话票据', { sub: '已加密', tone: 'green', pk: '200' }); } },
      ],
      e12: [
        { t: 'ClientHello：我支持这些', d: '套件列表、随机数、SNI。TLS 1.2 里客户端还==不能带公钥==，因为不知道服务器会选哪种算法。', async run(s) { const q = s.d.q; s.d.y0 = q.y; await q.msg('c', 's', 'ClientHello', { sub: '套件列表 + 随机数', tone: 'purple', pk: 'Hello' }); } },
        { t: '服务器：选定套件、出示证书、给出签过名的临时公钥', d: 'ServerKeyExchange 里是临时公钥 B，并用证书私钥**签名**，防止中间人替换。注意证书是明文的，旁观者看得见。', async run(s) { const q = s.d.q; await q.msg('s', 'c', 'ServerHello + 证书', { sub: '明文', tone: 'purple', pk: '证书', gap: 8 }); await q.msg('s', 'c', 'ServerKeyExchange', { sub: '公钥 B + 签名', tone: 'purple', pk: '公钥 B' }); side(s, 'c', '验证书、验签名', 'yellow', -4); await q.adv(14); s.rtt(s.d.y0 + 8, '第 1 个 RTT'); s.d.y1 = q.y; } },
        { t: '客户端：发自己的临时公钥', d: '双方这时才都能算出密钥。ChangeCipherSpec 表示「接下来我要加密了」。', async run(s) { const q = s.d.q; await q.msg('c', 's', 'ClientKeyExchange', { sub: '公钥 A + Finished', tone: 'purple', pk: '公钥 A' }); side(s, 's', '算出密钥', 'green', -6); await q.adv(10); } },
        { t: '服务器确认', d: '服务器的 Finished 到达，握手完成。', async run(s) { const q = s.d.q; await q.msg('s', 'c', 'Finished', { sub: '已加密', tone: 'green', pk: 'Finished' }); s.rtt(s.d.y1, '第 2 个 RTT'); } },
        { t: '终于可以发请求', d: '比 TLS 1.3 多等 1 个 RTT。跨国 RTT 150 ms 时，每条新连接就多 150 ms。', async run(s) { const q = s.d.q; await q.msg('c', 's', 'GET /', { sub: '已加密', tone: 'green', pk: 'GET' }); await q.msg('s', 'c', '200 OK', { sub: '已加密', tone: 'green', pk: '200' }); } },
      ],
      r12: [
        { t: 'ClientHello', d: '和 ECDHE 一样，先报出支持的套件。', async run(s) { const q = s.d.q; s.d.y0 = q.y; await q.msg('c', 's', 'ClientHello', { sub: '套件列表 + 随机数', tone: 'purple', pk: 'Hello' }); } },
        { t: '服务器只发证书', d: '没有临时公钥，证书里的 RSA 公钥就是用来传密钥的。', async run(s) { const q = s.d.q; await q.msg('s', 'c', 'ServerHello + 证书', { sub: '含 RSA 公钥', tone: 'purple', pk: '证书' }); side(s, 'c', '验证书', 'yellow', -4); await q.adv(30); s.rtt(s.d.y0 + 8, '第 1 个 RTT'); s.d.y1 = q.y; } },
        { t: '客户端用服务器公钥加密「预主密钥」发过去', d: '==密钥本身（加密后）上了网络==。只有持有私钥的服务器能解开，看起来没问题。', async run(s) { const q = s.d.q; side(s, 'c', '生成 46 字节随机数', 'purple', 4); await q.adv(8); await q.msg('c', 's', 'ClientKeyExchange', { sub: 'RSA 加密的预主密钥', tone: 'purple', pk: '预主密钥' }); side(s, 's', '用私钥解开', 'green', -6); await q.adv(10); } },
        { t: '握手完成，开始通信', d: '往返次数和 ECDHE 一样，都是 2 个 RTT。', async run(s) { const q = s.d.q; await q.msg('s', 'c', 'Finished', { sub: '已加密', tone: 'green', pk: 'Finished' }); s.rtt(s.d.y1, '第 2 个 RTT'); await q.msg('c', 's', 'GET /', { sub: '已加密', tone: 'green', pk: 'GET' }); await q.msg('s', 'c', '200 OK', { sub: '已加密', tone: 'green', pk: '200' }); } },
        { t: '三年后，私钥泄露了', d: '攻击者当年把所有流量录了下来。现在用私钥解开那条 ClientKeyExchange，拿到预主密钥，==三年来的全部历史流量一次性破解==。这就是没有**前向安全**，也是 TLS 1.3 删掉它的原因。', async run(s) { const h = s.host(388, s.d.q.y + 14, 'hacker', { tone: 'red', k: 1 }); if (!s.instant) await h.pop(); s.text(424, s.d.q.y + 14, '先录流量，后拿私钥，全部解密', { size: 15, weight: 700, tone: 'red', anchor: 'start', cls: 'halo' }); } },
      ],
      z0: [
        { t: '上次连接时留下了会话票据', d: '服务器在上次握手后发来 NewSessionTicket，双方据此都能推导出一个**预共享密钥（PSK）**。', async run(s) { const q = s.d.q; side(s, 'c', '持有上次的票据', 'green', 6); side(s, 's', '能解开票据', 'green', 6); await q.adv(28); } },
        { t: '第一个包就带上加密的请求', d: 'ClientHello 携带票据，同时用 PSK 派生的密钥直接加密 HTTP 请求。==一个 RTT 都没有等==。', async run(s) { const q = s.d.q; s.d.y0 = q.y; await q.msg('c', 's', 'ClientHello + 票据', { sub: 'key_share + PSK', tone: 'purple', pk: 'Hello', gap: 2 }); await q.msg('c', 's', 'GET /（early data）', { sub: '已加密', tone: 'green', pk: 'GET' }); } },
        { t: '服务器直接返回响应', d: '不用再发证书，省掉了最耗 CPU 的签名运算。', async run(s) { const q = s.d.q; await q.msg('s', 'c', 'ServerHello + Finished', { sub: '公钥 B', tone: 'purple', pk: 'Hello', gap: 2 }); await q.msg('s', 'c', '200 OK', { sub: '已加密', tone: 'green', pk: '200' }); s.rtt(s.d.y0 + 8, '1 个 RTT'); } },
        { t: '代价：early data 可以被重放', d: '攻击者原样再发一次这个包，服务器可能再执行一遍。而且这部分数据没有前向安全。所以 0-RTT 只能放**幂等的 GET**，绝不能放下单、转账。', async run(s) { const q = s.d.q; await q.adv(8); await q.msg('c', 's', '攻击者重放同一个包', { sub: 'GET /', tone: 'red', pk: '重放' }); } },
      ],
    }[o.m]),
  });

  /* ---------- 证书链 ---------- */
  CS.demo('cert-chain', {
    title: '浏览器怎么验证一张证书', size: [920, 440],
    options: [{ key: 'm', label: '情况', choices: [['ok', '正常'], ['mid', '缺中间证书'], ['self', '自签名'], ['name', '域名不符']] }],
    intro: '访问 www.example.com，服务器在握手中出示了证书。',
    setup(s, o) {
      const card = (x, y, t, rows, tone) => { const n = s.box(x, y, 250, 128, { tone, r: 8 }); s.text(-112, -44, t, { in: n.el, size: 14.5, weight: 700, anchor: 'start' }); rows.forEach((r, i) => s.text(-112, -18 + i * 22, r, { in: n.el, size: 12.5, anchor: 'start', cls: 'mut' })); return n; };
      s.n.leaf = card(160, 110, '网站证书', ['域名：' + (o.m === 'name' ? 'www.other.com' : 'www.example.com'), '公钥：04 a1 9c …', o.m === 'self' ? '签发者：自己' : '签发者：中间 CA R12', '签名：7f 3e …'], 'orange');
      if (o.m !== 'self') { s.n.mid = card(460, 110, '中间 CA 证书', ['名称：R12', '公钥：04 77 b2 …', '签发者：根 CA X1', '签名：c4 09 …'], 'purple'); if (o.m === 'mid') s.n.mid.set({ o: 0.18 }); }
      s.panel(626, 26, 276, 178, '系统内置的信任库', { tone: 'green' }); s.n.root = card(764, 126, '根 CA 证书', ['名称：X1', '公钥：04 e0 5d …', '签发者：自己（自签名）', '信任来源：预装'], 'green');
      s.d.y = 0; s.item = async (t, ok) => { const y = 262 + s.d.y++ * 32; (ok ? s.check : s.cross).call(s, 60, y); const n = s.text(86, y, t, { size: 15, anchor: 'start', tone: ok ? null : 'red', weight: ok ? 400 : 700 }); if (!s.instant) { n.set({ o: 0 }); await n.show(260); } };
      s.sig = async (a, b, label, bad) => { const r = await s.arrow(a === 'root' ? [639, 188] : [335, 188], a === 'root' ? [470, 188] : [170, 188], { tone: bad ? 'red' : 'green', label, ly: 30, pad: 0, ms: 700 }); return r; };
    },
    steps: o => {
      const dn = { t: '第一关：域名和有效期', d: '证书的 SAN（主题备用名称）里必须包含当前访问的域名，支持 {*.example.com} 这样的通配符，但只能匹配一级。再检查当前时间是否在有效期内：==电脑时间不对也会导致所有网站报错==。', async run(s) { await s.n.leaf.pulse(1, 1.04); if (o.m === 'name') { await s.item('域名不符：要访问 www.example.com，证书写的是 www.other.com', false); } else { await s.item('域名匹配，在有效期内', true); } } };
      if (o.m === 'name') return [dn, { t: '直接拒绝', d: '证书可能完全真实，只是不属于这个网站。常见原因：CDN 或负载均衡没配对证书、用 IP 访问、漏了 www 子域。', async run(s) { await s.item('浏览器显示 ERR_CERT_COMMON_NAME_INVALID', false); await s.n.leaf.shake(); } }];
      if (o.m === 'self') return [dn, { t: '签发者是自己', d: '签名可以验过，因为用的就是自己的公钥。但这说明不了任何问题：==谁都可以给自己写一张「我是 example.com」的证明==。', async run(s) { await s.item('签名数学上成立', true); } }, { t: '在信任库里找不到它', d: '链条的终点必须是系统预装的根证书。自签名证书不在里面，所以浏览器报警。开发环境可以手动把它加进信任库，但绝不能让用户在生产环境「继续访问」。', async run(s) { await s.item('不在信任库中：ERR_CERT_AUTHORITY_INVALID', false); await s.n.leaf.shake(); } }];
      if (o.m === 'mid') return [dn, { t: '找签发者 R12，服务器却没有给', d: '服务器只发了自己的证书，漏了中间证书。浏览器不知道 R12 是谁，链条断了。', async run(s) { await s.item('找不到签发者 R12 的证书', false); if (!s.instant) await s.n.mid.shake(); } }, { t: '于是出现「有的能访问，有的不能」', d: '浏览器可能缓存过这张中间证书，或根据证书里的地址自动下载，看起来正常；{curl}、Java、手机 App 则直接报错。解决办法：服务器配置 {fullchain.pem} 而不是 {cert.pem}。', async run(s) { await s.item('浏览器：可能正常（有缓存或自动补全）', true); await s.item('curl / Java：unable to get local issuer certificate', false); } }];
      return [dn,
        { t: '第二关：用中间 CA 的公钥验证网站证书的签名', d: '签名是中间 CA 用私钥对证书内容的哈希做的。用它的公钥一算，哈希对得上，说明内容==一个字节都没被改过==，且确实是它签的。', async run(s) { await s.sig('mid', 'leaf', '用 R12 公钥验签'); await s.item('网站证书的签名有效', true); } },
        { t: '第三关：再往上，用根 CA 的公钥验证中间证书', d: '中间 CA 自己凭什么可信？因为它的证书由根 CA 签名。', async run(s) { await s.sig('root', 'mid', '用 X1 公钥验签'); await s.item('中间证书的签名有效', true); } },
        { t: '到达信任的终点：根证书在本机', d: '根证书是自签名的，不需要谁来证明，信任来自「系统或浏览器厂商预装」。', async run(s) { await s.n.root.pulse(2, 1.05); await s.item('根 X1 在系统信任库中', true); } },
        { t: '最后一关：对方真的有私钥吗', d: '证书是公开的，谁都能复制。服务器必须用私钥对**本次握手内容**签名，客户端用证书里的公钥验证通过，才算确认对方身份。', async run(s) { await s.item('握手签名有效，对方持有私钥，身份确认', true); s.n.leaf.tone('green'); } },
      ];
    },
  });

  /* ---------- 中间人 ---------- */
  CS.demo('mitm', {
    title: '连上了黑客的 Wi-Fi，会发生什么', size: [920, 400],
    options: [{ key: 'm', label: '情况', choices: [['http', '明文 HTTP'], ['tls', 'HTTPS，正常验证'], ['trust', '装了攻击者的根证书']] }],
    intro: '所有流量都要经过攻击者的机器。',
    setup(s, o) {
      s.n.u = s.host(110, 150, 'laptop', { label: '你', tone: 'blue', k: 1.4 }); s.n.h = s.host(460, 150, 'hacker', { label: '中间人', tone: 'red', k: 1.5 }); s.n.b = s.host(810, 150, 'server', { label: '银行', tone: 'orange', k: 1.4 });
      s.link(s.n.u, s.n.h); s.link(s.n.h, s.n.b); s.panel(270, 256, 380, 112, '中间人看到的内容', { tone: 'red' }); s.n.v = s.text(460, 320, '', { size: 15, mono: true });
    },
    steps: o => ({
      http: [
        { t: '你提交了登录表单', d: 'HTTP 没有任何加密，内容原样在网络上传。', async run(s) { await s.fly(s.n.u, s.n.h, { label: 'user=amy&pwd=123456', tone: 'blue', ms: 1000 }); s.n.v.label('user=amy&pwd=123456').tone('red'); } },
        { t: '中间人偷看，还能随便改', d: '不仅密码泄露，它还能修改转账账号、往页面里插广告和恶意脚本，双方都察觉不到。', async run(s) { await s.fly(s.n.h, s.n.b, { label: '收款人=黑客', tone: 'red', ms: 900 }); await s.fly(s.n.b, s.n.h, { label: '转账成功', tone: 'orange', ms: 800 }); await s.fly(s.n.h, s.n.u, { label: '转账成功', tone: 'orange', ms: 800 }); s.n.v.label('机密性 ✗  完整性 ✗  身份 ✗'); } },
      ],
      tls: [
        { t: '中间人拦下 ClientHello，冒充银行', d: '它想和你完成一次 TLS 握手，于是要出示一张 {bank.com} 的证书。', async run(s) { await s.fly(s.n.u, s.n.h, { label: 'ClientHello: bank.com', tone: 'purple', ms: 900 }); } },
        { t: '方案一：出示自己伪造的证书', d: '它没法让正规 CA 给自己签 {bank.com}，只能自签。你的浏览器在信任库里找不到签发者，==立刻中断连接并显示整页警告==。', async run(s) { await s.fly(s.n.h, s.n.u, { label: '假证书', tone: 'red', ms: 800 }); const w = s.box(110, 262, 176, 44, { label: '您的连接不是私密连接', tone: 'red', size: 13 }); if (!s.instant) await w.pop(); await s.n.u.shake(); s.n.v.label('握手失败，什么都没拿到').tone('green'); } },
        { t: '方案二：转发银行的真证书', d: '真证书能通过验证，但握手还要求用**私钥**对本次内容签名。中间人没有银行的私钥，签不出来。', async run(s) { await s.fly(s.n.b, s.n.h, { label: '真证书', tone: 'orange', ms: 600 }); await s.fly(s.n.h, s.n.u, { label: '真证书 + 无法签名', tone: 'red', ms: 800 }); s.cross(180, 104); s.n.v.label('没有私钥，签名验证失败').tone('green'); } },
        { t: '只剩老老实实地转发', d: '它能看到你在和银行通信（IP、SNI、流量大小），但内容全是密文，改动任何一位都会被 AEAD 校验发现。', async run(s) { await s.fly(s.n.u, s.n.h, { label: '17 03 03 8a…', tone: 'green', ms: 700 }); s.n.v.label('8a f3 0c 91 e2 …（密文）').tone(null); await s.fly(s.n.h, s.n.b, { label: '17 03 03 8a…', tone: 'green', ms: 700 }); s.check(860, 96); } },
      ],
      trust: [
        { t: '你的信任库里多了一张根证书', d: '可能是公司监控软件、抓包工具，或者被钓鱼骗装的「安全组件」。从此系统==信任它签发的任何证书==。', async run(s) { const c = s.host(110, 290, 'cert', { label: '攻击者根证书', tone: 'red', k: 1 }); if (!s.instant) await c.pop(); } },
        { t: '中间人现场签发 bank.com 的假证书', d: '浏览器验证时发现它由受信任的根签发，域名也对，==小锁图标正常显示==。', async run(s) { await s.fly(s.n.u, s.n.h, { label: 'ClientHello', tone: 'purple', ms: 700 }); await s.fly(s.n.h, s.n.u, { label: '假证书（验证通过）', tone: 'red', ms: 900 }); s.check(180, 104); } },
        { t: '两段独立的加密连接，中间全是明文', d: '你和中间人之间一段 TLS，中间人和银行之间另一段 TLS。Charles、Fiddler、mitmproxy 抓 HTTPS 就是这个原理，只不过那是你自愿的。', async run(s) { await s.fly(s.n.u, s.n.h, { label: '密文 A', tone: 'green', ms: 700 }); s.n.v.label('user=amy&pwd=123456').tone('red'); await s.fly(s.n.h, s.n.b, { label: '密文 B', tone: 'green', ms: 700 }); } },
        { t: '最后一道防线：证书锁定', d: 'App 内置银行公钥的指纹，不看系统信任库，指纹不符就拒绝。所以很多金融类 App 装了抓包证书也抓不到。', async run(s) { const c = s.box(460, 48, 330, 36, { label: '证书锁定：公钥指纹不匹配 → 断开', tone: 'green', size: 14 }); if (!s.instant) await c.pop(); } },
      ],
    }[o.m]),
  });
})();
