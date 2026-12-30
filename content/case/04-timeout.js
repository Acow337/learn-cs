(() => {
  const CS = window.CS, { clamp } = CS;

  CS.chapter({
    id: 'case-timeout', line: 'S', no: 4, freq: 3,
    name: '订单超时取消：到点了，谁来喊', short: '订单超时取消', en: 'Delayed Tasks', kw: '延迟队列 延时任务 定时任务 时间轮 HashedWheelTimer 分层时间轮 RocketMQ 延迟消息 RabbitMQ TTL 死信队列 ZSet 延迟队列 键过期通知 扫表 SKIP LOCKED 小顶堆 关单',
    ask: '「订单 30 分钟没付款就自动取消，你怎么实现？」',
    uses: ['mq', 'redis-core', 'redis-ha', 'dtx', 'mysql-index'],
    sum: '四种到点提醒的办法，加一个能亲手拨动的时间轮。',
    lead: '到点做一件事并不难。难的是这三问：==几十万个闹钟怎么管、响的那一刻用户刚好付了款怎么办、负责响铃的机器挂了会不会漏==。',
    tldr: [
      '先问能晚多久。能晚一分钟，**定时扫表**就够了，最简单也最不容易漏。',
      '量大、要准时：用消息队列的**延迟消息**，再配一个低频扫表兜底。',
      'Redis 有序集合：分数存到期时间，不断取出已到期的。适合已经有 Redis、量不太大的场合。',
      '==不要靠 Redis 的键过期通知==：不准时，监听的程序掉线就永远收不到。',
      'RabbitMQ 的过期消息要==排到队头才会被处理==，长短混在一起会互相堵。',
      '**时间轮**：像钟表一样一格一格走，加任务、删任务都是 O(1)。',
      '取消和付款撞在一起：都带上「状态仍是待付款」这个条件去改，==只有一个能成功==。',
      '页面显示不依赖后台任务：打开订单时先看过期时间，过了就显示已取消。',
    ],
    body: String.raw`
## 先问清楚：能晚多久？

用户其实分不出订单是 30 分 0 秒取消的，还是 30 分 40 秒取消的。所以先问两件事：==允许晚多久、同时在等的订单有多少==。

> 每秒 100 单 × 等 1800 秒 = 同时有 **18 万**个闹钟在走

这个数决定了方案。几千个闹钟，扫表就行；几十万个，就要换专门的办法。

## 四种办法，看谁准、谁会漏

圆点是订单，从左往右走，走到红线就是到期。切换办法，再==让处理程序掉线试试==：

@demo case-delay

| 办法 | 晚多久 | 处理程序掉线 | 适合 |
|---|---|---|---|
| 定时扫表 | 平均晚半个间隔 | 回来以后补上，==不会漏== | 量不大，或者当兜底 |
| Redis 有序集合 | 约一秒 | 数据还在集合里，能补上 | 中等的量，已经有 Redis |
| 延迟消息 | 约一秒 | 消息还在队列里，能补上 | 量大，已经有消息队列 |
| 监听键过期 | 不保证 | ==永远丢失== | 只适合丢了也没关系的事 |

### 扫表也有讲究

~~~sql 几台机器同时扫，也不会抢到同一单
SELECT id FROM orders
 WHERE status = '待付款' AND expire_at < NOW()
 ORDER BY expire_at LIMIT 500
   FOR UPDATE SKIP LOCKED;
~~~

- 在「状态 + 到期时间」上建联合索引，否则每次都是全表扫描，见[索引](#mysql-index)。
- 一次只取几百条，处理完再取，不要一个大事务改几万行。
- {SKIP LOCKED} 会跳过别人已经锁住的行，多台机器可以分头干。MySQL 8.0 起才有。

### 为什么不能监听 Redis 的键过期

看上去最省事：给订单设一个 30 分钟过期的键，键没了就收到通知。但官方文档说得很清楚：

- 通知在键==真正被删除==时才发出，而不是到期的那一刻，两者可能差很久。
- 通知走的是发布订阅，==发完就忘==。监听的程序当时没连着，就再也收不到。

## 时间轮：几十万个闹钟，只用一根指针

最直接的想法是把所有任务按时间排好序，用小顶堆，每次看最早的那个。但每加一个、删一个都要 O(log n)。

时间轮换了个思路：把时间切成格子，==到期时间落在哪一格，就把任务丢进哪一格==。指针每走一格，就处理格子里的所有任务。

@demo case-wheel

| | 小顶堆 | 时间轮 |
|---|---|---|
| 加一个任务 | O(log n) | ==O(1)== |
| 取消一个任务 | O(log n) | ==O(1)== |
| 准不准 | 很准 | 误差最多一格 |
| 谁在用 | Java 的 ScheduledThreadPoolExecutor | Netty、Kafka、Linux 内核 |

超时任务有个特点：==绝大多数都会在到期之前被取消==，比如网络请求正常返回、订单正常付款。所以「加得快、删得快」比「绝对准时」重要得多。

:::deep 三种真实的时间轮
- **Netty**：一层，512 格，每格 100 毫秒，等得更久的任务记着「还要转几圈」。
- **Kafka**：多层，每层 20 格，最里面一层每格 1 毫秒，放不下就交给外面一层。它不会空转，而是直接睡到下一个有任务的格子。
- **Linux 内核**：多层，每层 64 格，越往外格子越粗。2016 年重写以后，==不再把任务从外层搬回里层==，宁可晚一点点响。
:::

单机的时间轮只在内存里，重启就没了。所以它适合网络超时这类任务；==订单这种不能丢的，要先存进数据库或消息队列==。

## RabbitMQ：一条长的，堵住一串短的

RabbitMQ 常见的做法是给消息设过期时间，过期后转进死信队列，再由程序处理。陷阱在这里：

@demo case-ttl

:::warn 三家消息队列的差别
- **RocketMQ 4.x**：只有 18 个固定档位，从 1 秒到 2 小时，其中有 30 分钟。5.x 起可以设任意时间，但有上限，官方文档写的是 24 小时。
- **RabbitMQ**：过期加死信，注意上面的堵塞问题。以前常用的延迟插件已经停止维护；从 4.4 版起，仲裁队列自带延迟投递。
- **Kafka**：==没有==按条延迟投递的功能，要自己分主题或者另想办法。
:::

## 到点的那一刻，用户刚好付了款

最容易出事的就是这一秒。切换三种情况：

@demo case-race

~~~sql 谁先改成功，听谁的
UPDATE orders SET status = '已取消'
 WHERE id = 1001 AND status = '待付款';
-- 影响 1 行：取消成功，接着归还库存
-- 影响 0 行：已经有人改过了，什么都别做
~~~

更稳的做法是在取消之前，==先通知支付平台关闭这笔交易==。关单成功，用户就再也付不了；如果平台说已经付过了，那就按付款成功处理。

## 不管选哪种，都要留一手

- **兜底扫描**：每几分钟扫一次「早就该取消、却还是待付款」的订单，专门捡漏。
- **可以重复执行**：消息可能来两次，靠上面那个带条件的更新来保证。
- **显示不靠后台**：页面打开时用 {expire_at} 判断，过了就显示已取消，这样后台晚几分钟也没人发现。
- **打散**：零点活动的几十万单会在同一秒到期，消费时要限速，别把数据库冲垮。

## 模拟面试

@demo case-timeout-quest

:::say 两分钟版本
「先看量和要求。如果一天十万单、允许晚一分钟，我就每分钟扫一次表，在状态和到期时间上建索引，分批取。
量再大，就在下单时发一条延迟 30 分钟的消息，到点再检查；同时保留一个几分钟一次的扫描来捡漏。
取消时用带条件的更新，只有还是待付款才能改成已取消，==改成功的那一方才去归还库存==。取消之前先调支付平台关单，避免取消以后又付了款；万一还是发生了，就原路退款。
不用 Redis 的过期通知，因为它不准时，掉线还会丢。」
:::
`,
    myths: [
      { s: '给 Redis 的键设 30 分钟过期，到期那一刻就会收到通知。', v: false, w: '通知在键真正被删除时才发出，不是到期那一刻。没有人访问这个键、带过期时间的键又很多时，可能晚很久。而且通知是发完就忘的，监听程序掉线就丢了。' },
      { s: 'RabbitMQ 里设了 1 分钟过期的消息，1 分钟后一定会进死信队列。', v: false, w: '要等它排到队头才会被处理。如果前面有一条 30 分钟才过期的，它就得跟着等 30 分钟。' },
      { s: '时间轮比小顶堆更准时。', v: false, w: '正好相反，时间轮的误差最多有一格。它的优势是加任务和取消任务都是 O(1)，适合任务特别多、大部分会被提前取消的场合。' },
      { s: '用了延迟消息以后，仍然需要一个定时扫描来兜底。', v: true, w: '下单成功了但消息没发出去、消费者有错误、消息被误删，都会让订单永远停在待付款。低频扫描成本很低，能把这些都捡回来。' },
    ],
    qa: [
      { lv: 3, q: '订单 30 分钟未支付自动取消，怎么实现？', a: '先问允许晚多久、一天多少单，再分情况：\n\n1. **量不大**：定时扫表，每分钟一次，状态加到期时间建联合索引，每次取几百条\n2. **量大**：下单时发延迟消息，到点检查一次订单状态；再用低频扫表兜底\n3. **取消动作**：带条件更新，只有「待付款」才能改成「已取消」，改成功才归还库存\n4. **取消前先关单**，避免取消以后用户又付款', f: [
        { q: '为什么不直接监听 Redis 的键过期？', a: '两个硬伤：==不准时==，键真正被删时才通知；==会丢==，它用的是发布订阅，程序重启的那几秒里过期的订单，永远不会有人处理。官方文档对这两点都有说明。' },
        { q: '扫表时，多台机器会不会重复处理同一单？', a: '可以用 {FOR UPDATE SKIP LOCKED}，锁住自己要处理的，跳过别人锁住的；或者按订单号取模，每台机器管一部分。即使重复了，==带条件的更新也只会成功一次==。' },
      ] },
      { lv: 3, q: '讲讲时间轮的原理。', a: '一个环形数组，每格代表一段时间，指针每隔一格的时间走一步。\n\n- 加任务：到期时间除以每格时长，对格数取余，放进对应的格子，O(1)\n- 指针走到哪一格，就执行里面到期的任务\n- 超过一圈的任务有两种处理：==记圈数==（Netty），或者==用更大的轮子==（Kafka）', f: [
        { q: '两种处理方式有什么差别？', a: '- 记圈数：简单，但指针每次路过都要把没到期的任务翻看一遍，圈数减一\n- 多层轮：放在外层时没人碰它，等外层指针走到了，再搬进里层。每个任务最多搬「层数减一」次，适合时间跨度很大的情况' },
        { q: '机器重启，时间轮里的任务怎么办？', a: '内存里的会全部丢失。所以重要的任务要先持久化：订单存在数据库，重启后重新加载；RocketMQ 5 则是把延迟消息写进磁盘文件，时间轮只存位置。' },
        { q: '指针走到空格子，不是白白醒来吗？', a: 'Netty 确实每 100 毫秒醒一次。Kafka 把==有任务的格子==放进一个按时间排序的延迟队列，直接睡到最近一个到期的格子，格子数量少，所以排序的成本很低。' },
      ] },
      { lv: 3, q: '取消订单和支付成功同时发生，怎么处理？', a: '两边都用==带条件的更新==去抢：\n\n- 支付回调：待付款 → 已付款\n- 超时任务：待付款 → 已取消\n\n同一行只有一个能改成功，另一个影响 0 行，就按对方的结果处理。', f: [
        { q: '订单已经取消了，才收到付款成功的通知，怎么办？', a: '钱不能不认。先把这笔付款记下来，再看能不能恢复：库存还有，就重新占住并改成已付款；没有了，就自动原路退款，并通知用户。' },
        { q: '怎么从源头上避免？', a: '取消前先调支付平台的关单接口。关单成功后用户无法再付款；如果返回已支付，就转去走付款成功的流程。另外下单时把==支付截止时间==也传给平台，让两边的钟对齐，还可以让平台那边比我们早几十秒截止。' },
      ] },
      { lv: 2, q: 'RocketMQ、RabbitMQ、Kafka 的延迟消息有什么不同？', a: '- **RocketMQ 4.x**：18 个固定档位，从 1 秒到 2 小时，消息先进对应档位的内部队列。5.x 用磁盘上的时间轮支持任意时间，默认精度 1 秒，有最长时间限制\n- **RabbitMQ**：过期时间加死信队列，==只检查队头==，所以每种时长要单独一个队列；4.4 起仲裁队列自带延迟投递\n- **Kafka**：不支持。常见做法是按时长分主题，消费者发现没到时间就暂停这个分区', f: [
        { q: 'RocketMQ 官方为什么不建议大量消息设在同一时刻？', a: '到了那一刻，它们会同时变成可投递，一起压过来，造成堆积和延迟。应该在业务允许的范围内加一点随机时间，把它们错开。' },
      ] },
      { lv: 2, q: '用 Redis 有序集合怎么做延迟队列？', a: '- 加任务：{ZADD delay 到期时间戳 订单号}\n- 取任务：每秒执行 {ZRANGEBYSCORE delay 0 当前时间 LIMIT 0 100}\n- 认领：对每个订单号执行 {ZREM}，==返回 1 的才算抢到==，多个消费者不会重复处理', f: [
        { q: '认领之后，还没处理完就宕机了，这个任务是不是丢了？', a: '是的。改进办法是用脚本把它从等待集合==移到处理中集合==，分数设为「现在 + 超时时间」，处理完再删。另有一个检查程序，把处理中集合里超时的放回去。这也说明：要做到可靠，工作量接近重写一个消息队列。' },
        { q: '几百万个任务放在一个键里，有问题吗？', a: '单次操作仍是 O(log n)，不慢；但这会变成一个大键，删除、迁移、持久化都受影响，而且所有请求都落在同一个分片上。可以按订单号拆成几十个键，每个消费者负责几个。' },
      ] },
      { lv: 2, q: '零点活动有五十万单，会在同一秒到期，怎么办？', a: '关键是==别急==，因为用户不会盯着看：\n\n1. 页面用到期时间判断，过了就直接显示已取消\n2. 消费者限速，每秒处理几千单，几分钟内做完\n3. 归还库存合并处理：同一件商品的几百次归还合成一次更新\n4. 从源头错开：下单时给每单的截止时间加几十秒随机值' },
    ],
    refs: [
      ['RocketMQ：定时与延时消息', 'https://rocketmq.apache.org/zh/docs/featureBehavior/02delaymessage/'],
      ['RabbitMQ：过期时间与队头', 'https://www.rabbitmq.com/docs/ttl'],
      ['RabbitMQ：仲裁队列的延迟投递', 'https://www.rabbitmq.com/docs/quorum-queues'],
      ['Redis：键空间通知的时机与丢失', 'https://redis.io/docs/latest/develop/pubsub/keyspace-notifications/'],
      ['Kafka 源码：TimingWheel', 'https://github.com/apache/kafka/blob/trunk/server-common/src/main/java/org/apache/kafka/server/util/timer/TimingWheel.java'],
      ['Netty 源码：HashedWheelTimer', 'https://github.com/netty/netty/blob/4.1/common/src/main/java/io/netty/util/HashedWheelTimer.java'],
      ['Linux 源码：kernel/time/timer.c', 'https://github.com/torvalds/linux/blob/master/kernel/time/timer.c'],
      ['时间轮论文（Varghese 与 Lauck）', 'http://www.cs.columbia.edu/~nahum/w6998/papers/ton97-timing-wheels.pdf'],
      ['微信支付：关闭订单', 'https://pay.weixin.qq.com/doc/v3/merchant/4012791860'],
      ['MySQL 手册：SKIP LOCKED', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html'],
    ],
  });

  /* ---------- 四种办法 ---------- */
  const HOW = { scan: ['定时扫表', '每隔几分钟把整张表查一遍。晚一点，但==谁也跑不掉==。拖动间隔，看平均晚多久和查询次数怎么变。'], zset: ['Redis 有序集合', '到期时间当分数，每秒取一次已经到期的。数据一直在集合里，掉线回来还能接着处理。'], mq: ['延迟消息', '下单时就把消息交给队列，到点才投递。处理完要确认，==没确认的会再投一次==。'], key: ['监听键过期', '键被删掉时才有通知，什么时候删不一定。通知==发完就忘==，点一下「掉线」看看后果。'] };
  CS.demo('case-delay', {
    type: 'sim', title: '到点了，谁来喊', size: [980, 400],
    stats: [{ key: 'n', label: '已取消', tone: 'blue' }, { key: 'l', label: '平均晚了', tone: 'yellow' }, { key: 'm', label: '永远没人管', tone: 'red' }, { key: 'q', label: '每小时去查几次' }],
    controls: [{ type: 'seg', key: 'm', label: '办法', choices: Object.entries(HOW).map(([k, x]) => [k, x[0]]), reset: true }, { type: 'range', key: 'T', label: '扫表间隔', min: 1, max: 15, value: 5, fmt: x => x + ' 分钟' }, { type: 'button', label: '处理程序掉线 15 分钟', tone: 'red', act: (s, v, api) => { s.d.off = 3; api.log(v.m === 'key' ? '==掉线期间过期的订单，通知发出去没有人听==。它们会一直留在右边，再也没有人处理。' : '掉线期间没人处理，过期的订单在右边越积越多。等它回来，看看能不能补上。'); } }],
    init(s, v, api) {
      s.d = { t: 0, e: 0, off: 0, sc: 0, P: [], n: 0, sum: 0, lost: 0, beam: 0 }; api.log(HOW[v.m][1] + ' 画面里 1 秒相当于 5 分钟。');
      s.panel(20, 60, 580, 290, '等待付款，最多 30 分钟'); s.panel(600, 60, 360, 290, '过期了，还没处理', { tone: 'red' });
      s.line(600, 46, 600, 364, { tone: 'red', lw: 3 }); s.text(600, 32, '到期', { size: 15, weight: 700, tone: 'red' }); s.text(40, 374, '下单', { size: 13.5, cls: 'mut' });
      s.n.w = s.chip(880, 30, '处理程序：在线', { tone: 'green', size: 13.5, w: 150 }); s.n.beam = s.line(0, 62, 0, 348, { tone: 'yellow', lw: 5, layer: 'front' }).set({ o: 0 });
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; const was = d.off > 0; d.off = Math.max(0, d.off - dt); const on = !d.off; if (was !== !on || !d.w0) { d.w0 = 1; s.n.w.label(on ? '处理程序：在线' : '处理程序：掉线').tone(on ? 'green' : 'red'); }
      d.e += dt * 7; while (d.e > 1) { d.e--; const n = s.group(40, 98 + Math.random() * 232); CS.S('circle', { r: 7, style: 'fill:var(--e)' }, n.el); n.tone('blue'); d.P.push({ n, st: 'wait', pay: Math.random() < 0.45 ? 0.6 + Math.random() * 5 : 99, a: 0, ev: 0.05 - Math.log(Math.random() || 0.01) * 0.45, late: 0 }); }
      const done = p => { p.st = 'done'; p.n.tone('gray'); d.n++; d.sum += p.late * 5; };
      let sweep = false; if (v.m === 'scan') { d.sc += dt; if (d.sc >= v.T / 5) { d.sc %= v.T / 5; if (on) { sweep = true; d.beam = 0.0001; } } }
      if (d.beam) { d.beam += dt * 4.5; s.n.beam.set({ x: 600 + d.beam * 360, o: d.beam < 1 ? 0.8 : 0 }); if (d.beam >= 1) d.beam = 0; }
      for (let i = d.P.length - 1; i >= 0; i--) {
        const p = d.P[i], n = p.n; p.a += dt;
        if (p.st === 'wait') { n.set({ x: 40 + p.a / 6 * 560 }); if (p.a > p.pay) { p.st = 'paid'; n.tone('green'); } else if (p.a >= 6) { p.st = 'late'; n.tone('red'); } }
        else if (p.st === 'late') { p.late += dt; n.set({ x: Math.min(940, 600 + 14 + p.late * 95) }); if (v.m === 'scan' ? sweep : v.m === 'key' ? p.late > p.ev && on : on) done(p); else if (v.m === 'key' && p.late > p.ev && !on) { p.st = 'lost'; d.lost++; n.set({ x: 650 + Math.random() * 290 }); CS.S('path', { d: 'M-4-4 4 4M4-4-4 4', style: 'stroke:var(--on);stroke-width:2.4;fill:none' }, n.el); } }
        else if (p.st === 'paid') { n.set({ y: n.y - dt * 190, o: n.o - dt * 2.2 }); } else if (p.st === 'done') n.set({ o: n.o - dt * 2.6, k: n.k * (1 - dt) });
        if (n.o <= 0 && p.st !== 'wait') { n.remove(); d.P.splice(i, 1); }
      }
      const a = d.n ? d.sum / d.n : 0; api.stat('n', d.n); api.stat('l', !d.n ? '还没有' : a < 0.4 ? '约 1 秒' : a.toFixed(1) + ' 分钟', a > 3 ? 'red' : 'yellow'); api.stat('m', d.lost, d.lost ? 'red' : 'gray'); api.stat('q', v.m === 'scan' ? Math.round(60 / v.T) + ' 次，查数据库' : v.m === 'zset' ? '3600 次，查 Redis' : '不用查');
    },
  });

  /* ---------- 时间轮 ---------- */
  CS.demo('case-wheel', {
    type: 'sim', title: '时间轮：指针走到哪一格，就处理哪一格', size: [980, 460], minW: 680,
    stats: [{ key: 'now', label: '现在走到', tone: 'blue' }, { key: 'w', label: '还在等', tone: 'yellow' }, { key: 'f', label: '已经触发', tone: 'green' }, { key: 'c', label: '路过却没到期', tone: 'gray' }, { key: 'mv', label: '从大轮搬到小轮', tone: 'purple' }],
    controls: [
      { type: 'seg', key: 'm', label: '超过一圈时', choices: [['hash', '记还要几圈'], ['tree', '放进更大的轮子']], reset: true },
      { type: 'range', key: 'd', label: '延迟多少格', min: 1, max: 390, value: 57, fmt: x => x + ' 格' }, { type: 'button', label: '放一个任务', act: (s, v, api) => { const p = s.add(v.d, v, true); s.told(p, v, api); } },
      { type: 'button', label: '一次放 10 个', tone: 'blue', act: (s, v) => { for (let i = 0; i < 10; i++) s.add(1 + Math.floor(Math.pow(Math.random(), 1.6) * 180), v, true); } }, { type: 'range', key: 'sp', label: '每秒走几格', min: 1, max: 20, value: 3 },
    ],
    init(s, v, api) {
      const d = (s.d = { now: 0, f: 0, T: [], id: 0, fired: 0, chk: 0, mv: 0 }), tree = v.m === 'tree', S = CS.S, W = [{ x: 246, y: 232, r: 168, t: '小轮：一格 1 个单位' }, { x: 716, y: 232, r: 150, t: '大轮：一格 20 个单位' }];
      api.log(tree ? '小轮走完一圈，大轮才走一格。大轮指到的那一格里的任务，会==搬进小轮==，再等着触发。平时没有人去碰它们。' : '圆点里的数字是「还要再转几圈」。指针每次路过，都得==把这一格里的任务全看一遍==，没到期的减一圈。');
      s.pos = (w, slot, k) => { const o = W[w], a = (-90 + (slot + 0.5) * 18) * Math.PI / 180, r = o.r - 18 - k * 21; return { x: o.x + Math.cos(a) * r, y: o.y + Math.sin(a) * r }; };
      s.wheel = w => { const o = W[w], g = s.group(o.x, o.y, { layer: 'back' }); S('circle', { r: o.r, class: 'pn' }, g.el); for (let i = 0; i < 20; i++) { const a = (-90 + i * 18) * Math.PI / 180, b = (-81 + i * 18) * Math.PI / 180; S('line', { x1: Math.cos(a) * 46, y1: Math.sin(a) * 46, x2: Math.cos(a) * o.r, y2: Math.sin(a) * o.r, style: 'stroke:var(--rule);stroke-width:1.2' }, g.el); s.text(o.x + Math.cos(b) * (o.r + 14), o.y + Math.sin(b) * (o.r + 14), i, { size: 12.5, cls: 'mut' }); } S('circle', { r: 46, class: 'pn' }, g.el); s.text(o.x, 446, o.t, { size: 14, weight: 600 }); const hi = s.group(o.x, o.y, { layer: 'back' }).tone('yellow'), A = -90 * Math.PI / 180, B = -72 * Math.PI / 180; S('path', { d: 'M' + Math.cos(A) * 46 + ' ' + Math.sin(A) * 46 + 'L' + Math.cos(A) * o.r + ' ' + Math.sin(A) * o.r + 'A' + o.r + ' ' + o.r + ' 0 0 1 ' + Math.cos(B) * o.r + ' ' + Math.sin(B) * o.r + 'L' + Math.cos(B) * 46 + ' ' + Math.sin(B) * 46 + 'A46 46 0 0 0 ' + Math.cos(A) * 46 + ' ' + Math.sin(A) * 46 + 'z', class: 'ln fl', 'stroke-width': 2 }, hi.el); o.hi = hi; o.c = s.text(o.x, o.y, '0', { size: 24, weight: 800, mono: true }); return o; };
      s.d.W = [s.wheel(0), tree ? s.wheel(1) : null];
      if (!tree) { s.d.tab = s.table(510, 66, { title: '等着的任务，最快到期的在前', cols: [{ w: 96, t: '任务' }, { w: 96, t: '第几格' }, { w: 112, t: '还要几圈' }, { w: 126, t: '还剩几格时间' }], min: 9, rh: 28, size: 14 }); for (let i = 0; i < 9; i++) s.d.tab.add(['', '', '', ''], { anim: false }); }
      s.place = (p, v) => { const left = p.due - d.now; if (v.m === 'tree' && left >= 20) { p.w = 1; p.slot = Math.floor(p.due / 20) % 20; } else { p.w = 0; p.slot = p.due % 20; p.rd = v.m === 'hash' ? Math.ceil(left / 20) - 1 : 0; } };
      s.add = (delay, v, anim) => { const p = { id: ++d.id, due: d.now + delay, delay }; s.place(p, v); const n = s.group(v.m === 'tree' ? 480 : 440, 28, { layer: 'front' }); S('circle', { r: 10, style: 'fill:var(--e)' }, n.el); n.lab = CS.mkText(n.el, 0, 0, v.m === 'hash' ? p.rd : p.id, { size: 11.5, weight: 700, cls: 'on' }); n.tone(p.w ? 'purple' : p.rd ? 'purple' : 'blue'); p.n = n; d.T.push(p); if (!anim) s.lay(1); return p; };
      s.told = (p, v, api) => { const s0 = d.now % 20; api.log(v.m === 'hash' ? '延迟 ' + p.delay + ' 格：指针现在在第 ' + s0 + ' 格，所以放进第 **' + p.slot + '** 格' + (p.rd ? '，还要再转 **' + p.rd + ' 圈**。' : '，这一圈就能到。') : p.w ? '延迟 ' + p.delay + ' 格，小轮一圈放不下，先放进大轮的第 **' + p.slot + '** 格。等大轮走到那里，再搬进小轮。' : '延迟 ' + p.delay + ' 格，小轮就放得下，直接放进第 **' + p.slot + '** 格。'); };
      s.lay = k => { const c = {}; d.T.forEach(p => { const key = p.w + ',' + p.slot, i = (c[key] = (c[key] || 0) + 1) - 1, q = s.pos(p.w, p.slot, Math.min(i, 4)); p.n.set({ x: p.n.x + (q.x - p.n.x) * k, y: p.n.y + (q.y - p.n.y) * k }); }); };
      d.F = []; [6, 27, 33, 57, 110].forEach(x => s.add(x, v)); s.lay(1);
    },
    tick(s, dt, v, api) {
      const d = s.d; d.f += dt * v.sp;
      while (d.f >= 1) {
        d.f--; d.now++;
        if (v.m === 'tree' && d.now % 20 === 0) { const b = Math.floor(d.now / 20) % 20; d.T.filter(p => p.w === 1 && p.slot === b).forEach(p => { s.place(p, v); p.n.tone('blue'); d.mv++; }); }
        d.T.filter(p => p.w === 0 && p.slot === d.now % 20).forEach(p => { if (p.due <= d.now) { d.T.splice(d.T.indexOf(p), 1); d.fired++; p.n.tone('green'); d.F.push(p); } else { p.rd--; d.chk++; p.n.lab && CS.putText(p.n.lab, p.rd); p.n.tone(p.rd ? 'purple' : 'blue'); p.n.set({ k: 1.5 }); } });
      }
      s.lay(Math.min(1, dt * 9)); d.T.forEach(p => { if (p.n.k > 1) p.n.set({ k: Math.max(1, p.n.k - dt * 2.4) }); });
      for (let i = d.F.length - 1; i >= 0; i--) { const n = d.F[i].n; n.set({ k: n.k + dt * 3.2, o: n.o - dt * 2.2 }); if (n.o <= 0) { n.remove(); d.F.splice(i, 1); } }
      d.W[0].hi.set({ r: (d.now % 20) * 18 }); d.W[0].c.label(d.now % 20); if (d.W[1]) { const b = Math.floor(d.now / 20) % 20; d.W[1].hi.set({ r: b * 18 }); d.W[1].c.label(b); }
      if (d.tab && d.now !== d.last) { d.last = d.now; const L = [...d.T].sort((a, b) => a.due - b.due); d.tab.rows.forEach((r, i) => { const p = L[i]; (p ? ['任务 ' + p.id, p.slot, p.rd, p.due - d.now] : ['', '', '', '']).forEach((x, k) => r.put(k, x)); r.tone(p && p.due - d.now <= 3 ? 'yellow' : null); }); }
      api.stat('now', '第 ' + d.now + ' 格'); api.stat('w', d.T.length); api.stat('f', d.fired); api.stat('c', v.m === 'hash' ? d.chk + ' 次' : '0 次'); api.stat('mv', v.m === 'tree' ? d.mv + ' 次' : '不需要');
    },
  });

  /* ---------- RabbitMQ 队头堵塞 ---------- */
  CS.demo('case-ttl', {
    title: '过期了，却出不去', size: [940, 380],
    options: [{ key: 'm', label: '放法', choices: [['mix', '混在一个队列'], ['split', '每种时长一个队列']] }],
    intro: '三条消息：订单甲 30 分钟、订单乙 1 分钟、订单丙 5 分钟。时间到了就该进右边的死信队列，触发取消。',
    setup(s, o) {
      const T = { a: ['订单甲', 30], b: ['订单乙', 1], c: ['订单丙', 5] }; s.d.T = T; s.d.now = 0;
      s.n.clk = s.text(470, 30, '刚开始', { size: 20, weight: 800 });
      if (o.m === 'mix') { s.panel(30, 130, 590, 110, '普通队列，右边是队头'); s.d.p = { a: [530, 192], b: [350, 192], c: [170, 192] }; } else { ['a', 'b', 'c'].forEach((k, i) => s.panel(30, 60 + i * 96, 590, 82, T[k][1] + ' 分钟专用队列')); s.d.p = { a: [530, 106], b: [530, 202], c: [530, 298] }; }
      s.panel(690, 60, 230, 274, '死信队列，触发取消', { tone: 'orange' });
      for (const k in T) s.n[k] = s.box(s.d.p[k][0], s.d.p[k][1], 150, 48, { label: T[k][0], sub: '还剩 ' + T[k][1] + ' 分钟', tone: 'blue', size: 14.5, subMono: false }).set({ o: 0 });
      s.at = async m => { s.d.now = m; s.n.clk.label('过了 ' + m + ' 分钟'); for (const k in T) { const n = s.n[k]; if (n.out1) continue; const l = T[k][1] - m; n.sub(l > 0 ? '还剩 ' + l + ' 分钟' : '已过期 ' + (l ? -l + ' 分钟' : '')); if (l <= 0) n.tone('red'); } if (!s.instant) await s.n.clk.pulse(); };
      s.go = async (k, i) => { const n = s.n[k], late = s.d.now - T[k][1]; n.out1 = 1; await n.to({ x: 805, y: 122 + i * 66 }, 700); n.tone(late ? 'red' : 'green').sub(late ? '晚了 ' + late + ' 分钟' : '准时'); };
    },
    steps: o => [
      { t: '三条消息先后进来', d: o.m === 'mix' ? '甲最先到，排在队头；乙和丙排在后面。每条消息的过期时间各不相同。' : '下单时按时长选队列，==同一个队列里所有消息的时长都一样==。', async run(s) { for (const k of ['a', 'b', 'c']) { s.n[k].set({ x: 110 }); await s.n[k].to({ x: s.d.p[k][0], o: 1 }, 600); } } },
      { t: '1 分钟：乙到期了', d: o.m === 'mix' ? '乙已经过期，但它前面还有甲。RabbitMQ ==只看队头==，不会去翻后面的消息。' : '乙就在自己队列的队头，立刻被转走，准时。', async run(s) { await s.at(1); if (o.m === 'mix') { if (!s.instant) await s.n.b.shake(); } else await s.go('b', 0); } },
      { t: '5 分钟：丙也到期了', d: o.m === 'mix' ? '丙同样出不去。两个订单早该取消了，库存还占着。' : '丙也准时出去了。谁也不挡着谁。', async run(s) { await s.at(5); if (o.m === 'mix') { if (!s.instant) await Promise.all([s.n.b.shake(), s.n.c.shake()]); } else await s.go('c', 1); } },
      { t: o.m === 'mix' ? '30 分钟：甲终于走了，后面的才跟着出来' : '30 分钟：甲也准时', d: o.m === 'mix' ? '乙晚了 29 分钟，丙晚了 25 分钟。==短的被长的堵住，这就是队头阻塞。==' : '时长相同，先进来的一定先到期，所以队头永远是最早过期的那条。如果时长不固定，这招就不灵了，要用支持任意延迟的队列。', async run(s) { await s.at(30); await s.go('a', o.m === 'mix' ? 0 : 2); if (o.m === 'mix') { await s.go('b', 1); await s.go('c', 2); } } },
    ],
  });

  /* ---------- 取消撞上付款 ---------- */
  CS.demo('case-race', {
    title: '第 30 分钟：付款和取消撞在一起', size: [960, 470], minW: 680,
    options: [{ key: 'm', label: '情况', choices: [['bad', '改状态不带条件'], ['good', '带上条件'], ['late', '取消在前，付款在后']] }],
    intro: '用户在第 29 分 59 秒付了款，超时任务在第 30 分 0 秒开始检查。盯着中间那条线上的订单状态。',
    setup(s) {
      s.q = s.seq([{ id: 'p', x: 130, label: '支付平台', icon: 'shield', tone: 'green', side: 1 }, { id: 'd', x: 480, label: '订单', icon: 'db', tone: 'blue', side: 1 }, { id: 'j', x: 830, label: '超时任务', icon: 'clock', tone: 'orange', side: 1 }], { slope: 22, gap: 14 });
      s.st = async (str, tone) => { const c = s.q.state('d', str, tone); await s.q.adv(30); return c; };
      s.q.state('d', '待付款', 'yellow'); s.q.y += 32; s.q.L.d.cur.bar.setAttribute('height', 32);
      s.end = async (id, str, tone) => { const c = s.chip(s.q.L[id].x, s.q.y + 10, str, { tone, solid: true, size: 13.5 }); if (!s.instant) await c.pop(); };
    },
    steps: o => ({
      bad: [
        { t: '任务先看一眼：待付款', d: '用户其实已经付了款，只是通知还在路上。', async run(s) { await s.q.msg('j', 'd', '查状态', { tone: 'orange' }); await s.q.msg('d', 'j', '待付款', { dash: true }); } },
        { t: '付款通知到了，改成已付款', d: '到这里一切正常，用户看到了「支付成功」。', async run(s) { await s.q.msg('p', 'd', '付款成功', { tone: 'green' }); await s.st('已付款', 'green'); } },
        { t: '任务接着执行：改成已取消', d: '它手里还拿着刚才那个过时的答案。==用户付了钱，订单却没了。==', async run(s) { await s.q.msg('j', 'd', '改成已取消', { tone: 'red' }); const c = await s.st('已取消', 'red'); if (!s.instant) await c.shake(); await s.end('p', '钱已经收了', 'red'); } },
      ],
      good: [
        { t: '付款通知：待付款才改成已付款', d: '条件成立，影响 1 行，付款生效。', async run(s) { await s.q.msg('p', 'd', '待付款 → 已付款', { tone: 'green' }); await s.st('已付款', 'green'); await s.q.msg('d', 'p', '影响 1 行', { tone: 'green', dash: true }); } },
        { t: '任务：待付款才改成已取消', d: '它不先查，直接带条件去改。此时状态已经不是待付款了。', async run(s) { await s.q.msg('j', 'd', '待付款 → 已取消', { tone: 'orange' }); await s.q.msg('d', 'j', '影响 0 行', { tone: 'red', dash: true }); } },
        { t: '影响 0 行，任务什么也不做', d: '没改成功，就==没有资格归还库存==。这一条规则，让重复执行、同时执行都变得安全。', async run(s) { await s.end('j', '放弃，不归还库存', 'gray'); await s.end('p', '订单有效', 'green'); } },
      ],
      late: [
        { t: '这次任务更快：已取消，库存归还', d: '取消先改成功。但用户的钱已经在路上了。', async run(s) { await s.q.msg('j', 'd', '待付款 → 已取消', { tone: 'orange' }); await s.st('已取消', 'gray'); await s.q.msg('d', 'j', '影响 1 行，还库存', { dash: true }); } },
        { t: '付款通知到了，却改不动', d: '影响 0 行。==这时千万不能装作没看见==：钱是真的收了。', async run(s) { await s.q.msg('p', 'd', '待付款 → 已付款', { tone: 'green' }); await s.q.msg('d', 'p', '影响 0 行', { tone: 'red', dash: true }); } },
        { t: '先记下这笔钱，再决定怎么办', d: '还有货就重新占住，恢复订单；没货就自动原路退款。', async run(s) { await s.st('有货恢复，没货退款', 'purple'); await s.q.msg('d', 'p', '原路退款', { tone: 'purple' }); } },
        { t: '从源头避免：取消之前先关单', d: '先请支付平台关掉这笔交易，==关成功了再取消==，用户就不可能再付款。如果平台回答「已经付过了」，就走付款成功的流程。', async run(s) { s.n.t = s.box(480, 436, 560, 38, { label: '正确顺序：关闭支付 → 改成已取消 → 归还库存', tone: 'green', size: 15 }); if (!s.instant) await s.n.t.pop(); } },
      ],
    }[o.m]),
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-timeout-quest', {
    title: '从一分钟扫一次，到一天一千万单',
    rounds: [
      { q: '「订单 30 分钟没付款要自动取消。一天 10 万单，晚一两分钟没关系。」', opts: [
        { t: '每分钟扫一次表：找出待付款、已过期的，每次取 500 条，带条件改成已取消。', s: 2, big: '一天扫 1440 次', r: '10 万单平均每秒才 1 单多，同时在等的不到三千。==最简单的办法刚好够用==，还不会漏。' },
        { t: '下单时发一条延迟 30 分钟的消息。', s: 1, big: '能用，多养一套系统', r: '更准时，但用户并不需要。如果公司本来没有消息队列，为这点量引入它不划算。' },
        { t: '每个订单开一个线程，睡 30 分钟再检查。', s: 0, big: '重启一次，全忘了', r: '几千个线程一直占着内存，而且只要重启，所有闹钟都没了。' },
      ] },
      { q: '「业务涨到一天一千万单，扫表越来越慢了。」', opts: [
        { t: '换成延迟消息，到点一单一单地提醒；扫表保留，改成几分钟一次，专门捡漏。', s: 2, big: '准时，而且不漏', r: '每秒一百多单，==主路准时，兜底不漏==，两边各做自己擅长的事。' },
        { t: '监听 Redis 的键过期，到期就处理。', s: 0, big: '一次发布，漏了一千多单', r: '发布重启花了十秒，这十秒里过期的订单没有人收到通知，也不会再通知第二次。' },
        { t: '扫得更勤一点，每秒扫一次。', s: 1, big: '数据库一直在忙', r: '有合适的索引也能撑住，但每一秒都在和正常下单抢数据库。这条路走不远。' },
      ] },
      { q: '「消息到了，正好用户刚付完款，怎么保证不会误取消？」', opts: [
        { t: '更新时带上条件：状态还是待付款，才改成已取消。影响 0 行就什么都不做。', s: 2, big: '误取消 0 单', r: '两边都去抢同一行，数据库保证只有一个成功。==把判断写进更新语句==，和扣库存是同一个道理。' },
        { t: '先查一下状态，是待付款再改成已取消。', s: 0, big: '付了钱，订单没了', r: '查完到改之间有空隙，付款通知正好在这个空隙里到了。' },
        { t: '用分布式锁把订单锁住再处理。', s: 1, big: '可行，但要处处记得加', r: '付款回调、用户取消、客服操作都要用同一把锁，漏掉一处就前功尽弃。' },
      ] },
      { q: '「订单已经取消了，才收到付款成功的通知。」', opts: [
        { t: '先记下这笔付款。有货就重新占住并恢复订单，没货就自动退款。以后取消之前先调支付平台关单。', s: 2, big: '钱货两清', r: '补救和预防都说到了。==涉及钱的通知，永远不能忽略==。' },
        { t: '订单已经取消了，直接忽略这个通知。', s: 0, big: '用户报警了', r: '钱扣了，货没有，页面上还查不到订单。' },
        { t: '直接把订单改回已付款。', s: 1, big: '多卖了 1 件', r: '库存在取消时已经还回去，而且被别人买走了。恢复之前要先重新占住库存。' },
      ] },
      { q: '「零点活动有五十万单，会在同一秒到期。」', opts: [
        { t: '页面先按到期时间显示已取消；后台限速处理，几分钟内做完；下单时的截止时间加一点随机。', s: 2, big: '没有人感觉到', r: '分清==用户看到的和后台做的==，后台就有了从容处理的时间。' },
        { t: '临时加几十台消费者，尽快处理完。', s: 1, big: '数据库被自己人打满', r: '消费者是变多了，但都在改同一个数据库，瓶颈只是换了个地方。' },
        { t: '写一条更新语句，把五十万单一次改完。', s: 0, big: '订单表被锁住 40 秒', r: '一个事务锁住五十万行，这段时间谁也付不了款；中途失败还要全部回滚。' },
      ] },
    ],
    end: '主路要快，兜底要稳，改状态要带条件。',
  });
})();
