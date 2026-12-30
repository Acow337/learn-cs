(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'redis-core', line: 'B', no: 8, freq: 3,
    name: 'Redis 内核：为什么这么快', short: 'Redis 内核', en: 'Redis Internals', kw: '单线程 事件循环 I/O 多线程 跳表 skiplist 渐进式 rehash SDS listpack quicklist intset zset 大key 热key pipeline 事务 Lua bitmap HyperLogLog Stream',
    sum: '单线程凭什么十万 QPS，跳表怎么找数，哈希表扩容为什么不卡。',
    lead: 'Redis 的快，不是因为某一个神奇的技巧，而是**每一层都在避免浪费**：数据在内存里，数据结构贴着场景选，单线程省掉锁和切换，再用 epoll 照看上万条连接。',
    tldr: [
      '快的原因：**内存操作** + **高效数据结构** + **单线程无锁** + **I/O 多路复用**。',
      '「单线程」指==命令执行是单线程==。持久化、异步删除、集群同步都有别的线程或进程；6.0 起网络读写可以多线程。',
      '瓶颈通常在**网络和内存**，不在 CPU。所以要用 pipeline 和批量命令减少往返。',
      '最怕慢命令：{KEYS *}、大范围 {HGETALL}、{DEL} 大 key，会卡住所有人。',
      'ZSet = **跳表**（按分数排序）+ **哈希表**（按成员查分数），元素少时用 listpack。',
      '跳表：平均 O(log n)，实现简单，范围查询方便。',
      '哈希表扩容用**渐进式 rehash**：==每次操作顺手搬一个桶==，把一次大停顿摊薄。',
      '{MULTI} 事务==不支持回滚==；需要原子的读改写用 Lua。',
    ],
    body: String.raw`
## 单线程为什么还能这么快

下面是 Redis 工作线程的时间轴。蓝色读取解析，橙色执行命令，绿色写回响应。先看单线程，再打开多线程 I/O，最后点一下「来一条 KEYS *」。

@demo redis-loop

- 一条普通命令执行只要 1 微秒左右，==大部分时间花在网络读写的系统调用上==，所以 6.0 把读写分给多个线程，执行仍留给主线程。
- 命令执行保持单线程的好处：没有锁、没有线程切换、每条命令天然原子、实现简单。
- 想利用多核，就在一台机器上多开几个实例，或使用集群。

:::warn 会卡住 Redis 的操作
{KEYS *}（用 {SCAN} 代替）、对大集合 {HGETALL} / {SMEMBERS}、{DEL} 一个有几百万元素的 key（用 {UNLINK}，后台线程回收）、过长的 Lua 脚本、大量 key 同时过期、内存很大时的 {fork}。用 {SLOWLOG GET} 查看慢命令，注意它==只统计执行时间，不含排队和网络==。
:::

## 数据类型与底层编码

同一种类型，数据少时用紧凑的编码省内存，变大后自动换成更快的结构。==一般只升级、不降级==；7.2 起 List 是例外，缩到上限的一半以下会换回 listpack。

| 类型 | 小数据 | 大数据 | 典型用途 |
|---|---|---|---|
| String | {int}，或 {embstr}（不超过 44 字节） | {raw} | 缓存、计数器、分布式锁 |
| List | {listpack}（7.2 起） | {quicklist}：listpack 组成的双向链表 | 简单队列、最新消息 |
| Hash | {listpack}（不超过 512 个字段，每个不超过 64 字节） | {hashtable} | 对象、购物车 |
| Set | {intset} 或 {listpack} | {hashtable} | 去重、共同好友、抽奖 |
| ZSet | {listpack}（不超过 128 个，每个不超过 64 字节） | {skiplist} + {hashtable} | 排行榜、延迟队列、滑动窗口限流 |

还有几个特殊类型：**Bitmap** 用一个 bit 记录是否签到，1 亿用户只要 12 MB；**HyperLogLog** 用 12 KB 估算任意大的去重数量，误差约 0.81%；**GEO** 底层是 ZSet；**Stream** 是带消费组的消息队列。

:::deep SDS 比 C 字符串好在哪
C 字符串用 {\0} 结尾，取长度要遍历。Redis 自己的 SDS 记录了长度：取长度 O(1)；可以存任意二进制数据；追加前检查空间，不会溢出；多分配一些空间，减少重复申请内存。
:::

## 跳表：给链表修几条高速公路

普通链表只能一个一个找。跳表随机挑一些节点建立上层索引，==先在上层大步跳，快到了再下来小步走==。输入一个数，看查找路径。

@demo skiplist

- Redis 中每个节点有 1/4 的概率升一层，最高 32 层，平均每个节点 1.33 个指针。
- 每个指针还记录了**跨度**，把路径上的跨度加起来就是排名，所以 {ZRANK} 也是 O(log n)。

:::why ZSet 为什么用跳表，而不用红黑树或 B+ 树
- 和**红黑树**比：范围查询更简单，找到起点后顺着底层链表走就行；插入删除只改相邻指针，没有复杂的旋转；实现和调试容易得多。
- 和 **B+ 树**比：B+ 树的优势是减少磁盘 I/O，而 Redis 全在内存里，用不上；跳表也不需要处理页分裂。
:::

## 渐进式 rehash：边开车边换轮胎

哈希表元素太多时要扩容。如果有几百万个键，一次性搬完会卡住几百毫秒。对比两种方式下，每次操作的耗时。

@demo rehash

- 同时保留新旧两张表，{rehashidx} 记录搬到了哪个桶。
- 每次增删改查==顺手搬一个桶==，后台定时任务也会每 100 毫秒搬 1 毫秒。
- 期间查找先看旧表再看新表；新增==只写新表==，保证旧表只减不增。
- 触发条件：负载因子达到 1 就扩容到两倍左右；正在做持久化时会推迟，因为扩容会触发大量写时复制。

## 省往返：Pipeline

内存操作 1 微秒，网络往返 500 微秒。逐条发送，99% 的时间都在路上。

@demo pipeline

| | 原生批量命令 | Pipeline | {MULTI} 事务 | Lua 脚本 |
|---|---|---|---|---|
| 例子 | {MGET} | 打包任意命令 | {MULTI … EXEC} | {EVAL} |
| 原子性 | 是 | **否**，中间可能插入别人的命令 | 是（一起执行，不被打断） | 是 |
| 出错时 | – | 各自独立 | ==已执行的不会回滚== | 已执行的不会回滚 |
| 能用前一条的结果做判断吗 | 不能 | 不能 | 不能，要配合 {WATCH} | **能** |

## 大 key 和热 key

- **大 key**：字符串超过 10 KB，或集合元素超过 5000 个（经验值）。会造成阻塞、网络拥堵、集群内存倾斜。用 {redis-cli --bigkeys} 或 {MEMORY USAGE} 查找，解决办法是拆分、压缩、用 {UNLINK} 异步删除。
- **热 key**：某个 key 的访问量远高于其他，打满单个节点的 CPU 或网卡。解决办法：应用内加一层**本地缓存**；复制成 {key:1} 到 {key:10} 多份分散到不同节点；读写分离。
`,
    myths: [
      { s: 'Redis 是单线程的，所以进程里只有一个线程。', v: false, w: '只有**命令执行**是单线程。还有后台线程负责关闭文件、刷 AOF、异步释放内存；RDB 和 AOF 重写用子进程；6.0 起可以开启 I/O 线程。' },
      { s: 'Redis 6.0 引入多线程后，命令可以并行执行了。', v: false, w: '多线程只用来读取、解析请求和写回响应，==命令仍由主线程逐条执行==，所以依然不需要考虑命令间的并发问题。' },
      { s: 'Redis 的事务和 MySQL 一样，中途出错会全部回滚。', v: false, w: '命令入队时的语法错误会让整个事务放弃；但执行阶段出错（比如对字符串做 LPUSH），==其他命令照样执行，不回滚==。' },
      { s: 'Pipeline 里的命令是原子执行的。', v: false, w: 'Pipeline 只是把多条命令打包发送以减少往返。服务端执行时，其他客户端的命令可能穿插进来。' },
    ],
    qa: [
      { lv: 3, q: 'Redis 为什么这么快？', a: '- 数据在内存中，读写是纳秒到微秒级\n- 针对场景设计的数据结构：SDS、listpack、跳表、渐进式 rehash\n- 命令执行单线程，没有锁竞争和上下文切换\n- 用 epoll 做 I/O 多路复用，一个线程处理上万连接\n- 6.0 起网络读写可以多线程', f: [
        { q: '那为什么不把命令执行也改成多线程？', a: 'CPU 很少是瓶颈，瓶颈多在网络和内存。多线程执行需要给所有数据结构加锁，复杂度和竞争开销会抵消收益，还会失去命令天然原子的优点。要利用多核，用集群分片更简单。' },
        { q: '单机 Redis 大约能到多少 QPS？', a: '普通 GET、SET 大约 10 万左右，使用 pipeline 可以到百万级。取决于 value 大小、网络带宽、命令复杂度，用 {redis-benchmark} 实测。' },
      ] },
      { lv: 3, q: 'ZSet 的底层实现是什么？', a: '元素不超过 128 个且每个不超过 64 字节时用 listpack，否则用跳表加哈希表。\n\n跳表按分数排序，支持 O(log n) 的插入、删除和范围查询；哈希表保存成员到分数的映射，让 {ZSCORE} 是 O(1)。两者共享同一份元素数据，不会重复存储。', f: [
        { q: '跳表的时间和空间复杂度？', a: '查找、插入、删除平均 O(log n)，最坏 O(n)，但概率极低。空间 O(n)：晋升概率为 p 时平均每个节点 1/(1−p) 个指针，Redis 取 1/4，约 1.33 个。' },
        { q: '分数相同时怎么排序？', a: '按成员的字典序。如果排行榜要求「同分先达到的排前面」，可以把分数设计成 {分数 × 10^10 + (最大时间戳 − 当前时间戳)}，注意双精度浮点数只有 53 位有效位，不能太大。' },
      ] },
      { lv: 2, q: '什么是渐进式 rehash？', a: '扩容时分配一张更大的新表，不一次性搬迁，而是每次增删改查时顺便迁移一个桶，后台定时任务也会迁移一部分。期间两张表并存：查询、修改、删除要看两张表，新增只写新表。旧表清空后替换。', f: [
        { q: '如果一直没有请求，rehash 就停住了吗？', a: '不会。{serverCron} 定时任务每次会抽出约 1 毫秒来推进迁移。' },
      ] },
      { lv: 2, q: '什么是大 key？有什么危害？怎么处理？', a: '指 value 很大或元素非常多的 key。危害：读写和删除阻塞主线程、占满带宽、集群中内存和流量倾斜、主从同步变慢。\n\n处理：拆成多个小 key（按字段哈希分片）、只存必要字段并压缩、用 SCAN 类命令分批处理、UNLINK 异步删除。', f: [
        { q: '一个热 key 的 QPS 高达 100 万，单个节点扛不住怎么办？', a: '1. 应用本地缓存（Caffeine）配合短过期时间，大部分请求不出进程\n2. 复制多份：{hot:1} 到 {hot:N}，读取时随机选一个，写入时全部更新\n3. 增加从节点分担读\n4. 提前发现：客户端统计、{redis-cli --hotkeys}（需要 LFU 策略）、代理层统计' },
      ] },
      { lv: 2, q: 'Redis 能当消息队列用吗？', a: '- **List**：{LPUSH} + {BRPOP}，简单，但没有确认机制，消费者取走后崩溃消息就丢了，也不支持多个消费组\n- **Pub/Sub**：广播，不持久化，订阅者离线就收不到\n- **Stream**（5.0）：支持持久化、消费组、确认和重新投递，最接近真正的消息队列\n\n量小、能容忍少量丢失时可用；要求高可靠、大量堆积时应当用 Kafka 或 RocketMQ，因为 Redis 的数据都在内存里，主从复制还是异步的。' },
    ],
    refs: [['Redis 文档：诊断延迟问题', 'https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/latency/'], ['Redis 文档：内存优化与编码阈值', 'https://redis.io/docs/latest/operate/oss_and_stack/management/optimization/memory-optimization/'], ['Redis 文档：Pipelining', 'https://redis.io/docs/latest/develop/using-commands/pipelining/'], ['Skip Lists: A Probabilistic Alternative to Balanced Trees', 'https://www.epaperpress.com/sortsearch/download/skiplist.pdf'], ['Redis 源码 t_zset.c', 'https://github.com/redis/redis/blob/unstable/src/t_zset.c']],
  });

  /* ---------- 事件循环时间轴 ---------- */
  CS.demo('redis-loop', {
    type: 'sim', title: 'Redis 的时间花在哪里', size: [920, 330],
    stats: [{ key: 'tp', label: '吞吐量（相对值）', tone: 'green' }, { key: 'lat', label: '一条命令平均耗时', tone: 'blue' }, { key: 'mx', label: '最近最长等待', tone: 'red' }],
    controls: [{ type: 'seg', key: 'm', label: '网络读写', choices: [['1', '单线程'], ['4', '4 个 I/O 线程']], reset: true }, { type: 'button', label: '来一条 KEYS *', tone: 'red', act: s => { s.d.slow = 1; } }],
    intro: '每轮循环处理 8 个客户端的命令。',
    init(s, v) {
      const d = (s.d = { t: 0, end: 0, bl: [], done: [], slow: 0, id: 0, mx: 0 }), n = +v.m; d.n = n; s.px = 58;
      const names = n === 1 ? ['主线程'] : ['主线程', 'I/O 线程 1', 'I/O 线程 2', 'I/O 线程 3']; d.y = i => (n === 1 ? 140 : 62 + i * 62);
      names.forEach((t, i) => { s.text(112, d.y(i), t, { size: 14.5, weight: 700, anchor: 'end' }); s.line(122, d.y(i), 900, d.y(i), { lw: 1 }); });
      d.pool = Array.from({ length: 340 }, () => { const g = CS.S('g', {}, s.mid), r = CS.S('rect', { class: 'bx solid', rx: 2, height: 40, y: -20 }, g), t = CS.mkText(g, 0, 0, '', { size: 13, weight: 700, cls: 'on' }); g.style.display = 'none'; return { g, r, t }; });
      [['blue', '读取并解析'], ['orange', '执行命令'], ['green', '写回响应'], ['red', '慢命令']].forEach(([c, t], i) => { s.box(200 + i * 160, 304, 14, 14, { tone: c, r: 2, solid: true }); s.text(214 + i * 160, 304, t, { size: 13.5, anchor: 'start' }); });
      s.line(900, 24, 900, 284, { dash: true, lw: 1.5 }); s.text(894, 16, '现在', { size: 12.5, anchor: 'end', cls: 'mut' });
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; const R = 0.16, E = 0.07, W = 0.16, N = 8, add = (l, a, len, k, lab) => d.bl.push({ l, a, b: a + len, k, lab });
      while (d.end < d.t + 1) {
        const t0 = d.end; let t = t0; const ids = Array.from({ length: N }, () => ++d.id), slow = d.slow ? 2 : -1; d.slow = 0; const ex = (i, at) => { const L = i === slow ? 3.2 : E; add(0, at, L, i === slow ? 'red' : 'orange', i === slow ? 'KEYS *' : ''); return L; };
        if (d.n === 1) { ids.forEach((_, i) => { add(0, t, R, 'blue'); t += R; t += ex(i, t); }); ids.forEach(() => { add(0, t, W, 'green'); t += W; d.done.push([t, t - t0]); }); }
        else { ids.forEach((_, i) => add(i % 4, t + Math.floor(i / 4) * R, R, 'blue')); t += (N / 4) * R; ids.forEach((_, i) => (t += ex(i, t))); ids.forEach((_, i) => { const a = t + Math.floor(i / 4) * W; add(i % 4, a, W, 'green'); d.done.push([a + W, a + W - t0]); }); t += (N / 4) * W; }
        d.end = t + 0.05;
      }
      const span = 778 / s.px, lo = d.t - span; d.bl = d.bl.filter(b => b.b > lo); let k = 0;
      for (const b of d.bl) { if (b.a > d.t || k >= d.pool.length) continue; const p = d.pool[k++], x0 = Math.max(122, 900 - (d.t - b.a) * s.px), x1 = 900 - (d.t - Math.min(b.b, d.t)) * s.px; p.g.style.display = ''; if (p.k !== b.k) { p.k = b.k; p.g.setAttribute('class', 't-' + b.k); } p.g.setAttribute('transform', 'translate(0 ' + d.y(b.l) + ')'); p.r.setAttribute('x', x0 + 0.5); p.r.setAttribute('width', Math.max(0.5, x1 - x0 - 1)); const lab = b.lab && x1 - x0 > 60 ? b.lab : ''; if (p.lab !== lab) { p.lab = lab; CS.putText(p.t, lab); } if (lab) p.t.setAttribute('transform', 'translate(' + (x0 + x1) / 2 + ' 0)'); }
      for (; k < d.pool.length; k++) d.pool[k].g.style.display = 'none';
      const rec = d.done.filter(x => x[0] <= d.t && x[0] > d.t - 8); d.done = d.done.filter(x => x[0] > d.t - 8); const win = Math.min(8, d.t), rate = rec.length / Math.max(1, win), base = 8 / (8 * (0.16 + 0.07 + 0.16) + 0.05);
      api.stat('tp', d.t < 3 ? '统计中' : (rate / base).toFixed(1) + '×'); api.stat('lat', rec.length ? (rec.reduce((a, x) => a + x[1], 0) / rec.length / 0.39).toFixed(1) + ' 个单位' : '–'); const mx = Math.max(0, ...rec.map(x => x[1])) / 0.39; api.stat('mx', mx.toFixed(1) + ' 个单位');
      const bad = d.bl.some(b => b.k === 'red' && b.a <= d.t), m = bad ? '==一条慢命令卡住了所有人==。红色期间，其他客户端哪怕只是 GET 一个值也只能干等。I/O 线程再多也没用，因为执行只有一个线程。' : d.n === 1 ? '橙色只占很小一部分，==大量时间花在读写网络上==。这部分可以并行，所以 6.0 引入了 I/O 线程。' : '读和写由 4 个线程并行完成，主线程专心执行命令。橙色块仍然==一个接一个，没有重叠==，所以不存在并发问题。';
      if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- 跳表 ---------- */
  const LV = 5, SY = l => 262 - l * 48;
  const wire = xs => { let p = ''; for (let i = 0; i < xs.length - 1; i++) { const a = xs[i][0] + 19, b = xs[i + 1][0] - 21, y = xs[i][1]; if (b > a) p += 'M' + a + ' ' + y + 'H' + b + 'm-5 -4l5 4l-5 4'; } return p; };
  function skWire(s) { const d = s.d; for (let l = 0; l < LV; l++) d.w[l].setAttribute('d', wire([[44, SY(l)], ...d.a.filter(o => o.h > l).map(o => [o.nd.x, SY(l)]), [d.tx, SY(l)]])); }
  async function skDraw(s, ms = 360) {
    const d = s.d, gap = Math.min(66, 800 / (d.a.length + 1)); d.a.forEach((o, i) => (o.tx = 44 + (i + 1) * gap));
    d.a.forEach(o => { if (o.nd) return; o.nd = s.group(o.tx, 0).tone('blue'); if (ms) o.nd.set({ o: 0 }); for (let l = 0; l < o.h; l++) { CS.S('rect', { x: -18, y: SY(l) - 15, width: 36, height: 30, rx: 5, class: 'bx' }, o.nd.el); CS.mkText(o.nd.el, 0, SY(l), o.v, { size: 14.5, weight: 700, mono: true }); } });
    const f = d.a.map(o => [o.nd.x, o.nd.o]), t0 = d.tx, t1 = 44 + (d.a.length + 1) * gap;
    await s.tween(ms, t => { d.a.forEach((o, i) => o.nd.set({ x: f[i][0] + (o.tx - f[i][0]) * t, o: f[i][1] + (1 - f[i][1]) * t })); d.tx = t0 + (t1 - t0) * t; d.nil.set({ x: d.tx }); skWire(s); });
    d.api.stat('n', d.a.length); d.api.stat('lv', Math.max(1, ...d.a.map(o => o.h)));
  }
  async function skWalk(s, v, quick) {
    const d = s.d; let i = -1, l = Math.max(1, ...d.a.map(o => o.h)) - 1, cmp = 0, seg = ''; const X = k => (k < 0 ? 44 : d.a[k].tx); d.mk.set({ x: 44, y: SY(l), o: 1 }); d.hl.setAttribute('d', ''); const trail = [];
    for (;;) {
      let j = i + 1; while (j < d.a.length && d.a[j].h <= l) j++;
      if (j < d.a.length) cmp++;
      if (j < d.a.length && d.a[j].v < v) { seg += 'M' + X(i) + ' ' + SY(l) + 'H' + X(j); i = j; if (!quick) d.api.log(d.a[j].v + ' < ' + v + '，在第 ' + (l + 1) + ' 层==往右跳=='); }
      else { trail[l] = i; if (l === 0) break; seg += 'M' + X(i) + ' ' + SY(l) + 'V' + SY(l - 1); l--; if (!quick) d.api.log((j < d.a.length ? d.a[j].v + ' ≥ ' + v : '右边没有了') + '，跳过头了，==下降一层=='); }
      d.api.stat('cmp', cmp); await d.mk.to({ x: X(i), y: SY(l) }, quick ? 120 : 330); d.hl.setAttribute('d', seg); if (!quick) await s.wait(160);
    }
    return { i, cmp, hit: d.a[i + 1] && d.a[i + 1].v === v ? i + 1 : -1 };
  }
  const job = (s, fn) => { const d = s.d; if (d.jobs > 5) return; d.jobs++; d.q = d.q.then(fn).then(() => { d.jobs--; }); };
  CS.demo('skiplist', {
    type: 'sim', title: '跳表：先坐快车，再换慢车', size: [920, 330],
    stats: [{ key: 'cmp', label: '本次比较次数', tone: 'green' }, { key: 'lin', label: '逐个找要比较', tone: 'red' }, { key: 'n', label: '元素个数', tone: 'blue' }, { key: 'lv', label: '最高层数', tone: 'purple' }],
    controls: [{ type: 'range', key: 'v', label: '数值', min: 1, max: 99, value: 71 },
      { type: 'button', label: '查找', tone: 'yellow', act: (s, v) => job(s, async () => { const d = s.d, x = v.v, r = await skWalk(s, x); const lin = d.a.filter(o => o.v < x).length + (d.a.some(o => o.v >= x) ? 1 : 0); d.api.stat('lin', lin); if (r.hit >= 0) { d.a[r.hit].nd.tone('green'); d.api.log('找到 **' + x + '**，比较了 **' + r.cmp + '** 次；逐个找要 ' + lin + ' 次。元素越多差距越大：100 万个元素大约只要几十次。'); } else d.api.log('没有 **' + x + '**，比较了 ' + r.cmp + ' 次就能确定。'); await s.wait(1400); if (r.hit >= 0) d.a[r.hit].nd.tone('blue'); d.hl.setAttribute('d', ''); d.mk.hide(); }) },
      { type: 'button', label: '插入', tone: 'blue', act: (s, v) => job(s, async () => { const d = s.d, x = v.v; if (d.a.length >= 15) return d.api.log('画布放不下更多了，先删除几个。'); const r = await skWalk(s, x, true); d.hl.setAttribute('d', ''); d.mk.hide(); if (r.hit >= 0) return d.api.log('**' + x + '** 已经存在。'); let h = 1, c = ''; while (h < LV && Math.random() < 0.5) { h++; c += '正 '; } c += h < LV ? '反' : ''; d.a.splice(r.i + 1, 0, { v: x, h }); d.api.log('插入 **' + x + '**，抛硬币决定层高：' + c + ' → **' + h + ' 层**。只需改动左右相邻的指针，==不需要像平衡树那样旋转==。这里用 1/2 的概率方便观察，Redis 用的是 1/4。'); await skDraw(s); }) },
      { type: 'button', label: '删除', tone: 'red', act: (s, v) => job(s, async () => { const d = s.d, i = d.a.findIndex(o => o.v === v.v); if (i < 0) return d.api.log('没有 **' + v.v + '** 这个元素。'); const o = d.a[i]; o.nd.tone('red'); await o.nd.out(260); d.a.splice(i, 1); await skDraw(s); d.api.log('删除 **' + v.v + '**，把每一层指向它的指针接到后面即可。'); }) }],
    intro: '最底层包含全部元素，上面几层是随机抽出来的索引。',
    init(s, v, api) {
      const d = (s.d = { api, a: [], tx: 900, jobs: 0, q: Promise.resolve() }); d.w = Array.from({ length: LV }, () => CS.S('path', { class: 'ln', fill: 'none', 'stroke-width': 1.7 }, s.back)); d.hl = CS.S('path', { class: 'ln', fill: 'none', 'stroke-width': 7, style: 'stroke:var(--yellow-e);stroke-linecap:round;opacity:.55' }, s.back);
      for (let l = 0; l < LV; l++) s.box(44, SY(l), 38, 30, { label: 'L' + (l + 1), tone: 'purple', size: 14, r: 5 }); d.nil = s.group(900, 0); for (let l = 0; l < LV; l++) CS.mkText(d.nil.el, 0, SY(l), 'NIL', { size: 12, cls: 'mut' });
      [[3, 1], [9, 2], [17, 1], [21, 4], [28, 1], [35, 2], [42, 1], [50, 5], [57, 1], [64, 2], [71, 3], [83, 1], [90, 2]].forEach(([x, h]) => d.a.push({ v: x, h })); d.mk = s.group(44, SY(4), { layer: 'front' }).tone('yellow'); CS.S('circle', { r: 11, class: 'bx solid', style: 'opacity:.85' }, d.mk.el); d.mk.set({ o: 0 });
      s.instant = true; skDraw(s, 0); s.instant = false; s.text(24, 312, '每一层都是一条有序链表，越往上越稀疏', { size: 13, anchor: 'start', cls: 'mut' });
    },
  });

  /* ---------- 渐进式 rehash ---------- */
  const COL = [{ x: 74, t: 'ht[0] 旧表' }, { x: 380, t: 'ht[1] 新表' }];
  function rhPos(s, tb, b, i) { const n = s.d.tb[tb].length, rh = Math.min(40, 300 / n); return { x: COL[tb].x + 44 + i * 50, y: 66 + b * rh + rh / 2, k: Math.min(1, rh / 32) }; }
  function rhFrame(s) {
    const d = s.d, g = d.fr.el; g.textContent = '';
    d.tb.forEach((t, k) => { if (!t) return; const n = t.length, rh = Math.min(40, 300 / n); CS.mkText(g, COL[k].x - 26, 40, (d.tb[1] ? COL[k].t : 'ht[0]') + '（' + n + ' 个桶）', { size: 14, weight: 700, anchor: 'start' }); for (let b = 0; b < n; b++) { const cur = k === 0 && d.idx === b, q = CS.S('g', { class: 't-' + (cur ? 'yellow' : k ? 'green' : 'gray') }, g); CS.S('rect', { x: COL[k].x - 26, y: 66 + b * rh + 1.5, width: 34, height: rh - 3, rx: 4, class: 'bx' }, q); CS.mkText(q, COL[k].x - 9, 66 + b * rh + rh / 2, b, { size: Math.min(13, rh * 0.6), mono: true, weight: 600 }); CS.S('line', { x1: COL[k].x + 10, x2: COL[k].x + 20 + Math.max(0, t[b].length * 50 - 24), y1: 66 + b * rh + rh / 2, y2: 66 + b * rh + rh / 2, class: 'ln', 'stroke-width': 1.3 }, g); } });
  }
  async function rhPlace(s, ms = 420) { const d = s.d; if (d.jobs > 1) ms *= 0.4; rhFrame(s); await Promise.all(d.tb.flatMap((t, k) => (t ? t.flatMap((c, b) => c.map((o, i) => { const p = rhPos(s, k, b, i); if (!o.nd) { o.nd = s.box(460, 380, 44, 28, { label: String(o.k), tone: 'blue', size: 14, mono: true, r: 14 }); } return o.nd.to(p, ms); })) : []))); }
  async function rhMove(s) { const d = s.d; if (!d.tb[1]) return 0; let c = 0, e = 0; while (d.idx < d.tb[0].length && !d.tb[0][d.idx].length && e++ < 10) d.idx++; if (d.idx < d.tb[0].length) { const m = d.tb[1].length - 1; d.tb[0][d.idx].forEach(o => { d.tb[1][o.k & m].push(o); o.nd.tone('yellow'); c++; }); d.tb[0][d.idx] = []; d.idx++; } return c; }
  async function rhDone(s) { const d = s.d; if (d.tb[1] && d.tb[0].every(b => !b.length)) { await s.wait(350); d.tb = [d.tb[1], null]; d.idx = -1; await rhPlace(s, 500); d.api.log('旧表搬空，新表接替它的位置，rehash 完成。'); } }
  const bars = s => { const d = s.d; d.bar.el.textContent = ''; d.cost.slice(-16).forEach((c, i) => { const h = Math.min(240, c * 24), q = CS.S('g', { class: 't-' + (c > 5 ? 'red' : 'green') }, d.bar.el); CS.S('rect', { x: 704 + i * 12, y: 340 - h, width: 9, height: h, rx: 1.5, class: 'bx solid' }, q); }); };
  async function rhOp(s, v, kind) {
    const d = s.d, api = d.api, all = d.tb.flat().filter(Boolean).flat(); let cost = 1, msg = '';
    all.forEach(o => o.nd && o.nd.tone('blue'));
    if (kind === 'add' && all.length >= 20) return api.log('演示到这里就够了，点「重置」再来一遍。');
    if (d.tb[1]) { const i = d.idx, c = await rhMove(s); cost += c; msg = '顺手把旧表的一个桶搬到新表（' + c + ' 个键）。'; }
    if (kind === 'add') { let k; do k = 1 + Math.floor(Math.random() * 98); while (all.some(o => o.k === k)); const t = d.tb[1] || d.tb[0]; t[k & (t.length - 1)].push({ k }); msg = '插入 **' + k + '**，' + k + ' & ' + (t.length - 1) + ' = **' + (k & (t.length - 1)) + '** 号桶' + (d.tb[1] ? '。扩容期间==新键只写新表==。' : '。') + msg; }
    else if (all.length) { const o = all[Math.floor(Math.random() * all.length)]; o.nd.tone('green'); msg = '查询 **' + o.k + '**：' + (d.tb[1] ? '先看旧表，没有再看新表。' : '算出桶号后直接找到。') + msg; }
    const n = d.tb.flat().filter(Boolean).flat().length;
    if (!d.tb[1] && n / d.tb[0].length >= 1 && kind === 'add' && d.tb[0].length < 16) {
      d.tb[1] = Array.from({ length: d.tb[0].length * 2 }, () => []); d.idx = 0;
      if (v.m === 'all') { await rhPlace(s); let c = 0; while (d.tb[0].some(b => b.length)) c += await rhMove(s); cost += c; msg = '负载因子达到 1，==一次性把 ' + c + ' 个键全部搬完==，这次操作特别慢。键有几百万个时，这里会卡住几百毫秒。'; } else msg += '负载因子达到 1，==申请新表，开始渐进式 rehash==，但先不搬。';
    }
    d.cost.push(cost); bars(s); api.stat('n', n); api.stat('lf', (n / d.tb[0].length).toFixed(2) + (d.tb[1] ? ' → ' + (n / d.tb[1].length).toFixed(2) : '')); api.stat('mx', Math.max(...d.cost) + ' 个单位'); api.log(msg); await rhPlace(s); await rhDone(s);
  }
  CS.demo('rehash', {
    type: 'sim', title: '哈希表扩容', size: [920, 400],
    stats: [{ key: 'n', label: '键的数量', tone: 'blue' }, { key: 'lf', label: '负载因子', tone: 'orange' }, { key: 'mx', label: '最慢的一次操作', tone: 'red' }],
    controls: [{ type: 'seg', key: 'm', label: '方式', choices: [['step', '渐进式'], ['all', '一次性搬完']], reset: true }, { type: 'button', label: '插入一个键', tone: 'blue', act: (s, v) => job(s, () => rhOp(s, v, 'add')) }, { type: 'button', label: '查询一个键', tone: 'yellow', act: (s, v) => job(s, () => rhOp(s, v, 'get')) }],
    intro: '桶号 = 键 & (桶数 − 1)。连续点「插入一个键」，观察扩容过程。',
    init(s, v, api) {
      const d = (s.d = { api, tb: [Array.from({ length: 4 }, () => []), null], idx: -1, cost: [], jobs: 0, q: Promise.resolve() }); d.fr = s.group(0, 0, { layer: 'back' }); d.bar = s.group(0, 0); s.text(700, 40, '每次操作的耗时', { size: 14, weight: 700, anchor: 'start' }); s.line(700, 341, 900, 341, { lw: 1.5 });
      [6, 13].forEach(k => d.tb[0][k & 3].push({ k })); s.instant = true; rhPlace(s, 0); s.instant = false; api.stat('n', 2); api.stat('lf', '0.50'); api.stat('mx', '–');
    },
  });

  /* ---------- pipeline ---------- */
  CS.demo('pipeline', {
    title: '执行 3 条命令，往返几次', size: o => [920, o.m === 'one' ? 318 : 212],
    options: [{ key: 'm', label: '方式', choices: [['one', '逐条发送'], ['pipe', 'Pipeline']] }],
    intro: '应用和 Redis 在同一个机房，往返 0.5 毫秒，每条命令执行约 1 微秒。',
    setup(s) { s.d.q = s.seq([{ id: 'a', x: 240, label: '应用', side: -1, icon: 'service', tone: 'blue' }, { id: 'r', x: 690, label: 'Redis', side: 1, icon: 'cache', tone: 'red' }], { top: 40, slope: 22, gap: 8 }); s.d.y0 = s.d.q.y; },
    steps: o => o.m === 'one' ? [0, 1, 2].map(i => ({ t: '第 ' + (i + 1) + ' 条命令', d: ['发一条，等结果，再发下一条。执行 1 微秒，路上却花了 500 微秒。', '又是一个完整的往返。', '3 条命令 1.5 毫秒。==1000 条就是 500 毫秒==，其中真正执行只有 1 毫秒。循环里逐条调用 Redis 是最常见的性能问题之一。'][i], async run(s) { const q = s.d.q; await q.msg('a', 'r', 'SET k' + (i + 1), { tone: 'blue', ms: 600 }); await q.msg('r', 'a', 'OK', { tone: 'red', ms: 600, gap: 16 }); if (i === 2) q.span('a', s.d.y0, q.y - 16, '3 个往返\n1.5 毫秒', { dx: 60 }); } })) : [
      { t: '3 条命令一起发出去', d: '客户端不等结果，把命令打包写进同一个 TCP 发送缓冲区。', async run(s) { const q = s.d.q; await q.msg('a', 'r', 'SET k1, SET k2, SET k3', { pk: '3 条', tone: 'blue', ms: 900 }); q.note('r', '依次执行 3 条', { side: 1 }); await q.adv(30); } },
      { t: '结果一起回来', d: '只用了 1 个往返。==1000 条命令从 500 毫秒降到几毫秒==。但不要一次塞几十万条：Redis 要把所有结果先存在内存里，客户端也会长时间收不到响应，建议每批几百到几千条。', async run(s) { const q = s.d.q; await q.msg('r', 'a', 'OK, OK, OK', { pk: '3 个结果', tone: 'red', ms: 900 }); q.span('a', s.d.y0, q.y - 8, '1 个往返\n0.5 毫秒', { dx: 60, tone: 'green' }); } },
    ],
  });
})();
