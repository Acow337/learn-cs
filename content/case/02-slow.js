(() => {
  const CS = window.CS, { el, inline, clamp } = CS;

  CS.chapter({
    id: 'case-slow', line: 'S', no: 2, freq: 3,
    name: '接口突然变慢：一步步找到真凶', short: '接口突然变慢', en: 'Why Is It Slow?', kw: '接口慢 超时 P99 尾延迟 连接池 线程池 打满 jstack Full GC 慢查询 链路追踪 止血 回滚 HikariCP DNS 5 秒 排查 线上问题 对冲请求',
    ask: '「一个接口平时 50 毫秒，今天突然变成 3 秒，你怎么查？」',
    uses: ['backend-journey', 'os-debug', 'threads', 'mysql-index', 'dns-cdn', 'resilience'],
    sum: '先止血，再缩小范围，最后顺着请求找时间花在哪。八个案子等你破。',
    lead: '这道题考的是==顺序==。知道很多原因没有用，关键是用最少的步骤排除掉大多数可能。先问范围，再看时间花在哪一段，最后才打开那一段的盖子。',
    tldr: [
      '第一件事是**止血**：回滚、摘掉坏机器、限流、降级。==先恢复，再找原因。==',
      '重启之前先留现场：线程栈、堆转储、连接状态。',
      '四个问题缩小范围：==全部还是一个？一直还是偶尔？一台还是每台？什么时候开始的？==',
      '然后看**链路追踪**：时间花在哪一段，就只查那一段。',
      '不相干的接口也慢了，多半是==共用的池子被占满==：连接池、线程池。',
      '执行只要 5 ms、应用却等了 3 秒：时间花在**等连接、等锁、等回收**上。',
      '只看平均值会漏掉问题，要看 P99。一次请求问 100 个下游，每个有 1% 会慢，==整体就有 63% 会慢==。',
      '每个对外调用都要设超时。有的客户端默认会**一直等下去**。',
    ],
    body: String.raw`
## 先止血，再破案

很多人一上来就翻代码。可是每多查一分钟，就多一分钟的用户在报错。同一次事故，换个顺序看看：

@demo case-bleed

| 现象 | 先做什么 |
|---|---|
| 刚发布完就慢 | 回滚，不用等查清楚 |
| 只有一台机器慢 | 从负载均衡里摘掉它，留着慢慢看 |
| 某个下游拖累了大家 | 熔断或降级，先返回默认内容 |
| 流量突然变大 | 限流保住大多数人，同时加机器 |
| 看不出来，只能重启 | 先留下现场，再重启 |

:::warn 重启会把证据一起删掉
至少先存下这几样：线程栈连抓三次、间隔几秒；堆转储；连接状态；回收日志。摘掉流量后留一台不重启，是最好的办法。
:::

## 四个问题，砍掉大半可能

| 问题 | 如果是这样 | 先怀疑 |
|---|---|---|
| 所有接口都慢，还是就这一个？ | 就一个 | 它自己的查询、它专用的下游 |
| | 全都慢 | 共用的东西：线程池、连接池、回收、机器 |
| 一直慢，还是偶尔慢？ | 偶尔，而且很整齐 | 超时重试、定时任务、回收 |
| 一台慢，还是每台都慢？ | 一台 | 那台机器的磁盘、配置、邻居 |
| 什么时候开始的？ | 和某次改动对得上 | 就是那次改动，==哪怕看起来不相干== |

## 顺着请求走，看时间花在哪一段

域名解析 → 建立连接 → 网关 → ==排队等线程== → 业务代码 → ==排队等连接== → 数据库或下游 → 返回。

每一段都有办法量：有链路追踪最好；没有的话，Nginx 日志里的 {request_time} 减去 {upstream_response_time}，就能分出「慢在自己」还是「慢在后面」；进程内部可以用 Arthas 的 {trace} 看每个方法的耗时。

现在轮到你了。八个案子，证据随便查，==看看你最少几步能破案==：

@demo case-detective

## 一条慢查询，怎么拖垮不相干的接口

这是最常见、也最容易答漏的一种。运营跑了一个报表，结果连「修改昵称」都打不开了。因为它们==共用同一个连接池==：

@demo case-jam

> 10 条连接，每次用 20 ms → 每秒最多 500 次；其中 9 条被慢查询占住 → 每秒最多 50 次

这就是[利特尔法则](#backend-journey)。所以「把连接池调大」通常治标不治本：慢查询会把新加的也占满，而且数据库同时执行得越多，每一条反而越慢。

- **隔离**：报表用单独的连接池，最好查从库。
- **设上限**：等连接最多几百毫秒，等不到就快速失败，别让所有线程都陪着等。
- **治本**：给慢查询加索引，或者限制它的执行时间。

## 平均值很好看，用户却在抱怨

平均 60 毫秒，不代表大家都是 60 毫秒。可能 99 个人 50 毫秒，剩下 1 个人 1 秒。而一个页面常常要同时问很多个下游，==只要有一个慢，整页就慢==：

@demo case-tail

> 100 个下游，每个有 1% 的机会变慢 → 整个请求变慢的机会 = 1 − 0.99¹⁰⁰ ≈ **63%**

### 对冲：等一小会儿，没回就再问一台

不是同时发两份，而是==超过平时 95% 的请求所需的时间还没回==，才补发一份，谁先回用谁的。只多出百分之几的请求，就能砍掉大部分长尾。前提是这个操作重复做没有副作用。

## 不设超时，就是把命交给别人

| 谁 | 默认等多久 | 出处见文末 |
|---|---|---|
| Java 自带的 URLConnection | ==一直等== | 0 表示无限 |
| Go 的 http.Client | ==一直等== | 零值表示没有超时 |
| OkHttp | 连接、读、写各 10 秒 | 整次调用默认不限 |
| HikariCP 等连接 | 30 秒 | 最多 10 条连接 |
| Nginx 等后端 | 60 秒 | 两次读之间的间隔 |
| Linux 域名解析 | 5 秒，共试 2 次 | 所以「偶尔慢 5 秒」很可疑 |

:::tip 超时怎么定
按下游的 P99 再加一些余量，不要拍脑袋写 30 秒。==越靠外层的超时越长==，否则外面已经放弃了，里面还在白干。细节见[限流与熔断](#resilience)。
:::

:::say 两分钟版本
「先看影响范围，能回滚就先回滚，能摘机器就先摘，同时留好现场。
然后问四个问题：全部接口还是一个？一直慢还是偶尔慢？一台还是每台？从什么时候开始，那时改了什么？
接着看链路追踪，把 3 秒拆开，看卡在哪一段。如果卡在==拿连接==，就去找是谁占着连接，通常是别处的慢查询；如果卡在==执行==，看执行计划和扫描行数；如果卡在==等下游==，看对方状况和我们的超时；如果==每一段都变长==，看垃圾回收、CPU 限流和磁盘。
修好以后，补上超时、隔离和报警，免得下次再靠用户告诉我们。」
:::
`,
    myths: [
      { s: '接口变慢，第一步应该打开代码找问题。', v: false, w: '第一步是确认影响范围和最近的改动，能先恢复就先恢复。多数突然变慢都和发布、配置、数据量或下游的变化有关，不必从代码第一行看起。' },
      { s: '数据库里显示这条查询只用了 5 毫秒，应用却等了 3 秒，说明是网络问题。', v: false, w: '更常见的是在等连接池里的连接，时间花在应用这一侧，数据库看不到。也可能是垃圾回收停顿，或者结果集太大、传输太久。' },
      { s: '等不到连接，把连接池调大就好了。', v: false, w: '先看连接被谁占着。数据库同时执行的越多，每一条越慢。HikariCP 的建议是从「核数 × 2 + 有效磁盘数」这样的小数目开始，再靠压测调整。' },
      { s: '一个请求要并行访问 100 个下游，每个有 1% 会慢，那么大约六成请求都会慢。', v: true, w: '100 个都不慢的概率是 0.99 的 100 次方，约 37%，所以有 63% 的请求至少碰上一个慢的。下游越多，越不能只看平均值。' },
    ],
    qa: [
      { lv: 3, q: '一个接口平时 50 毫秒，突然变成 3 秒，你怎么排查？', a: '按顺序说：\n\n1. **止血**：看是不是刚发布，能回滚先回滚；只有一台慢就先摘掉\n2. **定范围**：全部接口还是一个、一直还是偶尔、一台还是每台、从什么时候开始\n3. **找出那一段**：看链路追踪，3 秒花在哪里\n4. **打开那一段**：等连接就找谁占着；执行慢就看执行计划；等下游就看对方；每段都慢就看回收、CPU、磁盘\n5. **修复与预防**：补超时、隔离、报警', f: [
        { q: '公司没有链路追踪怎么办？', a: '- 网关日志：{request_time} 减去 {upstream_response_time}，先分出慢在网关还是后端\n- 用 Arthas 的 {trace 类 方法 \'#cost > 1000\'}，只打印超过 1 秒的调用，能看到每个子调用的耗时\n- 连抓几次线程栈，看线程停在哪一行' },
        { q: '只是偶尔慢，查的时候又好了，怎么抓？', a: '让程序自己留证据：超过阈值的请求自动记录每一段耗时；用 Arthas 加条件长期挂着；定时抓线程栈。==偶尔慢却慢得很整齐，比如总是 5 秒或 30 秒，本身就是线索==：那是某个超时时间。' },
      ] },
      { lv: 3, q: '数据库里这条查询只要 5 毫秒，应用里却记录了 3 秒，时间去哪了？', a: '数据库只统计它开始执行之后的时间。剩下的可能在：\n\n1. **等连接**：连接池满了，最常见\n2. **垃圾回收停顿**：整个进程被停住\n3. **传输和解析**：一次查出几十万行\n4. **抢不到 CPU**：容器被限流，线程排不上\n\n先看连接池的「等待线程数」和「获取连接耗时」这两个指标。', f: [
        { q: '如果是等行锁呢？数据库能看出来吗？', a: '能。慢日志里有两个时间：{Query_time} 是总时间，{Lock_time} 是等锁的时间。两者几乎相等、扫描行数又很少，就是在等锁，去找没有提交的大事务，见[事务与行锁](#mysql-tx)。\n\n有个陷阱：==8.0.28 之前，判断一条语句「慢不慢」时会先扣掉等锁的时间==。等锁等了 3 秒、执行只要 5 毫秒的语句，慢日志里根本没有。手册到现在还写着「不算等锁的时间」，但源码从 8.0.28 起已经按总时间判断了。\n\n所以别只看慢日志，再查一下 {sys.innodb_lock_waits}，它直接列出谁在等谁。' },
        { q: '连接池应该设多大？', a: '往小了设，再压测。HikariCP 给的起点是「核数 × 2 + 有效磁盘数」，8 核配一块盘就是十几条。连接多不会让数据库变快，==数据库同时能干活的就那么几个核==，多出来的只是换个地方排队。' },
      ] },
      { lv: 3, q: '线程池打满了，怎么知道是谁占的？', a: '连抓三次线程栈，间隔几秒，==看大多数线程停在同一行==：\n\n- 停在读网络：在等某个下游，看地址是谁\n- 停在 {HikariPool.getConnection}：在等数据库连接\n- 停在同一把锁：看是谁持有它\n- 都在运行、位置各不相同：真的是 CPU 忙\n\n然后给那个下游设超时、熔断，或者给它单独一个线程池。', f: [
        { q: '为什么一个不重要的下游能拖垮整个服务？', a: '因为大家共用线程。每秒有 20 个请求要调用它，它从 20 毫秒变成 30 秒，就需要 20 × 30 = 600 个线程同时等着，200 个线程十秒就占光了，其他接口连开始的机会都没有。' },
      ] },
      { lv: 2, q: 'P99 是什么？为什么不看平均值？', a: 'P99 是把所有请求从快到慢排好，第 99% 位置的那个耗时，表示==只有 1% 的请求比它更慢==。\n\n平均值会被大量快请求稀释：99 个 50 毫秒加 1 个 1 秒，平均约 60 毫秒，看着很正常。而且越活跃的用户请求越多，越容易碰到那 1%。', f: [
        { q: '怎么降低 P99？', a: '- 减少一次请求依赖的下游数量，不重要的改成异步\n- 对冲请求：超过 P95 还没回就再问一台\n- 隔离快慢任务，别让大查询和小查询排同一个队\n- 减少停顿：控制对象分配，避免 Full GC' },
        { q: '每台机器都算了 P99，能不能取平均得到总的 P99？', a: '==不能==。百分位数不能直接平均。应该上报耗时的分布，也就是每个区间各有多少个请求，把各台的分布加起来，再从总分布里算。' },
      ] },
      { lv: 2, q: '接口每隔一段时间就慢一次，你会怀疑什么？', a: '先看间隔有没有规律，再去对时间表：\n\n- 十几分钟一次、每次两三秒：垃圾回收\n- 整点、零点：定时任务、备份、报表、日志切割\n- 正好等于缓存有效期：大批缓存同时过期，见[缓存三大坑](#cache)\n- 毫无规律但总是 5 秒：域名解析超时\n\n把==变慢的时刻==和这些事件画在同一条时间轴上，通常一眼就能看出来。' },
      { lv: 1, q: '超时时间应该设多少？', a: '以下游的 P99 为基准，留一些余量。比如 P99 是 200 毫秒，可以设 500 毫秒。\n\n另外两条规矩：外层的超时要比内层长；如果会重试，外层要能装得下==所有重试加起来的时间==。', f: [
        { q: '超时以后重试，会不会让情况更糟？', a: '会。下游已经忙不过来，每个请求再重试两次，压力直接变成三倍。所以重试要==限次数、加随机间隔、只在一层做==，并且配合熔断，见[限流与熔断](#resilience)。' },
      ] },
    ],
    refs: [
      ['长尾效应：The Tail at Scale', 'https://www.barroso.org/publications/TheTailAtScale.pdf'],
      ['HikariCP：连接池应该设多大', 'https://github.com/brettwooldridge/HikariCP/wiki/About-Pool-Sizing'],
      ['MySQL 手册：慢查询日志', 'https://dev.mysql.com/doc/refman/8.4/en/slow-query-log.html'],
      ['MySQL 源码：8.0.28 起，等锁的时间也算进慢查询', 'https://github.com/mysql/mysql-server/blob/mysql-8.0.28/sql/sql_class.cc#L3165'],
      ['Arthas：trace 命令', 'https://arthas.aliyun.com/doc/trace.html'],
      ['Kubernetes 议题：DNS 偶发延迟 5 秒', 'https://github.com/kubernetes/kubernetes/issues/56903'],
      ['resolv.conf(5)：超时与重试次数', 'https://man7.org/linux/man-pages/man5/resolv.conf.5.html'],
      ['Java URLConnection：超时为 0 表示无限', 'https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/net/URLConnection.html'],
      ['Go net/http：Client.Timeout', 'https://pkg.go.dev/net/http#Client'],
      ['Google SRE：事故管理', 'https://sre.google/sre-book/managing-incidents/'],
    ],
  });

  /* ---------- 先止血还是先破案 ---------- */
  CS.demo('case-bleed', {
    title: '同一次事故，两种处理顺序', size: [960, 440],
    options: [{ key: 'm', label: '接到报警后', value: 'dig', choices: [['dig', '先查清楚再动手'], ['fix', '先恢复，再慢慢查']] }],
    intro: '10:00 发布了新版本，10:02 开始有三成请求失败。平时每分钟 2 万次请求。红色面积就是受影响的请求。',
    setup(s) {
      const X = m => 70 + m * 13.2, Y = p => 330 - p * 6.4; s.d.X = X; s.d.Y = Y; s.d.at = 0; s.d.v = 0;
      s.panel(70, 90, 13.2 * 62, 240, '', { layer: 'back' }); [0, 10, 20, 30].forEach(p => { s.line(70, Y(p), 70 + 13.2 * 62, Y(p), { tone: 'gray', lw: p ? 0.6 : 1.4, dash: !!p }); s.text(60, Y(p), p + '%', { size: 13, anchor: 'end', cls: 'mut' }); });
      [0, 10, 20, 30, 40, 50, 60].forEach(m => s.text(X(m), 350, m === 60 ? '11:00' : '10:' + String(m).padStart(2, '0'), { size: 13, cls: 'mut' })); s.text(70, 74, '失败的请求占比', { size: 13.5, anchor: 'start', cls: 'mut' });
      s.d.g = s.group(0, 0).tone('red'); s.d.a = CS.S('path', { style: 'fill:var(--f)' }, s.d.g.el); s.d.l = CS.S('path', { class: 'ln', 'stroke-width': 3 }, s.d.g.el); s.d.pts = [[0, 0]];
      s.n.sum = s.text(480, 34, '受影响的请求：0', { size: 24, weight: 800, tone: 'red' }); s.d.sum = 0;
      s.draw = () => { const P = s.d.pts, q = P.map(p => X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)); s.d.l.setAttribute('d', 'M' + q.join('L')); s.d.a.setAttribute('d', 'M' + q.join('L') + 'L' + X(P[P.length - 1][0]).toFixed(1) + ' ' + Y(0) + 'L' + X(0) + ' ' + Y(0) + 'z'); let a = 0; for (let i = 1; i < P.length; i++) a += (P[i][0] - P[i - 1][0]) * (P[i][1] + P[i - 1][1]) / 200 * 2; s.n.sum.label('受影响的请求：' + (a < 0.05 ? '0' : a.toFixed(1) + ' 万')); };
      s.go = async (m, v, ms) => { const p0 = s.d.pts[s.d.pts.length - 1], p = [...p0]; s.d.pts.push(p); await s.tween(ms || 900, t => { p[0] = p0[0] + (m - p0[0]) * t; p[1] = p0[1] + (v - p0[1]) * t; s.draw(); }, CS.EASE.lin); };
      s.mark = async (m, str, tone, row) => { const y = 386 + (row || 0) * 29, w = CS.textW(str, 13) + 20, x = clamp(X(m), 70 + w / 2, 890 - w / 2); s.line(X(m), 361, X(m), y - 12, { tone, lw: 1.5 }); CS.S('circle', { cx: X(m), cy: 330, r: 5, style: 'fill:var(--e)' }, s.group(0, 0).tone(tone).el); const c = s.chip(x, y, str, { tone, size: 13 }); if (!s.instant) await c.pop(); };
      s.draw();
    },
    steps: o => [
      { t: '10:00 新版本上线', d: '一切看起来正常，大家去倒水了。', async run(s) { await s.go(2, 0, 700); await s.mark(0, '发布', 'blue'); } },
      { t: '10:02 三成请求开始失败', d: '报警规则要连续两分钟异常才会响，所以==10:04 才有人知道==。', async run(s) { await s.go(2.4, 30, 300); await s.go(4, 30, 500); await s.mark(4, '报警', 'red', 1); } },
    ].concat(o.m === 'fix' ? [
      { t: '10:06 一对时间：刚发布完就出事', d: '不知道原因，但==时间对得上，就够做决定了==。马上回滚。', async run(s) { await s.go(6, 30, 700); await s.mark(8.5, '回滚', 'green'); } },
      { t: '10:09 恢复了', d: '此时仍然不知道为什么。没关系，用户已经能用了。', async run(s) { await s.go(8.5, 30, 500); await s.go(9, 0, 400); await s.go(10, 0, 200); s.check(s.d.X(9) + 40, 310); } },
      { t: '10:40 在测试环境里找到原因', d: '新代码把一个查询写进了循环里。现在不用赶时间，可以好好改、好好测。==同一个问题，失败的请求少了将近九成。==', async run(s) { await s.go(60, 0, 1600); await s.mark(40, '找到原因', 'gray'); await s.mark(56, '改好再发', 'blue'); } },
    ] : [
      { t: '10:20 翻日志，怀疑是数据库', d: '线上每分钟仍有六千个请求在失败。查的人越急，越容易看漏。', async run(s) { await s.go(20, 30, 1200); await s.mark(20, '怀疑数据库', 'yellow'); } },
      { t: '10:33 找到了：查询写进了循环里', d: '真凶就在新代码里。可是知道原因和恢复服务，==是两件事==。', async run(s) { await s.go(33, 30, 1000); await s.mark(33, '找到原因', 'yellow'); } },
      { t: '10:55 改好代码、测试、发布，终于恢复', d: '一共持续 53 分钟，三十多万次请求受影响。==其实 10:06 就能回滚。==', async run(s) { await s.go(54.6, 30, 1500); await s.go(55, 0, 300); await s.go(60, 0, 300); await s.mark(55, '修复上线', 'green'); } },
    ]),
  });

  /* ---------- 八个案子 ---------- */
  const CLUE = [['scope', '范围：谁慢、多慢'], ['change', '最近改了什么'], ['trace', '链路追踪'], ['host', '机器：CPU 内存 磁盘'], ['stack', '线程栈'], ['gc', '回收日志'], ['db', '数据库'], ['cache', '缓存命中率'], ['net', '网络与连接']];
  const VER = [['pool', '别处的慢查询占满了连接池'], ['down', '下游变慢，我们又没设超时'], ['gc', '垃圾回收把整个进程停住了'], ['hot', '热门缓存过期，请求一起压到数据库'], ['dns', '域名解析丢包，等满了一次超时'], ['plan', '查询走错了索引'], ['log', '磁盘慢，写日志把大家堵住了'], ['lock', '有大事务占着行锁']];
  const OK = {
    change: '最近一周没有发布，流量也和平时一样。', host: 'CPU 18%　内存 55%　磁盘延迟 1 ms\n都很闲。', stack: '连抓三次，大多数线程在等新任务，没有扎堆。', gc: 'Pause Young  平均 8 ms，每分钟两次\n没有 Full GC。', db: '没有新增慢日志，正在执行的语句不到 5 条。', cache: '命中率 99.1%，和昨天一样。', net: '重传率 0.01%，各种状态的连接数都正常。',
  };
  const CASES = [
    { a: 'pool', s: '「查询订单」平时 20 毫秒，下午开始一直要 3 秒左右。', scope: '只有要查数据库的接口慢，纯读缓存的接口正常。\n每台机器都一样。', change: '最近三天没有发布。\n运营今天下午上线了一个新报表。', trace: '总耗时            3012 ms\n  获取数据库连接  2988 ms  ◀\n  执行查询           6 ms\n  其他              18 ms', stack: '"http-nio-8080-exec-87" TIMED_WAITING\n  at com.zaxxer.hikari.pool.HikariPool.getConnection\n200 个线程里有 190 个停在这一行  ◀', db: 'SHOW PROCESSLIST 里有 10 条一样的语句，已执行几十秒：\n  SELECT … FROM orders WHERE remark LIKE \'%加急%\'  ◀', w: '查询本身只要 6 毫秒，时间全花在**等连接**上。10 条连接都被报表的模糊查询占着。', f: '**止血**：先结束那 10 条报表查询。**根治**：报表用单独的连接池、查从库，并限制执行时间。', l: '#mysql-index' },
    { a: 'gc', s: '整个服务每隔十几分钟卡住一次，每次两三秒，然后自己好了。', scope: '卡住的时候，这台机器上所有接口一起慢；别的机器在别的时刻卡。\nP50 正常，P99 很高  ◀', change: '昨天新增了「导出全部订单」功能。', trace: '没有哪一段特别突出，每一段都变长了。\n连只返回固定文字的健康检查，也用了 2.9 秒  ◀', host: 'CPU 偶尔冲到 100%，持续两三秒\n内存一直很高', stack: '卡住的那几秒，连线程栈都迟迟抓不出来。', gc: 'GC(318) Pause Full (G1 Compaction Pause)\n  4080M->3912M(4096M) 2861.447ms  ◀\n回收完，内存仍然几乎是满的。', w: '连什么都不做的接口也慢，说明**整个进程被停住了**。回收一次要 2.8 秒，而且几乎没收回什么。', f: '**止血**：摘掉流量，存下堆转储，再重启。**根治**：导出功能改成一批一批地读，别把几十万行一次装进内存。', l: '#os-alloc' },
    { a: 'down', s: '首页 10:20 开始越来越慢，十分钟后所有接口都超时。', scope: '先是首页慢，后来连「修改昵称」也慢。\n每台机器都一样。', change: '我们没有发布。\n推荐服务的同事 10:18 发布了新版本  ◀', trace: '首页  总耗时      30012 ms\n  查用户信息          4 ms\n  调用推荐服务    29981 ms  ◀\n修改昵称：根本没有开始执行，一直在排队', host: 'CPU 3%　内存 48%　磁盘延迟 1 ms\n闲得有点反常。', stack: '200 个线程里有 198 个停在：\n  at java.net.Socket$SocketInputStream.read\n  … RecommendClient.query  ◀', net: '有 198 条到推荐服务的连接，状态都是 ESTABLISHED，\n但上面没有数据往来。', w: '机器很闲，线程却用光了：**全在等推荐服务回话**。没有设超时，它不回，我们就一直等。', f: '**止血**：关掉首页的推荐，返回默认内容。**根治**：设超时、加熔断，给推荐服务单独一个线程池。', l: '#resilience' },
    { a: 'hot', s: '10:00 整，商品详情页突然全慢，几分钟后自己好了。', scope: '只有商品详情慢，而且集中在一款爆款商品上。\n每台机器都一样。', trace: '读缓存          1 ms   没有命中  ◀\n查数据库     4120 ms', host: '应用服务器很闲。\n数据库那台 CPU 100%。', stack: '大量线程停在执行同一条查询上。', db: '同一条语句有 2800 个正在同时执行  ◀\n单独执行一次只要 30 ms。', cache: '10:00:00 从 99% 掉到 61%  ◀\n这款商品的缓存是昨天 10:00 写入的，有效期正好 24 小时。', w: '缓存在整点过期，几千个请求**同时发现没有缓存，又同时去查数据库**。这叫缓存击穿。', f: '**止血**：手动把这条缓存写回去。**根治**：只让一个请求去查，其他人等结果；热门数据提前续期，有效期加随机值。', l: '#cache' },
    { a: 'dns', s: '调用外部支付接口，绝大多数 80 毫秒，偶尔一次要 5 秒多。', scope: '大约千分之三的请求慢。\n慢的那些非常整齐，都在 5.0 到 5.1 秒之间  ◀', trace: '总耗时         5083 ms\n  解析域名     5004 ms  ◀\n  建连与握手     31 ms\n  等待响应       46 ms', net: '抓包：第一个域名查询发出去没有回音，\n5 秒后又发了一次，2 ms 就回来了  ◀', w: '「不多不少正好 5 秒」就是最大的线索：**Linux 解析域名默认等 5 秒才重试**。容器环境里，两个同时发出的查询在连接跟踪那里相撞，会丢掉一个。', f: '**止血**：复用长连接，减少解析次数。**根治**：在每台机器上放一个本地域名缓存，并升级内核。', l: '#dns-cdn' },
    { a: 'plan', s: '「我的订单」从昨晚开始变慢，可是没有人改过代码。', scope: '只有这一个接口慢，每个用户都慢，每台机器都慢。', change: '没有发布。\n昨晚归档任务删掉了三千万行旧订单  ◀', trace: '总耗时         2831 ms\n  获取连接        1 ms\n  执行查询     2810 ms  ◀', db: 'Query_time: 2.806513  Lock_time: 0.000004\nRows_sent: 20  Rows_examined: 4183920  ◀\nEXPLAIN：索引从 idx_user_time 变成了 idx_status', w: '为了返回 20 行，看了 418 万行。大量删除之后**统计信息变了，优化器换了索引**。', f: '**止血**：在语句里指定原来的索引，或者重新收集统计信息。**根治**：建更合适的联合索引，并给「扫描行数」加报警。', l: '#mysql-index' },
    { a: 'log', s: '三号机器上的接口都变成一两秒，其他机器正常。', scope: '只有一台机器慢，这台上的接口全都慢  ◀', change: '前天有人在三号机器上打开了 DEBUG 日志，忘了关。', trace: '每打印一行日志，就有几十毫秒的空白。', host: 'CPU 9%　内存 52%\n磁盘延迟 640 ms，写入队列很长  ◀', stack: '180 个线程 WAITING (parking)：\n  at ch.qos.logback.core.OutputStreamAppender.writeBytes  ◀\n都在等同一把写日志的锁。', w: '日志是一行一行写的，**写之前要先拿锁**。磁盘一慢，拿着锁的人写不完，后面的人全都等着。', f: '**止血**：调回日志级别。**根治**：异步写日志，队列满了丢掉不重要的，见「日志库」那一站。', l: '#case-logger' },
    { a: 'lock', s: '给商品改价格，平时 10 毫秒，现在要等很久，有的直接报错。', scope: '只有修改商品的接口慢，查询商品都正常  ◀', change: '没有发布。\n运营 14:00 启动了批量调价。', trace: '执行更新     50003 ms，报错：\n  Lock wait timeout exceeded  ◀', db: 'Query_time: 2.914021  Lock_time: 2.913806\nRows_examined: 1  ◀\n另有一个事务已经打开 11 分钟，还没提交。', w: '只看 1 行，却花了 2.9 秒，其中 2.9 秒都在**等锁**。批量调价把几万行放在一个事务里改，锁一直没放。', f: '**止血**：结束那个大事务。**根治**：批量任务拆成每次几百行，改完就提交。', l: '#mysql-tx' },
  ];
  CS.demo('case-detective', {
    type: 'widget', tag: '破案', title: '八个案子：用最少的线索找到真凶',
    intro: '随便查证据，每查一条算一步。有把握了，在下面选出真凶。证据里的 ◀ 标出最可疑的一行。',
    mount(root) {
      let k = 0, seen = [], cur = null, res = null, best = {};
      const bar = el('div.w-chips', { style: { marginBottom: '14px' } }), sym = el('p', { style: { margin: '0 0 14px', fontSize: '17px', fontWeight: 650, lineHeight: 1.65 } }), two = el('div.w-two'), L = el('div.w-grid', { style: { gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: '8px', alignContent: 'start' } }), R = el('div.w-out', { 'aria-live': 'polite', style: { minHeight: '172px' } }), Q = el('div.w-grid', { style: { gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,240px),1fr))', gap: '8px' } }), V = el('div', { 'aria-live': 'polite' }), h = el('h4', { style: { margin: '4px 0 8px' } });
      root.append(bar, sym, two, h, Q, V); two.append(L, R);
      const get = c => CASES[k][c] || OK[c], pick = (tone, on, dim) => 'padding:8px 12px;border-radius:7px;text-align:left;font-size:14.5px;line-height:1.5;border:1.5px solid ' + (on ? 'var(--e,var(--ink))' : 'var(--rule)') + ';background:' + (on ? 'var(--f,var(--bg3))' : 'var(--panel)') + ';color:' + (on ? 'var(--x,var(--ink))' : dim ? 'var(--ink3)' : 'var(--ink)');
      const draw = () => {
        const c = CASES[k]; bar.textContent = ''; CASES.forEach((x, i) => bar.append(el('button' + (best[i] ? '.t-green' : ''), { type: 'button', 'aria-pressed': String(i === k), style: { fontFamily: 'var(--sans)' }, onclick: () => { k = i; seen = []; cur = res = null; draw(); } }, '案子 ' + (i + 1) + (best[i] ? ' ✓' : ''))));
        sym.textContent = c.s; L.textContent = ''; Q.textContent = ''; V.textContent = ''; R.textContent = '';
        CLUE.forEach(([id, t]) => L.append(el('button', { type: 'button', 'aria-pressed': String(cur === id), style: pick('', cur === id, seen.includes(id)), onclick: () => { cur = id; if (!seen.includes(id)) seen.push(id); draw(); } }, t)));
        if (cur) R.append(el('b', CLUE.find(x => x[0] === cur)[1]), el('pre', { style: { margin: '8px 0 0', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', font: '14px/1.75 var(--mono)', background: 'none', padding: 0, border: 0, color: 'var(--ink)' } }, get(cur).split('\n').map((l, i) => el('span' + (/◀/.test(l) ? '.t-yellow' : ''), { style: Object.assign({ display: 'block' }, /◀/.test(l) ? { background: 'var(--f)', color: 'var(--x)', margin: '0 -8px', padding: '0 8px', borderRadius: '4px' } : {}) }, l || ' '))));
        else R.append(el('p', { style: { color: 'var(--ink2)' } }, '先挑一条线索。问哪个最划算？'));
        h.textContent = '真凶是谁？（已查 ' + seen.length + ' 条线索）';
        VER.forEach(([id, t]) => { const on = res === id, good = id === c.a; Q.append(el('button' + (on ? (good ? '.t-green' : '.t-red') : ''), { type: 'button', 'aria-pressed': String(on), style: pick('', on), onclick: () => { res = id; if (good) best[k] = Math.min(best[k] || 99, seen.length); draw(); } }, t)); });
        if (!res) return;
        const good = res === c.a;
        V.append(el('div.w-out' + (good ? '.t-green' : '.t-red'), { style: { marginTop: '12px', borderColor: 'var(--e)' } }, el('p', { html: inline(good ? '**破案了，用了 ' + seen.length + ' 条线索。** ' + c.w : '**证据对不上。** ' + (!seen.includes('trace') ? '先看看链路追踪：时间到底花在哪一段？' : !seen.includes('scope') ? '再确认一下范围：是谁在慢，一直慢还是偶尔慢？' : !seen.includes('db') ? '数据库和线程栈还没看完。' : '回头找带 ◀ 的那几行，把它们连起来想。')) }), good ? el('p', { html: inline(c.f + ' [相关的站](' + c.l + ')') }) : null));
        if (good && Object.keys(best).length === CASES.length) V.append(el('p', { style: { margin: '12px 2px 0' }, html: inline('**八个案子全破了。** 平均用了 ' + (Object.values(best).reduce((a, b) => a + b, 0) / CASES.length).toFixed(1) + ' 条线索。多数案子只要「范围」和「链路追踪」两条，==就能知道该往哪儿看==。') }));
      };
      draw();
    },
  });

  /* ---------- 连接池被占满 ---------- */
  CS.demo('case-jam', {
    type: 'sim', title: '一个连接池，两种查询', size: [960, 400],
    intro: '蓝色是快查询，每秒来 16 个，每个约 0.2 秒；红色是报表的慢查询，每个 8 秒。把慢查询调多一点，看蓝色的怎么跟着遭殃。',
    stats: [{ key: 'w', label: '快查询平均要等', tone: 'blue' }, { key: 'q', label: '正在排队', tone: 'yellow' }, { key: 's', label: '被慢查询占着的连接', tone: 'red' }, { key: 'd', label: '放弃的', tone: 'gray' }],
    controls: [
      { type: 'range', key: 'r', label: '慢查询每分钟来几个', min: 0, max: 120, step: 5, value: 20, fmt: x => x + ' 个' },
      { type: 'range', key: 'n', label: '连接数', min: 4, max: 20, value: 10, reset: true, fmt: x => x + ' 条' },
      { type: 'toggle', key: 'iso', label: '慢查询只许用 3 条', reset: true }, { type: 'toggle', key: 'to', label: '等 1.5 秒没拿到就放弃' },
    ],
    init(s, v) {
      s.d = { t: 0, ef: 0, es: 0, Q: [], S: [], W: [], drop: 0, out: [] };
      s.panel(20, 40, 470, 300, '排队等连接'); s.panel(520, 40, 420, 300, '连接池');
      for (let i = 0; i < v.n; i++) { const x = 566 + (i % 5) * 82, y = 108 + Math.floor(i / 5) * 62, iso = v.iso && i >= v.n - 3; const b = s.box(x, y, 68, 48, { tone: 'gray', dash: iso, r: 6 }); s.d.S.push({ b, x, y, job: null, iso, bar: CS.S('rect', { x: -28, y: 14, width: 0, height: 5, rx: 2.5, style: 'fill:var(--e)' }, b.el) }); }
      if (v.iso) s.text(730, 326, '虚线的 3 条只给慢查询用', { size: 13, cls: 'mut' });
      s.n.msg = s.text(480, 372, '', { size: 16, weight: 700 });
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; d.ef += dt * 16; d.es += dt * v.r / 60;
      const add = slow => { const n = s.group(-10, 190); CS.S('circle', { r: slow ? 9 : 6, style: 'fill:var(--e)' }, n.el); n.tone(slow ? 'red' : 'blue'); d.Q.push({ n, slow, t0: d.t }); };
      while (d.ef > 1) { d.ef--; if (d.Q.length < 600) add(false); } while (d.es > 1) { d.es--; if (d.Q.length < 600) add(true); }
      for (const c of d.S) if (c.job) { c.left -= dt; c.bar.setAttribute('width', clamp(1 - c.left / c.dur, 0, 1) * 56); if (c.left <= 0) { d.out.push(c.job); c.job = null; c.b.tone('gray'); c.bar.setAttribute('width', 0); } }
      for (const c of d.S) if (!c.job) { const i = d.Q.findIndex(q => !v.iso || c.iso === q.slow); if (i < 0) continue; const q = d.Q.splice(i, 1)[0]; if (!q.slow) { d.W.push(d.t - q.t0); if (d.W.length > 40) d.W.shift(); } c.job = q; c.dur = c.left = q.slow ? 8 : 0.18 + Math.random() * 0.06; c.b.tone(q.slow ? 'red' : 'blue'); q.at = c; }
      for (let i = d.Q.length - 1; i >= 0; i--) { const q = d.Q[i]; if (v.to && d.t - q.t0 > 1.5) { d.Q.splice(i, 1); d.drop++; q.fall = 1; q.n.tone('gray'); d.out.push(q); } }
      d.Q.forEach((q, i) => { const tx = 466 - Math.floor(i / 12) * 21, ty = 78 + (i % 12) * 21; q.n.set({ x: q.n.x + (tx - q.n.x) * Math.min(1, dt * 9), y: q.n.y + (ty - q.n.y) * Math.min(1, dt * 9), o: tx < 44 ? 0 : 1 }); });
      for (const c of d.S) if (c.job) c.job.n.set({ x: c.job.n.x + (c.x - c.job.n.x) * Math.min(1, dt * 16), y: c.job.n.y + (c.y - 5 - c.job.n.y) * Math.min(1, dt * 16), o: 1 });
      for (let i = d.out.length - 1; i >= 0; i--) { const q = d.out[i]; q.n.set(q.fall ? { y: q.n.y + dt * 260, o: q.n.o - dt * 2.4 } : { x: q.n.x + dt * 520, o: q.n.o - dt * 3 }); if (q.n.o <= 0) { q.n.remove(); d.out.splice(i, 1); } }
      const wait = d.W.length ? d.W.reduce((a, b) => a + b, 0) / d.W.length : 0, now = d.Q.find(q => !q.slow), age = now ? d.t - now.t0 : 0, w = Math.max(wait, age > 1 ? age : 0), sl = d.S.filter(c => c.job && c.job.slow).length;
      api.stat('w', w < 0.05 ? '不用等' : w.toFixed(1) + ' 秒', w > 1 ? 'red' : w > 0.2 ? 'yellow' : 'blue'); api.stat('q', d.Q.length >= 600 ? '600 以上' : d.Q.length); api.stat('s', sl + ' / ' + v.n); api.stat('d', d.drop);
      s.n.msg.label(sl === v.n ? '连接全被慢查询占住了，快查询一个也进不去' : w > 1 ? '留给快查询的连接不够用' : v.iso && sl === 3 ? '慢查询在自己的 3 条里排队，影响不到别人' : '').tone(sl === v.n || w > 1 ? 'red' : 'green');
    },
  });

  /* ---------- 尾延迟 ---------- */
  const bh = ms => Math.max(3, Math.log10(Math.max(ms, 5) / 4) * 116);
  CS.demo('case-tail', {
    type: 'sim', title: '问的人越多，越容易碰上慢的', size: [960, 420],
    intro: '每个小方块是一个下游。一次请求要等所有方块都回来才算完，只要有一个红的，整次请求就慢。右边每根竖条是一次请求。',
    stats: [{ key: 'th', label: '算出来：请求变慢的机会', tone: 'yellow' }, { key: 'me', label: '跑出来的', tone: 'red' }, { key: 'p50', label: 'P50', tone: 'blue' }, { key: 'p99', label: 'P99', tone: 'red' }, { key: 'ex', label: '多发的请求' }],
    controls: [{ type: 'range', key: 'n', label: '一次请求问几个下游', min: 1, max: 100, value: 100, reset: true }, { type: 'range', key: 'p', label: '每个下游变慢的机会', min: 0.1, max: 5, step: 0.1, value: 1, reset: true, fmt: x => x.toFixed(1) + '%' }, { type: 'toggle', key: 'h', label: '20 毫秒没回，就再问一台', reset: true }],
    init(s, v) {
      s.d = { t: 0, c: [], all: [], bars: [], ex: 0, sent: 0, slow: 0 };
      s.panel(20, 34, 380, 350, '下游服务'); s.panel(424, 34, 516, 350, '最近的请求，越高越慢');
      const cols = Math.ceil(Math.sqrt(v.n * 1.05)), step = Math.min(66, 330 / cols), rows = Math.ceil(v.n / cols), w = step - Math.max(3, step * 0.14), x0 = 210 - (cols * step) / 2, y0 = 222 - (rows * step) / 2;
      const g = s.group(0, 0); for (let i = 0; i < v.n; i++) s.d.c.push(CS.S('rect', { x: x0 + (i % cols) * step + (step - w) / 2, y: y0 + Math.floor(i / cols) * step + (step - w) / 2, width: w, height: w, rx: Math.min(6, w * 0.2), style: 'fill:var(--gray-f)' }, g.el));
      s.d.g = s.group(0, 0); [[20, '20 毫秒'], [1000, '1 秒']].forEach(([ms, t]) => { const y = 366 - bh(ms); s.line(440, y, 860, y, { tone: 'gray', lw: 0.8, dash: true }); s.text(868, y, t, { size: 13, anchor: 'start', cls: 'mut' }); });
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; d.age = (d.age || 0) + dt; if (d.t < 0.22) return; d.t = 0;
      const p = v.p / 100, one = () => (Math.random() < p ? 900 + Math.random() * 200 : 6 + Math.random() * 12); let max = 0;
      d.c.forEach(c => { let ms = one(); d.sent++; let tone = 'blue'; if (ms > 20) { tone = 'red'; if (v.h) { d.ex++; const b = 20 + one(); if (b < ms) { ms = b; tone = 'yellow'; } } } max = Math.max(max, ms); c.setAttribute('style', 'fill:var(--' + tone + '-e);opacity:' + (tone === 'blue' ? 0.45 : 1)); });
      d.all.push(max); if (max > 500) d.slow++; if (d.all.length > 4000) d.all.shift();
      const N = 70, a = d.all.slice(-N); while (d.bars.length < a.length) d.bars.push(CS.S('rect', { width: 4.4, rx: 1.5 }, d.g.el));
      a.forEach((ms, i) => { const h = bh(ms); d.bars[i].setAttribute('x', 442 + (N - a.length + i) * 6); d.bars[i].setAttribute('y', 366 - h); d.bars[i].setAttribute('height', h); d.bars[i].setAttribute('style', 'fill:var(--' + (ms > 500 ? 'red' : ms > 20 ? 'yellow' : 'blue') + '-e)'); });
      const S = [...d.all].sort((x, y) => x - y), q = f => S[Math.min(S.length - 1, Math.ceil(S.length * f) - 1)], F = ms => (ms > 500 ? '约 1 秒' : Math.round(ms) + ' ms'), pe = v.h ? p * p : p;
      const pc = x => (x * 100 >= 10 ? Math.round(x * 100) : (x * 100).toFixed(x * 100 >= 1 ? 1 : 2)) + '%';
      api.stat('th', pc(1 - Math.pow(1 - pe, v.n))); api.stat('me', pc(d.slow / d.all.length)); api.stat('p50', F(q(0.5)), q(0.5) > 500 ? 'red' : 'blue'); api.stat('p99', d.all.length < 100 ? '还不够 100 次' : F(q(0.99)), q(0.99) > 500 ? 'red' : 'blue'); api.stat('ex', pc(d.ex / d.sent));
      if (d.all.length === 60) api.log(v.h ? '补发只在「20 毫秒还没回」时才发生，所以==只多出百分之几的请求==，却要两台同时慢才会真的慢。' : v.n > 30 ? '每个下游都有 ' + (100 - v.p).toFixed(1) + '% 的时候是快的，可是 ' + v.n + ' 个凑在一起，==全都快反而成了少数==。把下游数量调到 1 对比一下。' : '下游少的时候，慢的机会也少。把数量往上拉，看看从多少个开始，慢变成了常态。');
    },
  });

})();
