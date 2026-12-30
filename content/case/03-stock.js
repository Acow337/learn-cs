(() => {
  const CS = window.CS, { el, clamp, S } = CS;

  CS.chapter({
    id: 'case-stock', line: 'S', no: 3, freq: 3,
    name: '抢购扣库存：一件都不能多卖', short: '抢购扣库存', en: 'Selling Without Overselling', kw: '超卖 少卖 扣库存 秒杀 条件更新 FOR UPDATE 乐观锁 版本号 Redis Lua 预扣 分桶 热点行 库存归还 一人一单 预占 冻结',
    ask: '「库存只剩 1 件，两个人同时点了购买。怎么保证不多卖？十万人同时点呢？」',
    uses: ['mysql-tx', 'locks', 'redis-core', 'mq', 'dtx', 'deploy'],
    sum: '五种写法同台比较，看哪种会超卖、哪种会把数据库拖死。',
    lead: '超卖的根源只有一个：==「看一眼还有没有」和「减掉一件」之间，别人插了进来==。所有方案都在做同一件事：让这两步变成一步。难的是在变成一步的同时，还能让十万人不挤死在一行数据上。',
    tldr: [
      '先查再改，中间有空隙，所以会超卖。',
      '最简单可靠的写法：==扣减时顺便判断== {stock > 0}，再看影响了几行。',
      '版本号写法在抢购里很差：一百个人同时改，只有一个成功，其余全部重来。',
      '真正的瓶颈是**大家抢同一行的锁**。持锁 2 毫秒，这一行每秒最多改 500 次。',
      '所以把扣库存放在事务的**最后一步**，持锁时间最短。',
      '人太多时用 Redis 挡在前面，用脚本一步做完判断和扣减；==数据库仍要带条件更新，作最后一道防线==。',
      '还不够就把一行拆成很多份。代价是可能这一份没了、那一份还有。',
      '扣了没付款要**归还**，而且只能还一次：靠订单状态来把关。',
    ],
    body: String.raw`
## 空隙在哪里

先看两个人抢最后一件。切换五种写法，==盯着「库存」那一条竖线==：

@demo case-oversell

~~~sql 推荐的写法：判断和扣减在同一条语句里
UPDATE stock SET num = num - 1
 WHERE sku_id = 10086 AND num > 0;
-- 影响 1 行：抢到了；影响 0 行：卖完了
~~~

它安全的原因：更新时会先锁住这一行，然后==读最新的值==来判断，不会用到旧快照。第二个人只能等第一个人提交完，再看到已经变成 0 的库存。原理见[事务与行锁](#mysql-tx)。

## 三百个人抢二十件

把四种写法都跑一遍，下面会留下成绩，方便对比：

@demo case-rush

| 写法 | 会不会多卖 | 抢购时的表现 | 适合 |
|---|---|---|---|
| 先查再改 | ==会== | 快，但是错的 | 不要用 |
| 条件更新 | 不会 | 大家排队等行锁 | 大多数情况，先用它 |
| 先锁住再查再改 | 不会 | 锁得更久，中间还有几次来回 | 要先读出来做复杂判断时 |
| 版本号 | 不会 | 每轮只有一个人成功，其余重来 | 冲突很少的场合，比如改资料 |
| Redis 先扣，再落库 | 不会，==前提是数据库仍有条件== | 绝大多数人在内存里就被挡住 | 人数远远多于库存 |

## 真正的瓶颈：一行数据，一次只能一个人改

加机器、加连接都没有用，因为所有人在等同一把锁。能做的是==让每个人占用锁的时间更短==。

> 这一行每秒能改几次 ≈ 1 ÷ 每次占着锁的时间

从更新那一刻起，锁要到事务提交才放。所以同样三条语句，==扣库存放在前面还是后面，结果差好几倍==：

@demo case-order

:::deep 数据库自己也在想办法
等锁的人很多时，每来一个人，InnoDB 都要检查会不会死锁，人越多检查越慢，官方手册也提到高并发时可以关掉它，改用锁等待超时。云厂商则改了内核：让同一行的更新先排好队、一组一组提交。阿里云给出的数据是，==单行更新能到每秒 3.1 万次==。
:::

## 还不够：把一行拆成很多份

一千件库存放在一行里，只能一个一个改；拆成十行、每行一百件，就能十个人同时改。

@demo case-bucket

代价是**碎片**：分到的那一份卖光了，别处可能还有。常见处理是换几份再试一次；临近卖完时，把剩下的合并回一份。

## 少卖：扣了，却没有付款

不多卖只做对了一半。有人下单占了库存却不付款，货就一直压着。先想清楚什么时候算「扣」：

@demo case-hold

:::warn 归还库存最容易犯的错：还了两次
超时任务重复执行、用户又刚好点了取消，都会触发归还。要先把订单从「未付款」改成「已取消」，==改成功的那一次才有资格还==，并且和加库存放在同一个事务里。完整过程见[超时取消](#case-timeout)。
:::

## Redis 和数据库对不上怎么办

先定下规矩：==数据库说了算，Redis 只是门口拦人的保安==。

| 出了什么事 | 结果 | 怎么补 |
|---|---|---|
| Redis 扣了，后面下单失败 | Redis 偏少，会少卖 | 失败时加回去；再定时用数据库的数校准 |
| Redis 主从切换，丢了几次扣减 | Redis 偏多，会多放几个人进来 | 数据库的条件更新会拦住他们 |
| 消息重复消费 | 可能扣两次 | 订单号加唯一索引，重复的插不进去 |

也就是说，Redis 可以错，但要==错在少卖那一边；多卖那一边必须由数据库守住==。

## 模拟面试

@demo case-stock-quest

:::say 两分钟版本
「超卖是因为查和改之间有空隙，所以我会把判断写进更新语句里，库存大于 0 才扣，看影响行数判断有没有抢到。
量不大时，这样就够了。量大时，瓶颈是同一行的锁，我会先把扣库存放到事务最后，缩短持锁时间；再用 Redis 脚本在前面挡掉绝大多数人，抢到资格的发消息，慢慢落库，==落库时仍然带条件更新==，这样 Redis 出错也不会多卖。
没付款的订单，到时间改成已取消，改成功才归还库存，保证只还一次。最后每天拿订单和库存对一次账。」
:::
`,
    myths: [
      { s: '先查出库存大于 0，再执行减一，只要放在同一个事务里就不会超卖。', v: false, w: '普通查询读的是快照，不加锁。两个事务可以同时读到「还有 1 件」，然后先后减掉，变成 −1。要么在查询时加锁，要么把判断写进更新语句。' },
      { s: '条件更新不需要先查一次库存。', v: true, w: '更新语句自己会锁住这一行、读最新值、判断、再修改。看影响行数就知道成没成功，少一次来回，也没有空隙。' },
      { s: '库存已经在 Redis 里扣过了，数据库直接减就行。', v: false, w: 'Redis 的主从复制是异步的，切换时可能丢掉刚才的扣减；消息也可能重复。数据库这一步的条件和唯一索引是最后的防线，不能省。' },
      { s: '抢购时用版本号，比加锁性能更好。', v: false, w: '版本号适合冲突很少的情况。抢购时所有人同时改同一行，每一轮只有一个成功，其他人要重新读、重新改，数据库白白多干了几十倍的活。' },
    ],
    qa: [
      { lv: 3, q: '怎么防止超卖？', a: '核心是让==判断和扣减成为一步==：\n\n1. **数据库条件更新**：{UPDATE … SET num = num - 1 WHERE id = ? AND num > 0}，影响 0 行就是卖完了\n2. **量大时前面加 Redis**：用脚本一次完成「买过没有、还有没有、扣减、记下这个人」\n3. **数据库兜底**：落库时仍然带条件，并且用「活动 + 用户」的唯一索引防止重复下单', f: [
        { q: '在可重复读级别下，更新会不会用到旧快照里的库存？', a: '不会。==更新、删除和加锁的查询都读最新的已提交数据==，叫当前读，并且会锁住这一行。只有普通的查询才读快照。所以条件更新在哪个隔离级别下都不会超卖。' },
        { q: '把库存字段设成无符号，是不是就不会超卖了？', a: '能防止减成负数，MySQL 会报「超出范围」的错误，可以当一道保险。但如果程序写的是「读出来减一再写回去」，两个人都写回 0，数据库看不出任何异常，照样多卖。' },
      ] },
      { lv: 3, q: '十万人抢同一件商品，数据库的一行扛不住怎么办？', a: '分三层处理：\n\n1. **少来一点**：按钮点一次就变灰、网关限流、卖完后在应用内存里做标记，后面的人直接返回\n2. **在内存里先扣**：Redis 单机每秒约十万次，只有抢到资格的才进数据库\n3. **锁得短一点、分散一点**：扣库存放在事务最后；一行拆成多份；或者用支持热点行优化的数据库', f: [
        { q: '拆成十份以后，用户分到的那份没了，别处还有，怎么办？', a: '换一份再试，最多试几次；或者剩余总数低于某个值时，合并成一份再卖。也可以接受：抢购本来就有大量的人抢不到，==只要最后没有剩货就行==，剩下的可以在活动末尾放出来。' },
        { q: '一个 Redis 键每秒几十万次访问，也扛不住呢？', a: '同样的思路再用一次：把库存分成几份放到不同的分片上；或者让每台应用服务器先领一小批到本地内存里扣，用完再领。卖完之后本地做标记，不再访问 Redis。' },
      ] },
      { lv: 3, q: 'Redis 扣成功了，但订单没有创建成功，怎么办？', a: '这会造成**少卖**：Redis 里少了一件，数据库里却没有订单。\n\n- 明确失败的，立刻在 Redis 里加回去，并把这个人从已购名单里去掉\n- 不确定的，比如超时，不能马上加回去，因为可能其实成功了。==按订单号查一次再决定==\n- 再加一个定时任务：用「总库存 − 有效订单数」校准 Redis', f: [
        { q: '消息发送失败，订单永远不会创建，怎么发现？', a: '扣减时在 Redis 里同时记一条「某人、某时刻、待下单」，订单创建成功后删掉。定时扫描超过几分钟还没删的，去查有没有订单，没有就补发消息或归还库存。' },
        { q: 'Redis 宕机，切换到从库，会不会超卖？', a: 'Redis 层面可能会多放几个人进来，因为复制是异步的，最后几次扣减可能没有同步过去。但他们到了数据库，条件更新影响 0 行，下单失败。所以==最终不会多卖，只是有几个人会从「抢到了」变成「没抢到」==，页面上要先显示「排队中」，别急着显示成功。' },
      ] },
      { lv: 2, q: '库存应该在下单时扣，还是付款时扣？', a: '| 时机 | 好处 | 坏处 |\n|---|---|---|\n| 下单时扣 | 下单成功就一定有货 | 有人占着不付款 |\n| 付款时扣 | 不会被占着 | ==付了钱可能没货==，要退款 |\n| 下单时预占，付款时转成已售 | 两边都照顾到 | 多一个状态，超时要归还 |\n\n电商常用第三种，预占十几到几十分钟。', f: [
        { q: '有人用很多账号恶意占库存怎么办？', a: '缩短预占时间；限制每人、每个设备、每个地址的未付款订单数；抢购类活动加验证。另外可以多接一点订单排队，前面的人不付款就顺延给后面的人。' },
      ] },
      { lv: 2, q: '怎么保证一个人只能买一件？', a: '数据库里给「活动编号 + 用户编号」建==唯一索引==，这是最终保证。\n\n前面再加一层：Redis 里用集合记录已经抢到的人，和扣库存放在同一个脚本里判断，避免无效请求进数据库。页面上的按钮变灰只是减少误点，不能当作保证。' },
      { lv: 1, q: '为什么要把扣库存放在事务的最后？', a: '行锁从执行更新时开始持有，==到事务提交才释放==。\n\n如果先扣库存再插订单、写日志，锁会一直占到最后；反过来先做别的，最后才扣库存，持锁时间就只剩「扣减加提交」。同一行数据每秒能处理的订单数会成倍提高。', f: [
        { q: '那扣库存失败，前面插的订单怎么办？', a: '整个事务回滚就行，订单不会留下。代价是卖完以后还会有一些白做的插入，所以前面要先用 Redis 或内存标记把卖完的情况挡掉。' },
      ] },
    ],
    refs: [
      ['MySQL 手册：加锁读', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html'],
      ['MySQL 手册：死锁检测与高并发', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-deadlock-detection.html'],
      ['MySQL 手册：超出范围与溢出', 'https://dev.mysql.com/doc/refman/8.4/en/out-of-range-and-overflow.html'],
      ['Redis：Lua 脚本的原子性', 'https://redis.io/docs/latest/develop/programmability/eval-intro/'],
      ['Redis：复制是异步的', 'https://redis.io/docs/latest/operate/oss_and_stack/management/replication/'],
      ['阿里云 RDS：单行热点更新 3.1 万 TPS', 'https://help.aliyun.com/zh/rds/apsaradb-rds-for-mysql/inventory-hint'],
      ['阿里云 PolarDB：热点行优化', 'https://help.aliyun.com/zh/polardb/polardb-for-mysql/user-guide/hot-row-optimization'],
    ],
  });

  /* ---------- 五种写法 ---------- */
  CS.demo('case-oversell', {
    title: '最后一件，两个人同时要', size: [960, 500], minW: 700,
    options: [{ key: 'm', label: '写法', choices: [['bad', '先查再改'], ['cond', '条件更新'], ['lock', '先锁再查'], ['ver', '版本号'], ['lua', 'Redis 先扣']] }],
    intro: '小蓝和小橙同时点了购买，库存只剩 1 件。换一种写法，结局就不一样。',
    setup(s, o) {
      s.q = s.seq(o.m === 'lua' ? [{ id: 'a', x: 90, label: '小蓝', icon: 'user', tone: 'blue', side: 1 }, { id: 'b', x: 300, label: '小橙', icon: 'user', tone: 'orange', side: 1 }, { id: 'd', x: 600, label: 'Redis', icon: 'cache', tone: 'yellow', side: 1 }, { id: 'm', x: 830, label: '数据库', icon: 'db', tone: 'green', side: 1 }]
        : [{ id: 'a', x: 130, label: '小蓝', icon: 'user', tone: 'blue', side: 1 }, { id: 'd', x: 480, label: '库存这一行', icon: 'db', tone: 'green', side: 1 }, { id: 'b', x: 830, label: '小橙', icon: 'user', tone: 'orange', side: 1 }], { slope: 24, gap: 15 });
      s.st = async (id, str, tone) => { const c = s.q.state(id, str, tone); await s.q.adv(30); return c; };
      s.q.state('d', o.m === 'ver' ? '库存 1，版本 7' : '库存 1', 'green'); if (o.m === 'lua') s.q.state('m', '库存 1', 'green'); s.q.y += 32; [s.q.L.d, s.q.L.m].forEach(l => l && l.cur.bar.setAttribute('height', 32));
      s.end = (id, str, tone) => { const l = s.q.L[id]; const c = s.chip(l.x, s.q.y + 8, str, { tone, solid: true, size: 14 }); return s.instant ? 0 : c.pop(); };
    },
    steps: o => ({
      bad: [
        { t: '小蓝先看一眼：还有 1 件', d: '普通查询不加锁，看完就走。', async run(s) { await s.q.msg('a', 'd', '查库存', { tone: 'blue' }); await s.q.msg('d', 'a', '还有 1 件', { tone: 'ink', dash: true }); } },
        { t: '小橙也看一眼：还是 1 件', d: '小蓝还没有扣，所以小橙看到的也是 1。==此刻两个人都以为自己能买。==', async run(s) { await s.q.msg('b', 'd', '查库存', { tone: 'orange' }); await s.q.msg('d', 'b', '还有 1 件', { tone: 'ink', dash: true }); } },
        { t: '小蓝减一件，变成 0', d: '到这里还没有问题。', async run(s) { await s.q.msg('a', 'd', '减一件', { tone: 'blue' }); await s.st('d', '库存 0', 'yellow'); s.end('a', '买到了', 'green'); await s.q.adv(20); } },
        { t: '小橙也减一件，变成 −1', d: '他手里拿着的是==过时的答案==。一件货卖给了两个人，这就是超卖。', async run(s) { await s.q.msg('b', 'd', '减一件', { tone: 'orange' }); const c = await s.st('d', '库存 −1', 'red'); s.end('b', '也「买到」了', 'red'); if (!s.instant) await c.shake(); } },
      ],
      cond: [
        { t: '小蓝不看，直接减，但带上条件', d: '「库存大于 0 才减一」是一条语句。数据库先锁住这一行，再判断。', async run(s) { await s.q.msg('a', 'd', '大于 0 就减一', { tone: 'blue' }); await s.st('d', '小蓝锁住，减成 0', 'blue'); } },
        { t: '小橙同时来了，但这一行锁着', d: '他只能==等在外面==，还没有机会看到库存。', async run(s) { await s.q.msg('b', 'd', '大于 0 就减一', { tone: 'orange' }); s.d.w = s.q.note('b', '等锁', { tone: 'yellow', side: -1, dx: 60, dy: 6 }); await s.q.adv(34); } },
        { t: '小蓝提交，影响了 1 行', d: '影响 1 行就是抢到了。锁随着提交释放。', async run(s) { await s.q.msg('d', 'a', '影响 1 行', { tone: 'green' }); await s.st('d', '库存 0，已提交', 'yellow'); s.end('a', '买到了', 'green'); await s.q.adv(10); } },
        { t: '小橙拿到锁，看到的是最新的 0', d: '条件不成立，影响 0 行，程序就知道卖完了。==没有空隙，也不需要先查。==', async run(s) { s.d.w.hide(); await s.q.msg('d', 'b', '影响 0 行', { tone: 'red' }); s.end('b', '卖完了', 'gray'); } },
      ],
      lock: [
        { t: '小蓝查库存，同时锁住这一行', d: '{SELECT … FOR UPDATE}：读最新的值，并且不许别人改。', async run(s) { await s.q.msg('a', 'd', '查并锁住', { tone: 'blue' }); await s.st('d', '小蓝锁住', 'blue'); await s.q.msg('d', 'a', '还有 1 件', { tone: 'ink', dash: true }); } },
        { t: '小橙也想查并锁住，被挡在外面', d: '同一行只能有一个人锁着。', async run(s) { await s.q.msg('b', 'd', '查并锁住', { tone: 'orange' }); s.d.w = s.q.note('b', '等锁', { tone: 'yellow', side: -1, dx: 60, dy: 6 }); await s.q.adv(16); } },
        { t: '小蓝慢慢判断，再减，再提交', d: '结果是对的。但从查到提交==来回了两三趟==，锁一直占着，后面的人等得更久。', async run(s) { await s.q.adv(24); await s.q.msg('a', 'd', '减一件并提交', { tone: 'blue' }); await s.st('d', '库存 0', 'yellow'); s.end('a', '买到了', 'green'); await s.q.adv(8); } },
        { t: '小橙终于查到了：0 件', d: '适合「要先读出来，做一番复杂判断」的场合。只是减库存的话，条件更新更省。', async run(s) { s.d.w.hide(); await s.q.msg('d', 'b', '0 件', { tone: 'red' }); s.end('b', '卖完了', 'gray'); } },
      ],
      ver: [
        { t: '两个人都读到：库存 1，版本 7', d: '不加锁，但把版本号一起记下来。', async run(s) { await Promise.all([s.q.msg('d', 'a', '1 件，版本 7', { tone: 'blue', y: s.q.y, dy: 18 }), s.q.msg('d', 'b', '1 件，版本 7', { tone: 'orange', y: s.q.y, dy: 18 })]); await s.q.adv(40); } },
        { t: '小蓝：版本还是 7 的话，就减一', d: '条件成立，扣减成功，版本变成 8。', async run(s) { await s.q.msg('a', 'd', '版本是 7 才改', { tone: 'blue' }); await s.st('d', '库存 0，版本 8', 'yellow'); s.end('a', '买到了', 'green'); await s.q.adv(14); } },
        { t: '小橙：版本已经不是 7 了', d: '影响 0 行，说明==有人抢先改过==。不会超卖，但这次白跑了。', async run(s) { await s.q.msg('b', 'd', '版本是 7 才改', { tone: 'orange' }); await s.q.msg('d', 'b', '影响 0 行，冲突', { tone: 'red' }); } },
        { t: '小橙重新读一次，才知道没货了', d: '如果库存有 100 件、同时来 1000 人，==每一轮也只有 1 个人成功，另外 999 个都要重来==，哪怕货还很多。所以抢购别用它。', async run(s) { await s.q.msg('b', 'd', '再读一次', { tone: 'orange' }); await s.q.msg('d', 'b', '0 件', { tone: 'ink', dash: true }); s.end('b', '卖完了', 'gray'); } },
      ],
      lua: [
        { t: '两个人的脚本先后到了 Redis', d: 'Redis 一次只执行一个脚本，==执行途中不会被别的命令插队==。', async run(s) { await Promise.all([s.q.msg('a', 'd', '执行脚本', { tone: 'blue', y: s.q.y, dy: 16 }), s.q.msg('b', 'd', '执行脚本', { tone: 'orange', y: s.q.y + 26, dy: 16 })]); await s.q.adv(56); } },
        { t: '小蓝：查买过没有、查库存、扣减、记名字，一口气做完', d: '四件事放在一个脚本里，外面看来就是一步。', async run(s) { await s.st('d', '库存 0，已记下小蓝', 'yellow'); await s.q.adv(20); await s.q.msg('d', 'a', '抢到资格', { tone: 'green' }); } },
        { t: '小橙：没有了', d: '几毫秒内就得到答复。==数据库根本不知道他来过==，这就是挡在前面的意义。', async run(s) { await s.q.msg('d', 'b', '卖完了', { tone: 'red' }); s.end('b', '卖完了', 'gray'); } },
        { t: '小蓝的订单经过消息队列，慢慢写进数据库', d: '写库时==仍然带上「大于 0 才减」==。万一 Redis 切换时丢了数据、多放了人进来，这里还能拦住。', async run(s) { await s.q.msg('d', 'm', '下单，大于 0 才减', { tone: 'purple' }); await s.st('m', '库存 0', 'yellow'); s.end('a', '买到了', 'green'); await s.q.adv(12); } },
      ],
    }[o.m]),
  });

  /* ---------- 三百人抢二十件 ---------- */
  const WAY = { bad: '先查再改', cond: '条件更新', ver: '版本号', lua: 'Redis 先扣' };
  CS.demo('case-rush', {
    type: 'sim', title: '三百个人，抢二十件', size: [980, 470],
    intro: '每个圆点是一个人。黄色表示正在和数据库打交道，绿色是买到了，灰色是没抢到。跑完换一种写法，看下面的成绩单。',
    stats: [{ key: 'left', label: '剩余库存', tone: 'blue' }, { key: 'sold', label: '卖出', tone: 'green' }, { key: 'over', label: '多卖了', tone: 'red' }, { key: 'sql', label: '数据库执行了几条语句', tone: 'yellow' }],
    controls: [{ type: 'seg', key: 'm', label: '写法', choices: Object.entries(WAY), reset: true }, { type: 'range', key: 'n', label: '多少人抢', min: 40, max: 300, step: 20, value: 300, reset: true, fmt: x => x + ' 人' }, { type: 'button', label: '再抢一次', act: (s, v, api) => api.reset() }],
    init(s, v) {
      const d = (s.d = { t: 0, st: 20, ver: 0, sold: 0, sql: 0, Q: [], busy: 0, P: [], done: 0, end: 0 }); v.h = v.h || {};
      s.panel(16, 40, 330, 264, '来抢的人'); s.panel(366, 40, 248, 264, v.m === 'lua' ? 'Redis 和数据库' : '数据库'); s.panel(634, 40, 330, 264, '买到的人');
      s.n.num = s.text(490, 140, '20', { size: 66, weight: 800, mono: true, tone: 'blue' }); s.text(490, 196, '剩余库存', { size: 14, cls: 'mut' }); s.n.q = s.text(490, 264, '', { size: 14, weight: 600, tone: 'yellow' });
      for (let i = 0; i < v.n; i++) { const n = s.group(36 + (i % 20) * 15.4, 74 + Math.floor(i / 20) * 15); CS.S('circle', { r: 5, style: 'fill:var(--e)' }, n.el); n.tone('blue'); d.P.push({ n, at: 0.3 + Math.random() * 1.1, st: 'idle', w: 0 }); }
      d.T = s.table(16, 326, { cols: [{ w: 190, t: '写法' }, { w: 190, t: '卖出（库存 20）' }, { w: 180, t: '多卖' }, { w: 208, t: '数据库语句' }, { w: 180, t: '全部处理完' }], rh: 27, min: 4, size: 14 });
      Object.keys(WAY).forEach(k => { const h = v.h[k]; d.T.add([WAY[k], h ? h[0] + ' 件' : '还没跑', h ? (h[1] ? h[1] + ' 件' : '没有') : '', h ? h[2] + ' 条' : '', h ? h[3] + ' 秒' : ''], { anim: false, tone: h && h[1] ? 'red' : k === v.m ? 'yellow' : null }); });
    },
    tick(s, dt, v, api) {
      const d = s.d; if (d.end > 1.2) return; d.t += dt;
      const win = p => { p.st = 'won'; d.sold++; const i = d.sold - 1; p.tx = 654 + (i % 10) * 31; p.ty = 86 + Math.floor(i / 10) * 27; p.n.tone(d.sold > 20 ? 'red' : 'green'); p.big = 1; }, lose = p => { p.st = 'lost'; p.n.tone('gray'); d.done++; }, near = p => { p.tx = 400 + Math.random() * 180; p.ty = 214 + Math.random() * 34; p.n.tone('yellow'); };
      d.P.forEach(p => {
        if (p.st === 'idle' && d.t >= p.at) {
          if (v.m === 'bad') { d.sql++; if (d.st > 0) { p.st = 'mid'; p.w = 0.12 + Math.random() * 0.3; near(p); } else lose(p); }
          else if (v.m === 'cond') { p.st = 'wait'; d.Q.push(p); near(p); }
          else if (v.m === 'ver') { d.sql++; if (d.st > 0) { p.st = 'mid'; p.ver = d.ver; p.w = 0.1 + Math.random() * 0.2; near(p); } else lose(p); }
          else if (d.st > 0) { d.st--; p.st = 'wait'; d.Q.push(p); near(p); } else lose(p);
        } else if (p.st === 'mid' && (p.w -= dt) <= 0) {
          d.sql++;
          if (v.m === 'bad') { d.st--; win(p); d.done++; }
          else if (d.ver === p.ver && d.st > 0) { d.st--; d.ver++; win(p); d.done++; } else { d.sql++; if (d.st > 0) { p.ver = d.ver; p.w = 0.1 + Math.random() * 0.2; } else lose(p); }
        }
      });
      d.busy -= dt; while (d.busy <= 0 && d.Q.length) { const p = d.Q.shift(); d.sql++; if (v.m === 'lua') { win(p); d.done++; d.busy += 0.03; } else if (d.st > 0) { d.st--; win(p); d.done++; d.busy += 0.03; } else { lose(p); d.busy += 0.012; } } if (d.busy < 0) d.busy = 0;
      const k = Math.min(1, dt * 7); d.P.forEach(p => { if (p.tx != null) p.n.set({ x: p.n.x + (p.tx - p.n.x) * k, y: p.n.y + (p.ty - p.n.y) * k, k: p.big ? p.n.k + (1.5 - p.n.k) * k : 1 }); if (p.st === 'lost' && p.n.o > 0.3) p.n.set({ o: Math.max(0.3, p.n.o - dt * 1.5) }); });
      const over = Math.max(0, d.sold - 20), w = d.Q.length || d.P.filter(p => p.st === 'mid').length; s.n.num.label(d.st).tone(d.st < 0 ? 'red' : d.st === 0 ? 'gray' : 'blue'); s.n.q.label(w ? (v.m === 'cond' || v.m === 'lua' ? '排队等这一行：' : '正在处理：') + w + ' 人' : '');
      api.stat('left', d.st, d.st < 0 ? 'red' : 'blue'); api.stat('sold', d.sold); api.stat('over', over, over ? 'red' : 'gray'); api.stat('sql', d.sql);
      if (d.done >= v.n) { if (!d.end) { d.fin = d.t; v.h[v.m] = [d.sold, over, d.sql, d.t.toFixed(1)]; const r = d.T.rows[Object.keys(WAY).indexOf(v.m)]; [WAY[v.m], d.sold + ' 件', over ? over + ' 件' : '没有', d.sql + ' 条', d.t.toFixed(1) + ' 秒'].forEach((x, i) => r.put(i, x)); r.tone(over ? 'red' : 'yellow'); api.log({ bad: '**多卖了 ' + over + ' 件。**很多人在同一瞬间看到「还有货」，然后一起去减。人越多、中间隔得越久，多卖得越厉害。', cond: '一件不多，一件不少。但 ' + v.n + ' 个人==全都到数据库里排了队==，包括那些注定买不到的。', ver: '没有多卖，可是数据库执行了 **' + d.sql + ' 条**语句。==大多数都是冲突后的重来==，货还在，人却抢不到。', lua: '没有多卖，数据库只处理了 **' + d.sql + ' 条**。其余的人在 Redis 那里就得到了答复。' }[v.m]); } d.end += dt; }
    },
  });

  /* ---------- 扣库存放前面还是后面 ---------- */
  CS.demo('case-order', {
    type: 'widget', title: '同样三件事，换个顺序', intro: '红色是占着库存那一行的时间，斜线是等锁。别的步骤互不影响，可以同时做；只有红色必须一个接一个。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), box = el('div', { style: { overflowX: 'auto' } }), grid = el('div.w-grid', { style: { marginTop: '12px' } });
      root.append(bar, box, grid);
      controls(bar, [{ type: 'seg', key: 'o', label: '扣库存放在', choices: [['first', '第一步'], ['last', '最后一步']] }, { type: 'range', key: 'x', label: '插订单和写日志一共要', min: 2, max: 16, value: 8, fmt: x => x + ' ms' }, { type: 'range', key: 'l', label: '扣减加提交要', min: 1, max: 6, value: 2, fmt: x => x + ' ms' }], v, () => draw());
      const draw = () => {
        const N = 6, first = v.o === 'first', hold = first ? v.x + v.l : v.l, X0 = 74, W = 820, rows = []; let free = 0;
        for (let i = 0; i < N; i++) { const t0 = i * 0.6; if (first) { const g = Math.max(t0, free); rows.push([t0, g, g, g + hold]); free = g + hold; } else { const r = t0 + v.x, g = Math.max(r, free); rows.push([t0, r, g, g + hold]); free = g + hold; } }
        const max = N * (16 + 6) * 0.62, k = Math.min(W / max, W / (free + 2)), svg = S('svg', { viewBox: '0 0 920 ' + (N * 34 + 40), style: 'display:block;width:100%;min-width:560px;font-family:var(--sans)' }), T = (x, y, t, o) => { const e = S('text', Object.assign({ x, y, 'font-size': 13, fill: 'var(--ink2)' }, o), svg); e.textContent = t; };
        const df = S('defs', {}, svg), pt = S('pattern', { id: 'cs-ht', width: 7, height: 7, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, df); S('rect', { width: 7, height: 7, fill: 'var(--yellow-f)' }, pt); S('rect', { width: 2.4, height: 7, fill: 'var(--yellow-e)' }, pt);
        const B = (a, b, y, fill, str) => { if (b - a < 0.05) return; S('rect', { x: X0 + a * k, y, width: (b - a) * k, height: 22, rx: 3, fill }, svg); if (str && (b - a) * k > CS.textW(str, 12.5) + 8) T(X0 + (a + b) / 2 * k, y + 15.5, str, { 'text-anchor': 'middle', 'font-size': 12.5, fill: 'var(--on)', 'font-weight': 600 }); };
        const step = free > 60 ? 20 : free > 28 ? 10 : 5; for (let t = 0; t * k < W; t += step) { S('line', { x1: X0 + t * k, x2: X0 + t * k, y1: 4, y2: N * 34 + 8, stroke: 'var(--rule)' }, svg); T(X0 + t * k, N * 34 + 26, t + ' ms', { 'text-anchor': 'middle' }); }
        rows.forEach(([t0, r, g, e], i) => { const y = 8 + i * 34; T(X0 - 12, y + 16, '订单 ' + (i + 1), { 'text-anchor': 'end' }); if (first) { B(t0, g, y, 'url(#cs-ht)'); B(g, g + v.l * 0.5, y, 'var(--red-e)', '扣'); B(g + v.l * 0.5, e, y, 'var(--red-e)', '锁还占着'); } else { B(t0, r, y, 'var(--blue-e)', '插订单、写日志'); B(r, g, y, 'url(#cs-ht)'); B(g, e, y, 'var(--red-e)', '扣'); } });
        box.textContent = ''; box.append(svg); grid.textContent = '';
        [['每次占着锁', hold + ' ms'], ['这一行每秒最多处理', Math.round(1000 / hold) + ' 个订单'], ['6 个订单全部做完', free.toFixed(1) + ' ms']].forEach(([a, b]) => grid.append(el('div.w-cell', el('span', a), el('b', { style: { font: '700 20px var(--num)' } }, b))));
      };
      draw();
    },
  });

  /* ---------- 库存分桶 ---------- */
  CS.demo('case-bucket', {
    type: 'sim', title: '一行拆成很多行', size: [960, 390],
    intro: '每个桶是数据库里的一行，一次只能处理一个人。拆得越多，能同时干活的越多。留意最后快卖完的时候会发生什么。',
    stats: [{ key: 'tps', label: '每秒卖出', tone: 'green' }, { key: 'left', label: '还剩', tone: 'blue' }, { key: 'miss', label: '有货却被告知没有', tone: 'red' }, { key: 'sw', label: '换桶重试', tone: 'yellow' }],
    controls: [{ type: 'range', key: 'k', label: '拆成几份', min: 1, max: 16, value: 1, reset: true, fmt: x => x + ' 份' }, { type: 'toggle', key: 'sw', label: '这份没了就换一份再试', value: true }, { type: 'button', label: '重新开卖', act: (s, v, api) => api.reset() }],
    init(s, v) {
      const d = (s.d = { t: 0, B: [], e: 0, sold: 0, miss: 0, sw: 0, hist: [], F: [], told: 0 }), T = 480, w = Math.min(110, 880 / v.k - 8), x0 = 480 - (v.k * (w + 8)) / 2 + 4;
      for (let i = 0; i < v.k; i++) { const c = Math.floor(T / v.k) + (i < T % v.k ? 1 : 0), x = x0 + i * (w + 8); const b = s.box(x + w / 2, 128, w, 176, { r: 6, tone: 'gray' }); const g = s.group(0, 0).tone('green'), f = CS.S('rect', { x: x + 3, width: w - 6, rx: 4, style: 'fill:var(--e)' }, g.el); d.B.push({ x: x + w / 2, w, c, m: c, f, g, b, q: [], busy: 0, tx: s.text(x + w / 2, 58, c, { size: w > 44 ? 17 : 13, weight: 700 }) }); }
      s.text(480, 18, '每一份还剩多少', { size: 13.5, cls: 'mut' }); s.text(480, 372, '来买的人，按用户编号分到某一份', { size: 13.5, cls: 'mut' });
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; const left = d.B.reduce((a, b) => a + b.c, 0);
      if (left > 0) d.e += dt * 90; while (d.e > 1) { d.e--; const i = Math.floor(Math.random() * v.k), b = d.B[i]; if (b.q.length > 13) continue; const n = s.group(b.x + (Math.random() - 0.5) * b.w, 356); CS.S('circle', { r: 4.5, style: 'fill:var(--e)' }, n.el); n.tone('blue'); b.q.push({ n, tries: 0 }); }
      for (const [bi, b] of d.B.entries()) {
        b.busy -= dt; while (b.busy <= 0 && b.q.length) { const p = b.q.shift(); b.busy += 0.055; if (b.c > 0) { b.c--; d.sold++; d.hist.push(d.t); p.n.tone('green'); p.up = 1; d.F.push(p); } else if (v.sw && p.tries < 3 && v.k > 1) { p.tries++; d.sw++; p.n.tone('yellow'); b.busy -= 0.04; d.B[(bi + 1 + Math.floor(Math.random() * (v.k - 1))) % v.k].q.push(p); } else { if (left > 0) d.miss++; p.n.tone(left > 0 ? 'red' : 'gray'); d.F.push(p); } } if (b.busy < 0) b.busy = 0;
        const h = (b.c / b.m) * 168; b.f.setAttribute('y', 212 - h); b.f.setAttribute('height', Math.max(0, h)); b.tx.label(b.c); b.b.tone(b.c ? 'gray' : 'red');
        b.q.forEach((p, i) => { const ty = 232 + i * 9.4, k = Math.min(1, dt * 11); p.n.set({ x: p.n.x + (b.x - p.n.x) * k, y: p.n.y + (ty - p.n.y) * k }); });
      }
      for (let i = d.F.length - 1; i >= 0; i--) { const p = d.F[i]; p.n.set({ y: p.n.y + (p.up ? -260 : 120) * dt, o: p.n.o - dt * (p.up ? 3 : 2) }); if (p.n.o <= 0) { p.n.remove(); d.F.splice(i, 1); } }
      d.hist = d.hist.filter(t => d.t - t < 1); api.stat('tps', d.hist.length); api.stat('left', left, left ? 'blue' : 'gray'); api.stat('miss', d.miss); api.stat('sw', d.sw);
      if (!left && !d.told) { d.told = 1; api.log('卖完了，用了 ' + d.t.toFixed(1) + ' 秒。' + (v.k === 1 ? '所有人排在同一行后面，==每秒只能卖十几件==。把份数调大再试。' : d.miss ? '期间有 **' + d.miss + ' 个人**被告知没有，其实别的份里还有货。' + (v.sw ? '换了三次仍然没碰上，==剩得越少越容易这样==，所以快卖完时要把剩下的合并成一份。' : '打开「换一份再试」会好很多。') : '几份同时在卖，快了很多，而且没有人被误伤。')); }
    },
  });

  /* ---------- 什么时候算扣 ---------- */
  CS.demo('case-hold', {
    title: '下单占住，付款才算卖掉', size: [940, 420],
    options: [{ key: 'm', label: '什么时候扣', value: 'hold', choices: [['pay', '付款时才扣'], ['hold', '下单先占住']] }],
    intro: '一共 6 件货，用小方块表示。看它们在「可以卖」「占住了」「卖掉了」三个区之间怎么走。',
    setup(s, o) {
      const X = [40, 340, 640]; ['可以卖', o.m === 'hold' ? '占住了，等付款' : '已下单，没有占货', '卖掉了'].forEach((t, i) => { s.panel(X[i], 70, 260, 230, t, { tone: ['green', 'yellow', 'blue'][i] }); s.n['c' + i] = s.text(X[i] + 130, 272, '', { size: 15, weight: 700 }); });
      s.d.g = Array.from({ length: 6 }, (_, i) => { const n = s.box(0, 0, 58, 50, { label: '货' + (i + 1), size: 14, tone: 'green', r: 5, layer: 'front' }); n.z = 0; return n; }); s.pos = (z, i) => ({ x: X[z] + 58 + (i % 3) * 72, y: 138 + Math.floor(i / 3) * 66 });
      s.lay = async ms => { const c = [0, 0, 0]; await Promise.all(s.d.g.map(n => { n.tone(['green', 'yellow', 'blue'][n.z]); const p = s.pos(n.z, c[n.z]++); return s.instant ? n.set(p) : n.to(p, ms || 500); })); [0, 1, 2].forEach(i => s.n['c' + i].label((i === 1 && o.m === 'pay' ? s.d.ord || 0 : c[i]) + (i === 1 && o.m === 'pay' ? ' 个人下了单' : ' 件'))); };
      s.d.g.forEach((n, i) => n.set(s.pos(0, i))); s.lay(1); s.n.m = s.text(470, 346, '', { size: 16, weight: 700 }); s.n.m2 = s.text(470, 378, '', { size: 14, cls: 'mut' }); s.say = (a, b, tone) => { s.n.m.label(a).tone(tone); s.n.m2.label(b || ''); };
    },
    steps: o => (o.m === 'pay' ? [
      { t: '8 个人下单，全都成功', d: '下单时不扣库存，所以来多少人都能下成功。', async run(s) { s.d.ord = 8; await s.lay(); s.say('8 个人都看到「下单成功」', '', 'yellow'); } },
      { t: '前 6 个人付了款', d: '付款时才扣，货刚好卖完。', async run(s) { for (const n of s.d.g) { n.z = 2; if (!s.instant) await s.wait(90); } s.d.ord = 2; await s.lay(); s.say('6 件全部卖掉', '', 'blue'); } },
      { t: '第 7 个人也付了款，可是没货了', d: '==钱已经付了，货没有==，只能退款道歉。对商家来说，这比「没抢到」严重得多。', async run(s) { s.say('付了钱，没有货', '退款、客服、差评', 'red'); s.n.x = s.cross(470, 190, { k: 2.4 }); await s.wait(300); } },
    ] : [
      { t: '小王下单，先占住一件', d: '货从「可以卖」移到「占住了」。别人看到的可卖数量少了一件，==但它还没有真正卖掉==。', async run(s) { s.d.g[0].z = 1; await s.lay(); s.say('小王有 15 分钟付款', '', 'yellow'); } },
      { t: '小王付款，转成已售', d: '占住的那件变成卖掉的。不需要再判断库存，所以付了钱就一定有货。', async run(s) { s.d.g[0].z = 2; await s.lay(); s.say('付款成功，一定有货', '', 'blue'); } },
      { t: '小李下单后不付款', d: '又占住一件。这段时间里，别人买不到它。', async run(s) { s.d.g[1].z = 1; await s.lay(); s.say('小李去吃饭了', '', 'yellow'); } },
      { t: '15 分钟到了，还回去', d: '先把订单从「未付款」改成「已取消」，==改成功了，才把货还回去==。', async run(s) { s.d.g[1].z = 0; await s.lay(); s.say('订单取消，归还 1 件', '改订单状态和加库存在同一个事务里', 'green'); } },
      { t: '归还任务又跑了一遍，怎么办？', d: '如果只写「库存加一」，就会==凭空多出一件货==，接下来必然超卖。带上「状态还是未付款」这个条件，第二次影响 0 行，什么也不会发生。', async run(s) { const p = s.pos(0, 5), g = s.box(p.x, p.y, 58, 50, { label: '多的', size: 14, tone: 'red', dash: true, r: 5, layer: 'front' }); if (!s.instant) { await g.pop(); await s.wait(500); } s.cross(p.x, p.y, { k: 1.3 }); g.dim(0.35); s.say('第二次归还：影响 0 行，忽略', '条件：订单状态仍是「未付款」', 'red'); if (!s.instant) await s.n.m.shake(); } },
    ]),
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-stock-quest', {
    title: '从一件货，问到十万人',
    rounds: [
      { q: '「库存只剩 1 件，两个人同时下单，你的代码怎么写？」', opts: [
        { t: '一条更新语句：库存大于 0 才减一。看影响行数，0 行就是卖完了。', s: 2, big: '卖出 1 件', r: '判断和扣减在同一条语句里，数据库会锁住这一行，后来的人看到的一定是最新值。==最简单的办法就是最好的起点。==' },
        { t: '先查库存，大于 0 再减一，两步放在一个事务里。', s: 0, big: '卖出 2 件', r: '事务不会让普通查询加锁。两个人都读到「还有 1 件」，然后先后减掉。' },
        { t: '用分布式锁把整个下单过程锁起来。', s: 1, big: '卖出 1 件，但很慢', r: '结果对，可是多依赖了一个组件，还要操心锁过期、续期、误删。数据库的行锁已经够用了，没必要在外面再套一层。' },
      ] },
      { q: '「活动开始了，十万人同时点，数据库响应越来越慢，为什么？」', opts: [
        { t: '所有人都在等同一行的锁。加机器、加连接都没用，得让锁占得更短，或者让更少的人来排队。', s: 2, big: '找到瓶颈', r: '能说清楚瓶颈==是一行数据，而不是整个数据库==，后面的方案才有方向。' },
        { t: '数据库性能不够，换更好的机器。', s: 1, big: '快了 20%，还是慢', r: '同一行一次只能一个人改，再快的机器也只是让每个人少等一点点。' },
        { t: '连接池太小，调到 1000。', s: 0, big: '数据库 CPU 100%', r: '原来是 50 个人在排队，现在是 1000 个。每来一个人都要检查有没有死锁，排队的人越多检查越慢。' },
      ] },
      { q: '「那你怎么减少来排队的人？」', opts: [
        { t: 'Redis 里用一个脚本判断并扣减，抢到资格的才发消息去落库；卖完了就在应用内存里记下来，直接返回。', s: 2, big: '数据库只收到 100 条', r: '十万人里绝大多数注定买不到，==越早告诉他们越好==。' },
        { t: '先从 Redis 读库存，大于 0 就让他进来。', s: 0, big: '放进来 3000 人', r: '和最开始的错误一模一样：读和扣分成了两步，只是换到了 Redis 里。' },
        { t: '让前端把按钮点一次就变灰。', s: 1, big: '少了一半请求', r: '有用，但只能防手抖。脚本可以绕过页面直接发请求，不能只靠它。' },
      ] },
      { q: '「Redis 主从切换，刚才的几次扣减丢了，会超卖吗？」', opts: [
        { t: '不会。会多放几个人进来，但落库时仍然带着「库存大于 0」的条件，他们会下单失败。', s: 2, big: '多放 3 人，全部拦下', r: '防线有两道，==前面的可以漏，最后那道不能漏==。页面在落库之前只显示「排队中」，就不会有人空欢喜。' },
        { t: 'Redis 开了持久化，不会丢。', s: 0, big: '多卖 3 件', r: '持久化管的是这台机器重启后能不能恢复。切换到从库时，还没复制过去的数据就没了。' },
        { t: '每次扣减都等从库确认。', s: 1, big: '慢了，仍不能保证', r: '等待确认能降低丢失的机会，但官方文档明确说明，故障切换时已确认的写入仍可能丢失。它不能代替数据库的那一道。' },
      ] },
      { q: '「有人下了单不付款，货一直占着，怎么办？」', opts: [
        { t: '下单时预占，超时后把订单从「未付款」改成「已取消」，改成功了才在同一个事务里归还库存。', s: 2, big: '不多不少', r: '==状态改成功的那一次，才有资格归还==。任务重复跑、用户同时点取消，都只会还一次。' },
        { t: '到时间就给库存加一，再把订单改成已取消。', s: 0, big: '库存凭空多了 7 件', r: '任务重复执行一次，库存就多加一次。更糟的是，用户可能在最后一秒刚好付款成功。' },
        { t: '改成付款时才扣库存，就没有占着的问题了。', s: 1, big: '12 个人付了钱没有货', r: '问题从「占着不买」变成了「买了没货」，后者更难收场。' },
      ] },
    ],
    end: '从头到尾只用了一个道理：判断和修改要在同一步里完成。',
  });
})();
