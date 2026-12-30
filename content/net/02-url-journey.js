(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'url-journey', line: 'N', no: 2, freq: 3,
    name: '从输入 URL 到页面展示', short: 'URL 到页面', en: 'From URL to Pixels', kw: '全链路 渲染 TTFB HSTS 浏览器',
    sum: '把整条网络线串起来的总复习题，也是出现率最高的开场题。',
    lead: '「在浏览器输入一个网址，到看到页面，中间发生了什么？」这道题没有标准长度，能答多深全看你懂多深。这一站先给骨架和时间账，每个环节的细节再到对应站点里挖。',
    tldr: [
      '主线八步：**解析 URL → 查缓存 → DNS → TCP → TLS → 发请求 → 服务器处理 → 渲染**。',
      '首次访问 HTTPS 站点：DNS + ==TCP 1 RTT + TLS 1.3 1 RTT + 请求 1 RTT==，至少 3 个 RTT 才有首字节。',
      'TLS 1.2 要 2 个 RTT；HTTP/3（QUIC）把传输和加密握手合成 1 个 RTT，恢复会话可以 0-RTT。',
      'HSTS 让浏览器在**发出请求之前**就把 http 改成 https，堵住第一次明文跳转。',
      'CSS 阻塞渲染，普通 {<script>} 阻塞 HTML 解析；{defer} 和 {async} 不阻塞下载期间的解析。',
      '渲染流水线：DOM + CSSOM → 渲染树 → 布局 → 绘制 → 合成。',
      '优化思路只有三类：**少走几趟**（复用连接、缓存）、**走近一点**（CDN）、**少带点东西**（压缩、拆包）。',
    ],
    body: String.raw`
## 先看全程

假设是第一次访问，什么缓存都没有，客户端到服务器一个来回（RTT）是 40 ms。盯住底部那条时间轴，看时间都花在哪。

@demo url-journey

## 每一步的关键细节

### 解析 URL 与 HSTS

{https://www.example.com:443/path?q=1#top} 拆开是协议、主机、端口、路径、查询串和片段。两个常被忽略的点：

- **片段（# 后面的部分）不会发给服务器**，只在浏览器本地使用。
- 地址栏输入 {example.com} 时，浏览器先查 **HSTS** 列表。命中就在本地把 {http} 换成 {https}（内部 307 跳转），一个明文包都不出。HSTS 来自服务器以前返回的 {Strict-Transport-Security} 响应头，或浏览器内置的预加载名单。

### 查缓存

浏览器依次看 Service Worker、内存缓存、磁盘缓存。**强缓存命中时根本不发请求**，这时 DNS、TCP、TLS 统统不会发生。规则见 [HTTP 缓存](#http-basics)。

### DNS 与选路

浏览器缓存 → 系统缓存与 hosts → 本地 DNS 服务器 → 根、顶级域、权威。现代浏览器会同时查 A 和 AAAA 记录，用 Happy Eyeballs 算法（RFC 8305）让 IPv6 和 IPv4 赛跑，谁先连上用谁。细节见 [DNS](#dns-cdn)。

拿到 IP 后，操作系统用子网掩码判断是否同网段，不同就把包交给默认网关，必要时先发 [ARP](#link-arp) 问网关的 MAC。

### TCP、TLS、HTTP

- 先看有没有**可复用的连接**。同域名的 HTTP/2 连接可以直接开新流，握手全免。
- 没有就 [三次握手](#tcp-handshake)，再 [TLS 握手](#https-tls)。TLS 的 ALPN 扩展顺便商量好用 {h2} 还是 {http/1.1}。
- 发出请求行、请求头、Cookie。对端先是负载均衡或 CDN 节点，后面才是业务代码。进了机房的故事在 [后端全景](#backend-journey)。

### 首个响应包为什么只有十几 KB

[慢启动](#tcp-congestion) 的初始拥塞窗口是 10 个 MSS，大约 14 KB。所以常有「首屏关键 HTML 压到 14 KB 以内」的建议：这样一个 RTT 就能送完，不用等窗口翻倍。

### 渲染

| 阶段 | 做什么 | 谁会触发重做 |
|---|---|---|
| 构建 DOM / CSSOM | 边下载边解析 HTML 和 CSS | 插入节点、改样式表 |
| 渲染树 | 合并两棵树，去掉 {display:none} | 样式变化 |
| 布局 Layout | 算每个盒子的位置和大小 | 改宽高、字体、读取 {offsetWidth} 会强制同步布局 |
| 绘制 Paint | 生成绘制指令，光栅化成位图 | 改颜色、阴影 |
| 合成 Composite | GPU 把图层拼起来 | 只改 {transform} 和 {opacity} 时只走这一步，最便宜 |

脚本的三种加载方式：

| 写法 | 下载时阻塞解析 | 何时执行 | 顺序 |
|---|---|---|---|
| {<script>} | 是 | 下载完立刻执行 | 按文档顺序 |
| {<script async>} | 否 | 下载完立刻执行，会打断解析 | 不保证 |
| {<script defer>} | 否 | HTML 解析完、DOMContentLoaded 之前 | 按文档顺序 |

## 时间账：协议版本差几个 RTT

拖动 RTT，对比不同协议组合拿到首字节要多久。跨国访问 RTT 常在 150 ms 以上，这时少一个往返比服务器快 50 ms 更有用。

@demo ttfb-calc

:::case 线上慢了，先量再猜
{curl} 能把每一段单独计时，值都是从开始算起的累计秒数：
~~~bash
curl -o /dev/null -s -w 'dns  %{time_namelookup}\ntcp  %{time_connect}\ntls  %{time_appconnect}\nttfb %{time_starttransfer}\nall  %{time_total}\n' https://example.com
~~~
{ttfb - tls} 大，说明服务器处理慢或离得远；{tcp - dns} 就是一个 RTT；{all - ttfb} 大是下载慢，看带宽和响应体积。
:::
`,
    myths: [
      { s: 'URL 里 # 后面的内容会随请求发给服务器。', v: false, w: '片段标识只在浏览器端使用，请求行里没有它。单页应用的 hash 路由正是利用了这一点，换路由不会触发请求。' },
      { s: '只要 DNS 解析完，浏览器就一定会新建一条 TCP 连接。', v: false, w: '会先看连接池。同源已有空闲的 HTTP/1.1 长连接或活着的 HTTP/2、HTTP/3 连接就直接复用；没命中缓存才需要新建。用 HTTP/3 时甚至没有 TCP。' },
      { s: 'CSS 会阻塞页面渲染，但不会阻塞 DOM 解析。', v: true, w: 'DOM 可以继续构建，但没有 CSSOM 就生成不了渲染树。补充一点：如果 CSS 后面跟着普通脚本，脚本要等 CSS 就绪才能执行，于是**间接**阻塞了解析。' },
    ],
    qa: [
      { lv: 3, q: '从浏览器输入 URL 到页面显示，发生了什么？', a: '建议按时间顺序讲主线，再根据追问展开：\n\n1. 解析 URL，查 HSTS，必要时改成 https\n2. 查强缓存，命中就直接用\n3. DNS 解析域名得到 IP\n4. 查路由、必要时 ARP 拿网关 MAC，建立 TCP 连接\n5. TLS 握手，验证证书、协商密钥和 HTTP 版本\n6. 发送 HTTP 请求，经负载均衡到应用，查缓存和数据库\n7. 返回响应，浏览器解析 HTML 构建 DOM，遇到 CSS、JS、图片继续发请求\n8. DOM + CSSOM → 渲染树 → 布局 → 绘制 → 合成\n9. 连接保持一段时间以便复用，空闲超时后四次挥手', f: [
        { q: '首次访问 HTTPS 网站，到拿到首字节至少要几个 RTT？', a: '不算 DNS：TCP 1 个、TLS 1.3 1 个、HTTP 请求响应 1 个，共 **3 个**。TLS 1.2 是 4 个。HTTP/3 首次连接是 2 个，0-RTT 恢复是 1 个。' },
        { q: '第二次访问为什么快很多？', a: '强缓存直接不发请求；DNS 有缓存；TCP/TLS 连接可能还活着；TLS 可以会话恢复；协商缓存命中时只回 304 不传正文。' },
        { q: '页面打开很慢，你怎么定位？', a: '先分段：用浏览器 Network 面板或 {curl -w} 看是 DNS、连接、TLS、TTFB 还是下载慢。TTFB 慢再看服务端：网关日志的 upstream 时间、应用链路追踪、慢 SQL、缓存命中率。下载慢看体积、压缩、丢包和 CDN。最后才是前端执行和渲染。**先量化再下结论**。' },
      ] },
      { lv: 2, q: '为什么建议把 JS 放在 body 底部，或者加 defer？', a: '普通脚本会阻塞 HTML 解析：浏览器不知道脚本会不会 {document.write} 改文档，只能停下来等它下载并执行完。放底部或 {defer} 能让 DOM 先建好、首屏先出来。', f: [
        { q: '浏览器遇到阻塞脚本时，后面的资源就完全不下载了吗？', a: '不会。主解析器停住时，**预加载扫描器**会继续往后扫，把后面的 CSS、JS、图片提前下载。但 DOM 构建确实停了。' },
      ] },
    ],
    refs: [['High Performance Browser Networking（在线全文）', 'https://hpbn.co/'], ['RFC 6797：HSTS', 'https://www.rfc-editor.org/rfc/rfc6797'], ['RFC 8305：Happy Eyeballs v2', 'https://www.rfc-editor.org/rfc/rfc8305']],
  });

  /* ---------- 全程动画 ---------- */
  const PX = 2.06, X0 = 40;
  async function bar(s, name, ms, tone) {
    const x = X0 + s.d.t * PX, w = ms * PX;
    const n = s.group(x, 418, { layer: 'mid' }).tone(tone);
    const r = CS.S('rect', { width: 0, height: 34, rx: 3, class: 'bx solid' }, n.el);
    const l = s.text(x + w / 2, 435, name, { size: 13, weight: 700, cls: w > 52 ? 'on' : 'halo' }).set({ o: 0 });
    const u = s.text(x + w / 2, 466, ms + ' ms', { size: 12, mono: true, cls: 'mut' }).set({ o: 0 });
    const t0 = s.d.t;
    await s.tween(700, k => { r.setAttribute('width', Math.max(0, w * k - 2)); s.n.tot.label(Math.round(t0 + ms * k) + ' ms'); }, CS.EASE.lin);
    l.show(200); u.show(200);
    s.d.t += ms;
  }
  const view = (s, str, tone) => { s.n.view.label(str); s.n.view.tone(tone); };

  CS.demo('url-journey', {
    title: '首次访问 https://www.example.com 的完整时间线',
    size: [920, 500],
    intro: '左边是浏览器，右边是机房，底部是累计耗时。数字是按 RTT = 40 ms 举的例子。',
    setup(s) {
      s.d.t = 0;
      s.panel(24, 22, 250, 176, '', { r: 8 });
      s.line(24, 58, 274, 58, { tone: 'gray', lw: 1 });
      s.n.bar = s.box(149, 40, 226, 24, { label: '', size: 12.5, mono: true, weight: 500, r: 12 });
      s.n.view = s.text(149, 124, '空白页', { size: 14, cls: 'mut' });
      s.n.you = s.host(149, 262, 'laptop', { label: '操作系统网络栈', sub: '192.168.1.10' });
      s.n.dns = s.host(420, 74, 'globe', { label: '本地 DNS', sub: '递归解析', tone: 'purple' });
      s.n.root = s.host(600, 74, 'globe', { label: '根 / .com / 权威', tone: 'purple' });
      s.n.net = s.host(420, 262, 'cloud', { label: '互联网', k: 1.5 });
      s.panel(538, 160, 360, 194, '机房');
      s.n.lb = s.host(596, 262, 'lb', { label: '负载均衡', sub: '443', tone: 'orange' });
      s.n.app = s.host(722, 262, 'service', { label: '应用', tone: 'orange' });
      s.n.redis = s.host(840, 212, 'cache', { label: 'Redis', tone: 'red', k: 0.95 });
      s.n.db = s.host(840, 302, 'db', { label: 'MySQL', tone: 'blue', k: 0.95 });
      s.link(s.n.you, s.n.dns); s.link(s.n.dns, s.n.root); s.link(s.n.you, s.n.net); s.link(s.n.net, s.n.lb); s.link(s.n.lb, s.n.app); s.link(s.n.app, s.n.redis); s.link(s.n.app, s.n.db);
      s.line(X0, 456, 896, 456, { tone: 'gray', lw: 1.5 });
      s.text(X0, 398, '累计耗时', { size: 13, anchor: 'start', cls: 'mut' });
      s.n.tot = s.text(896, 398, '0 ms', { size: 20, weight: 700, anchor: 'end' });
      s.go = async (o = {}) => { const { you, net, lb } = s.n; await s.fly(you, lb, { via: [net], ms: 700, tone: 'blue', ...o }); };
      s.back2 = async (o = {}) => { const { you, net, lb } = s.n; await s.fly(lb, you, { via: [net], ms: 700, tone: 'orange', ...o }); };
    },
    steps: [
      { t: '解析 URL，检查 HSTS', d: '判断输入的是网址还是搜索词，拆出协议、主机、端口、路径。域名在 HSTS 名单里的话，直接在本地改成 https，不发任何明文请求。', async run(s) { for (const t of ['www.', 'www.example', 'www.example.com', 'https://www.example.com']) { s.n.bar.label(t); await s.wait(170); } s.n.bar.tone('green'); view(s, '协议 https · 端口 443 · 路径 /'); } },
      { t: '查本地缓存：没有命中', d: '如果强缓存还新鲜，流程到此结束，一个包都不用发。我们假设是第一次访问，继续往下。', async run(s) { view(s, 'Service Worker ✗\n内存缓存 ✗\n磁盘缓存 ✗'); await s.n.view.pulse(1, 1.05); } },
      { t: 'DNS：把域名换成 IP', d: '浏览器和系统都没有缓存，问本地 DNS；它替我们跑完根、顶级域、权威三级，拿回 {93.184.216.34}。', async run(s) { view(s, '正在解析域名…'); const p = bar(s, 'DNS', 45, 'purple'); await s.fly(s.n.you, s.n.dns, { label: 'A?', tone: 'purple', ms: 450 }); await s.fly(s.n.dns, s.n.root, { label: '?', tone: 'purple', ms: 350 }); await s.fly(s.n.root, s.n.dns, { label: 'IP', tone: 'purple', ms: 350 }); await s.fly(s.n.dns, s.n.you, { label: '93.184.216.34', tone: 'purple', ms: 500 }); await p; } },
      { t: 'TCP 三次握手：1 个 RTT', d: '第三个 ACK 可以和后面的数据一起走，所以客户端只等 **1 个 RTT** 就能开始下一步。', async run(s) { view(s, '正在建立连接…'); const p = bar(s, 'TCP', 40, 'blue'); await s.go({ label: 'SYN' }); await s.back2({ label: 'SYN+ACK' }); s.go({ label: 'ACK' }); await p; } },
      { t: 'TLS 1.3 握手：再 1 个 RTT', d: '交换密钥材料、验证服务器证书、用 ALPN 商定走 HTTP/2。此后所有内容都加密。用 TLS 1.2 的话这里要 2 个 RTT。', async run(s) { view(s, '正在建立安全连接…'); const p = bar(s, 'TLS', 40, 'purple'); await s.go({ label: 'ClientHello', tone: 'purple' }); await s.back2({ label: '证书 + 公钥', tone: 'purple' }); await p; s.n.bar.tone('green'); s.n.bar.label('安全 · www.example.com'); } },
      { t: '发送 HTTP 请求', d: '请求行、请求头和 Cookie 被加密后发出，经过十几跳路由器到达机房入口的负载均衡。', async run(s) { view(s, '等待响应…'); await s.go({ label: 'GET /', tone: 'green', ms: 900 }); } },
      { t: '服务器处理', d: '负载均衡选一台应用实例；应用先查 Redis，没有再查 MySQL，最后拼出 HTML。从发请求到收到首字节叫 **TTFB**，包含 1 个 RTT 和服务器处理时间。', async run(s) { const p = bar(s, '请求 + 处理', 100, 'orange'); await s.fly(s.n.lb, s.n.app, { label: 'GET /', tone: 'green', ms: 350 }); await s.fly(s.n.app, s.n.redis, { label: '查', tone: 'red', ms: 260 }); await s.fly(s.n.redis, s.n.app, { label: '空', tone: 'red', ms: 260 }); await s.fly(s.n.app, s.n.db, { label: 'SQL', tone: 'blue', ms: 300 }); await s.fly(s.n.db, s.n.app, { label: '行', tone: 'blue', ms: 300 }); await s.fly(s.n.app, s.n.lb, { label: 'HTML', tone: 'orange', ms: 350 }); await p; } },
      { t: '响应分多个包回来', d: '初始拥塞窗口 10 个 MSS，第一轮最多送约 14 KB；页面更大就要等下一轮确认，窗口才翻倍。', async run(s) { const p = bar(s, '下载', 30, 'green'); const all = []; for (let i = 0; i < 4; i++) { all.push(s.back2({ label: '200', tone: 'green', ms: 800 })); await s.wait(130); } await Promise.all([p, ...all]); view(s, '收到 HTML'); } },
      { t: '边下载边解析，发现更多资源', d: '解析器构建 DOM，预加载扫描器同时往后找 CSS、JS、图片，立刻在同一条 HTTP/2 连接上并行请求。', async run(s) { view(s, '<html>\n  <link> <script> <img>'); const a = []; for (const [t, c] of [['CSS', 'purple'], ['JS', 'yellow'], ['图片', 'green']]) { a.push(s.go({ label: t, tone: c, ms: 700 }).then(() => s.back2({ label: t, tone: c, ms: 700 }))); await s.wait(160); } await Promise.all(a); } },
      { t: '布局、绘制、合成', d: 'DOM 和 CSSOM 合成渲染树，算出每个盒子的位置，画成位图，再由 GPU 拼到屏幕上。用户看到首屏，大约 0.38 秒。', async run(s) { s.n.view.hide(100); const p = bar(s, '子资源与渲染', 120, 'yellow'); const b = [[149, 82, 222, 22, 'blue'], [92, 128, 108, 52, 'green'], [206, 112, 108, 18, 'gray'], [206, 136, 108, 18, 'gray'], [149, 174, 222, 26, 'gray']]; for (const [x, y, w, h, t] of b) { const n = s.box(x, y, w, h, { tone: t, r: 4 }); if (!s.instant) n.pop(260); await s.wait(120); } await p; } },
    ],
  });

  /* ---------- 首字节时间计算器 ---------- */
  CS.demo('ttfb-calc', {
    type: 'widget', title: '不同协议组合，多久能拿到首字节',
    mount(root, api) {
      const v = {}, panel = el('div.d-panel', { style: { border: 0, padding: '0 0 14px' } }), out = el('div', { style: { display: 'grid', gap: '10px' } }), note = el('p', { style: { margin: '14px 0 0' } });
      const P = [['HTTP/1.1 或 2 + TLS 1.2', 1, 2], ['HTTP/2 + TLS 1.3', 1, 1], ['HTTP/3 首次连接', 0, 1], ['HTTP/3 0-RTT 恢复', 0, 0]];
      const draw = () => {
        const max = (v.dns ? 0 : 30) + v.rtt * 4 + v.srv;
        out.innerHTML = P.map(([n, tcp, tls]) => {
          const seg = [['DNS', v.dns ? 0 : 30, 'purple'], ['TCP', v.reuse ? 0 : tcp * v.rtt, 'blue'], [n.includes('/3') ? 'QUIC 握手' : 'TLS', v.reuse ? 0 : tls * v.rtt, 'yellow'], ['请求往返', v.rtt, 'green'], ['服务器', v.srv, 'orange']].filter(q => q[1]);
          const t = seg.reduce((a, q) => a + q[1], 0);
          return '<div><div style="display:flex;justify-content:space-between;font-size:14px"><b>' + n + '</b><span style="font:700 16px var(--num)">' + t + ' ms</span></div><div style="display:flex;gap:2px;height:30px;width:' + Math.max(4, t / max * 100) + '%;transition:width .2s">' + seg.map(q => '<div class="t-' + q[2] + '" style="flex:' + q[1] + ' 1 0;background:var(--e);color:var(--on);font-size:12.5px;font-weight:600;border-radius:3px;display:grid;place-items:center;overflow:hidden;white-space:nowrap">' + (q[1] / max > 0.07 ? q[0] : '') + '</div>').join('') + '</div></div>';
        }).join('');
        note.textContent = v.reuse ? '连接复用后几种协议没有差别：省掉的全是握手。这就是连接池和长连接的价值。' : v.rtt >= 120 ? 'RTT 很大时，握手往返成了主要成本。把 TLS 终结点放到离用户近的 CDN 节点，握手 RTT 就变成了到节点的距离。' : 'RTT 很小时，差距主要来自服务器处理，协议优化收益有限。';
      };
      api.controls(panel, [
        { type: 'range', key: 'rtt', label: 'RTT', min: 5, max: 300, step: 5, value: 150, fmt: x => x + ' ms' },
        { type: 'range', key: 'srv', label: '服务器处理', min: 5, max: 300, step: 5, value: 60, fmt: x => x + ' ms' },
        { type: 'toggle', key: 'dns', label: 'DNS 已缓存', value: false },
        { type: 'toggle', key: 'reuse', label: '复用已有连接', value: false },
      ], v, draw);
      root.append(panel, out, note); draw();
    },
  });
})();
