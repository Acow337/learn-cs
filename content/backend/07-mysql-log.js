(() => {
  const CS = window.CS, { el, inline } = CS;

  CS.chapter({
    id: 'mysql-log', line: 'B', no: 7, freq: 3,
    name: '日志、复制与分库分表', short: '日志与复制', en: 'Logs, Replication & Sharding', kw: 'redo log binlog undo log 两阶段提交 WAL 刷盘 sync_binlog 组提交 checkpoint 脏页 Buffer Pool 主从复制 半同步 主从延迟 读写分离 分库分表 分片键 崩溃恢复',
    sum: '在更新的每一步拔掉电源，看数据库怎么保证不丢不乱。',
    lead: '数据库最核心的承诺是：**告诉你成功了，就一定不会丢**。但每次都把数据页写回磁盘又太慢。解决办法是==先写日志，再慢慢写数据==。这一站跟着一条 UPDATE 走完全程，并在每个关键时刻断一次电。',
    tldr: [
      '**redo log**：InnoDB 的物理日志，循环写，用于**崩溃恢复**；**binlog**：Server 层的逻辑日志，追加写，用于**复制和按时间点恢复**；**undo log**：旧版本，用于**回滚和 MVCC**。',
      'WAL：先顺序写日志，再择机刷脏页，==把随机写变成顺序写==。',
      '两阶段提交：redo prepare → 写 binlog → redo commit，保证**两份日志一致**。',
      '崩溃恢复规则：redo 是 prepare 状态时，==看 binlog 完不完整==，完整就提交，否则回滚。',
      '「双 1」配置：{innodb_flush_log_at_trx_commit=1}、{sync_binlog=1}，断电也不丢已提交的事务。',
      '主从复制：主库 dump 线程 → 从库 I/O 线程写 relay log → SQL 线程回放。',
      '主从延迟常见原因：大事务、从库单线程回放、从库压力大。刚写完就读，要读主库。',
      '分库分表是最后的手段，难点在**分片键的选择**、跨分片查询和扩容。',
    ],
    body: String.raw`
## 三种日志，各管一件事

| | redo log | binlog | undo log |
|---|---|---|---|
| 属于 | InnoDB 引擎 | Server 层，所有引擎都有 | InnoDB 引擎 |
| 记录什么 | 某个页的某处改成了什么（物理） | 做了什么修改（逻辑） | 修改前的样子（逻辑） |
| 写法 | 固定大小，==循环覆盖== | 写满就换新文件，==一直追加== | 存在 undo 表空间，不用了就清理 |
| 用途 | 崩溃恢复 | 主从复制、恢复到任意时间点 | 回滚、MVCC |
| 能单独做备份恢复吗 | 不能，旧的会被覆盖 | 能，配合全量备份 | 不能 |

## 一条 UPDATE 的完整旅程

先选「不断电」走一遍，再分别在三个时刻断电，看恢复后数据是什么。

@demo update-flow

:::why 为什么必须两阶段提交
两份日志各写各的，中间断电就会不一致：

- **先写 redo 再写 binlog**：中间断电，主库恢复后有这次修改，binlog 里没有，==从库少一条数据==。
- **先写 binlog 再写 redo**：中间断电，主库没有这次修改，从库却执行了，==从库多一条数据==。

两阶段提交让「binlog 是否写完整」成为唯一的裁判，两边一定一致。
:::

## 日志写到哪一步才算安全

日志要经过三个地方：MySQL 进程的内存、操作系统的页缓存、磁盘。参数决定提交时推到哪一步。

@demo flush-policy

| {innodb_flush_log_at_trx_commit} | 提交时做什么 | MySQL 崩溃 | 断电 |
|---|---|---|---|
| **1**（默认） | 写入并 {fsync} 到磁盘 | 不丢 | 不丢 |
| 2 | 只写到页缓存，每秒 fsync | 不丢 | 丢约 1 秒 |
| 0 | 什么都不做，每秒写入并 fsync | 丢约 1 秒 | 丢约 1 秒 |

{sync_binlog} 同理：1 表示每次提交都 fsync，N 表示攒 N 个事务再刷。核心业务用「双 1」。fsync 很慢，所以 MySQL 用**组提交**：==把同一时刻提交的多个事务合并成一次 fsync==，并发越高，分摊下来越便宜。

## MySQL 为什么会突然「抖一下」

redo log 是一个环。{write pos} 往前写，{checkpoint} 跟在后面擦。擦之前必须先把对应的脏页写回磁盘。追上了会怎样？

@demo redo-ring

触发刷脏页的四种情况：redo log 快写满（==最要避免，所有更新都会停住==）、内存不够要淘汰脏页、系统空闲、正常关闭。应对：调大 redo log 容量，把 {innodb_io_capacity} 设成磁盘的真实能力。

:::deep Buffer Pool 的 LRU 和教科书上不一样
如果用普通 LRU，一次全表扫描就会把热点页全部挤出去。InnoDB 把链表分成两段：前 5/8 是**年轻代**，后 3/8 是**老年代**。新读入的页先放老年代头部，==在里面待超过 1 秒后再次被访问，才晋升到年轻代==。全表扫描的页在短时间内被读完就不再用，始终留在老年代，很快被淘汰。
:::

## 主从复制

@demo repl

**从库怎么会落后主库？**

- 主库上一个跑了 10 分钟的大事务，从库也要跑 10 分钟，==大事务要拆小==。
- 从库单线程回放，主库却是多线程写入。5.6 只能按库并行；5.7 起同一批提交的事务可以并行回放；8.0 的 WRITESET 更进一步，只要两个事务没改同一行就能并行。
- 从库承担了太多分析类查询，或者机器配置更差。

**刚下单就查不到订单怎么办？** 关键读请求走主库；写完后的短时间内该用户都读主库；或者等从库追到指定 GTID 再读（{WAIT_FOR_EXECUTED_GTID_SET}）。

## 分库分表

先把容易的手段用完：优化 SQL 和索引、加缓存、升级硬件、读写分离、归档历史数据。确实不够了再拆。

- **垂直拆分**：按业务拆库，或把大字段拆到另一张表。
- **水平拆分**：同一张表的行分散到多个库表，难点全在**分片键**。

选一个分片键和一种查询，看要访问多少个分片。

@demo sharding

拆分后要面对的问题：

1. **跨分片查询**：分页要从每个分片各取前 N 条再归并，翻得越深越慢。复杂查询同步到 Elasticsearch 或数仓。
2. **全局唯一 ID**：自增主键会重复，改用雪花 ID 等，见 [分布式共识](#distributed)。
3. **分布式事务**：尽量让一个事务内的数据落在同一分片，见 [分布式事务](#dtx)。
4. **扩容**：取模数量改变会导致大量数据搬迁。一开始就分成较多的逻辑分片（例如 1024），再映射到物理库，==扩容时只移动整个逻辑分片==。或者直接用 TiDB 这类分布式数据库。
`,
    myths: [
      { s: 'redo log 和 binlog 功能重复，只保留一个就够了。', v: false, w: 'redo log 循环覆盖，不能做归档和复制；binlog 不记录数据页的状态，无法知道哪些修改已经落盘，单靠它做不了崩溃恢复。' },
      { s: '事务提交成功时，修改后的数据页已经写到磁盘了。', v: false, w: '提交时落盘的是 redo log 和 binlog。数据页还在内存里（脏页），之后由后台线程刷回。' },
      { s: '主从复制配好了，就不用再做备份。', v: false, w: '主库上误执行 {DROP TABLE}，几毫秒后从库也会执行。==复制解决的是可用性，备份解决的是误操作==。需要全量备份加 binlog，或专门的延迟从库。' },
      { s: '半同步复制能保证从库的数据和主库完全一致。', v: false, w: '它只保证至少一个从库**收到**了日志（写入 relay log），不保证已经执行完。而且等待超时后会自动退化成异步。' },
    ],
    qa: [
      { lv: 3, q: 'redo log 和 binlog 有什么区别？', a: '- 层次：redo 是 InnoDB 特有；binlog 是 Server 层，所有引擎可用\n- 内容：redo 是物理日志，记录页的修改；binlog 是逻辑日志，记录行的变化或 SQL\n- 写法：redo 循环写；binlog 追加写\n- 用途：redo 用于崩溃恢复；binlog 用于复制和恢复到指定时间点', f: [
        { q: 'redo log 记的是物理修改，为什么比直接写数据页快？', a: '数据页 16 KB 且位置分散，是==随机写==；redo log 每条只有几十到几百字节，在文件里==顺序写==，还能把多个事务合并成一次 fsync。' },
        { q: '既然有了 redo log，为什么还需要 doublewrite？', a: 'redo log 记录的是「页内某处改成什么」，前提是页本身完整。如果写 16 KB 页时断电，只写了一半，页就损坏了，无法应用 redo。双写缓冲先把整页顺序写到一块专用区域，再写到真正的位置，损坏时用它恢复。' },
      ] },
      { lv: 3, q: '什么是两阶段提交？为什么需要？', a: '事务提交时：先写 redo log 并标记 prepare；再写 binlog；最后把 redo log 标记为 commit。\n\n目的是让 redo log 和 binlog 保持一致，否则崩溃后主库和从库（或用 binlog 恢复出的库）会不一致。\n\n恢复时：redo 是 commit 状态直接提交；是 prepare 状态则检查 binlog 是否完整，完整就提交，不完整就回滚。', f: [
        { q: '怎么判断 binlog 是否完整？又怎么和 redo log 对应起来？', a: 'ROW 格式的 binlog 事务末尾有一个 XID event，有它就是完整的，另外还有校验和。两份日志里都记录了同一个 **XID**，恢复时用它对应。' },
        { q: '为什么 binlog 写完就算成功，而不是等 redo commit？', a: '因为 binlog 一旦写完，就可能已经被传到从库执行了，主库必须承认这个事务，才能保持一致。' },
      ] },
      { lv: 3, q: 'MySQL 主从复制的原理是什么？', a: '1. 主库提交事务时写 binlog\n2. 从库的 I/O 线程连接主库，主库的 dump 线程把 binlog 推送过来\n3. 从库 I/O 线程写入 relay log\n4. 从库 SQL 线程（可并行）读取 relay log 并重放\n\n模式有异步、半同步、组复制（基于 Paxos 类协议）。', f: [
        { q: '主从延迟怎么监控？Seconds_Behind_Source 可靠吗？', a: '不完全可靠。它是用当前时间减去正在回放的事件时间，如果网络断了、I/O 线程收不到日志，可能显示 0。更可靠的做法是心跳表：主库每秒写入时间戳，从库比较差值。' },
        { q: '半同步的 AFTER_SYNC 和 AFTER_COMMIT 有什么区别？', a: 'AFTER_COMMIT 在主库引擎提交后才等 ACK，此时其他会话已经能读到数据，主库宕机切换后数据又消失，出现幻象。**AFTER_SYNC**（5.7 起默认，又叫无损半同步）在==写完 binlog、引擎提交之前==等待 ACK，避免了这个问题。' },
      ] },
      { lv: 2, q: '什么时候需要分库分表？怎么选分片键？', a: '- **分表**解决单表数据量过大：索引太深、DDL 太慢\n- **分库**解决单库连接数、磁盘、写入 QPS 不够\n\n分片键要满足：绝大多数查询都带着它、数据分布均匀、不会变更。电商订单常用 user_id。', f: [
        { q: '按 user_id 分片后，怎么按订单号查询？', a: '**基因法**：生成订单号时，把 user_id 的后几位（决定分片的那几位）嵌入订单号末尾。这样用订单号同样能算出分片。商家维度的查询则再冗余一份按 seller_id 分片的数据，通过 binlog 异步同步。' },
        { q: '不停机怎么从单库迁移到分库？', a: '双写方案：1. 新旧库同时写，以旧库为准；2. 后台迁移历史数据；3. 持续校验并修复差异；4. 灰度把读流量切到新库；5. 停写旧库。每一步都能回退。也可以用 binlog 订阅工具做增量同步代替双写。' },
      ] },
      { lv: 2, q: 'binlog 有哪几种格式？', a: '- STATEMENT：记录 SQL 原文，体积小；{NOW()}、{UUID()}、{LIMIT} 不带排序等会导致主从不一致\n- **ROW**：记录每一行修改前后的值，准确，体积大；默认格式\n- MIXED：由 MySQL 自动选择\n\nROW 还有个好处：可以反向解析，==用来恢复误删的数据==。' },
      { lv: 1, q: '误删了一张表的数据，怎么恢复？', a: '1. 立即止损，防止继续写入\n2. 如果是误 DELETE 或 UPDATE 且为 ROW 格式：用工具（如 binlog2sql）解析出反向 SQL 执行\n3. 如果是 DROP 或 TRUNCATE：取最近一次全量备份恢复到临时实例，再重放备份点到误操作之前的 binlog，跳过那条语句，最后导回线上\n\n预防：权限控制、SQL 审核、延迟从库、定期演练恢复。' },
    ],
    refs: [['MySQL 8.4：redo log', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-redo-log.html'], ['MySQL 8.4：binlog', 'https://dev.mysql.com/doc/refman/8.4/en/binary-log.html'], ['MySQL 8.4：半同步复制', 'https://dev.mysql.com/doc/refman/8.4/en/replication-semisync.html'], ['MySQL 8.4：Buffer Pool', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-buffer-pool.html']],
  });

  /* ---------- 更新流程 ---------- */
  CS.demo('update-flow', {
    title: 'balance 从 100 改成 200', size: [920, 480],
    options: [{ key: 'c', label: '断电时机', choices: [['no', '不断电'], ['a', 'redo 刚写完'], ['b', 'binlog 刚写完'], ['c', '提交之后']] }],
    intro: '上面是内存，断电就清空；下面是磁盘，断电不丢。',
    setup(s) {
      s.box(460, 36, 560, 36, { label: 'UPDATE account SET balance = 200 WHERE id = 1; COMMIT;', mono: true, size: 14.5, tone: 'yellow' });
      s.n.pm = s.panel(40, 76, 840, 150, '内存（断电即失）', { tone: 'blue' }); s.panel(40, 256, 840, 160, '磁盘（断电不丢）', { tone: 'gray' });
      s.n.bp = s.box(180, 158, 220, 66, { label: '（空）', sub: 'Buffer Pool 数据页', tone: 'gray', size: 17, subMono: false }); s.n.un = s.box(460, 158, 220, 66, { label: '（空）', sub: 'undo log', tone: 'gray', size: 15, subMono: false }); s.n.rb = s.box(740, 158, 220, 66, { label: '（空）', sub: 'redo log buffer', tone: 'gray', size: 15, subMono: false });
      s.n.df = s.box(180, 344, 220, 66, { label: 'balance = 100', sub: '数据文件', tone: 'blue', size: 17, subMono: false }); s.n.bl = s.box(460, 344, 220, 66, { label: '（空）', sub: 'binlog 文件', tone: 'gray', size: 15, subMono: false }); s.n.rd = s.box(740, 344, 220, 66, { label: '（空）', sub: 'redo log 文件', tone: 'gray', size: 15, subMono: false });
      s.n.say = s.text(460, 450, '', { size: 16.5, weight: 700 });
      s.crash = async () => { s.n.say.label('断电！内存全部清空').tone('red'); [s.n.bp, s.n.un, s.n.rb].forEach(b => b.label('（空）').tone('gray')); s.n.bp.sub('Buffer Pool 数据页'); s.n.pm.tone('red'); if (!s.instant) await s.n.pm.shake(); await s.wait(300); };
    },
    steps: o => {
      const S = [
        { t: '把数据页读进内存', d: '执行器先让引擎找到 id = 1 这一行。如果所在的页不在 Buffer Pool，就从磁盘读进来。之后的所有修改都在内存里进行。', async run(s) { await s.fly(s.n.df, s.n.bp, { label: '16 KB 的页', tone: 'blue', ms: 800 }); s.n.bp.label('balance = 100').tone('blue'); } },
        { t: '先记下旧值：undo log', d: '万一要回滚，就靠它恢复成 100。其他事务的快照读也可能还需要这个旧版本。', async run(s) { await s.fly(s.n.bp, s.n.un, { label: '旧值 100', tone: 'purple', ms: 600 }); s.n.un.label('原来是 100').tone('purple'); } },
        { t: '修改内存中的页，它变成了脏页', d: '==内存是 200，磁盘还是 100==，两边不一致，所以叫脏页。同时把「哪一页哪个位置改成了什么」写进 redo log buffer。', async run(s) { s.n.bp.label('balance = 200').tone('red').sub('Buffer Pool，脏页'); if (!s.instant) await s.n.bp.pulse(1); await s.fly(s.n.bp, s.n.rb, { arc: 40, label: '页 5 偏移 80 → 200', tone: 'orange', ms: 800 }); s.n.rb.label('页 5 偏移 80 → 200').tone('orange'); } },
        { t: '提交第一步：redo log 落盘，标记 prepare', d: '{COMMIT} 从这里开始。顺序写入几十个字节，再 fsync。', async run(s) { await s.fly(s.n.rb, s.n.rd, { label: 'redo', tone: 'orange', ms: 700 }); s.n.rd.label('→ 200　prepare').tone('yellow'); } },
      ];
      const bin = { t: '提交第二步：binlog 落盘', d: '记录「id = 1 这一行从 100 变成 200」。==写完这一步，事务就算成功了==，从库随时可能读到它。', async run(s) { await s.fly([460, 230], s.n.bl, { label: 'binlog', tone: 'green', ms: 600 }); s.n.bl.label('100 → 200　完整').tone('green'); } };
      const cm = { t: '提交第三步：redo log 改成 commit', d: '向客户端返回成功。注意==数据文件里还是 100==，但已经不怕断电了。', async run(s) { s.n.rd.label('→ 200　commit').tone('green'); if (!s.instant) await s.n.rd.pulse(1); s.n.say.label('提交成功').tone('green'); } };
      const cr = d => ({ t: '断电', d, run: s => s.crash() });
      if (o.c === 'a') return [...S, cr('此时 redo log 是 prepare，binlog 还没写。'), { t: '重启恢复：binlog 不完整，回滚', d: '发现一条 prepare 状态的 redo log，用事务的 XID 去 binlog 里找，==没找到==，于是回滚。从库也没收到，两边一致都是 100。客户端没收到成功的响应，所以不算丢数据。', async run(s) { await s.fly(s.n.rd, s.n.bl, { label: 'XID 在吗？', tone: 'yellow', ms: 800 }); s.cross(460, 296); s.n.rd.label('回滚').tone('red'); s.n.say.label('恢复后 balance = 100，主从一致').tone('green'); } }];
      if (o.c === 'b') return [...S, bin, cr('此时 redo log 还是 prepare，但 binlog 已经完整写入。'), { t: '重启恢复：binlog 完整，提交', d: '用 XID 在 binlog 里==找到了完整的记录==，说明从库可能已经执行，主库必须跟上。于是用 redo log 把 200 重新应用到数据页。', async run(s) { await s.fly(s.n.rd, s.n.bl, { label: 'XID 在吗？', tone: 'yellow', ms: 800 }); s.check(460, 296); s.n.rd.label('→ 200　commit').tone('green'); await s.fly(s.n.rd, s.n.df, { label: '重做', tone: 'orange', ms: 900, arc: 60 }); s.n.df.label('balance = 200').tone('green'); s.n.say.label('恢复后 balance = 200，主从一致').tone('green'); } }];
      if (o.c === 'c') return [...S, bin, cm, cr('脏页还没来得及写回，数据文件里仍是旧值 100。'), { t: '重启恢复：直接重做', d: 'redo log 已经是 commit，把修改重新应用到数据页即可。==这就是「提交了就不会丢」的底气==。', async run(s) { await s.fly(s.n.rd, s.n.df, { label: '重做', tone: 'orange', ms: 900, arc: 60 }); s.n.df.label('balance = 200').tone('green'); s.n.say.label('恢复后 balance = 200，一点没丢').tone('green'); } }];
      return [...S, bin, cm, { t: '以后再说：后台线程刷脏页', d: '等到合适的时机，后台线程才把脏页写回数据文件。同一页被改了一百次，也只需要写一次。', async run(s) { await s.fly(s.n.bp, s.n.df, { label: '脏页', tone: 'red', ms: 900 }); s.n.df.label('balance = 200').tone('green'); s.n.bp.tone('blue').sub('Buffer Pool，干净页'); } }];
    },
  });

  /* ---------- 刷盘策略 ---------- */
  CS.demo('flush-policy', {
    title: '提交时，日志到底写到了哪里', size: [920, 370],
    options: [{ key: 'p', label: '参数值', choices: [['1', '1'], ['2', '2'], ['0', '0']] }, { key: 'c', label: '故障', choices: [['mysql', 'MySQL 崩溃'], ['power', '机器断电']] }],
    intro: '客户端已经收到「提交成功」，这时发生故障，日志还在不在？',
    setup(s) {
      s.n.a = s.panel(40, 60, 250, 200, 'MySQL 进程内存', { tone: 'blue' }); s.n.b = s.panel(335, 60, 250, 200, '操作系统页缓存', { tone: 'purple' }); s.n.c = s.panel(630, 60, 250, 200, '磁盘', { tone: 'gray' });
      s.text(312, 40, 'write()', { mono: true, size: 14, weight: 600 }); s.text(607, 40, 'fsync()', { mono: true, size: 14, weight: 600 });
      s.d.p = []; s.n.say = s.text(460, 316, '', { size: 17, weight: 700 }); s.X = [165, 460, 755];
      s.add = (i, col) => { const n = s.box(s.X[col], 114 + i * 46, 190, 36, { label: '事务 ' + (i + 1) + ' 的 redo', tone: 'orange', size: 14.5 }); n.col = col; s.d.p.push(n); return s.instant ? null : n.pop(240); };
      s.mv = (n, col) => { n.col = col; return n.to({ x: s.X[col] }, 420); };
    },
    steps: o => {
      const to = { 1: 2, 2: 1, 0: 0 }[o.p];
      const lost = o.c === 'power' ? to < 2 : to < 1;
      return [
        { t: '事务 1 提交', d: { 1: '参数为 1：写入页缓存，并立即 {fsync} 强制落盘，==等磁盘确认后才返回成功==。', 2: '参数为 2：写到操作系统的页缓存就返回，不等磁盘。每秒由后台 fsync 一次。', 0: '参数为 0：什么都不做就返回，日志还在 MySQL 自己的内存里。每秒由后台写一次。' }[o.p], async run(s) { await s.add(0, 0); for (let c = 1; c <= to; c++) await s.mv(s.d.p[0], c); s.n.say.label('客户端收到：提交成功').tone('green'); } },
        { t: '事务 2、3 也提交了', d: { 1: '每次都要等 fsync，机械盘约 10 毫秒，SSD 约 0.1 毫秒到 1 毫秒。组提交会把它们合并。', 2: '几乎是写内存的速度。', 0: '最快，也最危险。' }[o.p], async run(s) { for (const i of [1, 2]) { await s.add(i, 0); for (let c = 1; c <= to; c++) await s.mv(s.d.p[i], c); } } },
        { t: o.c === 'mysql' ? 'MySQL 进程崩溃' : '整台机器断电', d: o.c === 'mysql' ? '进程的内存没了。但==页缓存属于操作系统==，进程死了它还在，稍后照样会写到磁盘。' : '进程内存和页缓存全部消失，只有磁盘上的留下来。', async run(s) { s.n.a.tone('red'); if (o.c === 'power') s.n.b.tone('red'); if (!s.instant) { s.n.a.shake(); if (o.c === 'power') s.n.b.shake(); } await Promise.all(s.d.p.filter(n => n.col === 0 || (o.c === 'power' && n.col === 1)).map(n => { n.tone('red'); return n.hide(500); })); if (o.c === 'mysql') await Promise.all(s.d.p.filter(n => n.col === 1).map(n => s.mv(n, 2))); } },
        { t: lost ? '三个「成功」的事务丢失了' : '一个都没丢', d: lost ? '==客户端以为成功了，数据却不见了==。最多丢 1 秒左右的事务。只有能容忍丢失的场景（日志、批量导入）才能这样配置。' : (o.p === '1' ? '无论哪种故障都不丢，这是默认值，也是金融、订单等核心业务的唯一选择。' : '日志留在页缓存里，系统正常运转就能落盘。但换成断电就会丢，切换上面的选项看看。'), async run(s) { s.n.say.label(lost ? '丢失 3 个已提交的事务' : '重启后全部恢复').tone(lost ? 'red' : 'green'); if (!s.instant) await s.n.say.pulse(1); } },
      ];
    },
  });

  /* ---------- redo 环 ---------- */
  CS.demo('redo-ring', {
    type: 'sim', title: 'redo log 是一个环', size: [920, 380],
    stats: [{ key: 'u', label: '已占用', tone: 'orange' }, { key: 'tps', label: '实际写入速度', tone: 'blue' }, { key: 'st', label: '停顿累计', tone: 'red' }],
    controls: [{ type: 'range', key: 'w', label: '更新请求', min: 1, max: 12, value: 4 }, { type: 'range', key: 'f', label: '刷脏页的能力', min: 1, max: 12, value: 6 }, { type: 'range', key: 'cap', label: 'redo log 容量', min: 20, max: 100, step: 10, value: 40, fmt: x => x / 10 + ' GB', reset: true }],
    intro: '橙色是还不能覆盖的日志，对应的脏页还没写回磁盘。',
    init(s, v) {
      const d = (s.d = { w: 0, c: 0, t: 0, st: 0, acc: 0, n: 0, rate: 0, last: 0 }); s.R = 122; s.C = [200, 196];
      CS.S('circle', { cx: 200, cy: 196, r: 122, fill: 'none', style: 'stroke:var(--rule);stroke-width:26' }, s.back); d.arc = CS.S('path', { class: 'ln', 'stroke-width': 26, fill: 'none', style: 'stroke:var(--orange-e)' }, s.group(0, 0).el);
      s.n.w = s.chip(0, 0, 'write pos', { tone: 'blue', mono: true, size: 13 }); s.n.c = s.chip(0, 0, 'checkpoint', { tone: 'green', mono: true, size: 13 }); s.n.pc = s.text(200, 188, '', { size: 30, weight: 700 }); s.n.p2 = s.text(200, 218, '已占用', { size: 13, cls: 'mut' });
      d.p = s.plot(470, 60, 410, 230, { xmax: 20, ymax: 13, yt: [0, 4, 8, 12], yl: '每秒完成的更新', xl: '最近 20 秒' }); d.p.line('a', 'blue', { lw: 3 }); d.h = [];
      s.n.say = s.text(675, 352, '', { size: 16, weight: 700 });
    },
    tick(s, dt, v, api) {
      const d = s.d, cap = v.cap, used = d.w - d.c; d.t += dt;
      const busy = used / cap, force = busy > 0.75, fl = Math.min(used, (force ? v.f : v.f * 0.55) * dt); d.c += fl;
      const room = cap - (d.w - d.c), want = v.w * (1 + 0.25 * Math.sin(d.t * 2.1)) * dt, thr = busy > 0.98 ? Math.min(want, fl) : want, can = Math.min(want, room, thr); d.w += can; if (can < want * 0.9) d.st += dt; d.acc += can;
      if (d.t - d.last > 0.2) { d.rate = d.acc / (d.t - d.last); d.acc = 0; d.last = d.t; d.h.push([d.t, d.rate]); while (d.h[0][0] < d.t - 20) d.h.shift(); d.p.L.a.pts = d.h.map(([t, r]) => [t - d.t + 20, r]); d.p.draw('a'); }
      const a0 = (d.c / cap) * Math.PI * 2 - Math.PI / 2, a1 = a0 + Math.min(0.9999, (d.w - d.c) / cap) * Math.PI * 2, P = (a, r) => [s.C[0] + Math.cos(a) * r, s.C[1] + Math.sin(a) * r], p = P(a0, 122), q = P(a1, 122);
      d.arc.setAttribute('d', 'M' + p + 'A122 122 0 ' + (a1 - a0 > Math.PI ? 1 : 0) + ' 1 ' + q); const lw = P(a1, 162), lc = P(a0, 82); s.n.w.set({ x: Math.max(48, Math.min(352, lw[0])), y: Math.max(14, Math.min(366, lw[1])) }); s.n.c.set({ x: lc[0], y: lc[1] + (Math.abs(lc[1] - 196) < 40 ? (lc[1] >= 196 ? 44 : -44) : 0) });
      const pc = Math.round(((d.w - d.c) / cap) * 100); s.n.pc.label(pc + '%').tone(pc > 90 ? 'red' : pc > 70 ? 'orange' : 'green'); d.arc.style.stroke = pc > 90 ? 'var(--red-e)' : 'var(--orange-e)';
      api.stat('u', pc + '%'); api.stat('tps', d.rate.toFixed(1)); api.stat('st', d.st.toFixed(1) + ' 秒');
      const S = pc > 97 ? ['环写满了，更新被迫停下等刷盘', 'red'] : pc > 75 ? ['占用过高，全力刷脏页', 'orange'] : ['正常：后台悠闲地刷', 'green']; if (d.sy !== S[0]) { d.sy = S[0]; s.n.say.label(S[0]).tone(S[1]); }
      const m = v.w > v.f ? '写入比刷盘快，==迟早会追上==。曲线掉下来的那一刻，就是线上看到的「平时很快，突然卡几秒」。把容量调大只能推迟，不能避免。' : '刷盘跟得上写入，环永远不会满。把「更新请求」拉到 10 试试。'; if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- 主从复制 ---------- */
  CS.demo('repl', {
    title: '主库宕机，数据会不会丢', size: o => [920, o.m === 'semi' ? 464 : 456],
    options: [{ key: 'm', label: '复制方式', choices: [['async', '异步（默认）'], ['semi', '无损半同步']] }],
    intro: '客户端提交一个事务，随后主库宕机，从库被提升为新主库。',
    setup(s) { s.d.q = s.seq([{ id: 'c', x: 150, label: '客户端', side: -1, icon: 'laptop', tone: 'blue' }, { id: 'm', x: 450, label: '主库', side: 1, icon: 'db', tone: 'orange' }, { id: 'r', x: 780, label: '从库', side: 1, icon: 'db', tone: 'green' }], { top: 40, slope: 16, gap: 18 }); s.d.q.state('m', '运行', 'orange'); s.d.q.state('r', '运行', 'green'); },
    steps: o => o.m === 'async' ? [
      { t: '主库写完 binlog 就提交并返回', d: '==完全不管从库有没有收到==。延迟最低，也是默认方式。', async run(s) { const q = s.d.q; await q.msg('c', 'm', 'COMMIT', { sub: '余额 +100', tone: 'blue' }); q.note('m', '写 binlog → 引擎提交', { side: -1 }); await q.adv(34); await q.msg('m', 'c', '成功', { tone: 'orange' }); } },
      { t: '正常情况：dump 线程随后推送 binlog', d: '从库的 I/O 线程收下后写进 **relay log**，SQL 线程再读出来执行。通常只落后几毫秒。', async run(s) { const q = s.d.q; await q.msg('m', 'r', 'binlog（上一个事务）', { pk: 'binlog', tone: 'purple' }); q.note('r', 'I/O 线程 → relay log\nSQL 线程 → 执行', { side: -1, size: 12.5, dy: 14 }); await q.adv(46); } },
      { t: '主库在推送之前宕机', d: '刚才那笔 +100 还没发出去。', async run(s) { const q = s.d.q; await q.msg('m', 'r', 'binlog', { tone: 'purple', lost: 0.3 }); q.state('m', '宕机', 'red'); await q.adv(30); } },
      { t: '从库升为主库，+100 不见了', d: '客户端==明明收到了成功==，数据却丢了。异步复制下这个窗口无法消除。', async run(s) { const q = s.d.q; q.state('r', '新主库', 'orange'); await q.adv(20); await q.msg('c', 'r', '查询余额', { tone: 'blue' }); await q.msg('r', 'c', '没有 +100', { tone: 'red' }); } },
    ] : [
      { t: '主库写完 binlog，先不提交', d: '也不给客户端返回，而是等从库的确认。此时其他会话==还看不到==这次修改。', async run(s) { const q = s.d.q; await q.msg('c', 'm', 'COMMIT', { sub: '余额 +100', tone: 'blue' }); q.note('m', '只写 binlog，等待', { side: -1 }); await q.adv(30); await q.msg('m', 'r', 'binlog', { tone: 'purple' }); } },
      { t: '从库写入 relay log 后回复 ACK', d: '注意只是**收到并存下来**，还没执行。收到至少一个 ACK 后，主库才在引擎里提交并返回成功。', async run(s) { const q = s.d.q; q.note('r', '写入 relay log', { side: -1, size: 12.5, dy: 8 }); await q.adv(28); await q.msg('r', 'm', 'ACK', { tone: 'green' }); q.note('m', '引擎提交', { side: 1 }); await q.adv(26); await q.msg('m', 'c', '成功', { tone: 'orange' }); } },
      { t: '主库宕机', d: '任何一个返回成功的事务，==至少有一个从库手里有日志==。', async run(s) { const q = s.d.q; q.state('m', '宕机', 'red'); await q.adv(34); } },
      { t: '从库回放完 relay log，升为主库', d: '+100 还在。代价是每次提交多一个网络往返；从库全部挂掉或太慢时，等待超时（默认 10 秒）会==自动退化为异步==，需要监控这个状态。', async run(s) { const q = s.d.q; q.state('r', '新主库', 'orange'); await q.adv(20); await q.msg('c', 'r', '查询余额', { tone: 'blue' }); await q.msg('r', 'c', '+100 还在', { tone: 'green' }); } },
    ],
  });

  /* ---------- 分片 ---------- */
  CS.demo('sharding', {
    type: 'widget', title: '订单表拆成 8 片，查询要访问几片', intro: '绿色是要访问的分片。访问的分片越多，越慢，也越容易被最慢的那一片拖累。',
    mount(root, api) {
      const v = { k: 'user', q: 'list' }, grid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: '10px', margin: '4px 0 14px' } }), out = el('div'), panel = el('div.d-panel');
      const R = {
        user: { list: [[3], 'user_id = 1003，1003 % 8 = 3，直接定位到一片。==最高频的查询只访问一片==，这是选 user_id 的理由。'], order: ['gene', '普通订单号算不出 user_id，要查全部 8 片。用**基因法**：生成订单号时把 user_id % 8 嵌进末尾，就能直接定位到第 3 片。'], seller: ['all', '一个商家的订单分散在所有分片，要查 8 片再合并。解决办法是==再冗余一份按 seller_id 分片的表==，由 binlog 异步同步。'], page: ['all', '每个分片都要取出前 1010 条，共 8080 条，归并排序后只返回 10 条。页数越深越夸张，应改为按时间游标翻页或走 ES。'] },
        order: { list: ['all', '同一个用户的订单被打散到所有分片，最高频的「我的订单」每次都要查 8 片。'], order: [[6], '按订单号查只访问一片。如果业务几乎只按订单号查（比如支付回调），这样分也可以。'], seller: ['all', '同样要查所有分片。'], page: ['all', '要查所有分片再归并。'] },
        time: { list: ['all', '用户的历史订单分布在各个月份，要查多片。'], order: ['all', '订单号里如果带日期，可以定位到月份；否则要全查。'], seller: ['all', '要跨多个月份查询。'], page: [[7], '最新的订单都在最后一片，翻页只访问一片。但==所有新写入也都集中在这一片==，写入压力完全没有分散，这叫热点问题。适合日志类、按时间归档的数据。'] },
      };
      const draw = () => {
        const [t, w] = R[v.k][v.q], hit = t === 'all' ? [0, 1, 2, 3, 4, 5, 6, 7] : t === 'gene' ? [3] : t; grid.textContent = '';
        for (let i = 0; i < 8; i++) { const on = hit.includes(i), hot = v.k === 'time' && i === 7; grid.append(el('div.t-' + (on ? 'green' : 'gray'), { style: { textAlign: 'center', padding: '12px 4px', borderRadius: '6px', border: '1.5px solid ' + (on ? 'var(--e)' : 'var(--rule)'), background: on ? 'var(--f)' : 'transparent', color: on ? 'var(--x)' : 'var(--ink3)' } }, el('b', { style: { display: 'block', font: '700 17px/1.3 var(--num)' } }, v.k === 'time' ? i + 1 + ' 月' : '分片 ' + i), el('small', v.k === 'time' ? (hot ? '新数据全写这里' : '历史') : v.k + '_id % 8 = ' + i))); }
        out.innerHTML = '<p style="margin:0"><b style="font:700 19px/1.4 var(--num)">访问 ' + hit.length + ' / 8 片</b>' + (t === 'gene' ? '（用了基因法，否则是 8 片）' : '') + '</p><p style="margin:6px 0 0">' + inline(w) + '</p>';
      };
      root.append(grid, out, panel); api.controls(panel, [{ type: 'seg', key: 'k', label: '分片键', choices: [['user', 'user_id'], ['order', 'order_id'], ['time', '按月份']] }, { type: 'seg', key: 'q', label: '查询', choices: [['list', '我的订单'], ['order', '按订单号'], ['seller', '商家的订单'], ['page', '全站第 101 页']] }], v, draw); draw();
    },
  });
})();
