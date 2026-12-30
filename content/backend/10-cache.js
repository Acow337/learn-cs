(() => {
  const CS = window.CS, { el, inline, esc } = CS;

  CS.chapter({
    id: 'cache', line: 'B', no: 10, freq: 3,
    name: '缓存三大坑、一致性与分布式锁', short: '缓存三大坑', en: 'Caching Pitfalls, Consistency & Locks', kw: '缓存穿透 缓存击穿 缓存雪崩 布隆过滤器 互斥锁 逻辑过期 随机过期时间 双写一致性 延迟双删 Cache Aside binlog Canal 分布式锁 SETNX Redisson 看门狗 Redlock 多级缓存',
    sum: '亲手把数据库打挂一次，再一个一个加上防护。',
    lead: '加缓存很简单，加对很难。缓存把 95% 的请求挡在数据库前面，也就意味着==一旦它失灵，数据库会瞬间承受 20 倍的流量==。这一站讲三种失灵方式、缓存和数据库怎么保持一致，以及怎么用 Redis 实现一把可靠的锁。',
    tldr: [
      '**穿透**：查==不存在==的数据，缓存永远不命中。用**布隆过滤器**或缓存空值。',
      '**击穿**：==一个热点 key== 过期的瞬间，大量请求同时重建。用**互斥锁**或逻辑过期。',
      '**雪崩**：==大量 key 同时过期==，或 Redis 宕机。用**随机过期时间**、高可用、限流降级。',
      '布隆过滤器：说不存在就==一定不存在==，说存在==可能误判==；不能直接删除元素。',
      '一致性首选：**先更新数据库，再删除缓存**，加过期时间兜底，删除失败要重试。',
      '是**删除**缓存而不是更新：避免并发覆盖，也避免写了没人读。',
      '分布式锁四要素：{SET key 唯一值 NX EX}、Lua 校验后删除、自动续期、业务幂等。',
      'Redis 锁在主从切换时可能失效；要求绝对正确时用 etcd / ZooKeeper 加 **fencing token**。',
    ],
    body: String.raw`
## 三种失灵方式

每个包代表 1000 QPS，数据库最多承受 5000 QPS。先不开防护，看数据库怎么被打挂；再打开防护对比。

@demo cache-fail

| | 穿透 | 击穿 | 雪崩 |
|---|---|---|---|
| 本质 | 数据根本不存在 | 单个热点失效 | 大面积失效 |
| 典型场景 | 恶意请求不存在的 id | 秒杀商品、热搜 | 批量预热时设了相同的过期时间；Redis 宕机 |
| 首选方案 | 参数校验 + 布隆过滤器 | 互斥锁或逻辑过期 | 过期时间加随机值 |
| 其他手段 | 缓存空值（过期时间要短） | 热点永不过期，后台异步更新 | 多级缓存、限流、熔断、集群高可用 |

### 互斥锁和逻辑过期怎么选

| | 互斥锁 | 逻辑过期 |
|---|---|---|
| 做法 | 只有拿到锁的去查库，其余等待后重试 | 不设真正的过期时间，值里存一个过期时刻；发现过期后由一个线程异步重建，==其他人先用旧值== |
| 一致性 | 好 | 重建期间读到旧数据 |
| 可用性 | 等待期间延迟升高 | 始终立即返回 |

~~~java 互斥锁重建缓存
String v = redis.get(key);
if (v != null) return v;
if (redis.set(lockKey, uuid, "NX", "EX", 10)) {       // 只有一个线程能进来
  try {
    v = redis.get(key);                               // 双重检查：可能别人刚建好
    if (v == null) { v = db.query(id); redis.set(key, v, "EX", 600 + random(300)); }
  } finally { unlock(lockKey, uuid); }
} else { Thread.sleep(50); return get(key); }         // 稍等再试
~~~

## 布隆过滤器

用一个很长的 bit 数组和几个哈希函数，回答「这个东西存在过吗」。先添加几个，再查一些没加过的，直到遇到误判。

@demo bloom

- 为什么「不存在」一定准确：只要有一位是 0，说明它从没被加进来过。
- 为什么「存在」可能误判：那几位可能是==被别的元素分别置成 1 的==。
- 不能删除：把某一位改回 0 会影响共用这一位的其他元素。需要删除就用**计数布隆过滤器**或**布谷鸟过滤器**。
- 1 亿个元素、误判率 1%，只需要约 **114 MB**，7 个哈希函数。

> 误判率 p ≈ (1 − e^(−kn/m))^k，最佳哈希函数个数 k = (m/n) × ln 2

## 缓存和数据库怎么保持一致

两步操作不是原子的，并发时总有机会错位。四种做法各看一遍。

@demo cache-db

:::key 推荐做法
**先更新数据库，再删除缓存**（Cache Aside）。理论上仍有不一致的窗口，但需要同时满足：缓存恰好失效、读请求查库在写之前、而写缓存又在删除之后。==读库通常比写库快得多，所以概率很低==。

再加三道保险：设置过期时间兜底；删除失败时通过消息队列或订阅 binlog 重试；从库有延迟时，读请求重建缓存要读主库或延迟双删。
:::

**为什么是删除，不是更新？** 两个写请求并发时，更新缓存的顺序可能和更新数据库相反，留下脏数据；而且缓存的值常常要经过复杂计算，写了却没人读就白算了。

如果业务要求强一致，==就不该用缓存==，或者用读写锁把读写串行化，代价是性能。

## 用 Redis 实现分布式锁

从最简单的写法开始，每一版都解决上一版的漏洞。

@demo dlock

~~~lua 释放锁：判断和删除必须是原子的
if redis.call('GET', KEYS[1]) == ARGV[1] then   -- 确认是我加的锁
  return redis.call('DEL', KEYS[1])
else
  return 0
end
~~~

:::deep Redis 锁真的可靠吗
还有两个漏洞是单靠 Redis 解决不了的：

1. **主从切换**：锁写进主节点，还没同步到从节点就宕机，新主上没有这把锁，另一个客户端又能加锁成功。
2. **进程暂停**：客户端拿到锁后遇到长时间 GC，醒来时锁早已过期，它却不知道，继续写数据。

**Redlock** 向 5 个独立的 Redis 加锁，过半成功才算拿到，能缓解第一个问题；但 Martin Kleppmann 指出它依赖各机器时钟准确，也解决不了第二个问题。真正严谨的做法是 **fencing token**：==每次加锁得到一个递增的编号，存储端拒绝编号更小的写入==。

实践中的分寸：为了**效率**（避免重复计算），单个 Redis 锁足够；为了**正确性**（扣钱、发货），数据库的唯一约束、乐观锁或状态机才是最后一道防线。
:::
`,
    myths: [
      { s: '布隆过滤器判断某个元素存在，那它就一定存在。', v: false, w: '反过来才对：判断==不存在==时一定不存在；判断存在时有一定概率误判。' },
      { s: '缓存击穿和缓存雪崩是一回事，只是叫法不同。', v: false, w: '击穿是**一个**热点 key 失效，重点是防止重复重建；雪崩是**大量** key 同时失效或缓存服务整体不可用，重点是打散过期时间和保护数据库。' },
      { s: '延迟双删能保证缓存和数据库强一致。', v: false, w: '延迟的时间是估算的，第二次删除之前仍可能读到旧值，第二次删除本身也可能失败。它只是缩小了不一致的窗口。' },
      { s: '分布式锁设置了过期时间，就不会出问题了。', v: false, w: '业务执行时间超过过期时间，锁会提前释放，别人就能进来。需要自动续期；释放时还必须校验是不是自己的锁。' },
    ],
    qa: [
      { lv: 3, q: '什么是缓存穿透、击穿、雪崩？怎么解决？', a: '- **穿透**：查询不存在的数据，请求每次都落到数据库。解决：参数校验、布隆过滤器、缓存空值\n- **击穿**：某个热点 key 过期的瞬间，大量并发请求同时查库。解决：互斥锁、逻辑过期、热点不过期\n- **雪崩**：大量 key 同时过期或 Redis 宕机。解决：随机过期时间、集群高可用、多级缓存、限流降级', f: [
        { q: '缓存空值有什么问题？', a: '攻击者每次换一个不存在的 id，会存下大量无用的空值占满内存，所以==过期时间要短==（几十秒到几分钟）。另外，数据后来真的创建了，要记得删掉空值缓存。' },
        { q: '布隆过滤器里的数据怎么初始化和更新？', a: '启动时离线全量导入，新增数据时同步写入。因为不支持删除，数据大量删除后误判会增多，需要定期重建，用新的替换旧的。' },
        { q: 'Redis 整个挂了，怎么保证系统不崩？', a: '事前：哨兵或集群、持久化。事中：客户端熔断，请求走本地缓存，对数据库的访问做**限流**，超出部分直接返回降级内容。事后：快速恢复数据，==逐步放量==，先预热再开放全部流量。' },
      ] },
      { lv: 3, q: '如何保证缓存和数据库的一致性？', a: '常用 Cache Aside：读时先读缓存，没有再读库并回填；写时==先更新数据库，再删除缓存==。\n\n配合过期时间兜底。删除失败的处理：发送到消息队列重试，或用 Canal 订阅 binlog，由独立的程序删除缓存，对业务代码无侵入。\n\n这保证的是最终一致，不是强一致。', f: [
        { q: '为什么不先删除缓存，再更新数据库？', a: '删除后、更新前的间隙里，另一个读请求会把==旧值==重新写回缓存，然后数据库才更新，之后缓存一直是旧的，直到过期。由于写库比读库慢，这个窗口很容易命中。' },
        { q: '延迟双删中的延迟时间怎么定？', a: '要大于「一次读请求查库并写入缓存的时间」，如果读从库，还要加上主从延迟，一般几百毫秒到 1 秒。因为难以估准，更推荐订阅 binlog 的方案。' },
      ] },
      { lv: 3, q: '怎么用 Redis 实现分布式锁？', a: '1. 加锁：{SET lock 唯一标识 NX EX 30}，一条命令完成，保证原子性\n2. 解锁：Lua 脚本先比较唯一标识再删除，防止误删别人的锁\n3. 续期：后台线程（看门狗）每隔 10 秒把过期时间重置为 30 秒\n4. 可重入：用 Hash 记录持有者和重入次数\n\nJava 直接用 Redisson，以上都已实现。', f: [
        { q: 'Redisson 的看门狗在什么情况下不生效？', a: '如果加锁时**显式指定了租约时间**（{lock(10, SECONDS)}），就不会自动续期。只有用 {lock()} 不传时间，才会启用看门狗，默认 30 秒，每 10 秒续一次。' },
        { q: '用 Redis、ZooKeeper、数据库做分布式锁，各有什么优劣？', a: '- Redis：性能最高；主从切换可能丢锁\n- ZooKeeper / etcd：基于一致性协议，更可靠；用临时节点或租约，客户端断开自动释放；用顺序节点避免惊群。性能较低，要维护额外组件\n- 数据库：唯一索引或 FOR UPDATE，最简单；性能差，要自己处理过期' },
      ] },
      { lv: 2, q: '本地缓存和 Redis 怎么配合？', a: '多级缓存：先查进程内的 Caffeine（纳秒级），再查 Redis，最后查数据库。适合访问量极高、变化少、允许短暂不一致的数据。\n\n难点是多个实例之间的一致性：设置很短的过期时间（几秒），或用 Redis 发布订阅、消息队列广播失效通知。' },
      { lv: 2, q: '缓存有哪几种读写模式？', a: '- **Cache Aside**：应用自己维护缓存和数据库，最常用\n- **Read / Write Through**：应用只和缓存打交道，由缓存层同步读写数据库\n- **Write Behind**：只写缓存，异步批量刷到数据库；写入性能最高，但宕机会丢数据。操作系统的页缓存、MySQL 的 Buffer Pool 就是这个思路' },
    ],
    refs: [['Redis 文档：分布式锁', 'https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/'], ['Martin Kleppmann：How to do distributed locking', 'https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html'], ['antirez：Is Redlock safe?', 'http://antirez.com/news/101'], ['Scaling Memcache at Facebook', 'https://www.usenix.org/conference/nsdi13/technical-sessions/presentation/nishtala'], ['Azure 架构中心：Cache-Aside 模式', 'https://learn.microsoft.com/en-us/azure/architecture/patterns/cache-aside']],
  });

  /* ---------- 三大坑 ---------- */
  CS.demo('cache-fail', {
    type: 'sim', title: '把数据库打挂', size: [920, 420],
    stats: [{ key: 'hit', label: '缓存命中率', tone: 'green' }, { key: 'db', label: '数据库 QPS', tone: 'orange' }, { key: 'st', label: '数据库状态' }, { key: 'bad', label: '失败的请求', tone: 'red' }],
    controls: [{ type: 'seg', key: 'm', label: '场景', choices: [['pen', '穿透'], ['bd', '击穿'], ['ava', '雪崩']], reset: true }, { type: 'toggle', key: 'on', label: '开启防护', value: false, reset: true }],
    intro: '',
    init(s, v) {
      const d = (s.d = { t: 0, acc: 0, q: [], hits: [], bad: 0, down: 0, hot: 0, h: [], last: 0, blk: 0, fly: 0 }), N = 40;
      s.n.u = s.host(66, 116, 'user', { label: '用户', tone: 'blue', k: 1.1 }); if (v.m === 'pen' && v.on) s.n.f = s.host(236, 116, 'shield', { label: '布隆过滤器', tone: 'purple', k: 1.05 }); s.n.r = s.host(420, 116, 'cache', { label: 'Redis', tone: 'red', k: 1.2 }); s.n.db = s.host(790, 116, 'db', { label: '数据库', sub: '上限 5000 QPS', tone: 'blue', k: 1.35 });
      s.link(s.n.u, s.n.r, { dash: true }); s.link(s.n.r, s.n.db, { dash: true });
      d.k = Array.from({ length: N }, (_, i) => { const r = CS.S('rect', { x: 512 + (i % 10) * 15, y: 164 + Math.floor(i / 10) * 15, width: 12, height: 12, rx: 2, class: 'bx' }, CS.S('g', {}, s.mid)); let exp = 1e9; if (v.m === 'ava') exp = v.on ? 1 + (i * 7 % N) * 0.62 + Math.random() : 5; if (v.m === 'bd' && i === 0) exp = 4; return { r, exp, load: 0 }; });
      s.text(512, 150, v.m === 'bd' ? '缓存里的 key，左上角是热点' : '缓存里的 40 个 key', { size: 12.5, anchor: 'start', cls: 'mut' });
      [['blue', '普通请求'], v.m === 'pen' ? ['red', '查不存在的数据'] : v.m === 'bd' ? ['purple', '查热点 key'] : null, ['orange', '没命中，去查数据库']].filter(Boolean).forEach(([c, t], i) => { s.group(36 + i * 160, 34).tone(c).el.append(CS.S('circle', { r: 8, class: 'bx solid' })); s.text(50 + i * 160, 34, t, { size: 13, anchor: 'start' }); });
      d.p = s.plot(62, 272, 820, 104, { xmax: 20, ymax: 15, yt: [0, 5, 10, 15], yu: 'k', yl: '数据库 QPS', xl: '最近 20 秒' }); d.p.line('cap', 'red', { dash: true, lw: 1.8 }); d.p.L.cap.pts = [[0, 5], [20, 5]]; d.p.draw('cap'); d.p.line('q', 'orange', { lw: 2.8 }); s.n.say = s.text(790, 218, '', { size: 14.5, weight: 700 });
    },
    tick(s, dt, v, api) {
      const d = s.d, N = 40, lin = { ease: CS.EASE.lin, w: 17, h: 17, r: 9, pad: 0 }; d.t += dt; d.acc += dt * 13;
      const query = (key, slow) => { // 到达数据库
        d.q.push(d.t); if (d.t < d.down) { d.bad++; s.cross(752, 92 + Math.random() * 40).out(400); return; }
        if (key >= 0) { const k = d.k[key]; k.load = Math.max(k.load, d.t); s.wait(slow ? 1300 : 500).then(() => { if (d !== s.d) return; k.load = 0; if (d.t >= d.down) k.exp = d.t + (v.m === 'bd' ? 6 : v.on ? 20 + Math.random() * 12 : 12); }); }
      };
      while (d.acc >= 1) {
        d.acc--; const none = v.m === 'pen' && Math.random() < 0.55, key = none ? -1 : v.m === 'bd' && Math.random() < 0.85 ? 0 : Math.floor(Math.random() * N), y = 116 + (Math.random() - 0.5) * 26;
        const arrive = () => { if (d !== s.d) return; const k = d.k[key], old = v.m === 'bd' && v.on && key === 0 && k.load, ok = !none && (k.exp > d.t || old); d.hits.push(ok ? 1 : 0); if (d.hits.length > 40) d.hits.shift(); if (ok) return; if (v.m === 'bd' && v.on && key === 0) k.load = d.t; s.fly([446, y], [756, y], { tone: 'orange', ms: 460, ...lin }).then(() => d === s.d && query(key, v.m === 'bd' && key === 0)); };
        if (none && v.on) { s.fly([92, y], [212, y], { tone: 'red', ms: 300, ...lin }).then(() => { if (d !== s.d) return; if (Math.random() < 0.03) s.fly([260, y], [394, y], { tone: 'red', ms: 330, ...lin }).then(arrive); else d.blk++; }); }
        else s.fly([92, y], [394, y], { tone: none ? 'red' : v.m === 'bd' && key === 0 ? 'purple' : 'blue', ms: 620, ...lin }).then(arrive);
      }
      d.q = d.q.filter(t => t > d.t - 1); const qps = d.q.length; if (d.t >= d.down) { d.hot = qps > 5 ? d.hot + dt : Math.max(0, d.hot - dt * 2); if (d.hot > 1.1) { d.down = d.t + 4.5; d.hot = 0; d.dn = (d.dn || 0) + 1; } }
      const down = d.t < d.down; if (d.dz !== down) { d.dz = down; s.n.db.tone(down ? 'red' : 'blue').label(down ? '数据库宕机' : '数据库'); s.n.say.label(down ? '重启中……' : '').tone('red'); if (down) s.n.db.shake(); }
      d.k.forEach(k => { const t = k.load ? 'yellow' : k.exp > d.t ? 'green' : 'gray'; if (k.tn !== t) { k.tn = t; k.r.parentNode.setAttribute('class', 't-' + t); } });
      if (d.t - d.last > 0.2) { d.last = d.t; d.h.push([d.t, qps]); while (d.h[0][0] < d.t - 20) d.h.shift(); d.p.L.q.pts = d.h.map(([t, y]) => [t - d.t + 20, y]); d.p.draw('q'); }
      api.stat('hit', d.hits.length ? Math.round((d.hits.reduce((a, b) => a + b, 0) / d.hits.length) * 100) + '%' : '–'); api.stat('db', qps + ' k'); api.stat('st', down ? '宕机' : qps > 5 ? '过载' : '正常'); api.stat('bad', d.bad + ' k');
      const M = { pen: ['一半以上的请求查的是根本不存在的数据。缓存里没有，数据库里也没有，==所以永远不会被缓存==，每一次都打到数据库。', '布隆过滤器在最前面拦住了绝大多数不存在的请求，只有约 3% 的误判漏过去。缓存里的数据完全没变，数据库却安全了。'], bd: ['注意左上角那一格。热点 key 过期后，重建需要 1 秒多，==这段时间里所有请求都发现缓存是空的，一起冲向数据库==，做着完全相同的查询。', '同一时刻只允许一个请求去重建（黄色），其余的先返回旧值或稍等重试。数据库只多了一次查询。'], ava: ['所有 key 设置了相同的过期时间。==同一秒全部变灰，流量一次性压到数据库==。而且重建后又会同时过期，一波接一波。', '过期时间加上随机值，灰格子零星出现，数据库的压力被均匀摊开。'] }[v.m][v.on ? 1 : 0]; if (M !== d.m) { d.m = M; api.log(M); }
    },
  });

  /* ---------- 布隆过滤器 ---------- */
  CS.demo('bloom', {
    type: 'widget', title: '布隆过滤器', intro: '64 个 bit，3 个哈希函数。真实场景会用几亿个 bit。',
    mount(root) {
      const M = 64, K = 3, bits = Array(M).fill(0), set = new Set();
      const h = (str, seed) => { let x = 2166136261 ^ (seed * 16777619); for (const c of str) { x ^= c.codePointAt(0); x = Math.imul(x, 16777619); } x ^= x >>> 15; x = Math.imul(x, 2246822519); x ^= x >>> 13; return (x >>> 0) % M; }, pos = t => Array.from({ length: K }, (_, i) => h(t, i * 97 + 13));
      const inp = el('input', { type: 'text', value: 'user:42', maxlength: 24 }), grid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(30px,1fr))', gap: '4px', margin: '6px 0 14px' } }), out = el('p', { style: { margin: 0, minHeight: '54px' } }), info = el('div.w-grid');
      const draw = (hl = [], tone = 'yellow') => { grid.textContent = ''; bits.forEach((b, i) => { const on = hl.includes(i); grid.append(el('span' + (on ? '.t-' + tone : b ? '.t-blue' : ''), { style: { textAlign: 'center', padding: '5px 0', borderRadius: '4px', font: '700 15px/1.3 var(--mono)', border: '1.5px solid ' + (on || b ? 'var(--e)' : 'var(--rule)'), background: on || b ? 'var(--f)' : 'transparent', color: b || on ? 'var(--x)' : 'var(--ink3)' } }, String(b))); }); const n = set.size, p = Math.pow(1 - Math.exp((-K * n) / M), K); info.innerHTML = '<div class="w-cell"><span>已添加</span><b>' + n + ' 个</b></div><div class="w-cell"><span>为 1 的 bit</span><b>' + bits.filter(Boolean).length + ' / 64</b></div><div class="w-cell t-red"><span>理论误判率</span><b>' + (p * 100).toFixed(1) + '%</b></div>'; };
      const add = t => { if (!t) return; set.add(t); const p = pos(t); p.forEach(i => (bits[i] = 1)); draw(p, 'yellow'); out.innerHTML = inline('添加 {' + t + '}：三个哈希函数算出位置 **' + p.join('、') + '**，把它们置为 1。原始数据==并没有保存==。'); };
      const ask = t => { const p = pos(t), z = p.filter(i => !bits[i]), hit = !z.length, fp = hit && !set.has(t); draw(p, hit ? (fp ? 'red' : 'green') : 'orange'); out.innerHTML = inline('查询 {' + t + '}：位置 **' + p.join('、') + '**。' + (!hit ? '第 ' + z[0] + ' 位是 0，==一定不存在==，直接拒绝，不用查缓存和数据库。' : fp ? '三位都是 1，判断为「可能存在」。但它==从来没被添加过==，这些位是别的元素置 1 的，这就是**误判**。' : '三位都是 1，可能存在，放行去查缓存。')); return fp; };
      let c = 100; const b = (t, f, tone) => el('button.d-btn' + (tone ? '.t-' + tone : ''), { type: 'button', onclick: f }, t);
      const chips = el('div.w-chips', el('button', { type: 'button', onclick: () => add(inp.value.trim()) }, '添加它'), el('button', { type: 'button', onclick: () => ask(inp.value.trim()) }, '查询它'), el('button', { type: 'button', onclick: () => { for (let i = 0; i < 5; i++) add('user:' + ++c); out.innerHTML = inline('一次添加了 5 个用户。为 1 的 bit 越来越多，误判率跟着上升。'); draw(); } }, '再添加 5 个用户'), el('button', { type: 'button', onclick: () => { for (let i = 0; i < 4000; i++) { const t = 'ghost:' + Math.floor(Math.random() * 1e5); if (pos(t).every(q => bits[q])) { inp.value = t; ask(t); return; } } out.innerHTML = inline('找了 4000 个都没有误判，先多添加一些元素再试。'); } }, '帮我找一个误判'));
      root.append(el('div.w-row', el('label.w-in', { style: { flex: '1 1 220px' } }, '元素', inp)), chips, grid, info, out); info.style.marginBottom = '12px'; for (let i = 0; i < 6; i++) { const t = 'user:' + ++c; set.add(t); pos(t).forEach(q => (bits[q] = 1)); } draw(); out.innerHTML = inline('已经预先添加了 6 个用户。试试查询 {user:42}，再查 {user:101}。');
    },
  });

  /* ---------- 双写一致性 ---------- */
  CS.demo('cache-db', {
    title: '数据库从 1 改成 2，缓存里会是什么', size: o => [920, { upd: 460, del1: 442, side: 424, bin: 388 }[o.m]],
    options: [{ key: 'm', label: '做法', choices: [['upd', '更库 → 更缓存'], ['del1', '删缓存 → 更库'], ['side', '更库 → 删缓存'], ['bin', '订阅 binlog']] }],
    intro: '竖线颜色表示当前存的值：蓝色是旧值，绿色是新值，红色是错误的旧值，灰色是空。',
    setup(s, o) { const b = o.m === 'bin'; s.d.q = s.seq([{ id: 'a', x: 110, label: o.m === 'upd' ? '写请求 A' : b ? '写请求' : '写请求', side: -1, tone: 'purple', w: 92 }, { id: 'c', x: 350, label: '缓存', side: 1, tone: 'red', w: 80 }, { id: 'd', x: 590, label: '数据库', side: 1, tone: 'blue', w: 84 }, { id: 'b', x: 820, label: o.m === 'upd' ? '写请求 B' : b ? 'Canal' : '读请求', side: 1, tone: 'orange', w: 92 }], { slope: 8, gap: 26 }); s.d.q.state('c', o.m === 'side' ? '空' : '1', o.m === 'side' ? 'gray' : 'blue'); s.d.q.state('d', '1', 'blue'); s.d.q.y += 28; s.end = (t, tone) => { const n = s.text(460, s.h - 20, t, { size: 16.5, weight: 700, tone, cls: 'halo' }); if (!s.instant) n.pop(); }; },
    steps: o => ({
      upd: [
        { t: '两个写请求几乎同时到来', d: 'A 要改成 2，B 要改成 3。A 先更新了数据库，B 随后更新，数据库最终是 3，正确。', async run(s) { const q = s.d.q; await q.msg('a', 'd', 'UPDATE = 2', { tone: 'purple' }); q.state('d', '2', 'green'); await q.adv(30); await q.msg('b', 'd', 'UPDATE = 3', { tone: 'orange' }); q.state('d', '3', 'green'); await q.adv(30); } },
        { t: 'B 先更新缓存', d: '缓存变成 3，此刻一致。', async run(s) { const q = s.d.q; await q.msg('b', 'c', 'SET 3', { tone: 'orange' }); q.state('c', '3', 'green'); await q.adv(30); } },
        { t: 'A 因为网络慢，晚一步才更新缓存', d: '==缓存被改回 2==，数据库是 3，之后一直不一致，直到过期。所以不要用「更新缓存」，要用「删除缓存」。', async run(s) { const q = s.d.q; await q.msg('a', 'c', 'SET 2（迟到）', { tone: 'red' }); q.state('c', '2', 'red'); await q.adv(30); await q.adv(40); s.end('数据库 3，缓存 2，长期不一致', 'red'); } },
      ],
      del1: [
        { t: '写请求先删除缓存', d: '接着准备更新数据库。', async run(s) { const q = s.d.q; await q.msg('a', 'c', 'DEL', { tone: 'purple' }); q.state('c', '空', 'gray'); await q.adv(30); } },
        { t: '读请求趁虚而入', d: '缓存没有，去数据库读到==旧值 1==，又写回缓存。读操作很快，这个空档很容易撞上。', async run(s) { const q = s.d.q; await q.msg('b', 'c', 'GET → 空', { tone: 'orange', gap: 14 }); await q.msg('b', 'd', 'SELECT', { tone: 'orange', gap: 6 }); await q.msg('d', 'b', '1', { tone: 'blue', gap: 14 }); await q.msg('b', 'c', 'SET 1', { tone: 'red' }); q.state('c', '1', 'red'); await q.adv(30); } },
        { t: '写请求这时才更新完数据库', d: '数据库变成 2，==缓存却留着旧值 1，直到过期==。可以在更新后等几百毫秒再删一次（延迟双删），但时间很难估准。', async run(s) { const q = s.d.q; await q.msg('a', 'd', 'UPDATE = 2', { tone: 'purple' }); q.state('d', '2', 'green'); await q.adv(30); await q.adv(30); s.end('数据库 2，缓存 1，长期不一致', 'red'); } },
      ],
      side: [
        { t: '正常情况：先更新数据库，再删除缓存', d: '更新和删除之间，读请求会读到几毫秒的旧值，之后就一致了。绝大多数业务可以接受。下面看它理论上的漏洞，条件是==缓存恰好刚过期==。', async run(s) { const q = s.d.q; await q.msg('b', 'c', 'GET → 空', { tone: 'orange', gap: 14 }); await q.msg('b', 'd', 'SELECT', { tone: 'orange', gap: 6 }); await q.msg('d', 'b', '读到 1', { tone: 'blue' }); } },
        { t: '写请求在这个间隙完成了全部操作', d: '更新数据库、删除缓存都做完了。', async run(s) { const q = s.d.q; await q.msg('a', 'd', 'UPDATE = 2', { tone: 'purple' }); q.state('d', '2', 'green'); await q.adv(30); await q.msg('a', 'c', 'DEL', { tone: 'purple' }); } },
        { t: '读请求这才把旧值写进缓存', d: '出现不一致。但它要求==一次写库 + 删缓存，比读请求写一次缓存还要快==。写库要加锁、刷日志，通常慢得多，所以概率极低，再加过期时间兜底即可。', async run(s) { const q = s.d.q; await q.msg('b', 'c', 'SET 1（很晚）', { tone: 'red' }); q.state('c', '1', 'red'); await q.adv(30); await q.adv(30); s.end('理论上会发生，实际概率很低', 'yellow'); } },
      ],
      bin: [
        { t: '业务代码只管更新数据库', d: '完全不用关心缓存，代码最干净。', async run(s) { const q = s.d.q; await q.msg('a', 'd', 'UPDATE = 2', { tone: 'purple' }); q.state('d', '2', 'green'); await q.adv(30); } },
        { t: 'Canal 伪装成从库，收到 binlog', d: '数据库的每一次变更都会出现在 binlog 里，一条不漏，而且==顺序和数据库提交顺序完全一致==。', async run(s) { const q = s.d.q; await q.msg('d', 'b', 'binlog：1 → 2', { tone: 'blue', pk: 'binlog' }); } },
        { t: '第一次删除失败了', d: '网络抖动。消息没有确认，会被重新投递。', async run(s) { const q = s.d.q; await q.msg('b', 'c', 'DEL', { tone: 'orange', lost: 0.5 }); } },
        { t: '自动重试，直到成功', d: '保证最终一致。代价是多维护一套组件，以及几十到几百毫秒的延迟。', async run(s) { const q = s.d.q; await q.msg('b', 'c', 'DEL（重试）', { tone: 'green' }); q.state('c', '空', 'gray'); await q.adv(30); await q.adv(30); s.end('最终一致，业务零侵入', 'green'); } },
      ],
    }[o.m]),
  });

  /* ---------- 分布式锁 ---------- */
  CS.demo('dlock', {
    title: '一把锁的四次进化', size: o => [920, { nx: 386, ex: 498, id: 432, dog: 488 }[o.m]],
    options: [{ key: 'm', label: '版本', choices: [['nx', 'SETNX'], ['ex', '加过期时间'], ['id', '加唯一标识'], ['dog', '加看门狗']] }],
    intro: '三个服务抢同一把锁，保证同一时刻只有一个在处理库存。',
    setup(s) { s.d.q = s.seq([{ id: 'a', x: 130, label: '服务 A', side: -1, tone: 'blue', w: 86 }, { id: 'r', x: 420, label: 'Redis', side: 1, tone: 'red', w: 80 }, { id: 'b', x: 680, label: '服务 B', side: 1, tone: 'orange', w: 86 }, { id: 'c', x: 850, label: '服务 C', side: 1, tone: 'purple', w: 86 }], { slope: 10, gap: 22 }); s.d.q.state('r', '无锁', 'gray'); s.end = (t, tone) => { const n = s.text(460, s.h - 18, t, { size: 16, weight: 700, tone, cls: 'halo' }); if (!s.instant) n.pop(); }; },
    steps: o => ({
      nx: [
        { t: 'A 执行 SETNX 成功，拿到锁', d: '{SETNX} 表示「不存在才设置」，由于 Redis 单线程执行命令，同时来多少人都只有一个成功。', async run(s) { const q = s.d.q; await q.msg('a', 'r', 'SETNX lock 1', { tone: 'blue' }); q.state('r', '被占用', 'green'); await q.adv(30); await q.msg('r', 'a', '1（成功）', { tone: 'green' }); q.state('a', '处理中', 'green'); } },
        { t: 'B 来抢，失败', d: '锁生效了。', async run(s) { const q = s.d.q; await q.msg('b', 'r', 'SETNX lock 1', { tone: 'orange' }); await q.msg('r', 'b', '0（失败）', { tone: 'red' }); } },
        { t: 'A 突然宕机，还没来得及删锁', d: '==锁永远留在那里==，所有服务再也拿不到，只能人工删除。', async run(s) { const q = s.d.q; q.state('a', '宕机', 'red'); await q.adv(30); await q.msg('b', 'r', 'SETNX lock 1', { tone: 'orange' }); await q.msg('r', 'b', '0（永远失败）', { tone: 'red' }); s.end('漏洞：持有者宕机后死锁', 'red'); } },
      ],
      ex: [
        { t: '加锁时带上过期时间', d: '必须写成一条命令 {SET lock 1 NX EX 10}。如果拆成 {SETNX} 和 {EXPIRE} 两条，中间宕机仍会死锁。', async run(s) { const q = s.d.q; await q.msg('a', 'r', 'SET lock 1 NX EX 10', { tone: 'blue' }); q.state('r', 'A 的锁', 'blue'); await q.adv(30); q.state('a', '处理中', 'green'); await q.adv(20); } },
        { t: 'A 的业务执行了 15 秒，锁在第 10 秒过期', d: 'A 毫不知情，B 顺利拿到锁。此时 ==A 和 B 同时在处理库存==。', async run(s) { const q = s.d.q; q.state('r', '已过期', 'gray'); await q.adv(30); await q.adv(24); await q.msg('b', 'r', 'SET lock 1 NX EX 10', { tone: 'orange' }); q.state('r', 'B 的锁', 'orange'); await q.adv(30); q.state('b', '处理中', 'green'); await q.adv(16); } },
        { t: 'A 执行完，顺手删掉了锁', d: '删的其实是 ==B 的锁==。', async run(s) { const q = s.d.q; await q.msg('a', 'r', 'DEL lock', { tone: 'red' }); q.state('r', '无锁', 'gray'); await q.adv(30); q.state('a', '结束', 'gray'); } },
        { t: 'C 趁机拿到锁', d: 'B 还在处理，C 又进来了，锁完全失去意义，一错再错。', async run(s) { const q = s.d.q; await q.msg('c', 'r', 'SET lock 1 NX EX 10', { tone: 'purple' }); q.state('r', 'C 的锁', 'purple'); await q.adv(30); q.state('c', '处理中', 'green'); await q.adv(26); s.end('漏洞：误删别人的锁', 'red'); } },
      ],
      id: [
        { t: '值里写入唯一标识', d: '用 UUID 加线程号，表明这把锁是谁的。', async run(s) { const q = s.d.q; await q.msg('a', 'r', 'SET lock uuid-A NX EX 10', { tone: 'blue' }); q.state('r', 'uuid-A', 'blue'); await q.adv(30); q.state('a', '处理中', 'green'); await q.adv(20); } },
        { t: '同样超时，B 拿到了锁', d: '值变成了 uuid-B。', async run(s) { const q = s.d.q; q.state('r', '已过期', 'gray'); await q.adv(30); await q.adv(24); await q.msg('b', 'r', 'SET lock uuid-B NX EX 10', { tone: 'orange' }); q.state('r', 'uuid-B', 'orange'); await q.adv(30); q.state('b', '处理中', 'green'); await q.adv(16); } },
        { t: 'A 释放时先检查是不是自己的', d: '用 Lua 脚本把「比较」和「删除」合成一步。发现是 uuid-B，==不删==。如果分成两条命令，比较之后、删除之前锁恰好过期，仍会误删。', async run(s) { const q = s.d.q; await q.msg('a', 'r', 'Lua：是 uuid-A 才删', { tone: 'blue' }); await q.msg('r', 'a', '0（不是你的）', { tone: 'green' }); q.state('a', '结束', 'gray'); await q.adv(20); } },
        { t: '还剩一个问题：A 和 B 曾经同时在执行', d: '误删解决了，但==业务超时导致锁提前释放==的问题还在。过期时间设长一点？设多长都是猜，宕机后等待也会更久。', async run(s) { s.end('漏洞：业务没做完，锁先过期', 'yellow'); await s.wait(200); } },
      ],
      dog: [
        { t: '加锁 30 秒，同时启动看门狗', d: '看门狗是一个后台定时任务，==只要业务还在执行，就每 10 秒把过期时间重置为 30 秒==。', async run(s) { const q = s.d.q; await q.msg('a', 'r', 'SET lock uuid-A NX EX 30', { tone: 'blue' }); q.state('r', 'uuid-A', 'blue'); await q.adv(30); q.state('a', '处理中', 'green'); await q.adv(16); } },
        { t: '每 10 秒续期一次', d: '业务跑多久，锁就持有多久，B 始终拿不到。', async run(s) { const q = s.d.q; for (let i = 1; i <= 2; i++) await q.msg('a', 'r', '续期到 30 秒（第 ' + i + '0 秒）', { tone: 'green', pk: '续期', ms: 700 }); await q.msg('b', 'r', 'SET … NX', { tone: 'orange' }); await q.msg('r', 'b', '失败，等待', { tone: 'red' }); } },
        { t: '业务完成，释放锁并停止续期', d: '如果 A 宕机，看门狗也跟着消失，最多 30 秒后自动释放。既不会死锁，也不会提前过期。', async run(s) { const q = s.d.q; await q.msg('a', 'r', 'Lua：校验并删除', { tone: 'blue' }); q.state('r', '无锁', 'gray'); await q.adv(30); q.state('a', '结束', 'gray'); await q.msg('b', 'r', 'SET … NX', { tone: 'orange' }); q.state('r', 'uuid-B', 'orange'); await q.adv(30); q.state('b', '处理中', 'green'); await q.adv(24); } },
        { t: '这就是 Redisson 的默认实现', d: '它还支持可重入、公平锁、读写锁。剩下的主从切换和进程长时间暂停，已经超出单个 Redis 能解决的范围，==业务上要用幂等或唯一约束兜底==。', async run(s) { s.end('日常业务足够可靠', 'green'); await s.wait(200); } },
      ],
    }[o.m]),
  });
})();
