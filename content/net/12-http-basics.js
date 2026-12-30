(() => {
  const CS = window.CS, { el, inline } = CS;

  CS.chapter({
    id: 'http-basics', line: 'N', no: 12, freq: 3,
    name: 'HTTP 语义与缓存', short: 'HTTP 与缓存', en: 'HTTP Semantics & Caching', kw: 'GET POST 状态码 强缓存 协商缓存 ETag Cookie CORS 跨域 幂等 502 504 499 keep-alive chunked Range',
    sum: '方法、状态码、缓存、Cookie、跨域：每天都在用，细问却容易翻车的部分。',
    lead: 'HTTP 的格式几分钟就能看懂，难的是**语义**：什么时候能放心重试，304 为什么没有正文，502 和 504 该找谁，跨域请求到底是谁拦下来的。这一站专治「好像懂」。',
    tldr: [
      '**安全**：不改服务器状态（GET、HEAD、OPTIONS）。**幂等**：做一次和做多次效果相同（再加 PUT、DELETE）。==POST 和 PATCH 不保证幂等==。',
      '301 / 308 永久，302 / 307 临时；**307、308 保证方法不变**，301、302 常被改成 GET。',
      '401 没登录，403 登录了但没权限。',
      '**502** 上游挂了或响应非法，**504** 上游太慢，**503** 暂时不可用，**499** 客户端先走了（Nginx 自定义）。',
      '强缓存：{Cache-Control: max-age}，命中==不发请求==。协商缓存：{ETag} / {Last-Modified}，命中返回 **304**。',
      '{no-cache} 是「用之前必须验证」，{no-store} 才是「不许存」。',
      'Cookie 三个安全属性：**HttpOnly** 防脚本读取，**Secure** 只走 HTTPS，**SameSite** 防跨站携带。',
      '跨域由**浏览器**拦截；简单请求其实已经到达服务器，只是响应不让脚本读。',
    ],
    body: String.raw`
## 拆开一个 HTTP 报文

HTTP/1.1 是纯文本：起始行、若干头部、一个空行、正文。点每一行看它的作用。

@demo http-anatomy

三个细节：

- **空行**（连续两个 {\r\n}）是头部和正文的分界线，解析器靠它知道头部结束了。
- 正文有多长？要么 {Content-Length} 直接说，要么 {Transfer-Encoding: chunked} 分块发、用长度为 0 的块收尾。两个同时出现时以 chunked 为准，前后两台服务器理解不一致就会产生**请求走私**漏洞。
- 一个 IP 上能放很多网站，靠的是 {Host} 头。HTTP/1.1 规定它必须有。

## 方法：安全与幂等

| 方法 | 语义 | 安全 | 幂等 | 可缓存 |
|---|---|---|---|---|
| GET | 获取资源 | ✓ | ✓ | ✓ |
| HEAD | 只要头部 | ✓ | ✓ | ✓ |
| POST | 提交、创建、触发处理 | ✗ | ✗ | 默认不缓存 |
| PUT | 整体替换 | ✗ | ✓ | ✗ |
| PATCH | 部分修改 | ✗ | 不保证 | ✗ |
| DELETE | 删除 | ✗ | ✓ | ✗ |
| OPTIONS | 询问支持什么，跨域预检 | ✓ | ✓ | ✗ |
| QUERY | 带请求体的查询，RFC 10008（2026）新增 | ✓ | ✓ | ✓，请求体也算进缓存键 |

幂等决定了**能不能自动重试**。网关、浏览器、RPC 框架都只敢自动重试幂等请求。注意幂等说的是==对服务器状态的影响==，不是返回值相同：DELETE 第二次返回 404，依然是幂等的。

:::warn GET 和 POST 的区别，别答错方向
「GET 参数在 URL，POST 在 body」「GET 有长度限制」是**表现**，不是本质，长度限制来自浏览器和服务器，规范没有规定。「POST 会发两个 TCP 包」也是误传：协议没有这么规定，只是个别客户端会把头和正文分两次发送，或者用了 {Expect: 100-continue}。

本质是**语义**不同：GET 是安全、幂等、可缓存的读取，所以能被预加载、收藏、缓存、自动重试；POST 默认都不行。至于安全性，在明文 HTTP 下两者都会被看光，HTTPS 下 URL 也是加密的，但 URL 会留在浏览器历史、服务器日志和 Referer 里，敏感信息不要放 URL。
:::

## 状态码

@demo http-status

### 502、503、504、499：线上最常见的四兄弟

出问题时先搞清楚**是谁返回的这个码**。切换看看请求停在了哪里。

@demo gateway-err

## 缓存：最快的请求是不发的请求

@demo http-cache

| 指令 | 含义 |
|---|---|
| {max-age=N} | N 秒内直接用，不问服务器 |
| {s-maxage=N} | 只对 CDN 等共享缓存生效，优先级更高 |
| {no-cache} | 可以存，但==每次用之前必须向服务器验证== |
| {no-store} | 完全不许存 |
| {private} | 只允许浏览器存，CDN 不许存 |
| {must-revalidate} | 过期后必须验证，不许用旧的凑合 |
| {immutable} | 有效期内连刷新都不用验证 |
| {stale-while-revalidate=N} | 过期 N 秒内先用旧的，同时后台更新 |

几个追问点：

- **ETag 比 Last-Modified 好在哪**：后者只精确到秒；文件被重新生成但内容没变时，时间变了、ETag 不变。两者同时存在时 {If-None-Match} 优先。多台服务器的 ETag 算法要一致，否则换台机器就永远不命中。
- **什么都没写会怎样**：浏览器用启发式缓存，通常取「距上次修改时间的 10%」。所以==HTML 一定要明确写 no-cache==，否则发版后用户可能一直看到旧页面。
- **按 F5 和 Ctrl+F5 的区别**：普通刷新会对主文档带上验证头重新确认；强制刷新带 {Cache-Control: no-cache}，完全忽略本地缓存。

:::tip 前端资源的标准配置
{index.html} 设 {no-cache}，每次验证；{app.3f9c2a.js} 这类带哈希的文件设 {max-age=31536000, immutable}。发版后 HTML 引用了新文件名，自然就用上了新资源。
:::

## Cookie

HTTP 本身无状态，服务器用 {Set-Cookie} 让浏览器记住一小段数据，之后每次请求自动带上。

| 属性 | 作用 |
|---|---|
| {HttpOnly} | JavaScript 读不到，减轻 XSS 偷会话 |
| {Secure} | 只在 HTTPS 下发送 |
| {SameSite=Strict / Lax / None} | 跨站请求是否携带。Lax 只在从外站点链接跳过来的 GET 时带。不写的话，==Chrome、Edge 按 Lax 处理，Safari 和 Firefox 默认不限制==，所以要显式写上 |
| {Domain} / {Path} | 作用范围。不写 Domain 时只限当前主机，写了会包含子域名 |
| {Max-Age} / {Expires} | 不写就是会话 Cookie，关浏览器失效 |

单个 Cookie 约 4 KB 上限，每个请求都会带，所以不要拿它当存储用。Session、JWT 的取舍见 [API 与鉴权](#auth-api)。

## 跨域：到底是谁拦的

**同源** = 协议、主机、端口三者都相同。同源策略是浏览器的规矩，==服务器之间互相调用、curl、手机 App 都不存在跨域问题==。CORS 则是服务器通过响应头告诉浏览器：「我允许这个来源读我的响应」。

@demo cors

- **简单请求**：GET / HEAD / POST，且没有自定义头，{Content-Type} 只能是 {text/plain}、{multipart/form-data}、{application/x-www-form-urlencoded}。发 JSON 就不算了。
- **带 Cookie**：前端要设 {credentials: 'include'}，服务器要回 {Access-Control-Allow-Credentials: true}，并且 {Allow-Origin} 必须写具体来源，==不能是星号==。
- {Access-Control-Max-Age} 让浏览器缓存预检结果，少发 OPTIONS。Chrome 最多认 2 小时。
- 其他解法：开发时用本地代理，线上用 Nginx 反向代理到同一个域名下，浏览器看来就是同源。
`,
    myths: [
      { s: 'Cache-Control: no-cache 表示浏览器不会缓存这个资源。', v: false, w: '会缓存，只是每次使用前必须向服务器验证，没变就回 304。真正不缓存的是 {no-store}。' },
      { s: '跨域请求被拦截，说明请求没有到达服务器。', v: false, w: '简单请求已经到达并被执行了，浏览器只是不把响应交给脚本。只有需要预检且预检没通过时，真正的请求才不会发出。所以 CORS **不能**防 CSRF。' },
      { s: 'PUT 和 DELETE 是幂等的，所以重复请求的返回结果一定相同。', v: false, w: '幂等指对服务器状态的影响相同。第一次 DELETE 返回 204，第二次可能返回 404，但资源都是「不存在」这个最终状态。' },
      { s: '304 响应里没有正文。', v: true, w: '304 只有头部，告诉浏览器「你手里那份还能用」。省的是正文传输，仍然要花一个 RTT，所以能用强缓存就不要只靠协商缓存。' },
    ],
    qa: [
      { lv: 3, q: 'GET 和 POST 有什么区别？', a: '从语义说：GET 用于获取，安全、幂等、可缓存；POST 用于提交处理，不安全、不幂等、默认不缓存。由此带来的表现差异：GET 可以被收藏、预取、自动重试，参数一般放 URL，受浏览器和服务器的长度限制；POST 参数放请求体，刷新时浏览器会提示重复提交。', f: [
        { q: 'GET 可以带请求体吗？', a: '语法上可以，但规范说 GET 的请求体没有定义好的语义，很多代理、CDN、框架会忽略甚至拒绝。Elasticsearch 用 GET 带 body 查询，同时也支持 POST，正是因为这个原因。2026 年 6 月发布的 RFC 10008 定义了 {QUERY} 方法，正好补上「安全、幂等，又能带请求体」的空缺；不过各家网关和框架的支持还需要时间。' },
        { q: '怎么让一个 POST 接口变得可以安全重试？', a: '客户端生成唯一的**幂等键**放进请求头，服务端用唯一索引或 Redis 记录处理过的键和结果，重复请求直接返回第一次的结果。Stripe 的 Idempotency-Key 就是这样。' },
      ] },
      { lv: 3, q: '说说强缓存和协商缓存。', a: '- **强缓存**：由 {Cache-Control: max-age} 或 {Expires} 控制，未过期时直接用本地副本，不发请求，Network 面板显示 from memory / disk cache\n- **协商缓存**：过期后带 {If-None-Match}（ETag）或 {If-Modified-Since} 去问服务器，没变返回 304，变了返回 200 和新内容\n\n先看强缓存，失效了再走协商。', f: [
        { q: 'ETag 和 Last-Modified 都有时听谁的？', a: '以 ETag 为准。ETag 能识别 1 秒内的多次修改，也能避免「重新生成但内容相同」造成的误判；代价是服务器要计算。' },
        { q: '用户反馈发版后还是旧页面，怎么查？', a: '先看 HTML 的缓存头：如果没写 Cache-Control，会被启发式缓存；再看 CDN 是否缓存了 HTML；再看有没有 Service Worker 拦截；最后看资源文件名有没有带哈希。' },
      ] },
      { lv: 3, q: '线上出现 502 和 504，分别怎么排查？', a: '- **502**：网关连不上上游，或上游返回了非法响应。查上游进程是否存活、端口是否监听、是否 OOM 被杀、是否刚好在重启；看 Nginx 错误日志里是 connection refused 还是 prematurely closed\n- **504**：连上了但超时没响应。查慢 SQL、下游接口、线程池是否占满、GC 停顿，对比网关和应用的超时配置', f: [
        { q: '偶发的 502，应用日志里却没有任何请求记录，可能是什么？', a: '典型是**长连接时间差**：应用的 keep-alive 空闲超时比 Nginx 短，应用刚关闭连接，Nginx 恰好复用它发请求，收到 RST。解决办法是让上游的空闲超时大于网关的，并让网关对幂等请求自动重试。' },
        { q: '499 是什么？说明服务有问题吗？', a: 'Nginx 自定义的码，表示客户端在服务器响应之前主动断开。常见原因是客户端超时设得比服务端处理时间短，或用户刷新了页面。大量 499 说明接口变慢了。注意后端此时可能还在继续执行，写操作要当心重复提交。' },
      ] },
      { lv: 2, q: '什么是跨域？怎么解决？', a: '浏览器的同源策略限制脚本读取不同源（协议、主机、端口任一不同）的响应。常用解法：\n\n- **CORS**：服务端返回 {Access-Control-Allow-Origin} 等头，非简单请求先发 OPTIONS 预检\n- **反向代理**：把接口代理到同一个域名下\n- 开发环境用脚手架自带的代理', f: [
        { q: '为什么要有预检请求？', a: '为了保护不了解 CORS 的老服务器。在 CORS 出现之前，浏览器不可能跨站发出 DELETE 或带自定义头的请求，老服务器没有防备。预检先问一声，对方明确同意才真正发送。简单请求不预检，是因为 HTML 表单本来就能发出同样的请求。' },
      ] },
      { lv: 2, q: '301、302、307、308 有什么区别？', a: '301 和 308 是永久重定向，浏览器会缓存，搜索引擎转移权重；302 和 307 是临时的。301 / 302 由于历史原因，浏览器会把 POST 改成 GET；307 / 308 严格保持原方法和请求体。API 重定向应该用 307 / 308。', f: [
        { q: '301 配错了有什么后果？', a: '浏览器会长期缓存 301，之后访问直接本地跳转，根本不再请求服务器，你改了服务端配置用户也收不到。拿不准时先用 302，确认无误再换 301，或给 301 加上短的 Cache-Control。' },
      ] },
      { lv: 1, q: 'HTTP 长连接（keep-alive）和 TCP keepalive 是一回事吗？', a: '不是。HTTP Keep-Alive 是应用层约定：响应完不关连接，继续复用发下一个请求。TCP keepalive 是内核机制：连接空闲很久（Linux 默认 2 小时）后发探测包，检查对方是否还活着，并清理死连接。' },
    ],
    refs: [['RFC 9110：HTTP 语义', 'https://www.rfc-editor.org/rfc/rfc9110'], ['RFC 9111：HTTP 缓存', 'https://www.rfc-editor.org/rfc/rfc9111'], ['RFC 9112：HTTP/1.1', 'https://www.rfc-editor.org/rfc/rfc9112'], ['RFC 10008：QUERY 方法', 'https://www.rfc-editor.org/rfc/rfc10008'], ['MDN：跨源资源共享', 'https://developer.mozilla.org/zh-CN/docs/Web/HTTP/Guides/CORS']],
  });

  /* ---------- 报文解剖 ---------- */
  const REQ = [
    ['POST /api/orders?src=app HTTP/1.1', 'blue', '请求行', '方法、目标、版本，用空格隔开。目标只有路径和查询串，==不含域名和 # 片段==。经过正向代理时才会写完整 URL。'],
    ['Host: shop.example.com', 'ink', 'Host', '唯一必须有的请求头。一台服务器上可能有几百个网站，靠它区分；反向代理也用它选择后端。'],
    ['Content-Type: application/json', 'ink', 'Content-Type', '正文是什么格式。表单默认是 {application/x-www-form-urlencoded}，上传文件用 {multipart/form-data}。写成 JSON 后，跨域时就会触发预检。'],
    ['Content-Length: 25', 'ink', 'Content-Length', '正文的**字节数**，不是字符数。写小了对方会截断，写大了对方会一直等。中文按 UTF-8 一个字 3 字节。'],
    ['Accept-Encoding: gzip, br, zstd', 'ink', 'Accept-Encoding', '我能解压哪些算法。文本压缩后通常只剩 20% 到 30%；图片和视频本来就压缩过，不要再压。'],
    ['Authorization: Bearer eyJhbGci…', 'purple', 'Authorization', '身份凭证。Bearer 的意思是「持有者」：谁拿着这个令牌谁就有权限，所以必须走 HTTPS。'],
    ['Cookie: sid=8f3a…', 'purple', 'Cookie', '浏览器自动带上所有匹配域名和路径的 Cookie。只有名字和值，看不到 HttpOnly 这些属性。'],
    ['Connection: keep-alive', 'ink', 'Connection', 'HTTP/1.1 默认就是长连接，写 {close} 表示用完就关。HTTP/2 里==禁止出现==这个头。'],
    ['', 'gray', '空行', '头部结束的标志，即连续的 {\\r\\n\\r\\n}。慢速攻击 Slowloris 就是一直不发这个空行，占住服务器的连接。'],
    ['{"sku": 1001, "count": 2}', 'green', '请求体', '真正的业务数据，共 25 字节，和 Content-Length 对得上。'],
  ], RES = [
    ['HTTP/1.1 201 Created', 'orange', '状态行', '版本、状态码、原因短语。原因短语只给人看，HTTP/2 起已经取消。创建成功用 201 比 200 更准确。'],
    ['Date: Tue, 29 Dec 2026 08:00:00 GMT', 'ink', 'Date', '服务器生成响应的时间，一律用 GMT。浏览器用它和 max-age 计算缓存年龄。'],
    ['Content-Type: application/json; charset=utf-8', 'ink', 'Content-Type', '浏览器按这个解析。写错会导致页面变成下载，或者中文乱码。配合 {X-Content-Type-Options: nosniff} 禁止浏览器自作主张地猜类型。'],
    ['Transfer-Encoding: chunked', 'ink', 'Transfer-Encoding', '边生成边发，事先不知道总长度。每块前面写十六进制长度，最后以 0 结尾。大模型的流式输出在 HTTP/1.1 上就是这样发的。'],
    ['Content-Encoding: br', 'ink', 'Content-Encoding', '正文用 Brotli 压缩过。中间的 CDN 要配合 {Vary: Accept-Encoding}，避免把压缩版给了不支持的客户端。'],
    ['Location: /api/orders/9527', 'ink', 'Location', '配合 201 指出新资源的地址，配合 3xx 指出跳转目标。'],
    ['Set-Cookie: sid=8f3a…; HttpOnly; Secure; SameSite=Lax', 'purple', 'Set-Cookie', '让浏览器存下 Cookie。一个响应可以有多行，每行一个。'],
    ['Cache-Control: no-store', 'ink', 'Cache-Control', '订单是私密数据，不允许任何人缓存。'],
    ['Strict-Transport-Security: max-age=31536000', 'ink', 'HSTS', '一年之内访问这个域名必须用 HTTPS，浏览器会在本地把 http 改成 https。'],
    ['', 'gray', '空行', '响应头结束，后面是正文。'],
    ['{"id": 9527, "status": "CREATED"}', 'green', '响应体', '浏览器先解分块，再解压缩，最后按 Content-Type 解析。'],
  ];
  CS.demo('http-anatomy', {
    type: 'widget', title: 'HTTP/1.1 报文解剖',
    mount(root) {
      const out = el('div.w-out', { 'aria-live': 'polite' }), all = [];
      const show = (r, b) => { all.forEach(x => x.setAttribute('aria-pressed', String(x === b))); out.innerHTML = '<p><b>' + r[2] + '</b></p><p>' + inline(r[3]) + '</p>'; };
      const col = (t, L) => el('div.w-msg', el('h4', t), L.map(r => { const b = el('button.t-' + r[1], { type: 'button', onclick: () => show(r, b), onmouseenter: () => show(r, b), onfocus: () => show(r, b) }, r[0] || '（空行）'); all.push(b); return b; }));
      root.append(el('div.w-two', col('请求：客户端 → 服务器', REQ), col('响应：服务器 → 客户端', RES)), out);
      show(REQ[0], all[0]);
    },
  });

  /* ---------- 状态码 ---------- */
  const ST = {
    '1xx 继续': ['gray', [[100, 'Continue', '客户端先问「我要发个大的，行吗」（{Expect: 100-continue}），服务器同意后再发正文。'], [101, 'Switching Protocols', '协议升级成功。WebSocket 握手就靠它。'], [103, 'Early Hints', '正式响应还没好，先告诉浏览器可以提前加载哪些资源。']]],
    '2xx 成功': ['green', [[200, 'OK', '成功。不要什么都返回 200，再在 JSON 里写错误码：监控、网关和重试机制都会失灵。'], [201, 'Created', '创建成功，配合 {Location} 指出新资源地址。'], [202, 'Accepted', '已接收，还没处理完。异步任务用它，并给出查询进度的地址。'], [204, 'No Content', '成功，但没有正文。常用于 DELETE 和预检响应。'], [206, 'Partial Content', '返回一部分。断点续传、视频拖动进度条、多线程下载都靠 {Range} 请求头和它配合。']]],
    '3xx 转向': ['blue', [[301, 'Moved Permanently', '永久搬家，浏览器会缓存。POST 可能被改成 GET。'], [302, 'Found', '临时跳转，常见于未登录跳登录页。POST 可能被改成 GET。'], [303, 'See Other', '明确要求用 GET 去另一个地址。表单提交后跳转到结果页，避免刷新时重复提交。'], [304, 'Not Modified', '协商缓存命中，没有正文。'], [307, 'Temporary Redirect', '临时跳转，**保持方法和正文不变**。HSTS 的内部跳转也显示为 307。'], [308, 'Permanent Redirect', '永久搬家，保持方法不变。']]],
    '4xx 你的错': ['yellow', [[400, 'Bad Request', '请求格式错误，参数解析不了。'], [401, 'Unauthorized', '名字起错了，其实是**没有认证**：没登录或令牌过期。应当带 {WWW-Authenticate} 头。'], [403, 'Forbidden', '知道你是谁，但你没有权限。换个令牌也没用。'], [404, 'Not Found', '不存在。有时也用来隐藏「存在但你无权看」的资源。'], [405, 'Method Not Allowed', '地址对，方法不对，并用 {Allow} 头列出支持的方法。'], [409, 'Conflict', '和当前状态冲突，比如版本号不匹配、重复创建。'], [413, 'Content Too Large', '请求体太大。上传文件报这个，先查 Nginx 的 {client_max_body_size}，默认只有 1 MB。'], [429, 'Too Many Requests', '被限流。配合 {Retry-After} 告诉客户端多久后再试。'], [499, 'Client Closed Request', '==Nginx 自定义==。客户端等不及先断开了。']]],
    '5xx 我的错': ['red', [[500, 'Internal Server Error', '代码抛了没处理的异常。去看应用日志。'], [502, 'Bad Gateway', '网关收到了上游的无效响应，或者根本连不上上游。'], [503, 'Service Unavailable', '暂时不可用：过载、维护、没有健康的实例。可以带 {Retry-After}。Nginx 限流默认也返回它。'], [504, 'Gateway Timeout', '网关等上游等超时了。']]],
  };
  CS.demo('http-status', {
    type: 'widget', title: '状态码速查：点一个看它什么时候出现',
    mount(root) {
      const out = el('div.w-out', { style: { marginTop: '14px', minHeight: '92px' }, 'aria-live': 'polite' }), all = [];
      const show = (c, tone, b) => { all.forEach(x => x.setAttribute('aria-pressed', String(x === b))); out.innerHTML = '<p><b>' + c[0] + ' ' + c[1] + '</b></p><p>' + inline(c[2]) + '</p>'; };
      for (const g in ST) {
        const [tone, L] = ST[g];
        root.append(el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px 14px', alignItems: 'center', marginBottom: '9px' } }, el('b', { style: { width: '86px', fontSize: '14px' } }, g), el('div.w-chips', L.map(c => { const b = el('button.t-' + tone, { type: 'button', onclick: () => show(c, tone, b) }, String(c[0])); all.push(b); b._c = c; b._t = tone; return b; }))));
      }
      root.append(out);
      const f = all.find(b => b._c[0] === 502); show(f._c, f._t, f);
    },
  });

  /* ---------- 502 / 504 / 503 / 499 ---------- */
  CS.demo('gateway-err', {
    title: '请求停在了哪里', size: [920, 380],
    options: [{ key: 'm', label: '状态码', choices: [['502', '502'], ['504', '504'], ['503', '503'], ['499', '499']] }],
    intro: '链路：客户端 → Nginx → 应用 → 数据库。每种状态码对应一个不同的断点。',
    setup(s, o) {
      s.n.c = s.host(90, 130, 'browser', { label: '客户端', sub: o.m === '499' ? '超时 3 秒' : '', tone: 'blue', k: 1.3 });
      s.n.g = s.host(340, 130, 'gateway', { label: 'Nginx', sub: o.m === '504' ? 'read_timeout 60s' : '', tone: 'purple', k: 1.3 });
      s.n.a = s.host(600, 130, 'service', { label: '应用', sub: ':8080', tone: 'orange', k: 1.3 });
      s.n.d = s.host(830, 130, 'db', { label: 'MySQL', tone: 'gray', k: 1.3 });
      s.link(s.n.c, s.n.g); s.link(s.n.g, s.n.a); s.link(s.n.a, s.n.d);
      s.panel(40, 246, 840, 112, 'Nginx 日志 / 该去查什么');
      s.n.log = s.text(60, 290, '', { size: 13.5, mono: true, anchor: 'start' }); s.n.log2 = s.text(60, 326, '', { size: 14, anchor: 'start', cls: 'mut' });
      s.n.clk = s.text(o.m === '499' ? 90 : 340, 46, '', { size: 16, weight: 700, tone: 'red' });
    },
    steps: o => ({
      502: [
        { t: '应用进程已经不在了', d: '可能是 OOM 被系统杀掉、启动失败、正在发布重启，或者 Nginx 配错了端口。', async run(s) { s.n.a.tone('gray'); s.n.a.sub('进程已退出'); await s.n.a.dim(0.45); } },
        { t: 'Nginx 去连，立刻被拒绝', d: '端口没人监听，内核直接回 RST，所以 502 通常==返回得非常快==，几毫秒就出来了。', async run(s) { await s.fly(s.n.c, s.n.g, { label: 'GET /orders', tone: 'blue', ms: 700 }); await s.fly(s.n.g, [560, 130], { label: 'SYN', tone: 'purple', ms: 500 }); await s.fly([560, 130], s.n.g, { label: 'RST', tone: 'red', ms: 500 }); s.n.log.label('connect() failed (111: Connection refused) while connecting to upstream'); } },
        { t: '返回 502 Bad Gateway', d: '另一种常见情况是连上了，但应用处理到一半崩溃或主动关了连接，日志是 {upstream prematurely closed connection}。', async run(s) { await s.fly(s.n.g, s.n.c, { label: '502', tone: 'red', ms: 700 }); s.n.log2.label('查：进程是否存活、端口、OOM 记录（dmesg）、发布时间、上游 keep-alive 空闲超时是否短于网关'); } },
      ],
      504: [
        { t: '应用活着，但卡住了', d: '应用收到请求后去查一条没有索引的慢 SQL，或者在等一个更慢的下游接口。', async run(s) { await s.fly(s.n.c, s.n.g, { label: 'GET /orders', tone: 'blue', ms: 600 }); await s.fly(s.n.g, s.n.a, { label: 'GET /orders', tone: 'purple', ms: 600 }); await s.fly(s.n.a, s.n.d, { label: '慢 SQL', tone: 'orange', ms: 600 }); s.n.d.tone('red'); s.n.d.shake(); } },
        { t: 'Nginx 等到超时', d: '默认 {proxy_read_timeout} 是 60 秒。所以 504 的特征是==响应时间恰好等于超时配置==，看到一批请求整齐地耗时 60.0 秒就能确认。', async run(s) { await s.tween(1800, t => s.n.clk.label('已等待 ' + Math.round(t * 60) + ' 秒'), CS.EASE.lin); s.n.log.label('upstream timed out (110: Connection timed out) while reading response header'); } },
        { t: '返回 504，但应用还在跑', d: '客户端已经收到错误，**应用和数据库却还在继续执行**。用户再点一次，就又多一条慢 SQL，雪上加霜。所以各层超时要逐层递减，并把取消信号传下去。', async run(s) { await s.fly(s.n.g, s.n.c, { label: '504', tone: 'red', ms: 700 }); s.n.a.sub('仍在执行…'); s.n.log2.label('查：慢查询日志、下游耗时、线程池和连接池是否占满、GC 停顿、死锁'); } },
      ],
      503: [
        { t: '流量超过了处理能力', d: '突发请求涌进来。', async run(s) { for (let i = 0; i < 4; i++) { s.fly(s.n.c, s.n.g, { label: 'GET', tone: 'blue', ms: 700, off: (i % 2) * 20 - 10 }); await s.wait(160); } await s.wait(600); } },
        { t: '主动拒绝，而不是硬扛', d: '限流器、熔断器或健康检查发现没有可用实例，立刻返回 503。它表达的是「==我知道自己现在不行，你稍后再来==」，是一种有意识的自我保护。', async run(s) { s.n.g.tone('yellow'); s.n.log.label('limiting requests, excess: 20.480 by zone "api"'); for (let i = 0; i < 3; i++) await s.fly(s.n.g, s.n.c, { label: '503', tone: 'red', ms: 420, off: i * 10 - 10 }); } },
        { t: '客户端应该退避重试', d: '带上 {Retry-After} 告诉对方多久后再来。客户端用==指数退避加随机抖动==，否则大家同时重试又会把服务打垮。限流场景用 429 语义更准确。', async run(s) { await s.fly(s.n.c, s.n.g, { label: '稍后重试', tone: 'blue', ms: 900 }); s.n.g.tone('purple'); s.n.log2.label('查：QPS 是否突增、限流阈值、健康检查、K8s 里 Service 是否有就绪的 Pod'); } },
      ],
      499: [
        { t: '请求正常进入，应用正在处理', d: '这个接口平时要 5 秒，但客户端的超时只有 3 秒。', async run(s) { await s.fly(s.n.c, s.n.g, { label: 'POST /pay', tone: 'blue', ms: 600 }); await s.fly(s.n.g, s.n.a, { label: 'POST /pay', tone: 'purple', ms: 600 }); await s.fly(s.n.a, s.n.d, { label: '写入', tone: 'orange', ms: 600 }); } },
        { t: '3 秒到了，客户端主动断开', d: '客户端发 FIN 关闭连接。Nginx 发现下游没人了，在日志里记一笔 499。这个码==不会发给任何人==，因为对方已经走了。', async run(s) { await s.tween(1000, t => s.n.clk.label((t * 3).toFixed(1) + ' 秒'), CS.EASE.lin); await s.fly(s.n.c, s.n.g, { label: 'FIN', tone: 'red', ms: 600 }); s.n.log.label('"POST /pay HTTP/1.1" 499 0 request_time=3.001 upstream_response_time=3.000'); } },
        { t: '危险：后端可能已经执行成功', d: '用户看到「支付失败」，实际钱已经扣了，再点一次就扣两次。所以**写接口必须幂等**，客户端超时后应该先查询结果，而不是直接重试。', async run(s) { await s.fly(s.n.d, s.n.a, { label: '写入成功', tone: 'green', ms: 700 }); s.n.a.sub('已扣款'); s.check(660, 90); s.n.log2.label('查：接口耗时分布、客户端超时设置；写接口确认有幂等键'); } },
      ],
    }[o.m]),
  });

  /* ---------- 缓存 ---------- */
  CS.demo('http-cache', {
    title: '强缓存与协商缓存：同一个文件的一生', size: [920, 350],
    intro: '浏览器先后五次用到 style.css，看哪几次真的发了请求。',
    setup(s) {
      s.n.b = s.host(150, 130, 'browser', { label: '浏览器', tone: 'blue', k: 1.4 }); s.n.v = s.host(770, 130, 'server', { label: '服务器', tone: 'orange', k: 1.4 });
      s.link(s.n.b, s.n.v, { dash: true });
      s.n.clk = s.text(460, 34, '第 0 秒', { size: 20, weight: 700 });
      s.d.t = s.table(40, 250, { title: '浏览器缓存', cols: [{ w: 110, t: '文件' }, { w: 100, t: 'ETag' }, { w: 190, t: '新鲜期' }], min: 1 });
      s.d.f = s.table(610, 250, { title: '服务器上的文件', cols: [{ w: 130, t: '文件' }, { w: 120, t: 'ETag' }], min: 1 });
      s.d.fr = s.d.f.add(['style.css', '"v1"'], { anim: false });
      s.n.r = s.text(460, 236, '', { size: 16, weight: 700 });
      s.say = async (t, tone) => { s.n.r.label(t).tone(tone); if (!s.instant) await s.n.r.pop(); };
      s.goto = (a, b) => s.tween(700, t => s.n.clk.label('第 ' + Math.round(a + (b - a) * t) + ' 秒'));
    },
    steps: [
      { t: '第 0 秒：第一次访问，什么都没有', d: '服务器返回完整内容，并附上两样东西：{Cache-Control: max-age=60}（60 秒内别来问我）和 {ETag: "v1"}（内容的指纹）。', async run(s) { await s.fly(s.n.b, s.n.v, { label: 'GET style.css', tone: 'blue' }); await s.fly(s.n.v, s.n.b, { label: '200 + 80 KB', tone: 'orange', ms: 1000 }); s.d.r = s.d.t.add(['style.css', '"v1"', '0 – 60 秒'], { tone: 'green' }); await s.say('200，下载 80 KB', 'orange'); } },
      { t: '第 20 秒：强缓存命中，不发请求', d: '还在新鲜期内，直接用本地副本。==服务器完全不知道==有这次访问。Network 面板里显示 {200 (from disk cache)}，耗时几毫秒。', async run(s) { await s.goto(0, 20); if (!s.instant) { s.n.b.pulse(2, 1.1); await s.d.r.to({ x: 6 }, 100); await s.d.r.to({ x: 0 }, 100); } await s.say('0 个 RTT，0 字节', 'green'); } },
      { t: '第 80 秒：过期了，带着指纹去问', d: '过期不等于没用。浏览器发送 {If-None-Match: "v1"}，意思是「我手里是 v1，还能用吗？」', async run(s) { await s.goto(20, 80); s.d.r.tone('yellow'); s.d.r.put(2, '已过期，待验证'); await s.fly(s.n.b, s.n.v, { label: 'GET + If-None-Match: "v1"', tone: 'blue', ms: 1100 }); } },
      { t: '没变化：304，不带正文', d: '服务器比对指纹相同，只回一个几百字节的头。浏览器**继续用旧文件并重新计时 60 秒**。省了 80 KB，但还是花了 1 个 RTT。', async run(s) { await s.fly(s.n.v, s.n.b, { label: '304', tone: 'green' }); s.d.r.put(2, '80 – 140 秒').tone('green'); await s.say('304，约 0.3 KB', 'green'); } },
      { t: '第 100 秒：服务器更新了文件', d: '内容改成 v2。可是浏览器手里的 v1 还在新鲜期，这期间访问看到的仍是**旧文件**。这就是强缓存的代价：==发出去的 max-age 收不回来==。', async run(s) { await s.goto(80, 100); s.d.fr.put(1, '"v2"').tone('yellow'); if (!s.instant) await s.n.v.pulse(1); await s.say('浏览器仍在用 v1', 'red'); } },
      { t: '第 150 秒：再次验证，指纹对不上', d: '服务器发现 v1 ≠ v2，返回 200 和新内容。缓存被替换。', async run(s) { await s.goto(100, 150); s.d.r.tone('yellow'); s.d.r.put(2, '已过期，待验证'); await s.fly(s.n.b, s.n.v, { label: 'If-None-Match: "v1"', tone: 'blue' }); await s.fly(s.n.v, s.n.b, { label: '200 + 新内容', tone: 'orange', ms: 1000 }); s.d.r.put(1, '"v2"').put(2, '150 – 210 秒').tone('green'); await s.say('200，下载 82 KB', 'orange'); } },
      { t: '怎样既快又不会用到旧文件', d: '给文件名带上内容哈希，比如 {style.v2hash.css}。内容变了，文件名就变了，对浏览器来说是一个全新的文件。于是可以放心缓存一年，只让 HTML 每次验证。', async run(s) { s.d.r.put(0, 'style.9f2.css').put(2, '一年，immutable'); await s.say('文件名带哈希 = 永久强缓存 + 即时更新', 'green'); } },
    ],
  });

  /* ---------- CORS ---------- */
  CS.demo('cors', {
    title: '跨域请求：浏览器在中间把关', size: o => [920, { simple: 376, pre: 440, deny: 344 }[o.m]],
    options: [{ key: 'm', label: '情况', choices: [['simple', '简单请求被拦'], ['pre', '预检通过'], ['deny', '预检不通过']] }],
    intro: '页面来自 https://shop.com，脚本要访问 https://api.pay.com。',
    setup(s, o) {
      s.d.q = s.seq([{ id: 'j', x: 120, label: '页面脚本', side: -1, tone: 'blue', w: 100 }, { id: 'b', x: 420, label: '浏览器', side: -1, tone: 'purple', w: 90 }, { id: 'v', x: 800, label: 'api.pay.com', side: 1, tone: 'orange', w: 120 }], { top: 30, slope: 20, gap: 34 });
    },
    steps: o => ({
      simple: [
        { t: '脚本发起一个简单请求', d: '方法是 GET，没有自定义头，属于简单请求。浏览器==不预检，直接发==，只是自动加上 {Origin} 头说明自己从哪来。', async run(s) { const q = s.d.q; await q.msg('j', 'b', 'fetch(GET)', { tone: 'blue', pk: 'fetch' }); await q.msg('b', 'v', 'GET /balance', { sub: 'Origin: https://shop.com', tone: 'blue', pk: 'GET' }); } },
        { t: '服务器照常处理并返回', d: '服务器**已经执行了**这个请求，返回 200 和数据，但没有带 {Access-Control-Allow-Origin}。', async run(s) { const q = s.d.q; q.note('v', '已执行', { tone: 'orange', dy: 0, side: -1 }); await q.adv(26); await q.msg('v', 'b', '200 OK', { sub: '没有 CORS 响应头', tone: 'orange', pk: '200' }); } },
        { t: '浏览器扣下响应，不给脚本看', d: '脚本只得到一个笼统的网络错误，连状态码都看不到。==请求到了，响应也回来了，是浏览器不让读==。所以 CORS 保护的是数据不被读走，拦不住写操作的副作用。', async run(s) { const q = s.d.q; await q.msg('b', 'j', 'TypeError: Failed to fetch', { tone: 'red', lost: 0.7, pk: '200' }); q.note('b', '缺少 Allow-Origin，\n拦截', { tone: 'red', side: 1, dy: 0 }); await q.adv(40); } },
      ],
      pre: [
        { t: '脚本要发 JSON 的 PUT 请求', d: '方法和 Content-Type 都超出了简单请求的范围。浏览器先把它**扣在手里**。', async run(s) { await s.d.q.msg('j', 'b', 'fetch(PUT, JSON)', { tone: 'blue', pk: 'fetch' }); } },
        { t: '先发 OPTIONS 预检', d: '问服务器三件事：允许这个来源吗？允许 PUT 吗？允许带 {content-type} 头吗？预检==不带 Cookie，也不带正文==。', async run(s) { await s.d.q.msg('b', 'v', 'OPTIONS /order', { sub: 'Request-Method: PUT', tone: 'purple', pk: 'OPTIONS' }); } },
        { t: '服务器明确同意', d: '返回允许的来源、方法、头，以及 {Max-Age: 7200}：2 小时内同样的请求不用再问。', async run(s) { await s.d.q.msg('v', 'b', '204', { sub: 'Allow-Origin / Methods / Headers', tone: 'green', pk: '204' }); } },
        { t: '真正的请求这才发出', d: '响应里也必须带 {Access-Control-Allow-Origin}，否则脚本还是读不到。多了一次往返，所以要设好 Max-Age。', async run(s) { const q = s.d.q; await q.msg('b', 'v', 'PUT /order', { sub: 'Origin: https://shop.com', tone: 'blue', pk: 'PUT' }); await q.msg('v', 'b', '200 OK', { sub: 'Allow-Origin: https://shop.com', tone: 'green', pk: '200' }); await q.msg('b', 'j', '响应数据', { tone: 'green', pk: '200' }); } },
      ],
      deny: [
        { t: '脚本想发 DELETE', d: '恶意网站的脚本想删掉你的数据。', async run(s) { await s.d.q.msg('j', 'b', 'fetch(DELETE)', { tone: 'blue', pk: 'fetch' }); } },
        { t: '预检：可以吗？', d: 'DELETE 从来就不是简单请求，必须先问。', async run(s) { await s.d.q.msg('b', 'v', 'OPTIONS /order/1', { sub: 'Request-Method: DELETE', tone: 'purple', pk: 'OPTIONS' }); } },
        { t: '服务器没有同意', d: '一台不懂 CORS 的老服务器会返回 404 或 405，同样算不同意。', async run(s) { await s.d.q.msg('v', 'b', '403', { sub: '没有 Allow-Origin', tone: 'red', pk: '403' }); } },
        { t: 'DELETE 根本没有发出去', d: '这正是预检存在的意义：==在造成副作用之前先拦住==。对比简单请求那种情况，差别就在这里。', async run(s) { const q = s.d.q; await q.msg('b', 'j', '跨域错误', { tone: 'red', pk: '错误' }); q.note('v', 'DELETE 从未到达', { tone: 'green', side: -1, dy: 0 }); await q.adv(30); } },
      ],
    }[o.m]),
  });
})();
