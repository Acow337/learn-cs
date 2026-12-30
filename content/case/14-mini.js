(() => {
  const CS = window.CS;
  const B32 = '0123456789bcdefghjkmnpqrstuvwxyz';
  /* 经纬度 → GeoHash：经度、纬度轮流对半分，每 5 位换成一个字符 */
  const geohash = (lat, lon, n) => { const la = [-90, 90], lo = [-180, 180]; let s = '', c = 0, k = 0, ev = true; while (s.length < n) { const r = ev ? lo : la, x = ev ? lon : lat, m = (r[0] + r[1]) / 2; if (x >= m) { c = c * 2 + 1; r[0] = m; } else { c *= 2; r[1] = m; } ev = !ev; if (++k === 5) { s += B32[c]; c = k = 0; } } return s; };
  /* 红包：金额一律用「分」，全是整数 */
  const SPLIT = {
    two: (M, n) => { const a = []; for (let k = n; k > 1; k--) { const x = 1 + Math.floor(Math.random() * (Math.floor(2 * M / k) - 1)); a.push(x); M -= x; } a.push(M); return a; },
    cut: (M, n) => { const s = new Set(); while (s.size < n - 1) s.add(1 + Math.floor(Math.random() * (M - 1))); const p = [0, ...[...s].sort((a, b) => a - b), M]; return p.slice(1).map((x, i) => x - p[i]); },
    raw: (M, n) => { const a = []; for (let k = n; k > 1; k--) { const x = 1 + Math.floor(Math.random() * (M - k + 1)); a.push(x); M -= x; } a.push(M); return a; },
  };
  CS.caseKit = { geohash, SPLIT };

  CS.chapter({
    id: 'case-mini', line: 'S', no: 14, freq: 2,
    name: '三道小题：扫码登录、抢红包、附近的人', short: '三道小题', en: 'Three Quick Designs', kw: '扫码登录 二维码 轮询 确认页 钓鱼 设备授权 抢红包 二倍均值 线段切割 随机金额 附近的人 LBS GeoHash GEO GEOSEARCH 九宫格 四叉树 打车',
    ask: '「扫码登录是怎么实现的？抢红包的金额怎么分？附近的人怎么查？」',
    uses: ['auth-api', 'web-security', 'case-stock', 'redis-core', 'realtime'],
    sum: '二维码里到底装了什么？先抢和后抢，谁更划算？站在格子边上，对面的人为什么看不到？',
    lead: '这三道题不大，但是出现得很频繁。每道题都有==一个关键点==，说中了就能得分；也都有一个坑，面试官一定会追问。',
    tldr: [
      '**扫码登录**：二维码里只有一个随机编号，手机告诉服务器「这个编号由我来登录」。',
      '编号的状态：等待扫码 → 已扫码 → 已确认 → 作废。==两分钟过期，只能用一次==。',
      '扫码不等于登录，==必须在手机上点确认==，确认页写清楚是哪台电脑、在哪里。',
      '**抢红包**：每次在 0.01 元到「剩余平均值的两倍」之间随机，先抢后抢期望一样。',
      '金额用「分」做单位，全用整数；最后一个人拿走剩下的全部。',
      '红包的并发就是[扣库存](#case-stock)：先抢名额，再慢慢入账。',
      '**附近的人**：把地图切成格子，每个格子一个编码，==先找格子，再算距离==。',
      '只查自己这一格会漏人，要==连周围 8 格一起查==。',
    ],
    body: String.raw`
## 扫码登录

电脑没有登录，手机已经登录。扫码要做的，就是==让手机替电脑担保==。二维码里没有密码，也没有任何个人信息，只有一个随机编号：

@demo case-scan

电脑怎么知道手机点了确认？两种办法：每两三秒问一次，或者保持一条[长连接](#realtime)等通知。用户通常几秒就扫完了，问的办法最简单。

:::warn 扫码最大的风险：扫了别人的码
坏人在自己的电脑上打开登录页，把二维码发给你，说「扫码领红包」。你扫了，登录的却是==他的电脑==。
这不是技术漏洞，编号是真的，你的手机也是真的。能做的是：必须点确认；确认页写明地点和设备；有效期很短；异地登录多问一次。
:::

电视、打印机这类没有键盘的设备也用同样的思路，还有专门的标准：RFC 8628。它规定默认==每 5 秒问一次==，问得太勤，服务器会让它再慢 5 秒，也专门提醒了上面这种骗局。

## 抢红包

两个问题：钱怎么分，人多了怎么办。先看怎么分。点几次，再连拆三千次看平均：

@demo case-hongbao

> 二倍均值：每次在 0.01 元 到 剩余金额 ÷ 剩余人数 × 2 之间随机

为什么是两倍？在 0 到两倍平均值之间均匀地随机，==平均下来正好就是平均值==。第一个人拿走以后，剩下的人的平均值，期望也没有变。

- **先切好，还是拆的时候再算？** 微信公开过的做法是拆的时候再算，不用提前存几百个金额，省空间。
- **人多怎么办？** 一个 500 人的群抢 10 个红包，只有 10 个人能成功。先在内存里把名额减一，抢到的才去算金额、写数据库；没抢到的立刻返回。
- **同一个红包的请求排成一队**，一个一个处理，就不需要抢锁；不同的红包互不影响。

:::why 为什么抢到之后，钱不是马上到账？
抢名额要快，转账要准，把两件事分开。抢到以后先记一条明细，再[异步入账](#case-pay)，失败了就重试，==用明细的编号防止重复入账==。
:::

## 附近的人

两千万个人，每个人都算一次距离再排序，太慢了。能不能先排除掉绝大多数？

把地图切成格子，每个格子有一个编码，==同一格里的人，编码的开头相同==。查附近的人，就变成了查几个格子。点击地图，换个地方站：

@demo case-near

- **为什么要查 9 格？** 你站在格子的边上，对面五米的人属于另一格。
- **格子选多大？** 边长要不小于查询半径，否则 9 格也盖不住整个圆。太大，又会取出很多没用的人。
- **最后一步不能省**：格子是方的，范围是圆的，取出来以后还要精确地算一次距离。

~~~redis Redis 已经帮你做好了
GEOADD drivers 121.4737 31.2304 d1001
GEOSEARCH drivers FROMLONLAT 121.47 31.23 BYRADIUS 500 m ASC COUNT 20
~~~

Redis 把经纬度编成一个 52 位的整数，放进 [ZSet](#redis-core)。查询时按半径自动选格子大小，查自己和周围 8 格，再按距离过滤。它把地球当成标准的球来算，==误差最多 0.5%==。

:::tip 打车软件的司机一直在动
每几秒上报一次位置，直接覆盖旧的。按城市分成不同的键，避免一个键太大。司机下线后要记得删掉：ZSet 的成员==没有单独的过期时间==，要另外记录上报时间，太久没更新的不返回。
:::

## 模拟面试

@demo case-mini-quest

:::say 每道题半分钟
**扫码登录**：「电脑向服务器要一个随机编号，做成二维码，然后不停地问状态。手机扫码后带着自己的身份把编号发给服务器，状态变成已扫码；用户在手机上确认，状态变成已确认，电脑就拿到登录凭证，编号作废。==确认页要写清楚设备和地点，防止扫了别人的码==。」

**抢红包**：「金额用二倍均值，先抢后抢期望一样。并发上先在 Redis 里原子地减名额，抢到的再异步入账，用明细编号保证不重复。」

**附近的人**：「用 GeoHash 把地图切成格子，查自己和周围 8 格，再精确计算距离。Redis 的 GEO 就是这么做的。」
:::
`,
    myths: [
      { s: '二维码里装着登录用的密码，所以不能让别人看到。', v: false, w: '二维码里只有一个随机编号，别人看到也没有用，因为要由已登录的手机来确认。真正危险的是反过来：你去扫了别人的二维码。' },
      { s: '按二倍均值分红包，先抢的人平均能多拿一点。', v: false, w: '每个位置的平均值都一样。只是越靠后波动越大：最大和最小的金额，更容易出现在后面几个人身上。' },
      { s: '两个人的 GeoHash 编码开头不一样，他们就一定离得很远。', v: false, w: '正好站在一条分界线的两边，相距一米，编码的开头也可能完全不同。所以一定要把周围的格子也查一遍。' },
      { s: '编码开头相同的部分越长，两个人离得越近。', v: true, w: '相同的部分越长，说明他们在同一个更小的格子里。反过来不成立：离得近，编码不一定像。' },
    ],
    qa: [
      { lv: 3, q: '扫码登录的完整流程是什么？', a: '1. 电脑向服务器申请一个随机编号，两分钟有效，显示成二维码\n2. 电脑不停地询问这个编号的状态\n3. 手机扫码，带着自己的登录身份，把编号发给服务器：「已扫码」\n4. 手机显示确认页，用户点确认：「已确认」\n5. 电脑下一次询问时，拿到登录凭证；编号作废', f: [
        { q: '为什么扫码之后还要再点一次确认？', a: '扫码可能是无意的，也可能是被骗的。确认页告诉用户==在哪里、哪台设备==要登录，给他一次反悔的机会。扫码那一刻，也不应该把凭证发给电脑。' },
        { q: '登录凭证直接放在询问的响应里，安全吗？', a: '只有申请这个编号的浏览器才能领。申请时给它一个只有它知道的随机数，==领取时必须带上==。这样别人就算看到了二维码里的编号，也领不走凭证。而且只能领一次，全程走 HTTPS。' },
      ] },
      { lv: 3, q: '设计一个抢红包系统。', a: '- **发**：先付款，再创建红包，记录总额和个数\n- **抢**：Redis 里原子地把名额减一，并检查这个人有没有抢过\n- **拆**：按二倍均值算金额，写明细\n- **入账**：异步转账，失败重试，用明细编号去重\n- **退**：到期没抢完的，退回给发的人', f: [
        { q: '名额减掉了，但是程序崩溃，没有写明细，怎么办？', a: '会少发一个。所以把==减名额和记录「谁抢到了」放在同一个 Lua 脚本里==，两件事一起成功。后台对照名单，把没有明细的补上。' },
        { q: '到期退款怎么做？', a: '和[超时关单](#case-timeout)是同一类问题：延迟消息加定时扫描兜底。退款前先把红包改成「已过期」，==用条件更新保证和最后一个人的抢不会同时成功==。' },
      ] },
      { lv: 2, q: '为什么不能每次从剩余金额里随便随机一个数？', a: '第一个人在 0 到 100 之间随机，平均就拿走 50。第二个人平均 25，第三个人 12.5……==越往后越少==，最后几个人平均只有几毛钱。\n\n二倍均值把上限限制在剩余平均值的两倍，每个人的期望就都一样了。', f: [
        { q: '线段切割是什么？和它比呢？', a: '把总额看成一条线段，随机切 n−1 刀，每一段就是一个人的钱。同样公平，而且==金额的差距更大，更刺激==。缺点是要提前切好、存下来，发很多大红包时比较占空间。' },
      ] },
      { lv: 2, q: '附近的人怎么实现？', a: '1. 用 GeoHash 把每个人的位置变成一个编码，建索引\n2. 按查询半径选格子大小，边长不小于半径\n3. 查自己和周围 8 个格子里的人\n4. 精确计算距离，去掉圆外面的，再排序', f: [
        { q: '为什么不直接用经度和纬度两列建联合索引？', a: '两个都是范围条件，联合索引==只有第一列能真正缩小范围==。经度相差 0.01 度的，是从南到北很长的一条，里面有几十万人。GeoHash 把两个维度合成一个，就能用普通的索引了。' },
        { q: '附近一个人都没有怎么办？', a: '把格子放大一级再查，也就是编码少取一位。一直放大，直到够 20 个人，或者超过最大的范围。人多的市中心用小格子，==郊区用大格子==。' },
      ] },
      { lv: 2, q: 'GeoHash 有什么缺点？还有别的办法吗？', a: '- 有边界问题，必须多查周围的格子\n- 格子是经纬度划分的，==越靠近两极，格子越窄==\n- 格子大小只能一级一级地跳，每级差 32 倍\n\n其他办法：四叉树，人多的地方自动切得更细；数据库自带的空间索引（R 树）；S2、H3 这类更均匀的格子。' },
      { lv: 1, q: '扫码登录时，电脑应该多久问一次服务器？', a: '两三秒一次比较合适。用户从看到二维码到确认，通常要十几秒，问得更快也不会更早登录。过期或者页面切到后台就停下来。\n\n用户很多时，可以改成==一次请求在服务器上等二三十秒，有变化马上返回==，请求数能少十倍。' },
    ],
    refs: [
      ['RFC 8628：没有键盘的设备怎么登录', 'https://www.rfc-editor.org/rfc/rfc8628.html'],
      ['微信红包：拆的时候怎么算金额', 'https://www.zybuluo.com/yulin718/note/93148'],
      ['Redis：GEOADD（52 位编码与误差）', 'https://redis.io/docs/latest/commands/geoadd/'],
      ['Redis：GEOSEARCH', 'https://redis.io/docs/latest/commands/geosearch/'],
      ['Redis 源码 geo.c：查 9 个格子再过滤', 'https://github.com/redis/redis/blob/unstable/src/geo.c'],
      ['维基百科：Geohash', 'https://en.wikipedia.org/wiki/Geohash'],
    ],
  });

  /* ---------- 扫码登录 ---------- */
  CS.demo('case-scan', {
    title: '二维码里到底有什么', size: [980, 480], minW: 680,
    options: [{ key: 'm', label: '情况', choices: [['ok', '正常登录'], ['bad', '扫了别人的码']] }],
    intro: '中间那一列，是服务器给编号 k9x2 记录的状态。',
    setup(s, o) {
      const bad = o.m === 'bad'; s.q = s.seq([{ id: 'c', x: 130, label: bad ? '坏人的电脑' : '小蓝的电脑', icon: 'laptop', tone: bad ? 'red' : 'blue', side: 1 }, { id: 's', x: 370, label: '服务器', icon: 'server', tone: 'purple', side: 1 }, { id: 'm', x: 800, label: '小蓝的手机', icon: 'phone', tone: 'green', side: 1 }], { slope: 20, gap: 12 }); s.st = async (id, str, tone) => { const c = s.q.state(id, str, tone); await s.q.adv(28); return c; };
    },
    steps: o => o.m === 'ok' ? [
      { t: '电脑要来一个编号，画成二维码', d: '编号是随机的，和谁都没有关系，==被别人看到也没有用==。然后电脑每隔两三秒问一次：好了吗？', async run(s) { await s.q.msg('c', 's', '我要扫码登录', { tone: 'blue' }); await s.st('s', 'k9x2：等待扫码', 'gray'); await s.q.msg('s', 'c', '编号 k9x2', { tone: 'purple' }); await s.st('c', '显示二维码', 'blue'); } },
      { t: '手机扫码，把自己的身份和编号放在一起', d: '手机本来就登录着，所以服务器知道是小蓝。电脑上这时会显示小蓝的头像，但是==还没有登录==。', async run(s) { await s.q.msg('m', 's', 'k9x2，我是小蓝', { tone: 'green' }); await s.st('s', 'k9x2：小蓝已扫码', 'yellow'); await s.q.msg('s', 'c', '有人扫了，显示头像', { tone: 'purple' }); await s.q.msg('s', 'm', '在上海的一台电脑上登录？', { tone: 'purple' }); } },
      { t: '小蓝点了确认', d: '电脑下一次来问，就领到了登录凭证。编号马上作废，==只能用一次==。', async run(s) { await s.q.msg('m', 's', '确认', { tone: 'green' }); await s.st('s', 'k9x2：已确认', 'green'); await s.q.msg('s', 'c', '小蓝的登录凭证', { tone: 'green' }); await s.st('c', '登录成功', 'green'); await s.st('s', 'k9x2：作废', 'gray'); } },
    ] : [
      { t: '坏人先在自己的电脑上，要来一个二维码', d: '这一步完全合法，谁都可以打开登录页。', async run(s) { await s.q.msg('c', 's', '我要扫码登录', { tone: 'red' }); await s.st('s', 'k9x2：等待扫码', 'gray'); await s.q.msg('s', 'c', '编号 k9x2', { tone: 'purple' }); } },
      { t: '截图发出去：「扫码领红包」', d: '小蓝扫了。手机把==小蓝的身份==和==坏人的编号==放在了一起。', async run(s) { await s.q.msg('c', 'm', '扫码领红包！', { tone: 'red' }); await s.q.msg('m', 's', 'k9x2，我是小蓝', { tone: 'green' }); await s.st('s', 'k9x2：小蓝已扫码', 'yellow'); } },
      { t: '如果扫码就算登录呢？', d: '坏人的电脑领到了小蓝的登录凭证。==整个过程里，每一步都是真的，没有任何东西被破解==。', async run(s) { await s.q.msg('s', 'c', '小蓝的登录凭证', { tone: 'red' }); await s.st('c', '登录了小蓝的账号', 'red'); } },
      { t: '有确认页，而且写清楚了是哪台电脑', d: '小蓝看到「外地的一台电脑要登录」，发现不对，点了拒绝。编号作废，坏人什么也没拿到。', async run(s) { s.q.divider('加上确认页，重来一次'); await s.q.adv(22); await s.q.msg('s', 'm', '外地的一台电脑要登录，是你吗？', { tone: 'purple' }); await s.q.msg('m', 's', '不是我', { tone: 'green' }); await s.st('s', 'k9x2：作废', 'gray'); } },
    ],
  });

  /* ---------- 抢红包 ---------- */
  CS.demo('case-hongbao', {
    type: 'sim', title: '先抢好，还是后抢好', size: [980, 300], minW: 620, play: false, intro: '一个 100 元的红包。先猜一猜：三种分法里，==哪一种先抢的人占便宜？==',
    stats: [{ key: 'a', label: '第 1 个人', tone: 'blue' }, { key: 'z', label: '最后一个人', tone: 'orange' }, { key: 'm', label: '手气最好', tone: 'red' }, { key: 's', label: '加起来', tone: 'green' }],
    controls: [{ type: 'seg', key: 'w', label: '分法', choices: [['two', '二倍均值'], ['cut', '线段切割'], ['raw', '剩下的里面随机']], value: 'two' }, { type: 'range', key: 'n', label: '几个人抢', min: 3, max: 20, value: 10 }, { type: 'button', label: '拆一个', tone: 'red', act: (s, v, api) => s.open(1, v, api) }, { type: 'button', label: '连拆 3000 个，看平均', act: (s, v, api) => s.open(3000, v, api) }],
    init(s, v, api) {
      s.g = s.group(0, 0); s.lb = s.group(0, 0, { layer: 'front' }); s.n.cap = s.text(490, 26, '', { size: 15.5, weight: 650 }); s.line(30, 262, 950, 262, { tone: 'gray', lw: 1.4 }); s.d.cnt = 1;
      s.open = (k, v, api) => {
        s.d.cnt = k; const n = v.n, S = Array(n).fill(0), f = SPLIT[v.w]; let sum = 0; for (let i = 0; i < k; i++) f(10000, n).forEach((x, j) => { S[j] += x; sum += x; }); const A = S.map(x => x / k), mx = Math.max(...A), w = 920 / n, bw = Math.min(64, w * 0.66), top = Math.max(mx, 20000 / n), Y = x => 262 - x / top * 186; s.g.el.replaceChildren(); s.lb.el.replaceChildren();
        A.forEach((x, i) => { const cx = 30 + w * (i + 0.5), best = k === 1 && x === mx, r = CS.S('rect', { x: cx - bw / 2, y: Y(x), width: bw, height: Math.max(1, 262 - Y(x)), rx: 4 }, s.g.el); r.style.fill = best ? 'var(--red-e)' : k > 1 ? 'var(--blue-e)' : 'var(--orange-e)'; const t = CS.S('text', { x: cx, y: Y(x) - 8, 'text-anchor': 'middle', style: 'paint-order:stroke;stroke:var(--stage);stroke-width:4px;font:600 ' + (n > 14 ? 12 : 14) + 'px var(--mono);fill:var(--ink)' }, s.lb.el); t.textContent = (x / 100).toFixed(n > 14 && x >= 1000 ? 1 : 2); const u = CS.S('text', { x: cx, y: 282, 'text-anchor': 'middle', style: 'font:13px var(--sans);fill:var(--ink2)' }, s.g.el); u.textContent = '第 ' + (i + 1); });
        const y = Y(10000 / n); CS.S('line', { x1: 30, y1: y, x2: 950, y2: y, style: 'stroke:var(--ink2);stroke-width:1.4;stroke-dasharray:6 5' }, s.g.el);
        const yuan = x => (x / 100).toFixed(2) + ' 元', b = A.indexOf(mx); s.n.cap.label((k === 1 ? '这一次，每个人抢到的金额' : '拆 3000 个，每个位置平均抢到的金额') + '。虚线是人均 ' + (100 / n).toFixed(2) + ' 元'); api.stat('a', yuan(A[0])); api.stat('z', yuan(A[n - 1])); api.stat('m', k === 1 ? '第 ' + (b + 1) + ' 个' : v.w === 'raw' ? '总是第 1 个' : '每个位置差不多', v.w === 'raw' && k > 1 ? 'red' : 'green'); api.stat('s', yuan(sum / k));
        api.log(k === 1 ? '用整数的「分」来算，==一分钱都不会多，也不会少==。多点几次，再点「连拆 3000 个」。' : v.w === 'raw' ? '第一个人平均拿走一半，第二个人拿走剩下的一半……**最后一个人平均只有 ' + yuan(A[n - 1]) + '**。' : v.w === 'two' ? '每个位置的平均值都差不多，==先抢后抢没有区别==。' : '同样公平，但每一次的差距更大：有人几分钱，有人三四十元。');
      };
      s.open(1, v, api);
    },
    change(key, s, v, api) { s.open(s.d.cnt, v, api); }, tick() {},
  });

  /* ---------- 附近的人 ---------- */
  CS.demo('case-near', {
    type: 'sim', title: '站在格子边上，会漏掉谁', size: [980, 420], minW: 680, play: false, intro: '点击地图，换个地方站。圆圈是你想查的范围，每个方格是一个 GeoHash 格子，用的是真实的编码。',
    stats: [{ key: 'r', label: '圆圈里真正有', tone: 'blue' }, { key: 'h', label: '找到了', tone: 'green' }, { key: 'm', label: '漏掉了', tone: 'red' }, { key: 'c', label: '一共取出来算了', tone: 'orange' }],
    controls: [{ type: 'toggle', key: 'nb', label: '连周围 8 格一起查', value: false }, { type: 'seg', key: 'p', label: '格子', choices: [['5', '大，5 位'], ['6', '中，6 位'], ['7', '小，7 位']], value: '6' }, { type: 'range', key: 'r', label: '半径', min: 100, max: 900, step: 50, value: 400, fmt: v => v + ' 米' }, { type: 'button', label: '站到格子边上', act: (s, v, api) => { const c = s.cell(v, s.me.x, s.me.y); s.me = { x: CS.clamp(c.x + c.w - 6, 20, 960), y: CS.clamp(c.y + c.h * 0.5, 20, 400) }; if (c.x + c.w > 970) s.me.x = CS.clamp(c.x + 6, 20, 960); s.draw(v, api); } }],
    init(s, v, api) {
      const K = 980 / 4200, LAT = 31.2385, LON = 121.4517, kx = 4200 / 95200 / 980, ky = 1800 / 110900 / 420; let seed = 20261230; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
      s.geo = (x, y) => [LAT - y * ky, LON + x * kx]; s.cell = (v, x, y) => { const n = +v.p, lb = Math.ceil(5 * n / 2), tb = Math.floor(5 * n / 2), dw = 360 / 2 ** lb, dh = 180 / 2 ** tb, [la, lo] = s.geo(x, y), i = Math.floor((lo + 180) / dw), j = Math.floor((la + 90) / dh); return { i, j, dw, dh, x: (i * dw - 180 - LON) / kx, y: (LAT - ((j + 1) * dh - 90)) / ky, w: dw / kx, h: dh / ky }; };
      s.P = Array.from({ length: 300 }, () => ({ x: 8 + rnd() * 964, y: 8 + rnd() * 404 })); s.me = { x: 0, y: 0 }; const c0 = s.cell({ p: 6 }, 480, 210); s.me = { x: c0.x + c0.w - 14, y: c0.y + c0.h * 0.45 }; s.gb = s.group(0, 0, { layer: 'back' }); s.gf = s.group(0, 0); const hit = CS.S('rect', { x: 0, y: 0, width: 980, height: 420, style: 'fill:transparent;cursor:crosshair' }, s.group(0, 0, { layer: 'front' }).el); hit.addEventListener('click', e => { const b = hit.getBoundingClientRect(); s.me = { x: CS.clamp((e.clientX - b.left) / b.width * 980, 6, 974), y: CS.clamp((e.clientY - b.top) / b.height * 420, 6, 414) }; s.draw(v, api); });
      s.draw = (v, api) => {
        const o = s.cell(v, s.me.x, s.me.y), n = +v.p, R = v.r * K, B = s.gb.el, F = s.gf.el; B.replaceChildren(); F.replaceChildren(); const nb = v.nb ? 1 : 0;
        for (let a = -nb; a <= nb; a++) for (let b = -nb; b <= nb; b++) { const r = CS.S('rect', { x: o.x + a * o.w, y: o.y + b * o.h, width: o.w, height: o.h }, B); r.style.fill = a || b ? 'var(--yellow-f)' : 'var(--yellow-f)'; r.style.opacity = a || b ? 0.55 : 1; }
        const x0 = o.x - Math.ceil(o.x / o.w) * o.w, y0 = o.y - Math.ceil(o.y / o.h) * o.h, ln = (x1, y1, x2, y2) => CS.S('line', { x1, y1, x2, y2, style: 'stroke:var(--gray-e);stroke-width:' + (n === 7 ? 0.6 : 1.1) + ';opacity:.6' }, B); for (let x = x0; x <= 980; x += o.w) ln(x, 0, x, 420); for (let y = y0; y <= 420; y += o.h) ln(0, y, 980, y);
        CS.S('circle', { cx: s.me.x, cy: s.me.y, r: R, style: 'fill:var(--blue-e);fill-opacity:.08;stroke:var(--blue-e);stroke-width:2' }, B); let real = 0, got = 0, miss = 0, cand = 0, near = 1e9;
        s.P.forEach(p => { const c = s.cell(v, p.x, p.y), inC = Math.abs(c.i - o.i) <= nb && Math.abs(c.j - o.j) <= nb, d = Math.hypot(p.x - s.me.x, p.y - s.me.y), inR = d <= R; if (inR) real++; if (inC) cand++; if (inR && inC) got++; if (inR && !inC) { miss++; near = Math.min(near, d / K); } const t = inR ? (inC ? 'green' : 'red') : inC ? 'orange' : 'gray'; CS.S('circle', { cx: p.x, cy: p.y, r: inR ? 6 : 4, style: (inR ? 'fill:var(--' + t + '-e)' : 'fill:' + (inC ? 'var(--orange-f)' : 'var(--gray-f)') + ';stroke:var(--' + t + '-e);stroke-width:1.3') }, F); });
        const tag = (x, y, on) => { const [la, lo] = s.geo(x + o.w / 2, y + o.h / 2), t = CS.S('text', { x: CS.clamp(x + 7, 7, 900), y: CS.clamp(y + 17, 17, 412), style: 'font:' + (on ? 700 : 500) + ' 13px var(--mono);paint-order:stroke;stroke:var(--stage);stroke-width:4px;fill:' + (on ? 'var(--yellow-x)' : 'var(--ink3)') }, F); t.textContent = geohash(la, lo, n); }; if (n < 7) for (let x = x0 - (x0 > 0 ? o.w : 0); x < 980; x += o.w) for (let y = y0 - (y0 > 0 ? o.h : 0); y < 420; y += o.h) { if (x + o.w > 60 && y + o.h > 24) tag(x, y, Math.abs(x - o.x) < 1 && Math.abs(y - o.y) < 1); } else { const t = CS.S('text', { x: CS.clamp(o.x + o.w + 6, 7, 880), y: CS.clamp(o.y - 6, 16, 410), style: 'font:700 13.5px var(--mono);fill:var(--yellow-x);paint-order:stroke;stroke:var(--stage);stroke-width:4px' }, F), [la, lo] = s.geo(s.me.x, s.me.y); t.textContent = geohash(la, lo, 7); }
        CS.S('circle', { cx: s.me.x, cy: s.me.y, r: 9, style: 'fill:var(--ink);stroke:var(--stage);stroke-width:3' }, F); const W = Math.round(o.w / K), H = Math.round(o.h / K), sz = '每格大约 ' + W + ' × ' + H + ' 米';
        api.stat('r', real + ' 人'); api.stat('h', got + ' 人'); api.stat('m', miss + ' 人', miss ? 'red' : 'green'); api.stat('c', cand + ' 人', cand > 150 ? 'red' : 'orange');
        api.log(miss ? (nb ? sz + '，==比半径还小，9 格也盖不住这个圆==。换大一点的格子。' : '只查了自己这一格，红色的 ' + miss + ' 个人被漏掉了，==最近的一个离你只有 ' + Math.round(near) + ' 米==。打开「连周围 8 格一起查」。') : cand > 150 && real < cand / 3 ? sz + '，一个都没漏，但是取出来的 ' + cand + ' 人里，只有 ' + real + ' 人有用。格子太大了。' : sz + '，一个都没漏。300 个人里只算了 ' + cand + ' 个的距离。');
      }; s.draw(v, api);
    },
    change(key, s, v, api) { s.draw(v, api); }, tick() {},
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-mini-quest', {
    title: '三道小题，五次追问',
    rounds: [
      { q: '「群里有人发了一张二维码，说扫码领红包。扫过的人，账号都被别人登录了。」', opts: [
        { t: '扫码后必须在手机上点确认，确认页写明设备和地点；编号两分钟过期，只能用一次。', s: 2, big: '被骗的人少了九成', r: '==扫码只是表明身份，确认才是同意登录==。让用户看清楚自己在同意什么。' },
        { t: '把二维码的有效期缩短到 30 秒。', s: 1, big: '截图转发的失效了', r: '挡住了一部分。坏人可以做一个网页，实时换上最新的二维码。' },
        { t: '在群里发公告，提醒大家不要乱扫码。', s: 0, big: '第二天又有人中招', r: '不能指望每个人每次都很小心。' },
      ] },
      { q: '「10 个人抢 100 元，第一个人经常拿走五六十，后面的人只有几分钱。」', opts: [
        { t: '每次的上限改成剩余平均值的两倍，下限 0.01 元，用整数的分来算。', s: 2, big: '每个位置平均 10 元', r: '==先抢后抢的期望完全一样==，拆的时候现算，不用提前存。' },
        { t: '发红包时就随机切成 10 份，存起来，谁来都拿下一份。', s: 1, big: '公平，但要多存很多数据', r: '结果同样公平，过程也简单。只是大量没人抢完的红包，会一直占着空间。' },
        { t: '每个人平均 10 元。', s: 0, big: '群里没人说话了', r: '绝对公平，但是没有了惊喜，这个功能也就没意思了。' },
      ] },
      { q: '「500 人的群抢 10 个红包，结果拆出了 13 份。」', opts: [
        { t: '用 Lua 脚本，把检查名额、减一、记录谁抢到，放在一起原子地执行。', s: 2, big: '刚好 10 份', r: '==检查和修改之间，不能让别人插进来==。没抢到的 490 个人，立刻就能得到答复。' },
        { t: '用数据库的行锁，一个一个地处理。', s: 1, big: '不多发了，要等 5 秒', r: '结果正确。只是 500 个人排队等同一把锁，最后一个人等了很久，才知道自己没抢到。' },
        { t: '先查一下还剩几个，大于 0 就让他拆。', s: 0, big: '还是 13 份', r: '好几个人同时看到「还剩 1 个」，然后都去拆了。这正是原来的写法。' },
      ] },
      { q: '「查一公里内的人，数据库要给两千万个人都算一次距离。」', opts: [
        { t: '用 GeoHash 切成格子，查自己和周围 8 格，再对取出来的人精确计算距离。', s: 2, big: '两千万变成几百个', r: '==先用便宜的办法排除绝大多数，再对剩下的精确计算==。' },
        { t: '用经度和纬度的范围，先框出一个正方形。', s: 1, big: '还要扫描几十万行', r: '方向是对的。可是两个范围条件，索引只能用好一个，从南到北一长条的人都要看一遍。' },
        { t: '提前算好每两个人之间的距离。', s: 0, big: '200 万亿个距离', r: '两千万乘以两千万，再除以二。而且人一走动就全都要重算。' },
      ] },
      { q: '「有用户说，马路对面的朋友，明明只有 20 米，附近的人里却没有他。」', opts: [
        { t: '两个人在格子边界的两边。把周围 8 个格子一起查，并保证格子边长不小于查询半径。', s: 2, big: '马上就看到了', r: '==离得近，编码不一定像==。查 9 格是这个办法必不可少的一部分。' },
        { t: '把格子换成更大的一级。', s: 1, big: '这次有了，换个地方又没有', r: '边界变少了，但是没有消失。站在大格子的边上，还是一样会漏。' },
        { t: '让用户刷新一下定位。', s: 0, big: '还是没有', r: '定位没有错，两个人确实在两个不同的格子里。' },
      ] },
    ],
    end: '扫码要确认，红包看期望，附近查九格。',
  });
})();
