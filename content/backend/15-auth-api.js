(() => {
  const CS = window.CS, { el, inline, esc } = CS;

  CS.chapter({
    id: 'auth-api', line: 'B', no: 15, freq: 2,
    name: '认证授权、接口设计与 RPC', short: '认证与 RPC', en: 'Auth, API Design & RPC', kw: 'Session Cookie JWT token 刷新 单点登录 SSO OAuth2 OIDC PKCE 授权码 RBAC 权限 bcrypt 加盐 RESTful 接口设计 版本 分页 RPC gRPC Protobuf varint 序列化 Dubbo GraphQL HTTP 区别',
    sum: '亲手伪造一个 JWT，看它为什么会失败；再把一条消息压成 13 个字节。',
    lead: '**认证**回答「你是谁」，**授权**回答「你能做什么」。这一站先讲登录状态怎么保存、第三方登录怎么走，再讲服务之间怎么调用：REST 和 RPC 的区别，以及为什么内部通信普遍用二进制协议。',
    tldr: [
      '**Session**：状态存服务端，客户端只有一个编号。能立即失效，==多实例要共享存储==。',
      '**JWT**：状态写在令牌里，服务端只验签名。无需存储，==签发后很难撤销==。',
      'JWT 的载荷只是 Base64 编码，==任何人都能读==，不能放密码等敏感信息。',
      '双令牌：短期 access token + 长期 refresh token，兼顾体验和可撤销。',
      'OAuth 2.0 是**授权**协议；用它登录要加 **OIDC**。授权码模式必须配 **PKCE** 和 {state}。',
      '密码用 **bcrypt / Argon2** 这类==慢哈希==加盐存储，不能用 MD5、SHA-256。',
      'RPC 让远程调用像本地函数；gRPC = HTTP/2 + Protobuf。',
      'Protobuf 小的原因：不传字段名，只传编号；整数用变长编码。',
    ],
    body: String.raw`
## 登录状态放在哪里

HTTP 是无状态的，服务器怎么知道这个请求是谁发的？三种做法的流程对比：

@demo session-jwt

| | Session | JWT |
|---|---|---|
| 状态存在 | 服务端（通常是 Redis） | 令牌自身 |
| 每次验证 | 查一次 Redis | 本地计算签名，不需要 IO |
| 主动失效 | 删掉即可 | ==困难==，要等过期或额外维护黑名单 |
| 体积 | 几十字节 | 几百字节到几 KB，每个请求都带 |
| 适合 | 传统网站、后台管理 | 微服务之间、开放 API、移动端 |

:::warn 令牌存在浏览器哪里
- {localStorage}：任何脚本都能读，==一旦有 XSS 就会被偷走==。
- **HttpOnly Cookie**：脚本读不到，但会自动携带，要用 SameSite 防 CSRF。

一般推荐后者。两种攻击的细节见 [Web 安全](#web-security)。
:::

## 拆开一个 JWT

三段用点连接：头部、载荷、签名。下面是真实计算的 HMAC-SHA256。改一改载荷，看签名怎么变；再试试「不知道密钥，直接篡改」。

@demo jwt-lab

- **HS256** 用同一个密钥签名和验证，==所有能验证的服务也都能伪造==，只适合单体或完全可信的内部。
- **RS256 / ES256** 用私钥签名、公钥验证，认证中心独占私钥，其他服务只拿公钥，更适合微服务。

:::deep 真实发生过的两个 JWT 漏洞
1. **alg: none**：攻击者把头部的算法改成 none 并去掉签名，某些旧库会直接放行。
2. **算法混淆**：服务端用 RS256，攻击者把头部改成 HS256，并==拿公开的公钥当作密钥==来签名。如果库根据头部决定算法，就会用公钥去做 HMAC 验证，结果通过。

对策都一样：==服务端固定允许的算法，绝不相信令牌自己声明的==。
:::

## 第三方登录：OAuth 2.0

「用 GitHub 登录」时，你的 GitHub 密码从头到尾没有交给那个网站。看清楚**哪些信息经过浏览器，哪些只在后端之间传递**。

@demo oauth

- {state}：随机值，回调时核对，防止攻击者把自己的授权码塞给你（CSRF）。
- **PKCE**：先送出一个哈希值，换令牌时再出示原文。==授权码即使被截获也没用==。正在制定的 OAuth 2.1 把它定为授权码流程的必选项，只给满足条件的机密客户端留了例外。
- 隐式模式和密码模式已经不推荐使用。
- OAuth 只管「允许访问某些资源」。要知道「登录的是谁」，应该用 **OpenID Connect**，它额外返回一个 {id_token}（JWT 格式）。

**单点登录（SSO）**：多个系统都跳转到同一个认证中心。第一次输入密码后，认证中心在==自己的域名下==留下登录状态；去第二个系统时，跳转过去发现已经登录，直接带着授权码跳回来，用户全程无感。

## 权限与密码

**RBAC**（基于角色）：用户 → 角色 → 权限，三张主表加两张关联表。换岗位只需要换角色。更细的规则（只能看自己部门、工作时间才能操作）用 **ABAC**，根据属性动态判断。

:::key 别忘了数据级权限
检查了「有没有查看订单的权限」还不够，还要检查==这个订单是不是他的==。把 {/orders/1001} 改成 {/orders/1002} 就能看到别人的订单，叫**越权访问**，是最常见的接口漏洞之一。
:::

**密码怎么存**：每个用户一个随机盐，用慢哈希计算。

| 算法 | 一张显卡每秒能尝试 | 评价 |
|---|---|---|
| MD5 | 上千亿次 | 绝对不行 |
| SHA-256 | 数百亿次 | 太快了，不行 |
| **bcrypt**（成本 12） | 几百到几千次 | 可以 |
| **Argon2id** | 更少，还要占用大量内存 | 首选 |

盐的作用是让==相同密码的哈希值不同==，使预先计算好的彩虹表失效。盐不需要保密，和哈希存在一起就行。

## 接口设计

| 要点 | 推荐 | 不推荐 |
|---|---|---|
| 资源用名词复数 | {GET /orders/1001} | {GET /getOrder?id=1001} |
| 用方法表达动作 | {DELETE /orders/1001} | {POST /deleteOrder} |
| 用状态码表达结果 | 404、409、422 | 永远返回 200，错误藏在响应体里 |
| 分页 | 大数据量用游标：{?after=8842&limit=20} | {?page=50000}，越翻越慢 |
| 版本 | {/v1/orders} 或请求头 | 直接修改已有字段的含义 |
| 错误格式 | 统一的错误码、可读信息、请求 ID | 把异常堆栈返回给前端 |

==只增加字段，不删除、不改含义==，是保持兼容最重要的原则。

## RPC：像调用本地函数一样

看一次 {userService.getUser(150)} 背后发生了什么：

@demo rpc-call

### 为什么内部通信爱用二进制

同样一条数据，左边是 JSON，右边是 Protobuf 的真实编码。改改数值，看字节数的变化。

@demo proto-size

- 不传字段名，只传==字段编号==，双方靠 {.proto} 文件约定含义。
- **变长整数**：每字节用 7 位存数据，最高位表示后面还有没有。小数字只占 1 字节，负数要用 {sint32}（ZigZag 编码），否则固定占 10 字节。
- 遇到不认识的编号就跳过，所以==新旧版本可以互通==。前提是编号一旦使用就不能再改作他用。

| | REST + JSON | gRPC | GraphQL |
|---|---|---|---|
| 协议 | HTTP/1.1 或 2 | HTTP/2 | HTTP |
| 数据格式 | 文本，可读 | 二进制，小而快 | 文本 |
| 接口约束 | 靠文档，或 OpenAPI | ==强类型，自动生成代码== | 强类型的模式 |
| 流式传输 | 不方便 | 原生支持双向流 | 订阅 |
| 浏览器直接调用 | 可以 | 需要 gRPC-Web 代理 | 可以 |
| 适合 | 对外接口 | 内部微服务 | 前端需要灵活组合数据 |

:::think 有了 HTTP 为什么还要 RPC
这个问法有点问题：RPC 是一种==调用方式==，HTTP 是一种==传输协议==，gRPC 就跑在 HTTP/2 上。真正想问的是「为什么内部不直接用 REST」，答案是：RPC 框架自带服务发现、负载均衡、超时重试、强类型代码生成，序列化更快更小。
:::
`,
    myths: [
      { s: 'JWT 的内容是加密的，所以可以放用户手机号。', v: false, w: '只是 Base64URL 编码，任何人都能解码看到。签名只保证==没被改过==，不保证保密。' },
      { s: 'OAuth 2.0 是一个登录认证协议。', v: false, w: '它是授权协议，解决「允许应用访问我的资源」。身份认证由建立在它之上的 OpenID Connect 提供。' },
      { s: '用 SHA-256 加盐存储密码就足够安全了。', v: false, w: 'SHA-256 设计目标就是快，显卡每秒能算几百亿次，弱密码很快被暴力破解。要用 bcrypt、scrypt、Argon2 这类故意很慢的算法。' },
      { s: 'gRPC 基于 HTTP/2，所以浏览器可以直接调用。', v: false, w: '浏览器的接口无法控制 HTTP/2 的帧和尾部头字段（trailers），需要通过 gRPC-Web 加代理转换。' },
    ],
    qa: [
      { lv: 3, q: 'Session 和 JWT 有什么区别？怎么选？', a: '- Session 把状态存在服务端，用编号查找；可以随时让它失效；多台服务器要用 Redis 共享\n- JWT 把信息和签名放在令牌里，服务端无状态，适合跨服务验证；但签发后在过期前一直有效\n\n需要踢人下线、严格控制的后台系统选 Session；微服务间传递身份、对外开放 API 选 JWT。', f: [
        { q: '用户退出登录或修改密码后，JWT 怎么失效？', a: '- 短过期时间（15 分钟）+ refresh token，撤销时删掉 refresh token\n- 用 Redis 记录黑名单，只存到令牌过期为止\n- 用户表加一个版本号写进令牌，改密码时加 1，验证时比较\n\n后两种都需要查存储，==又变成了有状态==，这是绕不开的取舍。' },
        { q: '多台服务器之间怎么共享 Session？', a: '- 集中存 Redis（最常用）\n- 负载均衡按 IP 或 Cookie 固定到同一台（那台挂了就丢失）\n- 服务器之间复制（浪费内存和带宽）' },
      ] },
      { lv: 2, q: 'OAuth 2.0 授权码模式的流程？为什么不直接返回 token？', a: '1. 应用把用户重定向到授权服务器\n2. 用户登录并同意\n3. 授权服务器带着**授权码**重定向回应用\n4. 应用后端用授权码加密钥换取 token\n5. 用 token 访问资源\n\n因为重定向经过浏览器地址栏，会留在历史记录、日志和 Referer 里。==授权码只能用一次、很快过期，还需要密钥才能换 token==，即使泄露影响也很小。', f: [
        { q: '没有后端的单页应用怎么办？', a: '没有地方安全地保存密钥，所以用 PKCE：每次生成随机的 {code_verifier}，先发送它的 SHA-256，换令牌时提交原文。或者加一个轻量后端专门保管令牌（BFF 模式）。' },
      ] },
      { lv: 3, q: 'RPC 和 HTTP 有什么区别？', a: 'RPC 是远程调用的方式，包含接口定义、序列化、传输、服务治理一整套；HTTP 是应用层协议，可以作为 RPC 的传输层。\n\n相比 REST + JSON，RPC 框架通常：二进制序列化体积小、长连接多路复用、强类型代码生成、内置服务发现和熔断。对外接口仍以 REST 为主，因为通用、易调试。', f: [
        { q: '设计一个 RPC 框架，需要哪些模块？', a: '- 动态代理：让调用方感觉在调用本地方法\n- 序列化：Protobuf、Hessian\n- 网络传输：Netty，自定义协议解决粘包（魔数、长度、请求 ID）\n- 注册中心：服务发现\n- 负载均衡、超时重试、熔断\n- 请求 ID 与响应的对应：一条连接上并发多个请求时，用 Map 保存等待中的 Future' },
      ] },
      { lv: 2, q: '密码应该怎么存储？', a: '用 bcrypt、Argon2id 等慢哈希，每个用户随机盐，成本参数让单次计算约 100～300 毫秒。传输过程用 HTTPS。登录失败要限制次数。不要自己发明加密方案，也不能用可逆加密。', f: [
        { q: '验证时怎么知道当初用的盐？', a: 'bcrypt 的结果字符串里就包含了算法版本、成本和盐，比如 {$2b$12$盐…哈希…}。验证时取出盐重新计算，再用==固定时间比较==，防止通过响应时间推测。' },
      ] },
      { lv: 2, q: 'Protobuf 为什么比 JSON 小、快？', a: '- 用字段编号代替字段名\n- 整数用变长编码，小数字只占 1 字节\n- 二进制，不需要引号、逗号、转义\n- 解析时按编号和类型直接读取，不需要逐字符解析文本\n\n缺点是不可读，必须有 {.proto} 才能解析。', f: [
        { q: '怎么保证前后兼容？', a: '- 新增字段用新的编号\n- 删除字段后把编号标记为 {reserved}，不能复用\n- 不要修改已有字段的类型\n- 旧程序遇到未知字段会跳过，新程序遇到缺少的字段会用默认值' },
      ] },
    ],
    refs: [['RFC 7519：JWT', 'https://www.rfc-editor.org/rfc/rfc7519'], ['RFC 8725：JWT 最佳实践', 'https://www.rfc-editor.org/rfc/rfc8725'], ['RFC 7636：PKCE', 'https://www.rfc-editor.org/rfc/rfc7636'], ['OWASP：Password Storage', 'https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html'], ['Protocol Buffers：Encoding', 'https://protobuf.dev/programming-guides/encoding/'], ['gRPC：Core concepts', 'https://grpc.io/docs/what-is-grpc/core-concepts/']],
  });

  const endBar = s => (s.end = (t, tone) => { const n = s.text(460, s.h - 18, t, { size: 16.5, weight: 700, tone, cls: 'halo' }); if (!s.instant) n.pop(); });

  /* ---------- Session / JWT / 双令牌 ---------- */
  CS.demo('session-jwt', {
    title: '第二个请求，服务器怎么认出你', size: o => [920, { ses: 388, jwt: 352, dbl: 416 }[o.m]],
    options: [{ key: 'm', label: '方式', choices: [['ses', 'Session'], ['jwt', 'JWT'], ['dbl', '双令牌']] }],
    intro: '两台服务器 A 和 B，登录请求到了 A，下一个请求被分到了 B。',
    setup(s, o) { s.d.q = s.seq([{ id: 'c', x: 120, label: '浏览器', icon: 'browser', side: 1, tone: 'blue' }, { id: 'a', x: 400, label: o.m === 'dbl' ? '认证服务' : '服务器 A', icon: 'server', side: 1, tone: 'orange' }, { id: 'b', x: 610, label: o.m === 'dbl' ? '业务服务' : '服务器 B', icon: 'server', side: 1, tone: 'orange' }, { id: 'r', x: 820, label: 'Redis', icon: 'cache', side: 1, tone: 'red' }], { slope: 8, gap: 18 }); endBar(s); },
    steps: o => ({
      ses: [
        { t: '登录：服务器 A 创建会话', d: '生成一个随机的会话编号，把用户信息存进 Redis，编号通过 Cookie 交给浏览器。', async run(s) { const q = s.d.q; await q.msg('c', 'a', '账号 + 密码', { tone: 'blue' }); await q.msg('a', 'r', 'SET sess:x9f → 用户 42', { tone: 'orange', pk: 'x9f' }); q.state('r', 'x9f', 'green'); await q.adv(12); await q.msg('a', 'c', 'Set-Cookie: sid=x9f', { tone: 'green', pk: 'x9f' }); } },
        { t: '下一个请求到了服务器 B', d: '浏览器自动带上 Cookie。B 本身不认识这个编号，==去 Redis 一查就知道是谁了==。每个请求都要多一次查询。', async run(s) { const q = s.d.q; await q.msg('c', 'b', 'Cookie: sid=x9f', { tone: 'blue', pk: 'x9f' }); await q.msg('b', 'r', 'GET sess:x9f', { tone: 'orange', gap: 17 }); await q.msg('r', 'b', '用户 42', { tone: 'green' }); } },
        { t: '踢人下线：删掉就行', d: '管理员删除会话，用户的下一个请求立刻失效。这是 Session 最大的优势。', async run(s) { const q = s.d.q; q.y += 8; await q.msg('a', 'r', 'DEL sess:x9f', { tone: 'red' }); q.state('r', '已删除', 'gray'); await q.msg('c', 'b', 'Cookie: sid=x9f', { tone: 'blue', gap: 17 }); await q.msg('b', 'c', '401 请重新登录', { tone: 'red', pk: '401' }); s.end('随时可以失效', 'green'); } },
      ],
      jwt: [
        { t: '登录：服务器 A 签发令牌', d: '把用户 ID、角色、过期时间写进令牌，用密钥签名。==服务端什么都不保存==。', async run(s) { const q = s.d.q; s.d.q.L.r.hd.dim(0.3); await q.msg('c', 'a', '账号 + 密码', { tone: 'blue' }); q.note('a', '用密钥签名', { tone: 'purple', side: 1, dx: 14 }); await q.adv(26); await q.msg('a', 'c', 'JWT', { tone: 'green' }); } },
        { t: '服务器 B 自己就能验证', d: '重新计算签名并比较，再检查有没有过期。==不查数据库，也不查 Redis==，加多少台机器都不影响。', async run(s) { const q = s.d.q; await q.msg('c', 'b', 'Authorization: Bearer …', { tone: 'blue', pk: 'JWT' }); q.note('b', '验证签名：正确', { tone: 'green', side: 1, dx: 14 }); await q.adv(28); await q.msg('b', 'c', '200', { tone: 'green' }); } },
        { t: '问题来了：怎么踢人下线', d: '管理员封禁了用户，但他手里的令牌==签名仍然正确，也没过期==。服务器没有任何理由拒绝，只能等它自己过期。', async run(s) { const q = s.d.q; q.note('a', '封禁用户 42', { tone: 'red', side: 1, dx: 14 }); await q.adv(30); await q.msg('c', 'b', 'Authorization: Bearer …', { tone: 'blue', pk: 'JWT' }); await q.msg('b', 'c', '200', { tone: 'red' }); s.end('过期之前无法撤销', 'red'); } },
      ],
      dbl: [
        { t: '登录：一次发两个令牌', d: '**access token** 有效 15 分钟，用来访问接口；**refresh token** 有效 7 天，==只能用来换新的 access token==，并且在 Redis 里有记录。', async run(s) { const q = s.d.q; await q.msg('c', 'a', '账号 + 密码', { tone: 'blue' }); await q.msg('a', 'r', '保存 refresh', { tone: 'orange' }); q.state('r', '有效', 'green'); await q.adv(10); await q.msg('a', 'c', 'access + refresh', { tone: 'green', pk: '两个令牌' }); } },
        { t: '平时只用 access token', d: '业务服务本地验签，和普通 JWT 一样快。', async run(s) { const q = s.d.q; await q.msg('c', 'b', 'access token', { tone: 'blue', pk: 'access', gap: 17 }); await q.msg('b', 'c', '200', { tone: 'green' }); } },
        { t: '15 分钟后过期，悄悄换一个新的', d: '前端收到 401 后自动用 refresh token 换新的，用户毫无感觉。', async run(s) { const q = s.d.q; await q.msg('c', 'b', 'access token（过期）', { tone: 'yellow', pk: 'access', gap: 17 }); await q.msg('b', 'c', '401', { tone: 'red' }); await q.msg('c', 'a', 'refresh token', { tone: 'purple', pk: 'refresh', gap: 17 }); await q.msg('a', 'c', '新的 access', { tone: 'green', pk: '新 access' }); } },
        { t: '踢人：删掉 refresh token', d: '他手里的 access token 最多再用 15 分钟，之后就换不到新的了。==用短暂的延迟，换来大多数请求不用查存储==。', async run(s) { const q = s.d.q; q.state('r', '已删除', 'red'); await q.adv(36); s.end('最多 15 分钟后失效', 'green'); } },
      ],
    }[o.m]),
  });

  /* ---------- 真实的 HMAC-SHA256 ---------- */
  const K = []; { let n = 2; const f = x => Math.floor((x - Math.floor(x)) * 4294967296); const H = []; while (K.length < 64) { let p = true; for (let i = 2; i * i <= n; i++) if (n % i === 0) { p = false; break; } if (p) { if (H.length < 8) H.push(f(Math.sqrt(n))); K.push(f(Math.cbrt(n))); } n++; } K.H = H; }
  const sha256 = (CS.sha256 = m => { const l = m.length, n = ((l + 8) >> 6) + 1, b = new Uint8Array(n * 64); b.set(m); b[l] = 128; const dv = new DataView(b.buffer); dv.setUint32(n * 64 - 8, Math.floor(l / 536870912)); dv.setUint32(n * 64 - 4, (l * 8) >>> 0); const h = K.H.slice(), w = new Int32Array(64), R = (x, k) => (x >>> k) | (x << (32 - k)); for (let o = 0; o < n * 64; o += 64) { for (let i = 0; i < 64; i++) w[i] = i < 16 ? dv.getInt32(o + i * 4) : (w[i - 16] + (R(w[i - 15], 7) ^ R(w[i - 15], 18) ^ (w[i - 15] >>> 3)) + w[i - 7] + (R(w[i - 2], 17) ^ R(w[i - 2], 19) ^ (w[i - 2] >>> 10))) | 0; let [a, c, d, e, f, g, i2, j] = h; for (let i = 0; i < 64; i++) { const t1 = (j + (R(f, 6) ^ R(f, 11) ^ R(f, 25)) + ((f & g) ^ (~f & i2)) + K[i] + w[i]) | 0, t2 = ((R(a, 2) ^ R(a, 13) ^ R(a, 22)) + ((a & c) ^ (a & d) ^ (c & d))) | 0; j = i2; i2 = g; g = f; f = (e + t1) | 0; e = d; d = c; c = a; a = (t1 + t2) | 0; } [a, c, d, e, f, g, i2, j].forEach((x, i) => (h[i] = (h[i] + x) | 0)); } const out = new Uint8Array(32), od = new DataView(out.buffer); h.forEach((x, i) => od.setInt32(i * 4, x)); return out; });
  const utf = s => new TextEncoder().encode(s), cat = (a, b) => { const c = new Uint8Array(a.length + b.length); c.set(a); c.set(b, a.length); return c; };
  const hmac = (CS.hmac = (key, msg) => { let k = utf(key); if (k.length > 64) k = sha256(k); const p = new Uint8Array(64); p.set(k); return sha256(cat(p.map(x => x ^ 0x5c), sha256(cat(p.map(x => x ^ 0x36), utf(msg))))); });
  const b64 = u => btoa(String.fromCharCode(...u)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  CS.jwt = (h, p, k) => { const a = b64(utf(h)) + '.' + b64(utf(p)); return a + '.' + b64(hmac(k, a)); };

  CS.demo('jwt-lab', {
    type: 'widget', title: 'JWT 实验室', intro: '签名是真实计算的，可以把令牌粘贴到 jwt.io 验证。',
    mount(root) {
      const H = '{"alg":"HS256","typ":"JWT"}', P0 = '{"sub":"42","name":"小明","role":"user","exp":4102444800}', pay = el('textarea.w-text', { rows: 2, spellcheck: 'false', 'aria-label': '载荷' }), key = el('input', { type: 'text', value: 'my-secret', spellcheck: 'false' }), tok = el('div', { style: { font: '15px/1.7 var(--mono)', wordBreak: 'break-all', background: 'var(--panel)', border: '1.5px solid var(--rule)', borderRadius: '8px', padding: '12px 14px', margin: '14px 0' } }), out = el('div'); pay.value = P0;
      const forge = s => { const t = s.replace(/"role":"[^"]*"/, '"role":"admin"'); return t !== s ? t : s.replace(/^\{?/, '{"vip":true,'); };
      let mode = 'ok'; const part = (t, c) => '<span class="t-' + c + '" style="color:var(--x);background:var(--f);border-radius:3px">' + esc(t) + '</span>';
      const draw = () => {
        const good = CS.jwt(H, pay.value, key.value), [a, b, c] = good.split('.'); let h = a, p = b, g = c, msg, tone;
        if (mode === 'ok') { msg = '服务器用同一个密钥重新计算签名，==完全一致，验证通过==。改动载荷里的任何一个字，签名都会完全不同。'; tone = 'green'; }
        else if (mode === 'tamper') { p = b64(utf(forge(pay.value))); msg = '攻击者改掉了载荷里的权限，但他不知道密钥，==只能沿用原来的签名==。服务器按新的内容重算后发现对不上，拒绝。'; tone = 'red'; }
        else if (mode === 'none') { h = b64(utf('{"alg":"none","typ":"JWT"}')); p = b64(utf(forge(pay.value))); g = ''; msg = '把算法声明为 {none} 并删掉签名。有漏洞的旧库会认为「不需要验证」而放行。==服务器必须写死允许的算法==，看到 none 直接拒绝。'; tone = 'red'; }
        else { h = b64(utf(H)); msg = '没有密钥也能读出全部内容。中间那段解码后就是：<br><code>' + esc(pay.value) + '</code><br>所以==绝不能放密码、手机号这类敏感信息==。'; tone = 'yellow'; }
        const real = b64(hmac(key.value, h + '.' + p)), pass = g === real; tok.innerHTML = part(h, 'blue') + '.' + part(p, mode === 'ok' || mode === 'read' ? 'purple' : 'red') + '.' + part(g || '（空）', 'green'); out.innerHTML = '<div class="w-out t-' + tone + '" style="border-color:var(--e)"><b>' + (mode === 'read' ? '任何人都能解码' : pass ? '签名验证通过' : '签名验证失败，拒绝访问') + '</b><br>' + (mode === 'read' ? msg.replace(/==(.+?)==/g, '<mark>$1</mark>') : inline(msg)) + '</div>' + (mode === 'tamper' ? '<p style="font:13.5px/1.6 var(--mono);word-break:break-all;margin:8px 0 0">应该是：' + real + '</p>' : '');
        chips.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.m === mode));
      };
      const chips = el('div.w-chips', [['ok', '正常签发'], ['read', '不知道密钥，偷看内容'], ['tamper', '篡改成 admin'], ['none', 'alg: none 攻击']].map(([m, t]) => el('button', { type: 'button', 'data-m': m, onclick: () => { mode = m; draw(); } }, t)));
      pay.addEventListener('input', draw); key.addEventListener('input', draw);
      root.append(el('div.w-row', el('label.w-in', { style: { flex: '3 1 340px' } }, '载荷（可以修改）', pay), el('label.w-in', { style: { flex: '1 1 160px' } }, '服务器的密钥', key)), chips, tok, out); draw();
    },
  });

  /* ---------- OAuth ---------- */
  CS.demo('oauth', {
    title: '用 GitHub 登录某个网站', size: o => [920, o.m === 'ok' ? 426 : 400],
    options: [{ key: 'm', label: '场景', choices: [['ok', '完整流程'], ['steal', '授权码被偷了']] }],
    intro: '橙色的线经过浏览器，可能被看到；绿色的线只在服务器之间。',
    setup(s, o) { s.d.q = s.seq([{ id: 'u', x: 110, label: '浏览器', icon: 'browser', side: 1, tone: 'blue' }, { id: 'a', x: 400, label: '某网站后端', icon: 'server', side: 1, tone: 'purple' }, { id: 'g', x: 740, label: 'GitHub', icon: 'lock', side: 1, tone: 'ink' }], { slope: 8, gap: 16 }); endBar(s); },
    steps: o => o.m === 'ok' ? [
      { t: '点击「用 GitHub 登录」', d: '网站后端生成随机的 {code_verifier} 自己留着，只把它的哈希值 {code_challenge} 和随机的 {state} 放进跳转地址。', async run(s) { const q = s.d.q; await q.msg('u', 'a', '我要登录', { tone: 'blue' }); q.note('a', '记住 verifier 和 state', { tone: 'purple', side: 1, dx: 16 }); await q.adv(30); await q.msg('a', 'u', '302 跳转到 GitHub', { tone: 'orange', pk: '302' }); } },
      { t: '在 GitHub 的页面上登录并同意', d: '密码是在 ==GitHub 自己的页面==上输入的，某网站完全接触不到。', async run(s) { const q = s.d.q; await q.msg('u', 'g', 'client_id、challenge、state', { tone: 'orange', pk: '授权请求' }); q.note('g', '用户登录，点「同意」', { tone: 'yellow', side: 1, dx: 16 }); await q.adv(32); } },
      { t: 'GitHub 带着授权码跳转回来', d: '授权码会出现在地址栏里，所以它==只能用一次，几分钟就过期==。', async run(s) { const q = s.d.q; await q.msg('g', 'u', '302 回调：code=abc&state=…', { tone: 'orange', pk: 'code' }); await q.msg('u', 'a', 'code=abc&state=…', { tone: 'orange', pk: 'code' }); } },
      { t: '后端核对 state，再用授权码换令牌', d: '这一步是服务器之间直接通信。要同时出示授权码、应用密钥和 {code_verifier} 原文。GitHub 对原文做哈希，==和第一步收到的一致才发令牌==。', async run(s) { const q = s.d.q; await q.msg('a', 'g', 'code + 密钥 + verifier', { tone: 'green', pk: '换令牌' }); await q.msg('g', 'a', 'access_token', { tone: 'green', pk: 'token' }); } },
      { t: '用令牌获取用户信息，登录完成', d: '令牌从来没有出现在浏览器里。之后网站给用户建立自己的登录状态。', async run(s) { const q = s.d.q; await q.msg('a', 'g', 'GET /user', { tone: 'green' }); await q.msg('g', 'a', 'id=42，小明', { tone: 'green' }); await q.msg('a', 'u', '登录成功', { tone: 'blue' }); s.end('密码和令牌都没有泄露给浏览器', 'green'); } },
    ] : [
      { t: '授权码在回来的路上被截获', d: '比如手机上的恶意应用注册了相同的回调地址，或者地址被日志记录下来。', async run(s) { const q = s.d.q; await q.msg('u', 'g', 'challenge = 哈希(verifier)', { tone: 'orange', pk: '授权请求' }); await q.msg('g', 'u', 'code=abc', { tone: 'orange', pk: 'code' }); s.n.h = s.host(250, 300, 'hacker', { label: '攻击者', sub: 'code=abc', tone: 'red', k: 1.1 }); if (!s.instant) await s.n.h.pop(); } },
      { t: '攻击者抢先去换令牌', d: '他有授权码，但==没有 {code_verifier}==，那个值从来没有离开过正常的客户端。', async run(s) { await s.fly(s.n.h, [728, 300], { label: 'code=abc，verifier=？', tone: 'red', ms: 1000 }); } },
      { t: 'GitHub 拒绝', d: '哈希函数不可逆，从 challenge 推不出 verifier。这就是 PKCE 的作用。', async run(s) { await s.fly([728, 300], s.n.h, { label: 'invalid_grant', tone: 'red', ms: 900 }); s.cross(300, 262); s.end('偷到授权码也没有用', 'green'); } },
    ],
  });

  /* ---------- RPC ---------- */
  CS.demo('rpc-call', {
    title: 'userService.getUser(150)', size: [920, 430],
    intro: '左边是调用方，右边是服务提供方。',
    setup(s) {
      s.panel(24, 20, 330, 390, '订单服务（调用方）', { tone: 'blue' }); s.panel(566, 20, 330, 390, '用户服务（提供方）', { tone: 'orange' }); const L = ['业务代码', '代理对象 Stub', '序列化', '网络传输'], R = ['真正的实现', '服务端 Stub', '反序列化', '网络传输'];
      s.d.l = L.map((t, i) => s.box(189, 86 + i * 88, 230, 48, { label: t, sub: '', subMono: true, tone: 'gray', size: 15.5, subSize: 12.5 })); s.d.r = R.map((t, i) => s.box(731, 86 + i * 88, 230, 48, { label: t, sub: '', subMono: true, tone: 'gray', size: 15.5, subSize: 12.5 })); s.n.reg = s.host(460, 86, 'globe', { label: '注册中心', tone: 'purple', k: 1.05 });
      s.on = async (b, sub, tone) => { b.tone(tone); b.sub(sub); if (!s.instant) await b.pulse(1); }; s.dn = async (a, i) => s.fly(a[i], a[i + 1], { tone: 'yellow', w: 16, h: 16, r: 8, ms: 300, pad: 4 }); s.up = async (a, i) => s.fly(a[i], a[i - 1], { tone: 'green', w: 16, h: 16, r: 8, ms: 300, pad: 4 });
    },
    steps: [
      { t: '业务代码像调用本地方法一样', d: '完全看不出这是一次网络调用。这个对象其实是框架生成的**动态代理**。', async run(s) { await s.on(s.d.l[0], 'getUser(150)', 'blue'); await s.dn(s.d.l, 0); } },
      { t: '代理查找服务地址，选一台', d: '从注册中心（通常有本地缓存）拿到地址列表，用负载均衡选一台，同时设好超时时间。', async run(s) { await s.on(s.d.l[1], '选中 10.0.0.7:9000', 'blue'); await s.fly(s.d.l[1], s.n.reg, { label: '地址？', tone: 'purple', ms: 450 }); await s.fly(s.n.reg, s.d.l[1], { label: '3 个', tone: 'purple', ms: 450 }); await s.dn(s.d.l, 1); } },
      { t: '序列化：把参数变成字节', d: '方法名、参数、请求 ID 一起编码。', async run(s) { await s.on(s.d.l[2], '08 96 01', 'yellow'); await s.dn(s.d.l, 2); } },
      { t: '通过长连接发送', d: '一条连接上同时有很多请求在跑，==靠请求 ID 区分哪个响应属于哪个请求==。消息前面带长度，解决粘包。', async run(s) { await s.on(s.d.l[3], '请求 ID = 7', 'yellow'); await s.fly(s.d.l[3], s.d.r[3], { label: '#7', tone: 'yellow', ms: 800 }); await s.on(s.d.r[3], '收到 #7', 'yellow'); } },
      { t: '服务端：反序列化，找到方法，执行', d: '根据服务名和方法名找到实现类，用反射或生成的代码调用。', async run(s) { await s.up(s.d.r, 3); await s.on(s.d.r[2], 'id = 150', 'yellow'); await s.up(s.d.r, 2); await s.on(s.d.r[1], 'getUser', 'orange'); await s.up(s.d.r, 1); await s.on(s.d.r[0], '查到：小明', 'green'); } },
      { t: '结果原路返回', d: '再经历一次序列化、传输、反序列化。业务代码拿到一个普通的 User 对象。==看起来像本地调用，但它会超时、会失败、慢上万倍==，设计时绝不能忘记这一点。', async run(s) { await s.fly(s.d.r[3], s.d.l[3], { label: '#7：小明', tone: 'green', ms: 800 }); for (const i of [3, 2, 1]) await s.up(s.d.l, i); s.d.l[0].tone('green').sub('User(小明)'); if (!s.instant) await s.d.l[0].pulse(1); } },
    ],
  });

  /* ---------- Protobuf 编码 ---------- */
  CS.varint = n => { const o = []; let x = BigInt(n); do { let b = Number(x & 127n); x >>= 7n; if (x) b |= 128; o.push(b); } while (x); return o; };
  CS.demo('proto-size', {
    type: 'widget', title: '同一条数据，多少字节', intro: '编码规则和官方完全一致：字段 1 是 int32，字段 2 是 string，字段 3 是 bool。',
    mount(root) {
      const id = el('input', { type: 'number', value: 150, min: 0, max: 2147483647 }), nm = el('input', { type: 'text', value: '小明', maxlength: 20 }), vip = el('input', { type: 'checkbox', checked: true, style: { width: '22px', height: '22px' } }), A = el('div'), B = el('div'), ex = el('div');
      const hex = b => b.toString(16).toUpperCase().padStart(2, '0'), cell = (b, tone, t) => el('span.t-' + tone, { title: t, style: { font: '600 15px/1 var(--mono)', padding: '7px 7px', borderRadius: '5px', background: 'var(--f)', border: '1.5px solid var(--e)', color: 'var(--x)' } }, hex(b)), wrap = a => el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px', margin: '8px 0' } }, a);
      const draw = () => {
        const n = Math.max(0, Math.min(2147483647, Math.floor(+id.value || 0))), s = nm.value, js = JSON.stringify({ id: n, name: s, vip: vip.checked }), jb = utf(js).length, sb = [...utf(s)], f = []; if (n) f.push(['blue', [0x08], '标签：字段 1，变长整数'], ['blue', CS.varint(n), 'id 的值']); if (sb.length) f.push(['green', [0x12], '标签：字段 2，带长度'], ['green', CS.varint(sb.length), '长度 ' + sb.length + ' 字节'], ['green', sb, 'name 的 UTF-8 字节']); if (vip.checked) f.push(['orange', [0x18], '标签：字段 3，变长整数'], ['orange', [1], 'true']); const pb = f.reduce((a, x) => a + x[1].length, 0);
        A.textContent = ''; A.append(el('b', 'JSON：' + jb + ' 字节'), el('div', { style: { font: '15px/1.6 var(--mono)', background: 'var(--panel)', border: '1.5px solid var(--rule)', borderRadius: '7px', padding: '10px 12px', margin: '8px 0', wordBreak: 'break-all' } }, js)); B.textContent = ''; B.append(el('b', 'Protobuf：' + pb + ' 字节，是 JSON 的 ' + Math.round((pb / jb) * 100) + '%'), wrap(f.flatMap(([c, bs, t]) => bs.map(b => cell(b, c, t))))); if (!pb) B.append(el('p', '所有字段都是默认值，什么都不用传。'));
        const v = CS.varint(n), bin = v.map(b => b.toString(2).padStart(8, '0')); ex.innerHTML = inline('**看 id = ' + n + ' 怎么编码**：标签 {08} 表示「字段 1，类型 0」，也就是 1 << 3 | 0。数值拆成每 7 位一组，低位在前：' + bin.map(b => '{' + b[0] + ' ' + b.slice(1) + '}').join(' ') + '。最高位为 1 表示==后面还有==，为 0 表示结束。共 ' + v.length + ' 字节。' + (n < 128 ? '小于 128 的数只要 1 字节。' : ''));
      };
      [id, nm, vip].forEach(x => x.addEventListener('input', draw)); root.append(el('div.w-row', el('label.w-in', { style: { flex: '1 1 140px' } }, 'id', id), el('label.w-in', { style: { flex: '1 1 160px' } }, 'name', nm), el('label.w-in', 'vip', vip)), el('div.w-two', A, B), ex); ex.style.marginTop = '10px'; draw();
    },
  });
})();
