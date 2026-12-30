(() => {
  const CS = window.CS, { el, inline, esc } = CS;

  CS.chapter({
    id: 'web-security', line: 'N', no: 16, freq: 2,
    name: 'Web 安全', short: 'Web 安全', en: 'Web Security', kw: 'XSS CSRF SQL注入 预编译 CSP SameSite 越权 SSRF 点击劫持 密码存储 bcrypt 重放 签名 DDoS',
    sum: 'XSS、CSRF、SQL 注入的原理和正确防法，外加越权、SSRF 与密码存储。',
    lead: '绝大多数 Web 漏洞可以归结为两句话：==把数据当成了代码执行==（XSS、SQL 注入、命令注入），或者==相信了不该相信的东西==（CSRF、越权、SSRF）。看懂这两条，防御办法自己就能推出来。',
    tldr: [
      '**XSS**：攻击者的脚本在受害者的浏览器里、以==你网站的身份==运行。防法：输出时按上下文转义 + CSP + HttpOnly。',
      '**CSRF**：借用户的登录状态替他发请求。防法：==SameSite Cookie + CSRF Token==，校验 Origin。',
      '**SQL 注入**：用户输入改变了 SQL 的结构。防法：**预编译（参数化查询）**，不是过滤。',
      '**越权**：能登录不等于能看别人的数据。每个接口都要校验资源归属。',
      '**SSRF**：骗服务器去访问内网。防法：白名单、解析后校验 IP、禁止跟随跳转。',
      '密码存储用 **Argon2id / bcrypt / scrypt**（慢 + 自带盐），不能用 MD5、SHA-256。',
      '防重放：时间戳 + 随机数（nonce）+ HMAC 签名。',
      'XSS 能绕过所有 CSRF 防护，因为脚本就在你自己的页面里。',
    ],
    body: String.raw`
:::warn 这一站的用途
内容用于理解原理和写出安全的代码。只能在自己的系统或得到明确授权的环境里测试，未经授权测试他人系统是违法行为。
:::

## XSS：别人的脚本跑在你的页面里

用户输入原样拼进页面，浏览器分不清哪些是你写的、哪些是攻击者写的，一律当代码执行。

@demo xss

| 类型 | 恶意内容在哪 | 触发方式 |
|---|---|---|
| 存储型 | 数据库里（评论、昵称） | 所有看到这页的人都中招，危害最大 |
| 反射型 | URL 参数里 | 诱导用户点击构造好的链接 |
| DOM 型 | 前端代码自己取值后插入页面 | 不经过服务器，后端日志里看不到 |

防御要分层：

1. **输出转义**，而且要看上下文：放在 HTML 里、属性里、JS 字符串里、URL 里，规则各不相同。React、Vue 默认会转义，但 {dangerouslySetInnerHTML}、{v-html}、{href="javascript:..."} 仍是缺口。
2. 确实要允许富文本，用 DOMPurify 这类==白名单==清洗库，不要自己写正则。
3. **CSP** 响应头：限定只能加载哪些来源的脚本，禁止内联脚本。即使注入成功也执行不了。
4. **HttpOnly** Cookie：脚本读不到会话。但它挡不住脚本直接以用户身份发请求。

## CSRF：借刀杀人

浏览器有个「贴心」的习惯：不管请求由哪个网站发起，都会自动带上目标域名的 Cookie。

@demo csrf

:::tip 一句话分清 XSS 和 CSRF
XSS 是==在你的网站里执行了坏人的代码==，利用的是用户对网站的信任。CSRF 是==在坏人的网站里向你的网站发请求==，利用的是网站对用户浏览器的信任。
:::

用 {Authorization} 头携带令牌（而不是 Cookie）的接口天然不怕 CSRF，因为浏览器不会自动加这个头。代价是令牌要存在 JS 能读到的地方，更怕 XSS。

## SQL 注入：亲手试一次

下面是一个有漏洞的登录框，数据库里有三个用户。先用「字符串拼接」模式，点几个预设输入；再切换到「预编译」，看同样的输入为什么失效。

@demo sqli

**预编译为什么有效**：SQL 模板先发给数据库解析，语法树就此固定，问号的位置只能是一个**值**。参数随后单独发送，无论里面写了什么，都只会被当作普通字符串去比较，==没有机会再改变语法结构==。

容易踩的坑：

- MyBatis 的 {#{}} 是预编译，{${'$'}{}} 是**直接拼接**。
- 表名、列名、{ORDER BY} 的字段不能用占位符，要用代码里的**白名单**映射。
- {LIKE} 查询要把百分号拼在参数里：{LIKE CONCAT('%', ?, '%')}。
- 纵深防御：数据库账号最小权限，生产环境不返回详细报错，敏感字段加密。

## 越权：最常见，也最容易被忽略

把 URL 里的 {/orders/1001} 改成 {/orders/1002} 就看到了别人的订单，这叫**水平越权**（IDOR）。普通用户直接调用管理员接口叫**垂直越权**。OWASP Top 10 的 2021 和 2025 两版都把它（访问控制失效）排在第一位，因为扫描器很难发现，只能靠写代码时的习惯：

~~~java
// 错：只校验了登录
Order o = orderMapper.findById(id);
// 对：把归属条件写进查询，查不到就当不存在
Order o = orderMapper.findByIdAndUserId(id, currentUser.getId());
~~~

隐藏前端按钮不算权限控制，任何人都能直接调接口。

## SSRF：让服务器替我去访问

功能是「输入图片网址，服务器帮你下载」。攻击者填的却是 {http://169.254.169.254/}（云主机的元数据地址，能拿到临时密钥）或 {http://10.0.0.5:6379/}（内网 Redis）。

防御：只允许 http / https；域名白名单；**解析出 IP 后再判断是否内网地址，并用这个 IP 去连接**（否则会被 DNS 重绑定绕过：检查时解析成公网 IP，真正连接时变成内网 IP）；禁止自动跟随重定向；下载服务放在隔离的网络里。

## 密码应该怎么存

| 方案 | 问题 |
|---|---|
| 明文 | 数据库泄露等于全军覆没 |
| 对称加密 | 密钥和数据库往往一起泄露 |
| MD5 / SHA-256 | ==太快==，一块显卡每秒能算上百亿次，加上现成的彩虹表 |
| SHA-256 + 盐 | 彩虹表失效，但针对单个用户暴力破解依然很快 |
| **bcrypt / scrypt / Argon2id** | 故意设计得慢，且可以随硬件升级调高成本，盐自动生成并存在结果里 |

盐的作用是让相同的密码得到不同的结果，==盐不需要保密==，每个用户不同即可。

## 接口签名与防重放

开放接口常见做法：参数按字典序拼接，加上 {timestamp} 和 {nonce}，用双方共享的密钥做 **HMAC-SHA256**。

- 签名：防止参数被篡改，证明身份。
- 时间戳：超过 5 分钟的请求直接拒绝。
- nonce：5 分钟内用过的随机数记在 Redis 里，重复就拒绝。

三者缺一不可：只有时间戳，5 分钟内仍可重放；只有 nonce，就得永久保存所有用过的值。

:::deep Agent 时代的「注入」
大模型应用里的**提示词注入**和 SQL 注入是同一类问题：==系统指令和不可信的数据混在同一段文本里，模型分不清哪句该听==。遗憾的是目前还没有等价于「预编译」的彻底解法，只能靠最小权限、敏感操作人工确认、隔离不可信内容来降低风险。
:::
`,
    myths: [
      { s: '过滤掉单引号、SELECT、UNION 等关键字，就能防住 SQL 注入。', v: false, w: '黑名单总能被绕过：大小写、注释、编码、数字型注入根本不需要引号。唯一可靠的办法是参数化查询，让数据和代码分开。' },
      { s: '接口只接受 POST 请求，就不会被 CSRF 攻击。', v: false, w: '恶意页面可以放一个自动提交的表单，照样能发 POST 并带上 Cookie。需要 SameSite、CSRF Token 或校验 Origin。' },
      { s: '设置了 HttpOnly，XSS 就没有危害了。', v: false, w: '脚本偷不走 Cookie，但可以直接在当前页面里以用户身份发请求、修改页面内容、记录键盘输入。HttpOnly 只是减小损失。' },
      { s: '前端做了参数校验，后端就可以省掉。', v: false, w: '前端校验只是为了用户体验。攻击者不会用你的页面，直接构造请求。==一切来自客户端的数据都不可信==。' },
    ],
    qa: [
      { lv: 3, q: '什么是 XSS？怎么防御？', a: '跨站脚本：攻击者把恶意脚本注入页面，在其他用户的浏览器里执行，可以窃取数据、冒充用户操作。分存储型、反射型、DOM 型。\n\n防御：输出时按上下文转义（核心）；富文本用白名单清洗；设置 CSP；会话 Cookie 加 HttpOnly。', f: [
        { q: '应该在输入时过滤，还是输出时转义？', a: '**输出时转义**为主。同一份数据可能显示在 HTML、JS、URL、App、邮件里，转义规则都不同，存进去时没法预知。在输入时改数据还会造成双重转义和原始内容丢失。输入侧做的是格式和长度校验。' },
        { q: 'CSP 怎么配才有效？', a: '不要用 {unsafe-inline}。推荐基于随机数：{script-src \'nonce-随机值\' \'strict-dynamic\'}，每次响应换一个随机值，只有带相同值的脚本能执行。上线前先用 {Content-Security-Policy-Report-Only} 收集违规情况。' },
      ] },
      { lv: 3, q: '什么是 CSRF？怎么防御？', a: '跨站请求伪造：用户登录了 A 站，又访问了恶意的 B 站，B 站的页面向 A 站发请求，浏览器自动带上 A 站的 Cookie，A 站误以为是用户本人操作。\n\n防御：Cookie 设置 {SameSite=Lax} 或 Strict；表单和请求头携带服务端下发的 CSRF Token；校验 Origin / Referer；敏感操作二次验证。', f: [
        { q: 'CSRF Token 为什么有效？攻击者不能先取一个吗？', a: 'Token 放在页面里或通过接口下发，**同源策略**让 B 站的脚本读不到 A 站的响应，所以拿不到。它能让浏览器带上 Cookie，却没法知道 Token 的值。' },
        { q: '既然 SameSite 默认是 Lax，还需要 Token 吗？', a: '建议都要。首先「默认 Lax」只是 Chrome 和 Edge 的行为，Safari 和 Firefox 没有这个默认值，必须显式写上；其次 Lax 仍允许跨站的顶级 GET 导航带 Cookie，所以==GET 接口绝不能有副作用==；老浏览器不支持；同一主域下被攻陷的子域名算「同站」，SameSite 挡不住。' },
      ] },
      { lv: 3, q: 'SQL 注入的原理是什么？预编译为什么能防？', a: '把用户输入直接拼进 SQL，输入中的特殊字符改变了语句结构。预编译时数据库先解析带占位符的模板，确定语法结构，参数再单独传入，只作为值参与比较，无法改变结构。', f: [
        { q: 'ORDER BY 后面的列名能用占位符吗？怎么安全处理？', a: '不能，占位符只能代表值，列名属于语法结构。用白名单：前端传 {time}，后端映射成固定的 {create_time}，不在表里的一律拒绝。' },
        { q: '用了 ORM 就不会有 SQL 注入了吗？', a: '默认的查询方法是参数化的，但原生 SQL、动态拼接条件、MyBatis 的 {${}} 仍然有风险。' },
      ] },
      { lv: 2, q: '用户密码应该怎么存储？', a: '用专门的慢哈希：Argon2id 优先，bcrypt 也可以。它们自动加盐，并能调节计算成本，让单次计算花几十到几百毫秒，对正常登录无感，却让暴力破解变得不划算。登录时把输入做同样计算，用**常量时间**比较。', f: [
        { q: '忘记密码时，为什么正规网站从来不会把原密码发给你？', a: '因为它自己也不知道，哈希不可逆，只能让你重置。如果一个网站能告诉你原密码，说明它存的是明文或可逆加密，应当警惕。' },
        { q: 'bcrypt 有什么限制？', a: '只使用输入的前 72 字节，更长的部分会被忽略。另外计算耗 CPU，登录接口要限流，否则会被人用大量登录请求拖垮。' },
      ] },
      { lv: 2, q: '如何防止接口被重放攻击？', a: '请求带时间戳、一次性随机数和签名。服务端先验证签名，再检查时间戳是否在允许的窗口内，最后用 Redis {SET nonce 1 NX EX 300} 判断是否用过。写接口再配合业务幂等键。', f: [
        { q: '已经用了 HTTPS，还需要防重放吗？', a: 'TLS 能防止**网络上**的第三方重放。但请求可能从日志、代理、被攻陷的客户端泄露出去，或者合法用户自己恶意重放（重复领券），这些 HTTPS 管不了。' },
      ] },
      { lv: 1, q: '常见的 DDoS 有哪几类？分别怎么应对？', a: '- **流量型**（UDP / DNS / NTP 反射放大）：带宽被打满，只能靠运营商或云厂商的高防清洗、Anycast 分散\n- **协议型**（SYN Flood）：耗尽连接表，开 SYN Cookie\n- **应用层**（CC 攻击）：看似正常的请求打慢接口，靠 WAF、限流、验证码、缓存\n\n源站 IP 要藏在 CDN 后面，并只允许 CDN 的回源地址访问。' },
    ],
    refs: [['OWASP Top 10', 'https://owasp.org/www-project-top-ten/'], ['OWASP Cheat Sheet Series', 'https://cheatsheetseries.owasp.org/'], ['MDN：内容安全策略 CSP', 'https://developer.mozilla.org/zh-CN/docs/Web/HTTP/Guides/CSP'], ['PortSwigger Web Security Academy（合法靶场）', 'https://portswigger.net/web-security']],
  });

  /* ---------- XSS ---------- */
  CS.demo('xss', {
    title: '一条评论如何变成攻击', size: [920, 430],
    options: [{ key: 'm', label: '网站', choices: [['bad', '没有防护'], ['esc', '输出转义'], ['csp', '漏了转义，但有 CSP']] }],
    intro: '攻击者在评论区发了一条「评论」。',
    setup(s, o) {
      s.n.h = s.host(90, 90, 'hacker', { label: '攻击者', tone: 'red', k: 1.2 }); s.n.v = s.host(420, 90, 'server', { label: '论坛服务器', tone: 'orange', k: 1.2 }); s.n.d = s.host(700, 90, 'db', { label: '数据库', k: 1.2 });
      s.link(s.n.h, s.n.v); s.link(s.n.v, s.n.d);
      s.panel(40, 190, 560, 220, '受害者的浏览器：forum.com'); s.n.u = s.host(680, 300, 'user', { label: '受害者', sub: '已登录', tone: 'blue', k: 1.2 });
      s.n.c1 = s.text(64, 240, '', { size: 15, anchor: 'start' }); s.n.c2 = s.text(64, 276, '', { size: 14, anchor: 'start', mono: true });
      s.n.res = s.text(64, 340, '', { size: 15, weight: 700, anchor: 'start' });
    },
    steps: o => [
      { t: '攻击者提交一段带脚本的评论', d: '内容是 {不错<script>steal()</script>}。服务器没觉得有什么问题，==原样存进数据库==。', async run(s) { await s.fly(s.n.h, s.n.v, { label: '不错<script>…', tone: 'red', ms: 900 }); await s.fly(s.n.v, s.n.d, { label: '保存', tone: 'red', ms: 600 }); } },
      { t: '受害者打开帖子', d: o.m === 'esc' ? '服务器输出评论时，把 {<} 换成 {&lt;}，把 {>} 换成 {&gt;}。' : '服务器取出评论，直接拼进 HTML 返回。' + (o.m === 'csp' ? '不过响应头里带了 {Content-Security-Policy: script-src \'nonce-r4nd0m\'}。' : ''), async run(s) { await s.fly(s.n.d, s.n.v, { label: '评论', tone: 'orange', ms: 500 }); await s.fly(s.n.v, [400, 190], { label: o.m === 'esc' ? '不错&lt;script&gt;…' : '不错<script>…', tone: 'orange', ms: 800 }); s.n.c1.label('小明：不错'); s.n.c2.label(o.m === 'esc' ? '<script>steal()</script>' : ''); } },
      { bad: { t: '浏览器把它当成网站自己的代码执行', d: '浏览器看到 {<script>} 就执行，它无法知道这段代码不是论坛作者写的。脚本拥有这个页面的==一切权限==。', async run(s) { s.n.res.label('脚本正在以 forum.com 的身份运行').tone('red'); s.n.u.tone('red'); if (!s.instant) await s.n.u.shake(); } },
        esc: { t: '浏览器只是把它显示出来', d: '页面上看到的就是 {<script>} 这几个字，浏览器把它当普通文字，不会执行。这是最根本的防御。', async run(s) { s.n.res.label('只是一段文字，什么都没发生').tone('green'); s.check(560, 276); } },
        csp: { t: '浏览器查 CSP：这段脚本没有通行证', d: '页面里合法的脚本都带着本次响应的随机值 {nonce="r4nd0m"}，注入的脚本不知道这个值，被拒绝执行，并可以上报。', async run(s) { s.n.res.label('Refused to execute inline script …').tone('yellow'); const c = s.host(520, 330, 'shield', { label: 'CSP', tone: 'green', k: 1.1 }); if (!s.instant) await c.pop(); } } }[o.m],
      { bad: { t: '它能做什么', d: '读取没有 HttpOnly 的 Cookie；直接调用转账、改密码接口，==请求来自本站，CSRF 防护全部失效==；伪造登录框骗密码；如果脚本再自动发一条同样的评论，就成了蠕虫。', async run(s) { await s.fly([420, 340], s.n.h, { label: 'Cookie、私信、手机号', tone: 'red', ms: 1100 }); } },
        esc: { t: '转义要看上下文', d: '放进 HTML 正文转义尖括号就够；放进属性要转义引号；放进 {<a href>} 要检查协议，防止 {javascript:}；放进 JS 字符串要用 JSON 编码。所以应该交给框架，不要手写。', async run(s) { s.n.c2.pulse(1, 1.04); } },
        csp: { t: 'CSP 是安全带，不是刹车', d: '它在转义失误时兜底，不能替代转义。另外页面仍可能被注入 HTML（比如假的登录表单），所以两道防线都要有。', async run(s) { await s.wait(200); } } }[o.m],
    ],
  });

  /* ---------- CSRF ---------- */
  CS.demo('csrf', {
    title: '你没有点转账，钱却转走了', size: [920, 420],
    options: [{ key: 'm', label: '银行的防护', choices: [['none', '没有'], ['ss', 'SameSite=Lax'], ['tok', 'CSRF Token']] }],
    intro: '受害者刚登录过 bank.com，然后点开了一个「抽奖」页面。',
    setup(s, o) {
      s.panel(40, 40, 380, 340, '受害者的浏览器');
      s.n.t1 = s.box(230, 116, 320, 76, { label: '标签页 1：bank.com', sub: 'Cookie: sid=8f3a' + (o.m === 'ss' ? '; SameSite=Lax' : ''), tone: 'blue', size: 15 });
      s.n.t2 = s.box(230, 240, 320, 76, { label: '标签页 2：evil.com', sub: '恭喜中奖！', tone: 'red', size: 15 }).set({ o: 0.25 });
      s.n.ck = s.text(230, 330, '', { size: 14, weight: 600 });
      s.n.b = s.host(790, 116, 'server', { label: 'bank.com', tone: 'orange', k: 1.35 }); s.n.e = s.host(790, 300, 'hacker', { label: 'evil.com', tone: 'red', k: 1.2 });
      s.n.r = s.text(790, 214, '', { size: 14.5, weight: 700 });
    },
    steps: o => [
      { t: '登录银行，浏览器存下 Cookie', d: '之后每次请求 bank.com，浏览器都会自动带上它。' + (o.m === 'tok' ? '页面里还藏着一个随机的 CSRF Token。' : ''), async run(s) { await s.fly([390, 116], s.n.b, { label: '登录', tone: 'blue', ms: 700 }); await s.fly(s.n.b, [390, 116], { label: 'Set-Cookie: sid=8f3a', tone: 'orange', ms: 800 }); } },
      { t: '没有退出，又打开了恶意网页', d: '这个页面里藏着一个指向 {bank.com/transfer} 的表单，加载后用脚本自动提交，用户什么都看不到。', async run(s) { await s.n.t2.show(300); await s.fly(s.n.e, [390, 240], { label: '隐藏表单', tone: 'red', ms: 800 }); } },
      { none: { t: '浏览器自动带上了 bank.com 的 Cookie', d: '浏览器的规则是看**请求发往哪里**，而不是从哪个页面发出。攻击者==看不到 Cookie 的内容==，也不需要看到。', async run(s) { s.n.ck.label('发往 bank.com → 自动附带 sid').tone('red'); await s.fly([390, 240], s.n.b, { label: 'POST /transfer + sid', tone: 'red', ms: 1100 }); s.n.r.label('会话有效，转账成功').tone('red'); } },
        ss: { t: '跨站的 POST，不带 Cookie', d: 'SameSite=Lax 时，只有「从外站点链接跳转过来的 GET」才带 Cookie。表单 POST、图片、fetch 一律不带。', async run(s) { s.n.ck.label('来源站点是 evil.com → 不附带').tone('green'); await s.fly([390, 240], s.n.b, { label: 'POST /transfer（无 Cookie）', tone: 'gray', ms: 1100 }); s.n.r.label('401 未登录').tone('green'); s.check(850, 80); } },
        tok: { t: 'Cookie 带上了，但缺少 Token', d: '服务器要求表单里带上之前下发的随机 Token。攻击者的页面受同源策略限制，==读不到 bank.com 页面里的内容==，所以填不出来。', async run(s) { s.n.ck.label('有 sid，没有 token').tone('yellow'); await s.fly([390, 240], s.n.b, { label: 'POST /transfer + sid', tone: 'red', ms: 1100 }); s.n.r.label('403 Token 缺失').tone('green'); s.check(850, 80); } } }[o.m],
      { none: { t: '银行的视角：一切正常', d: 'Cookie 是真的，IP 是用户的，请求格式也对。服务器仅凭 Cookie ==无法区分==这是不是用户自愿的操作。', async run(s) { await s.n.b.shake(); } },
        ss: { t: '注意 Lax 的漏洞', d: '如果转账接口是 GET（比如 {/transfer?to=x}），攻击者放一个链接诱导点击，Cookie 照样会带。所以改数据的接口绝不能用 GET。', async run(s) { await s.fly([390, 240], s.n.b, { label: '链接跳转 GET + sid', tone: 'yellow', ms: 1000 }); } },
        tok: { t: '正常用户不受影响', d: '在银行自己的页面提交时，Token 会随表单一起发送，验证通过。', async run(s) { await s.fly([390, 116], s.n.b, { label: 'POST + sid + token', tone: 'green', ms: 1000 }); s.n.r.label('Token 正确，放行'); } } }[o.m],
    ],
  });

  /* ---------- SQL 注入：自带一个极小的 WHERE 解析器，用户输入什么就真的按什么解析 ---------- */
  const ROWS = [{ id: 1, name: 'admin', pwd: 'S3cret!', role: '管理员' }, { id: 2, name: 'amy', pwd: 'hello', role: '用户' }, { id: 3, name: 'bob', pwd: 'qwerty', role: '用户' }];
  function lex(q) {
    const T = []; let i = 0;
    while (i < q.length) {
      const c = q[i];
      if (/\s/.test(c)) { i++; continue; }
      if (q.startsWith('-- ', i) || q.slice(i) === '--' || c === '#') { T.cut = i; break; }
      if (c === "'") { let j = i + 1, v = ''; for (;;) { if (j >= q.length) throw Error('字符串没有闭合'); if (q[j] === "'") { if (q[j + 1] === "'") { v += "'"; j += 2; continue; } break; } v += q[j++]; } T.push({ k: 's', v }); i = j + 1; continue; }
      const m = q.slice(i).match(/^(\d+|[A-Za-z_]\w*|<>|!=|[=();,*])/);
      if (!m) throw Error('无法识别的字符 ' + c);
      T.push(/^\d/.test(m[1]) ? { k: 'n', v: +m[1] } : /^[A-Za-z_]/.test(m[1]) ? { k: 'w', v: m[1].toLowerCase() } : { k: 'o', v: m[1] }); i += m[1].length;
    }
    return T;
  }
  function where(T) {
    let i = 0; const pk = v => T[i] && T[i].v === v && T[i].k !== 's', eat = v => { if (!pk(v)) throw Error(T[i] ? '在 “' + T[i].v + '” 附近' : '语句意外结束'); i++; };
    const val = () => { const t = T[i++]; if (!t) throw Error('语句意外结束'); if (t.k === 's' || t.k === 'n') return () => t.v; if (t.k === 'w' && ['name', 'pwd', 'id', 'role'].includes(t.v)) return r => r[t.v]; if (t.k === 'w' && t.v === 'true') return () => true; throw Error('在 “' + t.v + '” 附近'); };
    const prim = () => { if (pk('(')) { i++; const e = or(); eat(')'); return e; } if (pk('not')) { i++; const e = prim(); return r => !e(r); } const a = val(); if (pk('=')) { i++; const b = val(); return r => String(a(r)) === String(b(r)); } if (pk('<>') || pk('!=')) { i++; const b = val(); return r => String(a(r)) !== String(b(r)); } return r => { const x = a(r); return x === true || +x > 0; }; };
    const and = () => { let e = prim(); while (pk('and')) { i++; const a = e, b = prim(); e = r => a(r) && b(r); } return e; };
    const or = () => { let e = and(); while (pk('or')) { i++; const a = e, b = and(); e = r => a(r) || b(r); } return e; };
    const e = or(); if (pk(';')) i++; if (T[i]) throw Error('在 “' + T[i].v + '” 附近'); return e;
  }
  CS.demo('sqli', {
    type: 'widget', title: 'SQL 注入实验：一个有漏洞的登录框',
    mount(root, api) {
      const v = {}, u = el('input', { type: 'text', value: 'amy', autocomplete: 'off', spellcheck: 'false' }), p = el('input', { type: 'text', value: 'hello', autocomplete: 'off', spellcheck: 'false' });
      const panel = el('div.d-panel', { style: { border: 0, padding: '0 0 12px' } }), chips = el('div.w-chips', { style: { marginBottom: '16px' } }), sql = el('div.w-out', { style: { font: '14.5px/1.9 var(--mono)', overflowWrap: 'anywhere' } }), res = el('div.w-out', { style: { marginTop: '10px' } });
      const mark = (t, tone) => '<mark class="t-' + tone + '" style="background:var(--f);color:var(--x);padding:1px 3px;border-radius:3px;box-shadow:inset 0 0 0 1px var(--e)">' + esc(t) + '</mark>';
      const draw = () => {
        const a = u.value, b = p.value, head = "SELECT * FROM users WHERE name = ";
        let rows, msg;
        if (v.m === 'prep') {
          sql.innerHTML = '<div>' + esc(head) + '<b>?</b> AND pwd = <b>?</b></div><div style="color:var(--ink2);font-size:13px">参数 1 → ' + mark(a, 'green') + '　参数 2 → ' + mark(b, 'green') + '</div>';
          rows = ROWS.filter(r => r.name === a && r.pwd === b);
          msg = rows.length ? '用户名和密码都匹配，登录成功。' : '没有匹配的行。输入里的引号和注释符只是普通字符，数据库真的去找了一个名叫 {' + a + '} 的用户。';
        } else {
          const w = "name = '" + a + "' AND pwd = '" + b + "'", q = head + "'" + a + "' AND pwd = '" + b + "'";
          let cut = -1; rows = [];
          try { const T = lex(w); cut = T.cut == null ? -1 : T.cut; rows = ROWS.filter(where(T)); msg = !rows.length ? '没有匹配的行，登录失败。' : rows.length > 1 || cut >= 0 || !rows.some(r => r.name === a && r.pwd === b) ? '**没有正确的密码也登录成功了！** 程序通常取第一行，于是你成了 **' + rows[0].name + '（' + rows[0].role + '）**。' : '用户名和密码都匹配，登录成功。'; }
          catch (e) { msg = '数据库报错：语法错误，' + e.message + '。能让 SQL 报错，本身就说明输入影响了语句结构，存在注入点。'; }
          const at = q.length - w.length + cut;
          const seg = [["SELECT * FROM users WHERE name = '", 0], [a, 1], ["' AND pwd = '", 0], [b, 1], ["'", 0]]; let pos = 0;
          sql.innerHTML = seg.map(([t, inp]) => { const s0 = pos; pos += t.length; const k = cut < 0 ? t.length : Math.max(0, Math.min(t.length, at - s0)); const live = t.slice(0, k), dead = t.slice(k); return (live ? (inp ? mark(live, 'red') : esc(live)) : '') + (dead ? '<span style="opacity:.42;text-decoration:line-through">' + esc(dead) + '</span>' : ''); }).join('') + (cut >= 0 ? '<div style="color:var(--ink2);font-size:13px">划掉的部分被注释掉了，密码条件不再生效</div>' : '');
        }
        const bad = v.m !== 'prep' && /没有正确/.test(msg);
        res.innerHTML = '<p>' + inline(msg.replace(/\{([^}]*)\}/, (_, x) => '{' + x + '}')) + '</p>' + (rows.length ? '<div class="tbl" style="margin:0"><table><thead><tr><th>id</th><th>name</th><th>pwd</th><th>role</th></tr></thead><tbody>' + rows.map(r => '<tr><td>' + r.id + '</td><td>' + r.name + '</td><td>' + r.pwd + '</td><td>' + r.role + '</td></tr>').join('') + '</tbody></table></div>' : '');
        res.className = 'w-out t-' + (bad ? 'red' : rows.length ? 'green' : 'gray'); res.style.borderColor = 'var(--e)';
      };
      [['正常登录', 'amy', 'hello'], ['密码错误', 'amy', '123'], ["admin' -- ", "admin' -- ", '随便'], ["' OR '1'='1", 'x', "' OR '1'='1"], ["O'Brien（无恶意）", "O'Brien", '123']].forEach(([t, a, b]) => chips.append(el('button', { type: 'button', onclick: () => { u.value = a; p.value = b; draw(); } }, t)));
      u.addEventListener('input', draw); p.addEventListener('input', draw);
      root.append(panel, el('div.w-row', el('label.w-in', { style: { flex: '1 1 200px' } }, '用户名', u), el('label.w-in', { style: { flex: '1 1 200px' } }, '密码', p)), chips, sql, res);
      api.controls(panel, [{ type: 'seg', key: 'm', label: '后端写法', choices: [['cat', '字符串拼接'], ['prep', '预编译']] }], v, draw);
      draw();
    },
  });
})();
