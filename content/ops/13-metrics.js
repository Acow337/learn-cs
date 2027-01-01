(() => {
  const CS = window.CS, { el, S } = CS;

  CS.chapter({
    id: 'ops-metrics', line: 'D', no: 13, freq: 3,
    name: '监控与告警：Prometheus', short: '监控与告警', en: 'Monitoring & Alerting', kw: 'Prometheus PromQL Counter Gauge Histogram Summary rate irate increase histogram_quantile P99 分位数 pull push Pushgateway 服务发现 高基数 cardinality 标签 Alertmanager for 分组 抑制 静默 group_wait 黄金信号 RED USE Grafana 告警风暴 Watchdog 原生直方图 native histogram',
    sum: '数字怎么来，P99 准不准，告警怎么才不会半夜乱叫。',
    lead: '监控要回答的只有两个问题：==现在有没有出事==，==出在哪里==。难的不是把数字存下来，而是看懂它，以及只在该叫人的时候叫人。',
    tldr: [
      '指标就是「一串带标签的数字，每隔几秒记一次」。便宜，适合看趋势、做告警。',
      'Prometheus 默认是==它来拉==，不是应用推。拉不到，本身就是一条重要信息。',
      '**Counter** 只涨不跌，要用 {rate()} 看速度；**Gauge** 可涨可跌，直接看。',
      '进程重启后计数器归零，{rate()} ==认得出来==，会自动补上。',
      'P99 是从桶里==按比例估算==的，桶划得不对，误差能有好几成。',
      '每台机器的 P99 ==不能取平均==，要先把桶加起来，再算一次。',
      '标签的取值不能太多。加一个用户 ID，==几万条序列会变成几百亿条==。',
      '告警看==用户感觉到的症状==，加上 {for} 过滤抖动，再用分组和抑制挡住告警风暴。',
    ],
    body: String.raw`
## 先想清楚：该看哪几个数

[部署那一站](#deploy)讲过，指标、日志、链路各管一段。指标最便宜，所以由它来==发现问题==。一个服务刚上线，不知道看什么，就先看这四个，它们叫「四个黄金信号」：

| 信号 | 看什么 | 举例 |
|---|---|---|
| **延迟** | 一个请求要多久 | P99 耗时。成功和失败的==要分开看== |
| **流量** | 有多少请求 | 每秒请求数 |
| **错误** | 多少比例失败了 | 5xx 的占比 |
| **饱和度** | 还剩多少余量 | 内存、线程池、连接池用了多少 |

前三个说明==用户现在好不好==，最后一个说明==还能好多久==。

## 数据怎么来的

应用开一个网页，把当前的数字摆在上面。Prometheus 每隔一会儿（常见 15 秒）来看一眼，记下来：

~~~http GET /metrics
http_requests_total{method="GET",code="200"} 10234
http_requests_total{method="GET",code="500"} 17
process_open_fds 143
~~~

大括号里的叫标签。==每一种不同的标签组合，就是一条单独的时间序列==，这句话后面会用到。

| 类型 | 特点 | 怎么用 | 例子 |
|---|---|---|---|
| **Counter** | 只涨不跌，重启归零 | 必须配 {rate()} | 请求总数、错误总数 |
| **Gauge** | 可涨可跌 | 直接看 | 内存、排队长度 |
| **Histogram** | 分桶计数 | 在服务端算 P99，==多台能合并== | 请求耗时 |
| **Summary** | 应用自己算好 P99 | 直接看，==多台不能合并== | 请求耗时 |

Counter 只会涨，直接画出来是一条斜线，看不出什么。真正想知道的是它==涨得多快==：

@demo ops-rate

:::warn 先 rate，再 sum
要写 {sum(rate(x[5m]))}，不能反过来。先加起来，某一台重启归零时，总数只是少了一截，{rate()} 就分不清是重启还是别的，==算出来的数会错==。
:::

## P99 是估出来的

应用不可能把每个请求的耗时都交给 Prometheus，所以先分桶：0.1 秒以内几个，0.25 秒以内几个……最后只知道每个桶里有几个。==桶里面怎么分布，它不知道，就当作是均匀的==。

@demo ops-quantile

新的**原生直方图**会自动分出又密又窄的桶，而且一整张直方图只占一条序列。从 Prometheus 3.8 起它是稳定功能，需要自己打开。

再看一个更常见的错误：每台机器都有一个 P99，把它们平均一下。

@demo ops-avgp99

:::key 平均数和 P99 都会骗人，方式不一样
平均耗时会把少数很慢的请求==摊平==，看着永远不错。

P99 看着只影响 1% 的请求，可是打开一个页面往往要发几十个请求。发 50 个，==至少碰上一次慢的概率是 39%==（1 − 0.99⁵⁰）。
:::

## 标签不能随便加

标签是相乘的关系。5 种方法 × 8 种状态码 × 40 个接口 × 20 台机器，已经是 3 万多条序列。再加一个标签呢？

@demo ops-card

:::tip 怎么判断能不能做标签
问自己：==它的取值能不能数得过来，而且不会一直变多==？

- 可以：方法、状态码、机房、版本、接口的==模板==（{/users/:id}）
- 不可以：用户 ID、订单号、IP、带参数的原始网址、报错的原文

想按用户查，那是[日志和链路](#ops-logs)的工作。
:::

## 告警：什么时候该叫醒人

:::key 好告警的三条标准
1. 说的是==用户感觉到的症状==。「下单失败率 5%」比「CPU 90%」有用得多
2. 收到的人==马上能做点什么==。什么都不用做的，放到报表里，别叫醒人
3. 里面带着链接：看板、处理手册、最近一次发布
:::

一超过线就响，抖一下也响，很快就没人看了。所以 Prometheus 有一个 {for}：==连续超过这么久，才算数==。它该设多长？

@demo ops-for

真出大事的时候，另一个问题来了：一台交换机坏了，几十条告警同时响。

@demo ops-storm

固定的阈值和 {for} 总是顾此失彼。更好的办法是按「错误预算烧得多快」来告警，见 [SLO 那一站](#ops-sre)。

:::deep 监控自己挂了，谁来告诉你
没有告警，可能是一切正常，也可能是==监控已经死了==。

常用的办法是故意配一条==永远在响==的告警（通常叫 Watchdog），发给外面的另一个系统。那个系统的规则正好相反：==收不到，才报警==。

另外，用 {up == 0} 发现「拉不到数据」的机器，用 {absent()} 发现「整个指标都没有了」。
:::

:::deep 一台 Prometheus 不够用怎么办
它把数据存在本机，==不是集群==，默认留 15 天，平均每个数据点只占 1 到 2 个字节。

- **高可用**：两台配置一模一样，各拉各的，都把告警发给 Alertmanager，由它去重
- **数据太多**：按业务拆成几套，或者用 Thanos、Mimir、VictoriaMetrics 这类能横向扩展的
- **想存几年**：通过 remote write 送到长期存储
:::
`,
    myths: [
      { s: '把每台机器的 P99 取平均，就是整个服务的 P99。', v: false, w: '百分位数==不能平均==。要把各台的桶先加起来，再算一次。平均出来的数没有任何意义，可能偏高，也可能偏低。' },
      { s: '进程一重启，计数器归零，rate() 会算出负数。', v: false, w: '它发现数字变小，就==当作是重启==，把重启前的值补回去。真正会错的是先 {sum} 再 {rate}。' },
      { s: '用 increase() 算「5 分钟内有几次错误」，结果可能是小数。', v: true, w: '采样点很少正好落在窗口两端，它会==按比例往两头延伸==，所以整数会变成小数。' },
      { s: '给指标加上用户 ID 标签，排查更方便，所以应该加。', v: false, w: '每个用户都会变成一批新的时间序列，内存很快撑爆。按用户查，要用日志和链路。' },
    ],
    qa: [
      { lv: 3, q: 'Prometheus 为什么用「拉」，而不是让应用主动推？', a: '- **拉不到就知道它挂了**：每次拉都会自动记一个 {up}，推的话分不清「没事」和「死了」\n- **应用更简单**：只管把数字摆出来，不用知道监控在哪里\n- **节奏由监控掌握**：不会被一大群应用同时推垮\n- **好调试**：浏览器打开 {/metrics} 就能看\n\n官方自己的说法是：拉比推==稍微好一点==，但不是选型的关键。', f: [
        { q: '跑几秒就结束的定时任务，拉不到怎么办？', a: '让它结束前把结果推到 **Pushgateway**，Prometheus 再来拉。只适合这种「整个服务的批处理结果」。\n\n不要拿它给普通服务用：==它从不忘记==，机器下线了，旧数字还一直摆在那里；它自己也成了单点。' },
        { q: 'Kubernetes 里 Pod 随时在变，它怎么知道去拉谁？', a: '靠**服务发现**。Prometheus 盯着 API Server，Pod 一出现就加进名单，一删除就去掉，顺便把 Pod 的名字、命名空间变成标签。不用手写 IP。' },
      ] },
      { lv: 3, q: 'Counter、Gauge、Histogram、Summary 有什么区别？', a: '- **Counter**：只涨不跌，数「发生过多少次」\n- **Gauge**：可涨可跌，记「现在是多少」\n- **Histogram**：分桶计数，==在 Prometheus 里算 P99，能跨机器合并==\n- **Summary**：应用自己算好 P99 再交出来，准，但是==不能合并==\n\n一个简单的判断：==数字会变小吗==？会，就用 Gauge。', f: [
        { q: 'Histogram 和 Summary 怎么选？', a: '服务有好几台机器，就选 **Histogram**，因为要看整体的 P99。只有一台，又想要很准，才考虑 Summary。绝大多数情况选 Histogram。' },
        { q: '为什么 Gauge 不能用 rate()？', a: '{rate()} 看到数字变小，会当成重启来补。内存从 8 GB 降到 4 GB，本来是好事，会被算成==猛涨了 4 GB==。Gauge 要看变化用 {delta()} 或 {deriv()}。' },
      ] },
      { lv: 3, q: 'Prometheus 里的 P99 是怎么算出来的？准吗？', a: '1. 每个桶记着「不超过这个值的有几个」\n2. 找到第 99% 个请求落在哪个桶里\n3. ==假设桶里均匀分布==，按比例算出位置\n\n所以误差取决于桶有多宽。真实值都在 0.32 秒左右，桶是 0.3 到 0.45，P95 就会算成 0.44 秒。==在你最关心的数字附近，把桶划密一点==。', f: [
        { q: '为什么不同机器的 P99 不能取平均？', a: '因为它是「排在第几位」，不是「量」。一台机器只有 50 个请求，另一台有 9000 个，平均的时候却一样重要。\n\n正确写法是先合并桶：{histogram_quantile(0.99, sum by (le) (rate(x_bucket[5m])))}。' },
        { q: '所有请求都超过了最大的桶，会算出什么？', a: '会返回==最大那个桶的边界==。默认最大 10 秒，那么不管真实是 11 秒还是 60 秒，图上都是一条 10 秒的平线。看到 P99 卡在一个整数上不动，就要怀疑是桶不够大。' },
        { q: '平均耗时只有 50 毫秒，用户还是说慢，为什么？', a: '平均数把慢的摊平了。而且一个页面要发很多请求，==最慢的那个决定用户的感受==。应该看 P95、P99，再按接口、按地区拆开看。' },
      ] },
      { lv: 2, q: 'rate() 和 irate() 有什么区别？窗口设多大？', a: '- {rate()}：看整个窗口的平均速度，平滑，==告警用它==\n- {irate()}：只看最后两个点，灵敏但是抖，只适合临时看图\n\n窗口==至少要有 4 个抓取周期==。15 秒抓一次，就至少 1 分钟。太短，偶尔漏抓一次就算不出来；太长，尖峰被抹平。', f: [
        { q: '为什么用 increase() 算出来的错误次数是 4.2？', a: '采样点落在窗口里面，不是正好在两端。它算出中间这段涨了多少，再==按比例延伸到整个窗口==，于是就有了小数。它本来就是估算，要精确的次数，去查日志或数据库。' },
      ] },
      { lv: 3, q: '什么是高基数问题？', a: '标签的取值太多，时间序列的数量就会爆炸。序列数是==所有标签取值个数的乘积==，每一条都要占内存，即使只记过一个点。\n\n典型的错误是把用户 ID、原始网址、报错原文放进标签。后果是 Prometheus 内存暴涨，被系统杀掉，==全公司的监控一起没了==。', f: [
        { q: '已经爆了，怎么救？', a: '1. 先找出是哪个指标、哪个标签：Prometheus 自带的 TSDB 状态页会列出最多的\n2. 在抓取配置里用 {metric_relabel_configs} 把这个标签去掉，==不用等应用发版==\n3. 给每个目标设 {sample_limit}，超过就拒收，以后只会坏一个，不会全坏' },
        { q: '业务就是想看每个大客户的数据，怎么办？', a: '只给==数量有限的大客户==加标签，其他的合并成「其他」。或者把明细放进日志、数据仓库，那边本来就是为这种查询设计的。' },
      ] },
      { lv: 3, q: '怎么设计告警，才不会天天乱响？', a: '1. 按==用户的症状==告警，不按原因：看失败率和延迟，不看 CPU\n2. 加 {for}，过滤几分钟内自己好的抖动\n3. 分级：要马上处理的才打电话，其余的发到群里或工单\n4. 每条都有负责人和处理手册\n5. 定期回看：==响了却没人动手的，要么改，要么删==', f: [
        { q: '一台交换机坏了，来了几百条告警，怎么办？', a: '- **分组**：同一类的合成一条，里面列出是哪些机器\n- **抑制**：「交换机断了」在响的时候，压住它下面所有机器的告警\n- **静默**：计划内的维护，提前关掉一段时间\n\n默认会先等 30 秒凑一凑，再发第一条。' },
        { q: '为什么说太多告警比没有告警还危险？', a: '人会==学会忽略==。每天响 200 次，都不用管，第 201 次是真的，也会被划掉。所以宁可少而准。' },
      ] },
      { lv: 2, q: '一个新服务上线，你会监控哪些东西？', a: '先是四个黄金信号：延迟、流量、错误、饱和度。再加上：\n- 它依赖的下游：每个下游单独看耗时和失败率\n- 业务指标：==每分钟下单数==，很多故障在技术指标上看不出来，业务量却掉了一半\n- 发布标记：图上画出每次发布的时间，一眼看出是不是发布引起的', f: [
        { q: 'RED 和 USE 又是什么？', a: '- **RED**：Rate、Errors、Duration，看==服务==\n- **USE**：Utilization、Saturation、Errors，看==资源==，比如 CPU、磁盘、连接池\n\n先用 RED 发现哪个服务不对，再用 [USE](#os-debug) 找是哪种资源不够。' },
      ] },
      { lv: 1, q: 'Prometheus 怎么做高可用？', a: '两台配置完全一样，==各拉各的，互相不知道对方存在==。两台都把告警发给 Alertmanager，由它去重。Alertmanager 自己也部署三台，之间同步「这条已经发过了」。\n\n注意要让 Prometheus 直接连每一台 Alertmanager，==前面不要放负载均衡==，否则有的收得到，有的收不到。', f: [
        { q: '两台 Prometheus 的数据会不一样吗？', a: '会有细微差别，因为拉的时刻不同。看趋势没影响。需要统一视图时，由 Thanos 这类工具在查询的时候去重合并。' },
      ] },
    ],
    refs: [
      ['Prometheus：rate、irate、increase', 'https://prometheus.io/docs/prometheus/latest/querying/functions/'],
      ['Prometheus 源码：rate 怎么外推', 'https://github.com/prometheus/prometheus/blob/main/promql/functions.go'],
      ['Prometheus：直方图与分位数的误差', 'https://prometheus.io/docs/practices/histograms/'],
      ['Prometheus：原生直方图', 'https://prometheus.io/docs/specs/native_histograms/'],
      ['Prometheus：不要滥用标签', 'https://prometheus.io/docs/practices/instrumentation/#do-not-overuse-labels'],
      ['Prometheus：什么时候用 Pushgateway', 'https://prometheus.io/docs/practices/pushing/'],
      ['Prometheus：存储', 'https://prometheus.io/docs/prometheus/latest/storage/'],
      ['Prometheus：告警规则与 for', 'https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/'],
      ['Alertmanager：分组、抑制、静默', 'https://prometheus.io/docs/alerting/latest/alertmanager/'],
      ['Alertmanager：高可用', 'https://prometheus.io/docs/alerting/latest/high_availability/'],
      ['Grafana：窗口至少四个抓取周期', 'https://grafana.com/docs/grafana/latest/datasources/prometheus/template-variables/'],
      ['Google SRE：四个黄金信号', 'https://sre.google/sre-book/monitoring-distributed-systems/'],
      ['Watchdog：永远在响的告警', 'https://runbooks.prometheus-operator.dev/runbooks/general/watchdog/'],
    ],
  });

  /* ---------- rate：照 Prometheus 源码 extrapolatedRate 的规则 ---------- */
  const CT = t => 20 * t + 80 * CS.clamp(t - 330, 0, 40), RS = 200, scrape = o => { const L = []; for (let t = 7; t <= 600; t += 15) { if (o.miss && t > 450 && t < 490) continue; L.push([t, Math.floor(o.reset && t >= RS ? CT(t) - CT(RS) : CT(t))]); } return L; };
  const rateOf = (L, end, w) => {
    const P = L.filter(p => p[0] > end - w && p[0] <= end), n = P.length; if (n < 2) return { P, v: null }; let inc = P[n - 1][1] - P[0][1], fix = 0; for (let i = 1; i < n; i++) if (P[i][1] < P[i - 1][1]) fix += P[i - 1][1]; inc += fix;
    const si = P[n - 1][0] - P[0][0], avg = si / (n - 1), th = avg * 1.1; let ds = P[0][0] - (end - w), de = end - P[n - 1][0]; if (ds >= th) ds = avg / 2; if (inc > 0 && P[0][1] >= 0) ds = Math.min(ds, si * (P[0][1] / inc)); if (de >= th) de = avg / 2; const all = inc * (si + ds + de) / si; return { P, inc, fix, si, ds, de, all, v: all / w };
  }, irateOf = (L, end, w) => { const P = L.filter(p => p[0] > end - w && p[0] <= end), n = P.length; if (n < 2) return null; const [a, b] = [P[n - 2], P[n - 1]]; return (b[1] < a[1] ? b[1] : b[1] - a[1]) / (b[0] - a[0]); };
  CS.demo('ops-rate', {
    type: 'widget', model: { scrape, rateOf, irateOf, CT }, title: '一条只涨的线，怎么看出每秒多少', intro: '真实流量是每秒 20 个，中间有 40 秒冲到每秒 100 个。每 15 秒抓一次，算法和 Prometheus 源码一致。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), svg = S('svg', { viewBox: '0 0 940 400', role: 'img', 'aria-label': '计数器和算出来的速度' }), stage = el('div.d-stage', { style: { border: '1px solid var(--rule)', borderRadius: '8px', margin: '12px 0' } }, el('div.d-svg', svg)), msg = el('div.w-msg', { 'aria-live': 'polite' }); stage.style.setProperty('--minw', '710px'); const s = new CS.Scene(svg, 940, 400), X = t => 60 + t / 600 * 860, Y1 = c => 190 - c / 15500 * 158, Y2 = r => 360 - r / 120 * 118; let nd = [];
      const bg = s.group(0, 0, { layer: 'back' }); [[32, 158], [242, 118]].forEach(([y, h]) => S('rect', { x: 60, y, width: 860, height: h, style: 'fill:var(--panel);stroke:var(--rule)' }, bg.el)); s.text(60, 20, '计数器的值（圆点是每次抓到的）', { size: 13.5, anchor: 'start', cls: 'mut' }); s.text(60, 230, '算出来的每秒请求数（虚线是真实流量）', { size: 13.5, anchor: 'start', cls: 'mut' }); for (let t = 0; t <= 600; t += 60) s.text(X(t), 382, t / 60 + ' 分', { size: 12.5, cls: 'mut' }); [0, 50, 100].forEach(r => s.text(52, Y2(r) + 4, String(r), { size: 12, anchor: 'end', cls: 'mut' }));
      const pth = (pts, tone, w, dash, g) => { const q = S('g', { class: 't-' + tone }, g.el); S('path', { d: pts.map((p, i) => (p[2] || !i ? 'M' : 'L') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(''), style: 'fill:none;stroke:var(--e);stroke-width:' + w + (dash ? ';stroke-dasharray:5 5' : '') }, q); };
      const draw = () => {
        nd.forEach(n => n.remove()); nd = []; const g = s.group(0, 0, { layer: 'mid' }), b = s.group(0, 0, { layer: 'back' }).tone('yellow'); nd.push(g, b); const L = scrape(v), r = rateOf(L, v.t, v.w), used = new Set(r.P);
        const x0 = X(Math.max(0, v.t - v.w)), x1 = X(v.t); [[32, 158], [242, 118]].forEach(([y, h]) => S('rect', { x: x0, y, width: Math.max(1, x1 - x0), height: h, style: 'fill:var(--f);opacity:.75' }, b.el)); pth(L.map((p, i) => [X(p[0]), Y1(p[1]), i && p[1] < L[i - 1][1]]), 'gray', 1.6, false, g);
        L.forEach(p => { const q = S('g', { class: 't-' + (used.has(p) ? 'blue' : 'gray') }, g.el); S('circle', { cx: X(p[0]), cy: Y1(p[1]), r: used.has(p) ? 5 : 2.8, style: 'fill:var(--e)' }, q); }); pth([[X(0), Y2(20)], [X(330), Y2(20)], [X(330), Y2(100)], [X(370), Y2(100)], [X(370), Y2(20)], [X(600), Y2(20)]], 'gray', 1.8, true, g);
        const pts = []; let brk = true; for (let t = 20; t <= 600; t += 3) { const y = v.fn === 'irate' ? irateOf(L, t, v.w) : rateOf(L, t, v.w).v; if (y == null) { brk = true; continue; } pts.push([X(t), Y2(Math.min(118, y)), brk]); brk = false; } if (pts.length) pth(pts, 'blue', 2.6, false, g); const now = v.fn === 'irate' ? irateOf(L, v.t, v.w) : r.v; if (now != null) { const q = S('g', { class: 't-red' }, g.el); S('circle', { cx: x1, cy: Y2(Math.min(118, now)), r: 5.5, style: 'fill:var(--e)' }, q); }
        const f = x => (Math.abs(x - Math.round(x)) < 0.05 ? String(Math.round(x)) : x.toFixed(1)), n = r.P.length; msg.innerHTML = CS.inline(n < 2 ? '黄色窗口里只有 ' + n + ' 个点，==至少要两个才能算==，所以图上是断的。把窗口调大：一般至少要 4 个抓取周期，也就是 1 分钟。' : v.fn === 'irate' ? '{irate} 只看窗口里==最后两个点==：每秒 **' + f(now) + '** 个。尖峰看得很清楚，但是一抖就跳，拿来告警会不停地响。' : '窗口里有 ' + n + ' 个点，第一个是 ' + r.P[0][1] + '，最后一个是 ' + r.P[n - 1][1] + '。' + (r.fix ? '中间数字变小了，==当作重启==，补上重启前的 ' + r.fix + '。最后一次抓取到重启之间的请求没被记下来，所以会偏低。' : '') + '涨了 ' + r.inc + ' 个，跨 ' + r.si + ' 秒；延伸到窗口两头，约 **' + f(r.all) + '** 个，除以 ' + v.w + ' 秒，就是每秒 **' + f(r.v) + '** 个。' + (v.w >= 300 && v.t > 335 && v.t < 640 ? '窗口太长，==每秒 100 的尖峰被抹成了小土包==。' : ''));
      };
      controls(bar, [{ type: 'seg', key: 'w', label: '窗口', value: 60, choices: [[20, '20 秒'], [60, '1 分钟'], [120, '2 分钟'], [300, '5 分钟']] }, { type: 'range', key: 't', label: '算哪个时刻', min: 60, max: 600, step: 5, value: 240, fmt: x => Math.floor(x / 60) + ' 分 ' + x % 60 + ' 秒' }, { type: 'seg', key: 'fn', label: '用哪个', value: 'rate', choices: [['rate', 'rate'], ['irate', 'irate']] }, { type: 'toggle', key: 'reset', label: '进程重启过', value: true }, { type: 'toggle', key: 'miss', label: '漏抓了三次', value: false }], v, draw); root.append(bar, stage, msg); draw(); return () => s.destroy();
    },
  });

  /* ---------- 分位数 ---------- */
  const probit = p => { const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239], b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572], c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783], d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416]; if (p < 0.02425) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); } if (p > 0.97575) return -probit(1 - p); const q = p - 0.5, r = q * q; return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1); };
  const logn = (n, m, sg) => Array.from({ length: n }, (_, i) => m * Math.exp(sg * probit((i + 0.5) / n))), srt = L => L.sort((a, b) => a - b), LAT = { ok: logn(4000, 0.06, 0.5), tail: srt([...logn(3880, 0.06, 0.5), ...logn(120, 1.3, 0.35)]), spike: logn(4000, 0.32, 0.012), huge: logn(4000, 18, 0.25) }, BUK = { def: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10], few: [0.1, 1, 10], dense: [0.025, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.325, 0.35, 0.4, 0.5, 0.75, 1, 1.5, 2, 3, 5, 10, 20, 30], nat: Array.from({ length: 110 }, (_, i) => Math.pow(2, (i - 64) / 8)) };
  const cumOf = (L, ub) => ub.map(u => L.filter(x => x <= u).length), trueQ = (L, q) => L[Math.max(0, Math.ceil(q * L.length) - 1)];
  const bq = (q, ub, cum, n, exp) => { const rank = q * n; let b = cum.findIndex(c => c >= rank); if (b < 0) return { v: ub[ub.length - 1], over: true, lo: ub[ub.length - 1], hi: Infinity, n: n - cum[cum.length - 1] }; const lo = b ? ub[b - 1] : 0, hi = ub[b], cnt = cum[b] - (b ? cum[b - 1] : 0), k = rank - (b ? cum[b - 1] : 0); return { v: exp && b ? Math.pow(2, Math.log2(lo) + (Math.log2(hi) - Math.log2(lo)) * k / cnt) : lo + (hi - lo) * k / cnt, lo, hi, n: cnt, k }; };
  const sec = x => (x < 0.9995 ? Math.round(x * 1000) + ' 毫秒' : +x.toFixed(2) + ' 秒');
  CS.demo('ops-quantile', {
    type: 'widget', model: { LAT, BUK, cumOf, bq, trueQ, logn, probit }, title: '桶划得对不对，P99 差很多', intro: '4000 个请求的真实耗时。竖线是桶的边界，黄色是 P99 落进去的那个桶。横轴是对数刻度。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), svg = S('svg', { viewBox: '0 0 940 280', role: 'img', 'aria-label': '耗时分布和桶' }), stage = el('div.d-stage', { style: { border: '1px solid var(--rule)', borderRadius: '8px', margin: '12px 0' } }, el('div.d-svg', svg)), tb = el('div.w-grid', { style: { gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); stage.style.setProperty('--minw', '660px'); const s = new CS.Scene(svg, 940, 280), X = x => 40 + CS.clamp((Math.log10(x) + 2.3) / 3.9, 0, 1) * 860; let nd = [];
      s.line(40, 236, 900, 236, { tone: 'gray', lw: 1.5 }); [[0.01, '10 毫秒'], [0.1, '100 毫秒'], [1, '1 秒'], [10, '10 秒']].forEach(([x, t]) => { s.line(X(x), 236, X(x), 242, { tone: 'gray', lw: 1.5 }); s.text(X(x), 262, t, { size: 13, cls: 'mut' }); });
      const draw = () => {
        nd.forEach(n => n.remove()); nd = []; const L = LAT[v.d], ub = BUK[v.b], cum = cumOf(L, ub), r = bq(v.q, ub, cum, L.length, v.b === 'nat'), T = trueQ(L, v.q), g = s.group(0, 0, { layer: 'mid' }), b = s.group(0, 0, { layer: 'back' }); nd.push(g, b); const lo = X(r.lo || 0.005), hi = r.hi === Infinity ? 900 : X(r.hi), y = S('g', { class: 't-yellow' }, b.el); S('rect', { x: lo, y: 40, width: Math.max(2, hi - lo), height: 196, style: 'fill:var(--f)' }, y);
        const N = 120, H = Array(N).fill(0); L.forEach(x => { H[CS.clamp(Math.floor((X(x) - 40) / 860 * N), 0, N - 1)]++; }); const mx = Math.max(...H), q = S('g', { class: 't-blue' }, g.el); H.forEach((h, i) => { if (h) S('rect', { x: 40 + i * 860 / N + 0.5, y: 236 - Math.max(2, h / mx * 150), width: 860 / N - 1, height: Math.max(2, h / mx * 150), style: 'fill:var(--e);opacity:.5' }, q); }); const k = S('g', { class: 't-gray' }, g.el); ub.forEach(u => { if (u > 0.005 && u < 40) S('line', { x1: X(u), y1: v.b === 'nat' ? 216 : 48, x2: X(u), y2: 236, style: 'stroke:var(--e);stroke-width:1.2;stroke-dasharray:3 3' }, k); });
        const xt = X(T), xe = X(r.v), left = xe < xt; nd.push(s.line(xt, 34, xt, 236, { tone: 'green', lw: 3 }), s.line(xe, 34, xe, 236, { tone: 'red', lw: 3 }), s.text(xt + (left ? 6 : -6), 24, '真实 ' + sec(T), { size: 14, tone: 'green', weight: 700, anchor: left ? 'start' : 'end' }), s.text(xe + (left ? -6 : 6), 24, '算出来 ' + sec(r.v), { size: 14, tone: 'red', weight: 700, anchor: left ? 'end' : 'start' }));
        const err = r.v / T - 1, c = (a, t, col) => el('div.w-cell', el('span', a), el('b', { style: col ? { color: col } : {} }, t)); tb.textContent = ''; tb.append(c('真实值', sec(T)), c('Prometheus 算出来', sec(r.v)), c('误差', (err >= 0 ? '+' : '−') + Math.abs(err * 100).toFixed(Math.abs(err) < 0.1 ? 1 : 0) + '%', Math.abs(err) > 0.15 ? 'var(--bad)' : 'var(--ok)'), c('占多少条序列', v.b === 'nat' ? '1 条' : ub.length + 3 + ' 条'));
        msg.innerHTML = CS.inline(r.over ? '所有请求都比最大的桶（' + sec(r.v) + '）还慢，它==只能回答最大的边界==。图上会是一条不动的平线，看着像是「稳定在 ' + sec(r.v) + '」。' : v.b === 'nat' ? '自动分桶，每个桶只比前一个宽 9%，==误差最多也就几个百分点==，不用提前猜该怎么划。' : '排在第 ' + (v.q * 100) + '% 位置的请求，落在 ' + sec(r.lo) + '到 ' + sec(r.hi) + '这个桶里。桶里有 ' + r.n + ' 个，排第 ' + Math.round(r.k) + ' 个，==当作均匀分布==，按比例得到 ' + sec(r.v) + '。' + (Math.abs(err) > 0.15 ? '可是它们其实都挤在一边。' : ''));
      };
      controls(bar, [{ type: 'seg', key: 'd', label: '真实情况', value: 'spike', choices: [['ok', '平稳'], ['tail', '有一小撮很慢'], ['spike', '都在 320 毫秒左右'], ['huge', '全都超过 10 秒']] }, { type: 'seg', key: 'b', label: '桶怎么划', value: 'def', choices: [['def', '默认的 11 个'], ['few', '只有 3 个'], ['dense', '自己加密'], ['nat', '原生直方图']] }, { type: 'seg', key: 'q', label: '看哪个', value: 0.99, choices: [[0.5, 'P50'], [0.95, 'P95'], [0.99, 'P99']] }], v, draw); root.append(bar, stage, tb, msg); draw(); return () => s.destroy();
    },
  });

  /* ---------- P99 不能平均 ---------- */
  const Phi = z => { const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2), e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2); return z >= 0 ? (1 + e) / 2 : (1 - e) / 2; };
  const mix = (na, nb, slow) => { const sg = 0.4, z = 2.3263478740408408, A = 0.05, B = slow ? 0.8 : 0.05, pa = A * Math.exp(sg * z), pb = B * Math.exp(sg * z); let lo = 0.001, hi = 20; for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2, F = (na * Phi(Math.log(m / A) / sg) + nb * Phi(Math.log(m / B) / sg)) / (na + nb); if (F < 0.99) lo = m; else hi = m; } return { pa, pb, avg: (pa + pb) / 2, wavg: (pa * na + pb * nb) / (na + nb), real: hi }; };
  CS.demo('ops-avgp99', {
    type: 'widget', model: { mix }, title: '两台机器的 P99，平均一下行不行', intro: 'A 一直很快。B 的磁盘坏了，每个请求都很慢。拖动 B 的流量，看哪个数字在变，哪个没变。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), box = el('div', { style: { display: 'grid', gap: '10px', margin: '14px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' });
      const row = (t, x, col, bold) => el('div', { style: { display: 'grid', gridTemplateColumns: 'clamp(106px, 27%, 190px) 1fr 84px', gap: '10px', alignItems: 'center', fontSize: '14.5px', fontWeight: bold ? 700 : 400 } }, el('span', t), el('div', { style: { height: '22px', background: 'var(--bg3)', borderRadius: '5px', overflow: 'hidden' } }, el('div', { style: { height: '100%', width: Math.min(100, x / 2.2 * 100) + '%', background: col, borderRadius: '5px', transition: 'width .2s' } })), el('b', { style: { font: '600 15px var(--num)' } }, sec(x)));
      const draw = () => { const r = mix(v.a, v.b, v.slow); box.textContent = ''; box.append(row('A 的 P99', r.pa, 'var(--ink3)'), row('B 的 P99', r.pb, 'var(--ink3)'), row('两个取平均', r.avg, 'var(--bad)', true), row('按流量加权平均', r.wavg, 'var(--bad)', true), row('真正的 P99', r.real, 'var(--ok)', true)); const sh = v.b / (v.a + v.b) * 100, f = r.avg / r.real; msg.innerHTML = CS.inline(!v.slow ? '两台一样快的时候，怎么算都对。==错误只在出事的时候才露出来==，偏偏那时候你最需要它是对的。' : 'B 只占 ' + sh.toFixed(1) + '% 的流量。' + (sh < 1 ? '不到 1%，所以 99% 的请求都在 ' + sec(r.real) + '以内；取平均却说要 ' + sec(r.avg) + '，==夸大了 ' + f.toFixed(1) + ' 倍==。' : f < 0.93 ? '真正的 P99 已经到了 ' + sec(r.real) + '，取平均==还停在 ' + sec(r.avg) + '，少说了==。' : f > 1.07 ? '取平均说 ' + sec(r.avg) + '，真正的是 ' + sec(r.real) + '。' : '这时候两个数碰巧差不多。再拖一下就又不对了。') + '取平均的结果==和流量完全没有关系==，这就是它错的原因。'); };
      controls(bar, [{ type: 'range', key: 'a', label: 'A 每分钟请求', min: 1000, max: 20000, step: 1000, value: 9000, fmt: x => x + ' 个' }, { type: 'range', key: 'b', label: 'B 每分钟请求', min: 50, max: 9000, step: 50, value: 50, fmt: x => x + ' 个' }, { type: 'toggle', key: 'slow', label: 'B 的磁盘坏了', value: true }], v, draw); root.append(bar, box, msg); draw();
    },
  });

  /* ---------- 标签基数 ---------- */
  const LB = [['method', '请求方法', 5, 1], ['code', '状态码', 8, 1], ['route', '接口模板', 40, 1], ['instance', '机器', 20, 1], ['version', '版本', 2, 0], ['region', '地区', 6, 0], ['client_ip', '用户 IP', 5e4, 0], ['user_id', '用户 ID', 1e6, 0], ['url', '原始网址', 5e6, 0]];
  const big = n => (n < 1e4 ? String(Math.round(n)) : n < 1e8 ? +(n / 1e4).toPrecision(3) + ' 万' : n < 1e12 ? +(n / 1e8).toPrecision(3) + ' 亿' : n < 1e16 ? +(n / 1e12).toPrecision(3) + ' 万亿' : '天文数字'), byt = b => { const U = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB']; let i = 0; while (b >= 1000 && i < 6) { b /= 1000; i++; } return b >= 1000 ? '天文数字' : +b.toPrecision(2) + ' ' + U[i]; };
  CS.demo('ops-card', {
    type: 'widget', model: { LB }, title: '点一点标签，看序列数怎么爆炸', intro: '按所有组合都出现过来算，是上限。磁盘按每 15 秒一个点、每个点 1.5 字节、保存 15 天估算。',
    mount(root) {
      const on = LB.map(l => !!l[3]); let hist = false; const chips = el('div.w-chips', { style: { margin: '0 0 12px' } }), eq = el('div', { style: { font: '600 15px/1.7 var(--mono)', color: 'var(--ink2)', overflowWrap: 'anywhere' } }), num = el('div', { style: { font: '700 34px/1.25 var(--num)', margin: '4px 0 12px' } }), tr = el('div', { style: { position: 'relative', height: '26px', borderRadius: '7px', overflow: 'hidden', background: 'linear-gradient(90deg, color-mix(in srgb, var(--ok) 40%, var(--panel)) 0 38.5%, color-mix(in srgb, var(--yellow-e, #c90) 40%, var(--panel)) 38.5% 53.8%, color-mix(in srgb, var(--bad) 40%, var(--panel)) 53.8%)' } }), pin = el('div', { style: { position: 'absolute', top: 0, bottom: 0, width: '5px', marginLeft: '-2px', background: 'var(--ink)', transition: 'left .3s' } }), lab = el('div', { style: { display: 'grid', gridTemplateColumns: '38.5% 15.3% 1fr', fontSize: '13px', color: 'var(--ink2)', margin: '4px 0 12px' } }, el('span', '10 万以内，很轻松'), el('span', '吃力'), el('span', { style: { textAlign: 'right' } }, '超过 1000 万，撑不住')), msg = el('div.w-msg', { 'aria-live': 'polite' }); tr.append(pin);
      const draw = () => {
        const U = LB.filter((l, i) => on[i]), n = U.reduce((a, l) => a * l[2], 1) * (hist ? 14 : 1); [...chips.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i < LB.length ? on[i] : hist))); eq.textContent = [...U.map(l => big(l[2]).replace(' ', '')), ...(hist ? ['14 个桶'] : [])].join(' × ') || '没有标签'; num.textContent = '= ' + big(n) + ' 条时间序列'; num.style.color = n > 1e7 ? 'var(--bad)' : n > 1e5 ? 'var(--ink)' : 'var(--ok)'; pin.style.left = CS.clamp(Math.log10(n) / 13 * 100, 0.4, 99.4) + '%'; const bad = U.filter(l => l[2] >= 5e4).map(l => l[1]);
        msg.innerHTML = CS.inline('存 15 天约 **' + byt(n * 5760 * 15 * 1.5) + '**，内存还要另算。' + (bad.length ? '罪魁祸首是==' + bad.join('、') + '==：取值太多，而且只会越来越多。去掉它，立刻回到正常。' : n > 1e7 ? '每个标签单独看都不大，==乘起来就吓人了==。' : n > 1e5 ? '还能用，但是已经要留意了。少一个标签，或者换成原生直方图。' : '每个标签的取值都数得过来，这样是健康的。试着加上「用户 ID」。'));
      };
      LB.forEach((l, i) => chips.append(el('button', { type: 'button', 'aria-pressed': 'false', onclick: () => { on[i] = !on[i]; draw(); } }, l[1] + ' ×' + big(l[2]).replace(' ', '')))); chips.append(el('button', { type: 'button', 'aria-pressed': 'false', onclick: () => { hist = !hist; draw(); } }, '换成直方图 ×14')); root.append(chips, eq, num, tr, lab, msg); draw();
    },
  });

  /* ---------- for 该设多长 ---------- */
  const INC = [[310, 324], [870, 930]], DAYD = (() => { let a = 20261231; const R = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }, L = Array.from({ length: 1440 }, () => 0.1 + R() * 0.25); for (let k = 0; k < 22; k++) { const c = 20 + Math.floor(R() * 1390), n = 1 + Math.floor(R() * (k % 6 ? 4 : 8)), h = 1 + R() * R() * 9; for (let i = c; i < Math.min(1440, c + n); i++) if (!INC.some(([x, y]) => i >= x - 12 && i < y + 12)) L[i] = Math.max(L[i], h * (0.8 + R() * 0.4)); } for (let i = 310; i < 324; i++) L[i] = 12 + R() * 6; for (let i = 870; i < 930; i++) L[i] = Math.min(8, 2.2 + (i - 870) * 1.5) + R() * 1.5; return L; })();
  const fires = (L, th, f) => { const out = []; let a = null, cur = null; L.forEach((x, t) => { if (x > th) { if (a == null) a = t; if (!cur && t - a >= f) { cur = [t, t]; out.push(cur); } if (cur) cur[1] = t; } else { a = null; cur = null; } }); return out; }, judge = (L, th, f) => { const F = fires(L, th, f); return { F, bad: F.filter(x => !INC.some(([a, b]) => x[0] >= a && x[0] < b + 2)).length, hit: INC.map(([a, b]) => { const x = F.find(x => x[0] >= a && x[0] < b); return x ? x[0] - a : null; }) }; };
  CS.demo('ops-for', {
    type: 'widget', model: { DAYD, fires, judge, INC }, title: '调两个旋钮：线画在哪，等多久', intro: '一整天的失败率，每分钟一个点。灰色背景是两次真的故障：一次 14 分钟，一次 1 小时。其余都是自己会好的抖动。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), svg = S('svg', { viewBox: '0 0 940 260', role: 'img', 'aria-label': '一天的失败率' }), stage = el('div.d-stage', { style: { border: '1px solid var(--rule)', borderRadius: '8px', margin: '12px 0' } }, el('div.d-svg', svg)), tb = el('div.w-grid', { style: { gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); stage.style.setProperty('--minw', '690px'); const s = new CS.Scene(svg, 940, 260), X = t => 50 + t / 1440 * 870, Y = x => 196 - Math.min(18, x) / 18 * 170; let nd = [];
      const bk = s.group(0, 0, { layer: 'back' }); INC.forEach(([a, b]) => S('rect', { x: X(a) - 1, y: 22, width: Math.max(8, X(b) - X(a)), height: 206, style: 'fill:var(--bg3)' }, bk.el)); s.line(50, 196, 920, 196, { tone: 'gray', lw: 1.5 }); [0, 6, 12, 18, 24].forEach(h => s.text(X(h * 60), 250, h + ' 点', { size: 13, cls: 'mut' })); [5, 10, 15].forEach(p => s.text(44, Y(p) + 4, p + '%', { size: 12.5, anchor: 'end', cls: 'mut' })); { const g = s.group(0, 0, { layer: 'mid' }).tone('blue'); S('path', { d: DAYD.map((x, t) => (t ? 'L' : 'M') + X(t).toFixed(1) + ' ' + Y(x).toFixed(1)).join(''), style: 'fill:none;stroke:var(--e);stroke-width:1.4' }, g.el); } s.text(44, 218, '告警', { size: 13, anchor: 'end', cls: 'mut' });
      const draw = () => {
        nd.forEach(n => n.remove()); nd = []; const r = judge(DAYD, v.th, v.f), g = s.group(0, 0, { layer: 'mid' }).tone('red'); nd.push(g, s.line(50, Y(v.th), 920, Y(v.th), { tone: 'red', lw: 1.8, dash: true })); r.F.forEach(([a, b]) => S('rect', { x: X(a), y: 206, width: Math.max(3, X(b + 1) - X(a)), height: 18, rx: 2, style: 'fill:var(--e)' }, g.el));
        const c = (a, t, ok) => el('div.w-cell', el('span', a), el('b', { style: { color: ok ? 'var(--ok)' : 'var(--bad)' } }, t)), h = x => (x == null ? '没有响' : x ? '第 ' + x + ' 分钟才响' : '马上就响'), [p, q] = r.hit; tb.textContent = ''; tb.append(c('白叫人的次数', r.bad + ' 次', r.bad <= 1), c('短的那次故障', h(p), p != null && p <= 5), c('长的那次故障', h(q), q != null && q <= 6));
        msg.innerHTML = CS.inline(p == null && q == null ? '两次故障都没有响。==安静不等于没事==。' : p == null ? '短的那次故障==整个漏掉了==：它只有 14 分钟，还没等够时间就结束了。用户却实实在在地受了 14 分钟的罪。' : r.bad > 8 ? '一天白叫 ' + r.bad + ' 次。用不了一周，==大家就学会不看了==。' : r.bad > 1 ? '好多了，但还是有 ' + r.bad + ' 次是抖动。再等久一点，或者把线抬高一点。' : (p > 8 || q > 8) ? '不乱叫了，可是真出事要等很久才知道。==每多等一分钟，用户就多受一分钟的罪==。' : '不错：几乎不乱叫，真出事几分钟内就知道。但是换一天、换一个服务，==这两个数又得重新调==。');
      };
      controls(bar, [{ type: 'range', key: 'th', label: '超过多少算异常', min: 0.5, max: 10, step: 0.5, value: 1, fmt: x => x.toFixed(1) + '%' }, { type: 'range', key: 'f', label: '持续多久才响（for）', min: 0, max: 20, step: 1, value: 0, fmt: x => x + ' 分钟' }], v, draw); root.append(bar, stage, tb, msg); draw(); return () => s.destroy();
    },
  });

  /* ---------- 告警风暴 ---------- */
  const stNew = () => ({ t: 0, down: null, A: [], G: {}, sent: [], n: 0 }), stBreak = d => { d.down = d.t; const add = (g, i, at) => d.A.push({ g, i, at, on: false }); add('sw', 0, d.t + 20); for (let i = 0; i < 24; i++) add('node', i, d.t + 60 + (i * 7) % 15); for (let i = 0; i < 8; i++) add('svc', i, d.t + 66 + (i * 5) % 13); };
  const stTick = (d, h, o) => { d.t += h; d.A.forEach(a => { if (!a.on && d.t >= a.at) { a.on = true; d.n++; const k = o.group ? a.g : a.g + a.i, G = d.G[k] || (d.G[k] = { k, g: a.g, m: [], next: d.t + 30, new: false }); G.m.push(a.i); G.new = true; } }); const sw = d.A.some(a => a.g === 'sw' && a.on); Object.values(d.G).forEach(G => { if (d.t < G.next) return; G.next += 300; if (!G.new || (o.inhibit && sw && G.g !== 'sw')) return; G.new = false; d.sent.push({ g: G.g, n: G.m.length, i: G.m[0], t: d.t }); }); return d; };
  const NAME = { sw: () => '交换机断了', node: m => (m.n > 1 ? m.n + ' 台机器失联' : '机器 ' + (m.i + 1) + ' 失联'), svc: m => (m.n > 1 ? m.n + ' 个服务调用失败' : '服务 ' + (m.i + 1) + ' 调用失败') };
  CS.demo('ops-storm', {
    type: 'sim', model: { stNew, stBreak, stTick }, title: '一台交换机坏了，手机会响几次', size: [980, 420], minW: 740,
    stats: [{ key: 'a', label: '正在响的告警', tone: 'orange' }, { key: 's', label: '手机响了', tone: 'red' }, { key: 't', label: '断开以后过了', tone: 'blue' }],
    controls: [{ type: 'button', label: '拔掉交换机', tone: 'red', act: (s, v, api) => { if (s.d.m.down != null) return; stBreak(s.d.m); s.d.sw.tone('red').sub('断电了'); api.log('交换机断了，下面 24 台机器和 8 个服务，==很快会一个接一个地报警==。时间按 8 倍快进。'); } }, { type: 'toggle', key: 'group', label: '按类别分组', value: false, reset: true }, { type: 'toggle', key: 'inhibit', label: '交换机断了就压住下面的', value: false, reset: true }],
    init(s, v, api) {
      s.d.m = stNew(); s.d.i = 0; s.d.end = false; s.d.sw = s.box(190, 50, 190, 54, { label: '交换机', sub: '正常', tone: 'green', size: 17, subMono: false }); s.panel(30, 96, 320, 214, '24 台机器'); s.d.nd = Array.from({ length: 24 }, (_, i) => s.box(68 + (i % 8) * 35, 152 + Math.floor(i / 8) * 57, 29, 42, { label: String(i + 1), tone: 'green', size: 12.5 })); s.panel(30, 318, 320, 88, '8 个服务'); s.d.sv = Array.from({ length: 8 }, (_, i) => s.box(68 + i * 35, 372, 29, 36, { label: String(i + 1), tone: 'green', size: 12.5 })); s.n.am = s.box(490, 206, 176, 92, { label: 'Alertmanager', sub: '先凑 30 秒再发', tone: 'purple', size: 17, subMono: false }); s.path('M356 206H396', { tone: 'gray', lw: 2 }); s.path('M584 206H628', { tone: 'gray', lw: 2 }); s.panel(634, 24, 316, 382, '值班的手机'); s.d.msgs = []; s.n.more = s.text(792, 388, '', { size: 14, tone: 'red', weight: 700 }); api.log('先什么开关都不打开，拔掉交换机看看。再依次打开「分组」和「压住下面的」，重新来一次。');
      api.stat('a', 0); api.stat('s', '0 次', 'green'); api.stat('t', '还没断');
    },
    tick(s, dt, v, api) {
      const D = s.d, d = D.m; let left = dt * 8; while (left > 1e-9) { const h = Math.min(0.5, left); left -= h; stTick(d, h, v); } if (d.down == null) return; d.A.forEach(a => { if (a.on && !a.seen) { a.seen = 1; if (a.g !== 'sw') (a.g === 'node' ? D.nd : D.sv)[a.i].tone('red'); } });
      while (D.i < d.sent.length) { const m = d.sent[D.i++]; if (D.msgs.length < 9) { const y = 76 + D.msgs.length * 34, c = s.chip(792, y, NAME[m.g](m), { tone: m.g === 'sw' ? 'yellow' : 'red', size: 14, w: 284 }); D.msgs.push(c); } else s.n.more.label('还有 ' + (d.sent.length - 9) + ' 条……'); }
      const T = d.t - d.down; if (T > 125 && !D.end) { D.end = true; const n = d.sent.length; api.log(n > 10 ? '手机响了 **' + n + '** 次，真正的原因埋在里面，==很难一眼找到==。打开「按类别分组」再来一次。' : n > 1 ? '分组以后只剩 **' + n + '** 条，每条里写着有哪些机器。但是后两条其实是==第一条的结果==，不用人去管。把「压住」也打开。' : '只响了 **1** 次，说的就是根本原因。其余 32 条还在系统里，想看随时能查，==只是不来打扰你==。'); }
      api.stat('a', d.A.filter(a => a.on).length); api.stat('s', d.sent.length + ' 次', d.sent.length > 3 ? 'red' : d.sent.length ? 'yellow' : 'green'); api.stat('t', Math.round(T) + ' 秒');
    },
  });
})();
