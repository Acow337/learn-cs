(() => {
  const CS = window.CS, { el, inline } = CS;

  CS.chapter({
    id: 'realtime', line: 'N', no: 15, freq: 2,
    name: 'WebSocket、SSE 与轮询', short: 'WebSocket/SSE', en: 'Real-time Delivery', kw: '长轮询 短轮询 推送 心跳 断线重连 流式输出 text/event-stream Upgrade 掩码 长连接网关 IM',
    sum: '服务器有新消息时，怎么主动告诉浏览器。',
    lead: 'HTTP 的规矩是客户端不问、服务器不答。聊天、行情、协同编辑、大模型逐字输出都需要反过来。四种方案的区别，在于==谁来等、连接留多久、能不能双向说话==。',
    tldr: [
      '**短轮询**：定时问，简单但浪费，延迟取决于间隔。',
      '**长轮询**：服务器先不答，有消息或超时才返回，客户端立刻再问。',
      '**SSE**：一个不结束的 HTTP 响应，==服务器单向推送文本==，自带断线重连。大模型流式输出用的就是它。',
      '**WebSocket**：用 HTTP 握手后**升级**成全双工协议，帧头最小只有 2 字节。',
      '选型：只需服务器推 → SSE；双向且频繁 → WebSocket；更新很少或兼容性要求高 → 轮询。',
      '长连接必须有**心跳**：防止 NAT、代理回收空闲连接，并及时发现对方已死。',
      '多台服务器时，连接在谁那里只有它自己知道，需要**路由表或发布订阅**来转发消息。',
      '经过 Nginx 时：WebSocket 要转发 {Upgrade} 头，SSE 要关掉 {proxy_buffering}。',
    ],
    body: String.raw`
## 四种方案同场竞技

服务器每产生一条消息，四条泳道会各自用自己的方式送达。观察请求次数和延迟，拖动轮询间隔体会短轮询的两难。

@demo rt-lanes

| | 短轮询 | 长轮询 | SSE | WebSocket |
|---|---|---|---|---|
| 方向 | 客户端拉 | 客户端拉（服务器憋着） | 服务器 → 客户端 | **双向** |
| 底层 | 普通 HTTP | 普通 HTTP | 一个长 HTTP 响应 | 独立协议，借 HTTP 握手 |
| 延迟 | 平均半个间隔 | 低 | 低 | 低 |
| 每条消息的额外开销 | 完整 HTTP 头 | 完整 HTTP 头 | 几个字节 | 2 到 14 字节 |
| 数据格式 | 任意 | 任意 | UTF-8 文本 | 文本或二进制 |
| 自动重连 | – | 自己写 | **浏览器内置** | 自己写 |
| 典型场景 | 后台任务进度 | 早期 IM、配置中心 | 通知、行情、**大模型输出** | 聊天、游戏、协同编辑 |

配置中心 Apollo 至今还在用长轮询：配置变化很少，几十秒挂起一次开销很低，又不需要维护复杂的双向通道。Nacos 1.x 也是长轮询，2.x 换成了 gRPC 长连接推送。

## WebSocket 是怎么升级上去的

@demo ws-upgrade

~~~http 握手请求与响应
GET /chat HTTP/1.1
Host: example.com
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==
Sec-WebSocket-Version: 13

HTTP/1.1 101 Switching Protocols
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=
~~~

{Accept} 的算法是 {base64(sha1(Key + 固定 GUID))}。它==不是为了安全==，只是证明对方真的懂 WebSocket 协议，而不是一台糊里糊涂返回 200 的普通服务器或缓存。

### 帧结构

@fields ws-frame

:::why 客户端发的数据为什么必须掩码
掩码的密钥就写在帧里，毫无保密作用。它防的是**缓存投毒**：恶意网页可以构造一段看起来像 HTTP 响应的字节，让中间的老旧代理误以为是真的 HTTP 响应并缓存起来，坑害其他用户。每帧用随机密钥异或之后，攻击者就无法控制线路上实际出现的字节。服务器发给客户端的帧则规定==不能==掩码。
:::

## SSE：大模型为什么一个字一个字往外蹦

SSE 就是一个 {Content-Type: text/event-stream}、迟迟不结束的响应，每条消息以空行分隔：

~~~text
id: 42
event: token
data: {"delta": "你好"}

: 这行以冒号开头，是注释，常用作心跳

~~~

动手看看：左边是网络上真实传输的字节，右边是用户看到的效果。把「代理缓冲」打开，体会一下最常见的线上故障。

@demo sse-stream

- 断线后浏览器自动重连，并带上 {Last-Event-ID: 42}，服务器可以从断点续传。
- 浏览器原生的 {EventSource} ==只支持 GET，也不能自定义请求头==。大模型接口需要 POST 一大段对话，所以实际都是用 {fetch} 读取响应流，自己解析这个格式。
- HTTP/1.1 下每个域名只有 6 条连接，开 6 个标签页的 SSE 就占满了。用 HTTP/2 可以避免。

~~~nginx 反向代理配置
location /stream {
  proxy_pass http://app;
  proxy_http_version 1.1;
  proxy_buffering off;          # SSE 必须关，否则攒够一块才吐出来
  proxy_read_timeout 1h;        # 默认 60 秒没数据就断开
}
location /ws {
  proxy_pass http://app;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;     # 逐跳头，默认不会转发
  proxy_set_header Connection "upgrade";
  proxy_read_timeout 1h;
}
~~~

## 上线后才会遇到的问题

### 心跳

连接空闲时，NAT 映射几十秒到几分钟就会过期，双方却都不知道。所以要定期发 Ping / Pong，间隔一般 20 到 30 秒，==连续两三次收不到回应就主动断开重连==。TCP 自带的 keepalive 默认 2 小时，太迟钝，而且只能证明内核活着，证明不了应用没卡死。

### 断线重连与消息不丢

- 重连用**指数退避加随机抖动**，否则服务器重启时几十万客户端同时涌来，瞬间又被打垮。
- 每条消息带递增序号，客户端记住最后收到的序号，重连后请求「从 N 之后补发」。
- 至少一次投递加客户端去重，是最实际的组合。

### 多台服务器怎么找到对方

@demo ws-cluster
`,
    myths: [
      { s: 'WebSocket 是基于 HTTP 的，每条消息仍然要带 HTTP 头。', v: false, w: '只有握手那一次用 HTTP。升级之后就是独立的协议，帧头最小 2 字节，和 HTTP 再无关系。' },
      { s: 'SSE 是淘汰的技术，应该一律用 WebSocket。', v: false, w: '只需要服务器推送时，SSE 更简单：走普通 HTTP，天然兼容鉴权、压缩、负载均衡和 HTTP/2，自带重连。大模型 API 基本都选它。' },
      { s: 'WebSocket 不受同源策略限制。', v: true, w: '浏览器允许脚本向任何域名发起 WebSocket，并且会自动带上 Cookie。所以服务器==必须自己校验 Origin 头或使用令牌==，否则会遭到跨站 WebSocket 劫持。' },
    ],
    qa: [
      { lv: 3, q: 'WebSocket 和 HTTP 有什么区别？', a: '- HTTP 是请求响应模式，由客户端发起；WebSocket 是**全双工**，双方随时可以发\n- HTTP 每次请求带完整头部；WebSocket 握手后只有很小的帧头\n- HTTP 无状态；WebSocket 是有状态的长连接，服务器要为每条连接保存上下文\n- WebSocket 借用 HTTP 的 80/443 端口和一次 {Upgrade} 握手，便于穿过防火墙', f: [
        { q: 'WebSocket 能跑在 HTTP/2 上吗？', a: '可以，RFC 8441 定义了用扩展的 CONNECT 方法在一条 HTTP/2 流上承载 WebSocket，这样不用另开 TCP 连接。HTTP/3 也有对应的 RFC 9220。支持程度取决于浏览器和代理。' },
        { q: '怎么给 WebSocket 做鉴权？', a: '浏览器的 API 不能自定义请求头。常见做法：握手时靠 Cookie 并校验 Origin；或先用普通接口换一个**短期一次性票据**，放在 URL 参数里；或连上后第一条消息发令牌，规定时间内没通过就断开。' },
      ] },
      { lv: 3, q: 'SSE 和 WebSocket 怎么选？', a: '看是否需要客户端频繁上行。通知、行情、日志、大模型输出是单向的，选 SSE：基于 HTTP，实现简单，自动重连。聊天、游戏、协同编辑需要低延迟双向通信，选 WebSocket。传二进制也要用 WebSocket。', f: [
        { q: '为什么大模型的流式接口几乎都用 SSE？', a: '一次提问对应一段单向输出，正好是请求响应模型的延伸；用 POST 携带上下文，沿用现有的鉴权、限流、网关和日志；连接用完就结束，服务端无状态，水平扩展容易。用 WebSocket 反而要自己管理会话、重连和负载均衡。' },
        { q: '用户点了停止生成，后端怎么知道？', a: '前端中止 fetch，TCP 连接关闭（或 HTTP/2 流被重置），后端写数据时会出错，或框架给出取消信号。要把取消**传递下去**，停止调用模型，否则会继续消耗算力和费用。' },
      ] },
      { lv: 2, q: '长连接服务怎么设计心跳和重连？', a: '客户端每 20 到 30 秒发 Ping，服务端回 Pong，连续 2 到 3 次超时判定断开。重连采用指数退避加随机抖动，设置上限。重连后携带最后收到的消息序号，请求补发遗漏的部分，客户端按序号去重。', f: [
        { q: '移动端心跳太频繁会怎样？', a: '每次唤醒无线模块都很耗电。可以做**智能心跳**：从较短间隔开始逐步拉长，探测出当前网络 NAT 的超时时间，取一个略小的值。App 在后台时改用系统推送（APNs、厂商通道），不维持自己的长连接。' },
      ] },
      { lv: 2, q: '单台服务器能支撑多少 WebSocket 连接？瓶颈在哪？', a: '空闲连接主要吃**内存**和**文件描述符**。每条连接内核收发缓冲加应用对象约十几到几十 KB，几十万条是可行的。瓶颈通常在：文件描述符上限（{ulimit -n}、{fs.file-max}）、内存、广播时的 CPU 和带宽，以及==重启时的重连风暴==。', f: [
        { q: '端口只有 65535 个，怎么能支撑几十万连接？', a: '端口限制的是**客户端**一侧。服务器所有连接共用同一个监听端口，靠四元组区分，客户端 IP 和端口不同就是不同的连接。只有当前面有代理时，代理到后端的连接才会受到源端口数量限制。' },
      ] },
    ],
    refs: [['RFC 6455：WebSocket 协议', 'https://www.rfc-editor.org/rfc/rfc6455'], ['WHATWG：Server-sent events', 'https://html.spec.whatwg.org/multipage/server-sent-events.html'], ['RFC 8441：在 HTTP/2 上启动 WebSocket', 'https://www.rfc-editor.org/rfc/rfc8441']],
  });

  CS.field('ws-frame', {
    title: 'WebSocket 帧',
    rows: [
      { n: 'FIN', b: 1, h: 58, tone: 'yellow', d: '是不是这条消息的最后一帧。大消息可以拆成多帧发送。' },
      { n: 'RSV', b: 3, d: '保留给扩展用。最常见的是消息压缩扩展 permessage-deflate，占用第一位。' },
      { n: 'opcode', b: 4, tone: 'blue', d: '{0x1} 文本，{0x2} 二进制，{0x8} 关闭，{0x9} Ping，{0xA} Pong，{0x0} 延续帧。' },
      { n: 'MASK', b: 1, tone: 'purple', d: '是否掩码。客户端 → 服务器必须是 1，反方向必须是 0，违反就断开连接。' },
      { n: '长度', b: 7, tone: 'orange', d: '0 到 125：就是实际长度。126：后面 2 字节是长度。127：后面 8 字节是长度。小消息只用 7 位，所以帧头最小 2 字节。' },
      { n: '扩展长度（0 / 16 / 64 位）', b: 16, tone: 'orange', d: '只有长度字段为 126 或 127 时才出现。' },
      { n: '掩码密钥（0 或 32 位）', b: 32, tone: 'purple', d: '每帧随机生成。负载第 i 个字节与密钥第 i mod 4 个字节做异或。' },
      { n: '负载数据', b: 32, h: 54, len: '可变', tone: 'green', d: '应用数据。文本帧必须是合法的 UTF-8。' },
    ],
  });

  /* ---------- 四泳道 ---------- */
  const LN = [['short', '短轮询', 'gray', 62], ['long', '长轮询', 'purple', 162], ['sse', 'SSE', 'green', 262], ['ws', 'WebSocket', 'blue', 362]];
  CS.demo('rt-lanes', {
    type: 'sim', title: '服务器有新消息时，四种方案各自怎么送达', size: [920, 430],
    controls: [
      { type: 'range', key: 'gap', label: '短轮询间隔', min: 1, max: 8, step: 0.5, value: 3, fmt: x => x + ' 秒' },
      { type: 'range', key: 'rate', label: '每分钟消息数', min: 0, max: 60, step: 5, value: 15 },
      { type: 'button', label: '立刻产生一条消息', tone: 'orange', act: s => s.emit() },
      { type: 'button', label: '客户端发一条', tone: 'blue', act: s => s.up() },
    ],
    intro: '黄色圆点是服务器产生的新消息。四条泳道收到的是同一批消息。',
    init(s, v) {
      const d = (s.d = { t: 0, acc: 0, n: 0, L: {} });
      LN.forEach(([k, name, tone, y]) => {
        s.text(20, y - 12, name, { size: 16.5, weight: 700, anchor: 'start', tone }); s.host(170, y, 'browser', { tone: 'blue', k: 1 }); s.host(620, y, 'server', { tone: 'orange', k: 1 });
        const w = s.line(200, y, 592, y, { lw: k === 'ws' ? 14 : k === 'sse' ? 8 : 1.5, dash: k === 'short' || k === 'long', tone: k === 'short' || k === 'long' ? 'gray' : tone }).set({ o: k === 'ws' || k === 'sse' ? 0.2 : 0.7 });
        const o = (d.L[k] = { y, req: 0, bytes: 0, lat: [], q: [], tone, st: s.text(20, y + 12, '', { size: 12.5, anchor: 'start', cls: 'mut' }), r1: s.text(676, y - 11, '', { size: 14, anchor: 'start', weight: 600 }), r2: s.text(676, y + 12, '', { size: 13, anchor: 'start', cls: 'mut' }), t: 0 });
        s.line(20, y + 48, 900, y + 48, { lw: 1 }).set({ o: y > 300 ? 0 : 0.6 });
      });
      const A = y => [200, y], B = y => [592, y], fly = (o, up, label, tone, off = 0) => s.fly(up ? A(o.y) : B(o.y), up ? B(o.y) : A(o.y), { label, tone, ms: 520, size: 12, off, ease: CS.EASE.lin });
      const got = (o, q) => q.forEach(t => o.lat.push(Math.max(0, d.t - t - 0.14))); // 减去包淡出的时间
      const { short: S, long: G, sse: E, ws: W } = d.L;
      s.poll = async () => { S.req++; S.bytes += 800; await fly(S, true, '有新的吗', 'gray', -9); const q = S.q; S.q = []; await fly(S, false, q.length ? q.length + ' 条' : '没有', q.length ? 'yellow' : 'gray', 9); got(S, q); };
      s.hold = async () => { G.req++; G.bytes += 800; G.busy = 1; await fly(G, true, '有就告诉我', 'purple', -9); G.wait = 1; G.wt = 0; };
      s.release = async () => { G.wait = 0; const q = G.q; G.q = []; await fly(G, false, q.length ? q.length + ' 条' : '超时', q.length ? 'yellow' : 'gray', 9); got(G, q); s.hold(); };
      E.req = 1; E.bytes = 800; W.req = 1; W.bytes = 800; fly(E, true, 'GET', 'green'); fly(W, true, 'Upgrade', 'blue'); s.hold();
      s.emit = () => { d.n++; const t = d.t; LN.forEach(([k, , , y]) => { const c = s.group(620, y - 34, { layer: 'front' }).tone('yellow'); CS.S('circle', { r: 6, fill: 'var(--e)' }, c.el); c.pop(200).then(() => c.out(500)); }); S.q.push(t); G.q.push(t); E.bytes += 30; W.bytes += 4; fly(E, false, 'data:', 'yellow').then(() => got(E, [t])); fly(W, false, '帧', 'yellow', -6).then(() => got(W, [t])); };
      s.up = () => { [S, G, E].forEach(o => { o.req++; o.bytes += 800; fly(o, true, '新 POST', 'blue', -9); }); W.bytes += 8; fly(W, true, '帧', 'blue', 6); };
      S.t = 99;
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; d.acc += (dt * v.rate) / 60 * (0.4 + Math.random() * 1.2);
      while (d.acc >= 1) { d.acc--; s.emit(); }
      const { short: S, long: G, sse: E, ws: W } = d.L;
      S.t += dt; if (S.t >= v.gap) { S.t = 0; s.poll(); }
      if (G.wait) { G.wt += dt; if (G.q.length || G.wt > 8) s.release(); }
      S.st.label('下次 ' + Math.max(0, v.gap - S.t).toFixed(1) + ' 秒后'); G.st.label(G.wait ? '服务器挂起中 ' + G.wt.toFixed(0) + ' 秒' : '往返中'); E.st.label('一个响应，持续推送'); W.st.label('双向通道常开');
      LN.forEach(([k]) => { const o = d.L[k], L = o.lat.slice(-20), a = L.length ? L.reduce((x, y) => x + y, 0) / L.length : null; o.r1.label('请求 ' + o.req + ' 次，平均延迟 ' + (a == null ? '–' : a.toFixed(1) + ' 秒')); o.r2.label('协议头开销约 ' + (o.bytes < 1024 ? o.bytes + ' B' : (o.bytes / 1024).toFixed(1) + ' KB')); });
      const m = v.gap <= 1.5 ? '间隔很短，延迟低了，但大部分请求都是空手而归。1 万个在线用户就是每秒近万次无效请求。' : v.gap >= 6 ? '间隔很长，请求少了，可消息要等好几秒才到。==短轮询总要在延迟和浪费之间二选一==。' : '画面里单程是 0.52 秒。SSE 和 WebSocket 的延迟就是单程时间；长轮询接近它；短轮询还要加上平均半个间隔。点「客户端发一条」看上行时的区别。';
      if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- WebSocket 生命周期 ---------- */
  CS.demo('ws-upgrade', {
    title: 'WebSocket 的一生', size: [920, 500],
    intro: 'TCP（以及 TLS）已经连好。',
    setup(s) { s.d.q = s.seq([{ id: 'c', x: 230, label: '浏览器', icon: 'browser', tone: 'blue', side: -1 }, { id: 's', x: 690, label: '服务器', icon: 'server', tone: 'orange', side: 1 }], { slope: 18, gap: 24 }); },
    steps: [
      { t: '看起来是个普通的 GET 请求', d: '多了 {Upgrade: websocket} 和一个随机的 {Sec-WebSocket-Key}。走 80 / 443 端口，防火墙和代理都认得它。', async run(s) { const q = s.d.q; q.state('c', 'HTTP', 'gray'); q.state('s', 'HTTP', 'gray'); await q.adv(22); await q.msg('c', 's', 'GET /chat', { sub: 'Upgrade: websocket', tone: 'blue', pk: 'GET' }); } },
      { t: '101：同意切换协议', d: '服务器用 Key 算出 {Sec-WebSocket-Accept} 返回。从这一刻起，==同一条 TCP 连接上不再跑 HTTP==。', async run(s) { const q = s.d.q; await q.msg('s', 'c', '101 Switching Protocols', { sub: 'Accept: s3pPLM…', tone: 'orange', pk: '101' }); q.state('c', 'WebSocket', 'green'); q.state('s', 'WebSocket', 'green'); await q.adv(24); } },
      { t: '双方随时可以说话', d: '没有请求和响应之分，谁有数据谁就发。一条「你好」连帧头带掩码只有 12 字节。', async run(s) { const q = s.d.q; const a = q.msg('c', 's', '你好', { sub: '6 字节头 + 6 字节数据', tone: 'blue', pk: '你好', gap: 0 }); await a; await q.adv(12); await q.msg('s', 'c', '有人回复你了', { tone: 'orange', pk: '帧', gap: 8 }); await q.msg('s', 'c', '又来一条', { tone: 'orange', pk: '帧' }); } },
      { t: '空闲时靠心跳续命', d: '服务器发 Ping，浏览器自动回 Pong（JavaScript 看不到这个过程）。连续几次没回应就判定连接已死，释放资源。', async run(s) { const q = s.d.q; await q.msg('s', 'c', 'Ping', { tone: 'purple', pk: 'Ping', gap: 6 }); await q.msg('c', 's', 'Pong', { tone: 'purple', pk: 'Pong' }); } },
      { t: '优雅关闭', d: '任何一方发 Close 帧，带上状态码（1000 正常，1001 离开页面），对方回一个 Close，然后才关 TCP。常见的 1006 比较特殊：它==不会出现在帧里==，是本地用来表示「没收到 Close 就断了」。', async run(s) { const q = s.d.q; await q.msg('c', 's', 'Close', { sub: '1000', tone: 'red', pk: 'Close', gap: 6 }); await q.msg('s', 'c', 'Close', { sub: '1000', tone: 'red', pk: 'Close', gap: 8 }); q.state('c', '已关闭', 'gray'); q.state('s', '已关闭', 'gray'); await q.adv(20); } },
    ],
  });

  /* ---------- SSE 流式输出 ---------- */
  const TK = ['三次', '握手', '的目的', '是', '确认', '双方的', '收发', '能力', '都正常', '，', '并', '同步', '初始', '序号', '。'];
  CS.demo('sse-stream', {
    type: 'widget', title: '模拟大模型的流式输出',
    mount(root, api) {
      const v = {}, raw = el('pre', { style: { margin: 0, height: '230px', overflow: 'auto', font: '12.5px/1.65 var(--mono)', whiteSpace: 'pre-wrap' } }), view = el('div', { style: { height: '170px', fontSize: '17px', lineHeight: 1.9 } }), meta = el('div', { style: { fontSize: '13.5px', color: 'var(--ink2)', lineHeight: 1.7 } });
      const panel = el('div.d-panel', { style: { border: 0, padding: '0 0 14px' } });
      let timer = 0;
      const start = () => {
        clearInterval(timer); raw.textContent = ''; view.textContent = ''; const hold = []; let i = 0, t = 0, first = null;
        const put = k => { raw.append('id: ' + k + '\ndata: {"delta":"' + TK[k] + '"}\n\n'); raw.scrollTop = 1e5; if (v.sse !== 'full') view.append(TK[k]); if (first == null) first = t; };
        meta.textContent = '等待第一个字…';
        timer = setInterval(() => {
          t += 0.2;
          if (t > 0.79 && i < TK.length) { if (v.sse === 'full' || v.buf) hold.push(i); else put(i); i++; }
          else if (i >= TK.length) {
            clearInterval(timer);
            if (v.sse === 'full') { raw.textContent = '{"content":"' + TK.join('') + '"}'; view.textContent = TK.join(''); first = t; }
            else { hold.forEach(put); raw.append('data: [DONE]\n\n'); raw.scrollTop = 1e5; }
          }
          meta.innerHTML = inline(first == null ? '已等待 **' + t.toFixed(1) + '** 秒，用户什么都没看到' : '首字延迟 **' + first.toFixed(1) + '** 秒，总耗时 **' + t.toFixed(1) + '** 秒' + (i >= TK.length && (v.buf && v.sse !== 'full') ? '。代码写的是流式，用户感受却和不流式一样：==代理把数据攒在缓冲区里，最后一次性吐出==。' : ''));
        }, 200);
      };
      root.append(panel, el('div.w-two', { style: { marginBottom: 0 } }, el('div.w-out', el('h4', '网络上的字节'), raw), el('div.w-out', el('h4', '用户看到的'), view, meta)));
      api.controls(panel, [{ type: 'seg', key: 'sse', label: '接口', choices: [['sse', '流式 SSE'], ['full', '一次性返回']] }, { type: 'toggle', key: 'buf', label: '代理缓冲开启（proxy_buffering on）', value: false }, { type: 'button', label: '重新提问' }], v, start);
      start();
      return () => clearInterval(timer);
    },
  });

  /* ---------- 多节点推送 ---------- */
  CS.demo('ws-cluster', {
    title: 'A 给 B 发消息，但两人连在不同的服务器上', size: [920, 420],
    intro: '单机时一切简单：所有连接都在同一个进程的内存里。加了第二台机器后，问题来了。',
    setup(s) {
      s.n.a = s.host(90, 110, 'phone', { label: '用户 A', tone: 'blue', k: 1.2 }); s.n.b = s.host(90, 310, 'phone', { label: '用户 B', tone: 'green', k: 1.2 });
      s.n.n1 = s.host(400, 110, 'server', { label: '网关 1', sub: '持有 A 的连接', tone: 'orange', k: 1.25 }); s.n.n2 = s.host(400, 310, 'server', { label: '网关 2', sub: '持有 B 的连接', tone: 'orange', k: 1.25 });
      s.line(122, 110, 368, 110, { lw: 8, tone: 'blue' }).set({ o: 0.25 }); s.line(122, 310, 368, 310, { lw: 8, tone: 'green' }).set({ o: 0.25 });
      s.d.t = s.table(600, 40, { title: 'Redis：用户在哪台网关', cols: [{ w: 130, t: 'user' }, { w: 150, t: 'gateway' }], min: 2 });
      s.n.mq = s.host(740, 262, 'queue', { label: '消息队列 / 发布订阅', tone: 'purple', k: 1.25 });
      s.n.db = s.host(740, 370, 'db', { tone: 'gray', k: 0.9 }); s.text(775, 370, '离线消息库', { size: 13, anchor: 'start', cls: 'mut' });
    },
    steps: [
      { t: '建立连接时登记位置', d: '用户连上网关后，把「谁在哪台机器」写进 Redis，并设置过期时间，靠心跳续期。网关宕机后记录会自动失效。', async run(s) { s.fly(s.n.a, s.n.n1, { label: '连接', tone: 'blue', ms: 600 }); await s.fly(s.n.b, s.n.n2, { label: '连接', tone: 'green', ms: 600 }); s.d.t.add(['A', '网关 1'], { tone: 'blue' }); s.d.t.add(['B', '网关 2'], { tone: 'green' }); await s.wait(300); } },
      { t: 'A 发消息给 B，先落库', d: '网关 1 收到后，先持久化并分配序号，再给 A 回「已发送」。==先存再推==，后面任何一步失败消息都不会丢。', async run(s) { await s.fly(s.n.a, s.n.n1, { label: '给 B：在吗？', tone: 'blue', ms: 900 }); await s.fly(s.n.n1, s.n.db, { label: 'seq=1024', tone: 'gray', ms: 700 }); await s.fly(s.n.n1, s.n.a, { label: '已发送', tone: 'green', ms: 600 }); } },
      { t: '网关 1 本地找不到 B，查路由表', d: 'B 的连接对象在网关 2 的内存里，网关 1 没有。查 Redis 得知 B 在网关 2。', async run(s) { s.n.n1.shake(); await s.fly(s.n.n1, [600, 100], { label: 'B 在哪？', tone: 'purple', ms: 600 }); s.d.t.rows[1].tone('yellow'); await s.fly([600, 100], s.n.n1, { label: '网关 2', tone: 'purple', ms: 600 }); } },
      { t: '通过消息队列转给网关 2', d: '发到网关 2 专属的主题，或者用 Redis 发布订阅广播。前者精确、可靠，适合一对一；后者简单，适合房间广播。', async run(s) { await s.fly(s.n.n1, s.n.mq, { label: '→ 网关 2', tone: 'purple', ms: 700 }); await s.fly(s.n.mq, s.n.n2, { label: '给 B：在吗？', tone: 'purple', ms: 700 }); } },
      { t: '网关 2 从自己的连接里推给 B', d: 'B 收到后回确认，服务端更新「已送达」。如果 B 不在线，就留在离线库里，等他上线后按序号拉取。', async run(s) { await s.fly(s.n.n2, s.n.b, { label: '在吗？', tone: 'green', ms: 800 }); await s.fly(s.n.b, s.n.n2, { label: 'ACK 1024', tone: 'green', ms: 600 }); s.check(140, 262); } },
    ],
  });
})();
