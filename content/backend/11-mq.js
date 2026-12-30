(() => {
  const CS = window.CS, { el, inline, esc } = CS;

  CS.chapter({
    id: 'mq', line: 'B', no: 11, freq: 3,
    name: '消息队列与 Kafka', short: '消息队列', en: 'Message Queue & Kafka', kw: 'Kafka RocketMQ RabbitMQ 解耦 异步 削峰 分区 partition offset 消费组 consumer group rebalance ISR HW LEO acks 消息丢失 重复消费 顺序消息 消息积压 死信队列 延迟队列 零拷贝 顺序写 KRaft exactly once',
    sum: '削峰看得见，分区怎么分，领导者挂了消息丢不丢。',
    lead: '消息队列在两个系统之间放一个缓冲：发的人放下就走，收的人按自己的节奏处理。好处是**解耦、异步、削峰**，代价是==多了一个会出故障的组件，还带来了丢失、重复、乱序、积压四个新问题==。面试基本就围着这四个问题转。',
    tldr: [
      '三大作用：**解耦**（加下游不用改上游）、**异步**（缩短响应）、**削峰**（下游按能力消费）。',
      'Topic 分成多个 **Partition**，==一个分区同一时刻只能被组内一个消费者消费==，所以消费者多于分区就会闲着。',
      '只保证**分区内有序**。要让同一订单有序，就用订单号当 key，落到同一个分区。',
      '{acks=all} + {min.insync.replicas=2} + 3 副本，是「不丢消息」的标准组合。',
      '消费者只能读到 **HW**（高水位）之前的消息，也就是所有 ISR 副本都已同步的部分。',
      '先处理后提交 offset = **至少一次**，可能重复，所以==消费端必须幂等==。',
      '快的原因：顺序写磁盘、页缓存、零拷贝、批量加压缩、分区并行。',
      '积压先看是突发还是消费变慢；临时扩容的上限是**分区数**。',
    ],
    body: String.raw`
## 为什么要用消息队列

先感受一下「削峰」。左边是用户请求，右边的数据库每秒只能处理固定数量。按「来一波秒杀」，分别看有没有队列的区别。

@demo mq-peak

| 作用 | 没有队列 | 有队列 |
|---|---|---|
| **解耦** | 订单服务要逐个调用库存、积分、短信；加一个下游就要改代码 | 只发一条「订单已创建」，谁关心谁订阅 |
| **异步** | 响应时间是所有步骤之和 | 核心步骤完成就返回，其余后台处理 |
| **削峰** | 峰值流量直接打到数据库 | 队列先存着，下游匀速消费 |

:::warn 引入之前先想清楚代价
系统可用性多依赖一个组件；调用方==不能立刻知道处理结果==；要处理丢失、重复、乱序；排查问题时链路变长。内部两个服务简单同步调用就能解决的，不要为了用而用。
:::

## Kafka 怎么组织消息

**Topic** 是逻辑分类，真正存数据的是 **Partition**：一个只能追加的日志文件，每条消息有递增的编号 **offset**。消费者自己记住读到了哪里，消息读完==不会被删除==，到了保留时间（默认 7 天）才清理。

拖动消费者数量，注意看超过分区数以后会怎样。

@demo kafka-group

- 同一个消费组内是**分工**关系，一条消息只有一个人处理；不同消费组之间是**广播**关系，各读各的，互不影响。
- 有 key 时按 {murmur2(key) % 分区数} 选分区；没有 key 时用粘性分区，攒满一批再换分区。
- ==增加分区会改变 key 的落点==，增加前后同一个 key 的消息可能在不同分区，顺序就断了。

### 再均衡（Rebalance）

消费者加入、退出、超时，或者分区数变化，都会触发重新分配。经典协议里，全组要==先停下来放弃所有分区，再重新领取==，期间无法消费。

常见诱因：{poll()} 之间处理太久，超过 {max.poll.interval.ms}（默认 5 分钟），被当成已经死掉。对策是减小 {max.poll.records}、把处理放到线程池，或者用**增量协作式**分配（只移动必须移动的分区）。

:::tip 新版本的变化
Kafka 4.0 移除了 ZooKeeper，元数据由内置的 **KRaft**（基于 Raft）管理；同时新的消费组协议正式可用，由服务端协调，单个成员变化不再让全组停顿。需要在消费者端设置 {group.protocol=consumer} 才会启用。

另外，4.2 起**共享组**（Share Group）可用于生产：多个消费者能共同消费同一个分区、逐条确认，更像传统队列，==代价是不再保证顺序==。下面讨论的都是普通消费组。
:::

## 副本机制：领导者挂了，消息丢不丢

每个分区有多个副本，一个 **Leader** 负责读写，**Follower** 只负责从 Leader 拉取数据。跟得上的副本组成 **ISR** 集合。

三种 {acks} 的结局完全不同，切换着看：

@demo kafka-acks

| 术语 | 含义 |
|---|---|
| **LEO** | 每个副本日志末尾的下一个位置 |
| **HW** 高水位 | ISR 中最小的 LEO，==消费者只能读到它之前== |
| **ISR** | 与 Leader 保持同步的副本集合，超过 {replica.lag.time.max.ms}（默认 30 秒）没跟上就被踢出 |

:::why 为什么消费者不能读到最新的消息
如果消费者读到了还没同步的消息，这时 Leader 宕机，新 Leader 上没有这条，==同一个 offset 前后读到的内容就不一样了==。HW 保证读到的一定是不会消失的。
:::

:::warn acks=all 不等于「所有副本都写了」
它的含义是 **ISR 里的所有副本**。如果 ISR 只剩 Leader 自己，{acks=all} 就退化成 {acks=1}。所以必须配合 {min.insync.replicas=2}：同步副本少于 2 个时==直接拒绝写入==，宁可报错也不丢。
:::

## 消息丢失、重复与「恰好一次」

@demo offset-commit

### 三个环节分别怎么防丢

| 环节 | 丢失原因 | 对策 |
|---|---|---|
| 生产者 → Broker | 发送失败没有处理 | {acks=all}、重试、检查回调 |
| Broker | Leader 宕机时没同步 | 3 副本、{min.insync.replicas=2}、禁止落后副本当选 |
| Broker → 消费者 | 还没处理完就提交了 offset | 关闭自动提交，==处理成功后再提交== |

### 真的有「恰好一次」吗

- **生产端去重**：幂等生产者给每个分区的消息编号，Broker 发现重复编号就丢弃。3.0 起默认开启。
- **Kafka 内部**：从 Kafka 读、处理、再写回 Kafka，可以用**事务**把输出和 offset 提交绑在一起，做到恰好一次。
- **涉及外部系统**（写 MySQL、发短信）：Kafka 管不到，只能是==至少一次投递 + 消费端幂等==，效果上等同于恰好一次。幂等怎么做见 [分布式事务与幂等](#dtx)。

## Kafka 为什么这么快

先看它怎么从几十 GB 的日志里找到一条消息：

@demo seg-index

| 手段 | 作用 |
|---|---|
| **顺序写** | 只追加不修改，机械硬盘也能达到每秒几百 MB |
| **页缓存** | 读写都交给操作系统缓存，进程重启缓存还在，也没有 GC 负担 |
| **零拷贝** | {sendfile} 把文件直接送到网卡，见 [IO 模型](#io-models) |
| **批量 + 压缩** | 攒一批再发，整批压缩，网络往返和磁盘操作都大幅减少 |
| **分区并行** | 分区分布在不同机器上，读写同时进行 |

:::deep 零拷贝不是总能生效
如果消费者开启了 TLS，数据必须在用户态加密，就用不上 {sendfile}。另外，如果 Broker 需要转换消息格式或重新压缩，也会退回普通拷贝。生产环境里吞吐突然下降，这两点值得先查。
:::

## 三种常见的实战问题

### 顺序消息

全局有序只能用一个分区，吞吐量也就上不去。通常只需要==同一业务对象有序==：用订单号当 key，同一订单进同一分区，消费端对同一分区单线程处理。

如果消费端用了线程池，要按 key 把消息分到固定的内存队列，否则分区内的顺序在消费时又乱了。

### 消息积压

1. **先判断原因**：看消费组的 lag 曲线。突然升高是流量突发，缓慢上升多半是消费变慢（下游数据库慢、有异常反复重试）。
2. **修复消费逻辑**：批量写库、去掉不必要的远程调用。这往往比扩容有效。
3. **扩容**：增加消费者，最多到分区数。
4. **紧急情况**：新建一个分区数多 10 倍的临时 Topic，写一个只负责转发的消费者，再用大量消费者处理临时 Topic。

### 延迟消息和死信

- **延迟消息**：订单 30 分钟未支付自动取消。RocketMQ 原生支持；RabbitMQ 用消息过期加死信交换机，或延迟插件；Kafka 没有原生支持。
- **死信队列**：重试多次仍失败的消息放到单独的队列，==不阻塞后面的消息==，再报警由人工处理。

## 怎么选

| | Kafka | RocketMQ | RabbitMQ |
|---|---|---|---|
| 单机吞吐 | 百万级 | 十万级 | 万级 |
| 延迟 | 毫秒级 | 毫秒级 | 微秒到毫秒级 |
| 消费模式 | 拉 | 拉（长轮询） | 以推为主 |
| 消息回溯 | 支持 | 支持 | 经典队列不支持 |
| 特色 | 高吞吐、流处理生态 | 事务消息、延迟消息、消息查询 | 路由灵活、优先级队列 |
| 适合 | 日志、埋点、大数据管道 | 电商交易类业务 | 中小规模、复杂路由 |
`,
    myths: [
      { s: '增加消费者数量一定能提高消费速度。', v: false, w: '一个分区同一时刻只分配给组内一个消费者，==超过分区数的消费者完全闲置==。要继续提速，得增加分区，或在单个消费者内部用多线程。' },
      { s: '消息被消费之后就会从 Kafka 中删除。', v: false, w: 'Kafka 只移动消费组的 offset，消息按保留时间或大小清理。所以可以重置 offset 重新消费。RabbitMQ 的经典队列才是确认后删除。' },
      { s: '只要设置 acks=all，消息就不会丢失。', v: false, w: '如果 ISR 只剩 Leader 一个，等同于 acks=1。必须配合 {min.insync.replicas} 大于 1、副本数至少为 3，并且禁止不同步的副本当选 Leader。' },
      { s: 'Kafka 能保证同一个 Topic 的消息全局有序。', v: false, w: '只保证单个分区内有序。跨分区没有顺序保证。' },
    ],
    qa: [
      { lv: 3, q: '为什么使用消息队列？有什么缺点？', a: '**优点**：解耦、异步、削峰。最好结合自己的项目讲，比如下单后发消息，由积分、物流、通知各自订阅。\n\n**缺点**：\n- 系统可用性降低，多了一个依赖\n- 复杂度提高：重复消费、丢失、顺序、积压都要处理\n- 一致性变弱：上游返回成功时，下游可能还没处理', f: [
        { q: '你们怎么选型的？', a: '看业务：日志和数据管道选 Kafka，吞吐高、生态好；交易类选 RocketMQ，有事务消息和延迟消息；公司规模小、需要灵活路由选 RabbitMQ。还要考虑团队熟悉程度和运维成本。' },
      ] },
      { lv: 3, q: '如何保证消息不丢失？', a: '分三段说：\n- **生产者**：{acks=all}，开启重试和幂等，发送失败要有回调处理，关键业务用本地消息表兜底\n- **Broker**：副本数至少 3，{min.insync.replicas=2}，{unclean.leader.election.enable=false}\n- **消费者**：关闭自动提交，业务处理成功后再手动提交 offset', f: [
        { q: 'acks=all 性能会差很多吗？', a: '延迟会增加一次副本同步的时间，通常几毫秒；但吞吐量影响不大，因为是批量发送、并行同步。对可靠性要求高的场景值得。' },
        { q: 'Kafka 是异步刷盘的，机器断电不会丢吗？', a: '单台机器断电确实可能丢页缓存里的数据。Kafka 的思路是==靠多副本而不是靠刷盘==：只要不是所有副本同时断电，数据就还在其他机器上。所以副本要分布在不同机架。' },
        { q: '怎么发现消息丢了？', a: '给消息加连续编号，在消费端检查是否有缺口；或者上下游定期对账，按时间窗口比较数量和金额。' },
      ] },
      { lv: 3, q: '如何处理重复消费？', a: '重复不可避免，关键在于**幂等**：\n- 数据库唯一索引：用消息的业务 ID 插入去重表，和业务操作放在同一个事务里\n- 状态机：只有「待支付」才能变成「已支付」，重复执行影响 0 行\n- Redis {SETNX} 记录已处理的 ID，适合允许极小概率重复的场景', f: [
        { q: '什么情况下会重复？', a: '- 消费者处理完了，提交 offset 之前宕机\n- 处理时间过长触发再均衡，分区交给别人重新消费\n- 生产者发送成功但没收到确认，重新发送（幂等生产者可以避免这一种）' },
        { q: '用 Redis 记录已处理，先记录还是先处理？', a: '先记录：处理失败时消息会丢，因为重试时被认为已处理。先处理：处理完没来得及记录就宕机，还是会重复。所以==严格场景要把去重记录和业务数据放进同一个数据库事务==。' },
      ] },
      { lv: 3, q: 'Kafka 如何保证消息顺序？', a: '单分区内天然有序。把需要保证顺序的消息用同一个 key 发到同一分区，消费端单线程处理该分区，或者按 key 分发到固定的内存队列。', f: [
        { q: '生产者重试会导致乱序吗？', a: '会。第一批失败、第二批成功，然后第一批重试成功，顺序就反了。开启幂等生产者后，Broker 按序号检查，乱序的批次会被拒绝并重新按序发送，==在途请求不超过 5 个时仍能保证顺序==。' },
        { q: '某条消息一直处理失败怎么办？', a: '顺序场景下不能简单跳过。可以有限次重试，仍失败则把**这个 key 的后续消息**都转移到重试队列，按序处理，不影响其他 key。' },
      ] },
      { lv: 3, q: '消息大量积压怎么处理？', a: '先定位原因，再处理：\n1. 看 lag 是突增还是渐增，检查消费端有没有报错、下游是否变慢\n2. 优化消费逻辑：批量处理、并行化\n3. 扩容消费者到分区数\n4. 紧急时用临时 Topic 扩大分区并行度\n5. 允许丢弃的消息直接跳过，事后补偿', f: [
        { q: '扩容分区能立刻缓解积压吗？', a: '不能。==已经积压的消息仍在旧分区里==，新分区只接收新消息。所以才需要转发到临时 Topic 的办法。' },
      ] },
      { lv: 2, q: 'ISR、HW、LEO 分别是什么？', a: '- **ISR**：和 Leader 保持同步的副本集合\n- **LEO**：某个副本下一条要写入的位置\n- **HW**：ISR 中最小的 LEO，消费者可见的上限\n\nLeader 收到 Follower 的拉取请求，就知道它同步到哪里，据此推进 HW。', f: [
        { q: 'HW 机制有什么缺陷？', a: 'Follower 的 HW 更新比 Leader 晚一轮，连续宕机时可能按过时的 HW 截断日志，造成数据丢失或副本之间不一致。0.11 起引入 **Leader Epoch**：每任 Leader 有编号和起始 offset，重启后按它来判断该截断到哪里。' },
      ] },
      { lv: 2, q: 'Kafka 为什么这么快？', a: '- 顺序写磁盘，避免随机寻道\n- 利用操作系统页缓存\n- 消费时用 sendfile 零拷贝\n- 生产者批量发送并压缩，Broker 原样存储，消费者解压\n- 分区并行；稀疏索引让查找很快', f: [
        { q: '分区越多越好吗？', a: '不是。每个分区对应文件句柄和内存缓冲；Leader 切换和再均衡变慢；端到端延迟增加，因为 acks=all 需要更多同步。常见做法是按目标吞吐量估算：分区数 = 目标吞吐 ÷ 单分区吞吐，再留一些余量。' },
      ] },
    ],
    refs: [['Kafka 文档：设计', 'https://kafka.apache.org/documentation/#design'], ['Kafka 4.0 发布说明', 'https://kafka.apache.org/blog/2025/03/18/apache-kafka-4.0.0-release-announcement/'], ['KIP-101：Leader Epoch', 'https://cwiki.apache.org/confluence/display/KAFKA/KIP-101+-+Alter+Replication+Protocol+to+use+Leader+Epoch+rather+than+High+Watermark+for+Truncation'], ['RocketMQ 文档', 'https://rocketmq.apache.org/zh/docs/'], ['RabbitMQ 文档', 'https://www.rabbitmq.com/docs']],
  });

  /* ---------- 削峰 ---------- */
  CS.demo('mq-peak', {
    type: 'sim', title: '削峰填谷', size: [920, 420],
    stats: [{ key: 'in', label: '每秒请求', tone: 'blue' }, { key: 'q', label: '队列积压', tone: 'yellow' }, { key: 'ok', label: '处理成功', tone: 'green' }, { key: 'bad', label: '失败', tone: 'red' }],
    controls: [{ type: 'seg', key: 'm', label: '架构', choices: [['mq', '有消息队列'], ['no', '直接写库']], value: 'mq', reset: true }, { type: 'range', key: 'c', label: '消费能力', min: 4, max: 16, step: 1, value: 8, fmt: v => v + ' /秒' }, { type: 'button', label: '来一波秒杀', tone: 'red', act: s => { s.d.peak = s.d.t + 3; } }],
    intro: '',
    init(s, v) {
      const d = (s.d = { t: 0, ai: 0, ac: 0, q: 0, ok: 0, bad: 0, peak: 0, inq: [], h: [], last: 0, busy: 0, dots: [] });
      s.n.u = s.host(70, 116, 'user', { label: '用户', tone: 'blue', k: 1.15 }); s.n.db = s.host(850, 116, 'db', { label: '数据库', tone: 'green', k: 1.3 });
      if (v.m === 'mq') { s.panel(230, 62, 430, 106, '消息队列', { tone: 'yellow' }); d.qt = s.text(644, 78, '', { size: 13.5, anchor: 'end', weight: 600 }); } else s.link(s.n.u, s.n.db, { dash: true });
      d.p = s.plot(62, 232, 820, 144, { xmax: 20, ymax: 40, yt: [0, 10, 20, 30, 40], yl: '每秒数量', xl: '最近 20 秒' }); d.p.line('i', 'blue', { lw: 2.4 }); d.p.line('o', 'green', { lw: 2.8 }); if (v.m === 'mq') d.p.line('q', 'yellow', { lw: 2, dash: true });
      [['blue', '请求速率'], ['green', '数据库处理速率'], v.m === 'mq' ? ['yellow', '积压数量'] : null].filter(Boolean).forEach(([c, t], i) => { s.line(330 + i * 170, 214, 356 + i * 170, 214, { tone: c, lw: 3 }); s.text(364 + i * 170, 214, t, { size: 13, anchor: 'start' }); });
      d.cells = v.m === 'mq' ? Array.from({ length: 60 }, (_, i) => { const r = CS.S('rect', { x: 632 - (i % 20) * 20, y: 92 + Math.floor(i / 20) * 23, width: 15, height: 18, rx: 3, class: 'bx' }, CS.S('g', { class: 't-yellow' }, s.mid)); r.style.opacity = 0; return r; }) : null; d.shown = 0;
    },
    tick(s, dt, v, api) {
      const d = s.d, lin = { ease: CS.EASE.lin, w: 15, h: 15, r: 8, pad: 0 }; d.t += dt; const rate = d.t < d.peak ? 34 : 5; d.ai += dt * rate; d.ac = Math.min(1.5, d.ac + dt * v.c);
      const doneOk = () => { if (d !== s.d) return; d.ok++; d.outq = (d.outq || []).concat(d.t); };
      while (d.ai >= 1) {
        d.ai--; d.inq.push(d.t); const y = 116 + (Math.random() - 0.5) * 34;
        if (v.m === 'mq') s.fly([96, y], [232, y], { tone: 'blue', ms: 380, ...lin }).then(() => { if (d === s.d) d.q++; });
        else { const ok = d.ac >= 1; if (ok) d.ac--; s.fly([96, y], [818, y], { tone: ok ? 'blue' : 'red', ms: 760, ...lin }).then(() => { if (d !== s.d) return; if (ok) doneOk(); else { d.bad++; s.cross(806, y).out(260); } }); }
      }
      if (v.m === 'mq') while (d.ac >= 1 && d.q > 0) { d.ac--; d.q--; const y = 116 + (Math.random() - 0.5) * 20; s.fly([662, y], [818, y], { tone: 'green', ms: 420, ...lin }).then(doneOk); }
      const last1 = a => { while (a.length && a[0] < d.t - 1) a.shift(); return a.length; }; const ni = last1(d.inq), no = last1((d.outq = d.outq || []));
      if (d.cells) { const n = Math.min(60, d.q); for (let i = Math.min(n, d.shown); i < Math.max(n, d.shown); i++) d.cells[i].style.opacity = i < n ? 1 : 0; d.shown = n; if (d.qn !== d.q) { d.qn = d.q; d.qt.label(d.q ? '积压 ' + d.q + ' 条' : '空'); } }
      if (d.t - d.last > 0.2) { d.last = d.t; d.h.push([d.t, ni, no, d.q]); while (d.h[0][0] < d.t - 20) d.h.shift(); ['i', 'o', 'q'].forEach((k, j) => { if (!d.p.L[k]) return; d.p.L[k].pts = d.h.map(r => [r[0] - d.t + 20, Math.min(40, r[j + 1])]); d.p.draw(k); }); api.stat('in', ni); api.stat('q', v.m === 'mq' ? d.q : '无队列'); api.stat('ok', d.ok); api.stat('bad', d.bad); }
      const m = d.t < d.peak ? (v.m === 'mq' ? '洪峰来了。请求先进队列，用户立刻得到「已受理」。绿线始终贴着数据库的能力上限，==不会超载==。' : '洪峰直接打到数据库。超出能力的请求==全部失败==。') : v.m === 'mq' && d.q > 3 ? '洪峰已过，但数据库还在按自己的节奏消化积压。蓝色的尖峰被==摊平成一段绿色的平台==，这就是削峰填谷。' : v.m === 'mq' ? '平时流量不大，来多少处理多少。点「来一波秒杀」试试。' : '平时没问题。点「来一波秒杀」试试。'; if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- 分区与消费组 ---------- */
  const PT = ['blue', 'green', 'orange', 'purple'];
  CS.demo('kafka-group', {
    type: 'sim', title: '4 个分区，几个消费者合适', size: [920, 430],
    stats: [{ key: 'tp', label: '每秒消费', tone: 'green' }, { key: 'lag', label: '总积压 lag', tone: 'yellow' }, { key: 'idle', label: '闲置的消费者', tone: 'red' }, { key: 'rb', label: '再均衡次数' }],
    controls: [{ type: 'range', key: 'c', label: '消费者数量', min: 1, max: 6, step: 1, value: 2, fmt: v => v + ' 个' }, { type: 'range', key: 'p', label: '生产速度', min: 2, max: 16, step: 1, value: 8, fmt: v => v + ' /秒' }, { type: 'seg', key: 'k', label: '消息 key', choices: [['spread', '均匀'], ['hot', '全用同一个 key']], value: 'spread' }],
    intro: '每个消费者每秒最多处理 4 条。',
    init(s, v) {
      const d = (s.d = { t: 0, a: 0, off: [0, 0, 0, 0], cm: [0, 0, 0, 0], n: 0, out: [], rb: 0, pause: 0, ca: {}, cons: [], own: [0, 0, 0, 0], lines: [], cells: [[], [], [], []] });
      s.n.p = s.host(60, 200, 'service', { label: '生产者', tone: 'blue', k: 1.1 }); s.panel(150, 28, 470, 356, 'Topic：订单', {});
      for (let i = 0; i < 4; i++) { const y = 84 + i * 80; s.text(606, y - 24, '分区 ' + i, { size: 13, anchor: 'end', weight: 600 }); s.line(164, y + 22, 606, y + 22, { tone: 'gray', lw: 1 }); }
      this.change('c', s, v, null, true);
    },
    change(key, s, v, api, first) {
      if (key !== 'c') return; const d = s.d; d.cons.forEach(c => c.remove()); d.lines.forEach(l => l.remove()); d.lines = []; const n = v.c, gap = Math.min(78, 340 / n), y0 = 204 - ((n - 1) * gap) / 2;
      d.cons = Array.from({ length: n }, (_, i) => s.host(800, y0 + i * gap, 'service', { label: '消费者 ' + (i + 1), tone: i < 4 ? PT[i] : 'gray', k: Math.min(0.95, gap / 74) }));
      d.own = [0, 1, 2, 3].map(p => { const base = Math.floor(4 / n), ex = 4 % n; let acc = 0; for (let i = 0; i < n; i++) { acc += base + (i < ex ? 1 : 0); if (p < acc) return i; } return 0; });
      d.idle = Math.max(0, n - 4); d.cons.forEach((c, i) => { if (i >= 4) c.dim(0.4); });
      if (!first) { d.pause = d.t + 1.6; d.rb++; } else { d.lines = [0, 1, 2, 3].map(p => s.line(626, 84 + p * 80, 772, d.cons[d.own[p]].y, { tone: PT[d.own[p]], lw: 2, layer: 'back' })); }
    },
    tick(s, dt, v, api) {
      const d = s.d, lin = { ease: CS.EASE.lin, pad: 0 }; d.t += dt; d.a += dt * v.p;
      while (d.a >= 1) { d.a--; const p = v.k === 'hot' ? 2 : d.n % 4; d.n++; const y = 84 + p * 80, tx = 184 + Math.min(12, d.off[p]) * 34; s.fly(s.n.p, [tx, y + 24], { via: [[166, y + 24]], tone: 'blue', ms: 760, w: 14, h: 14, r: 7, ...lin }).then(() => { if (d === s.d) d.off[p]++; }); }
      const stop = d.t < d.pause; if (d.st !== stop) { d.st = stop; if (stop) { d.tx = s.text(700, 204, '再均衡中', { size: 16, weight: 700, tone: 'red', cls: 'halo' }); } else { if (d.tx) { d.tx.remove(); d.tx = null; d.lines = [0, 1, 2, 3].map(p => s.line(626, 84 + p * 80, 772, d.cons[d.own[p]].y, { tone: PT[d.own[p]], lw: 2, layer: 'back' })); } } }
      if (!stop) d.cons.forEach((c, i) => { d.ca[i] = Math.min(1.2, (d.ca[i] || 0) + dt * 4); while (d.ca[i] >= 1) { const ps = [0, 1, 2, 3].filter(p => d.own[p] === i && d.cm[p] < d.off[p]); if (!ps.length) break; d.ca[i]--; const p = ps.reduce((a, b) => (d.off[b] - d.cm[b] > d.off[a] - d.cm[a] ? b : a)); d.cm[p]++; d.out.push(d.t); s.fly([626, 84 + p * 80], [772, c.y], { tone: PT[i] || 'gray', ms: 340, w: 15, h: 15, r: 8, ...lin }); } });
      for (let p = 0; p < 4; p++) { const N = 13, start = Math.max(0, d.off[p] - N), y = 84 + p * 80; for (let j = 0; j < N; j++) { const o = start + j; let c = d.cells[p][j]; if (!c) c = d.cells[p][j] = s.box(184 + j * 34, y, 31, 30, { label: '', size: 12, mono: true, r: 4 }); const tn = o >= d.off[p] ? 'x' : o < d.cm[p] ? 'gray' : 'yellow', key = o + tn; if (c._k !== key) { c._k = key; c.set({ o: tn === 'x' ? 0 : tn === 'gray' ? 0.55 : 1 }); c.tone(tn === 'yellow' ? 'yellow' : 'gray'); c.label(o); } } }
      while (d.out.length && d.out[0] < d.t - 1) d.out.shift(); const lag = d.off.reduce((a, x, i) => a + x - d.cm[i], 0);
      api.stat('tp', d.out.length); api.stat('lag', lag); api.stat('idle', d.idle); api.stat('rb', d.rb);
      const cap = Math.min(4, v.c) * 4, m = stop ? '消费者数量变化，触发再均衡。经典协议下，==整个组暂停消费==，直到重新分配完成。' : v.k === 'hot' ? '所有消息用了同一个 key，==全挤在分区 2==，只有一个消费者在忙，加多少消费者都没用。这就是数据倾斜。' : v.c > 4 ? '消费者比分区多，==多出来的完全闲着==（灰色）。它们只能当备用，有人挂了才顶上。' : cap < v.p ? '消费能力每秒 ' + cap + ' 条，赶不上每秒 ' + v.p + ' 条的生产速度，黄色的积压越来越多。加一个消费者试试。' : v.c === 4 ? '一个分区对应一个消费者，这是并行度的上限。' : '灰色是已经提交的，黄色是还没消费的。颜色相同的线表示同一个消费者负责的分区。'; if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- acks ---------- */
  CS.demo('kafka-acks', {
    title: '消息 5 刚写入，Leader 就宕机了', size: [920, 430],
    options: [{ key: 'a', label: 'acks', choices: [['1', '1（Leader 写完就算）'], ['all', 'all（ISR 都写完）'], ['0', '0（发完不管）']], value: '1' }],
    intro: '三个副本都已经有消息 1 到 4。',
    setup(s, o) {
      s.n.p = s.host(70, 210, 'service', { label: '生产者', sub: 'acks=' + o.a, tone: 'blue', k: 1.15 }); s.d.y = [80, 210, 340];
      s.d.r = s.d.y.map((y, i) => { const b = s.host(270, y, 'server', { label: i ? 'Follower ' + i : 'Leader', sub: 'Broker ' + (i + 1), tone: i ? 'green' : 'orange', k: 1.05 }); const c = s.cells(330, y - 20, ['1', '2', '3', '4'], { w: 48, h: 40, gap: 5, tone: i ? 'green' : 'orange', mono: true }); return { b, c }; });
      s.d.add = async (i, t = 'yellow') => { const c = s.box(330 + 4 * 53 + 24, s.d.y[i], 48, 40, { label: '5', tone: t, mono: true, size: 15 }); if (!s.instant) await c.pop(); return c; }; s.d.hwx = 330 + 4 * 53 - 2; s.d.hw = s.line(s.d.hwx, 44, s.d.hwx, 378, { tone: 'purple', dash: true, lw: 2.2 }); s.d.hwt = s.text(s.d.hwx, 396, 'HW：消费者读到这里为止', { size: 13, tone: 'purple', weight: 600 });
      s.n.say = s.text(760, 210, '', { size: 16.5, weight: 700 }); s.n.s2 = s.text(760, 236, '', { size: 13.5, cls: 'mut' });
    },
    steps: o => {
      const crash = async s => { s.d.r[0].b.tone('red').label('已宕机'); s.d.r[0].b.dim(0.55); s.d.r[0].c.forEach(x => x.dim(0.35)); if (s.d.c0) s.d.c0.dim(0.35); if (!s.instant) await s.d.r[0].b.shake(); s.d.r[1].b.tone('orange').label('新 Leader'); s.d.r[1].c.forEach(x => x.tone('orange')); if (!s.instant) await s.d.r[1].b.pulse(1); };
      return {
        '1': [
          { t: '发送消息 5，Leader 写入本地日志', d: '写到 Leader 的页缓存就算成功。', async run(s) { await s.fly(s.n.p, [300, 80], { label: '5', tone: 'yellow', ms: 800 }); s.d.c0 = await s.d.add(0); } },
          { t: 'Leader 立刻返回成功', d: '生产者认为已经安全，不会再重发。但此时==两个 Follower 还没来得及拉取==。', async run(s) { await s.fly([300, 80], s.n.p, { label: 'ACK', tone: 'green', ms: 700 }); s.n.p.tone('green'); } },
          { t: 'Leader 宕机，Follower 1 当选', d: '新 Leader 上没有消息 5。', async run(s) { await crash(s); s.n.say.label('消息 5 丢失').tone('red'); s.n.s2.label('生产者却以为成功了'); } },
          { t: '吞吐和可靠性的折中', d: '适合日志这类丢几条无所谓的场景。Kafka 3.0 之前这是默认值，==3.0 起默认改为 all==。', async run(s) { await s.wait(200); } },
        ],
        all: [
          { t: '发送消息 5，Leader 写入，但先不回复', d: '它要等 ISR 里的所有副本都同步。', async run(s) { await s.fly(s.n.p, [300, 80], { label: '5', tone: 'yellow', ms: 800 }); s.d.c0 = await s.d.add(0); } },
          { t: '两个 Follower 主动来拉取', d: 'Follower 一直在向 Leader 发拉取请求，和普通消费者用的是同一种协议。', async run(s) { await Promise.all([1, 2].map(async i => { await s.fly([590, 80], [560, s.d.y[i]], { label: '5', tone: 'green', ms: 800, arc: i * 40 }); await s.d.add(i, 'yellow'); })); } },
          { t: '全部同步，HW 前移，返回成功', d: '消费者现在才能读到消息 5。', async run(s) { s.d.hwt.label('HW 前移，消息 5 可见'); await Promise.all([s.d.hw.to({ x: 53 }, 500), s.d.hwt.to({ x: s.d.hwx + 53 }, 500)]); await s.fly([300, 80], s.n.p, { label: 'ACK', tone: 'green', ms: 700 }); s.n.p.tone('green'); } },
          { t: 'Leader 宕机，新 Leader 上有消息 5', d: '数据安全。再配合 {min.insync.replicas=2}，当存活的同步副本不足 2 个时拒绝写入，==避免退化成只写一份==。', async run(s) { await crash(s); s.n.say.label('一条不丢').tone('green'); } },
        ],
        '0': [
          { t: '发出去就当成功', d: '不等待任何回复，延迟最低。', async run(s) { await s.fly(s.n.p, [300, 80], { label: '5', tone: 'yellow', ms: 700, lost: 0.6 }); } },
          { t: '网络丢包，没有任何人知道', d: 'Leader 没收到，生产者也不会重试，==连失败都察觉不到==。只适合可以大量丢失的指标采集。', async run(s) { s.n.say.label('消息 5 丢失').tone('red'); s.n.s2.label('而且没有报错'); await s.wait(200); } },
        ],
      }[o.a];
    },
  });

  /* ---------- 提交时机 ---------- */
  CS.demo('offset-commit', {
    title: '消费者在最坏的时刻宕机', size: o => [920, { pre: 304, post: 348, idem: 394 }[o.m]],
    options: [{ key: 'm', label: '策略', choices: [['pre', '先提交，再处理'], ['post', '先处理，再提交'], ['idem', '再加上幂等']], value: 'pre' }],
    intro: '消息 7 的内容是「给用户加 100 积分」。',
    setup(s) { s.d.q = s.seq([{ id: 'k', x: 150, label: 'Kafka', icon: 'queue', side: -1, tone: 'purple' }, { id: 'c', x: 460, label: '消费者', icon: 'service', side: 1, tone: 'blue' }, { id: 'd', x: 770, label: '数据库', icon: 'db', side: 1, tone: 'green' }], { slope: 12, gap: 22 }); s.d.q.state('k', 'offset 7', 'purple'); s.d.q.state('d', '0 分', 'gray'); s.end = (t, tone) => { const n = s.text(460, s.h - 16, t, { size: 16.5, weight: 700, tone, cls: 'halo' }); if (!s.instant) n.pop(); }; },
    steps: o => {
      const pull = async s => { await s.d.q.msg('k', 'c', '消息 7：加 100 分', { tone: 'purple', pk: '7' }); };
      return {
        pre: [
          { t: '拉到消息，先提交 offset', d: '自动提交在很多情况下就是这样：时间到了就提交，==不管你处理完没有==。', async run(s) { const q = s.d.q; await pull(s); await q.msg('c', 'k', '提交 offset = 8', { tone: 'blue', pk: '8' }); q.state('k', 'offset 8', 'purple'); await q.adv(14); } },
          { t: '处理之前宕机', d: '还没来得及写数据库。', async run(s) { const q = s.d.q; q.state('c', '宕机', 'red'); await q.adv(40); } },
          { t: '重启后从 8 开始消费', d: '消息 7 再也不会被处理，用户少了 100 积分。这是==最多一次==语义：不重复，但会丢。', async run(s) { const q = s.d.q; q.state('c', '重启', 'gray'); await q.adv(14); await q.msg('k', 'c', '消息 8', { tone: 'purple', pk: '8' }); s.end('消息 7 丢失，积分 0', 'red'); } },
        ],
        post: [
          { t: '拉到消息，先处理', d: '数据库加了 100 积分。', async run(s) { const q = s.d.q; await pull(s); await q.msg('c', 'd', '+100', { tone: 'green' }); q.state('d', '100 分', 'green'); await q.adv(10); } },
          { t: '提交 offset 之前宕机', d: 'Kafka 不知道消息 7 已经处理过了。', async run(s) { const q = s.d.q; q.state('c', '宕机', 'red'); await q.adv(40); } },
          { t: '重启后又收到消息 7', d: '再加一次 100。这是==至少一次==语义：不会丢，但可能重复。绝大多数系统选择它，因为重复可以在业务上解决，丢失却很难发现。', async run(s) { const q = s.d.q; q.state('c', '重启', 'gray'); await q.adv(14); await pull(s); await q.msg('c', 'd', '+100', { tone: 'red' }); q.state('d', '200 分', 'red'); await q.adv(14); s.end('重复处理，积分 200', 'red'); } },
        ],
        idem: [
          { t: '处理时，把消息 ID 一起写进数据库', d: '在==同一个事务==里：先向去重表插入消息 ID（唯一索引），再加积分。', async run(s) { const q = s.d.q; await pull(s); await q.msg('c', 'd', 'INSERT id=7；+100', { tone: 'green', pk: '事务' }); q.state('d', '100 分', 'green'); await q.adv(10); } },
          { t: '同样在提交 offset 之前宕机', d: '重启后消息 7 会再次投递。', async run(s) { const q = s.d.q; q.state('c', '宕机', 'red'); await q.adv(34); q.state('c', '重启', 'gray'); await q.adv(14); await pull(s); } },
          { t: '插入去重表失败，说明处理过了', d: '唯一索引冲突，整个事务回滚，积分不变。直接提交 offset，继续下一条。', async run(s) { const q = s.d.q; await q.msg('c', 'd', 'INSERT id=7', { tone: 'orange', gap: 14 }); await q.msg('d', 'c', '主键冲突', { tone: 'red', gap: 14 }); await q.msg('c', 'k', '提交 offset = 8', { tone: 'blue', pk: '8' }); q.state('k', 'offset 8', 'purple'); await q.adv(14); s.end('至少一次 + 幂等 = 效果上的恰好一次', 'green'); } },
        ],
      }[o.m];
    },
  });

  /* ---------- 分段与稀疏索引 ---------- */
  CS.demo('seg-index', {
    title: '在 30 GB 的日志里找 offset = 368812', size: [920, 440],
    intro: '一个分区的日志被切成很多段，每段默认 1 GB，文件名就是这一段的起始 offset。',
    setup(s) {
      s.d.sg = ['00000000', '00125000', '00251000', '00368000', '00492000'].map((t, i) => s.box(104 + i * 178, 74, 160, 46, { label: t + '.log', tone: 'gray', mono: true, size: 13.5 })); s.text(24, 30, '分区目录下的日志段', { size: 14, weight: 700, anchor: 'start' });
    },
    steps: [
      { t: '二分查找，定位到段文件', d: '文件名有序，368812 在 368000 和 492000 之间，所以在 {00368000.log} 里。文件名列表常驻内存，不用读磁盘。', async run(s) { if (!s.instant) for (const i of [2, 4, 3]) { s.d.sg[i].tone('yellow'); await s.wait(420); s.d.sg[i].tone('gray'); } s.d.sg[3].tone('blue'); if (!s.instant) await s.d.sg[3].pulse(1); } },
      { t: '打开对应的稀疏索引', d: '每写入约 4 KB 数据才记一条索引，==并不是每条消息都有==。索引只有几 MB，通过内存映射访问。', async run(s) { s.d.ix = s.table(60, 132, { title: '00368000.index', cols: [{ w: 150, t: '相对 offset', mono: 1 }, { w: 150, t: '文件位置', mono: 1 }], rows: [[0, 0], [214, 4180], [430, 8344], [655, 12528], [790, 16702], [1003, 20871]] }); await s.wait(300); } },
      { t: '在索引里再二分一次', d: '目标的相对 offset 是 368812 − 368000 = 812。找到==不大于 812 的最大值 790==，对应文件位置 16702。', async run(s) { s.d.ix.rows[4].tone('yellow'); if (!s.instant) await s.wait(400); } },
      { t: '从 16702 字节处开始顺序扫描', d: '最多扫描 4 KB，几乎是瞬间的事。', async run(s) {
        s.text(470, 144, '00368000.log，从位置 16702 开始', { size: 13.5, weight: 600, anchor: 'start' }); s.d.m = [790, 795, 801, 806, 812, 819].map((n, i) => s.box(530 + (i % 3) * 132, 190 + Math.floor(i / 3) * 62, 120, 46, { label: '批次 ' + (368000 + n), tone: 'gray', size: 13, mono: true })); await s.arrow([362, 312], [462, 190], { tone: 'yellow', ms: 500, pad: 4 });
        for (let i = 0; i < 5; i++) { s.d.m[i].tone('yellow'); if (!s.instant) await s.wait(260); if (i < 4) s.d.m[i].tone('gray'); } s.d.m[4].tone('green'); if (!s.instant) await s.d.m[4].pulse(1); } },
      { t: '总结：两次二分 + 一小段顺序读', d: '稀疏索引用一点点扫描的代价，==换来索引小到能全部放进内存==。按时间查找也一样，另有一个 {.timeindex} 文件，先由时间找到 offset。', async run(s) { s.text(660, 340, '内存二分 → 内存二分 → 顺序读不到 4 KB', { size: 15, weight: 700, tone: 'green' }); await s.wait(200); } },
    ],
  });
})();
