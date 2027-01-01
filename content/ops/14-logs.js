(() => {
  const CS = window.CS, { el, S } = CS;

  CS.chapter({
    id: 'ops-logs', line: 'D', no: 14, freq: 2,
    name: '日志与链路：找到那一次请求', short: '日志与链路', en: 'Logs & Tracing', kw: '日志 结构化日志 日志级别 ELK Elasticsearch Loki 倒排索引 采集 DaemonSet Fluent Bit 标准输出 stdout Trace ID Span traceparent W3C OpenTelemetry Jaeger Tempo 上下文传播 MDC ThreadLocal 线程池 消息队列 头采样 尾采样 瀑布图 exemplar 脱敏',
    sum: '一个用户说「我刚才下单失败了」，怎么从几十亿行日志里找到那一次。',
    lead: '监控告诉你==失败率涨了==，却说不出是谁、为什么。要找到某一次请求，靠的是日志和链路，而把它们串起来的，只是==一个 ID==。',
    tldr: [
      '顺序是：==指标发现问题，链路找到是哪一段，日志看清原因==。',
      '日志写成 JSON，每行一件事，**必须带 trace_id**。',
      '容器里的应用只管写到标准输出，采集、切割、保存都交给平台。',
      'Pod 被删，本机的日志跟着没了，所以日志要==尽快离开本机==。',
      'Elasticsearch 给==每个词==建索引，搜得快、占地方；Loki 只给==标签==建索引，便宜、要翻全文。',
      'traceparent 请求头里，==trace-id 一路不变，parent-id 每过一站换一次==。',
      '最容易断的两个地方：==线程池和消息队列==。',
      '全存太贵，要采样。头采样便宜，但会丢掉出错的；尾采样能留住，但要占内存。',
    ],
    body: String.raw`
## 三样东西怎么接起来

[上一站](#ops-metrics)的指标只有数字，没有「谁」。一次完整的排查是这样走的：

1. 告警响了，==下单的 P99 从 0.3 秒涨到 3 秒==
2. 打开那段时间里的一个慢请求，看**链路**：3 秒里有 2.9 秒花在库存服务
3. 拿这次请求的 trace_id 去搜**日志**，看到 {connection pool exhausted}

第 1 步到第 2 步，可以在指标上附带一个例子的 trace_id（叫 **exemplar**），从图上的一个点直接跳过去。

:::key 把编号也交给用户
出错页面上写一行「出错了，编号 4bf92f35…」，响应头里也带上。用户把编号发过来，==一秒钟就能找到那一次==，不用再问「大概几点？什么账号？」。
:::

## 一行好日志长什么样

~~~json 机器能搜，人也能看
{"time":"2026-12-31T03:02:11.482+08:00","level":"ERROR","service":"stock",
 "trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","msg":"扣库存失败",
 "order_id":1042,"sku":88,"cost_ms":3001,"err":"connection pool exhausted"}
~~~

- 变化的部分放进==单独的字段==，不要拼进句子里。这样才能搜「cost_ms 大于 1000 的」
- 异常堆栈也放在==同一条==里，不然会被拆成几十行
- 密码、令牌、身份证号、完整手机号==一律不写==。日志通常谁都能查，还会存很久

| 级别 | 什么时候用 |
|---|---|
| ERROR | 这件事没做成，==需要人知道== |
| WARN | 不正常，但是已经自己处理好了，比如重试后成功 |
| INFO | 关键的一步：收到订单、扣款成功 |
| DEBUG | 平时关掉，排查时临时打开 |

一个常见的错误是：用户输错密码也打 ERROR。==ERROR 里全是不用管的东西，真的出错就看不见了==。

## 这一行是怎么到你眼前的

@demo ops-trip

## 存到哪里：两种思路

搜日志有两种办法，差别在于==花多少力气建索引==。同样的 36 行日志，看两边各要翻多少：

@demo ops-logidx

| | Elasticsearch | Loki |
|---|---|---|
| 给什么建索引 | 每一个词 | 只给标签，比如服务名、级别 |
| 搜一个少见的词 | ==直接跳到那几行== | 把选中的日志全部翻一遍 |
| 占的空间 | 大 | 小，而且能放在便宜的对象存储里 |
| 最怕 | 字段太多（默认上限 1000 个） | 标签取值太多 |
| 适合 | 要经常全文搜索、做统计 | 先用标签缩小范围，再搜 |

Loki 的索引标签默认最多 15 个。像 trace_id、用户 ID 这种，要放进它专门的「结构化元数据」，==不要做成标签==。

## 一个 ID，怎么穿过十几个服务

答案是放在请求头里，一站一站往下带。这个头有国际标准，叫 {traceparent}：

@demo ops-tp

:::warn 从外面来的 ID 能不能信
规范专门提醒：面向公网的第一道门，应该==重新生成==，不要直接用外面传来的。否则别人可以让你所有的请求都用同一个 ID，或者全部标成「要保存」，把链路系统撑垮。
:::

### 它在哪里会断

服务和服务之间有请求头，进程内部靠什么？Java 靠 ThreadLocal（日志框架里叫 MDC），==跟着线程走==。于是换了线程，就断了。

@demo ops-ctx

## 看瀑布图

链路画出来是一张瀑布图。[部署那一站](#deploy)已经见过循环查数据库的样子。下面五张更容易看错：

@demo ops-fall

## 不可能全部存下来

一天几十亿次请求，每次十几段，==存链路的钱会比跑业务还多==。所以只留一部分。留哪些，差别很大：

@demo ops-sampling

:::deep 尾采样的代价
要等整条链路到齐才能决定，所以：
- 所有还没决定的都==放在内存里==。官方组件默认等 30 秒，最多放 5 万条，再多就挤掉最老的
- 同一条链路的所有片段，==必须送到同一台收集器==。所以前面还要加一层，按 trace_id 分配

流量特别大的时候，两种会一起用：先头采样砍掉一大半，再尾采样挑重要的。
:::

:::tip 采样以后，别拿链路去数数
只留了 1%，从链路里数出来的「错误次数」就不是真的。==总量永远看指标==，链路只用来看某一次。
:::
`,
    myths: [
      { s: '每个服务都按 10% 随机采样，最后能看到大约 10% 的完整链路。', v: false, w: '各掷各的骰子，三个服务都抽中的概率只有 ==0.1%==，其余的都缺胳膊少腿。要在入口决定一次，后面都照着做，或者按 trace_id 算，结果天然一致。' },
      { s: 'Pod 崩溃重启以后，用 kubectl logs --previous 还能看到上一次的日志。', v: true, w: '同一个 Pod 里的容器重启，上一次的日志会留着。但是 Pod 被删除或驱逐，就==一起没了==，只能去集中存储里查。' },
      { s: '子调用的开始时间早于父调用，说明链路系统有 bug。', v: false, w: '多半是两台机器的==时钟没对齐==。跨机器比较时间，差几十毫秒很正常。同一台机器上的时长才可靠。' },
      { s: '在 Loki 里，把 user_id 做成标签，搜起来更快。', v: false, w: '每个用户会变成一条单独的流，==索引变得巨大，数据碎成无数小块==，反而更慢。放进结构化元数据，或者直接搜文本。' },
    ],
    qa: [
      { lv: 3, q: '一个用户说「我刚才下单失败了」，你怎么查？', a: '1. **先拿到编号**：错误页面上的 trace_id。没有的话，用账号加大概时间，在网关日志里找到那次请求\n2. **看链路**：是哪个服务、哪一步红了，或者特别长\n3. **用 trace_id 搜日志**：几个服务的日志按时间排在一起，看错误原文\n4. **判断是一个人还是一群人**：回到指标，看这个错误从什么时候开始、占多少比例。==一群人受影响，先止血，再查原因==\n5. 修好以后补一个告警，下次不用等用户来说', f: [
        { q: '如果链路没有采到这一次呢？', a: '日志一般不采样，只要带了 trace_id 就能搜到。所以==日志里的 trace_id 必须每条都有==，不管链路有没有被保存。另外出错的请求应该用尾采样全部留住。' },
        { q: '日志里什么都没有怎么办？', a: '- 可能根本没走到应用：看网关、负载均衡的日志，看是不是 [499 或 502](#ops-edge)\n- 可能异常被吞掉了：代码里 catch 以后什么都没打\n- 可能日志丢了：采集器跟不上，或者 Pod 刚好被删' },
      ] },
      { lv: 3, q: 'Trace ID 是怎么在各个服务之间传递的？', a: '1. 入口生成一个 trace_id，16 个字节，随机\n2. 每一段工作叫一个 Span，有自己的 ID\n3. 调用下游时，放进 {traceparent} 请求头：==版本-trace_id-我的 Span ID-标志==\n4. 下游取出来，trace_id 不变，把收到的 Span ID 当作「父亲」，自己再生成一个新的\n5. 各个服务把自己的 Span 异步发给收集器，按 trace_id 拼成一棵树', f: [
        { q: '进程内部是怎么传的？线程池里为什么会丢？', a: 'Java 放在 ThreadLocal 里，跟着线程走。任务交给线程池，执行它的是另一个线程，==那里面是空的，或者是上一个请求留下的==。\n\n办法是包一层：提交时复制，执行前放进去，==结束后一定要清掉==。OpenTelemetry 的 Java 探针会自动处理常见的线程池。Go 没有这个问题，因为 {ctx} 是当参数传的，忘了传才会断。' },
        { q: '经过消息队列怎么传？', a: '放进消息头里。消费者一次拿一批，==一批里有很多条不同的链路，而一个 Span 只能有一个父亲==。所以标准做法是：消费者新开一条链路，用「链接」（Link）指回每一条消息的来源。' },
        { q: '两台机器时钟不一样，瀑布图会乱吗？', a: '会错位，但是==父子关系不会错==，因为那是靠 ID，不是靠时间。时长是在同一台机器上量的，也是准的。只有「谁先谁后」不能太当真。' },
      ] },
      { lv: 2, q: '头采样和尾采样有什么区别？怎么选？', a: '- **头采样**：请求一进来就决定留不留。便宜、简单，但那时候还==不知道它会不会出错==，出错的也照样丢掉\n- **尾采样**：等整条跑完再决定。可以做到==出错的、特别慢的全留，正常的留 1%==。代价是要缓存，运维也复杂\n\n流量不大就全存；中等用尾采样；特别大就先头后尾。', f: [
        { q: '怎么保证一条链路要么全留、要么全丢？', a: '两种办法。一是入口决定，写进 {traceparent} 的最后两位，后面的服务==照着做==（OpenTelemetry 的默认行为）。二是按 trace_id 算一个数，小于阈值就留：==同一个 ID，在哪算结果都一样==。' },
        { q: '尾采样的收集器有很多台，会有什么问题？', a: '同一条链路的片段可能落到不同机器，每台都只看到一部分，判断就会错。所以前面要加一层，==按 trace_id 做一致性哈希==，保证同一条都去同一台。' },
      ] },
      { lv: 2, q: 'ELK 和 Loki 怎么选？', a: '看你怎么用日志：\n- 经常全文搜索、按字段统计分析：**Elasticsearch**，快，但是贵，要专人维护\n- 主要是「先选服务，再看最近一小时」：**Loki**，索引很小，数据放对象存储，便宜\n\n==选错了也能用，只是一个费钱，一个费时间==。', f: [
        { q: 'Elasticsearch 为什么那么占空间？', a: '它给每个词都记下「出现在哪些行」，这叫倒排索引；还要存原文、存用来排序和统计的列、再加一份副本。日志又特别多样，数字、ID 几乎每个都是新词。所以要关掉不搜索的字段，并设定多久以后删除。' },
        { q: '日志里的字段越来越多，会怎么样？', a: '每出现一个新字段，都要加进索引的结构里。有人把==整个用户输入的 JSON 当字段打出来==，字段数就会失控。默认上限是 1000 个，超过以后，普通的索引会==整条写不进去==，日志开始丢。专门给日志用的 logsdb 模式会放行，只是多出来的字段搜不到。根本的办法是固定字段，其余放进一个不拆开的大字段里。' },
      ] },
      { lv: 2, q: '容器里的应用，为什么推荐把日志写到标准输出？', a: '- 应用不用管文件在哪、怎么切割、什么时候删\n- 平台统一采集，自动加上「哪个 Pod、哪个节点」\n- {kubectl logs} 能直接看\n- 写进容器自己的文件，==容器一删就没了==，还会撑大那一层\n\n默认每个容器最多留 5 个文件，每个 10 MB，写得太猛会自动删掉旧的。', f: [
        { q: '为什么 kubectl logs 看到的不全？', a: '它只读==最新的那个文件==。刚切割过的话，就只能看到一点点。之前的在节点上还有，更早的要去集中存储里查。' },
        { q: '采集器用什么方式部署？', a: '最常见是 **DaemonSet**：每台节点一个，读这台机器上所有容器的日志，省资源。特殊的应用才在 Pod 里加一个边车容器单独采。' },
      ] },
      { lv: 2, q: '日志量太大，一个月花很多钱，怎么降下来？', a: '1. **先看是谁**：通常==一两个服务占了一大半==，而且是一条循环里的 INFO\n2. **少打**：每个请求一条汇总，代替一步一条；相同的错误限流，再记一个「重复了 3000 次」\n3. **分开存**：最近几天放快的存储，更早的放便宜的，再早的删掉\n4. **能用指标就不用日志**：为了数次数而打的日志，换成一个计数器', f: [
        { q: '能不能对日志采样？', a: '==ERROR 和 WARN 全留==，INFO 可以采样。要采就按 trace_id 采，让一次请求的日志要么全有、要么全没有。审计、支付相关的一条都不能少。' },
      ] },
      { lv: 1, q: '接入链路追踪会不会拖慢业务？', a: '正常情况影响很小：\n- 记一个 Span 只是在内存里写几个字段\n- 发送是异步、成批的，默认攒够 512 条，或者每 5 秒发一次\n- 队列默认最多 2048 条，==满了就丢，不会卡住业务==\n\n要小心的是：给一个跑几万次的循环每次都开一个 Span，或者往里面塞很大的内容。', f: [
        { q: '不改代码怎么接入？', a: 'Java 用探针（agent），启动时修改字节码，常见的框架、数据库、消息队列都自动支持。Python、Node.js 也可以，启动时给常用的库打上补丁。\n\nGo 编译完就是机器码，没有字节码可以改，所以换了两种办法：==用 eBPF 从外面挂上去==，或者==在编译的时候自动插进去==。业务里特有的步骤，还是要自己加几行。' },
        { q: '收集器挂了，业务会受影响吗？', a: '不会。发不出去就在队列里排队，满了丢掉。==监控系统绝不能成为业务的依赖==，这是设计时就要守住的底线。' },
      ] },
    ],
    refs: [
      ['W3C：Trace Context（traceparent）', 'https://www.w3.org/TR/trace-context/'],
      ['OpenTelemetry：采样', 'https://opentelemetry.io/docs/concepts/sampling/'],
      ['OpenTelemetry：尾采样组件的默认值', 'https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md'],
      ['OpenTelemetry 规范：默认采样器与批量发送', 'https://opentelemetry.io/docs/specs/otel/trace/sdk/'],
      ['OpenTelemetry：消息队列里用 Link', 'https://opentelemetry.io/docs/specs/semconv/messaging/messaging-spans/'],
      ['OpenTelemetry：不改代码接入 Go', 'https://opentelemetry.io/docs/zero-code/go/'],
      ['OpenTelemetry Java 探针支持的库', 'https://github.com/open-telemetry/opentelemetry-java-instrumentation/blob/main/docs/supported-libraries.md'],
      ['Logback：MDC 与线程池', 'https://logback.qos.ch/manual/mdc.html'],
      ['Kubernetes：日志架构', 'https://kubernetes.io/docs/concepts/cluster-administration/logging/'],
      ['Loki：只给标签建索引', 'https://grafana.com/docs/loki/latest/get-started/overview/'],
      ['Loki：标签基数', 'https://grafana.com/docs/loki/latest/get-started/labels/cardinality/'],
      ['Elasticsearch：字段数上限', 'https://www.elastic.co/docs/reference/elasticsearch/index-settings/mapping-limit'],
      ['Grafana：exemplar', 'https://grafana.com/docs/grafana/latest/fundamentals/exemplars/'],
      ['十二要素应用：日志', 'https://12factor.net/logs'],
    ],
  });

  /* ---------- 一行日志的旅程 ---------- */
  CS.demo('ops-trip', {
    title: '一行日志怎么走到你的屏幕上', size: [980, 366], minW: 740, intro: '每台节点上有一个采集器，盯着这台机器上所有容器的日志文件。',
    options: [{ key: 'm', label: '情况', choices: [['ok', '平时'], ['burst', '突然狂打日志'], ['gone', 'Pod 被删了']] }],
    setup(s) {
      s.panel(24, 24, 496, 322, '一台节点'); s.n.app = s.host(100, 116, 'service', { label: '应用', sub: '标准输出', tone: 'blue' }); s.n.file = s.host(272, 116, 'file', { label: '日志文件', sub: '节点的磁盘上', tone: 'gray' }); s.n.ag = s.host(440, 116, 'gear', { label: '采集器', sub: '每台节点一个', tone: 'purple' }); s.n.q = s.host(610, 116, 'queue', { label: 'Kafka', sub: '先接住', tone: 'yellow' }); s.n.db = s.host(764, 116, 'db', { label: '集中存储', sub: 'ES 或 Loki', tone: 'green' }); s.n.me = s.host(910, 116, 'browser', { label: '你', tone: 'blue' }); ['app', 'file', 'ag', 'q', 'db', 'me'].forEach((k, i, L) => { if (i) s.link(s.n[L[i - 1]], s.n[k]); });
    },
    steps: o => {
      const go = (s, a, b, t, tone) => s.fly(s.n[a], s.n[b], { label: t, tone, ms: 600 });
      if (o.m === 'ok') return [
        { t: '应用只管往外写', d: '写到标准输出，一行一条 JSON。==文件在哪、多大要切割，应用都不用管==。', async run(s) { await go(s, 'app', 'file', '{"msg":"扣库存失败"}', 'blue'); s.n.l1 = s.chip(272, 214, '…{"msg":"扣库存失败"}', { tone: 'gray', size: 13, mono: true }); } },
        { t: '采集器盯着文件的末尾', d: '一有新的就读走，并补上==哪个 Pod、哪个命名空间==。它会记住读到了哪里，自己重启也能接着读。', async run(s) { await go(s, 'file', 'ag', '新的一行', 'gray'); s.n.l2 = s.chip(440, 252, '+ pod=stock-7d9f', { tone: 'purple', size: 13, mono: true }); s.n.ag.pulse(); } },
        { t: '先进队列，再入库', d: '半夜出故障，日志量会突然涨几十倍。中间放一个队列，==存储慢一点也不会丢==。规模小的可以不要这一层。', async run(s) { await go(s, 'ag', 'q', '一批', 'purple'); await go(s, 'q', 'db', '慢慢写', 'yellow'); } },
        { t: '按 trace_id 一搜', d: '十几台机器、好几个服务的日志，==按时间排在一起==。从写下来到能搜到，顺利的话只要几秒。', async run(s) { await go(s, 'me', 'db', 'trace_id=4bf9…', 'blue'); await go(s, 'db', 'me', '3 个服务，12 行', 'green'); s.n.me.pulse(); } },
      ];
      if (o.m === 'burst') return [
        { t: '数据库挂了，应用疯狂打异常', d: '每个失败的请求打一整段堆栈，每秒几十 MB。', async run(s) { s.n.app.tone('red'); for (let i = 0; i < (s.instant ? 1 : 4); i++) await s.fly(s.n.app, s.n.file, { label: 'Exception…', tone: 'red', ms: 260 }); s.d.f = [0, 1, 2, 3, 4].map(i => s.chip(272, 208 + i * 29, ['正在写', '旧文件 1', '旧文件 2', '旧文件 3', '最老的'][i], { tone: 'gray', size: 13, w: 92 })); } },
        { t: '写满一个，就切一个', d: '默认==每个 10 MB，最多留 5 个==。所以本机上最多只有约 50 MB，再写就删最老的。', async run(s) { for (let i = 0; i < 5; i++) { s.d.f[i].tone('red'); await s.wait(130); } } },
        { t: '采集器还没读到，文件已经被删了', d: '采集器每秒只能处理那么多，越落越远。最老的文件先被删掉，==它还一行都没读==。', async run(s) { s.n.ag.tone('red').sub('读不过来'); s.n.x = s.cross(342, 324); await s.d.f[4].dim(0.25, 260); } },
        { t: '偏偏少了最关键的那一段', d: '存储里，==出事的那几分钟是一个空洞==。', async run(s) { await s.fly(s.n.ag, s.n.q, { label: '只有后面的', tone: 'purple', ms: 520 }); await s.fly(s.n.q, s.n.db, { label: '', tone: 'yellow', ms: 420 }); s.n.w = s.chip(764, 218, '03:02 – 03:05 没有日志', { tone: 'red', size: 13.5 }); } },
        { t: '怎么防', d: '在应用里==给相同的错误限流==，比如每秒最多 10 条，再加一行「另外还有 3214 次」。同时给「采集器落后了多少」加上监控。', async run(s) { s.n.app.tone('blue').sub('限流以后'); s.n.ag.tone('green').sub('跟得上了'); s.n.w.tone('yellow').label('补上限流和监控'); } },
      ];
      return [
        { t: 'Pod 因为内存不够，被赶走了', d: '节点内存紧张，Kubernetes 把这个 Pod 驱逐，在别的机器上重新建了一个。', async run(s) { s.n.l1 = s.chip(272, 214, '最后几行很关键', { tone: 'yellow', size: 13 }); await s.fly(s.n.app, s.n.file, { label: 'OOM 前的日志', tone: 'red', ms: 520 }); s.n.app.tone('red').sub('被驱逐'); await s.n.app.dim(0.3, 300); } },
        { t: 'kubectl logs 查不到了', d: 'Pod 没了，==它在这台机器上的日志也一起删掉==。{--previous} 也没用，那个只管「同一个 Pod 里容器重启」。', async run(s) { s.n.l1.tone('gray').label('已删除'); await s.n.file.dim(0.3, 300); s.n.x = s.cross(348, 214); } },
        { t: '幸好已经送走了', d: '采集器几秒前就读走了最后几行。==日志必须尽快离开本机==，这就是集中存储的意义。', async run(s) { await s.fly(s.n.ag, s.n.q, { label: '最后几行', tone: 'purple', ms: 480 }); await s.fly(s.n.q, s.n.db, { label: '', tone: 'yellow', ms: 420 }); s.n.ok = s.check(764, 214); } },
        { t: '按 Pod 的名字去查旧的', d: '采集器当时贴上了 Pod 名，所以==即使它已经不存在，还能查到它临终前说了什么==。', async run(s) { await go(s, 'me', 'db', 'pod=stock-7d9f', 'blue'); await go(s, 'db', 'me', '最后 50 行', 'green'); } },
      ];
    },
  });

  /* ---------- 两种索引 ---------- */
  const LINES = (() => {
    const L = [], T = ['7f3a', '0c91', 'b2e4', '55d0', 'e18c', '9a27', '3b6f', 'd44e', '6c02', 'f9b1', '18ae', 'a7c3'];
    T.forEach((t, i) => { const o = 1036 + i, slow = i === 3 || i === 6 || i === 10; L.push({ svc: 'order', lv: slow ? 'error' : 'info', t, m: slow ? 'order ' + o + ' failed: payment error' : 'order ' + o + ' created' }); L.push({ svc: 'pay', lv: slow ? 'error' : 'info', t, m: slow ? 'bank timeout after 3000 ms, order ' + o : 'order ' + o + ' paid in ' + (80 + i * 7) + ' ms' }); L.push({ svc: 'stock', lv: 'info', t, m: slow ? 'release sku ' + (80 + i % 5) + ' for order ' + o : 'reserve sku ' + (80 + i % 5) + ' for order ' + o }); });
    return L.map((x, i) => ({ ...x, i, raw: 'level=' + x.lv + ' trace=' + x.t + ' ' + x.m }));
  })(), tok = s => [...new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean))];
  const INV = (() => { const m = {}; LINES.forEach(l => tok(l.svc + ' ' + l.raw).forEach(t => (m[t] = m[t] || []).push(l.i))); return m; })(), RAW = LINES.reduce((a, l) => a + l.raw.length, 0);
  const askES = (q, svc) => { let h = tok(q).map(t => INV[t] || []).reduce((a, b) => a.filter(x => b.includes(x))); if (svc) h = h.filter(i => LINES[i].svc === svc); return { hit: h, read: h, words: Object.keys(INV).length, idx: Object.entries(INV).reduce((a, [t, p]) => a + t.length + 4 * p.length, 0) }; };
  const askLoki = (q, svc, tid) => { const G = {}; LINES.forEach(l => (G[l.svc + '/' + l.lv + (tid ? '/' + l.t : '')] = G[l.svc + '/' + l.lv + (tid ? '/' + l.t : '')] || []).push(l.i)); const K = Object.keys(G).filter(k => (!svc || k.startsWith(svc + '/')) && (!tid || !LINES.some(l => l.t === q) || k.endsWith('/' + q))), read = K.flatMap(k => G[k]), hit = read.filter(i => tok(q).every(t => tok(LINES[i].raw).includes(t))).sort((a, b) => a - b); return { hit, read, streams: Object.keys(G).length, idx: Object.keys(G).reduce((a, k) => a + k.length + 8, 0), per: LINES.length / Object.keys(G).length }; };
  CS.demo('ops-logidx', {
    type: 'widget', model: { LINES, askES, askLoki, tok }, title: '同一次搜索，两边各翻了多少行', intro: '每个小方块是一行日志，共 36 行、12 次请求。绿色是搜到的，黄色是翻过但不是的，灰色是没碰过的。点一个方块看原文。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), two = el('div.w-two', { style: { margin: '14px 0 12px' } }), line = el('div.w-out', { style: { margin: '0 0 12px', overflowWrap: 'anywhere' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }), SV = [['order', '订单'], ['pay', '支付'], ['stock', '库存']];
      const show = l => { line.textContent = l.svc + ' | ' + l.raw; };
      const card = (name, sub, r, cells) => { const g = el('div', { style: { display: 'grid', gridTemplateColumns: '40px repeat(12, minmax(0, 1fr))', gap: '4px', alignItems: 'center', margin: '10px 0' } }); SV.forEach(([k, n]) => { g.append(el('span', { style: { fontSize: '13px', color: 'var(--ink2)' } }, n)); LINES.filter(l => l.svc === k).forEach(l => { const st = r.hit.includes(l.i) ? 'green' : r.read.includes(l.i) ? 'yellow' : 'gray'; g.append(el('button.t-' + st, { type: 'button', 'aria-label': '看这一行：' + l.raw, style: { height: '24px', minWidth: 0, padding: 0, borderRadius: '4px', cursor: 'pointer', border: '1.5px solid ' + (l.lv === 'error' ? 'var(--bad)' : 'transparent'), background: st === 'gray' ? 'var(--bg3)' : 'var(--e)' }, onclick: () => show(l) })); }); }); return el('div', { style: { border: '1px solid var(--rule)', borderRadius: '8px', padding: '12px 14px', background: 'var(--panel)' } }, el('b', { style: { fontSize: '16px' } }, name), el('span', { style: { color: 'var(--ink2)', fontSize: '13.5px', marginLeft: '8px' } }, sub), g, el('div.w-grid', { style: { gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' } }, cells.map(([a, b, c]) => el('div.w-cell', el('span', a), el('b', { style: c ? { color: c } : {} }, b))))); };
      const draw = () => {
        const e = askES(v.q, v.svc), l = askLoki(v.q, v.svc, v.tid), pc = x => Math.round(x / RAW * 100) + '%'; two.textContent = ''; two.append(card('Elasticsearch', '每个词都有索引', e, [['索引有原文的', pc(e.idx), e.idx > RAW * 0.5 ? 'var(--bad)' : ''], ['翻了', e.read.length + ' 行', 'var(--ok)'], ['搜到', e.hit.length + ' 行']]), card('Loki', l.streams + ' 条流，平均每条 ' + +l.per.toFixed(1) + ' 行', l, [['索引有原文的', pc(l.idx), l.idx > RAW * 0.5 ? 'var(--bad)' : 'var(--ok)'], ['翻了', l.read.length + ' 行', l.read.length > 20 ? 'var(--bad)' : ''], ['搜到', l.hit.length + ' 行']]));
        show(LINES[e.hit[0] ?? 0]); const w = l.read.length - l.hit.length;
        msg.innerHTML = CS.inline(v.tid ? 'trace_id 做成标签以后，' + (v.q === '55d0' ? '搜它确实只翻了 ' + l.read.length + ' 行，可是' : '') + '流从 ' + askLoki(v.q, v.svc, false).streams + ' 条变成 ' + l.streams + ' 条，==每条只有一行日志，索引大了 ' + Math.round(l.idx / askLoki(v.q, v.svc, false).idx) + ' 倍==。真实系统里每天几亿个 trace_id，会碎成几亿个小文件，彻底跑不动。' : v.svc ? '先选定服务，Loki 只翻 ' + l.read.length + ' 行。==这就是它的正确用法：先用标签缩小范围，再搜文字==。' : 'Elasticsearch 查一下词表，直接跳到 ' + e.hit.length + ' 行。Loki 不知道哪一行有，只好==全部翻一遍，白翻了 ' + w + ' 行==。但是看看索引的大小，差了将近 20 倍（没算压缩）。先限定服务，再比一次。');
      };
      controls(bar, [{ type: 'seg', key: 'q', label: '搜什么', value: '55d0', choices: [['55d0', '一个 trace_id'], ['timeout', 'timeout'], ['1042', '订单 1042']] }, { type: 'seg', key: 'svc', label: '先限定服务', value: '', choices: [['', '不限'], ['pay', '支付'], ['order', '订单']] }, { type: 'toggle', key: 'tid', label: '在 Loki 里把 trace_id 做成标签', value: false }], v, draw); root.append(bar, two, line, msg); draw();
    },
  });

  /* ---------- traceparent ---------- */
  const parseTP = s => {
    const p = s.trim().split('-'), [v, t, id, f] = p; if (!/^[0-9a-f]{2}$/.test(v)) return { ok: false, why: '开头应该是两位的版本号，现在一般是 {00}' }; if (v === 'ff') return { ok: false, why: '版本号 {ff} 是被禁止的' }; if (p.length < 4) return { ok: false, why: '应该用横线分成四段，现在只有 ' + p.length + ' 段' };
    if (!/^[0-9a-f]{32}$/.test(t)) return { ok: false, why: /^[0-9a-fA-F]{32}$/.test(t) ? '==必须是小写==，大写字母不合规' : 'trace-id 要正好 32 位十六进制，现在是 ' + t.length + ' 位' }; if (/^0+$/.test(t)) return { ok: false, why: 'trace-id 不能全是 0' }; if (!/^[0-9a-f]{16}$/.test(id)) return { ok: false, why: /^[0-9a-fA-F]{16}$/.test(id) ? '==必须是小写==，大写字母不合规' : 'parent-id 要正好 16 位十六进制，现在是 ' + id.length + ' 位' }; if (/^0+$/.test(id)) return { ok: false, why: 'parent-id 不能全是 0' };
    if (!/^[0-9a-f]{2}$/.test(f)) return { ok: false, why: '最后的标志位要正好两位' }; if (v === '00' && p.length > 4) return { ok: false, why: '00 版本只能有四段' }; const b = parseInt(f, 16); return { ok: true, v, t, id, f, sampled: !!(b & 1), random: !!(b & 2) };
  }, hex = n => { let r = ''; while (r.length < n) r += Math.floor(Math.random() * 16).toString(16); return /^0+$/.test(r) ? hex(n) : r; };
  const TPC = ['var(--ink3)', 'var(--D)', 'var(--N)', 'var(--ok)'], paintTP = (h, sm) => el('code', { style: { font: '600 ' + (sm ? 13.5 : 15) + 'px/1.6 var(--mono)', overflowWrap: 'anywhere', background: 'none', padding: 0 } }, h.split('-').flatMap((x, i) => [i ? el('span', { style: { color: 'var(--ink3)' } }, '-') : null, el('span', { style: { color: TPC[Math.min(3, i)] } }, x)].filter(Boolean)));
  CS.demo('ops-tp', {
    type: 'widget', model: { parseTP }, title: '一站一站往下传，哪一段变，哪一段不变', intro: '粉色是 trace-id，整条链路不变。蓝色是 parent-id，也就是「上一站的编号」。点按钮加服务，再试试漏传。',
    mount(root) {
      const NM = ['网关', '订单服务', '支付服务', '风控服务', '通知服务', '短信服务']; let H = []; const list = el('ol', { style: { listStyle: 'none', margin: '0 0 12px', padding: 0, display: 'grid', gap: '8px' } }), bar = el('div.w-row', { style: { margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite', style: { margin: '0 0 18px' } }), inp = el('textarea.w-text', { rows: 1, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', 'aria-label': '输入一个 traceparent', style: { font: '15px/1.6 var(--mono)', resize: 'none', overflow: 'hidden', display: 'block', wordBreak: 'break-all' }, onkeydown: e => { if (e.key === 'Enter') e.preventDefault(); } }), grow = () => { inp.style.height = 'auto'; inp.style.height = inp.scrollHeight + 3 + 'px'; }, res = el('div.w-msg', { 'aria-live': 'polite' });
      const add = lost => { const p = H[H.length - 1], fresh = !p || lost; H.push({ nm: NM[H.length], tid: fresh ? hex(32) : p.tid, par: fresh ? null : p.sid, sid: hex(16), lost: !!(lost && p) }); draw(); };
      const draw = () => {
        list.textContent = ''; H.forEach((h, i) => { const out = '00-' + h.tid + '-' + h.sid + '-01'; list.append(el('li', { style: { border: '1px solid ' + (h.lost ? 'var(--bad)' : 'var(--rule)'), borderRadius: '8px', padding: '9px 14px', background: 'var(--panel)' } }, el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px 14px', alignItems: 'baseline', marginBottom: '2px' } }, el('b', h.nm), el('span', { style: { fontSize: '13.5px', color: h.lost ? 'var(--bad)' : 'var(--ink2)' } }, h.lost ? '没有收到请求头，只好自己新开一条' : i ? '收到的 parent-id 是上一站的编号' : '入口：生成一个新的 trace-id')), el('div', { style: { fontSize: '13px', color: 'var(--ink2)' } }, '往下游发的请求头：'), paintTP(out, true))); });
        const full = H.length >= NM.length; [...bar.children].forEach((b, i) => { b.disabled = i < 2 && full; }); const cut = H.findIndex(h => h.lost), n = new Set(H.map(h => h.tid)).size; msg.innerHTML = CS.inline(cut > 0 ? H[cut - 1].nm + '忘了把头传下去，后面就成了==另一条不相干的链路==。用第一个 trace-id 去搜，只能看到前 ' + cut + ' 个服务。现在一共断成 ' + n + ' 条。' : H.length > 1 ? H.length + ' 个服务，trace-id 完全一样；parent-id ==每一站都换成自己的编号==，所以能拼出谁调用了谁。' : '现在只有入口。点「再调一层」。');
      };
      const chk = () => { grow(); const r = parseTP(inp.value); res.innerHTML = CS.inline(r.ok ? '✅ 合规。' + (r.sampled ? '最后一位是 1：上一站==已经决定保存==这条链路。' : '最后一位是 0：上一站==没有保存==，照理后面也不用存，但是头仍然要往下传。') + (r.random ? '第二位也是 1：表示 trace-id 是真随机的，可以放心拿它来采样。' : '') + (r.v !== '00' ? '版本号比 00 新，==按照 00 的格式读前四段就行==。' : '') : '❌ ' + r.why + '。规范要求==忽略整个头，当作没收到，重新开始一条==。'); };
      const B = (t, tone, f) => el('button.c-btn' + (tone ? '.t-' + tone : ''), { type: 'button', onclick: f }, t), P = [['合规的', '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'], ['没有保存', '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00'], ['写成大写', '00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01'], ['全是 0', '00-00000000000000000000000000000000-00f067aa0ba902b7-01'], ['少了一段', '00-4bf92f3577b34da6a3ce929d0e0e4736-01']];
      bar.append(B('再调一层', 'blue', () => add(false)), B('再调一层，但是忘了传', 'red', () => add(true)), B('重来', '', () => { H = []; add(); })); inp.addEventListener('input', chk); root.append(list, bar, msg, el('div', { style: { fontWeight: 700, margin: '0 0 8px' } }, '自己改一个试试，看合不合规'), el('label.w-in', { style: { display: 'block', margin: '0 0 10px' } }, inp), el('div.w-chips', { style: { margin: '0 0 10px' } }, P.map(([t, x]) => el('button', { type: 'button', onclick: () => { inp.value = x; chk(); } }, t))), res); inp.value = P[0][1]; add(); add(false); chk();
    },
  });

  /* ---------- 上下文在哪里断 ---------- */
  CS.demo('ops-ctx', {
    title: '换了线程，编号还在不在', size: [980, 430], minW: 740, intro: '每个线程有一个自己的「口袋」，日志框架从口袋里拿 trace_id。',
    options: [{ key: 'm', label: '情况', choices: [['sync', '同一个线程'], ['pool', '丢进线程池'], ['mq', '经过消息队列']] }],
    setup(s, o) {
      const pk = (x, y, k, name) => { s.n[k] = s.box(x, y, 176, 58, { label: name, sub: '口袋：空', tone: 'blue', size: 16, subMono: true }); };
      s.panel(24, 40, o.m === 'pool' ? 560 : 260, 206, '订单服务'); pk(o.m === 'pool' ? 140 : 154, 130, 'a', '处理请求的线程'); s.n.log = s.table(24, 270, { title: '全部日志。绿色的是搜 ab12 能找到的', cols: [{ w: 150, t: '服务' }, { w: 110, t: 'trace', mono: true }, { w: 670, t: '内容' }], rows: [], min: 3, rh: 30, size: 14 });
      if (o.m === 'sync') { s.n.b = s.host(660, 130, 'service', { label: '库存服务', sub: '口袋：空', tone: 'orange' }); s.link(s.n.a, s.n.b); } if (o.m === 'pool') pk(458, 130, 'b', '线程池里的线程'); if (o.m === 'mq') { s.n.q = s.host(500, 130, 'queue', { label: 'Kafka', tone: 'yellow' }); s.n.b = s.host(800, 130, 'service', { label: '通知服务', sub: '还没有编号', tone: 'orange' }); s.link(s.n.a, s.n.q); s.link(s.n.q, s.n.b); }
    },
    steps: o => {
      const enter = { t: '请求进来，把编号放进口袋', d: '从 {traceparent} 里取出 trace_id，放进==当前线程==的口袋。之后这个线程打的每一行日志，都会自动带上它。', async run(s) { s.n.in = s.chip(s.n.a.x, 74, 'trace = ab12', { tone: 'purple', size: 13.5, mono: true }); await s.n.in.to({ y: 112 }, 420); s.n.in.remove(); s.n.a.sub('口袋：ab12').tone('purple'); s.n.log.add(['订单服务', 'ab12', '开始下单'], { tone: 'green' }); } };
      if (o.m === 'sync') return [enter,
        { t: '调用下游，放进请求头', d: '发 HTTP 请求的库会自动从口袋里拿出来，写进请求头。', async run(s) { await s.fly(s.n.a, s.n.b, { label: 'traceparent: …ab12…', tone: 'purple', ms: 800 }); s.n.b.sub('口袋：ab12'); s.n.log.add(['库存服务', 'ab12', '扣库存成功'], { tone: 'green' }); } },
        { t: '回来以后清空口袋', d: '请求结束，==一定要清掉==。这个线程马上要去接别的请求。', async run(s) { await s.fly(s.n.b, s.n.a, { label: '200', tone: 'green', ms: 600 }); s.n.log.add(['订单服务', 'ab12', '下单完成，耗时 86 毫秒'], { tone: 'green' }); s.n.a.sub('口袋：空').tone('blue'); } }];
      if (o.m === 'pool') return [enter,
        { t: '发优惠券比较慢，丢给线程池', d: '主线程不想等，把任务交出去就继续了。==交出去的只有任务，没有口袋==。', async run(s) { s.n.b.sub('口袋：cd34').tone('red'); s.n.old = s.text(458, 196, '上一个请求留下的，没有清掉', { size: 13.5, tone: 'red' }); await s.fly(s.n.a, s.n.b, { label: '任务：发优惠券', tone: 'blue', ms: 760 }); } },
        { t: '日志记到了别人头上', d: '执行任务的线程，口袋里是==上一个请求的编号==。这一行失败日志，搜 ab12 根本搜不到，搜 cd34 又莫名其妙多出一行。这叫「串号」，比没有编号更糟。', async run(s) { s.n.log.add(['订单服务', 'cd34', '发优惠券失败：账号被冻结'], { tone: 'red' }); } },
        { t: '修好：把口袋一起带过去', d: '在任务外面包一层：==提交时复制一份，执行前放进去，结束后清空==。Java 探针会自动对常见的线程池这样做。', async run(s) { s.n.old.label('执行前放入，结束后清空').tone('green'); s.n.b.tone('green').sub('口袋：ab12'); await s.fly(s.n.a, s.n.b, { label: '任务 + ab12', tone: 'green', ms: 760 }); s.n.log.add(['订单服务', 'ab12', '发优惠券失败：账号被冻结'], { tone: 'green' }); } }];
      return [enter,
        { t: '发消息，编号放在消息头里', d: '和 HTTP 一样，只是换成了消息的头部，正文不用动。', async run(s) { await s.fly(s.n.a, s.n.q, { label: '订单已创建', tone: 'purple', ms: 700 }); s.n.h = s.chip(500, 212, '头：…ab12…', { tone: 'purple', size: 13, mono: true }); } },
        { t: '消费者一次拿走一批', d: '为了快，一次取 100 条。它们来自 ==100 个不同的请求==，而一个 Span 只能有一个父亲，该认谁？', async run(s) { s.n.many = s.chip(800, 218, 'ab12、cd34、ef56……', { tone: 'gray', size: 13, mono: true, w: 190 }); await s.fly(s.n.q, s.n.b, { label: '100 条', tone: 'yellow', ms: 700 }); } },
        { t: '新开一条，再用「链接」指回去', d: '谁都不认，自己新开一条 trace = zz99，然后==记下 100 个链接==，分别指向每一条消息的来源。', async run(s) { s.n.b.sub('trace = zz99'); s.n.many.tone('purple').label('100 个链接'); s.n.log.add(['订单服务', 'ab12', '消息已发出'], { tone: 'green' }); s.n.log.add(['通知服务', 'zz99', '批量发短信，100 条。链接到 ab12、cd34、ef56……'], { tone: 'purple' }); } },
        { t: '查的时候，顺着链接跳过去', d: '打开 ab12，能看到「有另一条链路链接到我」，点一下就到 zz99。日志里则==每处理一条消息，就把那条的编号放进口袋==。', async run(s) { await s.n.many.pulse(); await s.n.b.pulse(); } }];
    },
  });

  /* ---------- 看瀑布图 ---------- */
  const WF = [
    { T: 840, R: [[0, '网关', 0, 840, 'gray'], [1, '订单服务', 10, 820, 'purple'], [2, 'SQL：查订单', 800, 18, 'blue']], q: ['SQL 太慢，要加索引', '等了很久才拿到数据库连接', '网关转发太慢'], a: 1, w: 'SQL 只用了 18 毫秒。真正的问题是它前面==790 毫秒的空白==：这段时间没有花在任何一个有记录的调用上。最常见是在==排队等连接==，也可能是 GC 停顿，或者 CPU 被限流。', n: '看同一时刻连接池的「等待人数」。图上的空白，要拿指标来填。' },
    { T: 2200, R: [[0, '网关', 0, 2200, 'gray'], [1, '订单服务', 10, 2180, 'purple'], [2, '调用支付 ✕ 超时', 20, 1000, 'red'], [2, '调用支付 ✕ 超时', 1030, 1000, 'red'], [2, '调用支付', 2040, 140, 'green']], q: ['支付服务处理了 2.2 秒', '同时调用了三次支付', '超时后重试了两次'], a: 2, w: '三条一前一后，不重叠，说明是==一次失败了再来一次==。支付正常只要 140 毫秒。用户等的 2.2 秒，几乎都花在两次超时上。', n: '每次的超时设短一点，并给==整个请求==设一个总时限。还要确认支付接口是[幂等的](#case-pay)，否则可能扣了三次钱。' },
    { T: 300, R: [[0, '网关', 40, 240, 'gray'], [1, '订单服务', 0, 180, 'purple'], [2, 'SQL：查订单', 30, 60, 'blue']], q: ['两台机器的时钟没对齐', '订单服务提前做了准备', '网关把请求发了两次'], a: 0, w: '子调用比父调用==早了 40 毫秒开始==，这不可能。两台机器各看各的表，差几十毫秒很常见。', n: '看时长，不要看先后。同时检查 NTP 对时是否正常。' },
    { T: 700, R: [[0, '网关', 0, 700, 'gray'], [1, '订单服务', 10, 680, 'purple'], [2, '调用库存服务', 40, 620, 'orange']], q: ['库存服务没有被调用', '库存服务没有接上这条链路', '库存服务处理得很快'], a: 1, w: '调用方记了 620 毫秒，==下面却没有库存服务自己的记录==。要么它没有接入，要么请求头在中间被丢了，比如某个代理不转发。', n: '去库存服务的日志里搜这个 trace_id。搜不到，就查中间是谁把头弄丢了。' },
    { T: 960, R: [[0, '网关', 0, 960, 'gray'], [1, '商品服务', 10, 940, 'purple'], [2, '查价格', 20, 120, 'orange'], [2, '查库存', 20, 160, 'orange'], [2, '查推荐', 20, 900, 'red']], q: ['把价格和库存再优化一半', '把三个调用改成一前一后', '只管推荐，给它设个超时'], a: 2, w: '三个同时开始，==总时间由最慢的决定==。价格和库存优化到 0，页面一毫秒也不会变快。', n: '这条决定总时间的路线叫「关键路径」。==优化之前先找到它==，不在上面的都不用动。' },
  ];
  const wfDraw = c => el('div', { style: { display: 'grid', gap: '6px', fontFamily: 'var(--sans)' } }, c.R.map(([d, n, s, w, t]) => { const r = (s + w) / c.T > 0.72; return el('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(112px, 27%) 1fr', gap: '10px', alignItems: 'center', fontSize: '14px' } }, el('span', { style: { paddingLeft: d * 12 + 'px', lineHeight: 1.35 } }, n), el('div', { style: { position: 'relative', height: '24px', background: 'var(--bg3)', borderRadius: '4px' } }, el('div.t-' + t, { style: { position: 'absolute', left: s / c.T * 100 + '%', width: Math.max(0.8, w / c.T * 100) + '%', top: 0, bottom: 0, background: 'var(--e)', borderRadius: '4px', opacity: 0.85 } }), el('span', { style: { position: 'absolute', top: 0, font: '600 13px/24px var(--num)', whiteSpace: 'nowrap', padding: '0 6px', color: r && w / c.T > 0.3 ? 'var(--bg)' : 'var(--ink)', ...(r ? w / c.T > 0.3 ? { right: 100 - (s + w) / c.T * 100 + '%' } : { right: 100 - s / c.T * 100 + '%' } : { left: (s + w) / c.T * 100 + '%' }) } }, w + ' ms'))); }));
  CS.demo('ops-fall', { type: 'widget', model: { WF }, title: '看瀑布图，说出问题在哪', intro: '横着是时间，每一条是一段工作，缩进的是被它调用的。五张图，先猜再看解释。', mount(root) { CS.caseQuiz(root, WF.map(c => [() => wfDraw(c), c.q, c.a, c.w, c.n]), '记住三件事：==空白也是信息==，前后不重叠是重试，只有关键路径值得优化。', '问题最可能在哪？或者最该先做什么？'); } });

  /* ---------- 采样 ---------- */
  const spNew = () => ({ t: 0, n: 0, acc: 0, L: [], keep: 0, seg: 0, full: 0, err: 0, errOk: 0, wait: 0 }), spStep = (d, h, o, R) => {
    d.t += h; d.acc += h * 24; while (d.acc >= 1) { d.acc--; const x = { id: d.n++, bad: R() < 0.03, slow: R() < 0.03, at: d.t, k: null }, r = R(); if (o.m === 'all') x.k = [1, 1, 1]; else if (o.m === 'head') { const y = +(r < o.p / 100); x.k = [y, y, y]; } else if (o.m === 'each') x.k = [r, R(), R()].map(q => +(q < o.p / 100)); else x.lot = r < o.p / 100; if (x.k) spCount(d, x); d.L.push(x); if (d.L.length > 240) d.L.shift(); }
    d.L.forEach(x => { if (!x.k && d.t - x.at >= 3) { const y = +(x.bad || x.slow || x.lot); x.k = [y, y, y]; spCount(d, x); } }); d.wait = d.L.filter(x => !x.k).length; return d;
  }, spCount = (d, x) => { const s = x.k[0] + x.k[1] + x.k[2]; d.seg += s; d.done = (d.done || 0) + 1; if (s) d.keep++; if (s === 3) d.full++; if (x.bad) { d.err++; if (s === 3) d.errOk++; } };
  CS.demo('ops-sampling', {
    type: 'sim', model: { spNew, spStep }, title: '留哪些，丢哪些', size: [980, 404], minW: 720,
    stats: [{ key: 'n', label: '来了多少次请求' }, { key: 'k', label: '要存的数据量', tone: 'orange' }, { key: 'e', label: '出错的请求，能完整查到', tone: 'green' }, { key: 'w', label: '正压在内存里', tone: 'purple' }],
    controls: [{ type: 'seg', key: 'm', label: '方式', value: 'all', choices: [['all', '全部保存'], ['each', '各服务自己随机'], ['head', '头采样'], ['tail', '尾采样']], reset: true }, { type: 'range', key: 'p', label: '正常的留多少', min: 1, max: 50, step: 1, value: 10, fmt: x => x + '%', reset: true }],
    init(s, v, api) {
      s.d.m = spNew(); s.d.c = []; const g = s.group(0, 0, { layer: 'mid' }); for (let i = 0; i < 240; i++) { const x = 44 + (i % 30) * 30, y = 62 + Math.floor(i / 30) * 38; s.d.c.push([0, 1, 2].map(k => CS.S('rect', { x, y: y + k * 9.5, width: 24, height: 8, rx: 2, style: 'fill:none;stroke:none' }, g.el))); }
      const k = (x, t, c, tx) => { CS.S('rect', { x, y: 22, width: 18, height: 12, rx: 2, style: c }, g.el); s.text(x + 26, 33, tx, { size: 13.5, anchor: 'start', cls: 'mut' }); }; k(44, 0, 'fill:var(--ok)', '保存了'); k(150, 0, 'fill:var(--bg3);stroke:var(--rule)', '丢掉了'); k(256, 0, 'fill:var(--bad)', '出错的，保存了'); k(424, 0, 'fill:none;stroke:var(--bad);stroke-width:2', '出错的，被丢掉'); k(592, 0, 'fill:var(--yellow-e, #c90);opacity:.55', '还在内存里，没决定'); s.text(490, 388, '每个小方格是一次请求，从上到下三段是它经过的三个服务', { size: 14, cls: 'mut' });
      s.d.paint = v => { const d = s.d.m, f = d.n - d.L.length; s.d.c.forEach((r, i) => { const row = Math.max(0, Math.ceil(d.n / 30) - 8), x = d.L[i + row * 30 - f]; r.forEach((q, j) => { const st = !x ? 'fill:none;stroke:none' : !x.k ? 'fill:var(--yellow-e, #c90);opacity:.55' : x.k[j] ? 'fill:' + (x.bad ? 'var(--bad)' : 'var(--ok)') : x.bad ? 'fill:none;stroke:var(--bad);stroke-width:1.6' : 'fill:var(--bg3);stroke:var(--rule)'; if (q._s !== st) { q.setAttribute('style', st); q._s = st; } }); }); const D = d.done || 0; api.stat('n', d.n); api.stat('k', D ? (d.seg / D / 3 * 100).toFixed(0) + '%' : '0'); api.stat('e', d.err ? d.errOk + ' / ' + d.err : '还没有出错的', !d.err ? 'gray' : d.errOk === d.err ? 'green' : 'red'); api.stat('w', d.wait + ' 条'); };
      s.d.paint(v); api.log('大约 3% 的请求会出错。看看每种方式下，==出错的那些能不能完整查到==。');
    },
    tick(s, dt, v, api) {
      const D = s.d, d = D.m; D.acc = (D.acc || 0) + dt; while (D.acc >= 0.05) { D.acc -= 0.05; spStep(d, 0.05, v, Math.random); } D.paint(v); const n = d.done || 0; if (n < 90) return; const full = (d.full / n * 100).toFixed(full1(d.full / n));
      api.log(v.m === 'all' ? '什么都能查到，但是==一条不落地全存==，流量大了就付不起。' : v.m === 'each' ? '每个服务各掷各的骰子。三段都留住的只有 ' + full + '%（按概率算是 ' + +((v.p / 100) ** 3 * 100).toPrecision(2) + '%），==其余都是残缺的==，存了也看不懂。这是最差的一种。' : v.m === 'head' ? '一进门就决定，整条要么全留、要么全丢，很干净。可是那时候还==不知道它会出错==，' + (d.err - d.errOk) + ' 次出错的被丢掉了。' : '先放在内存里等 3 秒（真实系统一般等 30 秒），看完结果再决定：==出错的、特别慢的全留==，正常的抽 ' + v.p + '%。代价是内存里总压着 ' + d.wait + ' 条。');
    },
  });
  const full1 = x => (x < 0.01 ? 1 : 0);
})();
