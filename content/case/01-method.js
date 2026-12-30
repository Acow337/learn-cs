(() => {
  const CS = window.CS, { el, clamp } = CS;

  CS.chapter({
    id: 'case-method', line: 'S', no: 1, freq: 3,
    name: '场景题怎么答：从一句话到一套方案', short: '场景题怎么答', en: 'How to Answer', kw: '系统设计 场景题 答题框架 估算 QPS 存储 带宽 取舍 兜底 瓶颈 面试技巧 需求澄清',
    ask: '「给你十分钟，设计一个某某系统。」',
    uses: ['backend-journey', 'cache', 'mq', 'deploy'],
    sum: '先问清楚，再算一算，然后才是画图。附一个能把系统压垮的沙盘。',
    lead: '场景题考的不是你听过多少组件，而是==能不能从一句模糊的话，一步步推出一套有数字、有取舍、挂了也有办法的方案==。所以它有固定的走法，练几次就会。',
    tldr: [
      '六步：**问清楚 → 算一算 → 主链路 → 挑难点 → 想兜底 → 说演进**。',
      '先问三件事：==多少量、多快、最不能错的是什么==。',
      '估算只要数量级对。一天约 10 万秒，峰值按平均的 3～5 倍。',
      '先讲**最简单能跑**的版本，再说到什么量级要换成什么。',
      '每加一个组件都要能接住三连问：==为什么要它、没有它行不行、它挂了怎么办==。',
      '难点只挑一两个讲透，给出两个方案，说清为什么选这个。',
      '先找瓶颈再加东西。瓶颈没变，加别的都是白加。',
      '数据对不对，要有办法**事后查出来**：流水、对账、监控。',
    ],
    body: String.raw`
## 面试官在听什么

同一道题，两个人都讲了十分钟。看看差别在哪一分钟拉开的：

@demo case-two

| 他想知道 | 容易丢分的答法 | 能加分的答法 |
|---|---|---|
| 会不会问 | 直接开始画图 | 先确认量级、快慢要求、哪里绝对不能错 |
| 会不会算 | 「量很大」「并发很高」 | 「每秒一万二，其中 99% 是读」 |
| 知不知道为什么 | 「大家都用 Redis」 | 「读是写的一百倍，而且能容忍旧几秒，所以加缓存」 |
| 想没想过出事 | 「应该不会挂」 | 「缓存挂了，先限流，只放一成请求回数据库」 |

## 六步走，十分钟刚好

1. **问清楚**（1 分钟）。谁在用？有多少人？能慢多久？能错多少？
2. **算一算**（1 分钟）。每秒多少读、多少写，几年攒多少数据。
3. **主链路**（2 分钟）。挑最重要的那个动作，讲一个请求从头走到尾。
4. **挑难点**（3 分钟）。自己点出最难的一两处，给两种做法，说为什么选其中一个。
5. **想兜底**（2 分钟）。每个组件挂了会怎样？数据错了怎么发现、怎么补？
6. **说演进**（1 分钟）。现在先做到哪一步，涨十倍先改哪里。

:::tip 先问这三个问题，几乎对所有题都管用
1. **量**：大概多少人用，集中在什么时候？
2. **快慢**：用户要立刻看到结果，还是晚几秒、几分钟也行？
3. **底线**：最不能出的错是什么？==多扣了钱和少显示一个赞，是两种完全不同的系统。==
:::

## 算一算：不用准，要能帮你做决定

估算的目的只有一个：知道==哪些组件非要不可，哪些是多余的==。拖一拖，看结论怎么变：

@demo case-estimate

:::key 随手能用的几个数
一天 86400 秒，按 10 万秒算。每天 1 亿次请求，平均每秒约 1200 次。1 亿条 1 KB 的记录约 100 GB。各组件单机能扛多少，见[后端全景](#backend-journey)。
:::

## 先找瓶颈，再加东西

系统像一串水管，==最细的那一截决定总流量==。你可以自己当一回架构师：

@demo case-sandbox

从沙盘里能看出三件事：

- 数据库往往最先顶不住，加应用服务器解决不了它。
- 缓存只能减少读。写太多，得靠攒批、分库。
- 缓存一旦挂掉，后面的数据库会==瞬间==接到平时十几倍的读请求，所以上了缓存就必须想好它挂了怎么办。

## 追问永远往四个方向来

| 方向 | 典型问法 | 准备什么 |
|---|---|---|
| 量变大 | 「涨十倍呢？」 | 谁先到上限，先改哪一处 |
| 东西坏了 | 「Redis 挂了呢？」 | 每个组件的降级办法 |
| 数据不一致 | 「两边对不上怎么办？」 | 以谁为准，怎么对账，怎么补 |
| 怎么证明 | 「你怎么知道它没出错？」 | 压测、监控、流水 |

把整套走法用在一道小题上，当一回被追问的人：

@demo case-vote

:::say 开场白可以直接这样说
「我先确认几个前提：大概多少用户、峰值集中在什么时候、结果要不要实时，还有==哪种错误是绝对不能出的==。
假设是一百万人、每人投三票、集中在一小时，那每秒大约八百多次，按几倍的尖峰，要准备到每秒三四千。
我先讲一个最简单能跑通的版本，再指出它最先会在哪里顶不住，然后针对那一处给两个方案，最后说各个组件挂了怎么办。您看这样可以吗？」
:::
`,
    myths: [
      { s: '说出的组件越多，越显得有经验。', v: false, w: '每个组件都会引来一串追问：为什么要它，它挂了怎么办，两边数据不一致怎么办。答不上来反而扣分。能用一个数据库讲通的，就先用一个数据库。' },
      { s: '估算必须算得很准，算错就完了。', v: false, w: '只要数量级对就行。每秒 1000 和每秒 1500，做出来的决定一样；每秒 1000 和每秒 10 万，才会得出两套方案。' },
      { s: '先给一个简单的方案，再说什么时候需要升级，比直接给最终方案好。', v: true, w: '这能说明你知道每一次变复杂是为了解决什么问题。Google 的设计训练也是这样一轮一轮问的：能不能做到，能不能更好，规模大了行不行，坏了怎么办。' },
      { s: '场景题有标准答案，背下来就行。', v: false, w: '面试官随手改一个条件，答案就变了。比如把「可以晚几分钟」改成「必须立刻看到」，异步那一套就要重来。要背的是推导过程。' },
    ],
    qa: [
      { lv: 3, q: '拿到一道系统设计题，你先做什么？', a: '先问，不急着画。至少确认三件事：\n\n1. **量**：多少用户，每人每天做几次，集中在什么时段\n2. **快慢**：要立刻看到结果，还是可以晚一会儿\n3. **底线**：哪种错误绝对不能出，比如不能多扣钱、不能超卖\n\n然后用这些数字估算每秒读写量和数据总量，再决定用什么。', f: [
        { q: '面试官说「这些你自己定」呢？', a: '那就说出你的假设并写下来：「我按日活一千万、每人每天看二十次来设计，如果差一个数量级，缓存那一层会变，其余不变。」==说清假设，比假设本身准不准更重要。==' },
        { q: '问多久合适？', a: '一分钟左右，三到五个问题。每个问题都应该会影响方案，不影响方案的不用问，比如「用什么语言写」。' },
      ] },
      { lv: 3, q: '日活五百万的应用，帮我估一下每秒请求数和一年的存储量。', a: '先说假设：每人每天看 40 次、写 1 次，每条 1 KB。\n\n- 读：500 万 × 40 = 2 亿次/天 ÷ 86400 ≈ **2300 次/秒**，峰值按 5 倍约 **1.2 万次/秒**\n- 写：500 万 ÷ 86400 ≈ **58 次/秒**，峰值约 **290 次/秒**\n- 存储：500 万 × 1 KB × 365 ≈ **1.8 TB/年**，不含索引和副本\n\n结论：==写很轻，一台主库够；读要加缓存；存储一年后要考虑归档或分表。==', f: [
        { q: '峰值倍数为什么取 3 到 5？', a: '这是常见的经验值：多数人集中在白天和晚上几个小时使用。如果业务有明显的集中时刻，比如整点抢购、晚八点开播，就不能用这个倍数，要按「多少人在多少秒内点击」重新算。' },
        { q: '需要几台应用服务器？', a: '用压测得到单机能力，再留余量。比如单机压测 1000 次/秒，只用到六成，那么 12300 ÷ 600 ≈ 21 台，再加上坏掉一个机房时的冗余。' },
      ] },
      { lv: 2, q: '你的方案，流量涨十倍会怎样？', a: '不要回答「所有机器加十倍」。按这个顺序说：\n\n1. **先找谁先到上限**：通常是数据库的写，或者某个热点数据\n2. **能不能少做**：缓存、合并请求、把不重要的功能关掉\n3. **能不能晚做**：放进消息队列慢慢处理\n4. **能不能分开做**：分库分表、按地区拆开\n\n应用服务器没有状态，加机器就行，所以它一般不是难点。', f: [
        { q: '加机器解决不了的是哪种？', a: '==大家抢同一行数据==的情况，比如同一件商品的库存。分库把不同的商品分开，但同一件商品仍在一行上。要把这一行拆成几份，或者排队，见[抢购扣库存](#case-stock)。' },
      ] },
      { lv: 2, q: '举一个你做技术取舍的例子。', a: '套路是==两个方案、各自的代价、按什么标准选==。例如生成短链接的编号：\n\n- 对网址取哈希：不需要中心服务，同一个网址结果相同；但会撞，要处理冲突\n- 用发号器：不会撞，短码长度可控；但多依赖一个服务，编号连续容易被猜\n\n我选发号器，因为冲突处理会让每次写入多一次查询，而发号器一次拿一段号，压力很小；容易被猜的问题可以把编号打乱来解决。', f: [
        { q: '如果没有明显更好的一个呢？', a: '选**更容易反悔**的那个。先用改动小、出错容易退回去的方案，同时说清楚看到什么现象就换。' },
      ] },
      { lv: 2, q: '面试官说「我觉得你这个方案有问题」，怎么接？', a: '先别急着防守，也别马上推翻自己：\n\n1. 复述他的担心：「您是担心消息丢了会少发券，对吗？」\n2. 顺着推一遍会发生什么，承认确实存在的代价\n3. 说补救办法，或者说明为什么这个代价可以接受\n\n很多时候他不是在说你错，而是想看你==会不会沿着故障往下想==。' },
      { lv: 1, q: '没做过高并发项目，被问到怎么办？', a: '如实说规模，再说你按什么思路放大：「我做过的系统每秒只有几十次请求，单机就够。如果涨到每秒几千，我会先看数据库，因为……」\n\n==编造的数字经不起三次追问==，而推导过程不需要亲身经历也能讲清楚。' },
    ],
    refs: [
      ['Google SRE 工作手册：不抽象的大型系统设计', 'https://sre.google/workbook/non-abstract-design/'],
      ['每个人都该知道的数字（Jeff Dean）', 'https://highscalability.com/numbers-everyone-should-know/'],
      ['Google SRE：应对过载', 'https://sre.google/sre-book/handling-overload/'],
      ['Google SRE：连锁故障', 'https://sre.google/sre-book/addressing-cascading-failures/'],
    ],
  });

  /* ---------- 同一道题，两种开口方式 ---------- */
  CS.demo('case-two', {
    title: '同一道题，两块白板', size: [980, 500], minW: 720,
    intro: '题目是「设计一个短链系统」。左右两位同时开始，看十分钟后白板上各留下了什么。',
    setup(s) {
      s.panel(14, 58, 470, 428, 'A 同学的白板'); s.panel(496, 58, 470, 428, 'B 同学的白板');
      s.box(490, 28, 330, 38, { label: '设计一个短链系统', tone: 'ink', size: 16.5 });
      s.n.clk = s.text(956, 28, '还没开始', { size: 15, weight: 700, anchor: 'end' });
      s.say = async (side, y, q, a, bad) => {
        const x = side === 'A' ? 32 : 514, e = [s.text(x, y, '面试官：' + q, { size: 14, anchor: 'start', weight: 600 }), s.text(x, y + 25, a, { size: 14, anchor: 'start', tone: bad ? 'red' : 'green' })];
        if (!s.instant) { e.forEach(n => n.set({ o: 0 })); await e[0].show(300); await s.wait(350); await e[1].show(300); }
      };
    },
    steps: [
      { t: '第 1 分钟：一个在报组件，一个在提问', d: 'A 张口就是一串名词。B 先问了三个问题，==每个问题的答案都会改变方案==。', async run(s) {
        s.n.clk.label('第 1 分钟');
        const L = ['Redis', 'Kafka', '分库分表', '微服务', '布隆过滤器', '雪花算法', 'ES', 'K8s'];
        s.d.c = L.map((t, i) => s.chip(76 + (i % 4) * 112, 112 + Math.floor(i / 4) * 38, t, { tone: 'gray', w: 100, size: 14 }).set({ o: s.instant ? 1 : 0 }));
        s.d.t = s.table(514, 92, { cols: [{ w: 238, t: '问' }, { w: 192, t: '答' }], rh: 27, size: 13.5 });
        const Q = [['一天新增多少条？', '1000 万'], ['跳转大约是新增的几倍？', '100 倍'], ['要统计点击数吗？', '要，晚几分钟没事']];
        for (let i = 0; i < 8; i++) { if (!s.instant) { s.d.c[i].pop(200); await s.wait(130); } if (i % 3 === 0) s.d.t.add(Q[i / 3]); }
      } },
      { t: '第 3 分钟：「大概多少量？」', d: 'A 只能说「很高」。B 三行就算完了，结论是==写很轻、读很重==，后面的方案都围着这句话转。', async run(s) {
        s.n.clk.label('第 3 分钟');
        const calc = ['新增 1000 万 ÷ 86400 ≈ 116 次/秒', '跳转 116 × 100 ≈ 1.2 万次/秒', '存五年 ≈ 183 亿条'].map((t, i) => s.text(532, 222 + i * 25, t, { size: 14, anchor: 'start', mono: true, tone: 'blue' }).set({ o: s.instant ? 1 : 0 }));
        await Promise.all([s.say('A', 198, '大概多少量？', '「呃……很高，应该很高。」', true), (async () => { if (!s.instant) for (const c of calc) { await c.show(260); await s.wait(260); } })()]);
      } },
      { t: '第 5 分钟：「为什么要用它？」', d: 'A 的每个名词都能被问倒。B 只画了四个框，但==每个框都有理由==：读多，所以缓存放在前面。', async run(s) {
        s.n.clk.label('第 5 分钟');
        const N = ['浏览器', '短链服务', '缓存', '数据库'].map((t, i) => s.box(566 + i * 112, 326, 88, 40, { label: t, size: 14, tone: ['blue', 'orange', 'yellow', 'green'][i] }).set({ o: s.instant ? 1 : 0 }));
        await Promise.all([(async () => { await s.say('A', 262, '为什么要用 Kafka？', '「因为……高并发？」', true); s.d.c[1].tone('red'); if (!s.instant) await s.d.c[1].shake(); })(), (async () => { for (let i = 0; i < 4; i++) { if (!s.instant) await N[i].pop(260); if (i) await s.arrow(N[i - 1], N[i], { ms: 220 }); } })()]);
      } },
      { t: '第 8 分钟：主动挑一个难点讲透', d: 'A 等着被问，B 自己把难点摆出来，两个方案对比一遍，说清选哪个、为什么。', async run(s) {
        s.n.clk.label('第 8 分钟');
        const p = [s.text(514, 374, '难点：短码怎么生成', { size: 14, weight: 700, anchor: 'start' }), s.text(514, 399, '哈希：不用协调，但会撞，每次写都要查重', { size: 13.5, anchor: 'start', cls: 'mut' }), s.text(514, 422, '发号器：不会撞，一次领一段，压力很小', { size: 13.5, anchor: 'start', tone: 'green' })];
        await Promise.all([s.say('A', 326, '缓存挂了怎么办？', '「应该……不会挂吧。」', true), (async () => { if (!s.instant) { p.forEach(n => n.set({ o: 0 })); for (const n of p) { await n.show(260); await s.wait(300); } } s.check(914, 422, { k: 0.8 }); })()]);
      } },
      { t: '第 10 分钟：交卷', d: '两块白板都写满了。A 有 8 个名词，==0 个数字、0 条理由==；B 只有 4 个框，但有 3 个数字、一次取舍，还说了缓存挂掉怎么办。', async run(s) {
        s.n.clk.label('时间到');
        const a = s.box(249, 440, 430, 58, { label: '名词 8 个', sub: '数字 0　理由 0　兜底 0', tone: 'red', size: 16, subMono: false, subSize: 14 }), b = s.box(731, 460, 434, 40, { label: '兜底：缓存挂了先限流，只放一成请求查库', tone: 'green', size: 14 });
        if (!s.instant) await Promise.all([a.pop(), b.pop()]);
      } },
    ],
  });

  /* ---------- 估算台 ---------- */
  const big = n => (n >= 1e8 ? +(n / 1e8).toPrecision(3) + ' 亿' : n >= 1e4 ? +(n / 1e4).toPrecision(3) + ' 万' : n >= 10 ? String(Math.round(n)) : n >= 1 ? n.toFixed(1) : n === 0 ? '0' : n >= 0.01 ? n.toFixed(2) : '不到 0.01');
  const cnt = n => { const t = big(n); return t + (/[万亿]$/.test(t) ? '条' : ' 条'); };
  const size = b => { const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let i = 0; while (b >= 1000 && i < 5) { b /= 1000; i++; } return +b.toPrecision(3) + ' ' + u[i]; };
  CS.demo('case-estimate', {
    type: 'widget', title: '估算台：数字一变，该用什么就变了',
    intro: '要不要加这些东西，按粗略经验判断：单台应用按每秒 600 次算，数据库每秒几千次读、两千次左右的写。真实数字要靠压测。',
    mount(root, { controls }) {
      const v = {}, pre = el('div.w-chips', { style: { marginBottom: '14px' } }), bar = el('div.d-panel', { style: { border: 0, padding: 0, margin: '0 0 16px' } }), two = el('div.w-two', { style: { margin: 0 } }), L = el('div.w-out', { style: { alignSelf: 'start' } }), R = el('div');
      root.append(pre, bar, two); two.append(L, R);
      const pw = x => Math.pow(10, x), nice = x => { const p = pw(Math.floor(x)); return Math.round(pw(x) / p) * p; };
      const refs = controls(bar, [
        { type: 'range', key: 'u', label: '每天多少人用', min: 3, max: 9, step: 0.1, value: 7, fmt: x => big(nice(x)) },
        { type: 'range', key: 'r', label: '每人每天看几次', min: 1, max: 200, value: 20 },
        { type: 'range', key: 'w', label: '每人每天写几次', min: 0, max: 20, step: 0.1, value: 1, fmt: x => x.toFixed(1) },
        { type: 'range', key: 'b', label: '每条多大', min: 2, max: 7, step: 0.1, value: 3, fmt: x => size(nice(x)) },
        { type: 'range', key: 'p', label: '峰值是平均的几倍', min: 1, max: 20, value: 4 },
        { type: 'range', key: 'y', label: '保留几年', min: 1, max: 10, value: 3 },
      ], v, () => { [...pre.children].forEach(b => b.setAttribute('aria-pressed', 'false')); draw(); });
      const P = [['公司报销系统', { u: 3.3, r: 10, w: 0.5, b: 3.3, p: 10, y: 10 }], ['校园论坛', { u: 4.7, r: 30, w: 0.5, b: 3, p: 5, y: 5 }], ['千万人的点评应用', { u: 7, r: 20, w: 1, b: 3, p: 4, y: 3 }], ['全国人都在刷的图片应用', { u: 8.3, r: 100, w: 0.5, b: 5.3, p: 3, y: 3 }]];
      P.forEach(([t, q], i) => pre.append(el('button', { type: 'button', 'aria-pressed': String(i === 2), onclick: e => { for (const k in q) refs[k].set(q[k]); [...pre.children].forEach(b => b.setAttribute('aria-pressed', String(b === e.currentTarget))); draw(); } }, t)));
      const draw = () => {
        const u = nice(v.u), b = nice(v.b), rd = u * v.r / 86400, wr = u * v.w / 86400, pr = rd * v.p, pw2 = wr * v.p, day = u * v.w * b, tot = day * 365 * v.y, bw = pr * b * 8, rows = u * v.w * 365 * v.y;
        const row = (n, f, x) => el('p', el('b', n + '　'), el('span', { style: { font: '14px/1.7 var(--mono)', color: 'var(--ink2)' } }, f + ' = '), el('b', { style: { font: '700 16px var(--mono)' } }, x));
        L.textContent = '';
        L.append(row('平均读', big(u) + ' × ' + v.r + ' ÷ 86400', big(rd) + '/秒'), row('峰值读', '× ' + v.p, big(pr) + '/秒'), row('平均写', big(u) + ' × ' + v.w.toFixed(1) + ' ÷ 86400', big(wr) + '/秒'), row('峰值写', '× ' + v.p, big(pw2) + '/秒'), row('总数据', '每天 ' + size(day) + ' × ' + 365 * v.y + ' 天', size(tot)), row('峰值流量', big(pr) + ' × ' + size(b) + ' × 8', (bw >= 1e9 ? +(bw / 1e9).toPrecision(3) + ' Gbps' : +(bw / 1e6).toPrecision(3) + ' Mbps')));
        const app = Math.max(2, Math.ceil((pr + pw2) / 600)), D = [
          ['应用服务器', app <= 2 ? 0 : 1, app <= 2 ? '2 台就够，第二台是为了防止坏一台' : '约 ' + big(app) + ' 台，没有状态，加机器就行'],
          ['缓存', pr > 3000 ? 1 : 0, pr > 3000 ? '要。峰值读超过一台数据库的能力' : '先不用。数据库自己接得住'],
          ['削峰或分库', pw2 > 2000 ? 1 : 0, pw2 > 2000 ? '要。一台主库写不过来' : '先不用。写很轻'],
          ['归档或分表', tot > 2e12 || rows > 1e9 ? 1 : 0, tot > 2e12 || rows > 1e9 ? '要。共 ' + cnt(rows) + '、' + size(tot) + '，单机备份和加索引都很吃力' : '先不用。共 ' + cnt(rows)],
          ['CDN', bw > 1e9 ? 1 : 0, bw > 1e9 ? '要。带宽太贵，也离用户太远' : '静态文件可以放，不是必须'],
        ], need = D.slice(1).filter(x => x[1]).length;
        R.textContent = '';
        R.append(el('div.w-grid', { style: { gridTemplateColumns: '1fr' } }, D.map(([n, on, t]) => el('div.w-cell' + (on ? '.t-yellow' : ''), { style: on ? { borderColor: 'var(--e)', background: 'var(--f)' } : {} }, el('b', { style: { fontFamily: 'var(--sans)' } }, n), el('span', { style: { fontSize: '14px' } }, t)))));
        R.append(el('p', { style: { margin: '12px 2px 0', lineHeight: 1.7 }, html: CS.inline(need === 0 ? '==一主一备的数据库加两台应用就够了。==这时候讲分布式，是在给自己挖坑。' : need === 1 ? '只有一处需要特别处理，==把这一处讲透就行==。' : need < 4 ? '有 ' + need + ' 处要处理。先讲最紧的那处，其他的一句话带过。' : '处处都紧。先说清==先做哪一步、后做哪一步==。') }));
      };
      draw();
    },
  });

  /* ---------- 系统沙盘 ---------- */
  const NAME = { app: '应用服务器', cache: '缓存', mq: '消息队列', db: '数据库' };
  /* 所有搭法里，最少要几台机器才扛得住（和 tick 里同一套能力数字） */
  const least = (Q, W) => { let m = 99; for (let i = 0; i < 16; i++) { const c = i & 1, rp = i & 2, mq = i & 4, sh = i & 8 ? 4 : 1, dr = (Q - W) * (c ? 0.05 : 1), load = Math.max(W * (mq ? 1 : 3) + (rp ? 0 : dr), rp ? (dr + W) / 2 : 0); if (load <= 6000 * sh) m = Math.min(m, Math.ceil(Q / 2500) + (c ? 1 : 0) + (mq ? 3 : 0) + sh * (rp ? 3 : 1)); } return m; };
  CS.demo('case-sandbox', {
    type: 'sim', title: '系统沙盘：谁先顶不住', size: [980, 430], minW: 700,
    intro: '**任务**：把流量拉到每秒 2 万，写占一成，让每个组件都不变红，机器越少越好。机器能力是为了演示定的，比例接近常见经验。',
    stats: [{ key: 'ok', label: '成功率', tone: 'green' }, { key: 'rt', label: '大约多久返回', tone: 'blue' }, { key: 'who', label: '最紧的是谁', tone: 'yellow' }, { key: 'n', label: '一共几台机器' }],
    controls: [
      { type: 'range', key: 'q', label: '每秒请求', min: 200, max: 30000, step: 200, value: 4000, fmt: x => x.toLocaleString('en') },
      { type: 'range', key: 'w', label: '写的占比', min: 0, max: 50, step: 5, value: 10, fmt: x => x + '%' },
      { type: 'range', key: 'a', label: '应用服务器', min: 1, max: 12, value: 2, fmt: x => x + ' 台' },
      { type: 'toggle', key: 'c', label: '加缓存' }, { type: 'toggle', key: 'rp', label: '加两台从库分担读' }, { type: 'toggle', key: 'mq', label: '写入先进消息队列，攒批落库' }, { type: 'toggle', key: 'sh', label: '分成 4 个库' },
      { type: 'button', label: '拔掉缓存 5 秒', tone: 'red', act: (s, v, api) => { if (v.c) { s.d.cut = 5; api.log('==缓存没了。==原来被它挡住的读，全部压到数据库上。看看成功率掉多少，再想想：为什么要限流，而不是指望数据库自己扛住。'); } else api.log('你还没有加缓存，先打开它。'); } },
    ],
    init(s) {
      const B = (k, x, y, w, h, t, tone) => { const n = (s.n[k] = s.box(x, y, w, h, { label: t, sub: '', tone, size: 15, subSize: 13, gap: 3 })); n.base = tone; const g = s.group(x - w / 2 + 10, y + h / 2 - 11); CS.S('rect', { width: w - 20, height: 5, rx: 2.5, style: 'fill:var(--bg3)' }, g.el); n.bar = CS.S('rect', { width: 0, height: 5, rx: 2.5, style: 'fill:var(--e)' }, g.el); n.bg = g; n.u = 0; n.bw = w - 20; return n; };
      s.host(56, 215, 'user', { label: '用户', tone: 'blue' });
      B('app', 262, 215, 148, 84, '应用服务器', 'blue'); B('cache', 560, 92, 148, 84, '缓存', 'gray'); B('mq', 560, 338, 148, 84, '消息队列', 'gray'); B('db', 850, 215, 156, 96, '数据库', 'green');
      s.n.rp = s.text(850, 142, '', { size: 13.5, weight: 600, tone: 'green' }); s.n.bk = s.text(560, 400, '', { size: 13.5, weight: 600, tone: 'yellow' });
      s.line(86, 215, 186, 215, { lw: 1.5 }); s.d = { t: 0, e: 0, back: 0, cut: 0, D: [], live: 0, u: {} };
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; d.cut = Math.max(0, d.cut - dt);
      const Q = v.q, W = Q * v.w / 100, R = Q - W, cap = v.a * 2500, pass = Math.min(1, cap / Q), cOn = v.c && !d.cut;
      const r = R * pass, w = W * pass, shard = v.sh ? 4 : 1, NODE = 6000 * shard, dr = r * (cOn ? 0.05 : 1), wc = v.mq ? 1 : 3;
      const mLoad = w * wc + (v.rp ? 0 : dr), rLoad = v.rp ? (dr + w) / 2 : 0;
      const uApp = Q / cap, uC = v.c ? r / 1e5 : 0, uDb = Math.max(mLoad, rLoad) / NODE, uMq = v.mq ? w / 1e5 : 0;
      const over = v.mq ? Math.max(0, w - Math.max(0, NODE - (v.rp ? 0 : Math.min(dr, NODE)))) : 0; d.back = Math.max(0, d.back + (over > 0 ? over : -(NODE - mLoad) * 0.5) * dt);
      const rOk = v.rp ? Math.min(1, NODE / Math.max(1, rLoad)) : v.mq ? Math.min(1, NODE / Math.max(1, dr)) : Math.min(1, NODE / Math.max(1, mLoad)), wOk = v.mq ? 1 : Math.min(1, NODE / Math.max(1, mLoad));
      const okR = r * (cOn ? 0.95 : 0) + dr * rOk, ok = (okR + w * wOk) / Q, lag = x => (x < 0.95 ? 1 / (1 - x) : 20);
      const rt = 5 + 5 * lag(uApp) + (cOn ? 1 : 0) + (cOn ? 0.15 : 1) * 6 * lag(uDb);
      const U = { app: uApp, cache: uC, mq: uMq, db: uDb }, on = { app: 1, cache: v.c, mq: v.mq, db: 1 };
      for (const k in U) { const n = s.n[k], u = U[k]; n.u += (u - n.u) * Math.min(1, dt * 6); const red = u > 1.001; n.bar.setAttribute('width', clamp(n.u, 0, 1) * n.bw); n.set({ o: on[k] ? 1 : 0.35 }); n.bg.set({ o: on[k] ? 1 : 0 }); const t = k === 'cache' && d.cut ? 'red' : !on[k] ? 'gray' : red ? 'red' : u > 0.8 ? 'yellow' : { app: 'blue', cache: 'yellow', mq: 'purple', db: 'green' }[k]; n.tone(t); n.bg.tone(t); n.sub(k === 'cache' && d.cut ? '挂了' : !on[k] ? '没有' : (red ? '超载 ' : '用掉 ') + Math.round(u * 100) + '%'); if (red && !n.red && !s.instant) n.shake(); n.red = red; }
      s.n.app.label('应用服务器 × ' + v.a); s.n.db.label(v.sh ? '数据库 × 4 组' : '数据库'); s.n.rp.label(v.rp ? '另有两台从库分担读' : ''); s.n.bk.label(v.mq && d.back > 500 ? '积压 ' + cnt(d.back) : '');
      const best = Object.keys(U).filter(k => on[k]).sort((a, b) => U[b] - U[a])[0], N = v.a + (v.c ? 1 : 0) + (v.mq ? 3 : 0) + shard * (v.rp ? 3 : 1);
      api.stat('ok', (ok * 100 >= 99.95 ? '100' : (ok * 100).toFixed(1)) + '%', ok > 0.999 ? 'green' : ok > 0.9 ? 'yellow' : 'red'); api.stat('rt', rt >= 100 ? '超过 0.1 秒' : Math.round(rt) + ' ms', rt >= 100 ? 'red' : 'blue'); api.stat('who', NAME[best], U[best] > 1.001 ? 'red' : 'yellow'); api.stat('n', N + ' 台');
      d.st = [ok, best, N, U[best]];
      if (!d.cut) {
        const sig = [Q, v.w, v.a, v.c, v.rp, v.mq, v.sh].join(); d.good = ok > 0.999 && sig === d.sig && !(v.mq && d.back > 500) ? (d.good || 0) + dt : 0; d.sig = sig;
        if (ok <= 0.999 && d.told && d.told !== sig) { d.told = ''; api.log('==又顶不住了==，最紧的是' + NAME[best] + '。'); }
        if (d.good > 1.2 && d.told !== sig && Q >= 20000 && v.w >= 10) { d.told = sig; const m = least(Q, W); api.log('**扛住了，用了 ' + N + ' 台。**' + (N > m ? '==最省的搭法只要 ' + m + ' 台==，看看哪个组件只用掉了一点点。' : '已经是最省的搭法了。' + (U[best] > 0.95 ? '不过' + NAME[best] + '跑满了，返回变慢，==真实系统要留余量==。' : '') + (v.c ? '再点「拔掉缓存 5 秒」，看看它的软肋。' : ''))); }
      }
      /* 小圆点 */
      d.e += dt * (4 + Math.log10(Q / 100) * 9);
      while (d.e > 1) {
        d.e--; const isW = Math.random() * 100 < v.w, n = s.group(90, 215, { layer: 'back' }); CS.S('circle', { r: 4.5, style: 'fill:var(--e)' }, n.el); n.tone(isW ? 'orange' : 'blue');
        const P = [[186, 215]], drop = Math.random() > pass; let bad = drop;
        if (!drop) { P.push([338, 215]); if (isW) { if (v.mq) P.push([486, 338], [636, 338], [772, 235]); else { P.push([772, 215]); bad = Math.random() > wOk; } } else if (v.c) { P.push([486, 92]); if (cOn && Math.random() < 0.95) P.push([600, 92]); else { if (!d.cut) P.push([636, 92]); P.push([772, 200]); bad = Math.random() > rOk; } } else { P.push([772, 215]); bad = Math.random() > rOk; } }
        d.D.push({ n, P, i: 0, bad });
      }
      for (let i = d.D.length - 1; i >= 0; i--) { const p = d.D[i], [x, y] = p.P[p.i] || [p.n.x, p.n.y]; if (p.dead) { p.n.set({ y: p.n.y + dt * 190, o: p.n.o - dt * 1.7 }); if (p.n.o <= 0) { p.n.remove(); d.D.splice(i, 1); } continue; } const dx = x - p.n.x, dy = y - p.n.y, l = Math.hypot(dx, dy), st = 430 * dt; if (l <= st) { p.n.set({ x, y }); if (++p.i >= p.P.length) { if (p.bad) { p.dead = 1; p.n.tone('red'); } else { p.n.remove(); d.D.splice(i, 1); } } } else p.n.set({ x: p.n.x + dx / l * st, y: p.n.y + dy / l * st }); }
    },
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-vote', {
    title: '小题练手：设计一个投票活动',
    rounds: [
      { q: '「我们要做一个投票活动，你来设计一下。」', opts: [
        { t: '「先确认几点：谁能投、每人几票、大概多少人同时投、票数要多实时？」', s: 2, big: '方向对了', r: '面试官回答：每人每天 3 票，约 100 万人参加，集中在晚上 8 点到 9 点，票数一分钟内刷新就行。==最后这句话省掉了一大半麻烦。==' },
        { t: '「我会用 Redis 加 Kafka 加分库分表，保证高并发高可用。」', s: 0, big: '答非所问', r: '面试官追问：「为什么要分库分表？」你还不知道有多少票，只能硬编。一上来就把自己放在了被动的位置。' },
        { t: '「需求挺清楚的，我先建两张表。」', s: 1, big: '做到一半返工', r: '画完才发现每人每天能投 3 票，不是 1 票，唯一索引要重来。先问一句只要十秒。' },
      ] },
      { q: '「100 万人，每人 3 票，都在晚上 8 点到 9 点。你估一下压力。」', opts: [
        { t: '300 万票 ÷ 3600 秒 ≈ 830 票/秒，再按 3～5 倍的尖峰，准备到 2500～4200 票/秒。', s: 2, big: '4200 票/秒', r: '刚开始那几分钟人最多，留出倍数是对的。这个量级，==一台数据库直接写会吃力，一台 Redis 很轻松==，方案自然就出来了。' },
        { t: '300 万票 ÷ 86400 秒 ≈ 35 票/秒，很轻松，数据库直接写。', s: 0, big: '20:00 系统挂了', r: '把一小时的量摊到了一整天。估算时最容易错的不是乘除，而是==没问清楚集中在什么时候==。' },
        { t: '按每秒 100 万准备，反正多准备总没错。', s: 1, big: '账单爆了', r: '不会挂，但机器多买了两百多倍。面试官会接着问：「老板问你为什么要这么多机器，怎么解释？」' },
      ] },
      { q: '「那用户点下投票，后面发生了什么？」', opts: [
        { t: 'Redis 里一步完成「查今天投了几次、加一」，再把这一票写进消息队列，写成功才告诉用户投票成功，数据库慢慢落。', s: 2, big: '每票 3 毫秒', r: '判断和加一必须是一步，否则同一个人连点三下会多投。消息写成功再回复，是为了==答应过用户的票都有据可查==。' },
        { t: '每来一票，就执行「更新选项表，票数加一」。', s: 1, big: '热门选项排长队', r: '同一个选项是同一行，所有人都在等这一行的锁。人少没问题，几千票每秒挤在一行上，响应时间会一路往上涨。' },
        { t: '每来一票就插入一条记录，展示时数一遍总数。', s: 0, big: '结果页打不开', r: '插入不慢，慢的是每次打开结果页都要数几百万行。读的人还比投的人多得多。' },
      ] },
      { q: '「Redis 突然挂了，票会不会丢？」', opts: [
        { t: '不会。每一票都有一条流水，Redis 里的数字只是算出来的结果，坏了就用流水重新数一遍。', s: 2, big: '重算 2 分钟', r: '分清==谁是依据、谁是结果==。流水是依据，票数是结果。结果随时可以丢，依据不行。' },
        { t: '不会，我开了持久化。', s: 0, big: '少了最后一秒的票', r: '默认的持久化策略是每秒存一次，断电会丢掉大约一秒的数据；主从切换时，还没同步过去的也会丢。' },
        { t: '每一票同时写 Redis 和数据库，两边都成功才算。', s: 1, big: '又慢又对不上', r: '写完一边、另一边失败时怎么办？两边还是会不一致，而且每一票都要等数据库，回到了原来的问题。' },
      ] },
      { q: '「你怎么知道最后公布的票数是对的？」', opts: [
        { t: '定时用流水重新数一遍，和页面上的数字比。差了就报警，以流水为准。公布前再核一次。', s: 2, big: '误差 0 票', r: '能说出==怎么发现自己错了==，比保证自己不会错更有说服力。这就是对账。' },
        { t: '上线前多测几遍，确保代码没有错。', s: 0, big: '第二天有人投诉', r: '测试能减少错误，但机器宕机、消息重复、人为误操作都不在测试范围里。' },
        { t: '看监控，接口没有报错就是对的。', s: 1, big: '没报错，但少了 200 票', r: '「成功率 100%」只说明程序没有抛异常。消费者漏处理几条消息，监控上一片绿。' },
      ] },
      { q: '「如果参加的人变成一亿呢？」', opts: [
        { t: '先看谁先顶不住：看结果的人最多，结果页放 CDN，几秒更新一次；写的那边，把热门选项的计数拆成很多份再相加。', s: 2, big: '只改了两处', r: '读和写分开想，每次只处理==最先到上限的那一处==。其余部分不用动，这就是好的演进。' },
        { t: '所有机器都加一百倍。', s: 1, big: '还是卡在一行', r: '应用服务器加机器有用，可热门选项的计数还是同一个键，都挤在同一台 Redis 上，加再多也分不开。' },
        { t: '推倒重来，重新设计一套。', s: 0, big: '活动已经结束了', r: '面试官想听的是现有方案怎么长大。全部推翻，说明前面没有想过下一步。' },
      ] },
    ],
    end: '注意每个稳妥回答背后都有一个数字，或者一条理由。',
  });
})();
