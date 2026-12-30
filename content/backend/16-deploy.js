(() => {
  const CS = window.CS, { el, inline, esc } = CS;

  CS.chapter({
    id: 'deploy', line: 'B', no: 16, freq: 2,
    name: '微服务部署、可观测与系统设计', short: '部署与设计', en: 'Deployment, Observability & System Design', kw: '微服务 单体 服务发现 注册中心 Docker 镜像分层 namespace cgroup 虚拟机 Kubernetes K8s Pod 滚动更新 蓝绿 金丝雀 灰度 就绪探针 存活探针 优雅下线 可观测 日志 指标 链路追踪 秒杀系统 短链 系统设计 CPU 100% 排查',
    sum: '不停机发布怎么做到，再用一个秒杀系统把前面 15 站串起来。',
    lead: '代码写完只是开始。怎么打包、怎么在不停机的情况下换新版本、出了问题怎么定位，决定了系统能不能真正跑稳。最后用一道经典的**秒杀系统**设计题，把前面学过的缓存、消息队列、限流、事务全部用上。',
    tldr: [
      '微服务用**独立部署和扩展**换来了网络调用、分布式事务、运维的复杂度。==小团队先用单体==。',
      '服务发现：启动时注册，定期心跳，下线时注销；消费者本地缓存地址列表。',
      '容器 = 普通进程 + **namespace**（看不见别人）+ **cgroup**（用不超限额）+ 分层镜像。',
      '镜像要利用缓存：==先复制依赖清单装依赖，再复制代码==。',
      '不停机发布的关键：**就绪探针**通过才接流量，**优雅下线**处理完再退出。',
      '存活探针失败会**重启**，就绪探针失败只是**摘流量**，别搞混。',
      '可观测三支柱：**指标**发现问题，**链路**定位在哪，**日志**查明原因。',
      '秒杀的核心思路：==层层过滤，把请求拦在数据库之前==。',
    ],
    body: String.raw`
## 从单体到微服务

| | 单体 | 微服务 |
|---|---|---|
| 部署 | 一起发布，改一行也要全量上线 | 各自独立发布 |
| 扩展 | 只能整体复制 | 只扩展压力大的那个 |
| 故障 | 一处内存泄漏拖垮全部 | 可以隔离，但==故障点更多== |
| 调用 | 函数调用，纳秒级 | 网络调用，毫秒级，会失败 |
| 数据 | 一个事务搞定 | [分布式事务](#dtx) |
| 适合 | 初创项目、小团队 | 多个团队并行开发、业务边界清晰 |

:::tip 什么时候该拆
不是因为用户多，而是因为==人多==：几十个人改同一个仓库，互相等待发布，这时拆分的收益才大于成本。按业务能力拆（订单、支付、库存），不要按技术层拆。
:::

### 服务之间怎么找到对方

机器会扩容、宕机、迁移，IP 随时在变，不能写死在配置里。

@demo discovery

## 容器：它不是小型虚拟机

容器就是宿主机上的一个==普通进程==，只是被内核隔离了视野、限制了资源。

| | 虚拟机 | 容器 |
|---|---|---|
| 隔离 | 硬件级，每个都有自己的内核 | 共用宿主机内核 |
| 启动 | 几十秒 | 不到一秒 |
| 大小 | 几 GB | 几十到几百 MB |
| 安全性 | 更强 | 内核漏洞可能逃逸 |

- **namespace** 决定能看见什么：独立的进程号、网络、文件系统挂载点、主机名。容器里看到自己是 1 号进程，在宿主机上只是一个普通编号。
- **cgroup** 决定能用多少：CPU、内存、IO 的上限。==内存超限会被直接杀掉（OOMKilled）==，CPU 超限则被限速。
- **UnionFS** 把多层只读镜像和一层可写层叠在一起。同一个镜像启动 100 个容器，只读层只存一份。

### 镜像分层：顺序决定构建速度

Dockerfile 每条指令生成一层。某一层变了，==它后面的所有层都要重新构建==。换一下顺序，再点「改一行代码」。

@demo image-layers

## Kubernetes 与不停机发布

K8s 的核心思想是**声明式**：你说「我要 4 个副本」，控制器不断比较==期望状态和实际状态==，有差异就去修正。

| 组件 | 职责 |
|---|---|
| API Server | 唯一入口，所有组件都通过它通信 |
| etcd | 存储集群全部状态，用 [Raft](#distributed) 保证一致 |
| Scheduler | 决定 Pod 放到哪台机器 |
| Controller Manager | 运行各种控制器，维持期望状态 |
| kubelet | 每台机器上的代理，真正启动容器、执行探针 |
| kube-proxy | 维护转发规则，把 Service 的虚拟 IP 转到具体 Pod |

**Pod** 是最小调度单位，里面的容器共享网络和存储。**Deployment** 管理副本数和版本，**Service** 提供稳定的访问地址。

一直有流量进来，点「发布 v2」，对比四种策略。然后关掉探针或优雅下线，再试试「v2 有 bug」。

@demo rollout

:::key 不停机的两个关键
1. **就绪探针**：新 Pod 启动后还要加载配置、建立连接池。没有探针的话，==流量立刻打过来就会失败==。
2. **优雅下线**：收到 {SIGTERM} 后，先从负载均衡摘除，再把手上的请求处理完才退出。由于摘除需要时间传播到各节点，通常在 {preStop} 里先等几秒。
:::

| 探针 | 失败后 | 用途 |
|---|---|---|
| **启动探针** | 重启容器 | 启动很慢的应用，成功前不执行另外两种 |
| **就绪探针** | 从 Service 摘除，不重启 | 暂时不能服务，如正在加载缓存 |
| **存活探针** | 重启容器 | 程序卡死 |

:::warn 存活探针不要检查数据库
数据库一抖动，所有 Pod 的存活探针同时失败，==全部被重启==，小故障变成大事故。存活探针只检查进程自身，依赖的健康状况放到就绪探针，甚至不放。
:::

## 可观测性：怎么知道哪里坏了

| 支柱 | 回答 | 工具 |
|---|---|---|
| **指标** Metrics | 有没有问题？趋势怎样？ | Prometheus + Grafana |
| **链路** Traces | 慢在哪一段？ | OpenTelemetry、Jaeger |
| **日志** Logs | 具体发生了什么？ | ELK、Loki |

排查顺序就是这个顺序：指标报警 → 看链路找到出问题的服务 → 用 Trace ID 查日志。看指标时关注==请求量、错误率、延迟的 P99==，平均值会掩盖问题。

下面是一次商品详情页请求的链路，总共 1210 毫秒。打开三个优化开关，看它能降到多少。

@demo trace

### 线上问题速查

| 现象 | 排查步骤 |
|---|---|
| **CPU 100%** | {top} 找进程 → {top -Hp 进程号} 找线程 → 线程号转十六进制 → {jstack} 里搜索。常见：死循环、频繁 GC、正则回溯 |
| **内存持续上涨** | 看 GC 后的内存是否下降 → {jmap} 导出堆 → 用 MAT 看谁占得最多。常见：静态集合、ThreadLocal 未清理、缓存没有上限 |
| **接口突然变慢** | 看链路 → 慢 SQL？锁等待？下游变慢？连接池耗尽？Full GC？ |
| **大量 CLOSE_WAIT** | 自己的代码没有关闭连接，见 [四次挥手](#tcp-close) |
| **大量 TIME_WAIT** | 短连接太多，改用长连接或连接池 |

## 综合题：设计一个秒杀系统

100 万人抢 100 件商品。看请求是怎么被一层层过滤掉的：

@demo seckill

### 每层用到了前面哪一站

| 要解决的问题 | 方案 | 回看 |
|---|---|---|
| 大量刷新页面 | 静态资源上 CDN，按钮到点才亮 | [DNS 与 CDN](#dns-cdn) |
| 机器人和刷子 | 验证码、每个用户限流 | [限流](#resilience) |
| 库存超卖 | Redis + Lua 原子扣减，数据库条件更新兜底 | [Redis 内核](#redis-core) |
| 数据库扛不住 | 消息队列异步下单 | [消息队列](#mq) |
| 重复下单 | 用户 + 商品的唯一索引 | [幂等](#dtx) |
| 下单不付款 | 延迟消息，15 分钟未支付释放库存 | [消息队列](#mq) |
| Redis 单 key 太热 | 把库存拆成多份放到不同分片 | [Redis 高可用](#redis-ha) |

:::case 库存扣减的两道防线
第一道，Redis 里用 Lua 一次完成检查和扣减，挡住 99.9% 的请求。

第二道，数据库最后把关：{UPDATE stock SET n = n - 1 WHERE id = 7 AND n > 0}，影响 0 行就说明没货了。==即使 Redis 出错，也绝不会超卖==。
:::

### 系统设计题的回答框架

1. **澄清需求**：多少用户？读多还是写多？允许多大延迟？一致性要求？（3～5 分钟，别急着画图）
2. **估算规模**：日活 1000 万，每人 10 次 → 每天 1 亿 → 平均约 1200 QPS → 峰值按 3～5 倍算约 5000。
3. **定义接口和数据模型**。
4. **画出主流程**，先能用，再优化。
5. **找瓶颈**：哪一层最先撑不住？逐个解决。
6. **讨论取舍**：为什么选这个方案，代价是什么。==面试官最想听的是这一步==。

| 估算用的数字 | 大约 |
|---|---|
| 1 天 | 86400 秒，粗略当 10 万秒 |
| 单机 MySQL | 几千 QPS |
| 单机 Redis | 10 万 QPS |
| 单机 Nginx | 几万到十几万 QPS |
| 一条普通记录 | 1 KB，1 亿条约 100 GB |
`,
    myths: [
      { s: '容器里运行着一个精简的操作系统内核。', v: false, w: '容器共用宿主机的内核，镜像里只有用户态的文件和库。所以 Linux 容器在 macOS 和 Windows 上需要借助一个 Linux 虚拟机。' },
      { s: '就绪探针失败时，Kubernetes 会重启容器。', v: false, w: '就绪探针失败只是把 Pod 从 Service 里摘掉，不再分配流量。会重启的是==存活探针==和启动探针。' },
      { s: '微服务架构一定比单体架构先进，新项目应该直接上微服务。', v: false, w: '微服务解决的是团队协作和独立扩展的问题，代价是巨大的复杂度。业务边界还没稳定时就拆分，往往拆错，后期合并更痛苦。' },
      { s: '监控接口性能时，看平均响应时间就够了。', v: false, w: '平均值会掩盖长尾。99 个请求 10 毫秒、1 个请求 5 秒，平均只有 60 毫秒，看上去很好，但每 100 个用户就有一个在等 5 秒。要看 P95、P99。' },
    ],
    qa: [
      { lv: 3, q: '设计一个秒杀系统。', a: '核心矛盾：瞬时请求量极大，但有效请求极少。思路是==层层过滤 + 异步处理==：\n1. **前端**：页面静态化放 CDN，按钮防重复点击\n2. **网关**：按用户限流，拦截机器人\n3. **服务层**：本地标记「已售罄」，直接返回\n4. **Redis**：预热库存，Lua 原子扣减\n5. **消息队列**：扣减成功的发消息，异步创建订单\n6. **数据库**：条件更新防超卖，唯一索引防重复\n7. **超时未支付**：延迟消息释放库存\n\n另外要单独部署，避免影响正常业务。', f: [
        { q: 'Redis 扣减成功，但消息发送失败怎么办？', a: '库存少了但没有订单，会造成**少卖**（比超卖好）。处理：发送失败就把库存加回去；加回去也失败则记录日志，由定时任务对账补偿：比较 Redis 扣减数和实际订单数。' },
        { q: 'Redis 单个 key 每秒承受几十万次访问怎么办？', a: '- 把 100 件库存拆成 10 份，分布在不同分片，按用户 ID 路由\n- 应用本地先扣一部分额度\n- 售罄后在本地内存做标记，不再访问 Redis' },
        { q: '用户怎么知道抢到了没有？', a: '接口先返回「排队中」和一个排队号。前端轮询结果接口，或用 [SSE / WebSocket](#realtime) 推送。结果写在 Redis，查询很快。' },
      ] },
      { lv: 2, q: '设计一个短链接系统。', a: '- **生成**：用发号器得到唯一数字，转成 62 进制（大小写字母加数字）。7 位可以表示约 3.5 万亿个\n- **存储**：短码为主键，存原始地址；加 Redis 缓存热点\n- **跳转**：302 临时重定向，便于统计点击；301 会被浏览器永久缓存，压力小但统计不到\n- **防遍历**：把数字打乱，避免别人按顺序猜出所有链接\n- **不存在的短码**：布隆过滤器防穿透', f: [
        { q: '为什么不直接对长链接做哈希？', a: 'MD5 截取前 7 位会有冲突，要检查数据库并重试。发号器天然不冲突。如果要求同一个长链接总是得到同一个短码，可以额外建一个从长链接哈希到短码的索引。' },
      ] },
      { lv: 2, q: 'Kubernetes 滚动更新怎么做到不中断服务？', a: '- 先启动新 Pod，**就绪探针**通过后才加入 Service\n- 再停止旧 Pod：从 Service 摘除 → 执行 preStop → 发送 SIGTERM → 应用处理完剩余请求退出 → 超过宽限期（默认 30 秒）才强制杀掉\n- {maxSurge} 控制最多多出几个，{maxUnavailable} 控制最多少几个，默认都是 25%', f: [
        { q: '为什么 preStop 里要 sleep 几秒？', a: '从 Service 摘除和发送 SIGTERM 是==同时进行==的。各节点更新转发规则需要时间，这期间仍会有新请求过来。先等几秒再退出，避免连接被拒绝。' },
        { q: '蓝绿、金丝雀、滚动更新怎么选？', a: '- 滚动：默认选择，节省资源，但新旧版本会共存一段时间，接口要兼容\n- 蓝绿：两套环境瞬间切换，回滚最快，需要双倍资源\n- 金丝雀：先给 1%～5% 的用户，观察指标再扩大，风险最小，适合重要改动' },
      ] },
      { lv: 2, q: 'Docker 容器和虚拟机有什么区别？', a: '虚拟机通过 Hypervisor 虚拟硬件，每个都有完整的操作系统；容器是宿主机上的进程，用 namespace 隔离、cgroup 限制资源、共享内核。所以容器启动快、占用少，但隔离性弱于虚拟机。', f: [
        { q: '为什么容器里的 1 号进程很重要？', a: '容器停止时，SIGTERM 发给 1 号进程。如果用 shell 脚本启动，shell 是 1 号进程，==不会把信号转发给应用==，优雅下线就失效了，30 秒后被强杀。应该用 {exec} 启动，或用 tini 作为 1 号进程。它还要负责回收僵尸进程。' },
      ] },
      { lv: 3, q: '线上 CPU 飙到 100%，怎么排查？', a: '1. {top} 找到占用最高的进程\n2. {top -Hp <pid>} 找到具体线程\n3. {printf "%x" <tid>} 转成十六进制\n4. {jstack <pid>} 搜索对应的 nid，查看在执行什么代码\n5. 如果是 GC 线程，用 {jstat -gcutil} 看是否频繁 Full GC，再分析内存\n\n先恢复服务（重启、扩容、回滚），再查原因；重启前==保留现场==。Go 程序用 pprof。', f: [
        { q: '服务突然变慢，但 CPU 和内存都正常，可能是什么？', a: '多半在等待：下游接口变慢、数据库锁等待或慢查询、连接池耗尽、线程池排队、磁盘 IO、网络丢包重传。用链路追踪看时间花在哪一段，再用 jstack 看线程都阻塞在哪里。' },
      ] },
      { lv: 2, q: '注册中心挂了，服务之间还能调用吗？', a: '能维持一段时间。消费者本地缓存了地址列表，可以继续调用，只是感知不到新上线和下线的实例。所以注册中心要集群部署，消费者要有本地缓存和失败重试。', f: [
        { q: '服务实例宕机后，消费者多久能感知到？', a: '取决于心跳间隔、判定阈值和推送方式。\n\n- **Nacos 1.x**（HTTP 心跳）：临时实例 5 秒一次心跳，15 秒没收到标记为不健康，30 秒剔除\n- **Nacos 2.x**（gRPC 长连接）：==连接一断就剔除==，进程崩溃几乎立刻能发现；整机断电、网线断开时没有断开信号，服务端发现连接超过 20 秒没有通信才去探测，没回应就剔除\n\n这段空窗期靠==客户端重试其他实例==来弥补。' },
      ] },
    ],
    refs: [['Kubernetes 文档：Deployment', 'https://kubernetes.io/zh-cn/docs/concepts/workloads/controllers/deployment/'], ['Kubernetes 文档：Pod 生命周期', 'https://kubernetes.io/zh-cn/docs/concepts/workloads/pods/pod-lifecycle/'], ['Docker 文档：构建缓存', 'https://docs.docker.com/build/cache/'], ['OpenTelemetry：Traces', 'https://opentelemetry.io/docs/concepts/signals/traces/'], ['Google SRE：四个黄金信号', 'https://sre.google/sre-book/monitoring-distributed-systems/'], ['Martin Fowler：MonolithFirst', 'https://martinfowler.com/bliki/MonolithFirst.html']],
  });

  /* ---------- 服务发现 ---------- */
  CS.demo('discovery', {
    title: '注册、心跳与下线', size: [920, 410],
    options: [{ key: 'm', label: '过程', choices: [['up', '启动与调用'], ['die', '突然宕机'], ['bye', '优雅下线']] }],
    intro: '订单服务要调用库存服务，库存服务有三个实例。',
    setup(s, o) {
      s.n.g = s.host(460, 70, 'globe', { label: '注册中心', tone: 'purple', k: 1.2 }); s.n.c = s.host(130, 270, 'service', { label: '订单服务', sub: '缓存：空', tone: 'blue', k: 1.2 }); s.n.i = [0, 1, 2].map(i => s.host(790, 140 + i * 94, 'server', { label: '库存 ' + (i + 1), sub: '10.0.0.' + (i + 1), tone: o.m === 'up' ? 'gray' : 'green', k: 0.92 })); s.d.tb = s.table(270, 232, { title: '注册表：库存服务', cols: [{ w: 150, t: '地址', mono: 1 }, { w: 130, t: '状态' }], rows: o.m === 'up' ? [] : [['10.0.0.1:8080', '健康'], ['10.0.0.2:8080', '健康'], ['10.0.0.3:8080', '健康']], min: 3 });
      if (o.m !== 'up') s.n.c.sub('缓存：3 个地址'); s.beat = (skip) => Promise.all(s.n.i.map((n, i) => (i === skip ? null : s.fly(n, s.n.g, { label: '心跳', tone: 'green', ms: 700, h: 20, size: 12 }))));
    },
    steps: o => ({
      up: [
        { t: '实例启动后，把自己注册上去', d: '告诉注册中心服务名、IP 和端口。', async run(s) { await Promise.all(s.n.i.map((n, i) => s.wait(i * 200).then(() => s.fly(n, s.n.g, { label: '注册', tone: 'green', ms: 700 })))); s.n.i.forEach((n, i) => { n.tone('green'); s.d.tb.add(['10.0.0.' + (i + 1) + ':8080', '健康'], { tone: 'green' }); }); await s.wait(300); } },
        { t: '定期发送心跳', d: '证明自己还活着。常见间隔是 5 到 30 秒。', async run(s) { await s.beat(); } },
        { t: '订单服务拉取地址列表，缓存在本地', d: '同时订阅变化，有更新时注册中心主动推送。', async run(s) { await s.fly(s.n.c, s.n.g, { label: '订阅库存服务', tone: 'blue', ms: 700 }); await s.fly(s.n.g, s.n.c, { label: '3 个地址', tone: 'purple', ms: 700 }); s.n.c.sub('缓存：3 个地址'); } },
        { t: '直接调用，不经过注册中心', d: '从缓存里选一个地址。==注册中心只提供信息，不转发流量==，所以它短暂不可用也不影响调用。', async run(s) { for (const i of [0, 1, 2]) await s.fly(s.n.c, s.n.i[i], { label: '扣库存', tone: 'blue', ms: 460, arc: 60 }); } },
      ],
      die: [
        { t: '库存 2 突然断电', d: '没有任何机会通知别人。', async run(s) { s.n.i[1].tone('red').label('已宕机'); s.n.i[1].dim(0.5); if (!s.instant) await s.n.i[1].shake(); } },
        { t: '注册表里它仍然是「健康」', d: '心跳超时之前没人知道。订单服务继续把请求发给它，==这些请求会失败==。所以客户端一定要有超时和重试其他实例的能力。', async run(s) { await s.beat(1); await s.fly(s.n.c, s.n.i[1], { label: '扣库存', tone: 'red', ms: 700, arc: 60, lost: 0.85 }); await s.fly(s.n.c, s.n.i[2], { label: '重试', tone: 'yellow', ms: 600, arc: 60 }); } },
        { t: '连续几次没有心跳，标记为不健康', d: 'Nacos 1.x 是 15 秒，Eureka 默认 90 秒。Nacos 2.x 改用长连接，连接一断就能发现，不用等心跳超时。', async run(s) { s.d.tb.rows[1].tone('red').put(1, '心跳超时'); await s.wait(400); } },
        { t: '剔除并推送给所有订阅者', d: '订单服务更新缓存，不再访问库存 2。', async run(s) { s.d.tb.del(s.d.tb.rows[1]); await s.fly(s.n.g, s.n.c, { label: '剩 2 个地址', tone: 'purple', ms: 800 }); s.n.c.sub('缓存：2 个地址'); } },
      ],
      bye: [
        { t: '准备发布新版本，库存 2 要停机', d: '收到停止信号 {SIGTERM} 后，==第一件事是告诉注册中心==。', async run(s) { s.n.i[1].tone('yellow').label('库存 2 准备下线'); await s.fly(s.n.i[1], s.n.g, { label: '注销', tone: 'yellow', ms: 800 }); s.d.tb.del(s.d.tb.rows[1]); } },
        { t: '注册中心推送，订单服务更新缓存', d: '从这里开始不会再有新请求发给它。', async run(s) { await s.fly(s.n.g, s.n.c, { label: '剩 2 个地址', tone: 'purple', ms: 800 }); s.n.c.sub('缓存：2 个地址'); } },
        { t: '等几秒，处理完手上的请求', d: '推送有延迟，这几秒内仍可能有少量请求到达，要照常处理。', async run(s) { await s.fly(s.n.c, s.n.i[1], { label: '最后一个请求', tone: 'blue', ms: 700, arc: 60 }); await s.fly(s.n.i[1], s.n.c, { label: '200', tone: 'green', ms: 600, arc: -60 }); } },
        { t: '安全退出，没有一个请求失败', d: '和突然宕机相比，==用户完全没有感觉==。', async run(s) { s.n.i[1].tone('gray').label('已退出'); s.n.i[1].dim(0.4); await s.wait(300); } },
      ],
    }[o.m]),
  });

  /* ---------- 镜像分层 ---------- */
  CS.demo('image-layers', {
    type: 'widget', title: '改一行代码，要重新构建多久', intro: '绿色是命中缓存，直接复用；橙色是重新执行。',
    mount(root, api) {
      const v = { o: 'bad' }, S = { bad: [['FROM node:22-slim', 'base', 20, 220], ['WORKDIR /app', 'base', 0.1, 0], ['COPY . .', 'code', 0.5, 6], ['RUN npm ci', 'dep', 48, 260], ['RUN npm run build', 'code', 14, 30]], good: [['FROM node:22-slim', 'base', 20, 220], ['WORKDIR /app', 'base', 0.1, 0], ['COPY package*.json ./', 'lock', 0.1, 0.3], ['RUN npm ci', 'dep', 48, 260], ['COPY . .', 'code', 0.5, 6], ['RUN npm run build', 'code', 14, 30]] };
      const list = el('div', { style: { display: 'grid', gap: '6px' } }), out = el('p', { style: { margin: '14px 0 0' } }), panel = el('div.d-panel'); let ch = null, timer = 0;
      const draw = async () => {
        const my = ++timer, L = S[v.o]; list.textContent = ''; let hit = ch !== null, tot = 0; out.textContent = '';
        for (const [t, k, sec, mb] of L) { if (hit && ((ch === 'code' && t === 'COPY . .') || (ch === 'dep' && (t === 'COPY . .' || k === 'lock')))) hit = false; const c = hit; if (!c) tot += sec; const bar = el('i', { style: { display: 'block', height: '6px', width: '0%', background: 'var(--e)', borderRadius: '3px', transition: 'width ' + Math.max(0.15, Math.min(1, sec / 24)) + 's linear' } }); list.append(el('div.t-' + (c ? 'green' : 'orange'), { style: { background: 'var(--f)', border: '1.5px solid var(--e)', borderRadius: '7px', padding: '8px 12px' } }, el('div', { style: { display: 'flex', gap: '10px', justifyContent: 'space-between', flexWrap: 'wrap', color: 'var(--x)', font: '600 15px/1.5 var(--mono)' } }, el('span', t), el('span', { style: { font: '600 14px/1.6 var(--sans)' } }, c ? '缓存' : sec + ' 秒')), bar)); void bar.offsetWidth; bar.style.width = '100%'; await new Promise(r => setTimeout(r, c ? 90 : Math.max(150, Math.min(1000, sec * 42)))); if (my !== timer) return; }
        out.innerHTML = inline((ch === null ? '首次构建，共 **' : ch === 'code' ? '改了一行业务代码，共 **' : '新增了一个依赖，共 **') + tot.toFixed(1) + ' 秒**。' + (ch === 'code' ? (v.o === 'bad' ? '{COPY . .} 这一层变了，==后面的安装依赖也被迫重来==，尽管依赖根本没变。' : '依赖清单没变，==安装依赖那一层直接命中缓存==，只需要复制代码和编译。') : ch === 'dep' ? '依赖变了，两种写法都必须重新安装。' : '每一层都要执行。'));
      };
      const b = (t, k) => el('button', { type: 'button', onclick: () => { ch = k; draw(); } }, t);
      root.append(panel, el('div.w-chips', { style: { marginBottom: '14px' } }, b('首次构建', null), b('改一行代码，重新构建', 'code'), b('新增一个依赖，重新构建', 'dep')), list, out);
      api.controls(panel, [{ type: 'seg', key: 'o', label: 'Dockerfile 写法', choices: [['bad', '先复制全部代码'], ['good', '先复制依赖清单']], value: 'bad' }], v, draw); draw(); return () => { timer++; };
    },
  });

  /* ---------- 发布策略 ---------- */
  CS.demo('rollout', {
    type: 'sim', title: '不停机发布', size: [920, 400],
    stats: [{ key: 'bad', label: '失败的请求', tone: 'red' }, { key: 'v2', label: '新版本承担的流量', tone: 'green' }, { key: 'pod', label: 'Pod 数量' }, { key: 'st', label: '状态' }],
    controls: [{ type: 'seg', key: 'm', label: '策略', choices: [['re', '重建'], ['roll', '滚动'], ['bg', '蓝绿'], ['can', '金丝雀']], value: 'roll', reset: true }, { type: 'button', label: '发布 v2', tone: 'green', act: s => { const d = s.d; if (d.ph === 'idle') { d.ph = 'go'; d.pt = d.t; } } }, { type: 'button', label: '回滚', tone: 'red', act: s => { const d = s.d; if (d.ph !== 'idle') { d.ph = 'back'; d.pt = d.t; } } }, { type: 'toggle', key: 'rd', label: '就绪探针', value: true }, { type: 'toggle', key: 'gr', label: '优雅下线', value: true }, { type: 'toggle', key: 'bug', label: 'v2 有 bug', value: false }],
    intro: '',
    init(s) {
      const d = (s.d = { t: 0, acc: 0, ph: 'idle', pods: [], bad: 0, cut: 1, cn: 0, cf: 0, rec: [], slots: Array(8).fill(null) }); s.n.u = s.host(66, 190, 'user', { label: '用户', tone: 'blue', k: 1.1 }); s.n.l = s.host(250, 190, 'lb', { label: 'Service', tone: 'yellow', k: 1.3 }); s.link(s.n.u, s.n.l, { dash: true });
      d.mk = v => { const i = d.slots.indexOf(null); if (i < 0) return null; const x = 480 + (i % 2) * 220, y = 66 + Math.floor(i / 2) * 88, n = s.box(x, y, 180, 60, { label: 'Pod v' + v, sub: '启动中', tone: 'gray', size: 16, subMono: false, subSize: 13 }); if (!s.instant) n.pop(); const p = { v, st: 'start', t0: d.t, i, n, x, y }; d.slots[i] = p; d.pods.push(p); return p; };
      for (let i = 0; i < 4; i++) { const p = d.mk(1); p.st = 'ready'; } this.paint(d);
    },
    paint(d) { d.pods.forEach(p => { const k = p.st + p.v; if (p.k === k) return; p.k = k; p.n.tone(p.st === 'ready' ? (p.v === 1 ? 'blue' : 'green') : p.st === 'start' ? 'gray' : 'yellow'); p.n.sub({ start: '启动中', ready: '运行中', term: '处理剩余请求', kill: '被强制停止' }[p.st]); if (p.st === 'kill') p.n.tone('red'); p.n.dim(p.st === 'kill' ? 0.45 : 1); }); },
    tick(s, dt, v, api) {
      const d = s.d, lin = { ease: CS.EASE.lin, w: 15, h: 15, r: 8, pad: 0 }; d.t += dt; const of = (ver, st) => d.pods.filter(p => p.v === ver && (!st || p.st === st)), live = ver => d.pods.filter(p => p.v === ver && (p.st === 'ready' || p.st === 'start')), stop = p => { if (!p || p.st === 'term' || p.st === 'kill') return; p.st = v.gr ? 'term' : 'kill'; p.t1 = d.t; };
      d.pods.forEach(p => { if (p.st === 'start' && d.t - p.t0 > 2.2) p.st = 'ready'; if ((p.st === 'term' && d.t - p.t1 > 1.8) || (p.st === 'kill' && d.t - p.t1 > 1.1)) p.gone = 1; }); d.pods.filter(p => p.gone).forEach(p => { p.n.out(200); d.slots[p.i] = null; }); d.pods = d.pods.filter(p => !p.gone);
      const n1 = of(1, 'ready').length, n2 = of(2, 'ready').length, s2 = live(2).length, busy = d.pods.some(p => p.st === 'start');
      if (d.ph === 'go') {
        if (v.m === 're') { if (n1) of(1, 'ready').forEach(stop); else if (!of(1).length && s2 < 4) d.mk(2); }
        else if (v.m === 'roll') { if (!busy) { if (n1 + n2 > 4 && n1) stop(of(1, 'ready')[0]); else if (s2 < 4 && d.pods.length <= 4) d.mk(2); } }
        else if (v.m === 'bg') { d.cut = n2 === 4 ? 2 : 1; if (s2 < 4 && !d.sw) d.mk(2); if (n2 === 4 && !d.sw) d.sw = d.t; if (d.sw && d.t - d.sw > 5) of(1, 'ready').forEach(stop); }
        else { if (!s2 && !d.c0) { d.mk(2); d.c0 = 1; } else if (n2 >= 1 && !d.c1) d.c1 = d.t; else if (d.c1 && d.t - d.c1 > 5) { if (!d.c2 && d.cn >= 14) d.c2 = d.cf / d.cn > 0.05 ? 'bad' : 'ok'; if (d.c2 === 'bad') { d.ph = 'back'; d.auto = 1; d.pt = d.t; } else if (d.c2 && !busy) { if (n1 + n2 > 4 && n1) stop(of(1, 'ready')[0]); else if (s2 < 4 && d.pods.length <= 5) d.mk(2); } } }
        if (n2 === 4 && !of(1).length) { d.ph = 'done'; d.pt = d.t; }
      } else if (d.ph === 'back') { d.cut = 1; if (live(1).length < 4 && !busy && d.pods.length < 8) d.mk(1); if (n1 >= Math.min(4, 1 + (4 - n2)) || n1 >= 3) { const x = live(2)[0]; if (x && (!d.sx || d.t - d.sx > 0.5)) { d.sx = d.t; stop(x); } } if (!of(2).length && n1 === 4) { d.ph = 'idle'; d.sw = d.c0 = d.c1 = d.c2 = d.cn = d.cf = 0; d.auto = 0; } }
      const inEp = p => (v.m === 'bg' && d.ph !== 'idle' ? p.v === (d.ph === 'done' ? 2 : d.cut) : true) && (p.st === 'ready' || (p.st === 'start' && !v.rd && d.t - p.t0 > 0.3) || (p.st === 'kill' && d.t - p.t1 < 0.9)); d.acc += dt * 12;
      while (d.acc >= 1) { d.acc--; const y = 190 + (Math.random() - 0.5) * 24; s.fly([94, y], [236, 190], { tone: 'blue', ms: 260, ...lin }).then(() => { if (d !== s.d) return; const ep = d.pods.filter(inEp); if (!ep.length) { d.bad++; d.rec.push({ t: d.t, v: 0, ok: false }); s.cross(290, 176 + Math.random() * 30).out(320); return; } const p = ep[Math.floor(Math.random() * ep.length)], ok = p.st === 'ready' && !(p.v === 2 && v.bug && Math.random() < 0.45); s.fly([284, 190], [p.x - 92, p.y], { tone: ok ? (p.v === 1 ? 'blue' : 'green') : 'red', ms: 380, ...lin }).then(() => { if (d !== s.d) return; d.rec.push({ t: d.t, v: p.v, ok }); if (p.v === 2) { d.cn++; if (!ok) d.cf++; } if (!ok) { d.bad++; s.cross(p.x - 100, p.y).out(320); } }); }); }
      while (d.rec.length && d.rec[0].t < d.t - 4) d.rec.shift(); this.paint(d); const srv = d.rec.filter(r => r.v), p2 = srv.length ? Math.round((srv.filter(r => r.v === 2).length / srv.length) * 100) : 0; api.stat('bad', d.bad); api.stat('v2', p2 + '%'); api.stat('pod', d.pods.length); api.stat('st', { idle: 'v1 稳定运行', go: '发布中', back: '回滚中', done: 'v2 稳定运行' }[d.ph]);
      const m = d.ph === 'idle' ? '4 个 v1 正在服务。点「发布 v2」。' : d.ph === 'back' ? (d.auto ? '金丝雀的错误率超标，==自动回滚==。只有一小部分用户受到影响。' : '正在换回 v1。') : d.ph === 'done' ? (v.bug ? 'v2 已经全量，==所有用户都受到 bug 影响==。点「回滚」；再用金丝雀策略对比一下。' : '发布完成。失败的请求：' + d.bad + ' 个。') : !v.rd && d.pods.some(p => p.st === 'start') ? '没有就绪探针，==Pod 还在启动就有流量进来==，全部失败。' : !v.gr && d.pods.some(p => p.st === 'kill') ? '没有优雅下线，旧 Pod 被直接杀掉，==负载均衡还没反应过来，仍在往那里发请求==。' : { re: '先停掉全部旧版本，再启动新版本。==中间有几秒完全没有服务==。只适合开发环境，或新旧版本绝对不能共存的情况。', roll: '每次多启动一个新 Pod，就绪后再停一个旧的。总数始终保持 4 到 5 个，==但新旧版本会同时存在==。', bg: '先把 4 个 v2 全部准备好（需要双倍资源），再==一次性切换流量==。旧版本保留一会儿，出问题立刻切回来。', can: d.c1 && !d.c2 ? '只有 1 个 v2，承担约 20% 的流量。==先观察几秒错误率==，没问题再继续。' : '先放一只「金丝雀」探路。' }[v.m]; if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- 链路追踪 ---------- */
  CS.demo('trace', {
    type: 'widget', title: '一次请求的时间都去哪了', intro: '横轴是时间，每一条是一次调用（Span），缩进表示调用关系。',
    mount(root, api) {
      const v = { n1: false, par: false, to: false }, box = el('div', { style: { display: 'grid', gap: '5px' } }), out = el('p', { style: { margin: '14px 0 0' } }), panel = el('div.d-panel');
      const draw = () => {
        const L = []; let t = 0; const add = (d, n, s, w, c) => { L.push([d, n, s, w, c]); return s + w; }; const root0 = L.push(null) - 1; add(1, '网关：鉴权', 0, 20, 'gray'); t = 20; const svc = L.push(null) - 1, s0 = t; t = add(2, 'MySQL：查商品', t, 15, 'blue');
        if (v.n1) t = add(2, 'MySQL：IN 批量查 20 个规格', t, 25, 'green'); else { const a = t; for (let i = 0; i < 20; i++) t += 14; add(2, 'MySQL：循环查规格 × 20 次', a, t - a, 'red'); }
        const rec = v.to ? 200 : 600; if (v.par) { const a = t; add(2, '价格服务', a, 120, 'orange'); add(2, '库存服务', a, 160, 'orange'); add(2, '推荐服务' + (v.to ? '（超时降级）' : ''), a, rec, v.to ? 'yellow' : 'red'); t = a + Math.max(160, rec); } else { t = add(2, '价格服务', t, 120, 'orange'); t = add(2, '库存服务', t, 160, 'orange'); t = add(2, '推荐服务' + (v.to ? '（超时降级）' : ''), t, rec, v.to ? 'yellow' : 'red'); } t += 5; L[svc] = [1, '商品服务', s0, t - s0, 'purple']; t += 10; L[root0] = [0, 'GET /items/7', 0, t, 'ink']; const T = 1210;
        box.textContent = ''; L.forEach(([d, n, s, w, c]) => box.append(el('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(150px,34%) 1fr', gap: '10px', alignItems: 'center', fontSize: '14px' } }, el('span', { style: { paddingLeft: d * 14 + 'px', lineHeight: 1.35 } }, n), el('div', { style: { position: 'relative', height: '24px', background: 'var(--bg3)', borderRadius: '4px' } }, el('div.t-' + c, { style: { position: 'absolute', left: (s / T) * 100 + '%', width: Math.max(0.6, (w / T) * 100) + '%', top: 0, bottom: 0, background: 'var(--e)', borderRadius: '4px', transition: 'left .35s,width .35s' } }), el('span', { style: { position: 'absolute', left: (s + w) / T > 0.86 ? 'auto' : 'calc(' + ((s + w) / T) * 100 + '% + 6px)', right: (s + w) / T > 0.86 ? 'calc(' + (1 - s / T) * 100 + '% + 6px)' : 'auto', top: 0, font: '600 13px/24px var(--num)', whiteSpace: 'nowrap', color: s / T < 0.1 && (s + w) / T > 0.86 ? 'transparent' : 'var(--ink)' } }, w + ' ms')))));
        const on = [v.n1, v.par, v.to].filter(Boolean).length; out.innerHTML = inline('总耗时 **' + t + ' 毫秒**' + (t < T ? '，比最初快了 ' + (T / t).toFixed(1) + ' 倍' : '') + '。' + (!on ? '最长的两条红色：==循环里逐个查数据库==（N+1 问题），以及==没有设置超时的推荐服务==。' : on === 3 ? '三项优化都没有改变业务逻辑，只是==少往返、能并行就并行、不重要的不等待==。' : '继续打开其他优化。'));
      };
      root.append(box, out, panel); api.controls(panel, [{ type: 'toggle', key: 'n1', label: '批量查询代替循环', value: false }, { type: 'toggle', key: 'par', label: '三个下游并行调用', value: false }, { type: 'toggle', key: 'to', label: '推荐服务 200 毫秒超时', value: false }], v, draw); draw();
    },
  });

  /* ---------- 秒杀 ---------- */
  CS.demo('seckill', {
    title: '100 万个请求，最后只有 100 个订单', size: [920, 470],
    intro: '宽度代表剩下的请求数量（对数比例）。',
    setup(s) { s.d.L = [['用户端', 1e6, 'blue'], ['CDN + 静态化', 2e5, 'purple'], ['网关限流', 2e4, 'orange'], ['Redis 扣库存', 100, 'red'], ['消息队列', 100, 'yellow'], ['数据库', 100, 'green']]; s.d.y = i => 46 + i * 74; s.d.w = n => 60 + (Math.log10(n) / 6) * 440; s.d.b = []; s.lay = async (i, right) => { const [t, n, c] = s.d.L[i], y = s.d.y(i), w = s.d.w(n); if (i) { const p = s.d.b[i - 1], w0 = p.w; const g = s.path('M' + (300 - w0 / 2) + ' ' + (y - 50) + 'L' + (300 - w / 2) + ' ' + (y - 24) + 'H' + (300 + w / 2) + 'L' + (300 + w0 / 2) + ' ' + (y - 50) + 'Z', { tone: c, fill: 1, lw: 1 }); g.dim(0.35); } const b = s.box(300, y, w, 48, { label: t, sub: n >= 1e4 ? n / 1e4 + ' 万' : n + ' 个', tone: c, size: 16, subMono: false, subSize: 13 }); b.w = w; s.d.b.push(b); s.text(590, y, right, { size: 14, anchor: 'start' }); if (!s.instant) await b.pop(); }; },
    steps: [
      { t: '100 万人同时点击', d: '商品只有 100 件。如果全部打到数据库，单机几千 QPS，会立刻崩溃。==99.99% 的请求注定抢不到，越早拒绝越好==。', async run(s) { await s.lay(0, '瞬间涌入，几秒内全部到达'); } },
      { t: '第一层：页面和图片放到 CDN', d: '刷新页面不经过服务器。按钮在开始时间之前是灰的，时间以服务器为准。点击后置灰，防止连点。', async run(s) { await s.lay(1, '挡住刷新和重复点击'); } },
      { t: '第二层：网关限流', d: '每个用户每秒最多 1 次，识别机器人，超过总容量的直接返回「排队中」。', async run(s) { await s.lay(2, '按用户限流，拦截脚本'); } },
      { t: '第三层：Redis 原子扣减库存', d: '库存提前加载到 Redis。用 Lua 脚本==一次完成「检查是否买过、检查库存、扣减、记录用户」==。只有 100 个人能通过，其余 1.99 万人几毫秒内就收到「已售罄」。之后在应用内存里做个标记，连 Redis 都不用查了。', async run(s) { await s.lay(3, '10 万 QPS，Lua 保证不超卖'); } },
      { t: '第四层：消息队列', d: '抢到资格的用户立刻得到响应，订单在后台慢慢创建。', async run(s) { await s.lay(4, '削峰，用户不用等下单完成'); } },
      { t: '第五层：数据库', d: '只需要处理 100 个写入，轻轻松松。条件更新 {n > 0} 防超卖，唯一索引防止重复下单，==它是最后一道防线==。15 分钟不付款，延迟消息触发，库存还给 Redis。', async run(s) { await s.lay(5, '条件更新 + 唯一索引兜底'); } },
      { t: '回头看：同一个思路用了五次', d: '每一层都只做一件事：==用更便宜的方式，尽早拒绝不可能成功的请求==。这也是所有高并发设计的共同原则。', async run(s) { if (!s.instant) for (const b of s.d.b) { b.pulse(1); await s.wait(120); } } },
    ],
  });
})();
