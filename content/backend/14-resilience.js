(() => {
  const CS = window.CS, { el, inline, esc } = CS;

  CS.chapter({
    id: 'resilience', line: 'B', no: 14, freq: 3,
    name: '限流、熔断、降级与负载均衡', short: '限流熔断', en: 'Rate Limiting, Circuit Breaking & Load Balancing', kw: '固定窗口 滑动窗口 漏桶 令牌桶 限流 熔断 降级 隔离 舱壁 雪崩效应 Sentinel Hystrix Resilience4j 负载均衡 轮询 加权轮询 最少连接 P2C 一致性哈希 重试风暴 指数退避 抖动 超时 分布式限流',
    sum: '四种限流算法同台对比，再看一次服务雪崩怎么发生。',
    lead: '流量总会超出预期，下游总会出故障。高可用不是保证不出问题，而是==出问题时只坏一小块，并且能自己恢复==。这一站的主角是四个动作：限流、熔断、降级、重试，外加把流量分匀的负载均衡。',
    tldr: [
      '**固定窗口**最简单，但窗口边界可能放过 2 倍流量；**滑动窗口**解决了它。',
      '**漏桶**出水速度恒定，削平突发；**令牌桶**==允许一定的突发==，最常用。',
      '分布式限流：Redis + Lua 保证「判断和扣减」是原子的。',
      '**限流**保护自己不被上游打垮；**熔断**保护自己不被下游拖垮；**降级**是熔断或过载之后给出的替代结果。',
      '熔断器三种状态：关闭 → 失败率过高 → **打开**（直接失败）→ 过一会儿 → **半开**（试几个）。',
      '慢比挂更可怕：下游变慢会==占满线程==，拖垮整条调用链，所以必须设超时。',
      '重试要**指数退避 + 随机抖动**，并且只重试幂等操作。',
      '负载均衡：机器性能相同用轮询，处理时间差异大用**最少连接**或两次随机。',
    ],
    body: String.raw`
## 限流：四种算法同台对比

限制都是「每 2 秒 8 个」，也就是平均每秒 4 个。四种算法收到==完全相同==的请求。先观察平稳流量，再点两个按钮。

@demo ratelimit

| 算法 | 优点 | 缺点 | 使用者 |
|---|---|---|---|
| **固定窗口** | 只需要一个计数器 | 边界处瞬间通过 2 倍流量 | 简单的配额统计 |
| **滑动窗口** | 精确，没有边界问题 | 要记录每个请求的时间，或拆成小格子近似 | Sentinel |
| **漏桶** | 输出绝对平滑，下游压力恒定 | 突发请求要排队，延迟升高 | Nginx {limit_req} |
| **令牌桶** | 空闲时攒令牌，==应对突发== | 突发时下游瞬间压力大 | Guava RateLimiter、Go {x/time/rate}、多数网关 |

:::why 令牌桶不需要真的往桶里放令牌
实现时只存两个数：上次的令牌数、上次更新的时间。请求到来时按流逝的时间算出该补多少，再判断够不够。没有定时任务，==每个用户只占十几个字节==。

~~~go
now := time.Now()
tokens = min(capacity, tokens + now.Sub(last).Seconds() * rate)
last = now
if tokens >= 1 { tokens--; return true }
return false
~~~
:::

### 在哪里限流

- **接入层**：Nginx、网关，按 IP 或用户限制，最早拦截成本最低。
- **应用层**：按接口、按调用方限制，粒度细。
- **分布式限流**：多台机器共用一个额度，用 Redis + Lua 把读取、计算、写回合成一步。代价是每个请求多一次网络往返，可以每次==批量领取一小批额度==到本地来减少。

被限流的请求返回 **429 Too Many Requests**，带上 {Retry-After} 告诉客户端多久后再来。

## 熔断：下游坏了，别跟着陪葬

服务 A 处理两种请求：紫色的要调用服务 B，蓝色的不需要。先让 B 变慢，看看==跟 B 毫无关系的蓝色请求会怎样==；然后启用熔断再试。

@demo breaker

:::key 雪崩是怎么发生的
B 变慢 → A 的线程都在等 B → A 的线程池耗尽 → A 对所有请求都没有响应 → 调用 A 的服务也开始等待 → 一路蔓延到入口。

==根源不是失败，而是等待==。快速失败反而能保护整条链路。
:::

| 状态 | 行为 | 转换条件 |
|---|---|---|
| **关闭** | 正常调用，统计失败率 | 最近的调用中失败率或慢调用比例超过阈值 → 打开 |
| **打开** | 直接失败或返回降级结果，不碰下游 | 经过一段冷却时间 → 半开 |
| **半开** | 放少量请求去试探 | 成功 → 关闭；失败 → 打开 |

### 几个容易混淆的词

| | 针对谁 | 触发条件 | 做什么 |
|---|---|---|---|
| **限流** | 上游来的流量 | 请求速率超过上限 | 拒绝或排队 |
| **熔断** | 下游的故障 | 失败率、慢调用比例过高 | 暂停调用 |
| **降级** | 非核心功能 | 熔断、限流触发，或人工开关 | 返回缓存、默认值、简化页面 |
| **隔离** | 资源之间的影响 | 一直生效 | 每个下游单独的线程池或信号量，像船的防水隔舱 |

降级的例子：推荐服务挂了就展示固定的热门榜单；大促时关闭评论和历史订单查询，把资源让给下单。

## 超时与重试：好心办坏事

服务宕机 3 秒后恢复，200 个客户端都在重试。三种策略对比，注意红线是服务器的处理能力。

@demo retry

:::warn 重试的四条纪律
1. **只重试幂等的操作**，否则会重复扣款，见 [幂等](#dtx)。
2. **只重试可能恢复的错误**：超时、503、连接失败。400、401 重试多少次都一样。
3. **只在一层重试**：三层服务各重试 3 次，最底层会收到 3 × 3 × 3 = ==27 倍流量==。
4. **设重试预算**：重试占总请求的比例超过 10% 就停止重试。
:::

**超时怎么设**：看下游的 P99 延迟，比如 P99 是 200 毫秒，超时可以设 300～500 毫秒。上游的超时要大于下游的，并且把==剩余时间往下传递==（gRPC 的 deadline 就是这样），避免上游已经放弃，下游还在白干。

## 负载均衡：怎么分才公平

四台机器性能不同：S1 最快，S4 最慢。换不同的算法，看各台排队的长度。

@demo lb

| 算法 | 说明 | 适合 |
|---|---|---|
| **轮询** | 依次分配 | 机器相同、请求耗时相近 |
| **加权轮询** | 按权重分配。Nginx 用平滑算法，权重 5:1:1 时不会连续把 5 个都给同一台 | 机器性能不同但稳定 |
| **随机** | 请求量大时接近轮询 | 客户端负载均衡，无需协调 |
| **最少连接** | 分给正在处理的请求最少的 | ==请求耗时差异大==、长连接 |
| **两次随机（P2C）** | 随机选两台，取较空闲的那台 | 大规模集群，==效果接近最少连接，却不需要全局状态== |
| **一致性哈希** | 同一用户总是到同一台 | 有本地缓存、有状态服务，见 [一致性哈希](#distributed) |

- **四层**负载均衡（LVS、云厂商 NLB）只看 IP 和端口，转发快；**七层**（Nginx、Envoy）能看到 URL 和请求头，可以按路径路由、修改内容、做重试。
- 必须配合**健康检查**：主动探测或根据失败率把坏机器摘掉。
- 新机器刚启动时缓存是空的、代码还没编译优化，应当**慢启动**，逐步增加流量。

:::deep 为什么两次随机效果这么好
只随机选一台时，最忙的机器负载约为 log n / log log n；随机选两台取较小的，最忙的机器负载降到 log log n，==是指数级的改善==，而再多选几台收益就很小了。

另外，如果每个负载均衡器都选「全局最空闲」的那台，信息又有延迟，大家会同时涌向同一台，造成羊群效应。随机性正好打散了这种同步。
:::
`,
    myths: [
      { s: '固定窗口限流设置为每分钟 100 次，那么任意 60 秒内最多通过 100 次。', v: false, w: '在第 59 秒来 100 次，第 61 秒再来 100 次，2 秒内就通过了 200 次。这就是边界问题，滑动窗口可以解决。' },
      { s: '下游服务变慢比直接宕机的危害更小。', v: false, w: '正好相反。宕机会立刻返回连接失败，调用方马上能处理；变慢则==占住调用方的线程和连接==，最终耗尽资源，引发雪崩。' },
      { s: '请求失败后立即重试，次数越多，成功率越高。', v: false, w: '下游过载时，重试只会火上浇油，让它更难恢复。要退避、加抖动、限制次数和预算。' },
      { s: '令牌桶允许一定程度的突发流量，漏桶不允许。', v: true, w: '令牌桶可以在空闲时积攒令牌，突发时一次取走；漏桶的流出速度始终恒定，突发只能排队或被丢弃。' },
    ],
    qa: [
      { lv: 3, q: '常见的限流算法有哪些？有什么区别？', a: '- **固定窗口**：每个时间窗口计数，超过就拒绝。简单，有边界突发问题\n- **滑动窗口**：统计最近一段时间，精确，内存开销大一些，常拆成小格子近似\n- **漏桶**：请求进桶排队，匀速流出。平滑，不能应对突发\n- **令牌桶**：匀速放令牌，拿到才通过，可以积攒。允许突发，应用最广', f: [
        { q: '令牌桶和漏桶怎么选？', a: '保护自己的服务、希望充分利用空闲能力，用令牌桶；调用第三方接口、对方严格限制速率，用漏桶。' },
        { q: '分布式环境下怎么实现限流？', a: '用 Redis 存储计数或令牌状态，用 Lua 脚本保证原子性。滑动窗口可以用 ZSet：以时间戳为分数，先 {ZREMRANGEBYSCORE} 删掉过期的，再 {ZCARD} 计数。\n\n要考虑 Redis 故障时怎么办：一般选择==放行并退回单机限流==，不能因为限流组件坏了导致业务不可用。' },
        { q: '限流的阈值怎么定？', a: '压测得到单机的极限，乘以安全系数（如 70%），再乘机器数。也可以用自适应限流：根据 CPU、响应时间动态调整，比如 Sentinel 的系统保护、TCP BBR 的思想（最大吞吐 × 最小延迟）。' },
      ] },
      { lv: 3, q: '什么是服务雪崩？怎么防止？', a: '一个服务变慢或故障，调用它的服务因等待而耗尽线程，故障沿调用链向上蔓延，最终整个系统不可用。\n\n防止手段：\n- **超时**：每次远程调用都必须设置\n- **熔断**：下游异常时快速失败\n- **隔离**：不同下游用独立的线程池\n- **限流**：控制进入的流量\n- **降级**：返回兜底数据', f: [
        { q: '线程池隔离和信号量隔离有什么区别？', a: '线程池隔离：每个下游有自己的线程池，调用在独立线程里执行，到了超时时间，调用方可以直接返回，不会被一起拖住；缺点是线程切换开销。要注意的是，后台那个线程只是收到中断信号，如果正卡在 socket 读上，得靠客户端自己的读超时才会真正停下。信号量隔离：只限制并发数，在原线程执行，开销小，但==调用卡住时无法中断==。' },
      ] },
      { lv: 3, q: '熔断器的工作原理？', a: '状态机，三个状态：\n- **关闭**：正常放行，在滑动窗口内统计失败率和慢调用比例\n- **打开**：超过阈值后直接拒绝，返回降级结果\n- **半开**：冷却时间过后放行少量请求，成功就关闭，失败就继续打开', f: [
        { q: '为什么还要设最小请求数？', a: '避免样本太少误判。比如凌晨只有 2 个请求，失败 1 个就是 50%，不应该熔断。一般要求窗口内至少有 10～20 个请求才开始计算。' },
        { q: '业务异常要算作失败吗？', a: '不应该。「余额不足」「参数错误」说明下游工作正常。只统计超时、连接失败、5xx 这类系统异常。' },
      ] },
      { lv: 2, q: '负载均衡有哪些算法？', a: '轮询、加权轮询、随机、最少连接、源地址哈希、一致性哈希、两次随机（P2C）、最短响应时间。\n\n选择依据：机器是否同构、请求耗时是否均匀、是否需要会话保持。', f: [
        { q: 'Nginx 的平滑加权轮询是怎么做的？', a: '每台有一个当前权重，初始为 0。每次选择：所有机器的当前权重加上各自的固定权重，选最大的那台，再把它的当前权重减去总权重。这样 5:1:1 会得到 A A B A C A A，而不是 A A A A A B C。' },
        { q: '客户端负载均衡和服务端负载均衡有什么区别？', a: '服务端：请求先到 Nginx 这类代理再转发，客户端不用关心，但多一跳、代理本身要高可用。客户端：从注册中心获取实例列表自己选，少一跳，但每种语言都要实现。服务网格用边车代理，兼顾两者。' },
      ] },
      { lv: 2, q: '重试时为什么要加随机抖动？', a: '如果所有客户端都按相同的间隔重试，它们会==始终同步地在同一时刻发起请求==，形成一波波尖峰。加入随机量就能把请求均匀摊开。常用「全抖动」：等待时间在 0 到指数上限之间随机。', f: [
        { q: '什么是对冲请求？', a: '等待超过 P95 时间还没响应时，再向另一台机器发一个相同的请求，谁先回来用谁的。可以显著降低长尾延迟，只增加约 5% 的流量，但要求操作幂等。' },
      ] },
    ],
    refs: [['AWS：Exponential Backoff And Jitter', 'https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/'], ['Google SRE：Handling Overload', 'https://sre.google/sre-book/handling-overload/'], ['Google SRE：Addressing Cascading Failures', 'https://sre.google/sre-book/addressing-cascading-failures/'], ['Sentinel 文档', 'https://sentinelguard.io/zh-cn/docs/introduction.html'], ['Martin Fowler：CircuitBreaker', 'https://martinfowler.com/bliki/CircuitBreaker.html'], ['The Power of Two Random Choices', 'https://www.eecs.harvard.edu/~michaelm/postscripts/handbook2001.pdf']],
  });

  /* ---------- 四种限流 ---------- */
  const LIM = 8, WIN = 2, RATE = LIM / WIN, ALG = [['fix', '固定窗口', 'blue'], ['sld', '滑动窗口', 'purple'], ['lky', '漏桶', 'green'], ['tok', '令牌桶', 'orange']];
  CS.demo('ratelimit', {
    type: 'sim', title: '同样的请求，四种限流', size: [920, 390],
    stats: ALG.map(([k, t, c]) => ({ key: k, label: t + '：2 秒内最多放行', tone: c })),
    controls: [{ type: 'range', key: 'r', label: '平稳流量', min: 0, max: 12, step: 1, value: 3, fmt: v => v + ' /秒' }, { type: 'button', label: '突发 20 个', tone: 'red', act: s => { s.d.burst = 20; s.d.kind = 'b'; s.d.kt = s.d.t; } }, { type: 'button', label: '卡着窗口边界打两波', tone: 'yellow', act: s => { const d = s.d, e = (Math.floor(d.t / WIN) + 1) * WIN; d.plan = [[e - 0.18 + (e - d.t < 0.3 ? WIN : 0), 8], [e + 0.12 + (e - d.t < 0.3 ? WIN : 0), 8]]; d.kind = 'e'; d.kt = d.t; } }],
    intro: '',
    init(s) {
      const d = (s.d = { t: 0, acc: 0, burst: 0, bt: 0, plan: [], fw: 0, fc: 0, sl: [], q: 0, lk: 0, tk: LIM, ev: {}, peak: {}, n: {}, ui: {} });
      ALG.forEach(([k, t, c], i) => {
        const x = 12 + i * 226; d.ev[k] = []; d.peak[k] = 0; d.n[k] = [0, 0]; s.panel(x, 12, 216, 364, t, { tone: c }); const u = (d.ui[k] = { x });
        if (k === 'lky' || k === 'tok') { s.path('M' + (x + 58) + ' 62V156Q' + (x + 58) + ' 166 ' + (x + 68) + ' 166H' + (x + 148) + 'Q' + (x + 158) + ' 166 ' + (x + 158) + ' 156V62', { tone: c, lw: 3 }); u.c = Array.from({ length: 8 }, (_, j) => { const g = s.group(x + 80 + (j % 4) * 19, 152 - Math.floor(j / 4) * 24).tone(k === 'tok' ? 'yellow' : 'blue'); CS.S('circle', { r: 8, class: 'bx solid' }, g.el); return g; }); u.tx = s.text(x + 108, 190, '', { size: 13 }); }
        else { u.c = Array.from({ length: 8 }, (_, j) => s.box(x + 36 + (j % 4) * 48, 84 + Math.floor(j / 4) * 40, 42, 32, { label: '', tone: c, r: 4 })); u.tx = s.text(x + 108, 190, '', { size: 13 }); u.bar = CS.S('rect', { x: x + 14, y: 154, width: 0, height: 7, rx: 3, class: 'bar' }, CS.S('g', { class: 't-' + c }, s.mid)); s.line(x + 14, 157.5, x + 202, 157.5, { tone: 'gray', lw: 1, layer: 'back' }); }
        s.line(x + 14, 262, x + 202, 262, { tone: 'gray', lw: 1 }); u.ok = CS.S('path', { fill: 'none', stroke: 'var(--e)', 'stroke-width': 3, 'stroke-linecap': 'round' }, CS.S('g', { class: 't-green' }, s.mid)); u.no = CS.S('path', { fill: 'none', stroke: 'var(--e)', 'stroke-width': 3, 'stroke-linecap': 'round' }, CS.S('g', { class: 't-red' }, s.mid)); s.text(x + 14, 222, '放行', { size: 12, anchor: 'start', tone: 'green', weight: 600 }); s.text(x + 14, 304, '拒绝', { size: 12, anchor: 'start', tone: 'red', weight: 600 }); u.nt = s.text(x + 108, 350, '', { size: 14.5, weight: 600 }); s.text(x + 202, 330, '最近 8 秒', { size: 11.5, anchor: 'end', cls: 'mut' });
      });
    },
    tick(s, dt, v, api) {
      const d = s.d, rec = (k, ok, t = d.t) => { d.ev[k].push([t, ok]); d.n[k][ok ? 0 : 1]++; }; d.t += dt;
      const w = Math.floor(d.t / WIN); if (w !== d.fw) { d.fw = w; d.fc = 0; } d.tk = Math.min(LIM, d.tk + dt * RATE); d.lk += dt * RATE; if (!d.q) d.lk = Math.min(d.lk, 0.999); while (d.lk >= 1 && d.q > 0) { d.lk--; d.q--; rec('lky', true); }
      const one = () => { if (d.fc < LIM) { d.fc++; rec('fix', true); } else rec('fix', false); while (d.sl.length && d.sl[0] <= d.t - WIN) d.sl.shift(); if (d.sl.length < LIM) { d.sl.push(d.t); rec('sld', true); } else rec('sld', false); if (d.q < LIM) d.q++; else rec('lky', false); if (d.tk >= 1) { d.tk--; rec('tok', true); } else rec('tok', false); };
      d.acc += dt * v.r; while (d.acc >= 1) { d.acc--; one(); } if (d.burst > 0) { const n = Math.min(d.burst, Math.max(1, Math.round(dt * 60))); d.burst -= n; for (let i = 0; i < n; i++) one(); } d.plan = d.plan.filter(p => { if (d.t < p[0]) return true; for (let i = 0; i < p[1]; i++) one(); return false; });
      while (d.sl.length && d.sl[0] <= d.t - WIN) d.sl.shift();
      const lv = { fix: d.fc, sld: d.sl.length, lky: d.q, tok: Math.floor(d.tk + 1e-6) }, tx = { fix: '本窗口已用 ' + d.fc + ' / 8', sld: '最近 2 秒 ' + d.sl.length + ' / 8', lky: '排队 ' + d.q + ' 个，每秒漏 4 个', tok: '剩余令牌 ' + lv.tok + ' / 8' };
      ALG.forEach(([k]) => {
        const u = d.ui[k], ev = d.ev[k]; while (ev.length && ev[0][0] < d.t - 8) ev.shift(); if (u.lv !== lv[k]) { u.lv = lv[k]; u.c.forEach((c, j) => { const on = j < lv[k]; if (k === 'fix' || k === 'sld') c.set({ o: on ? 1 : 0.22 }); else c.set({ o: on ? 1 : 0 }); }); u.tx.label(tx[k]); }
        if (u.bar) u.bar.setAttribute('width', k === 'fix' ? 188 * ((d.t % WIN) / WIN) : 188); const X = t => u.x + 202 - ((d.t - t) / 8) * 188; let a = '', b = '', cnt = {}; ev.forEach(([t, ok]) => { const x = X(t).toFixed(1), key = (ok ? 'a' : 'b') + Math.round((t + 100) * 12); cnt[key] = (cnt[key] || 0) + 1; const h = Math.min(8, cnt[key]) * 5.5; if (ok) a += 'M' + x + ' ' + (260 - h).toFixed(1) + 'v3'; else b += 'M' + x + ' ' + (264 + h - 3).toFixed(1) + 'v3'; }); u.ok.setAttribute('d', a); u.no.setAttribute('d', b);
        const oks = ev.filter(e => e[1]).map(e => e[0]); let mx = 0; for (let i = 0, j = 0; i < oks.length; i++) { while (oks[i] - oks[j] >= WIN - 1e-6) j++; mx = Math.max(mx, i - j + 1); } d.peak[k] = mx; api.stat(k, mx + ' 个'); const nt = '通过 ' + d.n[k][0] + '，拒绝 ' + d.n[k][1]; if (u.ns !== nt) { u.ns = nt; u.nt.label(nt); }
      });
      if (d.kind && d.t - d.kt > 9) d.kind = null; const m = d.kind === 'b' ? '突发 20 个：两种窗口算法用完名额就拒绝；漏桶收下 8 个排队，输出仍是匀速；令牌桶==把攒下的令牌一次花完，立刻放行==，之后按速率恢复。' : d.kind === 'e' ? '第一波在窗口结束前，第二波在新窗口开始后，间隔只有 0.3 秒。==固定窗口两波全放行，2 秒内通过了 16 个==，是限制的两倍；滑动窗口始终不超过 8 个。' : v.r <= 4 ? '流量低于限制时，四种算法都全部放行。' : '持续超过每秒 4 个时，四种算法的长期放行速率==都是每秒 4 个==，区别只在怎么处理突发。'; if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- 熔断 ---------- */
  CS.demo('breaker', {
    type: 'sim', title: '一次服务雪崩', size: [920, 400],
    stats: [{ key: 'th', label: '线程占用', tone: 'orange' }, { key: 'b', label: '蓝色请求成功率', tone: 'blue' }, { key: 'p', label: '紫色请求', tone: 'purple' }, { key: 'st', label: '熔断器' }],
    controls: [{ type: 'toggle', key: 'bad', label: '服务 B 变慢', value: false }, { type: 'toggle', key: 'cb', label: '启用熔断', value: false, reset: true }],
    intro: '',
    init(s, v, api) {
      const d = (s.d = { t: 0, acc: 0, n: 0, busy: [], th: Array(20).fill(null), st: 'C', win: [], op: 0, probe: 0, rb: [], rp: [] });
      s.n.u = s.host(64, 130, 'user', { label: '用户', tone: 'blue', k: 1.1 }); s.panel(210, 40, 236, 236, '服务 A：20 个线程', { tone: 'orange' }); d.c = Array.from({ length: 20 }, (_, i) => s.box(244 + (i % 5) * 42, 92 + Math.floor(i / 5) * 46, 36, 36, { label: '', tone: 'gray', r: 5 }));
      if (v.cb) { s.n.k = s.host(585, 130, 'shield', { label: '熔断器', sub: '关闭', tone: 'green', k: 1.2 }); } s.n.b = s.host(800, 130, 'service', { label: '服务 B', sub: '响应 0.3 秒', tone: 'green', k: 1.35 });
      [['blue', '不需要 B 的请求，如浏览商品'], ['purple', '需要 B 的请求，如查推荐'], ['red', '被拒绝或失败']].forEach(([c, t], i) => { s.group(222 + i * 236, 326).tone(c).el.append(CS.S('circle', { r: 8, class: 'bx solid' })); s.text(236 + i * 236, 326, t, { size: 13, anchor: 'start' }); }); s.n.say = s.text(460, 368, '', { size: 16.5, weight: 700 });
    },
    tick(s, dt, v, api) {
      const d = s.d, lin = { ease: CS.EASE.lin, w: 16, h: 16, r: 8, pad: 0 }; d.t += dt; d.acc += dt * 11; if (d.bd !== v.bad) { d.bd = v.bad; s.n.b.tone(v.bad ? 'red' : 'green').sub(v.bad ? '响应 5 秒，超时' : '响应 0.3 秒'); }
      if (d.st === 'O' && d.t > d.op) { d.st = 'H'; d.probe = 0; }
      const res = (kind, ok) => { const a = kind ? d.rp : d.rb; a.push(ok ? 1 : 0); if (a.length > 24) a.shift(); };
      const mark = ok => { if (!v.cb) return; if (d.st === 'H') { if (ok) { if (++d.pok >= 3) { d.st = 'C'; d.win = []; } } else { d.st = 'O'; d.op = d.t + 4; } return; } if (d.st === 'C') { d.win.push(ok ? 0 : 1); if (d.win.length > 10) d.win.shift(); if (d.win.length >= 6 && d.win.reduce((a, b) => a + b, 0) / d.win.length > 0.5) { d.st = 'O'; d.op = d.t + 4; } } };
      const pos = i => [244 + (i % 5) * 42, 92 + Math.floor(i / 5) * 46];
      while (d.acc >= 1) {
        d.acc--; const need = d.n++ % 5 < 2 ? 0 : 1, y = 130 + (Math.random() - 0.5) * 50;
        s.fly([92, y], [212, y], { tone: need ? 'purple' : 'blue', ms: 340, ...lin }).then(() => {
          if (d !== s.d) return; const i = d.th.indexOf(null); if (i < 0) { res(need, false); s.cross(206, y).out(300); return; } const job = (d.th[i] = { need, end: 0 }); if (!need) { job.end = d.t + 0.25; return; }
          let pass = true; if (v.cb) { if (d.st === 'O') pass = false; else if (d.st === 'H') { if (d.probe < 3) { d.probe++; if (d.probe === 1) d.pok = 0; } else pass = false; } } if (!pass) { job.end = d.t + 0.08; job.fb = 1; s.fly(pos(i), [550, 130], { tone: 'yellow', ms: 260, ...lin }); return; }
          job.end = 1e9; s.fly(pos(i), [765, 130 + (Math.random() - 0.5) * 30], { tone: 'purple', ms: 380, ...lin }).then(() => { if (d !== s.d) return; const slow = v.bad; job.to = slow; job.end = d.t + (slow ? 3 : 0.3); });
        });
      }
      d.th.forEach((j, i) => { if (j && d.t >= j.end) { d.th[i] = null; if (j.need && !j.fb) mark(!j.to); res(j.need, j.need ? (j.fb ? 0.5 : !j.to) : true); j = null; } const tn = !j ? 'gray' : j.need ? (j.fb ? 'yellow' : 'purple') : 'blue'; if (d.c[i]._t !== tn) { d.c[i]._t = tn; d.c[i].tone(tn).set({ o: j ? 1 : 0.4 }); } });
      const used = d.th.filter(Boolean).length, avg = a => (a.length ? Math.round((a.reduce((x, y) => x + (y ? 1 : 0), 0) / a.length) * 100) + '%' : '–'); d.us = d.us == null ? used : d.us * 0.8 + used * 0.2;
      if (v.cb && d.ks !== d.st) { d.ks = d.st; s.n.k.sub({ C: '关闭：正常放行', O: '打开：直接降级', H: '半开：试探中' }[d.st]).tone({ C: 'green', O: 'red', H: 'yellow' }[d.st]); if (!s.instant) s.n.k.pulse(1); }
      const full = used >= 20; d.fullT = full ? d.t : d.fullT; const dead = d.fullT && d.t - d.fullT < 1.2; if (d.dd !== dead) { d.dd = dead; s.n.say.label(dead ? '线程耗尽，服务 A 也不可用了' : '').tone('red'); }
      api.stat('th', used + ' / 20'); api.stat('b', avg(d.rb)); api.stat('p', !v.bad ? '正常' : v.cb && d.st !== 'C' ? '已降级' : '超时'); api.stat('st', !v.cb ? '未启用' : { C: '关闭', O: '打开', H: '半开' }[d.st]);
      const m = !v.bad ? (v.cb ? '一切正常，熔断器关闭（注意：==关闭表示电路接通==，和电闸一样）。让服务 B 变慢试试。' : '一切正常，线程用完就还。打开「服务 B 变慢」。') : !v.cb ? '紫色请求占着线程等 B，20 个线程很快全被占满。==连完全不需要 B 的蓝色请求也被拒绝==，故障就这样蔓延开了。' : d.st === 'O' ? '失败率过高，熔断器打开。紫色请求==不再等 B，立刻返回降级数据==，线程马上释放，蓝色请求不受影响。' : d.st === 'H' ? '冷却时间到，放 3 个请求去试探。B 如果恢复了就关闭熔断器，否则继续打开。' : '正在统计失败率，超过 50% 就会打开。'; if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- 重试风暴 ---------- */
  CS.demo('retry', {
    type: 'sim', title: '200 个客户端同时重试', size: [920, 360],
    stats: [{ key: 'tot', label: '服务器收到的请求', tone: 'blue' }, { key: 'pk', label: '最高峰（每 0.25 秒）', tone: 'red' }, { key: 'left', label: '还没成功的客户端', tone: 'yellow' }, { key: 'fin', label: '全部成功用时', tone: 'green' }],
    controls: [{ type: 'seg', key: 'm', label: '策略', choices: [['fix', '固定间隔 1 秒'], ['exp', '指数退避'], ['jit', '指数退避 + 抖动']], value: 'fix', reset: true }],
    intro: '服务器每 0.25 秒最多处理 24 个请求，超出的会失败。',
    init(s, v) {
      const N = 200, CAP = 24, B = 0.25, T = 16, nb = T / B, seed = [...Array(N)].map((_, i) => ((i * 7919) % 997) / 997), all = Array.from({ length: nb }, () => []), ok = Array(nb).fill(0), bad = Array(nb).fill(0); let rng = 7; const rnd = () => (rng = (rng * 16807) % 2147483647) / 2147483647;
      seed.forEach((x, i) => all[Math.floor((x * 0.24) / B)].push({ i, n: 0, t: x * 0.24 })); let left = N, fin = null; for (let b = 0; b < nb; b++) { const a = all[b].sort((x, y) => x.t - y.t); a.forEach((r, j) => { const up = b * B >= 3, good = up && j < CAP; if (good) { ok[b]++; left--; if (!left) fin = (b + 1) * B; } else { bad[b]++; const base = Math.min(4, 0.5 * 2 ** r.n), w = v.m === 'fix' ? 1 : v.m === 'exp' ? base * 1.0 : base * 2 * rnd(), nt = r.t + Math.max(0.05, w), k = Math.floor(nt / B); if (k < nb) all[Math.max(k, b + 1)].push({ i: r.i, n: r.n + 1, t: nt }); } }); }
      const d = (s.d = { t: 0, ok, bad, nb, fin, N, B, bars: [] }); d.X = b => 62 + (b / nb) * 830; d.Y = n => 300 - Math.min(n, 210) * 1.18; for (const y of [0, 50, 100, 150, 200]) { s.line(62, d.Y(y), 892, d.Y(y), { tone: 'gray', lw: 1, dash: y > 0, layer: 'back' }); s.text(54, d.Y(y), y, { size: 12.5, anchor: 'end', cls: 'mut' }); } for (let i = 0; i <= T; i += 2) s.text(d.X(i / B), 318, i + ' 秒', { size: 12.5, cls: 'mut' });
      s.panel(62, 44, d.X(3 / B) - 62, 256, '', { tone: 'red', layer: 'back' }); s.text((62 + d.X(3 / B)) / 2, 340, '服务器宕机的 3 秒', { size: 13, tone: 'red', weight: 600 }); s.line(62, d.Y(CAP), 892, d.Y(CAP), { tone: 'red', lw: 2.2 }); s.text(890, d.Y(CAP) - 11, '处理能力 24', { size: 13, anchor: 'end', tone: 'red', weight: 600, cls: 'halo' }); s.text(62, 24, '每 0.25 秒收到的请求数', { size: 13, anchor: 'start', weight: 600 });
      const w = 830 / nb - 2.5; for (let b = 0; b < nb; b++) { const mk = (y0, n, c) => { if (!n) return null; const r = CS.S('rect', { x: d.X(b) + 1, y: d.Y(y0 + n), width: w, height: d.Y(y0) - d.Y(y0 + n), rx: 1.5, class: 'bar' }, CS.S('g', { class: 't-' + c }, s.mid)); r.style.opacity = 0; return r; }; d.bars.push([mk(0, ok[b], 'green'), mk(ok[b], bad[b], 'orange')]); } s.text(700, 24, '绿色 = 成功　橙色 = 失败后会再来', { size: 13, cls: 'mut' }); d.head = s.line(62, 44, 62, 300, { tone: 'ink', lw: 1.5 }); d.at = 0; d.tot = 0; d.pk = 0; d.sv = 0;
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t = Math.min(16, d.t + dt * 1.6); d.head.set({ x: (d.t / 16) * 830 }); while (d.at < d.nb && (d.at + 1) * d.B <= d.t + 1e-6) { d.bars[d.at].forEach(r => r && (r.style.opacity = 1)); const n = d.ok[d.at] + d.bad[d.at]; d.tot += n; d.sv += d.ok[d.at]; if (d.at > 1) d.pk = Math.max(d.pk, n); d.at++; }
      api.stat('tot', d.tot); api.stat('pk', d.pk); api.stat('left', d.N - d.sv); api.stat('fin', d.sv >= d.N ? d.fin.toFixed(1) + ' 秒' : '–');
      const m = d.t < 3 ? '服务器宕机中，所有请求都失败，客户端开始重试。' : { fix: '所有客户端==步调一致==，每秒整齐地打来一波。每波只有 24 个能成功，其余时间服务器完全空闲。', exp: '间隔越来越长，总请求数少了，但==仍然挤在同一时刻==，波峰一样高。', jit: '每个客户端的等待时间都是随机的，请求==均匀地摊开==，服务器一直有活干，又不会被冲垮。' }[v.m]; if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- 负载均衡 ---------- */
  CS.demo('lb', {
    type: 'sim', title: '五种分配方式', size: [920, 420],
    stats: [{ key: 'w', label: '平均等待', tone: 'blue' }, { key: 'q', label: '最长的队列', tone: 'red' }, { key: 'd', label: '各台分到的比例', tone: 'purple' }],
    controls: [{ type: 'seg', key: 'm', label: '算法', choices: [['rr', '轮询'], ['wrr', '加权轮询'], ['rd', '随机'], ['lc', '最少连接'], ['p2', '两次随机']], value: 'rr', reset: true }, { type: 'range', key: 'r', label: '每秒请求', min: 4, max: 16, step: 1, value: 11 }, { type: 'toggle', key: 'slow', label: 'S1 突然变慢', value: false }],
    intro: '',
    init(s) {
      const d = (s.d = { t: 0, acc: 0, i: 0, cw: [0, 0, 0, 0], wait: [], S: [[6, 'S1', 'blue'], [4, 'S2', 'green'], [3, 'S3', 'orange'], [1.6, 'S4', 'purple']].map(([mu, n, c], i) => ({ mu, n, c, q: [], work: 0, cnt: 0, cells: [], y: 70 + i * 94 })) });
      s.n.u = s.host(60, 211, 'user', { label: '请求', tone: 'blue', k: 1.1 }); s.n.l = s.host(230, 211, 'lb', { label: '负载均衡', tone: 'yellow', k: 1.35 }); s.link(s.n.u, s.n.l, { dash: true });
      d.S.forEach(x => { x.h = s.host(520, x.y, 'server', { label: x.n, sub: '每秒处理 ' + x.mu, tone: x.c, k: 0.95 }); s.line(266, 211, 486, x.y, { tone: 'gray', dash: true, lw: 1.4, layer: 'back' }); x.cells = Array.from({ length: 16 }, (_, j) => { const g = s.group(576 + j * 18, x.y).tone(x.c); CS.S('rect', { x: -7, y: -14, width: 14, height: 28, rx: 3, class: 'bx' }, g.el); g.set({ o: 0 }); return g; }); x.tx = s.text(908, x.y, '', { size: 13, anchor: 'end', cls: 'halo', weight: 600 }); });
    },
    change(k, s, v) { if (k !== 'slow') return; const x = s.d.S[0]; x.mu = v.slow ? 0.8 : 6; x.h.sub('每秒处理 ' + x.mu).tone(v.slow ? 'red' : 'blue'); },
    tick(s, dt, v, api) {
      const d = s.d, S = d.S, lin = { ease: CS.EASE.lin, w: 15, h: 15, r: 8, pad: 0 }, load = x => x.q.length + (x.fly || 0); d.t += dt; if (v.slow && S[0].mu > 1) this.change('slow', s, v); d.acc += dt * v.r;
      const pick = () => { if (v.m === 'rr') return S[d.i++ % 4]; if (v.m === 'rd') return S[Math.floor(Math.random() * 4)]; if (v.m === 'lc') return S.reduce((a, b) => (load(b) < load(a) ? b : a)); if (v.m === 'p2') { const a = Math.floor(Math.random() * 4), b = (a + 1 + Math.floor(Math.random() * 3)) % 4; return load(S[a]) <= load(S[b]) ? S[a] : S[b]; } const W = [6, 4, 3, 1.6], tot = 14.6; let b = 0; W.forEach((w, i) => { d.cw[i] += w; if (d.cw[i] > d.cw[b]) b = i; }); d.cw[b] -= tot; return S[b]; };
      while (d.acc >= 1) { d.acc--; const x = pick(), t0 = d.t; x.cnt++; x.fly = (x.fly || 0) + 1; s.fly([92, 211], [226, 211], { tone: 'blue', ms: 260, ...lin }).then(() => s.fly([258, 211], [490, x.y], { tone: x.c, ms: 420, ...lin })).then(() => { if (d !== s.d) return; x.fly--; x.q.push(d.t); }); }
      S.forEach(x => { x.work = x.q.length ? x.work + dt * x.mu : 0; while (x.work >= 1 && x.q.length) { x.work--; d.wait.push(d.t - x.q.shift()); if (d.wait.length > 60) d.wait.shift(); } const n = Math.min(16, x.q.length); if (x.sh !== n) { x.sh = n; x.cells.forEach((c, j) => c.set({ o: j < n ? 1 : 0 })); } const tx = x.q.length > 16 ? '共 ' + x.q.length : ''; if (x.ts !== tx) { x.ts = tx; x.tx.label(tx); } });
      const tot = S.reduce((a, x) => a + x.cnt, 0) || 1, aw = d.wait.length ? d.wait.reduce((a, b) => a + b, 0) / d.wait.length : 0; if (!d.lt || d.t - d.lt > 0.3) { d.lt = d.t; api.stat('w', aw.toFixed(1) + ' 秒'); api.stat('q', Math.max(...S.map(x => x.q.length))); api.stat('d', S.map(x => Math.round((x.cnt / tot) * 100)).join(' : ')); }
      const m = v.slow && v.m === 'wrr' ? '权重是事先配好的，==不知道 S1 已经变慢了==，仍然把最多的请求给它。静态算法应付不了动态变化。' : v.slow && (v.m === 'lc' || v.m === 'p2') ? 'S1 变慢后积压增多，新请求==自动绕开它==。根据实时负载来选，才能适应变化。' : { rr: '每台分到一样多，但 S4 处理得慢，==队列越积越长==，S1 却经常闲着。', wrr: '按处理能力 6 : 4 : 3 : 1.6 分配，各台都不积压。再打开「S1 突然变慢」试试。', rd: '和轮询类似，长期看是平均分配，短期还会有波动，同样不考虑机器快慢。', lc: '总是选手上请求最少的那台。快的机器处理完得快，自然分到更多。', p2: '随机挑两台，选较空闲的那台。只看两台，效果却和最少连接差不多。' }[v.m]; if (m !== d.m) { d.m = m; api.log(m); }
    },
  });
})();
