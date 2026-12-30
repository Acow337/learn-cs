(() => {
  const CS = window.CS, { el, md, clamp } = CS;
  const fmt = n => Math.round(n).toLocaleString('en-US');

  CS.chapter({
    id: 'case-rank', line: 'S', no: 11, freq: 3,
    name: '排行榜与点赞：一亿个人，谁排第几', short: '排行榜与点赞', en: 'Leaderboard & Likes', kw: '排行榜 Top100 名次 ZSet ZADD ZREVRANK ZCOUNT 同分 时间戳 2^53 分段计数 周榜 点赞 计数 合并写 热点行 取消点赞 防刷',
    ask: '「一亿玩家的游戏，要实时显示前 100 名，还要告诉每个人自己排第几。怎么设计？」',
    uses: ['redis-core', 'cache', 'case-stock', 'mysql-index', 'mq'],
    sum: '同分时先到的排前面，数字会不会存不下？一亿人的名次，用几十个计数就能估出来。',
    lead: '前 100 名很容易，一个 Redis 的 ZSet 就够了。难的是后半句：==剩下 99,999,900 个人，也想知道自己排第几==。',
    tldr: [
      '前 N 名用 Redis 的 **ZSet**：改分数、取前 100、查名次，都是 O(log n)。',
      '只保留最高分：{ZADD key GT 分数 用户}，新分数更高才会更新。',
      '同分先到的在前：把==分数放在高位，剩余时间放在低位==，拼成一个数。',
      '分数是双精度浮点数，==超过 2⁵³ 就不精确了==，拼之前先数一数位数。',
      '一亿人放进一个 ZSet，约 10 GB，是个大 key。要么按用户拆开，要么只留前一万名。',
      '其他人的名次==按分数段估算==：比我高的各段人数加起来，再在自己这段里按比例算。',
      '点赞要分开存两样东西：**谁点过**（明细，唯一索引），**一共几个**（计数，可以晚一点）。',
      '热门内容的计数==先在 Redis 里累加，每隔几秒合并成一次写入==。',
    ],
    body: String.raw`
## 先问清楚

- 每个人都要精确名次吗？第 53,218,907 名，差几百名有人在意吗？
- 分数只取最高，还是一直累加？同分怎么排？
- 多久刷新一次？有没有日榜、周榜、好友榜？

==第一个问题最值钱==。只要对方说「后面的大概就行」，方案就便宜了一百倍。

## 前 100 名：一个 ZSet

~~~redis 四条命令就够了
ZADD rank GT 5230 u1001        # 新分数更高才更新
ZREVRANGE rank 0 99 WITHSCORES # 前 100 名
ZREVRANK rank u1001            # 我排第几（从 0 开始数）
ZCOUNT rank (5230 +inf         # 比 5230 分高的有几个人
~~~

它为什么快，见[跳表](#redis-core)。前 100 名大家看到的都一样，还可以在应用里再[缓存](#cache) 1 秒，热门时段也不怕。

## 同分怎么办？

ZSet 遇到同样的分数，按名字的字节顺序排，对玩家来说毫无道理。通常希望==先达到的排前面==。

办法是把两个数拼成一个：分数放在高位，低位放「离活动结束还剩多久」。越早达到，剩得越多，数就越大。但是位数有限：

@demo case-score

拼好以后，{GT} 仍然好用：同样的分数，后来的数更小，不会覆盖掉第一次达到的时间。

## 每个人的名次：三种办法

| 办法 | 准不准 | 代价 |
|---|---|---|
| 一亿人放进一个 ZSet | 精确 | 每人约 100 字节，共约 10 GB；所有写入都压在一个分片上 |
| 按用户拆成 16 个 ZSet | ==精确==：把 16 份里「比我高的人数」加起来 | 还是 10 GB，每次要查 16 份 |
| 前一万名用 ZSet，其他人按分数段估算 | 前面精确，后面差一点 | ==几 MB 就够== |

第三种怎么估？把分数切成很多段，每段只记一个人数。拖动你的分数，看看估得准不准：

@demo case-segment

有人从 320 分涨到 410 分，就把旧的一段减一，新的一段加一。段切得越细越准，几百段已经足够。

## 日榜、周榜、最近七天

@demo case-week

记住一句话：==能按天分开存的，就不要只存总数==。合起来很容易，再拆开就不可能了。

## 点赞：另一种「数数」

点赞要回答两个不同的问题，要分开存：

| 问题 | 怎么存 | 要求 |
|---|---|---|
| 这个人点过吗？ | 明细表，(用户, 内容) 建唯一索引 | ==不能错==，不能重复点 |
| 一共有几个赞？ | Redis 里的一个数字，定期写回数据库 | 可以晚几秒，差几个没关系 |

一条热门内容，每秒几千个赞，全都在改数据库的同一行。看看合并写入的效果：

@demo case-like

:::warn 三个容易出错的地方
- **重复点击**：先写明细，==明细真的新增了一行，计数才加一==。
- **取消点赞**：同理，真的删掉了一行才减一。否则狂点几下，计数会变成负数。
- **计数慢慢对不上**：每天夜里用明细重新数一遍，以明细为准。
:::

### 打开一页，20 条内容

要查 20 个计数，加上 20 个「我点过没有」。一条条查就是 40 次来回，所以要成批地查：{MGET} 一次取回 20 个计数；「我点过没有」用一条 {WHERE user_id = ? AND post_id IN (…)} 就能查完，正好用上[唯一索引](#mysql-index)。

## 防作弊

- 分数==由服务器计算或验证==，不要相信手机直接报上来的分数。
- 涨得不正常的先放进待审核名单，不上榜。发奖之前再复查一遍。
- 榜单定时存一份快照。结算时用快照，==不要用一直在变的实时榜==。

## 模拟面试

@demo case-rank-quest

:::say 两分钟版本
「我先确认：是不是每个人都要精确名次。如果后面的可以估算，会省很多。
前一万名放在 Redis 的 ZSet 里，更新和查询都是对数级。同分按先后，我把分数放高位、剩余时间放低位，拼成一个数，总共不超过 53 位。
其他人按分数段计数：把比他高的各段人数加起来，段内按比例估，误差很小。
每个人的最高分写进数据库，Redis 丢了可以重建。
日榜每天一个键，周榜由七天合并得到。
分数由服务器验证，结算时先存快照再发奖。」
:::
`,
    myths: [
      { s: 'ZSet 里分数相同的成员，按照加入的先后排序。', v: false, w: '按成员名字的字节顺序排，和加入的先后没有关系。想让先到的排前面，要自己把时间拼进分数里。' },
      { s: 'ZSet 的分数可以精确保存任意大的整数。', v: false, w: '分数是 64 位双精度浮点数，绝对值不超过 2⁵³ 的整数才能精确保存。再大，相邻的两个数就可能变成同一个。' },
      { s: '查一个人在 ZSet 里排第几，需要从头数过去，人越多越慢。', v: false, w: '跳表的每一层都记录了「这一跳跨过了多少个人」，一边往下找一边相加，是 O(log n)。一亿人也只要几十步。' },
      { s: '点赞的明细和总数可以分开存，总数允许暂时不准。', v: true, w: '总数只是给人看的，晚几秒没有影响；明细决定「能不能再点一次」，不能错。总数随时可以用明细重新算出来。' },
    ],
    qa: [
      { lv: 3, q: '设计一个一亿用户的实时排行榜。', a: '- **前一万名**：Redis ZSet，精确，实时\n- **其他人**：按分数段计数，估算名次，或显示「超过 87% 的玩家」\n- **数据库**：保存每个人的最高分，是最终依据\n- **同分**：分数和时间拼成一个数\n- **多种榜单**：按天分键，周榜、月榜合并得到', f: [
        { q: '怎么保证 ZSet 里只有前一万名？', a: '写入之后，如果数量超过一万，就用 {ZREMRANGEBYRANK} 删掉最后几名。可以留一点余量，比如==超过一万一千再删到一万==，不用每次都删。分数比第一万名还低的，直接不写进去。' },
        { q: '一定要每个人都精确，怎么办？', a: '按用户编号拆成 16 个 ZSet，分到不同的机器。查名次时，每一份用 {ZCOUNT} 数出比我高的人数，==加起来再加一==。取前 100 名，就从每一份各取前 100，合并后再取 100。' },
        { q: '好友排行榜怎么做？', a: '不用提前排好。好友一般只有几百个，==打开时批量取出他们的分数，现场排序==就行。为每个人都维护一个好友榜，一次更新要写几百份，不划算。' },
      ] },
      { lv: 3, q: '点赞功能怎么设计？热门内容怎么扛？', a: '1. 明细表用 (用户, 内容) 做唯一索引，保证不会重复点\n2. 计数放在 Redis，页面直接读它\n3. 每隔几秒，把这段时间增加的数量==合并成一次==写回数据库\n4. 定期用明细重算计数，纠正误差', f: [
        { q: 'Redis 重启，丢了几秒的计数怎么办？', a: '明细还在。可以用明细重新数一遍，把计数改对。所以==写明细的那条路要可靠==：先进消息队列，再成批写进数据库。' },
        { q: '一条内容有一千万个赞，怎么判断我点没点过？', a: '不要把一千万个用户放进一个集合。反过来，==按用户查==：明细表的唯一索引是 (用户, 内容)，一次就能找到。再加一个缓存，只存每个用户最近点过的几百条。' },
        { q: '点赞和取消点赞，点得很快，到达的顺序乱了怎么办？', a: '同一个用户对同一条内容的操作，放进消息队列的==同一个分区==，保证顺序；或者每次请求带上最终想要的状态「我要点赞」，而不是「切换一下」，重复执行结果也一样。' },
      ] },
      { lv: 2, q: '为什么不直接用数据库 ORDER BY 分数？', a: '- 前 100 名：分数上有索引，其实很快\n- ==问题出在名次==：要数出有多少人比我高，排在五千万名的人，就要数五千万行\n- 每打完一局就改一次索引，写入压力也大', f: [
        { q: '如果只有十万用户，你会用 Redis 吗？', a: '不一定。十万行数一遍只要几十毫秒，再把结果缓存一会儿就够了。==少一个组件，就少一份要保持一致的数据==。先说清楚量级，再决定方案。' },
      ] },
      { lv: 2, q: '最近七天的排行榜怎么实现？', a: '每天一个 ZSet，设置八九天后过期。每隔几分钟用 {ZUNIONSTORE} 把最近七天合并成一个新的榜，页面读合并好的结果。\n\n不能只存一个总分，因为==不知道七天前那天该减掉多少==。', f: [
        { q: '合并很慢，会不会卡住 Redis？', a: '会。它的耗时和总人数成正比，几百万人要好几秒，期间别的命令都在等。所以要==在从库或者单独的实例上合并==，或者每天只留前一万名来合并，代价是有极小的误差。' },
      ] },
      { lv: 2, q: '怎么防止刷榜？', a: '- 分数由服务器计算；做不到的，至少检查上限：3 分钟的一局，不可能得一亿分\n- 同一个账号、设备、网络地址的提交次数要限制\n- 异常的分数先进待审核名单\n- 发奖前人工看一遍前几十名', f: [
        { q: '已经上榜的作弊者，怎么处理？', a: '从 ZSet 里删掉，后面的人自动往前挪一位。同时在数据库里打上标记，==否则重建榜单时他又回来了==。' },
      ] },
      { lv: 1, q: 'Redis 里的榜单全丢了，怎么恢复？', a: '数据库里有每个人的最高分。按分数取出前一万名，成批写回 ZSet，几秒钟就好；分段的人数用一条 {GROUP BY} 重新数出来。\n\n恢复期间，先显示最近一次保存的前 100 名快照，不要让页面空着。' },
    ],
    refs: [
      ['Redis：ZADD（GT 选项、分数的精度、同分的顺序）', 'https://redis.io/docs/latest/commands/zadd/'],
      ['Redis：ZREVRANK', 'https://redis.io/docs/latest/commands/zrevrank/'],
      ['Redis：ZCOUNT', 'https://redis.io/docs/latest/commands/zcount/'],
      ['Redis：ZUNIONSTORE', 'https://redis.io/docs/latest/commands/zunionstore/'],
      ['Redis 文档：有序集合与排行榜', 'https://redis.io/docs/latest/develop/data-types/sorted-sets/'],
    ],
  });

  /* ---------- 分数拼接 ---------- */
  CS.demo('case-score', {
    type: 'widget', title: '把分数和时间拼成一个数', intro: '小蓝和小橙都打到最高分，小橙只晚了一点点。==两个数存进 Redis 以后还分得清吗？== 这里用浏览器自己的双精度浮点数来算，和 Redis 的分数是同一种格式。',
    mount(root, { controls }) {
      const V = {}, D = { d: [86400, '1 天'], m: [2592000, '30 天'], y: [31536000, '1 年'] }, U = { s: [1, '秒'], ms: [1000, '毫秒'], us: [1e6, '微秒'] }, box = el('div.w-row'), bits = el('div', { style: { display: 'flex', gap: '2px', margin: '16px 0 6px' } }), cap = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px 20px', fontSize: '14.5px', marginBottom: '14px' } }), tb = el('div', { style: { fontSize: '15px' } }), out = el('div.w-out', { style: { marginTop: '12px' } });
      const len = n => n.toString(2).length;
      const draw = () => {
        const S = 10n ** BigInt(V.s) - 1n, T = BigInt(D[V.d][0]) * BigInt(U[V.u][0]), a = len(S), b = len(T), tot = a + b, mk = t => (S << BigInt(b)) + (T - t); let t = T / 3n; for (let i = 0n; i < 4096n; i++) if (Number(mk(t + i)) === Number(mk(t + i + 1n))) { t += i; break; }
        const x = mk(t), y = mk(t + 1n), X = Number(x), Y = Number(y), ok = tot <= 53;
        bits.replaceChildren(...Array.from({ length: Math.max(tot, 53) }, (_, i) => el('i', { class: i >= 53 ? 't-red' : i < a ? 't-blue' : i < tot ? 't-orange' : 't-gray', style: { flex: '1 1 0', minWidth: 0, height: '26px', borderRadius: '2px', background: i < tot ? 'var(--e)' : 'var(--f)', outline: i === 52 ? '2px solid var(--ink)' : '' } })));
        const lg = (tone, s) => el('span', { class: 't-' + tone, style: { color: 'var(--x)', fontWeight: 600 } }, s); cap.replaceChildren(lg('blue', '分数占 ' + a + ' 位'), lg('orange', '剩余时间占 ' + b + ' 位'), el('span', { class: ok ? 't-green' : 't-red', style: { color: 'var(--x)', fontWeight: 700 } }, '一共 ' + tot + ' 位，上限 53 位'));
        const digits = (s, r) => el('b', { style: { fontFamily: 'var(--mono)', fontWeight: 600 } }, ...[...s].map((c, i) => c === r[i] ? c : el('mark', { class: 't-red', style: { background: 'var(--f)', color: 'var(--x)', borderRadius: '3px' } }, c)));
        const part = (h, b) => el('span', { style: { display: 'flex', gap: '10px' } }, el('span', { style: { flex: '0 0 112px', color: 'var(--ink2)' } }, h), b);
        const row = (w, tone, v, f) => { const a = v.toString(), b = BigInt(f).toString(); return el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '3px 26px', padding: '9px 0', borderTop: '1px solid var(--rule)' } }, el('span', { class: 't-' + tone, style: { flex: '0 0 128px', color: 'var(--x)', fontWeight: 700 } }, w), part('拼出来的数', digits(a, a)), part('Redis 里存下的', digits(b, a))); };
        tb.replaceChildren(row('小蓝，先到', 'blue', x, X), row('小橙，晚 1 ' + U[V.u][1], 'orange', y, Y));
        out.innerHTML = md(X > Y ? ok ? '**分得清**。小蓝的数更大，排在前面。还剩 ' + (53 - tot) + ' 位可以用。' : '**这两个数碰巧还分得清**，但已经超过 53 位，别的分数就不一定了。' : '**存下来变成了同一个数**。超出了 ' + (tot - 53) + ' 位，最低的几位被四舍五入掉了，谁排前面变成了看名字。' + (V.u !== 's' ? '试试把时间精度换成「秒」。' : '分数太大了，只能把时间放粗一点，比如 10 秒一格。'));
      };
      controls(box, [{ type: 'range', key: 's', label: '最高分有几位数', min: 3, max: 12, value: 6, fmt: v => v + ' 位' }, { type: 'seg', key: 'd', label: '活动时长', choices: Object.keys(D).map(k => [k, D[k][1]]), value: 'm' }, { type: 'seg', key: 'u', label: '时间精度', choices: Object.keys(U).map(k => [k, U[k][1]]), value: 'ms' }], V, draw); root.append(box, bits, cap, tb, out); draw();
    },
  });

  /* ---------- 分段估名次 ---------- */
  CS.demo('case-segment', {
    type: 'sim', title: '不排序，也能知道第几名', size: [980, 340], minW: 620, play: false, intro: '一亿个人的分数，只记每一段有多少人。橙色是比你高的人，直接相加；黄色是你所在的这一段，按比例算。',
    stats: [{ key: 'e', label: '估算的名次', tone: 'yellow' }, { key: 't', label: '真实的名次', tone: 'blue' }, { key: 'd', label: '相差', tone: 'red' }, { key: 'k', label: '一共要存几个数', tone: 'green' }],
    controls: [{ type: 'range', key: 's', label: '你的分数', min: 100, max: 9900, step: 20, value: 3260, fmt: v => v + ' 分' }, { type: 'seg', key: 'n', label: '切成', choices: [['5', '5 段'], ['10', '10 段'], ['25', '25 段'], ['100', '100 段']], value: '10' }],
    init(s, v, api) {
      const N = 1e8, erf = x => { const t = 1 / (1 + 0.3275911 * Math.abs(x)), y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; }, F0 = x => x <= 0 ? 0 : 0.5 * (1 + erf((Math.log(x) - 7.75) / (0.62 * Math.SQRT2))), F = x => Math.min(1, F0(x) / F0(10000)), up = x => N * (1 - F(x));
      s.line(40, 286, 940, 286, { tone: 'gray', lw: 1.4 }); [0, 2000, 4000, 6000, 8000, 10000].forEach(k => s.text(40 + k * 0.09, 304, k ? String(k) : '0 分', { size: 12.5, cls: 'mut' })); s.g = s.group(0, 0); s.pin = s.group(0, 0, { layer: 'front' }); s.n.hi = s.text(940, 34, '', { size: 15, weight: 650, anchor: 'end' }); s.n.me = s.text(0, 34, '', { size: 15, weight: 700 });
      s.draw = () => {
        const k = +v.n, w = 10000 / k, my = Math.min(k - 1, Math.floor(v.s / w)), C = Array.from({ length: k }, (_, i) => N * (F((i + 1) * w) - F(i * w))), mx = Math.max(...C); s.g.el.replaceChildren();
        C.forEach((c, i) => { const h = Math.max(1.5, c / mx * 208), r = CS.S('rect', { x: 40 + i * w * 0.09 + (k > 50 ? 0.5 : 1.5), y: 286 - h, width: w * 0.09 - (k > 50 ? 1 : 3), height: h, rx: k > 50 ? 1 : 3 }, s.g.el); r.style.fill = i > my ? 'var(--orange-e)' : i === my ? 'var(--yellow-f)' : 'var(--bg3)'; r.style.stroke = i === my ? 'var(--yellow-e)' : 'none'; if (i === my) { const x0 = 40 + v.s * 0.09, x1 = 40 + (i + 1) * w * 0.09 - 1.5; if (x1 > x0) CS.S('rect', { x: x0, y: 286 - h, width: x1 - x0, height: h, rx: 2, style: 'fill:var(--yellow-e)' }, s.g.el); } });
        const x = 40 + v.s * 0.09; s.pin.el.replaceChildren(); CS.S('line', { x1: x, y1: 44, x2: x, y2: 286, style: 'stroke:var(--ink);stroke-width:1.6;stroke-dasharray:4 4' }, s.pin.el);
        const hi = C.slice(my + 1).reduce((a, b) => a + b, 0), part = C[my] * ((my + 1) * w - v.s) / w, e = Math.floor(hi + part) + 1, t = Math.floor(up(v.s)) + 1, top = t <= 10000, df = Math.abs(e - t);
        s.n.me.set({ x: clamp(x, 60, 760) }).label('你在这里'); s.n.hi.label(''); api.stat('e', top ? '用精确榜' : '第 ' + fmt(e)); api.stat('t', '第 ' + fmt(t)); api.stat('d', top ? '0 名' : fmt(df) + ' 名，' + (df / N * 100).toFixed(df / N < 0.0001 ? 4 : 2) + '%', top || df / N < 0.002 ? 'green' : 'red'); api.stat('k', k + ' 个');
        api.log(top ? '你已经进了前一万名，==直接查 ZSet，一名都不差==。' : '比你高的 ' + (k - 1 - my) + ' 段，一共 ' + fmt(hi) + ' 人；你这一段有 ' + fmt(C[my]) + ' 人，按比例估计其中 ' + fmt(part) + ' 人比你高。' + (df / N > 0.01 ? '==段太宽，里面的人并不是均匀分布的，所以差得多==。' : '对玩家来说，就是「超过了 ' + ((1 - e / N) * 100).toFixed(1) + '% 的人」。'));
      }; s.draw();
    },
    change(key, s) { s.draw(); }, tick() {},
  });

  /* ---------- 周榜 ---------- */
  CS.demo('case-week', {
    title: '最近七天的榜，怎么算', size: [980, 330], minW: 680, intro: '每天一个 ZSet，只记当天得了多少分。',
    setup(s) {
      const W = ['小蓝', '小橙', '小绿'], T = ['blue', 'orange', 'green'], A = (s.A = [[90, 10, 20, 10, 0, 10, 20], [10, 20, 30, 20, 20, 20, 20], [20, 10, 0, 40, 10, 20, 20]]), nx = (s.nx = [10, 20, 30]); s.C = [];
      for (let j = 0; j < 8; j++) { const x = 112 + j * 76, g = s.group(0, 0); s.C.push(g); g.b = s.box(x, 60, 66, 34, { label: j < 7 ? '周' + '一二三四五六日'[j] : '下周一', size: 13.5, tone: 'gray' }); g.v = W.map((_, i) => { const c = s.box(x, 118 + i * 58, 66, 44, { label: '', tone: T[i], size: 16, mono: true }); c.dim(0.25); return c; }); }
      W.forEach((w, i) => s.text(38, 118 + i * 58, w, { size: 15, weight: 700, tone: T[i] })); s.n.k = s.text(340, 24, '', { size: 14.5, weight: 650 }); s.n.cap = s.text(340, 296, '', { size: 15.5, weight: 650 }); s.panel(734, 24, 226, 282, '合并后的榜'); s.R = W.map((w, i) => { const b = s.box(847, 90 + i * 76, 190, 54, { label: w, sub: ' ', tone: T[i], size: 16 }); b.dim(0.25); return b; }); s.C[7].b.dim(0.25);
      s.rank = async sum => { const o = sum.map((x, i) => [x, i]).sort((a, b) => b[0] - a[0]); sum.forEach((x, i) => { s.R[i].show(); s.R[i].sub('合计 ' + x + ' 分'); }); await Promise.all(o.map(([, i], k) => s.R[i].to({ y: 90 + k * 76 }, 600))); };
    },
    steps: [
      { t: '每天一个榜，互不影响', d: '周三的分数只写进周三的榜。每个榜设置九天后自动删除，==不用写任何清理程序==。', async run(s) { for (let j = 0; j < 7; j++) { s.C[j].b.tone('purple'); s.C[j].v.forEach((c, i) => { c.show(); c.label(String(s.A[i][j])); }); await s.wait(130); } s.n.cap.label('今天只需要写今天这一个榜'); } },
      { t: '七个榜合成一个', d: '{ZUNIONSTORE} 把同一个人在七天里的分数加起来。每隔几分钟算一次，页面只读合并好的结果。', async run(s) { s.n.k.label('合并这七天'); await s.rank(s.A.map(r => r.reduce((a, b) => a + b, 0))); s.n.cap.label('小蓝靠周一的 90 分，排在第一'); } },
      { t: '新的一天，最早的一天退出', d: '不用减，也不用改旧数据，==换一组七天重新合并就行==。小蓝周一的 90 分不算了，掉到了最后。', async run(s) { s.C[0].b.dim(0.25); s.C[0].v.forEach(c => c.dim(0.25)); s.C[7].b.show(); s.C[7].b.tone('purple'); s.C[7].v.forEach((c, i) => { c.show(); c.label(String(s.nx[i])); }); s.n.k.label('合并这七天').to({ x: 416 }, 400); await s.rank(s.A.map((r, i) => r.slice(1).reduce((a, b) => a + b, 0) + s.nx[i])); s.n.cap.label('小橙每天都稳定，升到第一'); } },
      { t: '如果当初只存了一个总分呢？', d: '只知道小蓝一共 170 分，==不知道其中多少是上周一得的，也就没法减掉==。「最近七天」永远算不出来。', async run(s) { for (let j = 0; j < 8; j++) { s.C[j].b.dim(0.15); s.C[j].v.forEach(c => { c.dim(0.15); c.label('?'); }); } s.n.k.label(''); s.R.forEach((b, i) => { b.tone('gray').sub('总分 ' + (s.A[i].reduce((a, c) => a + c, 0) + s.nx[i]) + '，减多少？'); }); s.n.cap.label('分开存，随时能合；合着存，再也分不开').tone('red'); } },
    ],
  });

  /* ---------- 点赞合并写 ---------- */
  CS.demo('case-like', {
    type: 'sim', title: '每秒几千个赞，都在改同一行', size: [980, 262], minW: 640, intro: '假设数据库的同一行每秒最多更新 800 次。蓝点是一次点赞，右边是数据库里的那一行。',
    stats: [{ key: 'q', label: '排队等着改这一行', tone: 'red' }, { key: 'w', label: '数据库写了几次', tone: 'purple' }, { key: 'g', label: '数据库比真实少', tone: 'yellow' }, { key: 'l', label: '计数里丢掉的', tone: 'red' }],
    controls: [{ type: 'seg', key: 'm', label: '写法', choices: [['one', '每次都写数据库'], ['sum', '先累加，再合并写']], value: 'one', reset: true }, { type: 'range', key: 'r', label: '每秒点赞', min: 200, max: 5000, step: 200, value: 3000 }, { type: 'range', key: 't', label: '几秒合并一次', min: 1, max: 10, value: 3, fmt: v => v + ' 秒' }, { type: 'button', label: 'Redis 突然重启', tone: 'red', act: (s, v, api) => s.crash(v, api) }],
    init(s, v, api) {
      const d = (s.d = { real: 0, db: 0, rd: 0, q: 0, w: 0, lost: 0, t: 0, e: 0, P: [], down: 0 }), sum = v.m === 'sum'; s.host(70, 88, 'phone', { label: '用户', tone: 'blue', k: 1.2 }); s.n.real = s.text(78, 172, '', { size: 15, weight: 700, tone: 'blue' });
      if (sum) { s.n.rd = s.box(440, 96, 210, 96, { label: '0', sub: 'Redis 里的计数，页面读它', tone: 'green', size: 24, mono: true }); s.n.tm = s.text(650, 72, '', { size: 14, weight: 650 }); } s.n.db = s.box(850, 96, 190, 96, { label: '0', sub: sum ? '数据库里的这一行' : '数据库的这一行，页面读它', tone: 'orange', size: 24, mono: true }); s.n.cap = s.text(490, 226, '', { size: 15.5, weight: 650 }); if (!sum) { s.Q = CS.S('rect', { x: 752, y: 66, width: 0, height: 60, rx: 6, style: 'fill:var(--red-f);stroke:var(--red-e);stroke-width:1.4' }, s.group(0, 0, { layer: 'back' }).el); s.n.q = s.text(640, 50, '', { size: 14, weight: 650, tone: 'red' }); }
      s.line(120, 96, sum ? 332 : 752, 96, { tone: 'gray', dash: true, lw: 1.4, layer: 'back' }); if (sum) s.line(548, 96, 752, 96, { tone: 'gray', dash: true, lw: 1.4, layer: 'back' }); s.g = s.group(0, 0); s.dot = (x0, x1, tone, r, dur) => { const c = CS.S('circle', { cx: x0, cy: 96 + (Math.random() - 0.5) * (r > 8 ? 0 : 44), r, style: 'fill:var(--' + tone + '-e)' }, s.g.el); d.P.push({ c, x0, x1, t: 0, dur }); };
      s.crash = (v, api) => { if (v.m !== 'sum') { api.log('现在没有用 Redis，数字都在数据库里。切到「先累加，再合并写」再试。'); return; } if (d.down > 0) return; const n = Math.round(d.rd - d.db); d.lost += n; d.rd = d.db; d.down = 1.4; s.n.rd.tone('red').label('重启中'); api.log('还没来得及写回数据库的 **' + fmt(n) + ' 个赞**，从计数里消失了。间隔越短，丢得越少。明细还在的话，==夜里重新数一遍就能补回来==。'); };
    },
    tick(s, dt, v, api) {
      const d = s.d, n = v.r * dt; d.t += dt; d.real += n; d.e += Math.min(26, v.r / 90) * dt;
      if (v.m === 'one') { d.q += n; const k = Math.min(d.q, 800 * dt); d.q -= k; d.db += k; d.w += k; const qw = Math.min(470, d.q / 30); s.Q.setAttribute('x', 752 - qw); s.Q.setAttribute('width', qw); s.n.q.set({ x: Math.min(690, 752 - qw / 2) }).label(d.q > 200 ? '在这里排队等锁：' + fmt(d.q) : ''); s.n.db.label(fmt(d.db)).tone(d.q > 200 ? 'red' : 'orange'); s.n.cap.label(d.q > 1000 ? '每秒来 ' + v.r + ' 个，只能处理 800 个，连接都卡在这里等锁' : d.q > 200 ? '开始排队了' : '还应付得过来').tone(d.q > 200 ? 'red' : 'green'); }
      else { if (d.down > 0) { d.down -= dt; d.lost += n; if (d.down <= 0) s.n.rd.tone('green'); } else { d.rd += n; s.n.rd.label(fmt(d.rd)); } if (d.t >= v.t) { d.t = 0; if (d.rd - d.db >= 1 && d.down <= 0) { d.db = d.rd; d.w++; s.dot(560, 748, 'purple', 11, 0.7); s.n.db.pulse && s.n.db.pulse(); } } s.n.db.label(fmt(d.db)); s.n.tm.label(d.down > 0 ? '' : (v.t - d.t).toFixed(1) + ' 秒后写回').tone('purple'); s.n.cap.label(d.down > 0 ? '重启这一会儿的点赞，也没有计上' : '不管每秒几千个赞，数据库都只是每 ' + v.t + ' 秒写一次').tone(d.down > 0 ? 'red' : 'green'); }
      s.n.real.label('点了 ' + fmt(d.real) + ' 下'); while (d.e > 1) { d.e--; s.dot(120, v.m === 'sum' ? 330 : 748 - Math.min(470, d.q / 30), 'blue', 4.5, 0.8); }
      for (let i = d.P.length - 1; i >= 0; i--) { const p = d.P[i]; p.t += dt / p.dur; if (p.t >= 1) { p.c.remove(); d.P.splice(i, 1); } else p.c.setAttribute('cx', p.x0 + (p.x1 - p.x0) * p.t); }
      api.stat('q', fmt(d.q), d.q > 200 ? 'red' : 'green'); api.stat('w', fmt(d.w) + ' 次'); const gap = d.real - d.db - d.lost; api.stat('g', fmt(Math.max(0, gap)) + ' 个', gap > 5000 && v.m === 'one' ? 'red' : 'yellow'); api.stat('l', fmt(d.lost) + ' 个', d.lost > 0 ? 'red' : 'green');
    },
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-rank-quest', {
    title: '让一亿个人都看到自己的名次',
    rounds: [
      { q: '「一千万玩家，页面显示前 100 名，现在每次都让数据库排序，要 3 秒。」', opts: [
        { t: '分数写进 Redis 的 ZSet，直接取前 100 名，再在应用里缓存 1 秒。', s: 2, big: '不到 1 毫秒', r: '==写的时候就排好了==，读的时候只是拿出来。' },
        { t: '在分数这一列建索引，按索引取前 100 条。', s: 1, big: '几毫秒，前 100 名够用', r: '只要前 100 名，这其实已经够了。但要查「我排第几」时，还是要数几百万行。' },
        { t: '把所有分数取到应用里再排序。', s: 0, big: '内存不够用了', r: '每打开一次页面，就搬一千万行数据，比原来更慢。' },
      ] },
      { q: '「两个人都是 9800 分，后达到的反而排在前面，玩家来投诉了。」', opts: [
        { t: '把剩余时间拼在分数的低位，先到的数更大；拼之前算好，总共不超过 53 位。', s: 2, big: '先到的排前面', r: '==一次比较就能分出先后==，不用再查第二次。' },
        { t: '分数后面加上毫秒时间戳，直接连成一个 20 位的数。', s: 0, big: '名次开始乱跳', r: '超过了 2⁵³，低位被四舍五入，相近的时间变成同一个数，而且后到的数反而更大。' },
        { t: '取出同分的人，在应用里按时间重新排一遍。', s: 1, big: '前 100 名对了，名次没对', r: '列表能修好，可是「我排第几」是 Redis 直接算的，两边会对不上。' },
      ] },
      { q: '「用户涨到一亿，每个人都要看到自己的名次。一个 ZSet 已经 10 GB 了。」', opts: [
        { t: '前一万名放在 ZSet 里，精确；其他人用分段人数估算，显示超过了百分之多少。', s: 2, big: '10 GB 变成几 MB', r: '==第五千万名不在乎差几百名==。先问清楚，再省钱。' },
        { t: '按用户拆成 16 个 ZSet，把 16 份里比我高的人数加起来。', s: 1, big: '精确，每次查 16 份', r: '完全正确，适合必须精确的场景。只是内存一点没少，花的钱比较多。' },
        { t: '换一台内存更大的 Redis。', s: 0, big: '主从同步一次要好几分钟', r: '一个 10 GB 的键，迁移、备份、删除都很危险，所有写入还是压在一个核上。' },
      ] },
      { q: '「一位明星发了条动态，每秒五千个赞，数据库报锁等待超时。」', opts: [
        { t: '计数先在 Redis 累加，每几秒合并成一次写回；点赞明细进消息队列，成批写入。', s: 2, big: '五千次更新变成 1 次', r: '==同一行的修改，合并起来最划算==。明细是可靠的，计数错了也能重算。' },
        { t: '把一行计数拆成 10 行，随机改一行，读的时候加起来。', s: 1, big: '每行每秒 500 次', r: '能扛住，数据也一直在数据库里。只是写入总量没有减少，再涨十倍又不行了。' },
        { t: '把锁等待时间调长一点。', s: 0, big: '连接池被占满', r: '处理速度没有变，只是让更多的请求一起等，最后别的功能也打不开了。' },
      ] },
      { q: '「活动结束发奖，前三名里有一个账号，十分钟打了 99,999,999 分。」', opts: [
        { t: '分数由服务器验证，异常的先进待审核名单；结算用固定的快照，复查后再发奖。', s: 2, big: '拦住了，奖品还在', r: '==发出去的奖很难收回来==。实时榜可以晚点修正，结算一定要复查。' },
        { t: '发奖后再清理作弊账号。', s: 1, big: '奖品已经卖掉了', r: '账号可以封，但奖励追不回来，真正的第三名也不服气。' },
        { t: '在客户端里加上分数校验。', s: 0, big: '第二天又出现了', r: '客户端在对方手里，他改的就是客户端。' },
      ] },
    ],
    end: '前面的人要精确，后面的人要大概；明细不能错，总数可以晚。',
  });
})();
