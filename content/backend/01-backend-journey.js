(() => {
  const CS = window.CS, { el, inline } = CS;

  CS.chapter({
    id: 'backend-journey', line: 'B', no: 1, freq: 3,
    name: '后端全景：一个请求的机房之旅', short: '后端全景', en: 'The Life of a Backend Request', kw: 'QPS TPS RT P99 并发 利特尔法则 延迟数字 容量估算 无状态 水平扩展 高可用 SLA 排查',
    sum: '先建立全局地图：请求经过哪些组件，各花多少时间，瓶颈通常在哪。',
    lead: '后端八股看起来零散，其实都长在同一条链路上。这一站先走一遍完整链路，记住每一段的**数量级**，再学两个能算出瓶颈的公式。之后每一站，都是把其中一个方框放大。',
    tldr: [
      '典型链路：负载均衡 → 网关 → 应用（线程池）→ 缓存 → 数据库，写操作再丢给消息队列异步处理。',
      '数量级：内存 **100 ns**，SSD 随机读 **100 μs**，同机房往返 **0.5 ms**，机械盘寻道 **10 ms**，跨洋往返 **150 ms**。',
      '==利特尔法则：并发数 = QPS × 平均响应时间==。用它估算线程数和连接数。',
      '看延迟要看 **P99** 而不是平均值；链路越长，长尾越容易被放大。',
      '利用率超过 **70% 到 80%** 后，排队时间会急剧上升。',
      '应用要做成**无状态**，才能随时加机器；状态放到 Redis、数据库、对象存储。',
      '三大法宝：**缓存**（少算）、**异步**（晚点算）、**拆分**（分头算）。',
    ],
    body: String.raw`
## 一次请求经过了谁

三种典型请求切换着看。注意顶部的时间账：==缓存命中和未命中能差十倍，而网络和业务计算其实占比很小==。

@demo be-journey

| 组件 | 职责 | 单机大致能力 | 详细讲解 |
|---|---|---|---|
| 四层负载均衡（LVS） | 按 IP 和端口转发，不看内容 | 数十万到上百万连接 | [限流与熔断](#resilience) |
| 七层网关（Nginx） | TLS 终止、路由、限流、压缩 | 数万 QPS | [限流与熔断](#resilience) |
| 应用服务 | 业务逻辑 | 几百到几千 QPS | [线程池](#threads) |
| Redis | 缓存、计数、锁 | 约 10 万 QPS | [Redis 内核](#redis-core) |
| MySQL | 持久化、事务 | 简单查询数千到上万 QPS | [索引](#mysql-index) |
| Kafka | 异步、削峰 | 单机数十万条每秒 | [消息队列](#mq) |

这些数字受硬件、数据大小、查询复杂度影响极大，记住数量级用来做估算，真实值一定要压测。

## 延迟的数量级，要刻在脑子里

如果把 1 纳秒放大成 1 秒，每种操作要等多久？

@demo latency-scale

从这张图能直接推出很多设计决策：为什么要有缓存、为什么要批量、为什么循环里查数据库（N+1 问题）是灾难、为什么 B+ 树拼命降低树高。

## 两个公式，算出要多少资源

### 利特尔法则

> 系统中的并发数 L = 到达速率 λ × 平均停留时间 W

例：接口平均耗时 100 ms，目标 1000 QPS，那么同一时刻有 1000 × 0.1 = **100** 个请求正在处理。如果是一个请求占一个线程的模型，至少要 100 个线程；每个请求占用数据库连接 20 ms，则平均需要 1000 × 0.02 = **20** 个连接。

反过来也能看出：==响应时间翻倍，需要的线程数就翻倍==。下游一变慢，上游线程池瞬间占满，这就是雪崩的开始。

### 利用率和排队

拖动到达速率，看平均延迟在什么位置突然翘起来。

@demo queueing

### 容量估算怎么算

:::case 日活 1000 万的应用，要多少台机器
1. 每人每天 50 次请求 → 5 亿次每天
2. 平均 QPS = 5 亿 ÷ 86400 ≈ **5800**
3. 峰值按平均的 3 到 5 倍 → 约 **2.5 万 QPS**
4. 单机压测 1000 QPS，按 60% 水位用 → 25000 ÷ 600 ≈ **42 台**，再加冗余
5. 存储：每天新增 500 万条，每条 1 KB → 5 GB 每天，一年约 1.8 TB

面试时数字不必精确，==讲清楚每一步的假设==才是得分点。心算技巧：一天约 10 万秒。
:::

## 可用性：几个 9 意味着什么

| 可用性 | 一年最多停机 | 大致要求 |
|---|---|---|
| 99% | 3.65 天 | 单机 + 人工恢复 |
| 99.9% | 8.76 小时 | 主备、自动重启、监控告警 |
| 99.99% | 52.6 分钟 | 多可用区、自动故障转移、灰度发布 |
| 99.999% | 5.3 分钟 | 异地多活，人工根本来不及参与 |

串联的组件可用性要**相乘**：依赖 10 个 99.9% 的服务，自己最多 99%。所以要区分强依赖和弱依赖，弱依赖挂了就降级，不能拖垮主流程。

## 线上变慢了，怎么一步步查

1. **确认范围**：所有接口还是某一个？所有机器还是某一台？从什么时候开始？那时有没有发布或配置变更？==大多数故障由变更引起，先考虑回滚==。
2. **看四个黄金指标**：流量、错误率、延迟、饱和度。
3. **看链路追踪**：时间花在哪一跳，是自己慢还是下游慢。
4. **看单机资源**：CPU、内存、磁盘 I/O、网络、线程池、连接池。
5. **深入进程**：CPU 高看热点线程和火焰图；CPU 低但是慢，看线程都在等什么（锁、数据库、下游）。

~~~bash
top -Hp <pid>                       # 找出最耗 CPU 的线程
printf '%x\n' <tid>                 # 转成十六进制
jstack <pid> | grep -A 20 <nid>     # Java：看它正在执行什么
jstat -gcutil <pid> 1000            # GC 是否频繁
vmstat 1; iostat -x 1; ss -s        # 系统层面：上下文切换、磁盘、连接数
~~~
`,
    myths: [
      { s: '接口平均响应时间只有 50 ms，说明用户体验很好。', v: false, w: '平均值会掩盖长尾。可能 99% 的请求是 20 ms，1% 是 3 秒。一个页面要调 20 个接口的话，遇到至少一次慢请求的概率是 1 − 0.99^20 ≈ 18%。要看 P95、P99。' },
      { s: 'QPS 上不去就应该加线程。', v: false, w: '线程只是占位。瓶颈在 CPU 时，加线程只会增加上下文切换；瓶颈在数据库时，加线程只会让数据库排队更长。先找到瓶颈再决定。' },
      { s: '服务无状态，是说服务不能保存任何数据。', v: false, w: '指的是**不在本机保存会影响后续请求正确性的状态**。本地缓存可以有，因为丢了也能从别处重新获取。' },
    ],
    qa: [
      { lv: 3, q: 'QPS、TPS、并发数、响应时间之间是什么关系？', a: '- QPS：每秒查询数；TPS：每秒事务数，一个事务可能包含多次查询\n- 并发数：同一时刻正在处理的请求数\n- 关系（利特尔法则）：**并发数 = QPS × 平均响应时间**\n\n所以提高 QPS 有两条路：增加并发能力，或缩短响应时间。', f: [
        { q: '一个接口耗时 50 ms，线程池 200 个线程，理论最大 QPS 是多少？', a: '每个线程每秒处理 1000 ÷ 50 = 20 个，200 × 20 = **4000 QPS**。前提是 CPU、数据库连接等都不先成为瓶颈。假如这 50 ms 里有 10 ms 是纯 CPU 计算，8 核机器最多支撑 8 × 100 = 800 QPS，这时 CPU 才是上限。' },
        { q: '压测时 QPS 不再上升，但响应时间越来越长，说明什么？', a: '已经到达饱和点，多出来的请求都在排队。QPS 的平台高度就是系统的最大吞吐量，应当在平台之前留出余量并设置限流。' },
      ] },
      { lv: 3, q: '一个接口突然变慢，你怎么排查？', a: '1. 确认影响范围和开始时间，对照最近的变更，能回滚先回滚止血\n2. 看监控：流量是否突增，错误率、CPU、内存、GC、线程池、连接池\n3. 用链路追踪定位到具体环节\n4. 数据库慢：看慢日志、执行计划、锁等待；下游慢：看对方监控，考虑熔断；自身慢：抓线程栈、火焰图\n5. 修复后复盘，补上监控告警', f: [
        { q: 'CPU 使用率很低，但接口很慢，可能是什么？', a: '线程都在**等待**而不是计算：等数据库连接、等锁、等下游响应、等磁盘 I/O。抓几次线程栈对比，看大量线程停在哪一行。' },
        { q: 'CPU 100% 怎么查？', a: '{top} 找进程，{top -Hp} 找线程，把线程号转成十六进制去 {jstack} 里对应，或直接用火焰图。常见原因：死循环、正则回溯、频繁 Full GC、大对象序列化、空转的轮询。' },
      ] },
      { lv: 2, q: '为什么要把服务设计成无状态的？', a: '无状态意味着任何一台机器都能处理任何请求，于是可以随意水平扩容、滚动发布、故障剔除，负载均衡也能用最简单的策略。会话放 Redis 或用令牌，文件放对象存储，定时任务用分布式调度避免重复执行。', f: [
        { q: '有些服务就是有状态的，怎么扩展？', a: '例如数据库、长连接网关。思路是**分片**加**副本**：按键把数据分给不同节点（一致性哈希），每片有多个副本用于容错，并有一套机制记录谁负责哪一片。' },
      ] },
      { lv: 2, q: '高并发系统有哪些常见的优化手段？', a: '- **缓存**：浏览器、CDN、网关、本地、Redis 多级缓存\n- **异步**：非核心流程丢进消息队列\n- **拆分**：服务拆分、读写分离、分库分表\n- **池化**：线程池、连接池，避免反复创建\n- **批量与并行**：合并请求，无依赖的调用并行\n- **保护**：限流、熔断、降级\n\n顺序上先优化 SQL 和代码，再加缓存，最后才考虑分库分表，因为复杂度一级比一级高。' },
    ],
    refs: [['Google SRE Book：监控分布式系统', 'https://sre.google/sre-book/monitoring-distributed-systems/'], ['Latency Numbers Every Programmer Should Know（交互版）', 'https://colin-scott.github.io/personal_website/research/interactive_latency.html'], ['The Tail at Scale（Jeff Dean）', 'https://research.google/pubs/the-tail-at-scale/'], ['Brendan Gregg：USE 方法', 'https://www.brendangregg.com/usemethod.html']],
  });

  /* ---------- 请求旅程 ---------- */
  CS.demo('be-journey', {
    title: '请求进入机房以后', size: [920, 480],
    options: [{ key: 'm', label: '请求', choices: [['hit', '读：缓存命中'], ['miss', '读：缓存未命中'], ['write', '写：下单']] }],
    intro: '每一步的耗时会累加在底部。时间是典型量级，方便对比。',
    setup(s, o) {
      s.n.u = s.host(60, 190, 'user', { label: '用户', tone: 'blue', k: 1 }); s.n.lb = s.host(176, 190, 'lb', { label: '四层 LB', tone: 'purple', k: 1.05 }); s.n.gw = s.host(300, 190, 'gateway', { label: '网关', sub: 'Nginx', tone: 'purple', k: 1.1 });
      s.panel(388, 66, 180, 262, '应用集群（无状态）'); s.n.app = [0, 1, 2].map(i => s.host(478, 118 + i * 82, 'service', { tone: 'orange', k: 1 })); s.text(530, 118, '实例 1', { size: 12, cls: 'mut', anchor: 'start' }); s.text(530, 200, '2', { size: 12, cls: 'mut', anchor: 'start' }); s.text(530, 282, '3', { size: 12, cls: 'mut', anchor: 'start' });
      s.n.rd = s.host(720, 92, 'cache', { label: 'Redis', tone: 'red', k: 1.1 }); s.n.my = s.host(720, 208, 'db', { label: 'MySQL 主库', tone: 'blue', k: 1.1 }); s.n.mq = s.host(720, 324, 'queue', { label: '消息队列', tone: 'green', k: 1.1 });
      s.n.sv = [['短信', 258], ['积分', 312], ['物流', 366]].map(([t, y]) => s.box(862, y, 84, 34, { label: t, size: 14, tone: 'gray' }));
      s.link(s.n.u, s.n.lb); s.link(s.n.lb, s.n.gw); s.n.app.forEach(a => s.link(s.n.gw, a)); [s.n.rd, s.n.my, s.n.mq].forEach(x => s.link(s.n.app[1], x, { pad: 8 })); s.n.sv.forEach(x => s.link(s.n.mq, x, { dash: true }));
      s.line(40, 446, 900, 446, { lw: 1.5 }); s.d.t = 0; s.n.tot = s.text(900, 412, '0 ms', { size: 19, weight: 700, anchor: 'end' }); s.d.bill = []; s.n.bill = s.text(40, 412, '耗时账单', { size: 13.5, anchor: 'start', cls: 'mut' });
      const PX = o.m === 'hit' ? 150 : o.m === 'miss' ? 38 : 34;
      s.bar = async (name, ms, tone) => { const x = 40 + s.d.t * PX, w = ms * PX, g = s.group(x, 430).tone(tone), r = CS.S('rect', { width: 0, height: 32, rx: 3, class: 'bx solid' }, g.el), t0 = s.d.t; s.d.t += ms; await s.tween(420, k => { r.setAttribute('width', Math.max(0, w * k - 2)); s.n.tot.label((t0 + ms * k).toFixed(1) + ' ms'); }); s.d.bill.push(name + ' ' + ms); s.n.bill.label('耗时账单：' + s.d.bill.join(' + ')); if (w > CS.textW(name, 12.5) + 8) { const l = s.text(x + w / 2, 446, name, { size: 12.5, weight: 600, cls: 'on' }); if (!s.instant) { l.set({ o: 0 }); l.show(200); } } };
    },
    steps: o => {
      const enter = { t: '负载均衡和网关', d: '四层负载均衡只看 IP 和端口，把连接分给某台网关。网关负责解密 TLS、鉴权、限流，再按路径选择后端服务。', async run(s) { await s.fly(s.n.u, s.n.lb, { label: o.m === 'write' ? 'POST' : 'GET', tone: 'blue', ms: 450 }); await s.fly(s.n.lb, s.n.gw, { label: o.m === 'write' ? 'POST' : 'GET', tone: 'blue', ms: 450 }); await s.bar('网关', 0.5, 'purple'); } };
      const app = { t: '应用实例从线程池取一个线程来处理', d: '实例之间没有区别，网关随便选一个空闲的。==线程池满了，请求就要排队==，这段时间代码里是看不到的。', async run(s) { await s.fly(s.n.gw, s.n.app[1], { label: o.m === 'write' ? 'POST' : 'GET', tone: 'blue', ms: 500 }); s.n.app[1].tone('yellow'); await s.bar('业务代码', 1, 'orange'); } };
      const back = d => ({ t: '返回响应', d, async run(s) { s.n.app[1].tone('orange'); await s.fly(s.n.app[1], s.n.u, { via: [s.n.gw, s.n.lb], label: '200', tone: 'orange', ms: 1000 }); await s.bar('返回', 0.5, 'purple'); s.check(60, 140); } });
      if (o.m === 'hit') return [enter, app, { t: 'Redis 命中', d: '一次内存查询只要几微秒，==时间几乎全花在网络往返上==。所以循环里逐个查 Redis 也很慢，要用批量命令或管道。', async run(s) { await s.fly(s.n.app[1], s.n.rd, { label: 'GET user:1', tone: 'red', ms: 500 }); await s.fly(s.n.rd, s.n.app[1], { label: '命中', tone: 'green', ms: 500 }); await s.bar('Redis', 0.6, 'red'); } }, back('总共不到 3 ms，数据库完全没有感觉。缓存命中率 95% 意味着数据库只承受 5% 的流量。')];
      if (o.m === 'miss') return [enter, app, { t: 'Redis 没有', d: '第一次访问，或者刚好过期。', async run(s) { await s.fly(s.n.app[1], s.n.rd, { label: 'GET user:1', tone: 'red', ms: 450 }); await s.fly(s.n.rd, s.n.app[1], { label: '空', tone: 'gray', ms: 450 }); await s.bar('Redis', 0.6, 'red'); } }, { t: '查 MySQL', d: '走了索引，数据页刚好不在内存里，要读几次磁盘，约 10 ms。如果没走索引，这里就会变成几百毫秒甚至几秒。', async run(s) { await s.fly(s.n.app[1], s.n.my, { label: 'SELECT', tone: 'blue', ms: 500 }); if (!s.instant) s.n.my.pulse(3, 1.08); await s.bar('MySQL', 10, 'blue'); await s.fly(s.n.my, s.n.app[1], { label: '1 行', tone: 'blue', ms: 400 }); } }, { t: '回填缓存', d: '写回 Redis 并设置过期时间，下一个人就能命中。如果瞬间来了一万个同样的请求，它们会同时打到数据库，这叫缓存击穿，见 [缓存三大坑](#cache)。', async run(s) { await s.fly(s.n.app[1], s.n.rd, { label: 'SET user:1 EX 600', tone: 'red', ms: 600 }); await s.bar('Redis', 0.6, 'red'); } }, back('约 13 ms，是命中时的五倍。时间账单里最长的那一段永远是优化的重点。')];
      return [enter, app, { t: '扣库存、写订单，在一个事务里', d: '事务提交时要把 redo log 和 binlog 刷到磁盘，所以写操作比读慢。这一步是==必须同步完成==的核心流程。', async run(s) { await s.fly(s.n.app[1], s.n.my, { label: 'BEGIN … COMMIT', tone: 'blue', ms: 700 }); if (!s.instant) s.n.my.pulse(3, 1.08); await s.bar('MySQL 事务', 15, 'blue'); } }, { t: '其余的事丢给消息队列', d: '发短信、加积分、通知物流，用户不需要等。发一条消息只要 1 到 2 ms。如果同步调用三个下游，每个 50 ms，响应时间就要多 150 ms，而且任何一个挂了都会导致下单失败。', async run(s) { await s.fly(s.n.app[1], s.n.mq, { label: '订单已创建', tone: 'green', ms: 600 }); await s.bar('发消息', 2, 'green'); } }, back('用户看到「下单成功」，此时短信可能还没发。'), { t: '下游各自消费', d: '三个服务按自己的节奏处理，失败了可以重试，互不影响。这就是**解耦、异步、削峰**。代价是==最终一致==：短时间内积分可能还没到账。', async run(s) { await Promise.all(s.n.sv.map(async x => { await s.fly(s.n.mq, x, { label: '消息', tone: 'green', ms: 800 }); x.tone('green'); })); } }];
    },
  });

  /* ---------- 延迟数字 ---------- */
  const LAT = [['CPU 一级缓存', 1, 'green'], ['分支预测失败', 3, 'green'], ['加锁再解锁（无竞争）', 17, 'green'], ['读一次内存', 100, 'green'], ['线程上下文切换', 3000, 'yellow'], ['Redis 处理一条命令（不含网络）', 5000, 'yellow'], ['NVMe SSD 随机读 4 KB', 80000, 'orange'], ['同机房网络往返', 500000, 'orange'], ['走索引的 MySQL 查询', 1e6, 'orange'], ['机械硬盘寻道', 1e7, 'red'], ['北京到上海往返', 3e7, 'red'], ['跨太平洋往返', 1.5e8, 'red']];
  const real = n => (n < 1e3 ? n + ' ns' : n < 1e6 ? n / 1e3 + ' μs' : n / 1e6 + ' ms');
  const human = n => (n < 60 ? n + ' 秒' : n < 3600 ? Math.round(n / 60) + ' 分钟' : n < 86400 ? (n / 3600).toFixed(1).replace('.0', '') + ' 小时' : n < 86400 * 365 ? Math.round(n / 86400) + ' 天' : (n / 86400 / 365).toFixed(1) + ' 年');
  CS.demo('latency-scale', {
    type: 'widget', title: '如果 1 纳秒是 1 秒',
    intro: '数值是数量级，具体随硬件变化。横条是对数刻度，每多一格长度，实际时间就多 10 倍。',
    mount(root) {
      const list = el('div', { style: { display: 'grid', gap: '7px' } });
      LAT.forEach(([n, v, t]) => { const w = 4 + (Math.log10(v) / Math.log10(1.5e8)) * 96; list.append(el('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(120px, 230px) 1fr', gap: '12px', alignItems: 'center', fontSize: '14.5px', lineHeight: 1.4 } }, el('span', n), el('div', { style: { position: 'relative', height: '30px', background: 'var(--panel)', borderRadius: '4px', overflow: 'hidden' } }, el('i.t-' + t, { style: { position: 'absolute', inset: '0 auto 0 0', width: w + '%', background: 'var(--f)', borderRight: '3px solid var(--e)' } }), el('b', { style: { position: 'absolute', left: w < 50 ? 'calc(' + w + '% + 10px)' : '10px', font: '700 14.5px/30px var(--num)', whiteSpace: 'nowrap' } }, real(v) + '　→　' + human(v))))); });
      root.append(list);
    },
  });

  /* ---------- 排队论 ---------- */
  CS.demo('queueing', {
    type: 'sim', title: '利用率与排队：延迟为什么会突然爆炸', size: [920, 430],
    stats: [{ key: 'u', label: '理论利用率', tone: 'orange' }, { key: 'q', label: '排队人数', tone: 'red' }, { key: 'w', label: '平均响应（倍数）', tone: 'blue' }, { key: 'l', label: '并发数 L = λ × W', tone: 'green' }],
    controls: [{ type: 'range', key: 'lam', label: '每秒到达', min: 1, max: 12, step: 0.2, value: 5, fmt: x => x.toFixed(1) }, { type: 'range', key: 'c', label: '工作线程', min: 1, max: 8, value: 4, reset: true }, { type: 'toggle', key: 'even', label: '请求均匀到达（无波动）', value: false }],
    intro: '每个线程平均 0.5 秒处理一个请求，所以 4 个线程的极限是每秒 8 个。',
    init(s, v) {
      const d = (s.d = { t: 0, next: 0, q: [], w: Array.from({ length: v.c }, () => null), lat: [], hist: [] });
      s.text(30, 30, '排队', { size: 14.5, weight: 700, anchor: 'start' }); s.text(470, 30, '工作线程', { size: 14.5, weight: 700, anchor: 'start' });
      const h = Math.min(44, 190 / v.c); d.slots = d.w.map((_, i) => s.box(560, 60 + i * h, 176, h - 8, { r: 6 })); d.h = h;
      d.fill = d.slots.map(b => { const r = CS.S('rect', { x: -88, y: -(h - 8) / 2, height: h - 8, width: 0, rx: 6, class: 'bx solid' }, b.el); b.tone('blue'); return r; });
      d.dots = s.group(0, 0); d.over = s.text(30, 226, '', { size: 14, weight: 700, tone: 'red', anchor: 'start' });
      d.p = s.plot(62, 270, 800, 116, { xmax: 100, ymax: 10, yt: [0, 2, 5, 10], yu: '×', yl: '最近请求的响应时间（相对于处理时间的倍数）', xl: '最近 100 个请求' }); d.p.line('a', 'blue'); d.p.line('m', 'orange', { dash: true, lw: 1.8 });
    },
    tick(s, dt, v, api) {
      const d = s.d, S = 0.5; d.t += dt;
      while (d.t >= d.next) { d.q.push({ at: d.next, need: v.even ? S : Math.max(0.05, -Math.log(1 - Math.random()) * S) }); d.next += v.even ? 1 / v.lam : -Math.log(1 - Math.random()) / v.lam; }
      if (d.q.length > 400) d.q.splice(400);
      d.w.forEach((j, i) => { if (j) { j.done += dt; if (j.done >= j.need) { d.lat.push((d.t - j.at) / S); if (d.lat.length > 100) d.lat.shift(); d.w[i] = null; } } if (!d.w[i] && d.q.length) { d.w[i] = d.q.shift(); d.w[i].done = 0; } const k = d.w[i]; d.fill[i].setAttribute('width', k ? 176 * Math.min(1, k.done / k.need) : 0); });
      const n = Math.min(d.q.length, 90); if (n !== d.n) { d.n = n; d.dots.el.textContent = ''; for (let i = 0; i < n; i++) CS.S('circle', { cx: 440 - (i % 18) * 23, cy: 62 + Math.floor(i / 18) * 30, r: 8, fill: n > 36 ? 'var(--red-e)' : 'var(--orange-e)' }, d.dots.el); } d.over.label(d.q.length > 90 ? '还有 ' + (d.q.length - 90) + ' 个画不下了' : '');
      d.p.L.a.pts = d.lat.map((x, i) => [i, x]); d.p.draw('a'); const avg = d.lat.length ? d.lat.reduce((a, b) => a + b, 0) / d.lat.length : 0; d.p.L.m.pts = [[0, avg], [100, avg]]; d.p.draw('m');
      const u = (v.lam * S) / v.c; api.stat('u', Math.round(u * 100) + '%'); api.stat('q', d.q.length); api.stat('w', avg.toFixed(1) + '×'); api.stat('l', (v.lam * avg * S).toFixed(1));
      const m = u >= 1 ? '==到达速度超过处理能力，队列会无限增长==。这时加长队列毫无用处，只会让所有人等更久。正确做法是**限流**，快速拒绝多余的请求。' : u > 0.8 ? '利用率超过 80%，稍有波动就排起长队，延迟是处理时间的好几倍。这就是为什么线上 CPU 水位一般控制在 60% 到 70%。' : v.even ? '完全均匀的到达几乎不用排队。真实流量是随机的，关掉这个开关对比一下。' : '利用率低时几乎不排队。慢慢加大到达速率，注意延迟不是匀速上升，而是到某个点==突然翘起来==。';
      if (m !== d.m) { d.m = m; api.log(m); }
    },
  });
})();
