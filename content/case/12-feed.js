(() => {
  const CS = window.CS, { el, md } = CS;
  const wan = n => n >= 1e8 ? +(n / 1e8).toFixed(1) + ' 亿' : n >= 1e4 ? Math.round(n / 1e4).toLocaleString('en-US') + ' 万' : Math.round(n).toLocaleString('en-US');

  CS.chapter({
    id: 'case-feed', line: 'S', no: 12, freq: 3,
    name: '信息流：明星发了一条，三千万人要看到', short: '信息流', en: 'News Feed', kw: '微博 朋友圈 关注 粉丝 feed timeline 推模式 拉模式 写扩散 读扩散 推拉结合 收件箱 发件箱 大V 游标 分页 重复 深分页',
    ask: '「设计一个微博：我关注的人发了动态，一刷新就能看到。有的人有几千万粉丝。」',
    uses: ['cache', 'redis-core', 'mq', 'mysql-index', 'case-rank'],
    sum: '发的时候就送到每个人手里，还是看的时候再去收集？往下翻为什么总看到重复的？',
    lead: '只有两个办法：==发布时，写进每个粉丝的收件箱（推）==；或者==刷新时，去每个关注的人那里收集（拉）==。真正的答案是：两种都用，看粉丝有多少。',
    tldr: [
      '**推**（写扩散）：发一条，写进每个粉丝的收件箱。读一次就够，==怕粉丝太多==。',
      '**拉**（读扩散）：发一条只写一次，刷新时去每个人那里收集。==怕大家同时刷==。',
      '看的次数远远多于发的次数，所以普通人用推，==把工作放在发布的时候做==。',
      '**大 V 用拉**：只写自己的发件箱，粉丝刷新时再合并进来。',
      '收件箱只存==编号==，不存正文，最多留几百条；正文单独缓存。',
      '很久没来的人不推，等他回来，再用拉的方式重建一次。',
      '翻页用**游标**：「给我比这一条更早的 20 条」。用页码会看到重复的内容。',
      '删除、取消关注，不用去改几百万个收件箱，==显示的时候过滤掉就行==。',
    ],
    body: String.raw`
## 先算一算

假设每天 1 亿人来，每人刷新 10 次，关注 300 人；一天发布 1000 万条，每条平均 200 个粉丝。

> 高峰刷新：10 亿 ÷ 86400 × 5 ≈ 每秒 **6 万**次

> 如果每次都去 300 个人那里取：6 万 × 300 = 每秒 **1800 万**次读取

> 如果发布时就送好：1000 万 × 200 ÷ 86400 ≈ 每秒 **2.3 万**次写入

差了几百倍。所以默认选推。2013 年的 Twitter 也是这样：每秒 30 万次读，只有 6000 次写。

## 推、拉、结合

@demo case-fanout

| | 推 | 拉 | 结合 |
|---|---|---|---|
| 发一条 | 写进每个粉丝的收件箱 | 只写 1 次 | 普通人推，大 V 只写 1 次 |
| 刷一次 | ==只读 1 次== | 读几百个人的发件箱 | 读 1 次，加上几位大 V |
| 适合 | 朋友圈：好友数量有上限 | 用户少，或者关注的人少 | 微博这类 |

微信朋友圈用的就是推。团队解释过原因：去两百个好友那里读，有一个失败就不完整；而==写失败了可以慢慢重试，直到成功==。

## 大 V 为什么一定要单独处理？

不只是慢。推送的机器是大家共用的，一位明星的三千万次投递，会把普通人的动态也堵在后面：

@demo case-fanq

:::deep 真实世界里有多慢？
2013 年 Twitter 公开的数字：一百万粉丝，一般 3.5 秒送完；而 Lady Gaga 有 3100 万粉丝，==最慢要 5 分钟==。
于是出现了怪事：有人先看到了别人的回复，过几分钟才看到原文。后来他们把这类用户改成读的时候再合并，省下了百分之几十的计算资源。
:::

### 大 V 的门槛怎么定？

不是一个固定的数字，看三件事：粉丝数、发得多不多、粉丝有多少是活跃的。可以先定一万，==看投递队列的长度再调整==。

读的时候会不会把大 V 的发件箱打垮？几千万人读的是==同一份数据==，每台应用机器在内存里放一份，几秒更新一次，根本到不了 Redis。

## 收件箱里存什么？

- 只存==动态的编号==，不存正文。正文几百字节，一条动态一份，单独缓存。
- 最多存几百条。Twitter 是 800 条。翻得更早的人极少，再用拉的方式去查。
- 30 天没来的人，收件箱直接删掉，以后也不推。他回来时，现场拉一次，重建。

算一下：1 亿个活跃用户 × 800 条 × 8 字节 ≈ **640 GB**，几十台机器就放下了。如果存正文，要乘以几十倍。

## 往下翻：别用页码

信息流的最上面一直在长。你看完第一页的这段时间，有人发了新的，==所有内容都往下挪了一格==。动手试试：

@demo case-cursor

~~~sql 用上一页最后一条的编号，接着往下找
SELECT id FROM inbox
WHERE user_id = ? AND id < 88231   -- 上一页的最后一条
ORDER BY id DESC LIMIT 20;
~~~

还有一个好处：不管翻到多深，都只读 20 行，见[深分页](#mysql-index)。

:::warn 三个细节
- **删除一条动态**：只标记正文已删除。显示时发现它没了就跳过，不用去改几百万个收件箱。
- **取消关注**：显示时检查一下还有没有关注，立刻生效；收件箱里的旧编号慢慢清理。
- **新关注一个人**：把他最近的几十条合并进收件箱，否则页面上看不到他过去发的内容。
:::

## 模拟面试

@demo case-feed-quest

:::say 两分钟版本
「读远多于写，所以默认用推：发布时发一条消息，后台把动态编号写进每个粉丝的收件箱，刷新时只读自己的收件箱。
粉丝超过一定数量的大 V 不推，只写自己的发件箱；粉丝刷新时，把收件箱和关注的几位大 V 的发件箱==按时间合并==，大 V 的数据在本机缓存。
收件箱放在 Redis，只存编号，最多 800 条。30 天没来的人不推，回来时重建。
往下翻用游标，不用页码，不会重复，也不会越翻越慢。
删除和取消关注，在显示时过滤。
这样写入不会被大 V 拖垮，读取也只有几次。」
:::
`,
    myths: [
      { s: '推模式只要机器足够多，粉丝再多也没有问题。', v: false, w: '机器是够的，浪费也很惊人：三千万次写入，可能大部分粉丝今天根本不会来看。而且在送完之前，不同的人看到的内容不一样，会先看到回复，后看到原文。' },
      { s: '微信朋友圈适合用推，是因为好友数量有上限。', v: true, w: '好友再多也就几千上万个，一次发布最多写这么多次。写失败了可以重试，读的时候只读自己的时间线，又快又稳。' },
      { s: '用户删除动态之后，必须把它从所有粉丝的收件箱里删掉。', v: false, w: '收件箱里只是一个编号。显示时要去查正文，发现已经删除就跳过。一次删除不需要几百万次写入。' },
      { s: '往下翻页时看到重复的内容，是因为数据库里存了两份。', v: false, w: '只存了一份。是因为翻页期间有新内容插到最前面，所有内容往后挪了，第二页的开头就是第一页的末尾。改用游标就好了。' },
    ],
    qa: [
      { lv: 3, q: '设计一个信息流，推和拉怎么选？', a: '看粉丝数和读写比例：\n\n- **推**：发布时写进粉丝的收件箱，读只要一次。读远多于写时最划算\n- **拉**：发布只写一次，读的时候合并。粉丝特别多时用它\n- **结合**：普通人推，大 V 拉，刷新时把两部分按时间合并', f: [
        { q: '刷新时具体怎么合并？', a: '从自己的收件箱取 20 条编号，再从每位关注的大 V 那里取最新的 20 条，==都是按时间排好的，做一次多路归并==，取最前面的 20 条，最后成批取回正文。大 V 一般只关注了几位到几十位，很快。' },
        { q: '一个人从普通人变成了大 V，怎么切换？', a: '从某一条开始不再推，只写发件箱。旧的动态已经在粉丝的收件箱里，不用动。合并时==同一个编号可能出现两次，去一下重==就行。反过来也一样。' },
      ] },
      { lv: 3, q: '大 V 发一条动态，后台要写几千万次，怎么优化？', a: '1. ==能不写就不写==：大 V 改成读的时候合并\n2. 只推给最近活跃的粉丝，常常能少掉一大半\n3. 拆成小块，多台机器一起写；和普通人的投递分开排队\n4. 先推给现在正在线的人，其他人慢慢来', f: [
        { q: '投递到一半，程序崩溃了怎么办？', a: '把粉丝列表切成每 1000 人一块，每一块是[消息队列](#mq)里的一条消息，处理完才确认。崩溃后重新处理这一块，==同一个编号写两次结果不变==（用有序集合，天然去重）。' },
      ] },
      { lv: 2, q: '收件箱存什么？存多少？', a: '- 只存动态编号，每条 8 字节，按时间排序\n- 每人最多几百条，超出的删掉\n- 正文、点赞数、作者头像都单独缓存，显示时成批取回\n\n这样改一次正文，所有人看到的都是新的。', f: [
        { q: '用户一直往下翻，翻过了 800 条怎么办？', a: '这样的人极少。收件箱用完以后，改成拉：==按关注列表去数据库里查更早的==，慢一点可以接受。' },
        { q: 'Redis 里的收件箱丢了呢？', a: '它只是一份加工过的结果，不是原始数据。用关注列表加上每个人的发件箱，就能==重新算出来==。平时留一份副本，避免大家同时重建。' },
      ] },
      { lv: 2, q: '为什么翻页会看到重复的内容？怎么解决？', a: '用页码时，「第二页」的意思是「跳过前 20 条」。这期间前面多了 3 条新的，跳过的就变成了 3 条新的加 17 条旧的，==第二页开头 3 条是你看过的==。\n\n改成游标：带上最后一条的编号，只要比它更早的。', f: [
        { q: '按热度排序的列表，分数一直在变，游标还能用吗？', a: '直接用不行，因为位置随时在变。常见做法是==第一次打开时，把前几百个编号存成一份快照==，这次浏览都从快照里翻，几分钟后过期。' },
        { q: '两条动态时间完全相同，会不会漏掉一条？', a: '只用时间当游标就会漏。要用唯一的编号，或者「时间加编号」一起比较。雪花算法生成的编号==大致按时间递增，又不会重复==，正好合适。' },
      ] },
      { lv: 2, q: '用户取消关注以后，还能看到那个人的旧动态，怎么办？', a: '显示之前，拿当前的关注列表过滤一遍，马上生效。收件箱里残留的编号，可以在后台慢慢删，也可以不管，几天后自然被挤出去。\n\n拉黑、设为仅自己可见也是同样的道理：==权限在显示的时候检查==，不能只靠投递的时候。' },
      { lv: 1, q: '「推荐」页和「关注」页的做法有什么不同？', a: '「关注」页的内容是确定的，难点在分发。\n\n「推荐」页的内容要现算：先从几亿条里快速挑出几千条可能喜欢的（召回），再用模型打分（排序），最后打散同类、过滤看过的。它==不需要收件箱，但要记住每个人看过什么==，常用布隆过滤器。' },
    ],
    refs: [
      ['High Scalability：Twitter 时间线的架构（2013）', 'https://highscalability.com/the-architecture-twitter-uses-to-deal-with-150m-active-users/'],
      ['微信朋友圈技术之道：为什么选择写扩散', 'https://www.woshipm.com/pd/249869.html'],
      ['Redis：有序集合', 'https://redis.io/docs/latest/develop/data-types/sorted-sets/'],
      ['MySQL 手册：LIMIT 的优化', 'https://dev.mysql.com/doc/refman/8.4/en/limit-optimization.html'],
    ],
  });

  /* ---------- 推、拉、结合 ---------- */
  CS.demo('case-fanout', {
    title: '同一条动态，三种送法', size: [980, 392], minW: 700,
    options: [{ key: 'm', label: '送法', choices: [['push', '推'], ['pull', '拉'], ['mix', '结合']] }],
    intro: '小蓝有 200 个粉丝，明星有 3000 万个。小绿同时关注了这两个人。',
    setup(s, o) {
      s.n.a = s.host(66, 66, 'user', { label: '小蓝', sub: '200 个粉丝', tone: 'blue' }); s.n.v = s.host(66, 266, 'user', { label: '明星', sub: '3000 万粉丝', tone: 'purple' }); const pull = o.m === 'pull';
      s.n.oa = s.box(270, 66, 168, 58, { label: '小蓝的发件箱', sub: '空的', tone: 'gray', size: 15 }); s.n.ov = s.box(270, 266, 168, 58, { label: '明星的发件箱', sub: '空的', tone: 'gray', size: 15 });
      if (pull) { s.n.ox = s.box(270, 166, 168, 58, { label: '另外 298 个人', sub: '各有一个发件箱', tone: 'gray', size: 15 }); s.n.mg = s.box(590, 166, 176, 62, { label: '合并，排序', sub: '每次刷新都要做', tone: 'gray', size: 15 }); }
      else { const third = o.m === 'mix' ? '一个月没来的粉丝' : '最后一个粉丝'; s.n.i1 = s.box(590, 66, 190, 58, { label: '小绿的收件箱', sub: '空的', tone: 'gray', size: 15 }); s.n.i2 = s.box(590, 166, 190, 58, { label: '其他粉丝的收件箱', sub: '空的', tone: 'gray', size: 15 }); s.n.i3 = s.box(590, 266, 190, 58, { label: third, sub: '空的', tone: 'gray', size: 15 }); }
      s.n.p = s.host(890, o.m === 'push' ? 66 : 166, 'phone', { label: '小绿', sub: '还没刷新', tone: 'green' }); s.n.w = s.box(290, 360, 340, 40, { label: '写了 0 次', tone: 'orange', size: 15.5 }); s.n.r = s.box(690, 360, 340, 40, { label: '读了 0 次', tone: 'green', size: 15.5 });
      s.put = (n, t, tone) => n.sub(t).tone(tone);
    },
    steps: o => ({
      push: [
        { t: '小蓝发一条 A，送到每个粉丝手里', d: '200 个粉丝，就写 200 个收件箱。放在后台做，==小蓝点完发布马上就能走==。', async run(s) { s.put(s.n.oa, 'A', 'blue'); await Promise.all([s.arrow(s.n.oa, s.n.i1, { tone: 'blue' }), s.arrow(s.n.oa, s.n.i2, { tone: 'blue' }), s.arrow(s.n.oa, s.n.i3, { tone: 'blue' })]); s.put(s.n.i1, 'A', 'blue'); s.put(s.n.i2, 'A', 'blue'); s.put(s.n.i3, 'A', 'blue'); s.n.w.label('写了 200 次'); } },
        { t: '小绿刷新，只看自己的收件箱', d: '不管关注了多少人，==都只读这一个地方==。所以打开得特别快。', async run(s) { await s.arrow(s.n.i1, s.n.p, { tone: 'green' }); s.n.p.sub('看到 A'); s.n.r.label('读了 1 次'); } },
        { t: '明星也发了一条 S', d: '要写 3000 万个收件箱。每秒写 100 万个，也要 30 秒。==小绿已经看到了，最后一个粉丝还在等==。', async run(s) { s.put(s.n.ov, 'S', 'purple'); await s.arrow(s.n.ov, s.n.i1, { tone: 'purple' }); s.put(s.n.i1, 'S，A', 'purple'); s.n.p.sub('看到 S，A'); await s.arrow(s.n.ov, s.n.i2, { tone: 'purple' }); s.put(s.n.i2, '一部分有 S 了', 'yellow'); s.put(s.n.i3, 'A，还没收到 S', 'red'); s.n.w.label('写了 3000 万次').tone('red'); if (!s.instant) await s.n.w.shake(); } },
      ],
      pull: [
        { t: '两个人各发一条，都只写一次', d: '写进自己的发件箱就结束了，==有多少粉丝都一样==。', async run(s) { await Promise.all([s.arrow(s.n.a, s.n.oa, { tone: 'blue' }), s.arrow(s.n.v, s.n.ov, { tone: 'purple' })]); s.put(s.n.oa, 'A', 'blue'); s.put(s.n.ov, 'S', 'purple'); s.n.w.label('写了 2 次'); } },
        { t: '小绿刷新，要去 300 个人那里收集', d: '每个人取最新的几条，合在一起按时间排好，再取前 20 条。', async run(s) { await Promise.all([s.arrow(s.n.oa, s.n.mg, { tone: 'green', dash: true }), s.arrow(s.n.ox, s.n.mg, { tone: 'green', dash: true }), s.arrow(s.n.ov, s.n.mg, { tone: 'green', dash: true })]); s.n.mg.tone('green'); await s.arrow(s.n.mg, s.n.p, { tone: 'green' }); s.n.p.sub('看到 S，A'); s.n.r.label('读了 300 次'); } },
        { t: '晚高峰，每秒 6 万人在刷新', d: '6 万 × 300 = 每秒 1800 万次读取。而且==只要有一个人的数据没取到，结果就不完整==。', async run(s) { ['oa', 'ox', 'ov'].forEach(k => s.n[k].tone('red')); s.n.mg.sub('每秒 1800 万次读取').tone('red'); s.n.r.label('每秒读 1800 万次').tone('red'); if (!s.instant) await s.n.r.shake(); } },
      ],
      mix: [
        { t: '普通人发，照样推', d: '小蓝的 200 个粉丝，一个月没来的那些先不送。', async run(s) { s.put(s.n.oa, 'A', 'blue'); s.n.i3.tone('gray').sub('先不送'); await Promise.all([s.arrow(s.n.oa, s.n.i1, { tone: 'blue' }), s.arrow(s.n.oa, s.n.i2, { tone: 'blue' })]); s.put(s.n.i1, 'A', 'blue'); s.put(s.n.i2, 'A', 'blue'); s.n.w.label('写了不到 200 次'); } },
        { t: '明星发，只写自己的发件箱', d: '3000 万次写入，变成了 1 次。', async run(s) { await s.arrow(s.n.v, s.n.ov, { tone: 'purple' }); s.put(s.n.ov, 'S', 'purple'); s.n.w.label('又写了 1 次'); } },
        { t: '小绿刷新，两边合起来', d: '自己的收件箱读一次，再看看关注的几位大 V。几千万人读的都是==同一份 S==，放在每台机器的内存里就行。', async run(s) { await Promise.all([s.arrow(s.n.i1, s.n.p, { tone: 'green' }), s.arrow(s.n.ov, s.n.p, { tone: 'purple', dash: true })]); s.n.p.sub('看到 S，A'); s.n.r.label('读了 1 次，加上几位大 V'); } },
        { t: '一个月没来的人，今天回来了', d: '收件箱是空的，就现场拉一次，把它重建出来，以后再正常推。==为少数人慢一次，省下平时大量没人看的写入==。', async run(s) { await s.arrow(s.n.oa, s.n.i3, { tone: 'yellow', dash: true }); s.put(s.n.i3, '重建：A', 'yellow'); s.n.r.label('重建一次，读了 300 次').tone('yellow'); } },
      ],
    }[o.m]),
  });

  /* ---------- 投递排队 ---------- */
  CS.demo('case-fanq', {
    type: 'sim', title: '明星发了一条，谁在后面等', size: [980, 262], minW: 660, auto: true, intro: '后台每秒能写 100 万个收件箱。蓝色是普通人的动态，每秒 2000 条，每条 200 个粉丝；紫色是明星的一条，3000 万个粉丝。',
    stats: [{ key: 'w', label: '普通人的动态要等', tone: 'red' }, { key: 'p', label: '明星这条送到了', tone: 'purple' }, { key: 'n', label: '明星这条要写', tone: 'orange' }, { key: 't', label: '明星这条全部送完', tone: 'yellow' }],
    controls: [{ type: 'button', label: '明星发一条', tone: 'purple', act: (s, v, api) => s.star(api) }, { type: 'seg', key: 'm', label: '怎么送', choices: [['one', '排成一队'], ['two', '分两队'], ['pull', '大 V 不推']], value: 'one', reset: true }, { type: 'toggle', key: 'act', label: '只送给最近来过的人（三成）', value: false, reset: true }],
    init(s, v, api) {
      const d = (s.d = { Q: [], S: 0, tot: 0, T: 0, t0: 0, done: 0, t: 0, fired: false }), two = v.m === 'two', y = two ? 74 : 104; s.y = y; s.n.wk = s.box(880, 104, 150, two ? 132 : 72, { label: '投递程序', sub: '每秒 100 万次', tone: 'orange', size: 16 }); s.line(30, y, 800, y, { tone: 'gray', dash: true, lw: 1.3, layer: 'back' }); if (two) { s.line(30, 146, 800, 146, { tone: 'gray', dash: true, lw: 1.3, layer: 'back' }); s.text(30, 42, '普通人的队，优先', { size: 13.5, cls: 'mut', anchor: 'start' }); s.text(30, 186, '大 V 的队，有空就送', { size: 13.5, cls: 'mut', anchor: 'start' }); }
      else s.text(30, 58, '等着投递', { size: 13.5, cls: 'mut', anchor: 'start' }); s.g = s.group(0, 0); s.n.cap = s.text(490, 228, '', { size: 15.5, weight: 650 }); s.n.box = s.text(490, 176, '', { size: 15, weight: 650, tone: 'purple' });
      s.star = api => { if (d.S > 0) { api.log('上一条还没有送完，再等等。'); return; } d.fired = true; const n = v.act ? 9e6 : 3e7; d.done = 0; d.T = 0; if (v.m === 'pull') { d.tot = 1; d.T = 1; s.n.box.label('明星的发件箱里多了 1 条，粉丝刷新时自己来取'); api.log('只写了 **1 次**。普通人的动态完全不受影响，粉丝刷新时，从本机缓存里合并进来。'); return; } d.tot = d.S = n; d.t0 = d.t; if (v.m === 'one') d.Q.push({ k: 's', n }); api.log('明星发了一条，要写 **' + wan(n) + '** 个收件箱。' + (v.m === 'one' ? '==它后面的普通动态，全都要等它送完==。' : '普通人的队优先，它只用剩下的力气。')); };
    },
    tick(s, dt, v, api) {
      const d = s.d, k = dt * 4, IN = v.act ? 1.2e5 : 4e5; d.t += k; if (!d.fired && d.t > 5) s.star(api); let c = 1e6 * k; const L = d.Q[d.Q.length - 1]; if (L && L.k === 'n') L.n += IN * k; else d.Q.push({ k: 'n', n: IN * k });
      while (c > 0 && d.Q.length) { const q = d.Q[0], u = Math.min(c, q.n); q.n -= u; c -= u; if (q.k === 's') d.S -= u; if (q.n <= 1e-6) d.Q.shift(); else break; } if (v.m === 'two' && d.S > 0) { const u = Math.min(c, d.S); d.S -= u; }
      if (d.tot > 1 && d.S <= 1 && !d.T) { d.S = 0; d.T = d.t - d.t0; api.log('明星这条送完了，用了 **' + d.T.toFixed(0) + ' 秒**。' + (v.m === 'one' ? '这段时间里，普通人的动态最多晚了 ' + d.mx.toFixed(0) + ' 秒。' : '普通人的动态一直没有受影响，代价是明星这条送得更慢。')); }
      const px = 1 / 5.2e4, all = d.Q.reduce((a, q) => a + q.n, 0), wait = all / 1e6; d.mx = d.tot && d.S > 0 ? Math.max(d.mx || 0, wait) : d.tot ? d.mx : 0; s.g.el.replaceChildren(); const bar = (x, w, y, t) => { const r = CS.S('rect', { x: x - w, y: y - 24, width: Math.max(0, w - 1.5), height: 48, rx: 4 }, s.g.el); r.style.fill = 'var(--' + t + '-e)'; };
      let x = 800; d.Q.forEach(q => { const w = Math.max(q.k === 'n' ? 5 : 0, q.n * px); if (x - w > 24) bar(x, w, s.y, q.k === 'n' ? 'blue' : 'purple'); x -= w; }); if (v.m === 'two' && d.S > 0) bar(800, d.S * px, 146, 'purple');
      if (wait < 0.5) for (let i = 0; i < 8; i++) { const w = CS.S('rect', { x: 30 + ((i * 97 + d.t * 70) % 762), y: s.y - 7, width: 14, height: 14, rx: 3 }, s.g.el); w.style.fill = 'var(--blue-e)'; }
      s.n.cap.label(v.m === 'pull' ? '队伍里只有普通人的动态，随到随送' : wait > 3 ? '普通人刚发的动态，排在 ' + wan(all) + ' 次写入的后面' : d.S > 0 ? '普通人的动态先送，明星的慢慢送' : '一切正常，随到随送').tone(wait > 3 ? 'red' : 'green');
      api.stat('w', wait < 1 ? '不到 1 秒' : wait.toFixed(0) + ' 秒', wait > 3 ? 'red' : 'green'); api.stat('p', !d.tot ? '还没发' : d.tot === 1 ? '不用送' : Math.floor((1 - d.S / d.tot) * 100) + '%'); api.stat('n', !d.tot ? '还没发' : wan(d.tot) + ' 次', d.tot > 1 ? 'orange' : 'green'); api.stat('t', !d.tot ? '还没发' : d.tot === 1 ? '马上' : d.T ? '用了 ' + d.T.toFixed(0) + ' 秒' : '已经 ' + (d.t - d.t0).toFixed(0) + ' 秒');
    },
  });

  /* ---------- 页码与游标 ---------- */
  CS.demo('case-cursor', {
    type: 'widget', title: '往下翻，为什么会重复', intro: '每页 5 条，编号越大越新。先翻一页，再让别人发几条新的，然后继续往下翻，==比较两种写法==。',
    mount(root) {
      let P, A, B, off, cur, top; const row = el('div.w-row'), two = el('div.w-two'), out = el('div.w-out');
      const chip = (id, dup) => el('span', { class: dup ? 't-red' : 't-blue', style: { font: '600 14.5px var(--mono)', padding: '4px 10px', borderRadius: '6px', border: '1px solid var(--e)', background: 'var(--f)', color: 'var(--x)' } }, '#' + id + (dup ? ' 看过了' : ''));
      const draw = msg => {
        const seen = new Set(), va = A.map(id => { const dup = seen.has(id); seen.add(id); return chip(id, dup); }), da = A.length - seen.size, lowA = Math.min(...A), missA = P.filter(i => i >= lowA && i <= Math.max(...A.slice(0, 5)) && !seen.has(i)), sb = new Set(B), col = (h, code, list, foot, ok) => el('div', null, el('h4', null, h), el('code', { style: { display: 'block', fontSize: '13px', color: 'var(--ink2)', marginBottom: '10px', overflowWrap: 'anywhere' } }, code), el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '7px', minHeight: '76px', alignContent: 'flex-start' } }, ...list), el('p', { class: ok ? 't-green' : 't-red', style: { margin: '10px 0 0', color: 'var(--x)', fontWeight: 600, fontSize: '15px' } }, foot));
        two.replaceChildren(col('用页码', 'LIMIT 5 OFFSET ' + off, va, da || missA.length ? (da ? '重复看到 ' + da + ' 条' : '') + (da && missA.length ? '，' : '') + (missA.length ? '漏掉了 ' + missA.map(i => '#' + i).join('、') : '') : '目前没有问题', !da && !missA.length), col('用游标', 'WHERE id < ' + cur + ' LIMIT 5', B.map(id => chip(id)), sb.size === B.length ? '没有重复，也没有漏掉' + (P[0] > top ? '；顶上提示「有 ' + P.filter(i => i > top).length + ' 条新动态」' : '') : '重复了', true)); if (msg) out.innerHTML = md(msg);
      };
      const miss = () => { const s = new Set(A), lo = Math.min(...A), hi = Math.max(...A.slice(0, 5)); return P.filter(i => i >= lo && i <= hi && !s.has(i)).length; };
      const next = msg => { const m0 = A.length ? miss() : 0, a = P.slice(off, off + 5); A.push(...a); off += 5; const b = P.filter(i => i < cur).slice(0, 5); B.push(...b); if (b.length) cur = b[b.length - 1]; draw(msg || (a.some((x, i) => A.indexOf(x) < A.length - a.length + i) ? '用页码「跳过前 ' + (off - 5) + ' 条」时，==前面已经多了几条新的，所以又看到了旧的==。用游标只要比最后一条更早的，不受影响。' : miss() > m0 ? '用页码还是「跳过前 ' + (off - 5) + ' 条」，可是==前面少了几条，于是多跳过了几条没看过的==。用户永远不会知道自己漏看了。' : '两边都往下翻了一页。')); }, start = () => { P = Array.from({ length: 60 }, (_, i) => 120 - i); A = []; B = []; off = 0; cur = 1e9; top = 120; next('先看到了第一页，两边一样。现在让别人发几条新的，再往下翻。'); };
      const btn = (t, f, tone) => el('button', { class: 'c-btn' + (tone ? ' t-' + tone : ''), type: 'button', onclick: f }, t); row.append(btn('往下翻一页', () => next(), 'blue'), btn('有人发了 2 条新的', () => { const m = P[0]; P.unshift(m + 2, m + 1); draw('最上面多了 #' + (m + 2) + ' 和 #' + (m + 1) + '，==后面所有内容都往下挪了 2 格==。再点「往下翻一页」看看。'); }), btn('有人删掉了一条', () => { const id = A.find(i => P.includes(i)); if (id == null) return; P.splice(P.indexOf(id), 1); draw('#' + id + ' 被删掉了，==后面所有内容都往上挪了 1 格==。再往下翻，看用页码会漏掉哪一条。'); }), btn('重新开始', start));
      root.append(row, two, out); start();
    },
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-feed-quest', {
    title: '让三千万人同时刷到同一条动态',
    rounds: [
      { q: '「打开首页要 2 秒。现在每次刷新，都去查关注的 300 个人，再合并排序。」', opts: [
        { t: '改成推：发布时把编号写进每个粉丝的收件箱，刷新只读自己的收件箱。', s: 2, big: '2 秒变成 20 毫秒', r: '看的次数比发的次数多几十倍，==把工作挪到发布的时候做==，最划算。' },
        { t: '把每个人的首页结果缓存 30 秒。', s: 1, big: '第二次快了，第一次还是 2 秒', r: '缓解了一部分。但多数人隔很久才来一次，每次都碰不上缓存。' },
        { t: '给动态表加索引。', s: 0, big: '还是 2 秒', r: '本来就有索引。慢的原因是要合并 300 份数据，不是找不到。' },
      ] },
      { q: '「一位明星有 3000 万粉丝，发一条要送好几分钟，把普通人的动态也堵住了。」', opts: [
        { t: '大 V 不推，只写自己的发件箱；粉丝刷新时合并进来，数据放在本机缓存。', s: 2, big: '3000 万次写入变成 1 次', r: '==大家读的是同一条内容，缓存最擅长这个==。' },
        { t: '大 V 的投递单独排队，拆成小块慢慢送。', s: 1, big: '普通人不堵了，明星还是慢', r: '解决了一半。最后一批粉丝要很久才能看到，回复可能比原文先到。' },
        { t: '多开几百个投递线程。', s: 0, big: 'Redis 被写满了', r: '瓶颈转移到了收件箱所在的 Redis，正常的刷新也跟着变慢。' },
      ] },
      { q: '「收件箱占了几 TB 内存，还在涨。」', opts: [
        { t: '只存编号，每人最多 800 条；30 天没来的人删掉收件箱，回来时重建。', s: 2, big: '640 GB，不再增长', r: '==内存只留给真正会来看的人==。收件箱是算出来的，丢了也不怕。' },
        { t: '只保留最近 7 天的动态。', s: 1, big: '少了一半', r: '有用，但关注很多人的用户仍然很大，注册后再也没来的人也还占着位置。' },
        { t: '把正文也放进收件箱，省得再查一次。', s: 0, big: '翻了几十倍', r: '同一条正文复制了几百份；作者改一个字，要去改几百个地方。' },
      ] },
      { q: '「用户说，往下翻的时候总是看到刚才看过的内容。」', opts: [
        { t: '改用游标：带上最后一条的编号，只取比它更早的 20 条。', s: 2, big: '0 条重复', r: '==不管前面新增了多少，都从上次停下的地方继续==，翻得再深也一样快。' },
        { t: '在手机上记住看过的编号，重复的不显示。', s: 1, big: '不重复了，一页只剩 14 条', r: '遮住了现象。每页数量忽多忽少，有内容被删掉时，还会漏看。' },
        { t: '每次翻页都从第一页重新加载。', s: 0, big: '越翻越慢', r: '翻到第 50 页时要加载一千条，用户的位置也会跳来跳去。' },
      ] },
      { q: '「作者删掉了一条动态，可是几十万粉丝的收件箱里还有它。」', opts: [
        { t: '只把正文标记为已删除，显示时查不到正文，就跳过这一条。', s: 2, big: '1 次写入，立刻生效', r: '==收件箱只是一份目录==，内容以正文为准。取消关注、拉黑也用同样的办法。' },
        { t: '再发一轮消息，去每个收件箱里删除。', s: 1, big: '几分钟后干净了', r: '最终结果是对的，但代价和重新发布一次一样大，这几分钟里还能看到。' },
        { t: '在页面上写明，删除后最多 24 小时生效。', s: 0, big: '投诉变多了', r: '用户点删除，往往是因为发错了，一分钟都等不了。' },
      ] },
    ],
    end: '普通人推，大 V 拉；收件箱只放编号；翻页记住位置，不记住页码。',
  });
})();
