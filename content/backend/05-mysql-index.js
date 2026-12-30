(() => {
  const CS = window.CS, { el, inline, esc } = CS;

  CS.chapter({
    id: 'mysql-index', line: 'B', no: 5, freq: 3,
    name: '索引与 B+ 树', short: '索引', en: 'Indexes & the B+ Tree', kw: '聚簇索引 二级索引 回表 覆盖索引 索引下推 ICP 最左前缀 联合索引 EXPLAIN 页分裂 自增主键 UUID 深分页 filesort 树高 2000万',
    sum: '亲手插入数据看树怎么长高、怎么分裂，再看一条 SQL 怎样用好或用坏索引。',
    lead: '索引的目的只有一个：==少读几个数据页==。数据库读磁盘以 16 KB 的页为单位，一次约 0.1 毫秒，而内存里比较一次不到 1 微秒。所以整个设计都在追求**树尽量矮**，让查一行只碰三四个页。',
    tldr: [
      'B+ 树：非叶子节点**只存键和指针**，数据全在叶子；叶子之间用**双向链表**相连。',
      '矮：一页能放上千个键，==三层就能存千万级数据==，根节点常驻内存，通常只要 1 到 2 次磁盘 I/O。',
      'InnoDB 的表本身就是一棵按主键排序的 B+ 树，叫**聚簇索引**；二级索引的叶子存的是**主键值**。',
      '用二级索引查整行要**回表**；要的列都在索引里就不用回表，叫**覆盖索引**。',
      '联合索引 (a, b, c) 先按 a 排，a 相同按 b 排。==跳过前面的列，后面就是乱的==，这就是最左前缀。',
      '范围条件之后的列不能再用来缩小扫描范围，但可以通过**索引下推**减少回表。',
      '失效的本质是**破坏了有序性**：对列用函数、隐式类型转换、左模糊。',
      '主键尽量**短且递增**。随机主键（UUIDv4）会频繁页分裂，还会让所有二级索引变大。',
    ],
    body: String.raw`
## 亲手种一棵 B+ 树

紫色是非叶子节点，只存键；蓝色是叶子，下面的绿条代表整行数据。先点几次「插入」，注意==节点满了会怎样分裂、树是怎样长高的==。再分别试试「自增插入」和「随机插入」，对比页利用率和搬动的记录数。

@demo bptree

:::why 为什么是 B+ 树，而不是别的
- **哈希表**：等值查询最快，但无序，不能做范围查询、排序和前缀匹配。
- **二叉树、红黑树**：每个节点只有两个孩子，1000 万行要 24 层，意味着二十多次磁盘读取。
- **B 树**：非叶子节点也存数据，一页能放的键就少了，树更高；范围查询要在各层之间来回跳。
- **跳表**：同样有序，但节点分散，层数多，适合内存，不适合按页读取的磁盘。
- **B+ 树**：扇出大、树矮；范围查询找到起点后==顺着叶子链表往后读==；每次查询都走到叶子，性能稳定。
:::

## 三层能存多少行

拖动行的大小和主键类型，看每一层能装多少。

@demo tree-rows

:::warn 「单表不能超过 2000 万行」是怎么来的
就是按「主键 8 字节、每行 1 KB」算出三层树的容量约 2190 万。==它是一个估算，不是限制==。每行 200 字节的话三层能存一亿多；就算涨到四层，也只是多读一页，而且上层页基本都在内存里。

真正该拆表的信号是：索引大到内存放不下、单表 DDL 和备份太慢、写入成为瓶颈。
:::

## 聚簇索引、二级索引和回表

- **聚簇索引**：叶子上就是完整的行。每张表==有且只有一个==：有主键用主键；没有就选第一个非空唯一索引；再没有就用隐藏的 6 字节 {row_id}。
- **二级索引**：叶子上是「索引列 + 主键值」。查其他列要拿着主键再去聚簇索引找一次。

@demo back-table

为什么二级索引存主键值，而不是行的物理地址？因为页分裂时行会搬家，存地址就要更新所有二级索引；存主键则完全不用动。代价是多查一次树，而且==主键越长，每个二级索引都越大==。

## 联合索引与最左前缀

下面是索引 (a, b, c) 的叶子节点，按顺序排好了。选一个条件，绿色是命中的，黄色是扫描到但不符合的，灰色是根本不用看的。

@demo leftmost

- 等值条件的书写顺序无所谓，优化器会调整。
- {ORDER BY} 也遵循最左前缀：{WHERE a = 1 ORDER BY b} 可以直接利用索引顺序，不需要额外排序。
- 建联合索引时，==等值查询的列放前面，范围查询和排序的列放后面==；同类中区分度高的靠前。
- MySQL 8.0.13 起有**索引跳跃扫描**：如果 a 只有几个不同的值，即使条件里没有 a，也可能把每个 a 值各扫一遍。适用面窄，不要依赖它。

## 索引为什么没用上

| 写法 | 原因 | 改法 |
|---|---|---|
| {WHERE YEAR(create_time) = 2025} | 对列做了运算，函数结果是无序的 | {create_time >= '2025-01-01' AND create_time < '2026-01-01'} |
| {WHERE phone = 13800000000}，phone 是字符串 | 字符串和数字比较时，==把列转成数字==，等于对列用了函数 | 加引号 |
| {WHERE name LIKE '%张'} | 不知道开头，无法定位 | 改成 {'张%'}，或用全文索引、ES |
| {WHERE a = 1 OR b = 2}，b 没索引 | 查 b 反正要全表扫 | 给 b 建索引，或改写成 UNION |
| {WHERE status != 1} | 不等于往往命中大部分数据，优化器认为全表扫更快 | 看实际选择性 |
| 两表字符集不同的 JOIN | 比较前要转换字符集 | 统一成 utf8mb4 |

反过来也有一个常见误会：{WHERE id = '123'}（id 是整数）==可以用索引==，因为转换的是常量，不是列。

优化器选不选索引，看的是**成本估算**。统计信息过期时可能选错，可以 {ANALYZE TABLE}，或用 {FORCE INDEX} 临时救急。

## 看懂 EXPLAIN

| 列 | 重点看什么 |
|---|---|
| type | 从好到差：{const} > {eq_ref} > {ref} > {range} > {index} > {ALL}。==至少做到 range== |
| key / key_len | 实际用了哪个索引；key_len 能算出联合索引用到了几列 |
| rows / filtered | 估计要扫描多少行，过滤后剩多少 |
| Extra | {Using index} 覆盖索引，很好；{Using index condition} 用了索引下推；{Using filesort} 额外排序；{Using temporary} 用了临时表，要警惕 |

{type = index} 听起来不错，其实是**把整棵索引从头扫到尾**，只比全表扫好一点。

:::case 深分页为什么慢，怎么改
{SELECT * FROM orders ORDER BY id LIMIT 1000000, 10} 会先读出 1000010 行，再扔掉前 100 万行。

- **游标分页**：记住上一页最后的 id，{WHERE id > 1000000 ORDER BY id LIMIT 10}，每一页都一样快。缺点是不能跳页。
- **延迟关联**：先在覆盖索引上找出 10 个 id，再回表：
{SELECT o.* FROM orders o JOIN (SELECT id FROM orders ORDER BY create_time LIMIT 1000000, 10) t USING (id)}。
仍要扫描，但省去了 100 万次回表。
:::

## 主键为什么推荐自增

- **写入顺序**：自增主键总是追加到最后一页，写满就开新页。随机主键会插到任意一页中间，引发==页分裂==：申请新页、搬走一半数据、修改父节点，还会留下空洞。
- **内存命中**：随机写要访问的页分散在整棵树上，缓冲池装不下时就要频繁读写磁盘。
- **空间**：UUID 字符串 36 字节，bigint 只有 8 字节，每个二级索引都要带一份。
- 分布式环境不能用自增时，用**雪花 ID** 或 **UUIDv7**，它们大致按时间递增。
- 自增的缺点：会暴露业务量，可被遍历；高并发写入都集中在最后一页。
`,
    myths: [
      { s: '联合索引 (a, b)，查询写成 WHERE b = 1 AND a = 2 就用不上索引。', v: false, w: '条件的书写顺序不影响，优化器会自动调整。最左前缀看的是==有没有用到最左边的列==，不是写在前面还是后面。' },
      { s: '单表超过 2000 万行，性能就会急剧下降，必须分表。', v: false, w: '这个数字来自「每行 1 KB、三层 B+ 树」的估算。从三层变四层只多读一页。应当根据内存、慢查询和运维成本判断。' },
      { s: '索引建得越多，查询越快。', v: false, w: '每个索引都是一棵独立的树，写入时全部要维护，占用磁盘和缓冲池，还会增加优化器选择的成本。重复和长期不用的索引应当删除。' },
      { s: 'COUNT(1) 比 COUNT(*) 快。', v: false, w: 'MySQL 官方文档说明两者处理方式相同，没有性能差别。InnoDB 会自动挑最小的二级索引来扫。COUNT(列) 反而要判断是否为 NULL，结果含义也不同。' },
      { s: 'WHERE 条件里有 IS NULL，就一定用不了索引。', v: false, w: 'InnoDB 的二级索引会存储 NULL 值，IS NULL 可以走索引。真正的影响是 NULL 会让统计和比较的语义变复杂，所以建议列尽量 NOT NULL。' },
    ],
    qa: [
      { lv: 3, q: 'MySQL 为什么用 B+ 树做索引？', a: '核心目标是减少磁盘 I/O：\n\n- 非叶子节点只存键和指针，一页能放上千个，树只有三四层\n- 叶子用双向链表相连，范围查询和排序只需顺序读\n- 所有查询都走到叶子，耗时稳定\n\n哈希不支持范围；二叉树太高；B 树非叶子节点存数据，扇出小，范围查询要回溯。', f: [
        { q: 'B 树在什么情况下反而比 B+ 树好？', a: '如果大部分是单点查询，而且热点数据集中，B 树可能在上层就命中，不用走到叶子。MongoDB 的文档常说用 B 树，但它默认的 WiredTiger 引擎实际采用的是 B+ 树结构。' },
        { q: '三层 B+ 树大约能存多少行？怎么算？', a: '主键 bigint 8 字节 + 页指针 6 字节 = 14 字节，16 KB ÷ 14 ≈ 1170 个分支。每行 1 KB，叶子页放 16 行。1170 × 1170 × 16 ≈ **2190 万**。这是粗算，没有计入记录头和页的填充率。' },
        { q: '在一页 16 KB 里又是怎么找到那一行的？', a: '页内的记录按主键串成单向链表，并分成若干组，每组最大记录的位置存在**页目录**（槽）里。先对槽做二分查找定位到组，再在组内（最多 8 条）顺序查找。' },
      ] },
      { lv: 3, q: '聚簇索引和二级索引有什么区别？什么是回表？', a: '聚簇索引叶子节点存整行数据，一张表只有一个，通常是主键。二级索引叶子节点存索引列和主键值。\n\n通过二级索引查询索引中没有的列时，要用主键再到聚簇索引查一遍，叫**回表**。如果查询的列都包含在索引里，就不需要回表，叫**覆盖索引**。', f: [
        { q: '回表为什么慢？MySQL 有没有优化？', a: '二级索引里相邻的记录，主键往往是分散的，回表就成了大量**随机 I/O**。MRR（多范围读取）会先把主键收集起来排序，再按顺序回表，变成接近顺序的读取。' },
        { q: '回表行数很多时，为什么优化器宁愿全表扫描？', a: '随机读的单位成本比顺序读高得多。当需要回表的比例较大（经验上超过 20% 到 30%，具体看成本估算），直接顺序扫聚簇索引更便宜。' },
      ] },
      { lv: 3, q: '什么是最左前缀原则？', a: '联合索引按定义顺序逐列排序。只有前面的列确定后，后面的列才有序。所以必须从最左列开始连续使用；遇到范围条件（>、<、BETWEEN、LIKE 前缀）后，==该列能用，再后面的列不能用于定位==。', f: [
        { q: '索引 (a, b, c)，WHERE a = 1 AND b > 2 AND c = 3，用到了几列？', a: '定位用到 a 和 b。c 不能缩小扫描范围，但可以通过**索引下推**在索引内先判断，减少回表。如果把索引改成 (a, c, b)，三列就都能用于定位。' },
        { q: 'WHERE a >= 1 AND b = 2 能用到 b 吗？', a: '部分能。a = 1 的那一段里 b 有序，所以扫描起点可以精确定位到 (1, 2)，而不是 a = 1 的开头；a > 1 之后 b 就无序了。所以 >=、BETWEEN 会比 > 多利用一点点。' },
      ] },
      { lv: 3, q: '哪些情况下索引会失效？', a: '- 对索引列使用函数或表达式计算\n- 隐式类型转换（字符串列用数字比较）、字符集不一致\n- LIKE 以 % 开头\n- 不符合最左前缀\n- OR 的某一侧没有索引\n- 优化器估算认为全表扫描成本更低\n\n前三类的共同本质：**破坏了索引值的有序性**。', f: [
        { q: '一定要对列用函数怎么办？', a: 'MySQL 8.0.13 起支持**函数索引**：{CREATE INDEX idx ON t ((YEAR(create_time)))}。5.7 可以建一个生成列再给它加索引。' },
      ] },
      { lv: 2, q: '什么是索引下推？', a: '5.6 引入。没有它时，存储引擎只按能定位的列查找，逐条回表后交给服务层过滤。有了它，==把索引里包含的其他条件也交给引擎，在回表之前先判断==，减少回表次数。EXPLAIN 显示 {Using index condition}。只对二级索引有意义。' },
      { lv: 2, q: '一条 SQL 很慢，你怎么优化？', a: '1. 慢查询日志找到 SQL，确认是一直慢还是偶尔慢\n2. EXPLAIN 看 type、key、rows、Extra\n3. 加合适的联合索引，争取覆盖索引，消除 filesort\n4. 改写 SQL：避免 {SELECT *}、拆分大查询、优化深分页、小表驱动大表\n5. 仍不够：加缓存、归档历史数据、读写分离、分库分表', f: [
        { q: '平时很快，偶尔很慢，可能是什么原因？', a: '等锁（被别的事务占着行锁或元数据锁）、刷脏页（redo log 写满时要停下来刷盘）、缓冲池未命中、执行计划突变、机器资源被别的任务抢占。' },
      ] },
      { lv: 1, q: '自增主键用完了会怎样？', a: 'INT 无符号上限约 42.9 亿。用完后再插入会得到相同的值，报**主键冲突**。改成 BIGINT 即可，1800 多亿亿，基本用不完。没有主键时用的隐藏 row_id 只有 6 字节，用完会==从 0 重新开始并覆盖旧数据==，这是必须显式定义主键的又一个理由。' },
    ],
    refs: [['MySQL 8.4：InnoDB 索引的物理结构', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-physical-structure.html'], ['MySQL 8.4：聚簇索引与二级索引', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-index-types.html'], ['MySQL 8.4：索引下推', 'https://dev.mysql.com/doc/refman/8.4/en/index-condition-pushdown-optimization.html'], ['Jeremy Cole：InnoDB 内部结构', 'https://blog.jcole.us/innodb/'], ['Use The Index, Luke', 'https://use-the-index-luke.com/']],
  });

  /* ---------- B+ 树：算法与画面分离，算法可单独测试 ---------- */
  const T = (CS.BPT = {
    node: leaf => ({ leaf, k: [], c: [], nd: null, hi: {} }),
    /** 从根到叶子的路径 */
    path(root, key) { const p = [root]; let n = root; while (!n.leaf) { let i = 0; while (i < n.k.length && key >= n.k[i]) i++; n = n.c[i]; p.push(n); } return p; },
    leaves(root) { let n = root; while (!n.leaf) n = n.c[0]; const o = []; const w = x => (x.leaf ? o.push(x) : x.c.forEach(w)); w(root); return o; },
    /** 节点超员后分裂。seq=顺序追加时只把新键放进新页（InnoDB 的优化）。非叶子节点分裂时右边至少留一个键。返回 [右节点, 上移的键, 搬动的数量] */
    split(n, seq) {
      const r = T.node(n.leaf), cut = seq ? n.k.length - 1 : Math.ceil(n.k.length / 2);
      let up;
      if (n.leaf) { r.k = n.k.splice(cut); up = r.k[0]; } else { const m = seq ? n.k.length - 2 : Math.floor(n.k.length / 2); r.k = n.k.splice(m + 1); up = n.k.pop(); r.c = n.c.splice(m + 1); }
      return [r, up, r.k.length - (seq ? 1 : 0)];
    },
    parent(root, n) { if (root === n) return null; let f = null; const w = x => { if (!x.leaf && !f) { if (x.c.includes(n)) f = x; else x.c.forEach(w); } }; w(root); return f; },
  });

  const KW = 36, KH = 32;
  function layout(d) {
    const lv = []; const walk = (n, i) => { (lv[i] = lv[i] || []).push(n); n.c.forEach(c => walk(c, i + 1)); }; walk(d.root, 0); d.lv = lv;
    const L = lv[lv.length - 1], nk = L.reduce((a, n) => a + Math.max(1, n.k.length), 0), gap = 20, cw = Math.min(KW, (876 - gap * (L.length - 1)) / nk); d.cw = cw;
    let x = 460 - (nk * cw + gap * (L.length - 1)) / 2;
    L.forEach(n => { n.w = Math.max(1, n.k.length) * cw; n.tx = x + n.w / 2; x += n.w + gap; });
    for (let i = lv.length - 2; i >= 0; i--) lv[i].forEach(n => { n.w = Math.max(1, n.k.length) * cw; n.tx = (n.c[0].tx + n.c[n.c.length - 1].tx) / 2; });
    const dy = lv.length > 1 ? Math.min(112, 270 / (lv.length - 1)) : 0; lv.forEach((l, i) => l.forEach(n => (n.ty = 52 + i * dy + (lv.length === 1 ? 110 : lv.length === 2 ? 60 : 0))));
  }
  function paint(s, n) {
    const d = s.d, cw = d.cw, g = n.nd; g.el.textContent = ''; g.w = n.w; g.h = KH; g.rad = KH / 2;
    const ks = n.k.length ? n.k : [''];
    ks.forEach((k, i) => {
      const x = -n.w / 2 + i * cw, q = CS.S('g', { class: 't-' + (n.hi[k] || n.hi.all || (n.leaf ? 'blue' : 'purple')) }, g.el);
      CS.S('rect', { x: x + 0.5, y: -KH / 2, width: cw - 1, height: KH, rx: 4, class: 'bx' }, q); CS.mkText(q, x + cw / 2, 0, k, { size: cw < 28 ? 13 : 15, weight: 700, mono: true });
      if (n.leaf && k !== '') CS.S('rect', { x: x + 4, y: KH / 2 + 4, width: cw - 8, height: 7, rx: 2, fill: 'var(--green-e)', opacity: 0.55 }, q);
    });
  }
  function wires(s) {
    const d = s.d, a = [], b = []; if (!d.edge) return;
    d.lv.forEach(l => l.forEach(n => n.c.forEach((c, i) => { const x = n.nd.x - n.w / 2 + i * d.cw, y = n.nd.y + KH / 2, tx = c.nd.x, ty = c.nd.y - KH / 2 - 2, m = (y + ty) / 2; a.push('M' + x + ' ' + y + 'C' + x + ' ' + m + ' ' + tx + ' ' + m + ' ' + tx + ' ' + ty); })));
    const L = d.lv[d.lv.length - 1]; for (let i = 0; i < L.length - 1; i++) { const p = L[i], q = L[i + 1], x0 = p.nd.x + p.w / 2 + 2, x1 = q.nd.x - q.w / 2 - 2, y = p.nd.y; if (x1 > x0) b.push('M' + x0 + ' ' + y + 'H' + x1 + 'M' + (x0 + 4) + ' ' + (y - 4) + 'L' + x0 + ' ' + y + 'l4 4M' + (x1 - 4) + ' ' + (y - 4) + 'L' + x1 + ' ' + y + 'l-4 4'); }
    d.edge.setAttribute('d', a.join('')); d.chain.setAttribute('d', b.join(''));
  }
  async function draw(s, ms = 420, born) {
    const d = s.d; layout(d);
    const all = d.lv.flat(); d.all.forEach(n => { if (!all.includes(n)) n.nd.out(160); }); d.all = all;
    all.forEach(n => { if (!n.nd) { n.nd = s.group(born ? born.nd.x + 20 : n.tx, born ? born.nd.y : n.ty); if (born && n.ty !== born.ty) n.nd.set({ x: n.tx, y: n.ty, o: 0 }); } paint(s, n); });
    const f = all.map(n => [n.nd.x, n.nd.y, n.nd.o]);
    await s.tween(ms, t => { all.forEach((n, i) => n.nd.set({ x: f[i][0] + (n.tx - f[i][0]) * t, y: f[i][1] + (n.ty - f[i][1]) * t, o: f[i][2] + (1 - f[i][2]) * t })); wires(s); });
    const L = d.lv[d.lv.length - 1], nk = L.reduce((a, n) => a + n.k.length, 0);
    d.api.stat('h', d.lv.length); d.api.stat('n', nk); d.api.stat('u', Math.round((nk / (L.length * d.M)) * 100) + '%'); d.api.stat('mv', d.mv); d.api.stat('rd', d.rd);
  }
  const clear = s => { s.d.all.forEach(n => { n.hi = {}; paint(s, n); }); };
  async function down(s, key, quick) {
    const d = s.d, p = T.path(d.root, key); d.rd = 0;
    for (let i = 0; i < p.length; i++) { if (i) await s.fly(p[i - 1].nd, p[i].nd, { label: String(key), tone: 'yellow', ms: quick ? 160 : 380 }); p[i].hi.all = 'yellow'; paint(s, p[i]); d.rd++; d.api.stat('rd', d.rd); if (!quick) await s.wait(180); }
    return p;
  }
  async function insert(s, key, quick) {
    const d = s.d, api = d.api; quick = quick || d.jobs > 1;
    if (d.all[0] && T.leaves(d.root).reduce((a, n) => a + n.k.length, 0) >= 26) return api.log('画布放不下更多了，点「重置」或删除几个再试。');
    const p = await down(s, key, quick); let n = p[p.length - 1];
    if (n.k.includes(key)) { n.hi = { [key]: 'red' }; paint(s, n); api.log('主键 **' + key + '** 已经存在，插入失败：{Duplicate entry}。'); await s.wait(500); return clear(s); }
    const all = T.leaves(d.root), seq = n === all[all.length - 1] && (!n.k.length || key > n.k[n.k.length - 1]);
    n.k.push(key); n.k.sort((a, b) => a - b); clear(s); n.hi = { [key]: 'green' };
    if (!quick) api.log('走到叶子节点，插入 **' + key + '**，保持有序。读了 ' + p.length + ' 个页。');
    await draw(s, quick ? 160 : 360);
    let lv = p.length - 1, up = 0;
    while (n.k.length > d.M) {
      n.hi = { all: 'red' }; paint(s, n);
      if (!quick) { api.log(n.leaf ? (seq ? '这一页满了。因为是==追加到最末尾==，InnoDB 直接开一个新页放新记录，**旧页不动**。' : '这一页超过 ' + d.M + ' 个键，==页分裂==：申请新页，把后一半记录搬过去，再把新页的第一个键复制到父节点。') : '父节点也满了，继续向上分裂，中间的键上移。'); await s.wait(500); }
      const [r, k, mv] = T.split(n, seq); d.mv += mv; const par = lv ? p[lv - 1] : null; n.hi = {};
      if (par) { const i = par.c.indexOf(n); par.k.splice(i, 0, k); par.c.splice(i + 1, 0, r); }
      else { const nr = T.node(false); nr.k = [k]; nr.c = [n, r]; d.root = nr; up = 1; }
      await draw(s, quick ? 220 : 620, n); if (!par) break; n = par; lv--;
    }
    if (up && !quick) api.log('根节点分裂，产生新的根，==树长高一层==。B+ 树是从上面长高的，所以所有叶子永远在同一层。');
    await s.wait(quick ? 60 : 300); clear(s);
  }
  async function find(s, key) {
    const d = s.d, p = await down(s, key), n = p[p.length - 1], ok = n.k.includes(key); n.hi = ok ? { [key]: 'green' } : { all: 'red' }; paint(s, n);
    d.api.log(ok ? '找到 **' + key + '**，一共读了 **' + p.length + '** 个页。注意即使非叶子节点里出现了这个键，==也必须走到叶子才能拿到数据==。' : '走到叶子也没有 **' + key + '**。查不到同样要读 ' + p.length + ' 个页。'); await s.wait(1300); clear(s);
  }
  async function range(s, a, b) {
    const d = s.d, p = await down(s, a), L = T.leaves(d.root); let i = L.indexOf(p[p.length - 1]), hit = 0; clear(s);
    for (; i < L.length; i++) { const n = L[i], h = n.k.filter(k => k >= a && k <= b); h.forEach(k => (n.hi[k] = 'green')); hit += h.length; paint(s, n); await s.wait(320); if (n.k.some(k => k > b)) break; if (i < L.length - 1) { await s.fly(n.nd, L[i + 1].nd, { label: '下一页', tone: 'green', ms: 260, size: 12 }); d.rd++; d.api.stat('rd', d.rd); } }
    d.api.log('范围 ' + a + ' 到 ' + b + '：先定位到起点，然后==顺着叶子的链表往右读==，不用再回到上层。命中 ' + hit + ' 条，读了 ' + d.rd + ' 个页。'); await s.wait(1500); clear(s);
  }
  async function remove(s, key) {
    const d = s.d, api = d.api, p = await down(s, key); let n = p[p.length - 1], lv = p.length - 1;
    if (!n.k.includes(key)) { api.log('没有 **' + key + '** 这个键。'); await s.wait(500); return clear(s); }
    n.hi = { [key]: 'red' }; paint(s, n); await s.wait(300); n.k.splice(n.k.indexOf(key), 1); clear(s); await draw(s, 300);
    let msg = '删除 **' + key + '**。非叶子节点里的键只是路标，==不需要跟着删==。真实的 InnoDB 会先打删除标记，之后由后台线程清理。';
    while (lv > 0 && n.k.length < Math.ceil(d.M / 2)) {
      const par = p[lv - 1], i = par.c.indexOf(n), j = [i - 1, i + 1].find(q => par.c[q] && par.c[q].k.length + n.k.length + (n.leaf ? 0 : 1) <= d.M);
      if (j == null) { if (n.leaf ? n.k.length : n.c.length > 1) break; const q = i ? i - 1 : i + 1, b = par.c[q], sep = Math.min(i, q); if (n.leaf) break; if (q < i) { n.c.unshift(b.c.pop()); n.k.unshift(par.k[sep]); par.k[sep] = b.k.pop(); } else { n.c.push(b.c.shift()); n.k.push(par.k[sep]); par.k[sep] = b.k.shift(); } await draw(s, 420); break; }
      const a = Math.min(i, j), l = par.c[a], r = par.c[a + 1]; l.hi = { all: 'red' }; r.hi = { all: 'red' }; paint(s, l); paint(s, r); await s.wait(350);
      if (!l.leaf) l.k.push(par.k[a]); l.k.push(...r.k); l.c.push(...r.c); par.k.splice(a, 1); par.c.splice(a + 1, 1); l.hi = {}; msg = '利用率低于一半，和相邻的页**合并**，父节点少一个键。大量删除后表空间文件不会变小，空出来的页留着复用。';
      if (par === d.root && !par.k.length) { d.root = l; msg += '根节点只剩一个孩子，==树降低一层==。'; await draw(s, 480); break; }
      await draw(s, 480); n = par; lv--;
    }
    api.log(msg); await s.wait(300); clear(s);
  }
  // 排队的操作越多，动画放得越快，连续点击时不用干等
  const pace = (s, d) => { if (s.d === d) s.speed = Math.max(1, Math.min(3, d.jobs)); };
  const job = (s, fn) => { const d = s.d; if (d.jobs > 5) return; d.jobs++; pace(s, d); d.q = d.q.then(fn).then(() => { d.jobs--; pace(s, d); }); };

  CS.demo('bptree', {
    type: 'sim', title: 'B+ 树实验台', size: [920, 400],
    stats: [{ key: 'h', label: '树高', tone: 'purple' }, { key: 'n', label: '记录数', tone: 'blue' }, { key: 'rd', label: '上次操作读了几页', tone: 'yellow' }, { key: 'u', label: '叶子页利用率', tone: 'green' }, { key: 'mv', label: '分裂时搬动的记录', tone: 'red' }],
    controls: [
      { type: 'range', key: 'k', label: '键', min: 1, max: 99, value: 37 },
      { type: 'button', label: '插入', tone: 'blue', act: (s, v) => job(s, () => insert(s, v.k)) },
      { type: 'button', label: '查找', tone: 'yellow', act: (s, v) => job(s, () => find(s, v.k)) },
      { type: 'button', label: '范围：从它起 +30', tone: 'green', act: (s, v) => job(s, () => range(s, v.k, v.k + 30)) },
      { type: 'button', label: '删除', tone: 'red', act: (s, v) => job(s, () => remove(s, v.k)) },
      { type: 'button', label: '自增插入 4 个', act: s => job(s, async () => { for (let i = 0; i < 4; i++) { const L = T.leaves(s.d.root), l = L[L.length - 1], k = (l.k[l.k.length - 1] || 0) + 1 + Math.floor(Math.random() * 2); await insert(s, k, true); } s.d.api.log('自增主键只往最右边追加，==旧页保持满的，几乎不搬数据==。'); }) },
      { type: 'button', label: '随机插入 4 个', act: s => job(s, async () => { for (let i = 0; i < 4; i++) { const have = T.leaves(s.d.root).flatMap(l => l.k), free = Array.from({ length: 99 }, (_, j) => j + 1).filter(j => !have.includes(j)); await insert(s, free[Math.floor(Math.random() * free.length)], true); } s.d.api.log('随机主键落在任意一页中间，==频繁分裂、搬数据，留下很多半空的页==。UUID 做主键就是这样。'); }) },
      { type: 'range', key: 'M', label: '每页最多几个键', min: 2, max: 5, value: 3, reset: true },
    ],
    intro: '真实的一页是 16 KB，非叶子页能放上千个键。这里缩小到几个，方便看清分裂过程。',
    init(s, v, api) {
      s.speed = 1;
      const d = (s.d = { api, M: v.M, root: T.node(true), all: [], lv: [], mv: 0, rd: 0, q: Promise.resolve(), jobs: 0 });
      d.edge = CS.S('path', { class: 'ln', fill: 'none', 'stroke-width': 1.6 }, s.back); d.chain = CS.S('path', { class: 'ln', fill: 'none', 'stroke-width': 1.8, style: 'stroke:var(--green-e)' }, s.back);
      const seed = v.M === 2 ? [10, 20, 30, 50, 70] : [5, 12, 20, 28, 35, 44, 52, 60, 71];
      seed.forEach(k => { const p = T.path(d.root, k); let n = p[p.length - 1], lv = p.length - 1; n.k.push(k); n.k.sort((a, b) => a - b); while (n.k.length > d.M) { const [r, up] = T.split(n, false), par = lv ? p[lv - 1] : null; if (par) { const i = par.c.indexOf(n); par.k.splice(i, 0, up); par.c.splice(i + 1, 0, r); } else { const nr = T.node(false); nr.k = [up]; nr.c = [n, r]; d.root = nr; break; } n = par; lv--; } });
      s.instant = true; draw(s, 0); s.instant = false;
      s.text(24, 388, '紫色：非叶子页（只有键）　蓝色：叶子页　绿条：整行数据　绿色连线：叶子之间的双向链表', { size: 13, anchor: 'start', cls: 'mut' });
    },
  });

  /* ---------- 树高计算 ---------- */
  CS.demo('tree-rows', {
    type: 'widget', title: '几层树能装下多少行', intro: '粗略估算：非叶子页每项 = 主键 + 6 字节页指针，没有计入记录头和页填充率，真实值会再小一些。',
    mount(root, api) {
      const v = { row: 1024, pk: 8 }, out = el('div'), panel = el('div.d-panel');
      const S = [100, 200, 300, 500, 800, 1024, 2048, 4096, 8000];
      const big = n => (n >= 1e12 ? (n / 1e12).toFixed(1) + ' 万亿' : n >= 1e8 ? (n / 1e8).toFixed(1) + ' 亿' : n >= 1e4 ? Math.round(n / 1e4).toLocaleString() + ' 万' : n.toLocaleString());
      const draw = () => {
        const fan = Math.floor(16384 / (v.pk + 6)), leaf = Math.max(1, Math.floor(16384 / v.row)); out.textContent = '';
        out.append(el('div.w-grid', el('div.w-cell.t-purple', el('span', '非叶子页的分支数'), el('b', fan.toLocaleString())), el('div.w-cell.t-blue', el('span', '每个叶子页的行数'), el('b', String(leaf)))));
        const rows = [2, 3, 4].map(h => [h, Math.pow(fan, h - 1) * leaf]), mx = Math.log10(rows[2][1]);
        out.append(el('div', { style: { display: 'grid', gap: '8px', marginTop: '14px' } }, ...rows.map(([h, n]) => el('div', { style: { display: 'grid', gridTemplateColumns: '58px 1fr', gap: '10px', alignItems: 'center' } }, el('b', h + ' 层'), el('div', { style: { position: 'relative', height: '34px', background: 'var(--panel)', borderRadius: '4px', overflow: 'hidden' } }, el('i.' + (h === 3 ? 't-yellow' : 't-gray'), { style: { position: 'absolute', inset: '0 auto 0 0', width: (Math.log10(n) / mx) * 100 + '%', background: 'var(--f)', borderRight: '3px solid var(--e)' } }), el('b', { style: { position: 'absolute', left: '12px', font: '700 16px/34px var(--num)' } }, big(n) + ' 行'))))));
        out.append(el('p', { style: { margin: '14px 0 0' }, html: inline('三层：' + fan + ' × ' + fan + ' × ' + leaf + ' = **' + big(rows[1][1]) + '**。' + (v.pk === 36 ? '用 36 字节的 UUID 字符串做主键，分支数只有 bigint 的三分之一，==三层容量掉到约八分之一==，而且每个二级索引也要多存 28 字节。' : v.row <= 200 ? '行很小时，三层就能装下上亿行，「2000 万」的说法完全不适用。' : v.row === 1024 ? '这就是流传的「2000 万行」的来历。' : v.row >= 4096 ? '行太大，一页只能放几行。大字段应当拆到单独的表，或存对象存储。' : '根节点和大部分第二层都会在内存里，实际只读一次磁盘。')) }));
      };
      root.append(out, panel);
      api.controls(panel, [{ type: 'range', key: 'i', label: '每行大小', min: 0, max: S.length - 1, value: 5, fmt: i => (S[i] >= 1024 ? (S[i] / 1024).toFixed(0) + ' KB' : S[i] + ' 字节') }, { type: 'seg', key: 'pk', label: '主键类型', choices: [[4, 'int'], [8, 'bigint'], [36, 'UUID 字符串']], value: 8 }], v, () => { v.row = S[v.i]; draw(); }); draw();
    },
  });

  /* ---------- 回表 ---------- */
  CS.demo('back-table', {
    title: '同一个索引，三种查法', size: o => [920, 430],
    options: [{ key: 'm', label: '查询', choices: [['back', '回表'], ['cover', '覆盖索引'], ['icp', '索引下推']] }],
    intro: '左边是二级索引 (name, age)，右边是主键的聚簇索引。',
    setup(s, o) {
      const sql = { back: "SELECT * FROM user WHERE name = '张三'", cover: "SELECT id, name, age FROM user WHERE name = '张三'", icp: "SELECT * FROM user WHERE name LIKE '张%' AND age = 20" }[o.m];
      s.box(460, 34, 640, 38, { label: sql, mono: true, size: 15, tone: 'yellow' });
      s.d.a = s.table(40, 74, { title: '二级索引 (name, age) 的叶子', cols: [{ w: 90, t: 'name', mono: false }, { w: 70, t: 'age' }, { w: 90, t: '主键 id' }], rows: [['李四', 30, 2], ['王五', 25, 5], ['张三', 20, 8], ['张三', 31, 3], ['张伟', 20, 6], ['赵六', 28, 1]] });
      s.d.b = s.table(560, 74, { title: '聚簇索引的叶子：整行', cols: [{ w: 60, t: 'id' }, { w: 80, t: 'name', mono: false }, { w: 60, t: 'age' }, { w: 120, t: 'city …', mono: false }], rows: [[1, '赵六', 28, '北京 …'], [2, '李四', 30, '上海 …'], [3, '张三', 31, '深圳 …'], [5, '王五', 25, '成都 …'], [6, '张伟', 20, '杭州 …'], [8, '张三', 20, '武汉 …']] });
      s.n.cnt = s.text(425, 190, '', { size: 15, weight: 700, tone: 'red' }); s.d.c = 0;
      s.d.r = s.table(40, 306, { title: '返回给客户端', cols: o.m === 'cover' ? [{ w: 60, t: 'id' }, { w: 90, t: 'name', mono: false }, { w: 70, t: 'age' }] : [{ w: 60, t: 'id' }, { w: 90, t: 'name', mono: false }, { w: 70, t: 'age' }, { w: 120, t: 'city …', mono: false }], min: 2, rh: 25 });
      s.back1 = async (i, j, bad) => { const A = s.d.a, B = s.d.b, ra = A.rows[i], rb = B.rows[j]; await s.fly([292, 74 + A.yOf(i) + 13], [558, 74 + B.yOf(j) + 13], { label: 'id = ' + ra.vals[2], tone: bad ? 'red' : 'orange', ms: 750 }); rb.tone(bad ? 'red' : 'green'); s.d.c++; s.n.cnt.label('回表 ' + s.d.c + ' 次'); if (!s.instant) await s.wait(250); if (!bad) { s.d.r.add(rb.vals); await s.wait(200); } };
    },
    steps: o => ({
      back: [
        { t: '先在二级索引里定位「张三」', d: '名字有序，很快找到相邻的两条，得到主键 8 和 3。', async run(s) { s.d.a.rows[2].tone('yellow'); s.d.a.rows[3].tone('yellow'); await s.wait(400); } },
        { t: '拿主键 8 去聚簇索引查整行', d: '{SELECT *} 需要 city，索引里没有，只能再走一遍主键那棵树。', async run(s) { await s.back1(2, 5); } },
        { t: '再拿主键 3 去查', d: '注意右边：8 和 3 ==隔得很远==，可能在不同的页，每次回表都可能是一次随机磁盘读取。命中 1 万行就要回表 1 万次，这时优化器可能宁愿全表扫描。', async run(s) { await s.back1(3, 2); } },
      ],
      cover: [
        { t: '同样先定位到「张三」', d: '找到两条索引记录。', async run(s) { s.d.a.rows[2].tone('yellow'); s.d.a.rows[3].tone('yellow'); await s.wait(400); } },
        { t: '要的列，索引里全都有', d: 'id、name、age 都在二级索引的叶子上（主键总是自带的），==直接返回，不碰右边那棵树==。EXPLAIN 的 Extra 显示 {Using index}。', async run(s) { for (const i of [2, 3]) { const v = s.d.a.rows[i].vals; s.d.a.rows[i].tone('green'); await s.fly([165, 74 + s.d.a.yOf(i) + 20], [150, 380], { label: v[2] + ', ' + v[0] + ', ' + v[1], tone: 'green', ms: 700 }); s.d.r.add([v[2], v[0], v[1]]); } s.n.cnt.label('回表 0 次').tone('green'); } },
        { t: '所以少写 SELECT *', d: '只查需要的列，才有机会用上覆盖索引。把高频查询要用的列加进联合索引，是最常用的优化手段之一，但也不要为此塞进太多列。', async run(s) { s.check(425, 160); } },
      ],
      icp: [
        { t: '按 name 前缀定位，得到三条', d: '{LIKE \'张%\'} 是范围条件，后面的 age 在这个范围里是无序的，==不能用来定位==。', async run(s) { for (const i of [2, 3, 4]) s.d.a.rows[i].tone('yellow'); await s.wait(400); } },
        { t: '没有索引下推：三条全部回表', d: '5.6 之前，引擎把三行完整数据都取回来，再由服务层检查 age，丢掉不符合的。张三 31 岁那次回表完全白费。', async run(s) { await s.back1(2, 5); await s.back1(3, 2, true); await s.back1(4, 4); } },
        { t: '有索引下推：在索引里就先检查 age', d: 'age 明明就在索引里，为什么不先看一眼？不符合的直接跳过。回表从 3 次降到 **2 次**，数据量大时差距非常可观。EXPLAIN 显示 {Using index condition}。', async run(s) { s.d.c = 0; s.d.r.clear(); s.d.b.rows.forEach(r => r.tone()); s.n.cnt.label('回表 0 次'); s.d.a.rows[3].tone('gray'); s.n.sk = s.text(300, 74 + s.d.a.yOf(3) + 13, '31 ≠ 20，跳过', { size: 13, weight: 700, tone: 'gray', anchor: 'start' }); await s.back1(2, 5); await s.back1(4, 4); s.n.cnt.tone('green'); } },
      ],
    }[o.m]),
  });

  /* ---------- 最左前缀 ---------- */
  CS.demo('leftmost', {
    type: 'widget', title: '联合索引 (a, b, c)：哪些条件能用上', intro: '每个格子是一条索引记录，从左到右、从上到下就是叶子链表的顺序。',
    mount(root) {
      const R = []; for (let a = 1; a <= 3; a++) for (let b = 1; b <= 4; b++) for (let c = 1; c <= 3; c++) R.push({ a, b, c });
      const Q = [
        ['a = 2', [['a', '=', 2]], '用到 a。a = 2 的记录是==连续的一整段==。'],
        ['a = 2 AND b = 3', [['a', '=', 2], ['b', '=', 3]], '用到 a、b。a 固定后，b 是有序的，继续缩小范围。'],
        ['a = 2 AND b = 3 AND c = 1', [['a', '=', 2], ['b', '=', 3], ['c', '=', 1]], '三列全用上，直接定位到一条。条件写成 {c = 1 AND a = 2 AND b = 3} 也完全一样。'],
        ['a = 2 AND b > 1 AND c = 1', [['a', '=', 2], ['b', '>', 1], ['c', '=', 1]], '用到 a、b。b 是范围，==范围内 c 是 1 2 3 1 2 3 循环的，不连续==，不能用来定位。黄色的记录可以由索引下推过滤，不必回表。'],
        ['a = 2 AND c = 1', [['a', '=', 2], ['c', '=', 1]], '只用到 a。中间断了 b，c 在这一段里是乱序的。'],
        ['a > 1 AND b = 3', [['a', '>', 1], ['b', '=', 3]], '只用到 a。a 是范围，后面的 b 不连续。'],
        ['b = 3', [['b', '=', 3]], '==一列都用不上==。绿色分散在各处，没有任何一段是连续的，只能从头扫到尾。'],
        ['b = 3 AND c = 1', [['b', '=', 3], ['c', '=', 1]], '缺少最左边的 a，同样无法定位。'],
      ];
      const test = (r, [k, op, v]) => (op === '=' ? r[k] === v : r[k] > v);
      const chips = el('div.w-chips'), grid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(58px,1fr))', gap: '6px', margin: '14px 0' } }), out = el('div');
      const show = q => {
        [...chips.children].forEach((b, i) => b.setAttribute('aria-pressed', String(Q[i] === q)));
        const used = []; for (const col of ['a', 'b', 'c']) { const c = q[1].find(x => x[0] === col); if (!c) break; used.push(c); if (c[1] !== '=') break; }
        let scan = 0, hit = 0; grid.textContent = '';
        R.forEach(r => { const sc = used.every(c => test(r, c)), ok = q[1].every(c => test(r, c)); scan += sc; hit += sc && ok; grid.append(el('span.t-' + (ok ? 'green' : sc ? 'yellow' : 'gray'), { style: { textAlign: 'center', padding: '7px 0', borderRadius: '4px', font: '600 14px/1.3 var(--mono)', background: ok || (sc && used.length) ? 'var(--f)' : 'transparent', border: '1.5px solid ' + (sc && used.length ? 'var(--e)' : 'var(--rule)'), color: 'var(--x)', opacity: sc && used.length ? 1 : ok ? 0.9 : 0.5 } }, r.a + ',' + r.b + ',' + r.c)); });
        out.textContent = ''; out.append(el('div.w-grid', el('div.w-cell' + (used.length ? '.t-green' : '.t-red'), el('span', '用于定位的列'), el('b', used.length ? used.map(c => c[0]).join(', ') : '无')), el('div.w-cell.t-yellow', el('span', '要扫描'), el('b', scan + ' / 36 条')), el('div.w-cell.t-green', el('span', '真正命中'), el('b', hit + ' 条'))), el('p', { style: { margin: '12px 0 0' }, html: inline(q[2]) }));
      };
      Q.forEach(q => chips.append(el('button', { type: 'button', onclick: () => show(q), style: { fontFamily: 'var(--mono)' } }, q[0]))); root.append(chips, grid, out); show(Q[3]);
    },
  });
})();
