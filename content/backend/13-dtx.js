(() => {
  const CS = window.CS, { el, inline, esc } = CS;

  CS.chapter({
    id: 'dtx', line: 'B', no: 13, freq: 3,
    name: '分布式事务与幂等', short: '分布式事务', en: 'Distributed Transactions & Idempotency', kw: '2PC 3PC XA TCC Saga 本地消息表 事务消息 半消息 Seata AT 最终一致性 空回滚 悬挂 补偿 幂等 唯一索引 token 状态机 对账 最大努力通知 重试',
    sum: '下单、扣库存、扣余额在三个库里，怎么做到同生共死。',
    lead: '单个数据库里，一个事务就能保证要么全做要么全不做。拆成微服务后，订单、库存、余额各有自己的数据库，==没有哪个数据库能替别人回滚==。这一站从最严格的方案讲到最实用的方案，最后讲所有方案都离不开的**幂等**。',
    tldr: [
      '**2PC**：先问所有人能不能提交，都说能再一起提交。强一致，但==准备阶段一直持有锁，协调者宕机会卡住所有人==。',
      '**TCC**：业务自己实现 Try（冻结）、Confirm（确认）、Cancel（释放）。不长期持锁，但代码量大。',
      'TCC 三个坑：**空回滚**、**悬挂**、**幂等**，用一张事务记录表一起解决。',
      '**Saga**：每步直接提交，失败就倒序执行补偿。适合长流程，==没有隔离性==。',
      '**本地消息表 / 事务消息**：把「业务操作」和「要发的消息」绑在一起，异步最终一致，==最常用==。',
      '选择顺序：能不拆就不拆 → 能异步就用消息 → 必须同步才用 TCC → 几乎不用 2PC。',
      '**幂等**：同一个操作执行多次和执行一次效果相同。首选数据库唯一索引和状态机。',
    ],
    body: String.raw`
## 问题出在哪

用户下单要做三件事：创建订单、扣库存、扣余额。任何一步都可能失败，更麻烦的是==调用超时==：你不知道对方到底做了没有。

:::warn 先问自己：真的需要分布式事务吗
很多时候是服务拆得太细造成的。如果两张表总要一起修改，也许就该放在同一个服务、同一个数据库里。这是成本最低的方案，面试时先说这一点会加分。
:::

## 2PC：先投票，再行动

一个协调者，多个参与者。三种结局都看一遍，尤其是最后一种。

@demo tpc

| 缺点 | 说明 |
|---|---|
| **同步阻塞** | 从准备到提交，参与者一直持有数据库锁 |
| **单点故障** | 协调者在关键时刻宕机，所有参与者进退两难 |
| **可能不一致** | 提交指令只有一部分人收到时，其他人没有提交 |

- 数据库的 **XA 协议**就是 2PC 的标准实现，MySQL 支持 {XA PREPARE}。
- **3PC** 增加了预询问阶段和参与者超时机制：等不到指令就默认提交，减少了阻塞；但网络分区时==仍可能不一致==，工程上很少用。
- 分布式数据库（Spanner、TiDB）内部用的还是 2PC，但数据和事务的提交状态都存在 Raft / Paxos 多副本上，==协调者宕机后，别人能查到结果并接着完成==，单点问题就解决了。

## TCC：把资源先冻结起来

不依赖数据库锁，由业务自己实现三个接口：

| 阶段 | 做什么 | 以库存为例 |
|---|---|---|
| **Try** | 检查并预留资源 | 可用 10 → 9，冻结 0 → 1 |
| **Confirm** | 真正使用预留的资源 | 冻结 1 → 0 |
| **Cancel** | 释放预留的资源 | 冻结 1 → 0，可用 9 → 10 |

@demo tcc

Confirm 和 Cancel ==必须保证最终成功==，失败就一直重试，所以它们必须幂等。

:::key 三个坑，一张表解决
建一张事务记录表，以「全局事务 ID + 分支 ID」为主键，记录当前状态：

- **幂等**：执行前查状态，已经是「已确认」就直接返回成功。
- **空回滚**：Cancel 到来时没有 Try 的记录，说明 Try 没执行过，==插入一条「已取消」==，直接返回成功，不能真的去加库存。
- **悬挂**：迟到的 Try 发现已经有「已取消」的记录，就拒绝执行。
:::

## Saga：做了再说，不行就撤销

把长流程拆成一串本地事务，每一步都立即提交。某一步失败时，==倒序执行前面每一步的补偿操作==。

@demo saga

- **没有隔离性**：每一步提交后别人就能看见。比如先给商家加钱，后来失败要撤回，商家可能已经把钱花掉了。
- 对策是调整顺序，==先做容易撤销的，后做不能撤销的==：先扣用户的钱，最后才给商家加钱；发短信、发货放在最后。
- 两种实现：**编排式**由一个中心流程引擎控制，清晰但有中心；**协同式**由各服务监听事件自己接力，松耦合但流程分散，难排查。

## 本地消息表与事务消息：最常用的方案

不要求立刻一致时，核心问题变成：==怎么保证「业务做了」和「消息发了」同时成立==。

先写库再发消息，中间宕机消息就丢了；先发消息再写库，写库失败消息又收不回来。

@demo outbox

| | 本地消息表 | RocketMQ 事务消息 |
|---|---|---|
| 原理 | 消息和业务数据写在**同一个本地事务**里，再由后台任务发送 | 先发一条看不见的**半消息**，本地事务成功后再让它可见 |
| 优点 | 任何 MQ 都能用，不依赖特殊功能 | 不用建表，不用轮询 |
| 缺点 | 占用业务库，要写轮询任务 | 只有特定 MQ 支持；要实现回查接口 |

消费端失败了怎么办？==一直重试直到成功==，多次失败进死信队列由人工处理。所以下游的操作必须是「一定能成功」的，像扣余额这种可能不足的，要放在前面同步检查。

## 几种方案对比

| | 一致性 | 隔离性 | 性能 | 业务侵入 | 适合 |
|---|---|---|---|---|---|
| **2PC / XA** | 强 | 有 | 差 | 低 | 内部系统，并发低 |
| **TCC** | 最终（很快） | 靠冻结实现 | 好 | ==很高== | 资金、库存等核心业务 |
| **Saga** | 最终 | 无 | 好 | 中 | 长流程，对接外部系统 |
| **消息方案** | 最终（较慢） | 无 | 最好 | 低到中 | 发积分、发通知、更新搜索索引 |
| **最大努力通知** | 弱 | 无 | 好 | 低 | 支付结果回调商户 |

:::deep Seata 的 AT 模式
让你像写本地事务一样写分布式事务。一阶段：执行业务 SQL 时自动记录修改前后的数据到 {undo_log}，和业务一起==直接提交==，释放本地锁。二阶段：成功就异步删除 {undo_log}；失败就根据它自动生成反向 SQL 恢复数据。

代价：为了防止别人在此期间修改同一行，需要一把**全局锁**，热点数据并发会受限；默认的全局隔离级别相当于读未提交。
:::

## 幂等：所有方案的地基

网络会超时，超时就要重试，重试就会重复。点一下支付，客户端因为网络不好连发三次，看不同防护的效果。

@demo idem

| 方案 | 做法 | 适合 |
|---|---|---|
| **唯一索引** | 用业务唯一号（支付单号）插入流水表，冲突就说明处理过 | 插入类操作，==首选== |
| **状态机** | {UPDATE … WHERE status = '待支付'}，影响 0 行说明已处理 | 有状态流转的业务 |
| **乐观锁** | 带版本号更新 | 并发修改同一条数据 |
| **Token** | 进入页面时领取，提交时用原子操作删除，删到了才执行 | 防止表单重复提交 |
| **Redis 去重** | {SET 请求号 NX EX} | 高并发、允许极小概率重复 |

:::tip 幂等号应该由谁生成
由==调用方==生成，而且重试时必须用同一个号。如果由服务端生成，每次请求都是新的号，就失去意义了。支付类 API（如 Stripe）用请求头 {Idempotency-Key} 传递，服务端把第一次的结果保存下来，重复请求直接返回同样的结果。
:::
`,
    myths: [
      { s: '2PC 能保证绝对的一致性，不会出现数据不一致。', v: false, w: '第二阶段如果协调者只把提交指令发给了一部分参与者就宕机，或者参与者收到后失败，就会出现部分提交。需要协调者恢复后继续重试，期间数据不一致。' },
      { s: 'Saga 模式的补偿就是数据库回滚。', v: false, w: '每一步都已经提交了，无法回滚。补偿是==一次新的反向业务操作==，比如「退款」。中间状态别人已经看见过了。' },
      { s: '先写数据库，成功后再发送 MQ 消息，就能保证两者一致。', v: false, w: '写库成功后、发送前进程可能宕机，消息就丢了。需要本地消息表或事务消息。把发消息放进数据库事务里也不行：消息发出去了，事务却可能提交失败。' },
      { s: '查询接口天然幂等，DELETE 也是幂等的。', v: true, w: '重复删除同一个资源，结果都是它不存在，所以是幂等的（即使第二次返回 404）。幂等说的是对系统状态的影响，而不是返回值。' },
    ],
    qa: [
      { lv: 3, q: '分布式事务有哪些方案？你们用的哪种？', a: '2PC/XA、TCC、Saga、本地消息表、事务消息、最大努力通知。\n\n回答时结合业务：\n- 下单后加积分、发优惠券：消息方案，允许几秒延迟\n- 支付扣款：TCC 或单独的账务系统，要求高\n- 对接第三方：Saga 或最大努力通知加对账\n\n一定要补一句：==优先通过合理划分服务边界来避免分布式事务==。', f: [
        { q: '本地消息表和事务消息怎么选？', a: '已经用 RocketMQ 就用事务消息，省去建表和轮询。用 Kafka 或 RabbitMQ，或者以后可能换 MQ，就用本地消息表。也可以订阅 binlog 来代替轮询，延迟更低，对业务库压力也小。' },
        { q: '消费方一直失败怎么办？', a: '按递增间隔重试；超过次数进入死信队列并报警；人工修复后重新投递。同时要有**定时对账**，比较上下游数据，发现差异自动补单。对账是最后一道保障。' },
      ] },
      { lv: 3, q: '2PC 的过程和缺点？', a: '**准备阶段**：协调者询问，参与者执行事务但不提交，记录日志并锁定资源，回复是否可以。\n**提交阶段**：全部同意就发提交，有一个反对或超时就发回滚。\n\n缺点：同步阻塞、协调者单点、网络分区时可能部分提交、任何一个参与者失败都导致全体回滚。', f: [
        { q: '参与者回复了「可以」之后，能自己决定回滚吗？', a: '**不能**。它已经做出承诺，协调者可能已经通知其他人提交了。只能一直等待，这正是 2PC 阻塞的根源。' },
        { q: 'MySQL 内部也有两阶段提交，是一回事吗？', a: '思想相同，范围不同。MySQL 内部是让 redo log 和 binlog 这两份日志保持一致，都在同一台机器里，见 [日志一章](#mysql-log)。' },
      ] },
      { lv: 3, q: 'TCC 的空回滚和悬挂是什么？', a: '- **空回滚**：Try 因网络问题没到达，协调者超时后直接调用 Cancel。此时没有冻结过资源，Cancel 必须识别出来并返回成功\n- **悬挂**：Cancel 执行完后，迟到的 Try 才到，冻结的资源再也没人释放\n\n用事务记录表解决：Cancel 先插入记录，Try 执行前检查有没有取消记录。', f: [
        { q: 'TCC 和 2PC 有什么区别？', a: '2PC 是**数据库层面**的，准备阶段持有数据库锁直到结束；TCC 是**业务层面**的，每个阶段都是独立提交的本地事务，不长期占用数据库锁，用「冻结」字段达到隔离的效果。' },
      ] },
      { lv: 3, q: '如何保证接口的幂等性？', a: '1. 让调用方生成唯一请求号，重试时不变\n2. 服务端用**唯一索引**插入流水，冲突则返回上次的结果\n3. 有状态的用**状态机**条件更新\n4. 前端按钮置灰只能减少重复，不能作为保证', f: [
        { q: '先查询是否存在，不存在再插入，可以吗？', a: '并发时不行。两个请求同时查到不存在，都会去插入。必须依赖==数据库唯一约束==或原子操作，查询只能作为提前返回的优化。' },
        { q: '第一个请求还在处理中，第二个到了，该返回什么？', a: '不能返回成功，也不该重复执行。返回「处理中」（如 409），让客户端稍后查询结果。所以流水表要有状态：处理中、成功、失败。' },
        { q: '哪些 HTTP 方法是幂等的？', a: 'GET、HEAD、PUT、DELETE、OPTIONS 是幂等的；POST 和 PATCH 不保证。所以网关和客户端默认不会自动重试 POST。' },
      ] },
      { lv: 2, q: 'Saga 如何处理没有隔离性的问题？', a: '- **调整顺序**：先扣款后加款，不可撤销的放最后\n- **语义锁**：给数据加上「处理中」状态，其他流程看到就等待或拒绝\n- **重新读取校验**：执行前再确认数据没有被改过\n- 补偿失败要持续重试并告警，不能放弃', f: [] },
    ],
    refs: [['Sagas 论文（1987）', 'https://www.cs.cornell.edu/andru/cs711/2002fa/reading/sagas.pdf'], ['Seata 文档', 'https://seata.apache.org/zh-cn/docs/overview/what-is-seata/'], ['RocketMQ 事务消息', 'https://rocketmq.apache.org/zh/docs/featureBehavior/04transactionmessage/'], ['Pattern: Transactional outbox', 'https://microservices.io/patterns/data/transactional-outbox.html'], ['Stripe：Idempotent requests', 'https://docs.stripe.com/api/idempotent_requests']],
  });

  const endBar = s => (s.end = (t, tone) => { const n = s.text(460, s.h - 18, t, { size: 16.5, weight: 700, tone, cls: 'halo' }); if (!s.instant) n.pop(); });

  /* ---------- 2PC ---------- */
  CS.demo('tpc', {
    title: '两阶段提交', size: o => [920, { ok: 366, no: 332, die: 340 }[o.m]],
    options: [{ key: 'm', label: '结局', choices: [['ok', '全部同意'], ['no', '有人反对'], ['die', '协调者宕机']] }],
    intro: '协调者负责问话和下命令，两个数据库是参与者。',
    setup(s) { s.d.q = s.seq([{ id: 'c', x: 460, label: '协调者', side: 1, tone: 'purple', w: 92 }, { id: 'a', x: 170, label: '订单库', side: -1, tone: 'blue', w: 88 }, { id: 'b', x: 750, label: '库存库', side: 1, tone: 'orange', w: 88 }], { slope: 14, gap: 0 }); endBar(s);
      s.both = async (la, lb, o1 = {}, o2 = {}) => { const q = s.d.q, y = q.y; await Promise.all([q.msg('c', 'a', la, { tone: 'purple', gap: 0, ...o1 }), q.msg('c', 'b', lb, { tone: 'purple', y, ...o2 })]); await q.adv(16); }; s.back2 = async (la, lb, ta, tb) => { const q = s.d.q, y = q.y; await Promise.all([q.msg('a', 'c', la, { tone: ta, gap: 0 }), q.msg('b', 'c', lb, { tone: tb, y })]); await q.adv(24); }; },
    steps: o => {
      const ask = { t: '准备阶段：能提交吗', d: '协调者把要做的事发给所有参与者。', async run(s) { s.d.q.divider('第一阶段：准备'); await s.d.q.adv(18); await s.both('准备：创建订单', '准备：库存 −1'); } };
      const vote = no => ({ t: no ? '库存库说不行' : '两边都执行了，但不提交', d: no ? '库存不足，投反对票。订单库已经执行完、锁住了数据，在等结果。' : '写好日志，==锁住相关的行==，回复「可以」。从这一刻起就不能反悔了，只能等协调者的命令。', async run(s) { const q = s.d.q; q.state('a', '持有锁', 'yellow'); q.state('b', no ? '库存不足' : '持有锁', no ? 'red' : 'yellow'); await q.adv(30); await s.back2('可以', no ? '不行' : '可以', 'green', no ? 'red' : 'green'); } });
      if (o.m === 'ok') return [ask, vote(false),
        { t: '提交阶段：全体提交', d: '协调者先把决定写进自己的日志，再通知所有人。==决定一旦写下，就必须执行到底==，谁没收到就一直重发。', async run(s) { s.d.q.divider('第二阶段：提交'); await s.d.q.adv(18); await s.both('提交', '提交'); } },
        { t: '提交完成，释放锁', d: '注意锁的持有时间：==跨越了两轮网络往返==。并发高的时候，别的事务都在排队。', async run(s) { const q = s.d.q; q.state('a', '已提交', 'green'); q.state('b', '已提交', 'green'); await q.adv(30); await s.back2('完成', '完成', 'green', 'green'); s.end('全部成功', 'green'); } }];
      if (o.m === 'no') return [ask, vote(true), { t: '只要有一个反对，就全体回滚', d: '超时没有回复也按反对处理。', async run(s) { s.d.q.divider('第二阶段：回滚'); await s.d.q.adv(18); await s.both('回滚', '回滚'); const q = s.d.q; q.state('a', '已回滚', 'gray'); q.state('b', '已回滚', 'gray'); await q.adv(34); s.end('谁都没有改，数据一致', 'green'); } }];
      return [ask, vote(false), { t: '就在这时，协调者宕机', d: '两个参与者都投了赞成票，==它们不知道对方投了什么，也不知道最终决定==。', async run(s) { const q = s.d.q; q.state('c', '宕机', 'red'); await q.adv(40); } },
        { t: '进退两难', d: '提交？万一另一个人反对了呢。回滚？万一别人已经提交了呢。只能==一直锁着数据等协调者恢复==，期间所有访问这些行的请求都被卡住。这就是 2PC 的致命缺点。', async run(s) { const q = s.d.q; q.note('a', '不能提交\n也不能回滚', { tone: 'red', side: 1 }); q.note('b', '不能提交\n也不能回滚', { tone: 'red', side: -1 }); await q.adv(50); s.end('锁一直不释放，业务全部卡住', 'red'); } }];
    },
  });

  /* ---------- TCC ---------- */
  CS.demo('tcc', {
    title: 'TCC：先冻结，再确认或取消', size: o => [920, { ok: 332, no: 332, sus: 370 }[o.m]],
    options: [{ key: 'm', label: '情况', choices: [['ok', '都成功'], ['no', '余额不足'], ['sus', '空回滚与悬挂']] }],
    intro: '泳道旁的标签是「可用 / 冻结」的数量。',
    setup(s) { const q = (s.d.q = s.seq([{ id: 'k', x: 170, label: '库存服务', side: -1, tone: 'blue', w: 96 }, { id: 'c', x: 460, label: '订单服务（发起）', side: 1, tone: 'purple', w: 144 }, { id: 'm', x: 750, label: '余额服务', side: 1, tone: 'orange', w: 96 }], { slope: 14, gap: 0 })); q.state('k', '10 / 0', 'gray'); q.state('m', '500 / 0', 'gray'); q.y += 26; endBar(s);
      s.pair = async (la, lb, ta = 'purple', tb = 'purple', o2 = {}) => { const y = q.y; await Promise.all([q.msg('c', 'k', la, { tone: ta, gap: 0 }), q.msg('c', 'm', lb, { tone: tb, y, ...o2 })]); await q.adv(14); }; },
    steps: o => {
      if (o.m === 'ok') return [
        { t: 'Try：检查并冻结资源', d: '库存从可用挪到冻结，余额同理。==每个 Try 都是一个已经提交的本地事务==，不占数据库锁。', async run(s) { const q = s.d.q; await s.pair('Try：冻结 1 件', 'Try：冻结 100 元'); q.state('k', '9 / 1', 'yellow'); q.state('m', '400 / 100', 'yellow'); await q.adv(36); } },
        { t: '所有 Try 都成功', d: '资源都已经预留好，后面理论上一定能成功。别的用户只能用「可用」部分，==互不影响==。', async run(s) { const q = s.d.q, y = q.y; await Promise.all([q.msg('k', 'c', '成功', { tone: 'green', gap: 0 }), q.msg('m', 'c', '成功', { tone: 'green', y })]); await q.adv(26); } },
        { t: 'Confirm：真正扣掉冻结的部分', d: '如果 Confirm 失败或超时，就一直重试，所以它必须幂等。', async run(s) { const q = s.d.q; await s.pair('Confirm', 'Confirm', 'green', 'green'); q.state('k', '9 / 0', 'green'); q.state('m', '400 / 0', 'green'); await q.adv(40); s.end('下单成功', 'green'); } },
      ];
      if (o.m === 'no') return [
        { t: 'Try：库存冻结成功，余额不足', d: '用户只有 500 元，商品要 600 元。', async run(s) { const q = s.d.q; await s.pair('Try：冻结 1 件', 'Try：冻结 600 元'); q.state('k', '9 / 1', 'yellow'); q.state('m', '500 / 0', 'red'); await q.adv(36); const y = q.y; await Promise.all([q.msg('k', 'c', '成功', { tone: 'green', gap: 0 }), q.msg('m', 'c', '余额不足', { tone: 'red', y })]); await q.adv(26); } },
        { t: 'Cancel：释放已经冻结的', d: '把冻结的 1 件还给可用。', async run(s) { const q = s.d.q; await s.pair('Cancel', 'Cancel', 'red', 'red'); q.state('k', '10 / 0', 'green'); q.state('m', '500 / 0', 'gray'); await q.adv(40); s.end('回到最初状态', 'green'); } },
      ];
      return [
        { t: '余额服务的 Try 在网络上堵住了', d: '库存冻结成功，但发往余额服务的请求迟迟没有到达。', async run(s) { const q = s.d.q; const y = q.y; s.d.late = s.packet(600, y + 8, 'Try（堵车）', { tone: 'yellow' }); await q.msg('c', 'k', 'Try：冻结 1 件', { tone: 'purple', gap: 0 }); q.state('k', '9 / 1', 'yellow'); await q.adv(40); } },
        { t: '等待超时，协调者决定全部取消', d: 'Cancel 反而先到了余额服务。这里从没冻结过钱，==如果直接「释放 100 元」，用户就凭空多了 100 元==。', async run(s) { const q = s.d.q; await s.pair('Cancel', 'Cancel', 'red', 'red'); q.state('k', '10 / 0', 'green'); await q.adv(8); } },
        { t: '空回滚：查不到 Try 的记录', d: '余额服务查事务记录表，没有这个事务的 Try。于是插入一条「已取消」，什么也不做，返回成功。', async run(s) { const q = s.d.q; q.note('m', '事务 T1：已取消', { tone: 'green', side: -1, dy: 14 }); await q.adv(54); } },
        { t: '堵车的 Try 终于到了', d: '如果照常冻结 100 元，==之后再也不会有 Confirm 或 Cancel 来处理它==，这笔钱永远冻结，这叫悬挂。', async run(s) { const q = s.d.q; s.d.late.remove(); await q.msg('c', 'm', 'Try（迟到）', { tone: 'yellow', gap: 14 }); } },
        { t: '发现已经取消过，拒绝执行', d: '因为空回滚时留下了记录，迟到的 Try 一查就知道自己来晚了。==一张事务记录表，同时解决幂等、空回滚和悬挂==。', async run(s) { const q = s.d.q; await q.msg('m', 'c', '拒绝：T1 已取消', { tone: 'red', gap: 10 }); await q.adv(14); s.end('余额仍是 500 / 0，没有悬挂', 'green'); } },
      ];
    },
  });

  /* ---------- Saga ---------- */
  CS.demo('saga', {
    title: '订一次旅行', size: [920, 380],
    options: [{ key: 'm', label: '结果', choices: [['no', '第 4 步失败'], ['ok', '全部成功']], value: 'no' }],
    intro: '上排是正向操作，下排是对应的补偿操作。',
    setup(s) { s.d.t = ['扣款 3000 元', '订机票', '订酒店', '租车'].map((t, i) => s.box(130 + i * 220, 96, 160, 60, { label: t, sub: '本地事务 T' + (i + 1), tone: 'gray', size: 16, subMono: false })); s.d.c = ['退款 3000 元', '退机票', '退酒店'].map((t, i) => s.box(130 + i * 220, 262, 160, 60, { label: t, sub: '补偿 C' + (i + 1), tone: 'gray', dash: true, size: 16, subMono: false })); s.d.c.forEach(c => c.dim(0.45)); s.d.t.slice(1).forEach((b, i) => s.link(s.d.t[i], b, { tone: 'gray' })); endBar(s); },
    steps: o => {
      const go = (i, d) => ({ t: ['先扣款', '订机票', '订酒店', '租车'][i], d, async run(s) { s.d.t[i].tone('green'); if (!s.instant) await s.d.t[i].pulse(1); s.d.t[i].sub('已提交'); } });
      const a = [go(0, '每一步都是独立的本地事务，==执行完立刻提交，不持有任何锁==。先做容易撤销的操作。'), go(1, '调用航空公司接口，出票成功。'), go(2, '酒店也订好了。')];
      return o.m === 'ok' ? a.concat([{ t: '租车成功，流程结束', d: '补偿操作一个都没用上。大多数时候都是这样，所以 Saga 的平均性能很好。', async run(s) { s.d.t[3].tone('green').sub('已提交'); s.end('全部完成', 'green'); await s.wait(200); } }]) : a.concat([
        { t: '租车失败，没有车了', d: '前三步都已经提交，==数据库没法回滚==，只能逐个撤销。', async run(s) { s.d.t[3].tone('red').sub('失败'); if (!s.instant) await s.d.t[3].shake(); } },
        { t: '倒序补偿：退酒店，退机票，退款', d: '从最近完成的一步开始往回走。每个补偿都要==能重复执行，并且一直重试到成功==。', async run(s) { for (const i of [2, 1, 0]) { await s.arrow(i === 2 ? s.d.t[3] : s.d.c[i + 1], s.d.c[i], { tone: 'orange', ms: 420 }); s.d.c[i].dim(1); s.d.c[i].tone('orange').sub('已补偿'); s.d.t[i].tone('gray').sub('已撤销'); await s.wait(260); } } },
        { t: '业务上回到了起点，但痕迹还在', d: '银行流水里会有一笔扣款和一笔退款；在这几秒里，别人==看到过「酒店少了一间房」==。这就是没有隔离性。有些操作无法补偿，比如已经发出去的短信，所以要放在最后一步。', async run(s) { s.end('补偿不是回滚，而是新的反向操作', 'yellow'); await s.wait(200); } },
      ]);
    },
  });

  /* ---------- 可靠消息 ---------- */
  CS.demo('outbox', {
    title: '业务和消息，怎么绑在一起', size: o => [920, { bad: 226, tab: 388, half: 402 }[o.m]],
    options: [{ key: 'm', label: '做法', choices: [['bad', '写完库直接发'], ['tab', '本地消息表'], ['half', '事务消息']] }],
    intro: '下单成功后，要通知积分服务加分。',
    setup(s, o) { const L = [{ id: 'd', x: 120, label: '订单库', side: -1, tone: 'blue', w: 86 }, { id: 'o', x: 350, label: '订单服务', side: -1, tone: 'purple', w: 96 }, { id: 'q', x: 590, label: 'MQ', side: 1, tone: 'yellow', w: 70 }, { id: 'p', x: 810, label: '积分服务', side: 1, tone: 'green', w: 96 }]; s.d.q = s.seq(L, { slope: 10, gap: 18 }); endBar(s); },
    steps: o => ({
      bad: [
        { t: '先提交订单，再发消息', d: '看上去顺理成章。', async run(s) { const q = s.d.q; await q.msg('o', 'd', 'INSERT 订单', { tone: 'blue' }); q.state('d', '已下单', 'green'); await q.adv(24); } },
        { t: '两步之间宕机', d: '订单在，消息没发出去，==用户永远拿不到积分==，而且没有任何报错。', async run(s) { const q = s.d.q; q.state('o', '宕机', 'red'); await q.adv(40); s.end('订单有了，积分没加', 'red'); } },
        { t: '那先发消息再写库呢', d: '消息发出去后写库失败，积分加了订单却没有，==消息已经收不回来==。把发消息写进数据库事务里也一样：发送成功后，事务仍可能提交失败。', async run(s) { await s.wait(200); } },
      ],
      tab: [
        { t: '订单和消息，写进同一个本地事务', d: '在订单库里建一张消息表。==两条插入要么都成功，要么都失败==，由数据库保证。', async run(s) { const q = s.d.q; await q.msg('o', 'd', '订单 + 待发消息', { tone: 'blue', pk: '一个事务' }); q.state('d', '消息：待发送', 'yellow'); await q.adv(30); } },
        { t: '即使此刻宕机也不怕', d: '消息安稳地躺在表里。', async run(s) { const q = s.d.q; q.state('o', '宕机', 'red'); await q.adv(36); q.state('o', '重启', 'gray'); await q.adv(14); } },
        { t: '后台任务扫描待发送的消息', d: '定时轮询，或者监听 binlog（延迟更低）。', async run(s) { const q = s.d.q; await q.msg('d', 'o', '待发送：1 条', { tone: 'yellow' }); await q.msg('o', 'q', '下单成功', { tone: 'purple' }); } },
        { t: '发送成功后，标记为已发送', d: '如果发出去了但标记失败，下次会==再发一次==。所以消费方会收到重复的消息，必须幂等。', async run(s) { const q = s.d.q; await q.msg('o', 'd', 'UPDATE 已发送', { tone: 'blue' }); q.state('d', '消息：已发送', 'green'); await q.adv(8); } },
        { t: '积分服务消费，失败就重试', d: '直到成功。整个过程不会丢消息，几百毫秒到几秒后达到一致。', async run(s) { const q = s.d.q; await q.msg('q', 'p', '下单成功', { tone: 'green' }); q.state('p', '+100 分', 'green'); await q.adv(26); s.end('最终一致', 'green'); } },
      ],
      half: [
        { t: '先发一条「半消息」', d: '消息已经存到 MQ，但==消费者看不见==。如果这一步就失败，直接放弃下单，什么都没发生。', async run(s) { const q = s.d.q; await q.msg('o', 'q', '半消息', { tone: 'yellow' }); q.state('q', '不可见', 'gray'); await q.adv(26); } },
        { t: '执行本地事务', d: '创建订单。', async run(s) { const q = s.d.q; await q.msg('o', 'd', 'INSERT 订单', { tone: 'blue' }); q.state('d', '已下单', 'green'); await q.adv(20); } },
        { t: '通知 MQ 提交，但这一步丢了', d: '服务宕机或网络中断，MQ 迟迟等不到结果。', async run(s) { const q = s.d.q; await q.msg('o', 'q', '提交', { tone: 'red', lost: 0.55, gap: 24 }); } },
        { t: 'MQ 主动回查', d: '过一段时间没有结论，MQ 反过来问订单服务：==这笔订单到底成功了没有==？订单服务查数据库后回答。', async run(s) { const q = s.d.q; await q.msg('q', 'o', '成功了吗？', { tone: 'yellow' }); await q.msg('o', 'q', '成功，提交', { tone: 'green' }); q.state('q', '可见', 'green'); await q.adv(22); } },
        { t: '消息变为可见，正常投递', d: '如果回答失败，半消息就被删除，消费者从头到尾都不会知道。', async run(s) { const q = s.d.q; await q.msg('q', 'p', '下单成功', { tone: 'green' }); q.state('p', '+100 分', 'green'); await q.adv(26); s.end('最终一致', 'green'); } },
      ],
    }[o.m]),
  });

  /* ---------- 幂等 ---------- */
  CS.demo('idem', {
    type: 'sim', title: '点一次支付，请求却来了三次', size: [920, 400],
    stats: [{ key: 'bal', label: '账户余额', tone: 'green' }, { key: 'req', label: '收到请求', tone: 'blue' }, { key: 'exe', label: '真正扣款', tone: 'orange' }, { key: 'wr', label: '多扣了', tone: 'red' }],
    controls: [{ type: 'seg', key: 'm', label: '防护', choices: [['no', '没有'], ['uk', '唯一索引'], ['st', '状态机'], ['tk', 'Token']], value: 'no', reset: true }, { type: 'button', label: '支付 100 元', tone: 'blue', act: (s, v) => { const d = s.d; if (d.ord >= 4) return; const o = ++d.ord; for (let i = 0; i < 3; i++) s.wait(i * 420).then(() => { if (d === s.d) d.fire(o, i); }); } }],
    intro: '',
    init(s, v, api) {
      const d = (s.d = { bal: 1000, req: 0, exe: 0, ord: 0, done: {} }); s.n.u = s.host(80, 110, 'phone', { label: '客户端', sub: '网络不好', tone: 'blue', k: 1.2 }); s.n.s = s.host(330, 110, 'service', { label: '支付服务', tone: 'purple', k: 1.2 }); s.n.d = s.host(570, 110, 'db', { label: '数据库', sub: '余额 1000', tone: 'orange', k: 1.25 }); s.link(s.n.u, s.n.s, { dash: true }); s.link(s.n.s, s.n.d, { dash: true });
      d.tb = s.table(24, 196, { cols: [{ w: 90, t: '请求' }, { w: 560, t: '执行', mono: 1 }, { w: 222, t: '结果' }], rows: [], min: 6, rh: 26 }); s.text(700, 92, { no: '每次请求都直接扣款', uk: '先用支付单号插入流水表', st: '只有「待支付」才能扣款', tk: '提交前领取一次性 Token' }[v.m], { size: 14.5, weight: 700, anchor: 'start' });
      d.fire = async (o, i) => {
        await s.fly(s.n.u, s.n.s, { label: '订单 ' + o + (i ? '（重试 ' + i + '）' : ''), tone: i ? 'yellow' : 'blue', ms: 620, ease: CS.EASE.lin }); if (d !== s.d) return; d.req++; const first = !d.done[o]; d.done[o] = 1; const pay = v.m === 'no' || first; const sql = { no: 'UPDATE 账户 SET 余额 = 余额 - 100', uk: "INSERT INTO 流水(支付单号) VALUES('P" + o + "')", st: "UPDATE 订单 SET 状态='已支付' WHERE id=" + o + " AND 状态='待支付'", tk: 'DEL token:' + o }[v.m];
        await s.fly(s.n.s, s.n.d, { label: v.m === 'tk' ? 'DEL' : v.m === 'uk' ? 'INSERT' : 'UPDATE', tone: pay ? 'orange' : 'gray', ms: 460, ease: CS.EASE.lin }); if (d !== s.d) return; if (pay) { d.bal -= 100; d.exe++; s.n.d.sub('余额 ' + d.bal); }
        const bad = v.m === 'no' && !first, res = v.m === 'no' ? '扣款 100' : first ? { uk: '插入成功，扣款', st: '影响 1 行，扣款', tk: '返回 1，扣款' }[v.m] : { uk: '唯一键冲突，返回原结果', st: '影响 0 行，已处理过', tk: '返回 0，重复提交' }[v.m]; if (d.tb.rows.length >= 6) d.tb.del(d.tb.rows[0]); d.tb.add(['订单 ' + o + (i ? ' 重试' : ''), sql, res], { tone: bad ? 'red' : pay ? 'green' : 'gray' }); s.fly(s.n.s, s.n.u, { label: 'OK', tone: 'green', ms: 500, lost: i < 2 ? 0.5 : 0 }); if (i === 2) api.log(v.m === 'no' ? '用户只点了一次，却被扣了 ' + 300 + ' 元。每次响应都在半路丢了，客户端以为失败，自动重试。' : { uk: '后两次插入因为==支付单号重复==而失败，直接返回第一次的结果。扣款和插入流水要放在同一个事务里。', st: '第一次把状态改成「已支付」，后两次==条件不满足，影响 0 行==。一条 SQL 同时完成判断和修改，没有并发漏洞。', tk: '{DEL} 是原子的，==只有一个请求能删除成功==。注意：先删 Token 再执行业务，如果业务失败，需要重新领取。' }[v.m]);
      };
      api.log('点「支付 100 元」。响应总在半路丢失，客户端会自动重试两次。');
    },
    tick(s, dt, v, api) { const d = s.d, wr = (d.exe - Object.keys(d.done).length) * 100; api.stat('bal', d.bal); api.stat('req', d.req); api.stat('exe', d.exe + ' 次'); api.stat('wr', wr ? wr + ' 元' : '0'); },
  });
})();
