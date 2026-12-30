(() => {
  const CS = window.CS, { clamp } = CS;

  CS.chapter({
    id: 'case-migrate', line: 'S', no: 6, freq: 2,
    name: '不停机换库：边营业，边搬家', short: '不停机换库', en: 'Online Migration', kw: '数据迁移 双写 回填 灰度切流 分库分表 binlog 同步 Canal DTS gh-ost pt-osc 在线改表 DDL 元数据锁 MDL 影子表 影子读 回滚 INSTANT',
    ask: '「订单表有两亿行，要搬到新的库里，业务一秒都不能停。你怎么迁？」',
    uses: ['mysql-log', 'mysql-tx', 'mysql-index', 'deploy', 'mq'],
    sum: '亲手搬一次家：双写、回填、对比、切读，顺序错了会怎样。',
    lead: '两亿行数据，复制一遍就要十几个小时，这期间用户一直在下单。所以难点不在复制，而在==一边搬，一边有人改==，还要保证每一步都能退回去。',
    tldr: [
      '四步走：==先双写，再回填，对比无误后切读，最后才停写旧库==。',
      '顺序不能反。先复制再双写，复制期间的修改就会漏掉。',
      '回填时「新库没有才插入」，不要直接覆盖，否则旧值会盖住用户刚改的新值。',
      '双写时以旧库为准。新库写失败不影响用户，只记下来，之后修补。',
      '切读从 1% 开始，按用户编号分，==同一个人始终读同一边==。',
      '停写旧库是唯一没有回头路的一步，所以放在最后，多观察几天再做。',
      '给大表加列：MySQL 8.0.12 起加列默认瞬间完成；做不到瞬间的改动，用 gh-ost。',
      '改表最怕的是==被长事务挡住，然后堵住后面所有查询==。一定要设等待上限。',
    ],
    body: String.raw`
## 先分清：换地方，还是改结构？

| 要做的事 | 例子 | 主要办法 |
|---|---|---|
| **换地方** | 拆库拆表、换一种数据库、搬到云上 | 双写加回填，再一点点切过去 |
| **改结构** | 给两亿行的表加一列 | 原生的瞬间加列，或者 gh-ost |

> 2 亿行 ÷ 每秒复制 5000 行 ≈ **11 小时**

不可能停业 11 个小时，所以一定是==一边营业，一边搬==。

## 换地方：亲手搬一次

下面每个小格子是一行数据。用户一直在读、在改。目标是把「读」和「写」都切到新库，并且==一次错的都不让用户读到==。顺序由你决定：

@demo case-dual

正确的四步，每一步都要停下来观察：

1. **双写**：每次写入，旧库和新库都写。以旧库为准。
2. **回填**：把以前的老数据一批一批补进新库。
3. **对比，然后切读**：两边一样了，再把读慢慢切到新库。
4. **停写旧库**：最后一步，做完就不能回头了。

Stripe 搬几亿条订阅数据时，也是按这个顺序来的。

### 回填撞上用户的修改

双写和回填同时在跑，如果碰巧处理同一行，就可能把新值盖掉。看三种写法的结局：

@demo case-backfill

~~~sql 回填的正确姿势：小步走，不覆盖
SELECT * FROM orders WHERE id > 上次的最大编号
 ORDER BY id LIMIT 1000;          -- 从从库读，按主键往后走，不用 OFFSET
INSERT IGNORE INTO new_orders …;  -- 已经有的就跳过
~~~

- 每批一千行左右，批与批之间歇一下；看到主从延迟变大就停。
- **删除**也要小心：用户删了，回填又把它插了回来。迁移期间最好只打「已删除」标记。

### 双写，还是订阅 binlog？

| | 应用里双写 | 订阅 [binlog](#mysql-log) 同步 |
|---|---|---|
| 要改代码吗 | 要改每一处写入 | ==不用== |
| 新旧结构不同 | 随意转换 | 要另外写转换规则 |
| 新库写失败 | 要自己记录、补偿 | 从上次的位置继续读 |
| 延迟 | 几乎没有 | 通常不到一秒，高峰会变大 |
| 适合 | 写入的地方少、结构变化大 | ==写入的地方多、说不清有哪些== |

:::warn 双写的第二次失败了，怎么办？
两个库不在同一个事务里，总会出现一边成功、一边失败。规矩是：==旧库成功就算成功，用户不受影响==；新库失败就记一条日志，之后由对比程序修好。绝不能因为新库出错，让用户下不了单。
:::

### 怎么证明两边真的一样？

- **逐批比**：按主键分段，每段算一个校验值，不一样的那段再逐行找。
- **真实流量比**：线上的读请求==两边都查，返回旧库的结果，在后台比较新库的==。GitHub 开源的 Scientist 做的就是这件事。它能发现只看数据发现不了的问题，比如排序不同、少了索引。

## 切读：从 1% 开始

新库里藏着两个问题，你现在还不知道。试着把流量切到 100%，看看最后影响了多少人：

@demo case-switch

- 按**用户编号**分，不要按请求随机。否则同一个人一会儿读新库、一会儿读旧库，看到的内容忽新忽旧。
- 开关要能==秒级生效==，不能靠重新发布。
- 有的问题比例很小时就会露出来，比如数据格式；有的==只有人多了才会出现==，比如缺索引、连接不够。

## 只是给大表加一列

### 先试原生办法

MySQL 从 8.0.12 起，加列默认是「瞬间」完成的：==只改表的说明书，不动数据==。不过修改列类型、改主键这些仍然要重建整张表。

~~~sql 明确要求瞬间完成，做不到就立刻报错，而不是悄悄重建
ALTER TABLE orders ADD COLUMN note VARCHAR(100), ALGORITHM = INSTANT;
~~~

### 做不到瞬间，就用影子表

@demo case-ghost

| | pt-osc | gh-ost |
|---|---|---|
| 怎么跟上新改动 | 在原表上装触发器 | ==读 binlog== |
| 对线上写入的影响 | 每次写都多写一份 | 几乎没有 |
| 能完全停下来吗 | 不能，触发器一直在 | ==能== |
| 要求 | 普通 binlog 设置就行 | 需要 ROW 格式的 binlog |

### 改表最怕的不是慢，是堵

哪怕是瞬间完成的改动，也要先拿到[元数据锁](#mysql-tx)。试试先直接改表，再来一个长事务，然后改表：

@demo case-mdl

~~~sql 等不到就放弃，过一会儿再试
SET SESSION lock_wait_timeout = 1;  -- 默认是一年
ALTER TABLE orders ADD COLUMN …;
~~~

改之前先查一眼有没有跑了很久的事务，挑低峰期做。

## 模拟面试

@demo case-migrate-quest

:::say 两分钟版本
「我会分四步，每一步都能退回去。
先让应用双写，旧库为准，新库失败只记日志。
再从旧库按主键一批批回填，==新库里没有的才插入==，避免盖掉用户刚改的数据。
然后逐批比对，再用线上真实的读请求做影子对比，差异降到零，才开始切读，从 1% 按用户编号慢慢放大，有问题一秒切回。
全部读新库、稳定运行一段时间之后，==最后才停写旧库==。停之前先把同步方向反过来，让旧库继续跟着新库，这样万一出事还有退路。」
:::
`,
    myths: [
      { s: '先把历史数据全部复制过去，再开启双写，这样更稳妥。', v: false, w: '复制要十几个小时，这期间用户改过的行，新库都不知道。必须先开双写，保证从某一刻起不再漏，然后再补以前的。' },
      { s: 'MySQL 8.0 加列是瞬间完成的，所以白天高峰期也可以随便执行。', v: false, w: '它仍然要先拿到表的元数据写锁。如果有一个长事务没结束，改表语句就得等，而它后面的所有查询也跟着等，几秒钟就能占满连接池。' },
      { s: 'gh-ost 不用触发器，而是读 binlog 来跟上原表的变化。', v: true, w: '所以它对原表的写入几乎没有额外负担，而且说停就能停。代价是需要 ROW 格式的 binlog。' },
      { s: '读已经切到新库，但还在双写，这时发现问题可以马上切回旧库。', v: true, w: '因为旧库一直在同步更新，数据没有落后。这就是停写旧库必须放在最后的原因。' },
    ],
    qa: [
      { lv: 3, q: '两亿行的订单表，怎么不停机迁移到新库？', a: '四步，每一步都可以回退：\n\n1. **双写**：旧库为准，新库失败只记录\n2. **回填**：按主键一批批补老数据，新库没有的才插入\n3. **对比和切读**：逐批校验加影子读，差异为零后，从 1% 开始按用户切\n4. **停写旧库**：观察一段时间后再做', f: [
        { q: '为什么一定要先双写，再回填？', a: '先双写，等于画了一条线：==这条线之后的改动，新库一定有==。回填只要补这条线之前的就行。反过来做，复制期间的改动两边都不管，就漏掉了。' },
        { q: '回填的时候用户正好删了这一行，会怎样？', a: '回填程序先读到了这一行，用户接着把两边都删了，然后回填又把它插进新库，==已删除的数据复活了==。办法是迁移期间只标记删除，不真删；或者最后再做一轮对比，把多出来的行清掉。' },
      ] },
      { lv: 3, q: '给一张两亿行的表加字段，怎么做才安全？', a: '1. 先看能不能**瞬间完成**，写明 {ALGORITHM=INSTANT}，做不到会直接报错\n2. 不能的话用 **gh-ost**，建影子表慢慢复制，最后交换表名\n3. 不管哪种，都设好 {lock_wait_timeout}，==等不到锁就放弃重试==\n4. 执行前检查有没有长事务，选低峰期', f: [
        { q: '为什么一条改表语句，会堵住后面所有查询？', a: '改表要拿元数据的写锁，得等前面的事务都结束。而写锁的优先级比读锁高，==它在等的时候，后来的查询都要排在它后面==。真正的元凶是那个长事务，改表只是把大家一起堵住了。' },
        { q: 'gh-ost 最后交换表名，会不会丢数据？', a: '不会。它先锁住原表，把 binlog 里剩下的改动补完，再用一条原子的改名语句把两张表对调。这期间的写入会短暂等待，之后就写到新表上。如果超时，就退回去，原表照常使用，稍后再试一次。' },
      ] },
      { lv: 2, q: '怎么验证两边的数据是一致的？', a: '两种办法配合：\n\n- **离线比**：按主键分段，两边各算校验值，不同的段再逐行比\n- **在线比**：真实请求两边都查，返回旧库的，后台比较新库的\n\n正在变化的行可能刚好差一点，所以==发现不同要隔几秒再比一次==，仍然不同才算真的不一致。', f: [
        { q: '两亿行全部比一遍，会不会影响线上？', a: '从从库读，分小段慢慢跑，跑一两天也没关系。以后只比最近有变化的行，用更新时间筛选，量就很小了。' },
      ] },
      { lv: 2, q: '切读的时候，为什么按用户编号分，而不是随机抽 10% 的请求？', a: '三个原因：\n\n- **体验一致**：同一个人始终看同一边，不会忽新忽旧\n- **范围可控**：出了问题，知道是哪些人受影响，方便补救\n- **方便排查**：可以把自己人放进第一批，先踩坑', f: [
        { q: '1% 的时候一切正常，是不是就可以放心切到 100%？', a: '不行。有一类问题只和**量**有关：缺索引、连接数不够、缓存没热。1% 时完全看不出来。应该 1%、5%、20%、50% 一级一级地上，每一级都覆盖一次业务高峰。' },
      ] },
      { lv: 2, q: '全部切到新库以后才发现严重问题，怎么退回去？', a: '看旧库还新不新：\n\n- **还在双写**：直接把读切回去，几秒完成\n- **已经停写旧库**：旧库落后了，不能直接切\n\n所以切写时应该==把同步方向反过来==：新库为准，同时把改动同步回旧库，保留一两周。这样哪怕写已经切了，也还能退。', f: [
        { q: '那什么时候才能真正下掉旧库？', a: '覆盖完一个完整的业务周期，比如跑过一次月底结算、一次大促；确认没有任何程序还在连旧库；最后备份一份再删。急着省那点机器钱不值得。' },
      ] },
      { lv: 2, q: '应用双写和订阅 binlog，怎么选？', a: '- 写入的地方少、新旧结构差别大，选**双写**，转换逻辑写在代码里最灵活\n- 写入的地方多，还有定时任务、人工脚本在改，选**订阅 binlog**，==一处都不会漏==\n\n很多团队两者结合：用 binlog 完成同步和回填，只在最后切换时改代码。' },
    ],
    refs: [
      ['Stripe：大规模在线迁移的四个阶段', 'https://stripe.com/blog/online-migrations'],
      ['gh-ost：项目说明', 'https://github.com/github/gh-ost'],
      ['gh-ost：最后怎么交换表名', 'https://github.com/github/gh-ost/blob/master/doc/cut-over.md'],
      ['Percona：pt-online-schema-change', 'https://docs.percona.com/percona-toolkit/pt-online-schema-change.html'],
      ['MySQL 手册：在线改表支持哪些操作', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html'],
      ['MySQL 手册：元数据锁', 'https://dev.mysql.com/doc/refman/8.4/en/metadata-locking.html'],
      ['MySQL 手册：lock_wait_timeout', 'https://dev.mysql.com/doc/refman/8.4/en/server-system-variables.html#sysvar_lock_wait_timeout'],
      ['GitHub：Scientist，用真实流量做对比', 'https://github.com/github/scientist'],
    ],
  });

  /* ---------- 亲手搬家 ---------- */
  const N = 200, SAY = {
    start: '现在读写都在旧库，新库是空的。先动哪一个？点「开始回填」之前，想想用户还在不停地改。',
    bf1: '正在复制，可是用户还在改旧库。==复制过的行又被改了，新库不知道==，于是变红。',
    bad: '复制完了，红的却越来越多：新的改动一直没有进新库。应该==先两边都写，再回填==。现在补救：先两边都写，再点「逐行对比并修好」。',
    dw: '从现在起，每次写入两边都有。以前的老数据新库还没有，点「开始回填」。',
    bf2: '一边双写，一边回填。用户刚改过的行，新库已经有了，==回填遇到就跳过==。',
    fix: '还有一些行不一样，是双写之前留下的。点「逐行对比并修好」。', ready: '==两边完全一样了。== 可以把「读」切到新库。',
    early: '==切早了==：新库里有空的、有旧的，用户正在读到错的数据。赶快切回「读旧库」。', drift: '读新库，却只写旧库：用户刚改完，一刷新又变回去了。',
    safe: '读已经在新库上，旧库也还在同步更新，==随时可以切回去==。观察几天，再走最后一步。', lag: '写进了新库，却还在读旧库，用户改完自己看不到。',
    end: '搬家完成。旧库从此不再更新，==现在切回去就会读到旧数据==。所以停写旧库一定放在最后。',
  };
  CS.demo('case-dual', {
    type: 'sim', title: '搬家：别让任何人读到错的', size: [980, 390], minW: 700, intro: SAY.start,
    stats: [{ key: 'mi', label: '新库还缺' }, { key: 'st', label: '新库里是旧值', tone: 'red' }, { key: 'er', label: '用户读错', tone: 'red' }, { key: 'bk', label: '能切回旧库吗', tone: 'green' }],
    controls: [{ type: 'seg', key: 'w', label: '写', choices: [['old', '只写旧库'], ['both', '两边都写'], ['new', '只写新库']] }, { type: 'seg', key: 'r', label: '读', choices: [['old', '读旧库'], ['new', '读新库']] }, { type: 'button', label: '开始回填', tone: 'blue', act: s => { if (s.d.bf < 0) s.d.bf = 0; } }, { type: 'button', label: '逐行对比并修好', act: s => { s.d.cp = 0; } }],
    init(s, v, api) {
      const d = (s.d = { T: Array(N).fill(1), O: Array(N).fill(1), W: Array(N).fill(0), bf: -1, cp: -1, e: 0, er: 0, D: [], k: 'start' }), mk = X => { const g = s.group(0, 0), L = []; for (let i = 0; i < N; i++) { const r = CS.S('rect', { x: X + (i % 20) * 20, y: 150 + Math.floor(i / 20) * 20, width: 16, height: 16, rx: 3 }, g.el); r.style.transition = 'fill .35s'; L.push(r); } return L; };
      s.host(490, 46, 'server', { label: '应用', tone: 'orange', k: 0.9 }); s.panel(28, 108, 424, 254, '旧库', { tone: 'blue' }); s.panel(528, 108, 424, 254, '新库', { tone: 'green' });
      d.ro = mk(42); d.rw = mk(542); s.C = { ow: s.chip(330, 128, '在写', { tone: 'blue', solid: true, size: 12.5 }), or: s.chip(400, 128, '在读', { tone: 'orange', solid: true, size: 12.5 }), nw: s.chip(830, 128, '在写', { tone: 'blue', solid: true, size: 12.5 }), nr: s.chip(900, 128, '在读', { tone: 'orange', solid: true, size: 12.5 }) };
      s.cur = s.group(0, 0, { layer: 'front' }); CS.S('rect', { x: -10, y: -10, width: 20, height: 20, rx: 4, style: 'fill:none;stroke:var(--yellow-e);stroke-width:3' }, s.cur.el); s.cur.set({ o: 0 });
      s.at = (X, i) => [X + (i % 20) * 20 + 8, 158 + Math.floor(i / 20) * 20];
      s.paint = i => { const o = d.ro[i].style, w = d.rw[i].style, bad = d.O[i] !== d.T[i]; o.fill = bad ? 'var(--red-e)' : 'var(--blue-f)'; o.stroke = bad ? 'var(--red-e)' : 'var(--blue-e)'; const m = !d.W[i], st = !m && d.W[i] !== d.T[i]; w.fill = m ? 'transparent' : st ? 'var(--red-e)' : 'var(--green-f)'; w.stroke = m ? 'var(--ink3)' : st ? 'var(--red-e)' : 'var(--green-e)'; w.strokeDasharray = m ? '2 2.6' : ''; };
      for (let i = 0; i < N; i++) s.paint(i);
      s.dot = (tone, i, from, to, kind) => { const n = s.group(from[0], from[1], { layer: 'front' }); CS.S('circle', { r: 5.5, style: 'fill:var(--e)' }, n.el); n.tone(tone); d.D.push({ n, i, from, to, kind, t: 0 }); };
    },
    tick(s, dt, v, api) {
      const d = s.d; d.e += dt * 12;
      while (d.e > 1) { d.e--; const i = Math.floor(Math.random() * N); if (Math.random() < 0.45) { const A = v.w === 'both' ? ['O', 'W'] : v.w === 'old' ? ['O'] : ['W']; A.forEach((k, j) => s.dot('blue', i, [490, 74], s.at(k === 'O' ? 42 : 542, i), j ? 'w2' : 'w')); } else { const ok = v.r === 'old' ? d.O[i] === d.T[i] : d.W[i] === d.T[i]; s.dot(ok ? 'orange' : 'red', i, s.at(v.r === 'old' ? 42 : 542, i), [490, 74], ok ? 'r' : 'x'); } }
      for (let k = d.D.length - 1; k >= 0; k--) { const p = d.D[k]; p.t = Math.min(1, p.t + dt * 2.6); p.n.set({ x: p.from[0] + (p.to[0] - p.from[0]) * p.t, y: p.from[1] + (p.to[1] - p.from[1]) * p.t }); if (p.t === 1) { if (p.kind === 'w') { const i = p.i, x = ++d.T[i]; if (v.w !== 'new') d.O[i] = x; if (v.w !== 'old') d.W[i] = x; s.paint(i); } if (p.kind === 'x') d.er++; p.n.remove(); d.D.splice(k, 1); } }
      const scan = (key, sp, f) => { if (d[key] < 0 || d[key] >= N) return false; const to = Math.min(N, d[key] + dt * sp); for (let i = Math.ceil(d[key]); i < to; i++) { f(i); s.paint(i); } d[key] = to; const [x, y] = s.at(542, Math.min(N - 1, Math.floor(to))); s.cur.set({ x, y, o: 1 }); return true; };
      const a = scan('cp', 60, i => { if (v.w !== 'new') d.W[i] = d.O[i]; }), b = !a && scan('bf', 26, i => { if (!d.W[i]) d.W[i] = d.O[i]; }); if (!a && !b) s.cur.set({ o: 0 });
      let mi = 0, st = 0, od = 0; for (let i = 0; i < N; i++) { if (!d.W[i]) mi++; else if (d.W[i] !== d.T[i]) st++; if (d.O[i] !== d.T[i]) od++; }
      const run = d.bf >= 0 && d.bf < N, k = v.w === 'new' ? (v.r === 'new' ? (mi || st ? 'early' : 'end') : 'lag') : v.r === 'new' ? (mi || st ? 'early' : v.w === 'both' ? 'safe' : 'drift') : v.w === 'both' ? (run ? 'bf2' : mi ? 'dw' : st ? 'fix' : 'ready') : run ? 'bf1' : d.bf >= N ? 'bad' : 'start'; if (k !== d.k) { d.k = k; api.log(SAY[k]); }
      const on = { ow: v.w !== 'new', nw: v.w !== 'old', or: v.r === 'old', nr: v.r === 'new' }; for (const q in on) s.C[q].set({ o: on[q] ? 1 : 0.12 });
      api.stat('mi', mi + ' 行'); api.stat('st', st + ' 行', st ? 'red' : 'green'); api.stat('er', d.er + ' 次', d.er ? 'red' : 'green'); api.stat('bk', od ? '不能，它落后了 ' + od + ' 行' : '随时可以', od ? 'red' : 'green');
    },
  });

  /* ---------- 回填撞上修改 ---------- */
  CS.demo('case-backfill', {
    title: '回填程序手里，拿着一个旧值', size: [980, 420], minW: 680,
    options: [{ key: 'm', label: '写法', choices: [['over', '回填直接覆盖'], ['upd', '双写只会更新'], ['ok', '两边都写对']] }],
    intro: '第 7 行的余额是 100。回填程序刚把它读出来，还没写进新库，用户就把它改成了 80。',
    setup(s) {
      s.q = s.seq([{ id: 'u', x: 90, label: '用户的写入', icon: 'user', tone: 'blue', side: 1 }, { id: 'o', x: 330, label: '旧库', icon: 'db', tone: 'gray', side: 1 }, { id: 'b', x: 590, label: '回填程序', icon: 'gear', tone: 'purple', side: 1 }, { id: 'n', x: 830, label: '新库', icon: 'db', tone: 'green', side: 1 }], { slope: 20, gap: 13 });
      s.st = async (id, str, tone) => { const c = s.q.state(id, str, tone); await s.q.adv(28); return c; }; s.q.state('o', '100', 'gray'); s.q.state('n', '还没有这行', 'gray'); s.q.y += 32; ['o', 'n'].forEach(k => s.q.L[k].cur.bar.setAttribute('height', 32));
    },
    steps: o => {
      const read = { t: '回填程序读出第 7 行：100', d: '它把 100 拿在手里，正准备写到新库去。这中间有一小段时间。', async run(s) { await s.q.msg('b', 'o', '读第 7 行', { tone: 'purple' }); await s.q.msg('o', 'b', '100', { tone: 'purple', dash: true }); } };
      if (o.m === 'over') return [read, { t: '用户把它改成 80，两边都写了', d: '双写正常工作，新库里已经是最新的 80。', async run(s) { await s.q.msg('u', 'o', '改成 80', { tone: 'blue' }); await s.st('o', '80', 'gray'); await s.q.msg('u', 'n', '写入 80', { tone: 'blue' }); await s.st('n', '80', 'green'); } }, { t: '回填程序这才写入：100', d: '它不管新库里有没有，直接覆盖。==旧值盖住了新值==，用户的修改凭空消失，而且没有任何报错。', async run(s) { await s.q.msg('b', 'n', '覆盖成 100', { tone: 'red' }); const c = await s.st('n', '100，错了', 'red'); if (!s.instant) await c.shake(); } }];
      if (o.m === 'upd') return [read, { t: '用户改成 80，新库却没有这一行', d: '双写用的是更新语句。新库里还没有第 7 行，==影响 0 行，什么都没发生==。', async run(s) { await s.q.msg('u', 'o', '改成 80', { tone: 'blue' }); await s.st('o', '80', 'gray'); await s.q.msg('u', 'n', '更新成 80', { tone: 'blue' }); await s.st('n', '影响 0 行', 'yellow'); } }, { t: '回填程序：没有才插入，于是插入 100', d: '回填的写法没有错，但手里是旧值。==两边又不一样了。== 问题出在双写只会更新。', async run(s) { await s.q.msg('b', 'n', '没有才插入 100', { tone: 'red' }); const c = await s.st('n', '100，错了', 'red'); if (!s.instant) await c.shake(); } }];
      return [read, { t: '用户改成 80，新库没有就插入整行', d: '双写时把==完整的一行==写过去：有就更新，没有就插入。', async run(s) { await s.q.msg('u', 'o', '改成 80', { tone: 'blue' }); await s.st('o', '80', 'gray'); await s.q.msg('u', 'n', '没有就插入 80', { tone: 'blue' }); await s.st('n', '80', 'green'); } }, { t: '回填程序：已经有了，跳过', d: '新库里的一定比手里的新，所以不用比较，直接放弃。两边都是 80。', async run(s) { await s.q.msg('b', 'n', '没有才插入 100', { tone: 'purple' }); await s.st('n', '已经有了，还是 80', 'green'); } }];
    },
  });

  /* ---------- 灰度切读 ---------- */
  CS.demo('case-switch', {
    type: 'sim', title: '新库里藏着两个问题', size: [980, 330], minW: 660, intro: '每个圆点是一个用户，蓝色读旧库，绿色读新库。慢慢切到 100%，==让受影响的人越少越好==。',
    stats: [{ key: 'n', label: '正在用新库', tone: 'green' }, { key: 'x', label: '前后受影响的用户', tone: 'red' }, { key: 'f', label: '发现的问题', tone: 'yellow' }],
    controls: [{ type: 'seg', key: 'p', label: '切到新库的比例', choices: [[0, '0'], [1, '1%'], [5, '5%'], [20, '20%'], [50, '50%'], [100, '100%']] }, { type: 'button', label: '马上切回旧库', tone: 'red', act: (s, v, api) => api.set('p', 0) }, { type: 'button', label: '修好发现的问题', act: (s, v, api) => { const d = s.d; if (d.fa && !d.oa) { d.oa = 1; api.log('修好了：迁移程序现在能处理那些老格式的数据。==接着往上切==。'); } else if (d.fb && !d.ob) { d.ob = 1; api.log('修好了：给新库补上了缺的索引。继续。'); } else api.log('目前没有发现还没修的问题。它们要==切过去才会露出来==。'); } }],
    init(s, v, api) {
      const d = (s.d = { U: [], hit: 0, t: 0, fa: 0, fb: 0, oa: 0, ob: 0, over: 0 }); for (let i = 0; i < 400; i++) { const x = 98 + (i % 40) * 20.1, y = 54 + Math.floor(i / 40) * 25, c = CS.S('circle', { cx: x, cy: y, r: 7.4 }, s.group(0, 0).el); c.style.transition = 'fill .3s'; const h = (i * 37 + 11) % 100; d.U.push({ c, h, bad: (i * 7919) % 23 === 3 && h > 1, was: 0, cur: 0 }); }
      const e = d.U.filter(u => u.bad && u.h < 5).length; if (!e) d.U.find(u => u.h === 3).bad = true; s.text(490, 312, '一共 400 个用户，按编号决定读哪一边', { size: 14, cls: 'mut' });
    },
    tick(s, dt, v, api) {
      const d = s.d, p = +v.p; d.t += dt; let n = 0;
      if (d.p !== p) { d.p = p; d.t = 0; if (!p && d.hit) api.log('全部回到旧库，用户马上恢复正常。先把发现的问题修好，再重新开始。'); else if (p && !(d.over)) api.log(p === 1 ? '先放 1% 过去，只有 4 个人。观察一会儿。' : '新库上的用户变多了，观察一会儿，看有没有变红。'); }
      const hit = u => { if (!u.was) { u.was = 1; d.hit++; } u.cur = 1; };
      d.U.forEach(u => { const on = u.h < p; if (on) n++; if (!on) u.cur = 0; else { if (u.bad && !d.oa && d.t > 0.5) { hit(u); if (!d.fa) { d.fa = 1; api.log('**发现问题一**：有些老用户的数据格式特殊，新库里读不出来。==人数少的时候就能碰到。== 切回去，或者直接修好它。'); } } else if (p >= 50 && !d.ob && d.t > 0.8 && Math.random() < dt * 0.22) { hit(u); if (!d.fb) { d.fb = 1; api.log('**发现问题二**：新库少建了一个索引，人少时看不出来，==到了一半流量才扛不住==。'); } } else if ((u.bad && d.oa && !(p >= 50 && !d.ob)) || (d.oa && d.ob)) u.cur = 0; } u.c.style.fill = u.cur ? 'var(--red-e)' : on ? 'var(--green-e)' : 'var(--blue-e)'; });
      if (p === 100 && d.oa && d.ob && !d.over && d.t > 1.2) { d.over = 1; api.log('**全部切完，前后影响了 ' + d.hit + ' 个用户。** 点「重置」，然后直接切到 100%，比一比会影响多少人。'); }
      api.stat('n', n + ' 人'); api.stat('x', d.hit + ' 人', d.hit ? 'red' : 'green'); api.stat('f', (d.fa ? (d.oa ? '格式，已修' : '数据格式') : '') + (d.fa && d.fb ? '；' : '') + (d.fb ? (d.ob ? '索引，已修' : '缺索引') : '') || '还没有');
    },
  });

  /* ---------- 影子表 ---------- */
  CS.demo('case-ghost', {
    title: '改大表：先做一张影子表', size: [980, 450], minW: 700,
    options: [{ key: 'm', label: '工具', choices: [['gh', 'gh-ost，读 binlog'], ['pt', 'pt-osc，用触发器']] }],
    intro: '目标：给 orders 表加一列「备注」，期间用户照常下单。两种工具的思路相同，差别只在==怎么跟上用户的新改动==。',
    setup(s, o) {
      s.app = s.host(70, 130, 'server', { label: '用户的写入', tone: 'blue' }); s.n.po = s.panel(180, 50, 270, 238, 'orders，原表');
      s.R = [1, 2, 3, 4, 5].map((k, i) => s.box(315, 102 + i * 39, 230, 32, { label: '订单 ' + k + '，100 元', tone: 'gray', size: 14 })); s.G = []; s.gx = 800;
      if (o.m === 'gh') { s.n.bl = s.box(315, 370, 230, 50, { label: 'binlog', sub: '原表的所有改动都在这里', tone: 'purple', size: 15.5, subMono: false }); s.n.gh = s.box(800, 370, 230, 50, { label: 'gh-ost', sub: '自己读日志、自己写影子表', tone: 'orange', size: 15.5, subMono: false }); }
      s.cp = async i => { if (!s.instant) { const f = s.box(315, 102 + i * 39, 230, 32, { label: '订单 ' + (i + 1), tone: 'yellow', size: 14 }); await f.to({ x: s.gx }, 420); f.remove(); } s.G[i] = s.box(s.gx, 102 + i * 39, 270, 32, { label: '订单 ' + (i + 1) + '，100 元，备注空', tone: 'green', size: 14 }); };
    },
    steps: o => {
      const gh = o.m === 'gh';
      return [
        { t: '建一张空表，先把新列加好', d: '空表改结构是一瞬间的事。这张表就叫影子表，用户看不到它。' + (gh ? '' : ' 同时在原表上装三个触发器：增、删、改。'), async run(s) { s.n.pg = s.panel(650, 50, 300, 238, gh ? '_orders_gho，多了一列' : '_orders_new，多了一列', { tone: 'green' }); if (!s.instant) await s.n.pg.pop(); if (!gh) { s.n.tr = s.box(550, 155, 130, 54, { label: '触发器', sub: '增、删、改', tone: 'red', size: 15 }); if (!s.instant) await s.n.tr.pop(); } } },
        { t: '一批一批，把老数据复制过去', d: (gh ? '默认每批 1000 行。' : '从每批 1000 行开始，再自动调整到每批大约半秒。') + '每批都很短，不会长时间锁住谁。', async run(s) { for (const i of [0, 1, 2]) await s.cp(i); } },
        gh ? { t: '用户改了第 2 单，工具从日志里看到了', d: '用户写原表和平时完全一样。改动本来就会记进 binlog，gh-ost ==假装自己是一台从库==，读到以后再去改影子表。', async run(s) { await s.fly(s.app, s.R[1], { label: '改成 80', tone: 'blue' }); s.R[1].label('订单 2，80 元').tone('blue'); await s.fly(s.R[1], s.n.bl, { label: '记日志', tone: 'purple' }); await s.fly(s.n.bl, s.n.gh, { label: '读到改动', tone: 'orange' }); await s.fly(s.n.gh, s.G[1], { label: '80', tone: 'orange' }); s.G[1].label('订单 2，80 元，备注空').tone('blue'); } }
          : { t: '用户改了第 2 单，触发器跟着多写一份', d: '触发器和用户的写入==在同一个事务里==。用户的每一次写，都要多等一次写影子表。', async run(s) { await s.fly(s.app, s.R[1], { label: '改成 80', tone: 'blue' }); s.R[1].label('订单 2，80 元').tone('blue'); await s.fly(s.R[1], s.n.tr, { label: '触发', tone: 'red' }); await s.fly(s.n.tr, s.G[1], { label: '80', tone: 'red' }); s.G[1].label('订单 2，80 元，备注空').tone('blue'); s.n.slow = s.chip(70, 196, '等两次写完', { tone: 'red', size: 13 }); if (!s.instant) await s.n.slow.pop(); } },
        gh ? { t: '高峰期到了，让它完全停下', d: '改动都留在 binlog 里，跑不掉。gh-ost 可以==一动不动地等==，高峰过去再从刚才的位置继续。', async run(s) { s.n.gh.tone('gray').label('gh-ost，暂停中').sub('什么都不写'); if (!s.instant) await s.n.gh.pulse(); await s.fly(s.app, s.R[0], { label: '照常写', tone: 'blue' }); s.R[0].label('订单 1，95 元').tone('blue'); await s.fly(s.R[0], s.n.bl, { label: '记日志', tone: 'purple' }); await s.wait(500); s.n.gh.tone('orange').label('gh-ost，继续').sub('从刚才的位置读'); await s.fly(s.n.gh, s.G[0], { label: '95', tone: 'orange' }); s.G[0].label('订单 1，95 元，备注空').tone('blue'); } }
          : { t: '高峰期到了，复制能停，触发器停不了', d: '一旦拆掉触发器，中间的改动就漏了。所以==最忙的时候，每次写入仍然是双倍的活==。', async run(s) { s.n.tr.label('不能拆').sub('拆了就会漏'); if (!s.instant) await s.n.tr.shake(); await s.fly(s.app, s.R[0], { label: '改成 95', tone: 'blue' }); s.R[0].label('订单 1，95 元').tone('blue'); await s.fly(s.R[0], s.n.tr, { label: '触发', tone: 'red' }); await s.fly(s.n.tr, s.G[0], { label: '95', tone: 'red' }); s.G[0].label('订单 1，95 元，备注空').tone('blue'); } },
        { t: '复制完、追平了，一瞬间交换名字', d: '原子地改名：影子表变成 orders，原表让位。用户最多==感觉到一次很短的停顿==。' + (gh ? '旧表默认留着，确认没问题再自己删。' : 'pt-osc 默认马上删掉旧表，想留着备用要加 {--no-drop-old-table}。'), async run(s) { for (const i of [3, 4]) await s.cp(i); if (!s.instant) await s.wait(300); s.n.a = s.box(315, 316, 230, 34, { label: gh ? '改名为 _orders_del，默认留着' : '改名为 _orders_old，默认删掉', tone: 'gray', size: 13.5 }); s.n.b = s.box(800, 316, 230, 34, { label: '现在它才是 orders', tone: 'green', solid: true, size: 15 }); if (!s.instant) await Promise.all([s.n.a.pop(), s.n.b.pop()]); s.R.forEach(r => r.dim(0.35)); if (gh) s.n.gh.label('gh-ost，完成').sub('可以退出了').tone('gray'); else { s.n.tr.label('触发器删掉').sub('任务完成').tone('gray'); if (s.n.slow) s.n.slow.set({ o: 0 }); } s.path('M70 92V22H800V42M793 34L800 43L807 34', { tone: 'blue', lw: 2.4 }); s.n.to = s.chip(435, 22, '以后的写入都到这里', { tone: 'blue', solid: true, size: 13.5 }); if (!s.instant) await s.n.to.pop(); } },
      ];
    },
  });

  /* ---------- 一条改表语句堵住所有人 ---------- */
  CS.demo('case-mdl', {
    type: 'sim', title: '一条改表语句，怎么堵住所有人', size: [980, 268], minW: 660, intro: '先直接点「执行改表」，看有没有事。再点「来一个长事务」，紧接着改表。',
    stats: [{ key: 'c', label: '占用的连接，共 40 个', tone: 'blue' }, { key: 'x', label: '拿不到连接，失败', tone: 'red' }, { key: 'a', label: '改表语句', tone: 'yellow' }],
    controls: [{ type: 'button', label: '来一个长事务', tone: 'red', act: (s, v, api) => { if (!s.d.R.some(q => q.k === 'long')) s.add('long'); api.log('有人开了事务，查完没提交，要 15 秒才结束。注意：==这时普通查询一点事都没有==。现在去改表试试。'); } }, { type: 'button', label: '执行改表', act: (s, v, api) => { if (!s.d.Q.concat(s.d.R).some(q => q.k === 'alt')) s.add('alt'); } }, { type: 'toggle', key: 'lim', label: '最多等 1 秒，等不到就放弃' }],
    init(s, v, api) {
      const d = (s.d = { Q: [], R: [], F: [], e: 0, x: 0, st: '还没执行', re: 0 }); s.panel(24, 30, 570, 156, '在门外等元数据锁'); s.n.t = s.panel(660, 30, 296, 156, 'orders 表，正在使用', { tone: 'green' }); s.text(627, 108, '→', { size: 26, cls: 'mut' }); s.text(24, 206, '连接池', { size: 13.5, cls: 'mut', anchor: 'start' }); s.n.bar0 = s.panel(24, 220, 932, 22, ''); s.bar = CS.S('rect', { x: 24, y: 220, width: 0, height: 22, rx: 6, style: 'fill:var(--e)' }, s.group(0, 0).el);
      s.add = k => { const n = s.group(-20, 100, { layer: 'front' }), big = k === 'alt', w = big ? 92 : k === 'long' ? 76 : 0; if (w) { CS.S('rect', { x: -w / 2, y: -13, width: w, height: 26, rx: 6, style: 'fill:var(--e)' }, n.el); CS.mkText(n.el, 0, 0, big ? '改表' : '长事务', { size: 13.5, weight: 700, cls: 'on' }); } else CS.S('circle', { r: 7.5, style: 'fill:var(--e)' }, n.el); n.tone(big ? 'yellow' : k === 'long' ? 'red' : 'blue'); d.Q.push({ k, n, t: k === 'long' ? 15 : big ? 1.2 : 0.35 + Math.random() * 0.3, w: 0 }); };
    },
    tick(s, dt, v, api) {
      const d = s.d, used = () => d.Q.concat(d.R).filter(q => q.k !== 'alt').length; d.e += dt * 9;
      while (d.e > 1) { d.e--; if (used() >= 40) { d.x++; const n = s.group(8 + Math.random() * 14, 110, { layer: 'front' }); CS.S('circle', { r: 7.5, style: 'fill:var(--e)' }, n.el); n.tone('red'); d.F.push(n); if (d.x === 1) api.log('==40 个连接全部被占住，后来的请求直接失败==。元凶是那个长事务，改表语句把大家一起堵在了门外。'); } else s.add('q'); }
      while (d.Q.length) { const h = d.Q[0]; if (d.R.some(q => q.k === 'alt')) break; if (h.k === 'alt' && d.R.length) break; d.Q.shift(); d.R.push(h); if (h.k === 'alt') { d.st = '正在改'; } }
      const w = d.Q.find(q => q.k === 'alt'); if (w) { w.w += dt; d.st = '等了 ' + w.w.toFixed(0) + ' 秒'; if (w.w > 0.6 && !w.told) { w.told = 1; api.log(v.lim ? '改表语句在等长事务结束，后面的查询也被挡住了。不过==它只等 1 秒==。' : '改表语句要等长事务结束。它在等，==后面来的查询全都排在它后面==，连简单的查询也过不去。'); } if (v.lim && w.w > 1) { d.Q.splice(d.Q.indexOf(w), 1); w.n.remove(); d.st = '放弃，稍后再试'; d.re = 4; api.log('等不到就放弃，后面的查询立刻放行。==业务几乎没有感觉==，过几秒再试一次。'); } }
      if (d.re > 0) { d.re -= dt; if (d.re <= 0 && v.lim) s.add('alt'); }
      d.R = d.R.filter(q => { q.t -= dt; if (q.t > 0) return true; if (q.k === 'alt') { d.st = '改好了'; api.log('改好了。没有长事务挡路的时候，改表一下子就过去，后面的查询只停了一小会儿。'); } if (q.k === 'long') api.log('长事务终于结束了，门外的查询一拥而入。'); q.out = 1; d.F.push(q.n); q.n.tone('gray'); return false; });
      const L = Math.min(1, dt * 10); let cx = 556, cy = 80; d.Q.forEach(q => { const wd = q.k === 'alt' ? 104 : q.k === 'long' ? 88 : 23; if (cx - wd < 40) { cx = 556; cy += 34; } q.n.set({ x: q.n.x + (cx - wd / 2 + 10 - q.n.x) * L, y: q.n.y + (cy - q.n.y) * L }); cx -= wd; });
      let k = 0; d.R.forEach(q => { const X = q.k === 'q' ? 700 + (k % 9) * 27 : 808, Y = q.k === 'q' ? 122 + Math.floor(k++ / 9) * 26 : 78; q.n.set({ x: q.n.x + (X - q.n.x) * L, y: q.n.y + (Y - q.n.y) * L }); });
      for (let i = d.F.length - 1; i >= 0; i--) { const n = d.F[i]; n.set({ o: n.o - dt * 2.4, y: n.y + dt * 70 }); if (n.o <= 0) { n.remove(); d.F.splice(i, 1); } }
      const u = used(); s.bar.setAttribute('width', clamp(u / 40, 0, 1) * 932); s.bar.style.fill = u >= 40 ? 'var(--red-e)' : u > 20 ? 'var(--yellow-e)' : 'var(--blue-e)'; api.stat('c', u + ' 个', u >= 40 ? 'red' : 'blue'); api.stat('x', d.x + ' 次', d.x ? 'red' : 'green'); api.stat('a', d.st);
    },
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-migrate-quest', {
    title: '两亿行，搬到新库',
    rounds: [
      { q: '「第一步做什么？」', opts: [
        { t: '先在代码里加双写和开关，旧库为准，新库写失败只记日志。', s: 2, big: '从这一刻起不再漏', r: '有了双写，以后的改动两边都有，==只剩下过去的数据要补==。' },
        { t: '先把两亿行复制过去，复制完再开双写。', s: 0, big: '漏了 11 小时的修改', r: '复制期间用户改过的行，新库全都不知道，还说不清是哪些。' },
        { t: '挂一个停机公告，凌晨停 11 个小时。', s: 1, big: '简单，但业务不答应', r: '最简单，也最不容易错。如果是能停的内部系统，其实是个好办法，但题目说了不能停。' },
      ] },
      { q: '「老数据怎么补过去？」', opts: [
        { t: '从从库按主键一批一千行地读，新库没有的才插入，延迟大了就停一停。', s: 2, big: '11 小时，用户没感觉', r: '==小步、可停、不覆盖==，三点都说到了。' },
        { t: '一条语句：INSERT INTO 新表 SELECT * FROM 旧表。', s: 0, big: '主从延迟 3 小时', r: '一个巨大的事务，锁住大量数据，日志暴涨，中途失败还要回滚很久。' },
        { t: '一批一千行，直接覆盖写进新库。', s: 1, big: '有 40 行变回了旧值', r: '碰巧撞上用户正在改的那几行，把新值盖掉了。没有报错，对比时才发现。' },
      ] },
      { q: '「复制完了，你怎么敢把读切过去？」', opts: [
        { t: '先逐段校验，再让真实的读请求两边都查、后台比较，差异降到零才开始切。', s: 2, big: '提前发现 3 处不同', r: '比数据，也比查询结果。==排序不同、少了索引这类问题，只有真实流量才照得出来。==' },
        { t: '比一下两边的总行数，一样就切。', s: 0, big: '行数一样，内容不一样', r: '行数相同只说明没少行，说明不了里面的值对不对。' },
        { t: '随机抽一万行对比。', s: 1, big: '两亿行里抽了一万行', r: '能发现大面积的问题，发现不了只影响几百行的特殊格式。' },
      ] },
      { q: '「怎么切？」', opts: [
        { t: '按用户编号，从 1% 到 100% 分几级，每级过一次高峰，开关一秒切回。', s: 2, big: '影响了 2 个用户', r: '小问题在小范围里暴露，==大问题出现时也能马上退回去==。' },
        { t: '每个请求随机，10% 走新库。', s: 1, big: '「我的订单怎么一会儿有一会儿没」', r: '同一个人的请求忽左忽右，两边稍有差别，用户看到的就是时有时无。' },
        { t: '凌晨一次切到 100%，早上看有没有问题。', s: 0, big: '早高峰全站变慢', r: '凌晨人少，看不出缺了索引。等早上人来了，所有用户一起受影响。' },
      ] },
      { q: '「全部切过去一个月后，要给新表再加一列。怎么做？」', opts: [
        { t: '写明用瞬间完成的方式，等锁最多 1 秒，等不到就放弃，低峰期重试。', s: 2, big: '20 毫秒', r: '快，而且==最坏的情况也只是没改成==，不会堵住别人。' },
        { t: '直接执行 ALTER，MySQL 8 加列很快的。', s: 0, big: '全站卡住 90 秒', r: '正好有个报表查询跑了一分多钟，改表在等它，所有人在等改表。' },
        { t: '用 gh-ost 重建整张表。', s: 1, big: '安全，跑了 9 小时', r: '不会出事，但只是加一列，没有必要把两亿行再复制一遍。' },
      ] },
    ],
    end: '先不再漏，再补过去；先小范围，再全部；没有回头路的事，放到最后做。',
  });
})();
