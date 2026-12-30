(() => {
  const CS = window.CS, { el, inline } = CS;

  CS.chapter({
    id: 'mysql-tx', line: 'B', no: 6, freq: 3,
    name: '事务、MVCC 与行锁', short: '事务与 MVCC', en: 'Transactions, MVCC & Row Locks', kw: 'ACID 隔离级别 脏读 不可重复读 幻读 ReadView undo log 当前读 快照读 间隙锁 临键锁 next-key 意向锁 死锁 长事务 RC RR',
    sum: '读不阻塞写是怎么做到的，以及 RR 到底有没有解决幻读。',
    lead: '多个事务同时读写同一份数据，既要结果正确，又不能让大家排队。InnoDB 用了两件武器：==读靠多版本（MVCC），写靠锁==。面试里 90% 的问题，都出在没分清一条语句走的是哪一条路。',
    tldr: [
      '原子性靠 **undo log**，持久性靠 **redo log**，隔离性靠**锁 + MVCC**，一致性是最终目的。',
      '四个级别：读未提交（脏读）→ 读已提交（不可重复读）→ **可重复读（InnoDB 默认）** → 串行化。',
      '普通 {SELECT} 是**快照读**，走 MVCC，不加锁；{FOR UPDATE}、{UPDATE}、{DELETE} 是**当前读**，读最新版本并加锁。',
      'MVCC = 行里的隐藏列 {trx_id}、{roll_ptr} + undo 版本链 + ReadView。',
      '==RC 每次 SELECT 都新建 ReadView，RR 只在第一次创建==，这是两者唯一的本质区别。',
      '行锁加在**索引**上：记录锁、间隙锁、临键锁（左开右闭）。没走索引会锁住所有行。',
      'RR 大部分情况能避免幻读，==但快照读和当前读混用时仍会出现==。',
      '长事务的危害：undo 无法清理、锁迟迟不放、主从延迟。',
    ],
    body: String.raw`
## ACID 各由谁来保证

| 特性 | 含义 | 实现 |
|---|---|---|
| 原子性 A | 要么全做，要么全不做 | **undo log**：记录修改前的样子，回滚时恢复 |
| 一致性 C | 数据始终满足业务约束 | 由另外三者加上应用代码共同保证，==是目的不是手段== |
| 隔离性 I | 并发事务互不干扰 | **锁**（写写）+ **MVCC**（读写） |
| 持久性 D | 提交了就不会丢 | **redo log**，详见 [日志与复制](#mysql-log) |

## 隔离级别：看看各会读到什么

切换隔离级别，同样的操作顺序，事务 A 读到的结果不一样。

@demo iso

| 级别 | 脏读 | 不可重复读 | 幻读 | 做法 |
|---|---|---|---|---|
| 读未提交 RU | 会 | 会 | 会 | 直接读最新值 |
| 读已提交 RC | 不会 | 会 | 会 | 每次查询新建 ReadView |
| 可重复读 RR | 不会 | 不会 | 大部分不会 | 整个事务用同一个 ReadView，加间隙锁 |
| 串行化 | 不会 | 不会 | 不会 | 普通 SELECT 也加共享锁 |

- **脏读**：读到别人==还没提交==的数据，对方一回滚，你读到的就是从未存在过的值。
- **不可重复读**：同一行，两次读到的==值不同==（别人提交了 UPDATE）。
- **幻读**：同样的条件，两次读到的==行数不同==（别人提交了 INSERT）。

:::tip 为什么很多公司把隔离级别改成 RC
间隙锁会让并发插入互相阻塞，也更容易死锁。大多数互联网业务能接受不可重复读，RC 下几乎没有间隙锁，并发更好。Oracle、PostgreSQL、SQL Server 的默认级别也都是 RC。前提是 binlog 使用 ROW 格式，否则主从会不一致。
:::

## MVCC：每一行都有历史版本

InnoDB 的每一行都有两个看不见的列：{DB_TRX_ID}（最后修改它的事务）和 {DB_ROLL_PTR}（指向 undo log 里的上一个版本）。顺着指针就能找到这一行的全部历史。

读的时候该看哪一个版本？由 **ReadView** 决定。切换 RC 和 RR，看第二次读取有什么不同。

@demo mvcc

### ReadView 的判断规则

ReadView 就是「创建快照那一刻，还有哪些事务没提交」。点击任意一个事务号，看它写的版本对我是否可见。

@demo readview

:::warn 三个容易说错的细节
1. **事务号是分配的顺序，不是提交的顺序**。编号小的可能比编号大的晚提交，所以不能只比大小，必须查活跃列表。
2. {BEGIN} 并不会创建快照，==第一条快照读才会==。想立刻创建，用 {START TRANSACTION WITH CONSISTENT SNAPSHOT}。
3. 只读事务不会分配真正的事务号，==第一次写入时才分配==。
:::

## 快照读和当前读

- **快照读**：普通的 {SELECT}。读 ReadView 能看见的历史版本，不加锁，也不会被写操作阻塞。
- **当前读**：{SELECT … FOR UPDATE}、{SELECT … FOR SHARE}、{UPDATE}、{DELETE}、{INSERT}。必须读**最新**版本并加锁，否则会覆盖别人刚提交的修改。

所以在 RR 下会出现一个「反直觉」的现象：明明 SELECT 看到余额是 100，执行 {UPDATE … SET balance = balance - 10} 后却变成了 190。因为 ==UPDATE 是当前读，用的是别人刚提交的 200==。

:::key RR 到底有没有解决幻读
**没有完全解决。**

- 全程用快照读：看不到新插入的行，没有幻读。
- 一开始就用当前读（{FOR UPDATE}）：间隙锁挡住了插入，没有幻读。
- ==先快照读，再当前读==：第一次没加锁，别人插入并提交，第二次就读到了新行。或者你 {UPDATE} 到了那一行，它的 trx_id 变成了你自己，之后的普通 SELECT 也能看见它。

所以需要「先查再写」的业务，第一次查询就应该用 {FOR UPDATE}。
:::

## 行锁锁的是索引，不只是那一行

索引上已有 5、10、15、20 四条记录。选一条语句，红色是被锁住的范围，再试着插入一个值。

@demo gaplock

- **记录锁**：锁住一条索引记录。
- **间隙锁**：锁住两条记录之间的空隙，开区间，只阻止**插入**。间隙锁之间==互不冲突==，两个事务可以同时锁同一个间隙，这正是一类死锁的来源。
- **临键锁**：记录锁 + 前面的间隙，左开右闭，是 RR 下加锁的基本单位。
- 唯一索引等值查询命中时，退化成记录锁；没命中时，退化成间隙锁。

:::case 两个事务都想「没有就插入」，结果死锁
事务 A、B 都执行 {SELECT … WHERE id = 12 FOR UPDATE}，记录不存在，==两个都成功拿到了 (10, 15) 的间隙锁==。接着 A 要插入 12，被 B 的间隙锁挡住；B 也要插入 12，被 A 挡住。死锁。

改法：用唯一索引直接 {INSERT … ON DUPLICATE KEY UPDATE}，或者先抢分布式锁。
:::

**表级的意向锁**：给某行加排他锁前，先在表上加意向排他锁 IX。这样别人想锁全表时，看一眼表上的标记就行，不用逐行检查。意向锁之间互不冲突。
`,
    myths: [
      { s: 'MVCC 完全不需要锁，所以 MySQL 读写都不会阻塞。', v: false, w: 'MVCC 只解决**快照读**和写之间的冲突。写和写之间、当前读和写之间仍然要加锁。' },
      { s: 'InnoDB 的可重复读级别彻底解决了幻读。', v: false, w: '先快照读再当前读，或更新了别人新插入的行，仍会看到幻行。只有串行化能彻底避免，或者从一开始就用 FOR UPDATE。' },
      { s: 'UPDATE 语句的条件没有索引，只会锁住符合条件的那几行。', v: false, w: 'RR 下会扫描整个聚簇索引，==扫到的每一行和每个间隙都被锁上==，相当于锁表。RC 下会在判断不符合后释放，但加锁过程依然存在。线上可以开启 {sql_safe_updates} 防止误操作。' },
      { s: '事务里只要捕获了异常，数据库就会自动回滚。', v: false, w: '数据库只在收到 ROLLBACK、连接断开或死锁时回滚。以 Spring 为例，@Transactional 默认只对 RuntimeException 和 Error 回滚，而且异常被 catch 吞掉后，框架以为一切正常，会照常提交。' },
    ],
    qa: [
      { lv: 3, q: '事务的四个隔离级别分别解决了什么问题？', a: '- 读未提交：什么都没解决\n- 读已提交：解决脏读\n- 可重复读：解决不可重复读，InnoDB 还大部分避免了幻读\n- 串行化：全部解决，代价是并发最低\n\nMySQL InnoDB 默认可重复读，Oracle 和 PostgreSQL 默认读已提交。', f: [
        { q: '为什么 MySQL 默认选了 RR，而不是 RC？', a: '历史原因。早期 binlog 只有 STATEMENT 格式，按提交顺序记录 SQL。RC 下没有间隙锁，主库的执行顺序和从库重放的顺序可能不同，导致==主从数据不一致==。RR 靠间隙锁避免了这个问题。现在用 ROW 格式就没有这个顾虑了。' },
        { q: '不可重复读和幻读有什么区别？', a: '不可重复读针对**同一行的值**，由 UPDATE 或 DELETE 引起，锁住那一行就能避免。幻读针对**行的数量**，由 INSERT 引起，行还不存在，没法锁它，只能锁间隙。' },
      ] },
      { lv: 3, q: 'MVCC 是怎么实现的？', a: '三部分：\n\n1. 每行的隐藏列：trx_id 记录最后修改的事务，roll_ptr 指向上一个版本\n2. undo log 把历史版本串成链表\n3. ReadView 记录创建时的活跃事务列表 m_ids、最小活跃 id、下一个要分配的 id\n\n读取时从最新版本开始，按规则判断是否可见，不可见就沿着链表往前找。', f: [
        { q: 'RC 和 RR 在 MVCC 上有什么区别？', a: '只有 ReadView 的创建时机不同：RC 每条 SELECT 都新建，所以能看到其他事务新提交的；RR 只在第一次快照读时创建，之后一直复用。' },
        { q: 'undo log 什么时候可以删除？', a: '当没有任何 ReadView 还需要它时，由 purge 线程清理。所以==一个长时间不提交的事务，会让它之后产生的所有 undo 都无法清理==，表空间不断膨胀，查询也要沿着很长的版本链往前找。' },
        { q: '二级索引里没有 trx_id，怎么判断可见性？', a: '二级索引的每个页记录了最后修改它的最大事务 id。如果比 ReadView 的最小活跃 id 还小，整页都可见；否则就要==回表到聚簇索引去判断==，所以有时覆盖索引也免不了回表。' },
      ] },
      { lv: 3, q: 'MySQL 有哪些锁？', a: '- 全局锁：{FLUSH TABLES WITH READ LOCK}，用于全库备份\n- 表级：表锁、**元数据锁 MDL**、意向锁、自增锁\n- 行级（InnoDB）：记录锁、间隙锁、临键锁、插入意向锁\n\n按模式分：共享锁 S 和排他锁 X。', f: [
        { q: '什么是元数据锁？为什么给小表加个字段会把整个库拖垮？', a: '任何增删改查都会自动加 MDL 读锁，修改表结构要加 MDL 写锁。如果有一个长事务一直持有读锁，==ALTER 就会等待，而它后面所有新来的查询又都在等 ALTER==，连接瞬间堆满。处理：先杀掉长事务，给 DDL 设置 {lock_wait_timeout}，或用 gh-ost、pt-osc 这类在线工具。' },
        { q: '什么时候行锁会变成锁住整张表？', a: 'InnoDB 没有「锁升级」机制。但条件没走索引时会扫描全表，把每一行都加上锁，==效果等同于锁表==。' },
      ] },
      { lv: 2, q: '数据库死锁了怎么办？怎么预防？', a: 'InnoDB 会主动检测等待关系图，发现环就回滚代价较小的事务，应用收到 1213 错误后应当重试。\n\n预防：按固定顺序访问表和行；批量更新前先按主键排序；事务尽量短；条件走索引以缩小加锁范围；用 RC 减少间隙锁。', f: [
        { q: '一个热点行被大量并发更新，CPU 飙高，为什么？', a: '每个等锁的事务都要做死锁检测，n 个线程等同一行，总代价接近 n²。解决：在应用层或网关控制并发度；把热点行==拆成多行==（库存分成 10 份）；用 Redis 先扣减再异步落库。' },
      ] },
      { lv: 2, q: '长事务有什么危害？怎么发现？', a: '- undo log 无法清理，占用空间，版本链变长拖慢查询\n- 持有的锁长时间不释放，阻塞他人\n- 占用连接\n- 从库要等主库提交后才能执行，造成主从延迟\n\n查 {information_schema.innodb_trx} 里 {trx_started} 很早的事务。', f: [
        { q: '代码里怎么避免长事务？', a: '事务里不要做 RPC、HTTP、文件读写；把查询和计算放到事务外；大批量更新分批提交；用编程式事务精确控制范围，而不是在整个方法上加注解。' },
      ] },
    ],
    refs: [['MySQL 8.4：事务隔离级别', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html'], ['MySQL 8.4：InnoDB 锁', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking.html'], ['MySQL 8.4：多版本', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-multi-versioning.html'], ['A Critique of ANSI SQL Isolation Levels', 'https://www.microsoft.com/en-us/research/publication/a-critique-of-ansi-sql-isolation-levels/']],
  });

  /* ---------- 隔离级别 ---------- */
  CS.demo('iso', {
    title: '同样的操作，不同的隔离级别', size: [920, 470],
    options: [{ key: 's', label: 'B 做什么', choices: [['row', '修改一行'], ['ins', '插入一行']] }, { key: 'l', label: '级别', choices: [['ru', 'RU'], ['rc', 'RC'], ['rr', 'RR'], ['se', '串行化']], value: 'rr' }],
    intro: '事务 A 在读，事务 B 在写。注意 A 每次读到的结果。',
    setup(s, o) {
      s.n.a = s.host(190, 44, 'user', { tone: 'blue', k: 0.9 }); s.text(222, 44, '事务 A', { size: 17, weight: 700, tone: 'blue', anchor: 'start' }); s.n.b = s.host(690, 44, 'user', { tone: 'orange', k: 0.9 }); s.text(722, 44, '事务 B', { size: 17, weight: 700, tone: 'orange', anchor: 'start' });
      s.n.db = s.box(460, 74, 196, 84, { label: o.s === 'row' ? 'balance = 100' : '2 行', sub: '已提交', tone: 'yellow', size: 18, subMono: false }); s.d.y = 152;
      s.st = async (w, sql, res, tone) => { const x = w === 'a' ? 210 : 710, b = s.box(x, s.d.y, 380, res == null ? 34 : 48, { label: sql, sub: res, mono: true, size: 13.5, subSize: 13, subMono: false, tone: tone || (w === 'a' ? 'blue' : 'orange'), r: 6 }); s.d.y += 52; if (!s.instant) await b.pop(260); return b; };
      s.db = (t, sub, tone) => { s.n.db.label(t).sub(sub).tone(tone); if (!s.instant) s.n.db.pulse(1, 1.06); };
      s.end = (t, tone) => { const c = s.text(460, 446, t, { size: 16, weight: 700, tone }); if (!s.instant) c.pop(); };
    },
    steps: o => {
      const L = o.l, W = { ru: '读未提交', rc: '读已提交', rr: '可重复读', se: '串行化' }[L];
      if (o.s === 'row') {
        const q = 'SELECT balance WHERE id = 1';
        if (L === 'se') return [
          { t: 'A 第一次读：100，并加上共享锁', d: '串行化级别下，==普通 SELECT 也会加共享锁==。', async run(s) { await s.st('a', q, '读到 100，持有共享锁'); } },
          { t: 'B 想修改，被挡住', d: '写需要排他锁，和共享锁冲突，只能等 A 结束。', async run(s) { s.d.w = await s.st('b', 'UPDATE … SET balance = 200', '等待锁……', 'red'); if (!s.instant) await s.d.w.shake(); } },
          { t: 'A 再读多少次都一样', d: '没有任何人能改它。', async run(s) { await s.st('a', q, '读到 100'); await s.st('a', 'COMMIT', '释放锁', 'gray'); } },
          { t: 'A 提交后，B 才能继续', d: '结果绝对正确，代价是读写互相阻塞，并发很差，还容易死锁。实际业务很少使用。', async run(s) { s.d.w.sub('获得锁，执行成功').tone('orange'); s.db('balance = 200', '已提交', 'yellow'); await s.st('b', 'COMMIT', '完成', 'gray'); s.end('没有任何异常，但 B 等了很久', 'green'); } },
        ];
        return [
          { t: 'A 第一次读：100', d: '事务 A 开始，读取余额。', async run(s) { await s.st('a', q, '读到 100'); } },
          { t: 'B 把余额改成 200，但还没提交', d: '数据已经在内存里被改掉了，只是 B 还可能反悔。A 只读不加锁，所以 B 不会被阻塞。', async run(s) { await s.st('b', 'UPDATE … SET balance = 200', '还没提交'); s.db('balance = 200', 'B 未提交', 'red'); } },
          L === 'ru' ? { t: 'A 第二次读：200，这是脏读', d: '==读到了别人没提交的数据==。如果 B 回滚，A 就用一个从未真正存在过的余额做了决定。', async run(s) { await s.st('a', q, '读到 200　← 脏读', 'red'); } } : { t: 'A 第二次读：还是 100', d: W + '通过 MVCC 看到的是 B 修改之前的版本，==既没有脏读，也没有被 B 阻塞==。', async run(s) { await s.st('a', q, '读到 100', 'green'); } },
          { t: 'B 提交', d: '200 成为正式数据。', async run(s) { await s.st('b', 'COMMIT', '生效'); s.db('balance = 200', '已提交', 'yellow'); } },
          L === 'rr' ? { t: 'A 第三次读：仍然是 100', d: 'RR 沿用事务第一次读时创建的快照，==整个事务看到的世界是静止的==。直到 A 提交后重新开始，才能看到 200。', async run(s) { await s.st('a', q, '读到 100', 'green'); s.end('可重复读：三次结果一致', 'green'); } } : { t: 'A 第三次读：200，和第一次不一样', d: (L === 'rc' ? 'RC 每次查询都重新创建快照，所以能看到 B 新提交的结果。' : '') + '同一个事务里，同一行读出两个值，这就是**不可重复读**。对账、生成报表这类需要前后一致的场景要小心。', async run(s) { await s.st('a', q, '读到 200　← 不可重复读', 'red'); s.end(L === 'rc' ? '没有脏读，但有不可重复读' : '脏读和不可重复读都发生了', 'red'); } },
        ];
      }
      const c = 'SELECT COUNT(*) WHERE age > 18';
      if (L === 'se') return [
        { t: 'A 第一次统计：2 行', d: '自动加上共享的临键锁，锁住了这个范围。', async run(s) { await s.st('a', c, '2 行，锁住整个范围'); } },
        { t: 'B 想插入，被挡住', d: '插入的位置落在被锁的间隙里。', async run(s) { s.d.w = await s.st('b', 'INSERT (age = 20)', '等待锁……', 'red'); if (!s.instant) await s.d.w.shake(); } },
        { t: 'A 再统计，还是 2 行', d: '没有幻读。A 提交后 B 才能插入。', async run(s) { await s.st('a', c, '2 行'); await s.st('a', 'COMMIT', '释放锁', 'gray'); s.d.w.sub('获得锁，插入成功').tone('orange'); s.db('3 行', '已提交', 'yellow'); s.end('没有幻读，但写入被阻塞', 'green'); } },
      ];
      return [
        { t: 'A 第一次统计：2 行', d: '普通 SELECT，不加锁。', async run(s) { await s.st('a', c, '2 行'); } },
        { t: 'B 插入一行并提交', d: 'A 没有加锁，B 畅通无阻。', async run(s) { await s.st('b', 'INSERT (age = 20); COMMIT', '生效'); s.db('3 行', '已提交', 'yellow'); } },
        L === 'rr' ? { t: 'A 第二次统计：还是 2 行', d: '快照读，新行的事务号在 ReadView 里不可见。到这里为止，RR 确实没有幻读。', async run(s) { await s.st('a', c, '2 行', 'green'); } } : { t: 'A 第二次统计：3 行，多出了一行', d: '条件一样，凭空多了一行，像幻觉一样，这就是**幻读**。', async run(s) { await s.st('a', c, '3 行　← 幻读', 'red'); s.end('发生幻读', 'red'); } },
        ...(L === 'rr' ? [
          { t: 'A 改用当前读：3 行，幻读出现了', d: '{FOR UPDATE} 必须读最新版本。前面用快照读、现在用当前读，==两次看到的行数就不同了==。所以 InnoDB 的 RR 并没有彻底解决幻读。', async run(s) { await s.st('a', c + ' FOR UPDATE', '3 行　← 幻读', 'red'); } },
          { t: '正确做法：第一次就用 FOR UPDATE', d: '一开始就加锁，临键锁会挡住 B 的插入，从头到尾都是 2 行。凡是「先检查再写入」的逻辑，检查那一步就要用当前读。', async run(s) { s.end('先查再写的业务，第一步就要加锁', 'yellow'); await s.wait(200); } },
        ] : []),
      ];
    },
  });

  /* ---------- MVCC ---------- */
  CS.demo('mvcc', {
    title: '沿着版本链找到我该看的那一版', size: [920, 440],
    options: [{ key: 'm', label: '隔离级别', choices: [['rr', '可重复读 RR'], ['rc', '读已提交 RC']] }],
    intro: '事务 100 和 200 是两个还没提交的写事务，读者想查这一行的 name。',
    setup(s) {
      s.panel(36, 20, 330, 214, 'ReadView（读者的快照）', { tone: 'purple' }); s.d.rv = [['m_ids', '活跃的事务'], ['min_trx_id', '最小的活跃事务'], ['max_trx_id', '下一个要分配的']].map(([k, z], i) => { s.text(54, 66 + i * 56, k, { mono: true, size: 14, weight: 600, anchor: 'start' }); s.text(54, 86 + i * 56, z, { size: 12.5, cls: 'mut', anchor: 'start' }); return s.text(346, 74 + i * 56, '–', { mono: true, size: 17, weight: 700, tone: 'purple', anchor: 'end' }); });
      s.n.r = s.host(80, 292, 'user', { label: '读者', tone: 'blue', k: 1.15 }); s.n.res = s.text(130, 292, '', { size: 16, weight: 700, anchor: 'start' });
      s.text(640, 28, '聚簇索引中的最新行', { size: 13, cls: 'mut' }); s.d.v = []; s.n.why = s.text(36, 392, '', { size: 15, weight: 600, anchor: 'start' });
      s.ver = async (name, trx, tone) => { await Promise.all(s.d.v.map((x, i) => x.to({ y: 72 + (i + 1) * 118 }, 450))); s.d.lk && s.d.lk.forEach(l => l.remove()); const n = s.box(640, 72, 330, 58, { label: "name = '" + name + "'", sub: 'trx_id = ' + trx, tone, size: 17 }); n.trx = trx; n.nm = name; s.d.v.unshift(n); if (!s.instant) await n.pop(); s.d.lk = []; for (let i = 0; i < s.d.v.length - 1; i++) s.d.lk.push(await s.arrow(s.d.v[i], s.d.v[i + 1], { tone: 'gray', dash: true, label: 'roll_ptr', lx: 38, ly: 10, ms: 220 })); };
      s.view = (ids, mn, mx) => { s.d.view = { ids, mn, mx }; s.d.rv[0].label('[' + ids.join(', ') + ']'); s.d.rv[1].label(mn); s.d.rv[2].label(mx); if (!s.instant) s.d.rv.forEach(x => x.pulse(1, 1.1)); };
      s.walk = async () => { const { ids, mn, mx } = s.d.view; let pr = null; for (const n of s.d.v) { const no = n.trx >= mx ? 'trx_id ≥ max，快照之后才出现' : n.trx < mn ? '' : ids.includes(n.trx) ? 'trx_id ' + n.trx + ' 在活跃列表里，还没提交' : ''; const p = [n.x - 200, n.y]; if (pr) pr.remove(); pr = s.packet(p[0], p[1], '查', { tone: no ? 'red' : 'green', size: 13 }); if (!s.instant) await pr.pop(240); s.n.why.label(no ? no + ' → 不可见，看上一版' : 'trx_id ' + n.trx + (n.trx < mn ? ' < min ' + mn : ' 不在活跃列表') + '，早已提交 → 可见').tone(no ? 'red' : 'green'); await s.wait(950); if (!no) { await s.fly(n, s.n.r, { label: n.nm, tone: 'green', ms: 700 }); pr.remove(); return n.nm; } } };
      return s.ver('A', 80, 'gray');
    },
    steps: o => [
      { t: '每一行都带着「谁最后改的」', d: '这一行由事务 80 写入，早已提交。', async run(s) { if (!s.instant) await s.d.v[0].pulse(1); } },
      { t: '事务 100 改成 B，还没提交', d: '新值直接写在原来的位置，==旧版本被移到 undo log==，用 {roll_ptr} 串起来。所以 undo log 有两个用途：回滚，以及提供历史版本。', async run(s) { await s.ver('B', 100, 'orange'); } },
      { t: '读者第一次 SELECT，创建 ReadView', d: '此刻活跃的事务是 100 和 200。从最新版本开始逐个判断：B 是活跃事务写的，看不见；A 可见。', async run(s) { s.view([100, 200], 100, 201); await s.wait(300); const r = await s.walk(); s.n.res.label('第一次读到 ' + r).tone('green'); } },
      { t: '事务 100 提交，事务 200 又改成 C', d: '版本链变成三个。注意 B 现在已经是正式提交的数据了。', async run(s) { s.n.why.label(''); s.d.v[0].tone('green').sub('trx_id = 100，已提交'); await s.wait(200); await s.ver('C', 200, 'orange'); } },
      o.m === 'rr'
        ? { t: '读者第二次 SELECT：沿用旧的 ReadView', d: 'ReadView 里 100 仍被记录为活跃，==哪怕它实际已经提交了==。于是 C、B 都不可见，又读到了 A。两次结果一致。', async run(s) { const r = await s.walk(); s.n.res.label('第二次仍读到 ' + r).tone('green'); } }
        : { t: '读者第二次 SELECT：重新创建 ReadView', d: '==这就是 RC 和 RR 的唯一区别==。新快照里只剩 200 活跃，所以事务 100 提交的 B 变得可见了。两次结果不同。', async run(s) { s.view([200], 200, 201); await s.wait(400); const r = await s.walk(); s.n.res.label('第二次读到 ' + r).tone('red'); } },
    ],
  });

  /* ---------- ReadView 规则 ---------- */
  CS.demo('readview', {
    type: 'widget', title: '这个版本我能看见吗', intro: '我是事务 103。创建快照时，活跃列表 {m_ids = [100, 103, 105]}，{min_trx_id = 100}，下一个要分配的 {max_trx_id = 107}。',
    mount(root) {
      const act = [100, 105], me = 103, out = el('div', { style: { minHeight: '84px' } }), row = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(54px,1fr))', gap: '6px' } });
      const rule = t => t === me ? ['green', '可见', '规则一：{trx_id = creator_trx_id}，是==我自己改的==，当然能看见。'] : t < 100 ? ['green', '可见', '规则二：{trx_id < min_trx_id}，比最早的活跃事务还早，创建快照时==一定已经提交==。'] : t >= 107 ? ['red', '不可见', '规则三：{trx_id ≥ max_trx_id}，创建快照时这个事务==还没出生==。'] : act.includes(t) ? ['red', '不可见', '规则四：落在中间，而且==在活跃列表里==，创建快照时它还没提交。'] : ['green', '可见', '规则五：落在中间，但==不在活跃列表里==，说明它虽然编号较大，却已经提交了。这就是为什么不能只比较大小。'];
      const show = (t, b) => { [...row.children].forEach(x => x.setAttribute('aria-pressed', String(x === b))); const [tone, a, w] = rule(t); out.className = 't-' + tone; out.innerHTML = '<p style="margin:14px 0 4px;font:700 20px/1.4 var(--num);color:var(--x)">trx_id = ' + t + '　' + a + '</p><p style="margin:0">' + inline(w) + '</p>'; };
      for (let t = 97; t <= 109; t++) { const st = t === me ? '自己' : t < 100 ? '已提交' : t >= 107 ? '未来' : act.includes(t) ? '活跃' : '已提交'; const b = el('button.t-' + (t === me ? 'blue' : t >= 107 ? 'gray' : act.includes(t) ? 'red' : 'green'), { type: 'button', style: { padding: '9px 0', border: '1.5px solid var(--e)', borderRadius: '5px', background: 'var(--f)', color: 'var(--x)', font: '700 16px/1.3 var(--num)', cursor: 'pointer' }, onclick: () => show(t, b) }, String(t), el('small', { style: { display: 'block', font: '500 12px/1.3 var(--sans)' } }, st)); row.append(b); if (t === 104) setTimeout(() => show(104, b)); }
      root.append(row, out);
    },
  });

  /* ---------- 间隙锁 ---------- */
  const REC = [5, 10, 15, 20];
  const LOCK = {
    eq: { sql: 'WHERE id = 10', idx: '主键', rr: { r: [10], g: [] }, rc: { r: [10], g: [] }, rrt: '唯一索引等值命中，退化为**记录锁**，只锁 10 这一条。不需要间隙锁，因为唯一约束已经保证不会再插入一个 10。', rct: '只锁命中的记录。' },
    miss: { sql: 'WHERE id = 12', idx: '主键', rr: { r: [], g: [[10, 15]] }, rc: { r: [], g: [] }, rrt: '记录不存在，没有行可锁，于是锁住它==应该在的间隙 (10, 15)==，防止别人插入 12 造成幻读。', rct: 'RC 没有间隙锁，记录不存在就什么都不锁。' },
    nu: { sql: 'WHERE c = 10', idx: '普通索引', rr: { r: [10], g: [[5, 10], [10, 15]] }, rc: { r: [10], g: [] }, rrt: '普通索引允许重复，10 的前后都可能再插入一个 10，所以锁住 ==(5, 10] 和 (10, 15)==。同时还会在主键索引上给对应的行加记录锁。', rct: '只锁命中的记录，两侧可以自由插入。' },
    rg: { sql: 'WHERE id > 10 AND id < 18', idx: '主键', rr: { r: [15], g: [[10, 15], [15, 20]] }, rc: { r: [15], g: [] }, rrt: '范围查询锁住扫描到的临键锁 (10, 15]，以及一直到下一条记录的间隙 (15, 20)。8.0.18 之前还会多锁住 20 这条记录。', rct: '只锁范围内存在的记录。' },
    no: { sql: 'WHERE d = 10', idx: '没有索引', rr: { r: REC, g: [[0, 5], [5, 10], [10, 15], [15, 20], [20, 25]] }, rc: { r: [10], g: [] }, rrt: '没有索引，只能全表扫描，==扫到的每条记录、每个间隙全部上锁==。一条漏了索引的 UPDATE 就能让整张表写不进去。', rct: '同样要全表扫描，但不符合条件的行会在判断后立即释放锁。' },
  };
  CS.demo('gaplock', {
    type: 'sim', title: '锁住了哪一段', size: [920, 300], quiet: true, auto: true,
    stats: [{ key: 'r', label: '记录锁', tone: 'red' }, { key: 'g', label: '间隙锁', tone: 'orange' }, { key: 'x', label: '插入结果' }],
    controls: [{ type: 'seg', key: 'q', label: 'FOR UPDATE 条件', choices: Object.keys(LOCK).map(k => [k, LOCK[k].sql.replace('WHERE ', '')]), value: 'nu' }, { type: 'seg', key: 'l', label: '级别', choices: [['rr', 'RR'], ['rc', 'RC']] }, { type: 'range', key: 'v', label: '尝试插入', min: 1, max: 24, value: 12 }],
    intro: '',
    init(s, v, api) { s.X = x => 60 + x * 32; s.d.g = s.group(0, 0); s.n.q = s.text(60, 34, '', { size: 17, weight: 700, mono: true, anchor: 'start' }); s.n.i = s.text(860, 34, '', { size: 14, cls: 'mut', anchor: 'end' }); s.n.ins = s.packet(s.X(12), 84, '插入 12', { tone: 'blue', size: 14 }); s.n.msg = s.text(460, 270, '', { size: 16, weight: 700 }); this.change(null, s, v, api); },
    change(key, s, v, api) {
      const L = LOCK[v.q], k = L[v.l], g = s.d.g.el, y = 168; g.textContent = ''; const G = (tone, tag, a) => CS.S(tag, a, CS.S('g', { class: 't-' + tone }, g));
      k.g.forEach(([a, b]) => { G('red', 'rect', { x: s.X(a), y: y - 26, width: s.X(b) - s.X(a), height: 52, class: 'bx', style: 'opacity:.75' }); const t = CS.S('g', { class: 't-red' }, g); CS.mkText(t, (s.X(a) + s.X(b)) / 2, y + 46, '(' + (a || '−∞') + ', ' + (b === 25 ? '+∞' : b) + ')', { size: 13, weight: 600, mono: true }); });
      CS.S('line', { x1: s.X(0), x2: s.X(25), y1: y, y2: y, class: 'ln', 'stroke-width': 3 }, g);
      REC.forEach(r => { const on = k.r.includes(r), q = CS.S('g', { class: 't-' + (on ? 'red' : 'blue') }, g); CS.S('circle', { cx: s.X(r), cy: y, r: 20, class: 'bx' + (on ? ' solid' : '') }, q); CS.mkText(q, s.X(r), y, r, { size: 16, weight: 700, cls: on ? 'on' : '' }); });
      s.n.q.label('SELECT … ' + L.sql + ' FOR UPDATE'); s.n.i.label('条件列：' + L.idx);
      const n = v.v, dup = REC.includes(n), uniq = L.idx === '主键', bl = k.g.some(([a, b]) => n > a && n < b), at = s.X(n);
      s.n.ins.label('插入 ' + n).tone(dup ? 'gray' : bl ? 'red' : 'green'); s.n.ins.to({ x: at, y: bl ? 96 : 112 }, 200);
      s.n.msg.label(dup ? (uniq ? n + ' 已存在，主键冲突' : '插入与已有记录相同的值，结果取决于主键大小，这里不演示') : bl ? '被间隙锁挡住，等待对方提交' : '不在锁定范围内，插入成功').tone(dup ? 'gray' : bl ? 'red' : 'green');
      api.stat('r', k.r.length ? k.r.join(', ') : '无'); api.stat('g', k.g.length + ' 段'); api.stat('x', dup ? '–' : bl ? '阻塞' : '成功'); api.log(L[v.l + 't']);
    },
  });
})();
