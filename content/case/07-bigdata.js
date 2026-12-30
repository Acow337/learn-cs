(() => {
  const CS = window.CS, { el, md, clamp } = CS;
  const big = n => n >= 1e12 ? (n / 1e12).toFixed(n < 1e13 ? 1 : 0).replace('.0', '') + ' 万亿' : n >= 1e8 ? (n / 1e8).toFixed(n < 1e9 ? 1 : 0).replace('.0', '') + ' 亿' : n >= 1e4 ? (n / 1e4).toFixed(n < 1e5 ? 1 : 0).replace('.0', '') + ' 万' : String(Math.round(n));
  const mem = b => b === 2 ** 29 ? '512 MB' : b === 12288 ? '12 KB' : b >= 1e12 ? (b / 1e12).toFixed(1).replace('.0', '') + ' TB' : b >= 1e9 ? (b / 1e9).toFixed(b < 1e10 ? 1 : 0).replace('.0', '') + ' GB' : b >= 1e6 ? Math.round(b / 1e6) + ' MB' : b >= 1e3 ? Math.round(b / 1e3) + ' KB' : Math.round(b) + ' 字节';

  CS.chapter({
    id: 'case-bigdata', line: 'S', no: 7, freq: 3,
    name: '海量数据：内存只有 1 GB，数据有 100 GB', short: '海量数据', en: 'Data Bigger Than Memory', kw: '海量数据 Top K 小顶堆 位图 Bitmap 布隆过滤器 HyperLogLog 哈希分桶 外部排序 多路归并 中位数 共同 URL 40 亿 QQ 号 热搜 去重',
    ask: '「内存只有 1 GB。怎么从 10 亿个数里找出最大的 100 个？两个 300 GB 的网址文件，怎么找出它们共同的网址？」',
    uses: ['cache', 'redis-core', 'os-io', 'os-vm', 'mysql-index'],
    sum: '留、压、分、排四个招数，每一个都能动手玩。',
    lead: '这类题看起来五花八门，其实都在问同一件事：==数据装不进内存，怎么办？== 招数只有四个：只留有用的、压得更小、分成小块、排好再说。',
    tldr: [
      '第一步永远是==算装不装得下==。10 亿个整数是 4 GB，40 亿个整数的位图只要 512 MB。',
      '**留**：找最大的 100 个，用一个 100 格的==小顶堆==，内存里永远只有 100 个数。',
      '**压**：判断在不在、去重，用位图；范围太大或者是字符串，用布隆过滤器，允许极少量误判。',
      '只想知道「有多少个不同的」，用 HyperLogLog：Redis 里只占 12 KB，误差约 0.81%。',
      '**分**：对内容算哈希再取余，==相同的内容一定分到同一份==，一份一份地处理。',
      '某一份还是太大，就换一个哈希函数，把它再分一次。',
      '**排**：分段排序写到磁盘，再多路归并。每一段在内存里只留开头一小块。',
      '实际工作里，这些步骤就是 Spark、Hive 在底下替你做的事。',
    ],
    body: String.raw`
## 先算一算：装得下吗？

拿到题先别想算法，先把「多少个 × 每个多大」算出来。拖一拖，看哪些办法放得下：

@demo case-fit

> 10 亿 × 4 字节 = **4 GB**，10 亿 × 100 字节 = **100 GB**

## 四个招数

| 招数 | 做法 | 典型题目 |
|---|---|---|
| **留** | 边读边扔，只留有用的 | 最大的 100 个 |
| **压** | 不存原文，只存一两位 | 在不在、去重、有多少个不同的 |
| **分** | 按哈希切成小文件，各个击破 | 共同的网址、出现最多的词 |
| **排** | 分段排好，再合并 | 整体排序、中位数 |

## 留：从 10 亿个数里找最大的 100 个

不需要排序，也不需要全部装进内存。准备一个只能放 100 个数的盘子，来一个新数，就==和盘子里最小的比==：比它大，就换掉它；否则直接扔掉。

「盘子里最小的」要能马上拿到，所以用**小顶堆**，堆顶就是最小的。下面的盘子只有 7 格，看它怎么工作：

@demo case-topk

- 时间是 O(n log k)，内存只有 k 个数。
- 如果数据的顺序是随机的，==真正进堆的极少==：10 亿个数里大约只有 1700 个。绝大多数只比较一次就扔掉了，所以很快。
- 数据在多台机器上？每台先选出自己的前 100 个，再合到一起选一次。

:::warn 「最大的 100 个」和「出现最多的 100 个」不是一道题
后者要先==数次数==，而次数要看完全部数据才知道。得先用「分」：按哈希把相同的词分到同一个小文件，数出次数，再用小顶堆选前 100 个。
:::

## 压：用一个二进制位代表一个数

40 亿个 QQ 号，怎么判断某个号在不在？号码本身不用存：准备一长排开关，==第 n 个开关开着，就表示 n 出现过==。

@demo case-bitmap

> 32 位整数一共 2³² 种，每种 1 位 = **512 MB**

- 去重、排序都顺便完成了：从头到尾扫一遍，开着的就是不重复、并且排好序的。
- 要分辨「出现一次」和「出现多次」，就每个数用 2 位。
- 缺点：大小只看==最大的数有多大==，和有多少个数没关系。只有一千个数、最大到 40 亿，也要 512 MB，这时直接用哈希表更省。

字符串没法直接当下标，就先算哈希，再用[布隆过滤器](#cache)。代价是可能误判「在」，但说「不在」一定不在。

### 只想知道有多少个不同的

统计一天有多少个不同的人来过，不需要记住他们是谁。HyperLogLog 的思路像抛硬币：==有人说他连续抛出了 10 次正面，你就猜他抛了很多轮==。把每个用户编号变成一串随机的 0 和 1，看开头最多有几个连续的 0，就能反推有多少人。

@demo case-hll

Redis 用 16384 个格子，每格 6 位，一共 12 KB，误差约 0.81%。这是标准误差，==不是上限==：三次里大约有两次落在这个范围内，偶尔会超过 2%。来一百万人和来一百亿人，占的内存一样多。

## 分：两个文件都装不下，怎么找共同的网址？

@demo case-split

关键只有一句：==同样的内容，算出来的哈希一定相同==，所以一定落在同一个编号的小文件里。不同编号之间就不用比了。

- 分多少份？让每一份连同哈希表都能装进内存，并且留有余地。300 GB 分 1000 份，每份约 300 MB。
- 某一份特别大，通常有两种原因：很多不同的网址恰好凑到一起，就==换一个哈希函数再分一次==；或者同一个网址重复了几亿遍，那在哈希表里本来就只占一个位置，不用担心。

## 排：给 100 GB 的文件排序

内存 1 GB，就先每次读 1 GB，排好后写回磁盘，得到 100 个有序的小文件。然后==每个文件只看开头第一个==，挑最小的那个输出：

@demo case-merge

- 100 个文件一次就能合并完：内存里给每个文件留 10 MB 缓冲，成批地读，避免磁盘来回跳。
- 总共把数据读两遍、写两遍，一共 400 GB。硬盘每秒 500 MB 的话，大约 13 分钟。
- MySQL 的排序放不下内存时，用的也是[同一个办法](#mysql-index)。

## 10 亿个数的中位数，内存只有几百 MB

不用排序，读两遍就够了：

1. 第一遍：按数值的大小分成 65536 个区间，==只数每个区间有多少个数==，计数器不到 1 MB。
2. 从头累加，第 5 亿个数落在哪个区间，中位数就在哪个区间里。
3. 第二遍：只把这一个区间的数读进内存，排好序，取出那一个。

第 95 百分位、第 99 百分位也是一样的做法。

## 模拟面试

@demo case-bigdata-quest

:::say 两分钟版本
「我会先算大小。10 亿个 4 字节的整数是 4 GB，1 GB 内存放不下。
找最大的 100 个不用全部放进去：用一个 100 格的小顶堆，边读边和堆顶比，比它大才换进去，读一遍就结束。
两个网址文件各 300 GB，我用同一个哈希函数把它们各分成 1000 份，==相同的网址一定在编号相同的两份里==，然后一对一对地处理：一份放进哈希表，另一份逐行去查。
如果只要大概的数量，就用 HyperLogLog；如果允许极少量误判，就用布隆过滤器。
实际项目里我会直接用 Spark，它做的就是分桶、局部统计、再合并。」
:::
`,
    myths: [
      { s: '找最大的 100 个数，应该用大顶堆，因为要的是最大的。', v: false, w: '要用小顶堆。每来一个数，需要和「已经选中的里面最小的」比较，小顶堆的堆顶正好就是它。用大顶堆，只能知道最大的是谁，不知道该淘汰谁。' },
      { s: '位图占多大，取决于有多少个数。', v: false, w: '取决于最大的数有多大。只有 10 个数，其中一个是 40 亿，也要 512 MB。数很稀疏时应该用哈希表，或者压缩过的位图。' },
      { s: '按哈希分成小文件以后，相同的网址一定在编号相同的文件里。', v: true, w: '同样的内容、同样的哈希函数，结果必然相同，取余也相同。所以只需要比较编号相同的两份。' },
      { s: 'HyperLogLog 能告诉你某个用户今天有没有来过。', v: false, w: '它只保留了每个格子里最长的连续 0，不记得任何一个具体的人，只能估计总数。要判断某个人在不在，得用位图或者布隆过滤器。' },
    ],
    qa: [
      { lv: 3, q: '10 亿个数，内存 1 GB，找出最大的 100 个。', a: '一共 4 GB，放不下，但不需要全放：\n\n1. 用前 100 个数建一个**小顶堆**\n2. 之后每读一个数，和堆顶比：更大就替换堆顶并调整，否则丢掉\n3. 读完一遍，堆里就是答案\n\n时间 O(n log 100)，内存 400 字节。顺序读 4 GB，几秒到十几秒。', f: [
        { q: '为什么不用快速选择？它是 O(n) 的。', a: '快速选择要把所有数据放进内存来回交换，这里放不下。而且小顶堆可以==边来边算==，数据源源不断时也能用。如果内存放得下，快速选择平均确实更快。' },
        { q: '能不能再快？', a: '瓶颈在读磁盘，不在比较。可以把文件切成几段，几个线程各自找出前 100 个，最后合并；数据在多台机器上也是同样的做法。' },
      ] },
      { lv: 3, q: '两个文件各有 50 亿个网址，每个约 64 字节，内存 4 GB，找出共同的网址。', a: '每个文件约 320 GB，放不下。\n\n1. 对每个网址算哈希，对 1000 取余，两个文件==用同一个函数==，各分成 1000 个小文件，每个约 320 MB\n2. 只比较编号相同的两份：一份放进哈希表，另一份逐行查找\n3. 命中的输出，注意去重', f: [
        { q: '分出来有一份特别大，怎么办？', a: '先看原因。如果是==不同的网址太多==，换一个哈希函数对这一份再分一次；如果是==同一个网址重复很多==，放进哈希表只占一个位置，不影响。' },
        { q: '如果允许有一点错误呢？', a: '把一个文件的网址都放进布隆过滤器，再用另一个文件去查。50 亿个元素、1% 的误判率，大约需要 6 GB；只给 4 GB 的话，误判率会升到 4%～5%。查到「在」的再用精确的办法确认一遍。' },
      ] },
      { lv: 3, q: '40 亿个不重复的 QQ 号，怎么快速判断某个号在不在？', a: '用**位图**：QQ 号当下标，每个号占 1 位。32 位整数最多 2³² 个，一共 512 MB。\n\n判断时算出它在第几个字节、第几位，看是不是 1，一次内存访问就够了。', f: [
        { q: '如果是 11 位的手机号呢？', a: '最大约 200 亿，位图要 2.5 GB。可以利用规律压缩：第一位一定是 1，再按前三位的号段分开存，没有人用的号段不建。' },
        { q: '怎么找出只出现过一次的数？', a: '每个数用 2 位：00 没出现，01 出现一次，10 出现多次，11 不用。扫一遍数据更新，再扫一遍位图，取出所有 01。32 位整数共需要 1 GB。' },
      ] },
      { lv: 2, q: '怎么统计网站每天的独立访客？要求能随时查。', a: '- 要精确、用户编号是连续整数：**位图**，一亿用户约 12 MB\n- 能接受 1% 左右的误差：**HyperLogLog**，每天 12 KB，还能把 7 天的合并成一周的\n- 要精确，还要按各种条件筛选：放进分析型数据库里算', f: [
        { q: 'HyperLogLog 为什么能把很多天合起来？', a: '每一天就是一排格子，每格记着见过的最长连续 0。合并时==逐格取较大的那个==，结果和把所有人重新数一遍完全一样，所以同一个人来了七天也只算一次。Redis 的命令是 {PFMERGE}。' },
        { q: '那它能算「昨天来了、今天没来」的人数吗？', a: '不能直接算，它只支持合并。要交集、差集，得用位图：两天的位图逐位计算即可。' },
      ] },
      { lv: 2, q: '从 100 GB 的搜索记录里，找出最热的 10 个词。', a: '1. 按词的哈希分成几百个小文件，==同一个词只会在一个文件里==\n2. 每个小文件用哈希表数次数\n3. 用一个 10 格的小顶堆，选出次数最多的 10 个', f: [
        { q: '如果要实时更新，比如最近一小时的热搜呢？', a: '每分钟统计一份，最近 60 份加起来；过期的那份减掉。词太多时，可以用 Count-Min Sketch 做近似计数，它==只会多算，不会少算==，再配一个小顶堆维护前 10。' },
      ] },
      { lv: 2, q: '100 GB 的文件要排序，内存只有 1 GB。', a: '**外部排序**：\n\n1. 每次读 1 GB，内存里排好，写成一个有序的小文件，共 100 个\n2. 100 路归并：每个文件读一小块到内存，用小顶堆反复取最小的\n3. 输出也攒够一大块再写', f: [
        { q: '归并的路数越多越好吗？', a: '路数多，趟数就少。但每一路都要一块缓冲区，路数太多，每块就太小，==磁盘会在很多文件之间来回跳==。常见的做法是一次几十到上百路。GNU sort 默认 16 路。' },
      ] },
    ],
    refs: [
      ['Redis：HyperLogLog，12 KB 与 0.81%', 'https://redis.io/docs/latest/develop/data-types/probabilistic/hyperloglogs/'],
      ['Redis：位图', 'https://redis.io/docs/latest/develop/data-types/bitmaps/'],
      ['HyperLogLog 原论文', 'https://algo.inria.fr/flajolet/Publications/FlFuGaMe07.pdf'],
      ['GNU sort 手册：内存缓冲与合并路数', 'https://www.gnu.org/software/coreutils/manual/html_node/sort-invocation.html'],
      ['普林斯顿算法课：优先队列与 Top M', 'https://algs4.cs.princeton.edu/24pq/'],
      ['Spark：什么是 shuffle', 'https://spark.apache.org/docs/latest/rdd-programming-guide.html#shuffle-operations'],
    ],
  });

  /* ---------- 装得下吗 ---------- */
  CS.demo('case-fit', {
    type: 'widget', title: '装得下吗', intro: '哈希表按每个元素多占约 50 字节估算，布隆过滤器按 1% 误判率、每个元素约 9.6 位估算。这些是数量级，不是精确值。',
    mount(root, { controls }) {
      const V = { n: 90, t: '4', m: '1' }, box = el('div.w-row'), out = el('div', { style: { display: 'grid', gap: '9px' } }), sum = el('div.w-out', { style: { marginTop: '16px' } }), N = v => { const x = Math.pow(10, v / 10), p = Math.pow(10, Math.floor(Math.log10(x))); return Math.round(x / p) * p; };
      const draw = () => {
        const n = N(V.n), sz = +V.t, lim = +V.m * 2 ** 30, R = [['全部读进来排序', n * sz, '什么都能算'], ['放进哈希表', n * (sz + 50), '去重、计数、在不在'], ['位图', sz === 4 ? 2 ** 29 : null, sz === 4 ? '去重、在不在' : sz === 8 ? '范围太大，用不了' : '网址不是数字，用不了'], ['布隆过滤器', n * 1.2, '在不在，会有 1% 误判'], ['HyperLogLog', 12288, '只能知道有多少个不同的'], ['只留最大的 100 个', 100 * sz, '最大的 100 个']];
        out.replaceChildren(...R.map(([t, b, use]) => { const ok = b != null && b <= lim * 0.8, w = b == null ? 0 : clamp((Math.log10(b) - 2) / 11, 0.01, 1) * 100, L = clamp((Math.log10(lim) - 2) / 11, 0, 1) * 100; return el('div', { class: b == null ? 't-gray' : ok ? 't-green' : 't-red' }, el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '2px 12px', fontSize: '15px', opacity: b == null ? 0.6 : 1 } }, el('b', { style: { minWidth: '9em' } }, t), el('b', { style: { color: 'var(--x)', minWidth: '10.5em' } }, b == null ? '不适用' : mem(b) + (ok ? '，放得下' : '，放不下')), el('span', { style: { color: 'var(--ink2)' } }, use)), el('div', { style: { position: 'relative', height: '13px', marginTop: '4px', background: 'var(--bg3)', borderRadius: '4px' } }, el('i', { style: { position: 'absolute', inset: '0 auto 0 0', width: w + '%', background: 'var(--e)', borderRadius: '4px', transition: 'width .25s' } }), el('i', { style: { position: 'absolute', top: '-3px', bottom: '-3px', left: L + '%', width: '3px', background: 'var(--ink)' } }))); }));
        const h = n * (sz + 50), k0 = Math.ceil(h / (+V.m * 5e8)), u = Math.pow(10, Math.max(0, String(k0).length - 2)), k = Math.ceil(k0 / u) * u; sum.innerHTML = md('**' + big(n) + '个' + { 4: '整数', 8: '编号', 100: '网址' }[sz] + '，原始大小 ' + mem(n * sz) + '。** ' + (h <= lim * 0.8 ? '直接放进哈希表就行，==不需要任何技巧==。' : '哈希表放不下。需要精确结果，就按哈希==分成 ' + big(k) + ' 份左右==，一份一份地处理。每份只占一半内存，因为各份不会刚好一样大。') + ' 竖线标出内存的上限。');
      };
      controls(box, [{ type: 'range', key: 'n', label: '有多少个', min: 60, max: 110, value: 90, fmt: v => big(N(v)) + '个' }, { type: 'seg', key: 't', label: '每个是', choices: [['4', '整数，4 字节'], ['8', '编号，8 字节'], ['100', '网址，约 100 字节']] }, { type: 'seg', key: 'm', label: '内存', choices: [['0.5', '512 MB'], ['1', '1 GB'], ['4', '4 GB'], ['16', '16 GB']], value: '1' }], V, draw); root.append(box, out, sum); draw();
    },
  });

  /* ---------- 小顶堆 ---------- */
  const HP = [[690, 78], [560, 182], [820, 182], [495, 292], [625, 292], [755, 292], [885, 292]], K = 7;
  CS.demo('case-topk', {
    type: 'sim', title: '只有 7 格的盘子，选出最大的 7 个', size: [980, 360], minW: 640, intro: '堆顶是盘子里==最小==的那个。每来一个新数，只和它比一次。',
    stats: [{ key: 'n', label: '已经看过' }, { key: 'k', label: '进过盘子的', tone: 'green' }, { key: 'e', label: '公式估计 k(1+ln(n/k))', tone: 'gray' }, { key: 'm', label: '内存里的数', tone: 'blue' }],
    controls: [{ type: 'range', key: 'sp', label: '每秒来几个', min: 1, max: 12, value: 2 }, { type: 'button', label: '快进 1 万个', act: (s, v, api) => s.ff(1e4, api) }, { type: 'button', label: '快进 100 万个', tone: 'blue', act: (s, v, api) => s.ff(1e6, api) }],
    init(s, v, api) {
      const d = (s.d = { n: 0, k: 0, H: [], w: 0, cur: null, F: [], sift: -1 }); [[0, 1], [0, 2], [1, 3], [1, 4], [2, 5], [2, 6]].forEach(([a, b]) => s.line(HP[a][0], HP[a][1], HP[b][0], HP[b][1], { tone: 'gray', lw: 2 }));
      s.text(690, 26, '堆顶，盘子里最小的', { size: 14, weight: 650, tone: 'orange' }); s.n.cmp = s.text(200, 60, '', { size: 16.5, weight: 700 }); s.n.res = s.text(200, 214, '', { size: 15.5, weight: 650 });
      s.ball = (x, y, val, tone) => { const n = s.group(x, y); CS.S('circle', { r: 31, style: 'fill:var(--f);stroke:var(--e);stroke-width:2.2' }, n.el); n.val = val; CS.mkText(n.el, 0, 0, val, { size: 15, weight: 700, mono: true }); n.tone(tone); return n; };
      s.rand = () => 1 + Math.floor(Math.random() * 999999);
      s.down = i => { const H = d.H; let m = i; for (const c of [2 * i + 1, 2 * i + 2]) if (c < H.length && H[c].val < H[m].val) m = c; if (m === i) return -1; [H[i], H[m]] = [H[m], H[i]]; return m; };
      for (let i = 0; i < K; i++) { d.n++; d.k++; d.H.push(s.ball(HP[i][0], HP[i][1], s.rand(), 'blue')); } for (let i = 2; i >= 0; i--) { let j = i; while (j >= 0) j = s.down(j); } d.H.forEach((b, i) => b.set({ x: HP[i][0], y: HP[i][1] }));
      s.paint = () => d.H.forEach((b, i) => b.tone(i ? 'blue' : 'orange')); s.paint();
      s.ff = (N, api) => { const val = d.H.map(b => b.val), dn = i => { let m = i; for (const c of [2 * i + 1, 2 * i + 2]) if (c < K && val[c] < val[m]) m = c; if (m !== i) { const t = val[i]; val[i] = val[m]; val[m] = t; dn(m); } }; let ins = 0; for (let i = 0; i < N; i++) { const x = s.rand(); if (x > val[0]) { val[0] = x; dn(0); ins++; } } d.n += N; d.k += ins; d.H.forEach((b, i) => { b.val = val[i]; CS.putText(b.el.querySelector('text'), val[i]); }); if (d.sift >= 0) d.sift = -1; s.paint(); if (!s.instant) d.H.forEach(b => b.pulse()); api.log('一口气看完 ' + big(N) + '个，其中只有 **' + ins + '** 个进过盘子。==越往后，能进来的越少==，其余的比较一次就扔掉了。'); };
    },
    tick(s, dt, v, api) {
      const d = s.d, T = 1 / v.sp, L = Math.min(1, dt * 11); d.w += dt;
      if (d.sift >= 0) { d.sw = (d.sw || 0) + dt; if (d.sw > Math.min(0.32, T * 0.3)) { d.sw = 0; d.sift = s.down(d.sift); if (d.sift < 0) s.paint(); } }
      else if (!d.cur && d.w > T * 0.25) { d.w = 0; d.n++; d.cur = s.ball(40, 132, s.rand(), 'yellow'); d.cur.set({ o: 0 }); s.n.res.label(''); s.n.cmp.label('新来的 ' + d.cur.val); }
      else if (d.cur && d.w > T * 0.62) { d.w = 0; const c = d.cur, top = d.H[0]; d.cur = null; if (c.val > top.val) { d.k++; s.n.res.label('比堆顶 ' + top.val + ' 大，换掉它').tone('green'); d.H[0] = c; c.tone('green'); d.F.push([top, 1]); top.tone('red'); d.sift = 0; d.sw = 0; } else { s.n.res.label('比堆顶 ' + top.val + ' 小，扔掉').tone('gray'); c.tone('gray'); d.F.push([c, 0]); } }
      if (d.cur) d.cur.set({ x: d.cur.x + (200 - d.cur.x) * L, o: Math.min(1, d.cur.o + dt * 6) }); d.H.forEach((b, i) => b.set({ x: b.x + (HP[i][0] - b.x) * L, y: b.y + (HP[i][1] - b.y) * L, o: 1 }));
      for (let i = d.F.length - 1; i >= 0; i--) { const [n, up] = d.F[i]; n.set(up ? { y: n.y - dt * 90, o: n.o - dt * 2.4 } : { y: n.y + dt * 200, o: n.o - dt * 1.9 }); if (n.o <= 0) { n.remove(); d.F.splice(i, 1); } }
      api.stat('n', d.n.toLocaleString('en-US') + ' 个'); api.stat('k', d.k + ' 个'); api.stat('e', Math.round(K * (1 + Math.log(d.n / K))) + ' 个'); api.stat('m', K + ' 个');
    },
  });

  /* ---------- 位图 ---------- */
  CS.demo('case-bitmap', {
    type: 'widget', title: '128 个开关，记住 0 到 127', intro: '每一小格是一个二进制位，8 格是一个字节。点格子可以直接拨动，也可以输入一个数。',
    mount(root, { segCtl }) {
      const A = new Uint8Array(128); let two = false, hot = -1;
      const inp = el('input', { class: 'w-text', type: 'number', min: 0, max: 127, value: 77, 'aria-label': '0 到 127 的整数', style: { width: '110px' } }), row = el('div.w-row'), grid = el('div.w-bits', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(198px, 46%), 1fr))', gap: '10px 14px', margin: '16px 0 0' } }), out = el('div.w-out'), btn = (t, f, c = '') => el('button', { class: 'c-btn ' + c, type: 'button', onclick: f }, t);
      const cells = []; for (let b = 0; b < 16; b++) { const g = el('div', { style: { display: 'grid', gap: '3px' } }, el('span', { style: { fontSize: '12.5px', color: 'var(--ink2)' } }, '第 ' + b + ' 字节：' + b * 8 + '~' + (b * 8 + 7)), el('div', { style: { display: 'flex', gap: '2px' } }, ...Array.from({ length: 8 }, (_, k) => { const n = b * 8 + k, c = el('button', { type: 'button', title: String(n), 'aria-label': '数字 ' + n, style: { flex: '1 1 0', maxWidth: '23px', padding: 0, height: '31px', borderRadius: '4px', font: '600 14px var(--mono)', background: 'var(--f)', color: 'var(--x)', border: '1.5px solid var(--e)' }, onclick: () => { A[n] = two ? (A[n] + 1) % 3 : A[n] ? 0 : 1; hot = n; draw(A[n] ? '放进了 **' + n + '**。' : '拿掉了 **' + n + '**。'); } }); cells.push(c); return c; }))); grid.append(g); }
      const pos = n => n + ' ÷ 8 = **' + (n >> 3) + '** 余 **' + (n & 7) + '**，所以看第 ' + (n >> 3) + ' 个字节的第 ' + (n & 7) + ' 位';
      const draw = m => { A.forEach((x, i) => { const c = cells[i]; c.className = x > 1 ? 't-orange' : x ? 't-green' : 't-gray'; c.textContent = two ? (x > 1 ? '多' : x) : x ? 1 : 0; c.style.outline = i === hot ? '3px solid var(--yellow-e)' : ''; c.style.opacity = x || i === hot ? 1 : 0.55; }); out.innerHTML = md(m); };
      const num = () => { const n = Math.floor(+inp.value); if (!(n >= 0 && n <= 127)) { out.innerHTML = md('请输入 0 到 127 的整数。'); return -1; } hot = n; return n; };
      const put = n => (A[n] = two ? Math.min(2, A[n] + 1) : 1);
      row.append(inp, btn('放进去', () => { const n = num(); if (n >= 0) { const was = A[n]; put(n); draw(pos(n) + (was ? '。它==本来就是 1==，重复的数自然就去掉了。' : '，把它改成 1。')); } }, 't-blue'), btn('在不在？', () => { const n = num(); if (n >= 0) draw(pos(n) + '：是 ' + A[n] + '，' + (A[n] ? '==出现过==。' : '==没出现过==。') + '只看了一个字节，和一共有多少个数无关。'); }), btn('随机放 60 个', () => { for (let i = 0; i < 60; i++) put(Math.floor(Math.random() * 128)); hot = -1; const c = A.filter(Boolean).length; draw('放了 60 个数，' + (c < 60 ? '其中有重复，' : '') + '现在有 **' + c + '** 个不同的数。从左到右读一遍，==就是去重并且排好序的结果==。'); }), btn('没出现过的最小的数', () => { const i = A.indexOf(0); hot = i; draw(i < 0 ? '全都出现过了。' : '从头找第一个 0：**' + i + '** 没有出现过。'); }), btn('清空', () => { A.fill(0); hot = -1; draw('清空了。'); }));
      root.append(el('div.w-row', { style: { alignItems: 'center' } }, el('span', null, '每个数占'), segCtl('每个数占', [['1', '1 位，记有没有'], ['2', '2 位，记一次还是多次']], '1', x => { two = x === '2'; A.fill(0); hot = -1; draw(two ? '每个数用 2 位：0 没出现，1 出现一次，「多」出现两次以上。==要找只出现一次的数，就看哪些是 1。==' : '每个数用 1 位：0 没出现，1 出现过。'); })), row, out, grid); draw('先点「随机放 60 个」，或者输入一个数放进去。');
    },
  });

  /* ---------- HyperLogLog ---------- */
  const mix = x => { x = Math.imul(x ^ (x >>> 16), 0x85ebca6b); x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35); return (x ^ (x >>> 16)) >>> 0; };
  CS.demo('case-hll', {
    type: 'sim', title: '数一数来了多少人，但不记住任何人', size: [980, 390], minW: 660, intro: '每个用户编号先变成一串随机的 0 和 1。==前几位决定进哪个格子，后面数开头有几个连续的 0==，格子只记见过的最大值。',
    stats: [{ key: 'n', label: '真实人数', tone: 'blue' }, { key: 'e', label: '估计人数', tone: 'green' }, { key: 'x', label: '误差', tone: 'yellow' }, { key: 'm', label: '占用内存', tone: 'purple' }],
    controls: [{ type: 'seg', key: 'p', label: '格子数', choices: [[4, '16 个'], [6, '64 个'], [8, '256 个']], value: 6, reset: true }, { type: 'range', key: 'sp', label: '每秒来多少人', min: 0, max: 40, value: 4, fmt: v => big(Math.round(Math.pow(10, v / 10))) + '人' }, { type: 'button', label: '老用户再来 1000 次', act: (s, v, api) => { const d = s.d; if (d.n < 2) return; const b = s.est(v); for (let i = 0; i < 1000; i++) s.feed(1 + Math.floor(Math.random() * d.n), v); api.log('同样的人算出同样的一串 0 和 1，格子里的最大值不会变。估计值从 ' + big(b) + ' 到 ' + big(s.est(v)) + '，==重复来多少次都不多算==。'); } }],
    init(s, v, api) {
      const m = 1 << v.p, d = (s.d = { n: 0, e: 0, M: new Uint8Array(m), bar: [], flash: 0 }), W = 900 / m; d.seed = Math.floor(Math.random() * 1e6); s.text(40, 34, '最近一位', { size: 14, cls: 'mut', anchor: 'start' });
      s.bits = Array.from({ length: 32 }, (_, i) => s.box(158 + i * 25 + (i >= v.p ? 14 : 0), 34, 22, 30, { label: '0', tone: 'gray', size: 14.5, mono: true, r: 4 })); s.n.tip = s.text(490, 84, '', { size: 15.5, weight: 650 });
      s.line(40, 352, 940, 352, { tone: 'gray', lw: 1.5 }); s.text(490, 372, m + ' 个格子，一般误差约 ±' + Math.round(104 / Math.sqrt(m)) + '%。柱子越高，说明见过的「第一个 1」越靠后', { size: 13.5, cls: 'mut' }); const g = s.group(0, 0); for (let i = 0; i < m; i++) { const r = CS.S('rect', { x: 40 + i * W + W * 0.09, y: 352, width: W * 0.82, height: 0, rx: Math.min(3, W * 0.2), style: 'fill:var(--blue-e)' }, g.el); r.style.transition = 'fill .4s'; d.bar.push(r); }
      s.feed = (id, v, show) => { const h = mix(id * 2654435761 + d.seed), b = h >>> (32 - v.p), w = (h << v.p) >>> 0, r = Math.min(32 - v.p + 1, Math.clz32(w) + 1), up = r > d.M[b]; if (up) d.M[b] = r; if (show) { const t = h.toString(2).padStart(32, '0'); s.bits.forEach((n, i) => n.label(t[i]).tone(i < v.p ? 'purple' : i < v.p + r - 1 ? 'orange' : i === v.p + r - 1 ? 'green' : 'gray')); s.n.tip.label('进第 ' + b + ' 格；第一个 1 在第 ' + r + ' 位' + (up ? '，刷新了纪录' : '，没有超过 ' + d.M[b])).tone(up ? 'green' : 'gray'); if (d.last != null && d.bar[d.last]) d.bar[d.last].style.fill = 'var(--blue-e)'; d.bar[b].style.fill = up ? 'var(--green-e)' : 'var(--yellow-e)'; d.last = b; } };
      s.est = v => { const a = m === 16 ? 0.673 : m === 64 ? 0.709 : 0.7213 / (1 + 1.079 / m); let z = 0, V = 0; for (const x of d.M) { z += Math.pow(2, -x); if (!x) V++; } const E = a * m * m / z; return E <= 2.5 * m && V ? m * Math.log(m / V) : E; };
    },
    tick(s, dt, v, api) {
      const d = s.d, m = d.M.length; d.e += dt * Math.pow(10, v.sp / 10); d.flash += dt; let k = Math.min(20000, Math.floor(d.e)); d.e -= k; const show = k && d.flash > 0.12; if (show) d.flash = 0; while (k--) { d.n++; s.feed(d.n, v, show && !k); }
      d.M.forEach((x, i) => { const h = x * 11.5; if (d.bar[i].h !== h) { d.bar[i].h = h; d.bar[i].setAttribute('y', 352 - h); d.bar[i].setAttribute('height', h); } });
      const e = s.est(v), er = d.n ? (e - d.n) / d.n * 100 : 0; api.stat('n', big(d.n) + '人'); api.stat('e', '约 ' + big(e) + '人'); api.stat('x', d.n < 20 ? '人太少' : (er > 0 ? '+' : '') + er.toFixed(1) + '%', Math.abs(er) > 104 / Math.sqrt(m) * 2 ? 'red' : 'yellow'); api.stat('m', Math.ceil(m * 6 / 8) + ' 字节');
    },
  });

  /* ---------- 哈希分桶 ---------- */
  const UA = ['a.com', 'b.com', 'c.com', 'd.com', 'e.com', 'f.com'], UB = ['d.com', 'x.com', 'a.com', 'y.com', 'f.com', 'z.com'], HH = { a: 0, b: 1, c: 2, d: 1, e: 0, f: 2, x: 0, y: 1, z: 2 };
  CS.demo('case-split', {
    title: '两个放不下的文件，找出共同的网址', size: [980, 480], minW: 700,
    options: [{ key: 'm', label: '分法', choices: [['hash', '按网址的哈希分'], ['rnd', '轮流分，不看内容']] }],
    intro: '每个文件 50 亿个网址，约 320 GB；内存只有 4 GB。画面里每个文件只画 6 个网址，其中 a、d、f 是两边都有的。',
    setup(s, o) {
      s.text(230, 24, '文件一，320 GB', { size: 15.5, weight: 700, tone: 'blue' }); s.text(750, 24, '文件二，320 GB', { size: 15.5, weight: 700, tone: 'orange' });
      s.A = UA.map((u, i) => s.box(80 + (i % 3) * 150, 62 + Math.floor(i / 3) * 40, 116, 32, { label: u, tone: 'blue', size: 14.5, mono: true })); s.B = UB.map((u, i) => s.box(600 + (i % 3) * 150, 62 + Math.floor(i / 3) * 40, 116, 32, { label: u, tone: 'orange', size: 14.5, mono: true })); s.G = []; [...UA.map((u, i) => [80 + (i % 3) * 150, 62 + Math.floor(i / 3) * 40, u, 'blue']), ...UB.map((u, i) => [600 + (i % 3) * 150, 62 + Math.floor(i / 3) * 40, u, 'orange'])].forEach(([x, y, u, t]) => s.G.push(s.box(x, y, 116, 32, { label: u, tone: t, size: 14.5, mono: true, layer: 'back' }))); s.A.concat(s.B).forEach(n => n.set({ o: 0 })); s.k = (u, i) => o.m === 'hash' ? HH[u[0]] : i % 3; s.slot = (i, side, j) => [side ? 660 + j * 134 : 100 + j * 134, 196 + i * 72];
      s.n.res = s.text(490, 452, '', { size: 18, weight: 750 });
    },
    steps: o => {
      const H = o.m === 'hash';
      return [
        { t: '先各分成 3 份', d: H ? '算出网址的哈希值，再对份数取余。两个文件==用同一个函数==。真实情况会分 1000 份，每份约 320 MB。' : '第 1 个放第 1 份，第 2 个放第 2 份，轮着来。看上去更平均。', async run(s) { s.G.forEach(n => n.dim(0.3)); s.A.concat(s.B).forEach(n => n.set({ o: 1 })); for (let i = 0; i < 3; i++) { s.panel(36, 164 + i * 72, 400, 64, '', { tone: 'blue' }); s.panel(594, 164 + i * 72, 350, 64, '', { tone: 'orange' }); s.chip(515, 196 + i * 72, '第 ' + i + ' 份', { tone: 'gray', size: 14, w: 74 }); } const c = [[0, 0, 0], [0, 0, 0]], go = (L, U, sd) => L.map((n, i) => { const k = s.k(U[i], i), [x, y] = s.slot(k, sd, c[sd][k]++); n.at = k; return () => n.to({ x, y }, 520); }), Q = [...go(s.A, UA, 0), ...go(s.B, UB, 1)]; for (let i = 0; i < 6; i++) await Promise.all([Q[i](), Q[i + 6]()]); } },
        { t: H ? '同样的网址，一定在同号的两份里' : '同样的网址，散到了不同的份里', d: H ? '两边的 d.com 都在第 1 份，因为同样的内容哈希一定相同。==不同编号之间，不可能有共同的网址。==' : 'd.com 在左边是第 0 份，在右边也是第 0 份，这只是碰巧；a.com 一个在第 0 份、一个在第 2 份。', async run(s) { for (const u of ['a', 'd', 'f']) { const x = s.A.find((n, i) => UA[i][0] === u), y = s.B.find((n, i) => UB[i][0] === u), ok = x.at === y.at; [x, y].forEach(n => n.tone(ok ? 'green' : 'red')); if (!s.instant) await Promise.all([x.pulse(), y.pulse()]); await s.wait(260); } } },
        { t: H ? '一次只处理一对' : '只比同号的，就漏掉了', d: H ? '左边那份放进内存里的哈希表，右边那份一行一行去查。做完一对，清空内存，再做下一对。' : '第 0 份对第 0 份，只找到 d.com 一个。要想不漏，就得让左边每一份和右边每一份都比一遍，==1000 份要比 100 万次==。', async run(s) { const out = []; for (let i = 0; i < 3; i++) { const hi = s.panel(24, 160 + i * 72, 932, 72, '', { tone: 'yellow' }); hi.dim(0.5); await s.wait(420); UA.forEach((u, a) => { const b = UB.indexOf(u); if (b >= 0 && s.A[a].at === i && s.B[b].at === i) out.push(u); }); s.n.res.label('找到了：' + (out.join('，') || '还没有')).tone(H || i < 2 ? 'green' : 'red'); await s.wait(520); hi.remove(); } if (!H) s.n.res.label('只找到 ' + out.join('，') + '，漏了 ' + (3 - out.length) + ' 个').tone('red'); } },
        ...(H ? [{ t: '万一第 1 份特别大，内存放不下呢？', d: '只对这一份，==换一个哈希函数再分一次==。另一边的第 1 份也要用同样的函数再分。', async run(s) { const p = s.panel(36, 236, 400, 64, '', { tone: 'red' }); p.dim(0.7); s.n.big = s.chip(364, 268, '5 GB，太大了', { tone: 'red', solid: true, size: 13.5, w: 138 }); if (!s.instant) await s.n.big.pop(); await s.wait(500); s.n.big.label('再分成 1.0、1.1……').tone('green'); s.line(236, 238, 236, 298, { tone: 'green', lw: 3, dash: true }); s.line(769, 238, 769, 298, { tone: 'green', lw: 3, dash: true }); } }] : []),
      ];
    },
  });

  /* ---------- 多路归并 ---------- */
  CS.demo('case-merge', {
    type: 'sim', title: '每个文件只看开头，挑最小的', size: [980, 420], minW: 660, intro: '左边每一行是磁盘上一个已经排好序的小文件。==内存里只放每个文件的第一个数==，也就是黄色的那几个。',
    stats: [{ key: 'o', label: '已经输出', tone: 'green' }, { key: 'm', label: '内存里放着', tone: 'yellow' }, { key: 'r', label: '100 个小文件，要合并', tone: 'purple' }],
    controls: [{ type: 'range', key: 'k', label: '同时合并几个', min: 2, max: 6, value: 4, reset: true }, { type: 'range', key: 'sp', label: '每秒输出几个', min: 1, max: 10, value: 3 }],
    init(s, v, api) {
      const d = (s.d = { R: [], out: [], w: 0, n: 0 }), k = v.k; s.panel(20, 34, 470, 52 + k * 54, '磁盘上的小文件，各自有序', { tone: 'gray' }); s.panel(620, 34, 340, 366, '输出，整体有序', { tone: 'green' }); s.n.heap = s.chip(555, 60 + k * 27, '挑最小的', { tone: 'yellow', size: 14, w: 108 }); s.X = (i, j) => 66 + j * 54; s.Y = i => 92 + i * 54;
      const all = Array.from({ length: k * 8 }, (_, i) => i * Math.floor(96 / (k * 8)) + 1 + Math.floor(Math.random() * Math.floor(96 / (k * 8)))); for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
      for (let i = 0; i < k; i++) d.R.push(all.slice(i * 8, i * 8 + 8).sort((a, b) => a - b).map((x, j) => Object.assign(s.box(s.X(i, j), s.Y(i), 41, 36, { label: String(x), tone: j ? 'gray' : 'yellow', size: 16, mono: true, r: 5 }), { val: x }))); d.tot = k * 8; api.stat('r', Math.ceil(Math.log(100) / Math.log(k) - 1e-9) + ' 轮'); api.stat('m', k + ' 个数');
    },
    tick(s, dt, v, api) {
      const d = s.d, L = Math.min(1, dt * 9); d.w += dt; d.R.forEach((r, i) => r.forEach((n, j) => n.set({ x: n.x + (s.X(i, j) - n.x) * L }))); d.out.forEach((n, i) => { const x = 652 + (i % 7) * 46, y = 88 + Math.floor(i / 7) * 46; n.set({ x: n.x + (x - n.x) * L, y: n.y + (y - n.y) * L }); });
      if (d.w > 1 / v.sp) { d.w = 0; let b = -1; d.R.forEach((r, i) => { if (r.length && (b < 0 || r[0].val < d.R[b][0].val)) b = i; }); if (b >= 0) { const live = d.R.filter(r => r.length).length, n = d.R[b].shift(); n.tone('green'); d.out.push(n); if (d.R[b][0]) d.R[b][0].tone('yellow'); d.n++; s.n.heap.label('最小的是 ' + n.val); api.log((live > 1 ? '比较 ' + live + ' 个开头，' : '只剩一个文件了，') + '最小的是 **' + n.val + '**，来自第 ' + (b + 1) + ' 个文件。' + (d.R[b][0] ? '它后面的 ' + d.R[b][0].val + ' 补上来。' : '==这个文件已经读完了==。')); } else if (!d.end) { d.end = 1; s.n.heap.label('全部完成'); api.log('**合并完成。** 从头到尾，内存里最多只放了 ' + v.k + ' 个数。同时合并的文件越多，需要的轮数越少，==磁盘读写也就越少==。'); } }
      api.stat('o', d.n + ' / ' + d.tot); api.stat('m', d.R.filter(r => r.length).length + ' 个数');
    },
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-bigdata-quest', {
    title: '五道经典题，选招数',
    rounds: [
      { q: '「10 亿个整数，内存 1 GB，找出最大的 100 个。」', opts: [
        { t: '100 格的小顶堆，边读边和堆顶比，大的换进去。', s: 2, big: '读一遍，内存 400 字节', r: '==只留有用的==。4 GB 的文件顺序读一遍就结束。' },
        { t: '分段排序写到磁盘，再归并，取前 100 个。', s: 1, big: '对，但多花了好几倍时间', r: '外部排序当然能得到答案，可是题目没有要求给 10 亿个数全部排序。' },
        { t: '全部读进数组，排序后取前 100 个。', s: 0, big: '内存溢出', r: '10 亿个整数要 4 GB，1 GB 内存根本放不下。先算大小，再选办法。' },
      ] },
      { q: '「40 亿个不重复的 QQ 号，1 GB 内存，判断某个号在不在。」', opts: [
        { t: '位图：每个号一位，一共 512 MB。', s: 2, big: '一次内存访问', r: '32 位整数的全部可能只有 2³² 个，==每个一位刚好 512 MB==。' },
        { t: '布隆过滤器，误判率 1%。', s: 0, big: '需要 4.8 GB，还会误判', r: '40 亿个元素、1% 误判率，每个约 9.6 位，比位图还大。整数范围不大时，位图又小又准。' },
        { t: '排好序存在文件里，每次二分查找。', s: 1, big: '每次读 20 多次磁盘', r: '能做，也不占内存，但每次查询都要读很多次磁盘，慢几万倍。' },
      ] },
      { q: '「两个 320 GB 的网址文件，4 GB 内存，找出共同的网址。」', opts: [
        { t: '用同一个哈希函数各分成 1000 份，只比较编号相同的两份。', s: 2, big: '每份 320 MB', r: '==同样的内容一定在同号的份里==，一次只处理一对，内存足够。' },
        { t: '各切成 100 份，左边每一份和右边每一份都比一遍。', s: 1, big: '要比 1 万对', r: '按顺序切的，不知道相同的网址在哪，只能全部组合比一遍。结果没错，但要把文件二读上百遍。' },
        { t: '把文件一全部读进哈希表，再扫文件二。', s: 0, big: '内存差了 100 倍', r: '320 GB 的网址，加上哈希表自己的开销，远远超出 4 GB。' },
      ] },
      { q: '「统计每天的独立访客，用户编号是没有规律的字符串，误差 1% 左右就行，要保留三年。」', opts: [
        { t: '每天一个 HyperLogLog，每个 12 KB，查一周就合并 7 个。', s: 2, big: '三年一共 13 MB', r: '允许误差，只要总数，==正是它最擅长的==。三年约 1100 天，乘以 12 KB。' },
        { t: '每天一个 Redis 集合，存下所有用户编号。', s: 1, big: '三年要几个 TB 内存', r: '结果精确，但每天几千万个字符串，一天就是几个 GB。' },
        { t: '每天一张位图。', s: 0, big: '字符串没有下标', r: '位图要求编号是范围不大的整数。没有规律的字符串，得先给每个人分配一个整数编号。' },
      ] },
      { q: '「100 GB 的搜索日志，找出现次数最多的 10 个词。」', opts: [
        { t: '按词的哈希分成几百份，每份用哈希表数次数，再用 10 格的小顶堆选出来。', s: 2, big: '分，数，留', r: '==同一个词只在一份里==，所以每份数出来的就是它的总次数，可以直接参加比较。' },
        { t: '按行平均切成几百份，每份选出前 10 名，再从这些前 10 名里选。', s: 0, big: '选出来的是错的', r: '一个词可能在每一份里都排第 11 名，加起来却是第一。必须先把同一个词聚到一起。' },
        { t: '先对全部的词做外部排序，相同的词挨在一起，再扫一遍数次数。', s: 1, big: '对，慢一些', r: '排序之后相同的词会相邻，可以数出次数。只是排序比哈希分桶多花不少时间。' },
      ] },
    ],
    end: '先算装不装得下，再想：能不能只留一点、压小一点、分开一点、排好再说。',
  });
})();
