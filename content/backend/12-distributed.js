(() => {
  const CS = window.CS, { el, inline, esc } = CS;

  CS.chapter({
    id: 'distributed', line: 'B', no: 12, freq: 3,
    name: '分布式基础：CAP、Raft 与一致性哈希', short: '分布式基础', en: 'CAP, Consensus & Partitioning', kw: 'CAP BASE PACELC 线性一致性 最终一致性 Raft Paxos ZAB 选举 任期 日志复制 过半 quorum NWR 脑裂 一致性哈希 虚拟节点 雪花算法 snowflake 分布式 ID UUID 号段 时钟回拨',
    sum: '五台机器怎么选出唯一的领导者，你可以随时把它弄挂。',
    lead: '单机的世界里，内存一改大家都看得见。分布式系统里，==你永远分不清对方是挂了，还是只是网络慢==。所有的理论和算法都是在这个前提下，让多台机器对同一件事达成一致。',
    tldr: [
      'CAP：网络分区**发生时**，只能在一致性和可用性里选一个。==P 不是可选项==。',
      '没有分区时也有取舍：要更强的一致性，就要付出更多延迟（PACELC）。',
      'Raft 三件事：**选主、日志复制、安全性**。一切决定都要==过半数==同意。',
      '日志被复制到多数节点才算**已提交**，已提交的日志永远不会丢。',
      '日志不够新的候选人==拿不到多数票==，所以新领导者一定包含所有已提交的日志。',
      '节点数用奇数：4 台和 3 台一样，都只能容忍 1 台故障。',
      '一致性哈希：加减一台机器只影响约 {1/N} 的数据；**虚拟节点**解决倾斜。',
      '雪花 ID：41 位时间 + 10 位机器 + 12 位序号；注意**时钟回拨**和前端精度丢失。',
    ],
    body: String.raw`
## CAP：分区发生时你选哪个

- **C 一致性**：每次读都能读到最新写入的值（严格说是线性一致性）。
- **A 可用性**：每个没有故障的节点都必须给出正常响应，不能一直等或报错。
- **P 分区容错**：节点之间网络断开时，系统仍要能继续运行。

@demo cap

:::warn 「三选二」是个误导
网络迟早会出问题，所以 P 没得选。准确的说法是：==当分区发生时==，在 C 和 A 之间选；没有分区时，两者可以同时满足。

而且这是对**每个操作**的选择，不是给整个系统贴标签。同一个系统里，扣款选一致，浏览量选可用。
:::

**PACELC** 把话说完整了：如果有分区（P），在 A 和 C 之间选；否则（E），在延迟（L）和一致性（C）之间选。平时同步复制更慢但一致，异步复制更快但可能读到旧数据。

### 一致性有很多档

| 级别 | 保证 | 例子 |
|---|---|---|
| **线性一致** | 写入完成后，任何人从任何节点都能读到新值，就像只有一份数据 | etcd 默认读、Spanner |
| **顺序一致** | 所有人看到的顺序相同，但可能不是最新 | ZooKeeper 的读 |
| **因果一致** | 有因果关系的操作按序可见：先看到问题，再看到回答 | 部分 NoSQL |
| **读己之写** | 自己写的自己马上能读到 | 写后读主库 |
| **最终一致** | 停止写入一段时间后，所有副本会相同 | DNS、Redis 主从 |

**BASE** 是对最终一致的工程总结：基本可用（Basically Available）、软状态（Soft state）、最终一致（Eventually consistent）。

### NWR：可以调节的一致性

N 个副本，写成功需要 W 个确认，读需要查 R 个。只要 ==W + R > N==，读和写的集合必然有交集，至少能读到一份最新的。比如 N=3、W=2、R=2。写多就调小 W，读多就调小 R。

## Raft：五台机器选出一个领导者

下面是一个真正在运行的 Raft 集群：每个节点外圈是**选举倒计时**，收到领导者的心跳就重新计时。右边是每个节点的日志。

==建议这样玩==：先写入两条；再让领导者宕机，看谁先倒计时结束；然后试试网络分区，在分区期间写入，最后恢复网络，看少数派那边没提交的日志会怎样。

@demo raft

### 三种角色

| 角色 | 做什么 |
|---|---|
| **跟随者** Follower | 被动响应。倒计时结束还没收到心跳，就变成候选人 |
| **候选人** Candidate | 任期加 1，投自己一票，向其他人拉票。拿到多数票就当选 |
| **领导者** Leader | 处理所有写请求，复制日志，定期发心跳 |

### 一次写入的过程

1. 客户端把命令发给领导者，领导者追加到自己的日志（未提交，虚线）。
2. 领导者通过 {AppendEntries} 发给所有跟随者。
3. ==超过半数写入成功==，领导者把它标记为已提交（实线），返回客户端成功。
4. 跟随者在下一次心跳里得知提交进度，也把它标记为已提交并应用到状态机。

### 凭什么保证安全

- **随机的选举超时**（论文建议 150～300 毫秒）：让大家不太会同时参选，瓜分选票。
- **一个任期内每人只有一票**：两个候选人不可能都拿到多数，所以==每个任期最多一个领导者==。
- **选举限制**：投票时比较日志，先比最后一条的任期，再比长度，候选人的日志不如自己新就拒绝。已提交的日志在多数节点上，候选人又需要多数票，两个多数必有重叠，所以新领导者一定包含它。
- **日志匹配**：{AppendEntries} 带上前一条的位置和任期，对不上就拒绝，领导者往前退一格重试，直到找到共同点，再覆盖后面的内容。

:::deep 领导者不能直接提交旧任期的日志
即使旧任期的日志已经复制到多数节点，新领导者也==不能仅凭数量就认定它已提交==，因为它仍可能被另一个任期更高的领导者覆盖（论文图 8）。正确做法是：等自己任期内的一条日志提交后，前面的日志随之一起提交。

所以很多实现在当选后会立刻写一条空日志，尽快把之前的日志一起提交掉。
:::

:::why 为什么推荐奇数个节点
3 个节点的多数是 2，能容忍 1 个故障；4 个节点的多数是 3，==同样只能容忍 1 个==，却多花一台机器，还更慢。5 个节点能容忍 2 个。一般用 3 或 5 个，再多会拖慢写入。
:::

| | Raft | ZAB | Paxos |
|---|---|---|---|
| 使用者 | etcd、Consul、TiKV、Kafka KRaft | ZooKeeper | Chubby、Spanner |
| 特点 | 强领导者，容易理解和实现 | 和 Raft 相似，恢复阶段由新领导者同步全部数据 | 理论基础，工程实现要补很多细节 |

## 一致性哈希：扩容时少搬家

最直接的分片是 {hash(key) % N}。问题在于 N 一变，==几乎所有 key 的位置都变了==，缓存会瞬间全部失效。

一致性哈希把机器和 key 都放到一个环上，key 顺时针遇到的第一台机器就是它的归属。

@demo chash

- **虚拟节点**：每台机器在环上放很多个分身。数量太少时，各台的负载相差很大；放到上百个以后就比较均匀了。机器性能不同时，也可以用虚拟节点的数量当权重。
- Redis Cluster 用的是**哈希槽**，不是一致性哈希，见 [Redis 高可用](#redis-ha)。

## 分布式 ID

分库分表之后，自增主键不能用了。雪花算法用 64 位整数，本地就能生成，不需要访问任何中心服务。

@demo snowflake

| 方案 | 优点 | 缺点 |
|---|---|---|
| UUID v4 | 本地生成，简单 | 128 位太长，==完全随机，写入 B+ 树时频繁页分裂== |
| UUID v7 | 前 48 位是毫秒时间戳，大致递增 | 仍是 128 位 |
| 数据库自增 | 简单，严格递增 | 单点，性能受限，暴露业务量 |
| **号段模式** | 每次从数据库领一批（如 1000 个）放内存里用 | 重启浪费一段；需要维护发号服务 |
| Redis {INCR} | 快 | 持久化不及时可能重复 |
| **雪花算法** | 本地生成，趋势递增 | 依赖机器时钟 |

:::warn 前端精度丢失
JavaScript 的数字只能精确表示到 2^53，而雪花 ID 有 63 位有效数字，直接用 JSON 数字返回时==最后几位会变==，前端拿着错误的 ID 去查询就查不到。接口里要用**字符串**返回。
:::
`,
    myths: [
      { s: 'CAP 理论说的是三个特性里任选两个，所以可以设计一个 CA 系统。', v: false, w: '只要数据分布在多台机器上，网络分区就无法避免。所谓 CA 只存在于单机。准确的说法是：发生分区时，在 C 和 A 之间选择。' },
      { s: 'Raft 集群里只要还有一个节点存活，就能继续提供写服务。', v: false, w: '必须有**超过半数**的节点存活才能提交日志。5 个节点最多容忍 2 个故障，3 个节点最多容忍 1 个。' },
      { s: 'Raft 里，领导者把日志写到自己磁盘后就可以返回成功。', v: false, w: '要等多数节点都写入才算提交。否则领导者立刻宕机，这条日志就可能被新领导者覆盖。' },
      { s: '使用一致性哈希后，增加一台机器只会影响一部分 key。', v: true, w: '新节点只接管环上它前面那一段，约占总量的 {1/N}。取模的话，从 N 台变成 N+1 台，大约 {N/(N+1)} 的 key 都要换位置。' },
      { s: '雪花算法生成的 ID 是全局严格递增的。', v: false, w: '只是**趋势递增**。同一台机器上严格递增，不同机器的时钟有偏差，同一毫秒内也按机器号排序，所以跨机器不能用 ID 判断先后。' },
    ],
    qa: [
      { lv: 3, q: '解释一下 CAP 理论。注册中心应该选 CP 还是 AP？', a: '网络分区发生时，要么拒绝部分请求以保证一致，要么继续服务但可能返回旧数据。\n\n注册中心通常选 **AP**：拿到一份稍微过时的服务列表，最多调用失败后重试；但如果注册中心不可用，==所有服务都无法互相调用==，后果更严重。Eureka 是 AP；ZooKeeper 偏向 CP；Nacos 两种都支持，临时实例默认用 AP。', f: [
        { q: 'ZooKeeper 选主期间为什么不可用？', a: '它需要过半数节点选出新的领导者并完成数据同步后才能恢复服务，这期间==读和写都不响应==（除非专门开启了只读模式），可能持续几秒到几十秒。这就是选择 C 所付出的代价。' },
        { q: 'MySQL 主从是 CP 还是 AP？', a: '看配置。异步复制时，主库挂了就切从库，可能丢数据，偏向 AP；如果用组复制（基于 Paxos），多数派确认才提交，偏向 CP。所以别给系统贴标签，要看具体的复制方式。' },
      ] },
      { lv: 3, q: 'Raft 的选举过程是怎样的？', a: '1. 跟随者在随机超时时间内没收到心跳，变成候选人\n2. 任期加 1，投自己，并行向所有节点请求投票\n3. 其他节点在一个任期里只投一票，且只投给日志不比自己旧的\n4. 获得多数票 → 成为领导者，立即发送心跳\n5. 收到更高任期的消息 → 退回跟随者\n6. 没人拿到多数 → 随机等待后进入下一个任期重新选', f: [
        { q: '出现平票怎么办？', a: '本轮选举失败，各候选人的超时时间是随机的，最先超时的那个进入下一任期重新发起，很快就能打破僵局。' },
        { q: '被隔离的节点任期不断增加，重新加入后会怎样？', a: '它带着更高的任期回来，会迫使正常的领导者退位，引发一次不必要的选举。解决办法是 **PreVote**：正式参选前先试探能不能拿到多数，拿不到就不增加任期。etcd 支持这个机制。' },
        { q: '网络分区后出现两个领导者怎么办？', a: '少数派一侧的旧领导者还在，但==它凑不够多数，无法提交任何写入==，客户端会超时。多数派一侧选出任期更高的新领导者正常工作。网络恢复后，旧领导者看到更高的任期就退位，未提交的日志被覆盖。所以不会真正脑裂。' },
        { q: '旧领导者会不会返回过期的读？', a: '会，如果它直接从本地读。解决：读之前先向多数节点确认自己仍是领导者（ReadIndex），或者用租约（Lease Read，依赖时钟误差有界）。' },
      ] },
      { lv: 3, q: '一致性哈希解决了什么问题？虚拟节点有什么用？', a: '普通取模在节点数变化时几乎所有 key 都要迁移；一致性哈希只影响相邻的一段。\n\n虚拟节点把每台机器映射成环上的很多点：==负载更均匀==；某台机器下线时，它的负载会分摊给其余所有机器，而不是全压到下一台身上，避免连环崩溃。', f: [
        { q: '怎么实现查找？', a: '把所有虚拟节点的哈希值排序，用二分查找第一个大于等于 key 哈希值的节点，找不到就回到第一个。Java 里可以用 {TreeMap.ceilingEntry}。复杂度 O(log(N×V))。' },
      ] },
      { lv: 3, q: '分布式 ID 有哪些方案？雪花算法的时钟回拨怎么处理？', a: 'UUID、数据库自增、号段模式、Redis、雪花算法，各自优缺点见正文。\n\n时钟回拨（NTP 校时把时间往回调）会生成重复 ID：\n- 回拨几毫秒：等待追上\n- 回拨较多：拒绝发号并报警，或切换备用的机器号\n- 预留几位作为回拨计数，每次回拨加 1', f: [
        { q: '机器号怎么分配？', a: '静态配置容易冲突。常用 ZooKeeper 的持久顺序节点、数据库表登记，或 Redis 抢占。容器环境里实例频繁变化，要考虑机器号的回收复用。' },
        { q: '为什么数据库主键最好是递增的？', a: 'InnoDB 按主键顺序存储。递增时总是追加在最后一页；随机时要插到中间，造成页分裂、磁盘碎片和大量随机 IO。见 [索引一章](#mysql-index)。' },
      ] },
      { lv: 1, q: 'Raft 中已经复制到多数节点的日志，一定不会丢吗？', a: '**不一定**。要看是哪个任期的。当前任期的日志复制到多数就算提交，不会丢；旧任期的日志即使在多数节点上，仍可能被更高任期的领导者覆盖。必须等当前任期的一条日志提交后，它才被间接提交。', f: [
        { q: '拜占庭故障 Raft 能处理吗？', a: '不能。Raft 假设节点只会宕机或变慢，==不会说谎==。要容忍恶意节点需要 PBFT 之类的算法，要求 3f+1 个节点才能容忍 f 个作恶，常见于区块链。' },
      ] },
    ],
    refs: [['Raft 论文（扩展版）', 'https://raft.github.io/raft.pdf'], ['Raft 官网可视化', 'https://raft.github.io/'], ['CAP Twelve Years Later', 'https://www.infoq.com/articles/cap-twelve-years-later-how-the-rules-have-changed/'], ['Dynamo 论文', 'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf'], ['RFC 9562：UUID（含 v7）', 'https://www.rfc-editor.org/rfc/rfc9562'], ['美团 Leaf', 'https://tech.meituan.com/2017/04/21/mt-leaf.html']],
  });

  /* ---------- CAP ---------- */
  CS.demo('cap', {
    title: '网线断了，还要不要回答用户', size: [920, 330],
    options: [{ key: 'm', label: '选择', choices: [['cp', '选一致（CP）'], ['ap', '选可用（AP）']] }],
    intro: '同一份数据有两个副本，平时互相同步。',
    setup(s) {
      s.n.a = s.host(290, 120, 'db', { label: '北京机房', sub: '余额 100', tone: 'blue', k: 1.35 }); s.n.b = s.host(630, 120, 'db', { label: '上海机房', sub: '余额 100', tone: 'blue', k: 1.35 }); s.d.l = s.link(s.n.a, s.n.b, { tone: 'green', lw: 3, label: '同步', ly: -14 });
      s.n.u = s.host(80, 120, 'user', { label: '用户 A', sub: '写', tone: 'purple', k: 1.1 }); s.n.v = s.host(840, 120, 'user', { label: '用户 B', sub: '读', tone: 'orange', k: 1.1 }); s.n.say = s.text(460, 270, '', { size: 17, weight: 700 }); s.n.s2 = s.text(460, 298, '', { size: 14, cls: 'mut' });
    },
    steps: o => {
      const cut = { t: '两个机房之间的网络断了', d: '两边的机器都活着，用户也都能连上最近的机房，==只是两个机房互相看不见==。这就是网络分区。', async run(s) { s.d.l.remove(); s.d.x = [s.line(330, 120, 430, 120, { tone: 'red', dash: true, lw: 2.5 }), s.line(490, 120, 590, 120, { tone: 'red', dash: true, lw: 2.5 }), s.cross(460, 120)]; await s.wait(300); } };
      return o.m === 'cp' ? [cut,
        { t: '用户 A 要把余额改成 80', d: '北京机房无法通知上海。如果自己先改了，两边就不一致。所以它==拒绝这次写入==。', async run(s) { await s.fly(s.n.u, s.n.a, { label: '改成 80', tone: 'purple', ms: 700 }); s.n.a.tone('red'); await s.fly(s.n.a, s.n.u, { label: '503', tone: 'red', ms: 600 }); } },
        { t: '用户 B 读取', d: '上海机房也不确定自己的数据是不是最新的，严格的系统同样拒绝，或者一直等到网络恢复。', async run(s) { await s.fly(s.n.v, s.n.b, { label: '查余额', tone: 'orange', ms: 700 }); s.n.b.tone('red'); await s.fly(s.n.b, s.n.v, { label: '503', tone: 'red', ms: 600 }); s.n.say.label('数据始终正确，但暂时用不了').tone('yellow'); s.n.s2.label('适合：转账、库存扣减、分布式锁、选主'); } },
        { t: '实际系统会好一点', d: 'Raft 这类多数派协议里，只有==少数派那一侧==不可用，多数派一侧照常工作。所以要把副本放在 3 个机房，断开任意一个都还有多数。', async run(s) { s.d.x.forEach(x => x.remove()); s.link(s.n.a, s.n.b, { tone: 'green', lw: 3 }); s.n.a.tone('blue'); s.n.b.tone('blue'); s.n.say.label('网络恢复，继续服务').tone('green'); await s.wait(200); } },
      ] : [cut,
        { t: '用户 A 要把余额改成 80', d: '北京机房照常处理，等网络恢复再同步。', async run(s) { await s.fly(s.n.u, s.n.a, { label: '改成 80', tone: 'purple', ms: 700 }); s.n.a.sub('余额 80').tone('green'); await s.fly(s.n.a, s.n.u, { label: 'OK', tone: 'green', ms: 600 }); } },
        { t: '用户 B 读到了旧值', d: '上海机房仍然是 100，但它==也正常响应==。', async run(s) { await s.fly(s.n.v, s.n.b, { label: '查余额', tone: 'orange', ms: 700 }); await s.fly(s.n.b, s.n.v, { label: '100', tone: 'yellow', ms: 600 }); s.n.b.tone('yellow'); s.n.say.label('一直可用，但读到了旧数据').tone('yellow'); s.n.s2.label('适合：点赞数、商品详情、购物车、服务注册'); } },
        { t: '更麻烦的情况：两边都写了', d: '用户 B 在上海把余额改成 50。现在北京是 80，上海是 50，==谁说了算==？', async run(s) { await s.fly(s.n.v, s.n.b, { label: '改成 50', tone: 'orange', ms: 700 }); s.n.b.sub('余额 50').tone('red'); s.n.a.tone('red'); s.n.say.label('80 和 50 冲突').tone('red'); s.n.s2.label(''); } },
        { t: '网络恢复后要解决冲突', d: '常见办法：以最后写入的为准（会丢掉另一个修改）、版本向量发现冲突后交给业务合并、使用 CRDT 这类能自动合并的数据结构。==选了可用，就要为合并付出代价==。', async run(s) { s.d.x.forEach(x => x.remove()); s.link(s.n.a, s.n.b, { tone: 'green', lw: 3 }); await Promise.all([s.fly(s.n.a, s.n.b, { label: '80', tone: 'purple', ms: 800, arc: 30 }), s.fly(s.n.b, s.n.a, { label: '50', tone: 'orange', ms: 800, arc: 30 })]); [s.n.a, s.n.b].forEach(n => n.sub('余额 50').tone('blue')); s.n.say.label('最后写入胜出，80 被丢弃').tone('yellow'); } },
      ];
    },
  });

  /* ---------- Raft：纯算法，和画面分开 ---------- */
  class Raft {
    constructor(n, send, o = {}) { this.n = n; this.out = send; this.rnd = o.rnd || Math.random; this.t = 0; this.min = o.min || 3.2; this.hb = o.hb || 1.3; this.ev = o.ev || (() => {}); this.nodes = Array.from({ length: n }, (_, i) => ({ i, alive: true, role: 'F', term: 0, voted: null, log: [], commit: 0, votes: new Set(), next: [], match: [], beat: 0 })); this.nodes.forEach(x => this.rest(x)); }
    get maj() { return Math.floor(this.n / 2) + 1; }
    rest(x) { x.span = this.min * (1 + this.rnd()); x.dl = this.t + x.span; }
    down(x, term) { const was = x.role; if (term > x.term) { x.term = term; x.voted = null; } x.role = 'F'; if (was === 'L') { this.ev('step', x); this.rest(x); } }
    send(x, to, m) { this.out({ ...m, from: x.i, to, term: x.term }); }
    tick(dt) { this.t += dt; this.nodes.forEach(x => { if (!x.alive) return; if (x.role === 'L') { if (this.t >= x.beat) this.cast(x); } else if (this.t >= x.dl) this.elect(x); }); }
    elect(x) { x.role = 'C'; x.term++; x.voted = x.i; x.votes = new Set([x.i]); this.rest(x); this.ev('elect', x); const li = x.log.length; this.nodes.forEach(y => y !== x && this.send(x, y.i, { k: 'RV', li, lt: li ? x.log[li - 1].t : 0 })); }
    cast(x) { x.beat = this.t + this.hb; this.nodes.forEach(y => y !== x && this.append(x, y.i)); }
    append(x, to) { const p = x.next[to] - 1; this.send(x, to, { k: 'AE', p, pt: p ? x.log[p - 1].t : 0, es: x.log.slice(p), c: x.commit }); }
    write(x, v) { x.log.push({ t: x.term, v }); this.cast(x); this.ev('write', x); }
    crash(x) { x.alive = false; x.role = 'F'; x.votes = new Set(); }
    boot(x) { x.alive = true; x.role = 'F'; this.rest(x); }
    recv(m) {
      const x = this.nodes[m.to]; if (!x.alive) return; if (m.term > x.term) this.down(x, m.term);
      if (m.k === 'RV') { const n = x.log.length, lt = n ? x.log[n - 1].t : 0, fresh = m.lt > lt || (m.lt === lt && m.li >= n), g = m.term === x.term && (x.voted == null || x.voted === m.from) && fresh; if (g) { x.voted = m.from; this.rest(x); } else if (m.term === x.term && !fresh) this.ev('stale', x, m); this.send(x, m.from, { k: 'RVR', g }); }
      else if (m.k === 'RVR') { if (x.role !== 'C' || m.term !== x.term || !m.g) return; x.votes.add(m.from); if (x.votes.size >= this.maj) { x.role = 'L'; x.next = this.nodes.map(() => x.log.length + 1); x.match = this.nodes.map(() => 0); this.ev('lead', x); this.cast(x); } }
      else if (m.k === 'AE') {
        if (m.term < x.term) return this.send(x, m.from, { k: 'AER', ok: false, hint: null }); if (x.role === 'C') x.role = 'F'; this.rest(x);
        if (m.p > x.log.length || (m.p && x.log[m.p - 1].t !== m.pt)) return this.send(x, m.from, { k: 'AER', ok: false, hint: Math.min(m.p - 1, x.log.length) });
        m.es.forEach((e, i) => { const at = m.p + i; if (x.log[at] && x.log[at].t !== e.t) { this.ev('trunc', x, x.log.length - at); x.log.length = at; } if (!x.log[at]) x.log[at] = e; }); const last = m.p + m.es.length; if (Math.min(m.c, last) > x.commit) x.commit = Math.min(m.c, last); this.send(x, m.from, { k: 'AER', ok: true, mt: last });
      } else if (m.k === 'AER') {
        if (x.role !== 'L' || m.term !== x.term) return; if (!m.ok) { if (m.hint == null) return; x.next[m.from] = Math.max(1, Math.min(x.next[m.from] - 1, m.hint + 1)); return this.append(x, m.from); }
        x.match[m.from] = Math.max(x.match[m.from], m.mt); x.next[m.from] = x.match[m.from] + 1; for (let N = x.log.length; N > x.commit; N--) if (x.log[N - 1].t === x.term && 1 + this.nodes.filter(y => y !== x && x.match[y.i] >= N).length >= this.maj) { x.commit = N; this.ev('commit', x); break; }
      }
    }
  }
  CS.Raft = Raft;

  const TT = ['gray', 'blue', 'green', 'orange', 'purple', 'red', 'yellow'];
  CS.demo('raft', {
    type: 'sim', title: '一个活的 Raft 集群', size: [920, 470],
    stats: [{ key: 'ld', label: '当前领导者', tone: 'orange' }, { key: 'tm', label: '最高任期' }, { key: 'cm', label: '已提交日志', tone: 'green' }, { key: 'up', label: '能否写入' }],
    controls: [
      { type: 'button', label: '客户端写入', tone: 'green', act: (s, v, api) => { const d = s.d, L = d.r.nodes.filter(x => x.alive && x.role === 'L'); const x = d.cut && L.length > 1 ? L[d.n % L.length] : L.sort((a, b) => b.term - a.term)[0]; if (!x) return d.say('现在没有领导者，==写入失败==。等选举完成再试。'); const c = 'abcdefghijklmnopqrstuvwxyz'[d.n++ % 26]; s.fly([460, 20], d.h[x.i], { label: c, tone: 'purple', ms: 500 }).then(() => { if (d === s.d && x.alive && x.role === 'L') d.r.write(x, c); }); } },
      { type: 'button', label: '领导者宕机', tone: 'red', act: s => { const d = s.d, x = d.r.nodes.filter(y => y.alive && y.role === 'L').sort((a, b) => b.term - a.term)[0]; if (!x) return d.say('现在没有领导者。'); d.r.crash(x); d.say('S' + (x.i + 1) + ' 宕机。没有心跳了，其余节点的倒计时继续走，==谁先归零谁先参选==。'); } },
      { type: 'button', label: '全部恢复', tone: 'blue', act: s => { const d = s.d, n = d.r.nodes.filter(x => !x.alive); n.forEach(x => d.r.boot(x)); d.say(n.length ? '宕机的节点重新加入。它们从磁盘恢复日志和任期，再由领导者补齐缺少的部分。' : '所有节点都在线。'); } },
      { type: 'toggle', key: 'cut', label: '网络分区', value: false },
    ],
    intro: '也可以直接点击某个节点，让它宕机或恢复。',
    init(s, v, api) {
      const d = (s.d = { n: 0, cut: null, cells: [], h: [], arcs: [], q: null }), C = [248, 252], R = 158; v.cut = false; api.set && api.set('cut', false);
      d.say = t => { if (d.m !== t) { d.m = t; api.log(t); } };
      d.r = new Raft(5, m => { if (s.instant) return; const a = d.h[m.from], b = d.h[m.to], sep = d.cut && d.cut.includes(m.from) !== d.cut.includes(m.to), dead = !d.r.nodes[m.to].alive, vote = m.k === 'RV' || m.k === 'RVR', small = m.k === 'AER' || (m.k === 'AE' && !m.es.length), tone = m.k === 'RV' ? 'yellow' : m.k === 'RVR' ? (m.g ? 'green' : 'red') : m.k === 'AE' ? (m.es.length ? 'purple' : 'orange') : 'gray'; s.fly(a, b, { tone, label: m.k === 'RV' ? '拉票' : m.k === 'RVR' ? (m.g ? '投你' : '拒绝') : m.k === 'AE' && m.es.length ? m.es.map(e => e.v).slice(-3).join('') : '', ...(small ? { w: 12, h: 12, r: 6 } : { h: 20, size: 12 }), ms: 620, ease: CS.EASE.lin, pad: 34, lost: sep ? 0.5 : 0 }).then(() => { if (d === s.d && !sep) d.r.recv(m); }); }, { ev: (k, x, e) => {
        const S = 'S' + (x.i + 1); if (k === 'elect') d.say(S + ' 的倒计时归零，任期加到 **' + x.term + '**，投自己一票，向其他节点拉票。'); else if (k === 'lead') d.say('==' + S + ' 获得多数票，成为任期 ' + x.term + ' 的领导者==，立刻发送心跳压住其他人的倒计时。'); else if (k === 'step') d.say(S + ' 看到更高的任期，主动退位成为跟随者。'); else if (k === 'commit') d.say('多数节点已写入，' + S + ' 把日志标记为**已提交**（实线），可以回复客户端成功了。'); else if (k === 'trunc') d.say(S + ' 的日志和领导者冲突，==删掉末尾 ' + e + ' 条未提交的日志==，换成领导者的版本。'); else if (k === 'write') d.say(S + ' 先写进自己的日志（虚线，未提交），再复制给其他节点。'); else if (k === 'stale') d.say(S + ' 拒绝投票：S' + (e.from + 1) + ' 的日志没有自己新。'); } });
      CS.S('circle', { cx: C[0], cy: C[1], r: R, fill: 'none', stroke: 'var(--rule)', 'stroke-width': 1.5 }, s.back);
      d.pos = d.r.nodes.map((_, i) => { const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5; return [C[0] + R * Math.cos(a), C[1] + R * Math.sin(a), a]; });
      d.r.nodes.forEach((x, i) => { const [px, py] = d.pos[i], g = s.group(px, py); CS.S('circle', { r: 30, class: 'bx' }, g.el); const nm = CS.mkText(g.el, 0, -7, 'S' + (i + 1), { size: 16, weight: 700 }), tm = CS.mkText(g.el, 0, 11, '任期 0', { size: 11.5 }); const arc = CS.S('path', { fill: 'none', stroke: 'var(--e)', 'stroke-width': 4, 'stroke-linecap': 'round' }, g.el); g.tm = tm; g.arc = arc; g.el.style.cursor = 'pointer'; g.el.addEventListener('click', () => { if (x.alive) { d.r.crash(x); d.say('S' + (i + 1) + ' 宕机。' + (d.r.nodes.filter(y => y.alive).length < 3 ? '==存活节点不足 3 个，凑不够多数，集群无法写入==。' : '')); } else { d.r.boot(x); d.say('S' + (i + 1) + ' 恢复，带着磁盘上的日志重新加入。'); } }); d.h.push(g); });
      s.panel(500, 60, 396, 384, '每个节点的日志', {}); d.r.nodes.forEach((x, i) => { const y = 122 + i * 66; s.text(520, y, 'S' + (i + 1), { size: 14.5, weight: 700, anchor: 'start' }); s.line(552, y + 25, 884, y + 25, { tone: 'gray', lw: 1 }); d.cells.push(Array.from({ length: 8 }, (_, j) => { const b = s.box(574 + j * 41, y, 36, 42, { label: '', sub: '', size: 16, subSize: 10.5, r: 5, tone: 'gray' }); b.set({ o: 0 }); return b; })); });
      s.text(698, 428, '虚线 = 未提交　实线 = 已提交　数字 = 写入时的任期', { size: 12, cls: 'mut' }); d.say('五个节点刚启动，都是跟随者。外圈的倒计时随机不同，等第一个归零。');
    },
    change(key, s, v) {
      if (key !== 'cut') return; const d = s.d; if (v.cut) { const L = d.r.nodes.filter(x => x.alive && x.role === 'L').sort((a, b) => b.term - a.term)[0], a = L ? L.i : 0, b = (a + 1) % 5; d.cut = [a, b]; const at = i => { const t = -Math.PI / 2 + (i * 2 * Math.PI) / 5; return [248 + 196 * Math.cos(t), 252 + 196 * Math.sin(t)]; }; const p = at(a - 0.5), q = at(b + 0.5); d.ln = s.line(p[0], p[1], q[0], q[1], { tone: 'red', dash: true, lw: 3 }); d.say('网络分区：S' + (a + 1) + '、S' + (b + 1) + ' 和另外三个断开。旧领导者还以为自己是领导者，但==再也凑不够多数==。现在点几次「客户端写入」。'); } else { d.cut = null; if (d.ln) d.ln.remove(); d.say('网络恢复。旧领导者收到更高任期的消息，会立刻退位。'); }
    },
    tick(s, dt, v, api) {
      const d = s.d, r = d.r; r.tick(dt);
      r.nodes.forEach((x, i) => {
        const g = d.h[i], tn = !x.alive ? 'gray' : x.role === 'L' ? 'orange' : x.role === 'C' ? 'yellow' : 'blue'; if (g.tn !== tn) { g.tn = tn; g.tone(tn); g.set({ o: x.alive ? 1 : 0.45 }); } const tt = !x.alive ? '宕机' : '任期 ' + x.term; if (g.tt !== tt) { g.tt = tt; CS.putText(g.tm, tt); }
        const f = !x.alive ? 0 : x.role === 'L' ? 0.999 : Math.max(0, Math.min(0.999, (x.dl - r.t) / x.span)), a = f * 2 * Math.PI, R = 37; g.arc.setAttribute('d', f <= 0.002 ? '' : 'M0 ' + -R + 'A' + R + ' ' + R + ' 0 ' + (a > Math.PI ? 1 : 0) + ' 1 ' + (R * Math.sin(a)).toFixed(1) + ' ' + (-R * Math.cos(a)).toFixed(1));
        const st = Math.max(0, x.log.length - 8); d.cells[i].forEach((c, j) => { const e = x.log[st + j], k = e ? e.v + e.t + (st + j < x.commit) + x.alive : ''; if (c._k === k) return; c._k = k; if (!e) return c.set({ o: 0 }); c.set({ o: x.alive ? 1 : 0.4 }); c.tone(TT[1 + ((e.t - 1) % 6)]); c.label(e.v); c.sub(e.t); c.el.querySelector('rect').classList.toggle('dash', st + j >= x.commit); });
      });
      const L = r.nodes.filter(x => x.alive && x.role === 'L'), top = L.slice().sort((a, b) => b.term - a.term)[0], reach = top ? r.nodes.filter(x => x.alive && (!d.cut || d.cut.includes(x.i) === d.cut.includes(top.i))).length : 0;
      api.stat('ld', L.length > 1 ? L.map(x => 'S' + (x.i + 1)).join('、') : top ? 'S' + (top.i + 1) : '无'); api.stat('tm', Math.max(...r.nodes.map(x => x.term))); api.stat('cm', Math.max(...r.nodes.map(x => x.commit))); api.stat('up', reach >= 3 ? '可以' : top ? '凑不够多数' : '选举中');
    },
  });

  /* ---------- 一致性哈希 ---------- */
  const h32 = str => { let x = 2166136261; for (let i = 0; i < str.length; i++) { x ^= str.charCodeAt(i); x = Math.imul(x, 16777619); } x ^= x >>> 16; x = Math.imul(x, 2246822507); x ^= x >>> 13; x = Math.imul(x, 3266489909); x ^= x >>> 16; return x >>> 0; };
  CS.hash32 = h32;
  CS.demo('chash', {
    type: 'widget', title: '一致性哈希环', intro: '小圆点是 key，环上的刻度是机器的虚拟节点，颜色表示归属。统计用的是 20000 个 key。',
    mount(root, api) {
      const v = { v: 1 }, TN = ['blue', 'orange', 'green', 'purple', 'red', 'yellow'], KEYS = Array.from({ length: 20000 }, (_, i) => h32('key-' + i)), SHOW = Array.from({ length: 70 }, (_, i) => h32('show-' + i)); let nodes = [0, 1, 2], nx = 3, last = null;
      const svg = CS.S('svg', { viewBox: '0 0 360 360', style: 'width:100%;max-width:380px;display:block;margin:0 auto' }), bars = el('div', { style: { display: 'grid', gap: '10px', alignContent: 'start' } }), out = el('p', { style: { margin: '12px 0 0' } }), panel = el('div.d-panel');
      const ring = (ns, k) => ns.flatMap(n => Array.from({ length: k }, (_, i) => [h32('server-' + n + '#' + i), n])).sort((a, b) => a[0] - b[0]), find = (r, h) => { let lo = 0, hi = r.length; while (lo < hi) { const m = (lo + hi) >> 1; if (r[m][0] < h) lo = m + 1; else hi = m; } return r[lo % r.length][1]; };
      const draw = () => {
        const r = ring(nodes, v.v), own = KEYS.map(h => find(r, h)), cnt = {}; nodes.forEach(n => (cnt[n] = 0)); own.forEach(n => cnt[n]++);
        svg.textContent = ''; const xy = (h, R) => { const a = (h / 4294967296) * 2 * Math.PI - Math.PI / 2; return [180 + R * Math.cos(a), 180 + R * Math.sin(a)]; };
        r.forEach(([h, n], i) => { const p = r[(i - 1 + r.length) % r.length][0]; let a0 = p, a1 = h; if (a1 <= a0) a1 += 4294967296; const f = (a1 - a0) / 4294967296, A = xy(a0 % 4294967296, 142), B = xy(h, 142), g = CS.S('g', { class: 't-' + TN[n % 6] }, svg); CS.S('path', { d: 'M' + A.join(' ') + 'A142 142 0 ' + (f > 0.5 ? 1 : 0) + ' 1 ' + B.join(' '), fill: 'none', stroke: 'var(--e)', 'stroke-width': 14, opacity: 0.55 }, g); });
        r.forEach(([h, n]) => { const g = CS.S('g', { class: 't-' + TN[n % 6] }, svg), A = xy(h, 130), B = xy(h, 156); CS.S('line', { x1: A[0], y1: A[1], x2: B[0], y2: B[1], stroke: 'var(--e)', 'stroke-width': v.v > 30 ? 1.5 : 4 }, g); if (v.v <= 3) CS.mkText(g, ...xy(h, 170), String.fromCharCode(65 + n), { size: 14, weight: 700 }); });
        SHOW.forEach(h => { const n = find(r, h), g = CS.S('g', { class: 't-' + TN[n % 6] }, svg), [x, y] = xy(h, 112); CS.S('circle', { cx: x, cy: y, r: 5, fill: 'var(--e)' }, g); });
        const avg = KEYS.length / nodes.length, mx = Math.max(...Object.values(cnt)); CS.mkText(svg, 180, 168, nodes.length + ' 台机器', { size: 19, weight: 700 }); CS.mkText(svg, 180, 194, '最忙的是平均的 ' + (mx / avg).toFixed(2) + ' 倍', { size: 13.5 });
        bars.textContent = ''; nodes.forEach(n => bars.append(el('div.t-' + TN[n % 6], { style: { display: 'grid', gridTemplateColumns: '64px 1fr 56px', gap: '8px', alignItems: 'center', fontSize: '14px' } }, el('b', { style: { color: 'var(--x)' } }, '机器 ' + String.fromCharCode(65 + n)), el('div', { style: { height: '20px', background: 'var(--bg3)', borderRadius: '4px', overflow: 'hidden' } }, el('div', { style: { width: Math.min(100, (cnt[n] / KEYS.length) * 100) + '%', height: '100%', background: 'var(--e)', transition: 'width .3s' } })), el('span', { style: { font: '600 15px var(--num)', textAlign: 'right' } }, ((cnt[n] / KEYS.length) * 100).toFixed(1) + '%'))));
        if (last && last.len !== nodes.length) { const mv = own.filter((n, i) => n !== last.own[i]).length / KEYS.length, md = KEYS.filter(h => h % last.len !== h % nodes.length).length / KEYS.length; out.innerHTML = inline((nodes.length > last.len ? '加了一台机器' : '少了一台机器') + '：一致性哈希只迁移了 **' + (mv * 100).toFixed(1) + '%** 的 key。如果用取模，要迁移 **' + (md * 100).toFixed(1) + '%**。'); } else if (!last) out.innerHTML = inline('每台只有 1 个点，负载很不均匀。把虚拟节点数往右拖，再加减机器看看迁移了多少。'); else out.innerHTML = inline(v.v < 10 ? '虚拟节点太少，环被切得长短不一，==有的机器累死，有的闲着==。' : v.v < 60 ? '虚拟节点增多，各段长短互相抵消，负载开始接近。' : '每台上百个虚拟节点，负载已经比较均匀。');
        last = { own, len: nodes.length };
      };
      const b = (t, f) => el('button', { type: 'button', onclick: f }, t);
      root.append(el('div.w-two', el('div', svg), el('div', bars, el('div.w-chips', { style: { marginTop: '16px' } }, b('加一台机器', () => { if (nodes.length < 6) { nodes = nodes.concat(nx++ % 6); draw(); } }), b('去掉一台', () => { if (nodes.length > 2) { nodes = nodes.slice(0, -1); nx--; draw(); } })), out)), panel);
      api.controls(panel, [{ type: 'range', key: 'v', label: '每台的虚拟节点数', min: 1, max: 200, step: 1, value: 1 }], v, draw); draw();
    },
  });

  /* ---------- 雪花 ID ---------- */
  CS.demo('snowflake', {
    type: 'widget', title: '雪花 ID 生成器', intro: '时间戳是真实的当前时间，起点取 2020-01-01。',
    mount(root, api) {
      const v = { m: 5 }, EP = 1577836800000; let seq = 0, lt = 0, back = 0; const bits = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px 14px', margin: '14px 0' } }), out = el('div'), list = el('div', { style: { font: '15px/1.75 var(--mono)', overflowX: 'auto', whiteSpace: 'nowrap', minHeight: '56px' } }), panel = el('div.d-panel');
      const grp = (name, str, tone, note) => el('div.t-' + tone, { style: { minWidth: 0 } }, el('div', { style: { font: '14px/1.5 var(--mono)', letterSpacing: '.5px', background: 'var(--f)', color: 'var(--x)', border: '1.5px solid var(--e)', borderRadius: '6px', padding: '5px 8px', wordBreak: 'break-all' } }, str), el('div', { style: { fontSize: '13px', marginTop: '4px' } }, el('b', name), ' ' + note));
      const make = () => { let now = Date.now() - back; if (now < lt) return null; if (now === lt) { seq = (seq + 1) & 4095; } else seq = 0; lt = now; return { id: (BigInt(now - EP) << 22n) | (BigInt(v.m) << 12n) | BigInt(seq), t: now, s: seq }; };
      const show = r => { bits.textContent = ''; bits.append(grp('符号', '0', 'gray', '1 位'), grp('时间戳', (r.t - EP).toString(2).padStart(41, '0'), 'blue', '41 位毫秒，约能用 69 年'), grp('机器号', v.m.toString(2).padStart(10, '0'), 'green', '10 位，最多 1024 台'), grp('序号', r.s.toString(2).padStart(12, '0'), 'orange', '12 位，每毫秒 4096 个')); const js = String(Number(r.id)), id = r.id.toString(); let k = 0; while (k < id.length && id[k] === js[k]) k++; out.innerHTML = '<div class="w-grid"><div class="w-cell"><span>生成的 ID</span><b style="font-size:17px;word-break:break-all">' + id + '</b></div><div class="w-cell"><span>由 ID 反推时间</span><b style="font-size:16px">' + new Date(Number(r.id >> 22n) + EP).toLocaleString('zh-CN', { hour12: false }) + '</b></div><div class="w-cell' + (js === id ? '' : ' t-red') + '"><span>前端用数字接收会变成</span><b style="font-size:17px;word-break:break-all">' + (js === id ? js : id.slice(0, k) + '<mark>' + js.slice(k) + '</mark>') + '</b></div></div>'; };
      const one = () => { back = 0; const r = make(); if (r) { show(r); list.innerHTML = ''; } };
      const b = (t, f) => el('button', { type: 'button', onclick: f }, t);
      root.append(el('div.w-chips', b('生成一个', one), b('同一毫秒生成 5 个', () => { back = 0; const a = []; while (a.length < 5) { const r = make(); if (a.length && r.t !== a[0].t) { a.length = 0; } a.push(r); } show(a[4]); list.innerHTML = a.map(r => r.id + '　序号 ' + r.s).join('<br>'); }), b('时钟回拨 5 秒', () => { one(); back = 5000; const r = make(); list.innerHTML = r ? '' : '<b class="t-red" style="color:var(--e)">检测到时钟回拨：当前时间比上次发号早约 5 秒，拒绝发号。</b><br>如果不检查，就会生成和 5 秒前重复的 ID。'; })), bits, out, list, panel); list.style.marginTop = '12px';
      api.controls(panel, [{ type: 'range', key: 'm', label: '机器号', min: 0, max: 1023, step: 1, value: 5 }], v, one); one();
    },
  });
})();
