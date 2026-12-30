(() => {
  const CS = window.CS, { el, inline, esc } = CS;

  CS.chapter({
    id: 'redis-ha', line: 'B', no: 9, freq: 3,
    name: 'Redis 高可用：持久化、淘汰与集群', short: 'Redis 高可用', en: 'Persistence, Eviction & Clustering', kw: 'RDB AOF 混合持久化 fork 写时复制 COW 过期删除 惰性删除 定期删除 内存淘汰 LRU LFU 主从 哨兵 sentinel 脑裂 cluster 哈希槽 16384 CRC16 MOVED ASK hash tag gossip',
    sum: '机器挂了数据怎么办，内存满了删谁，一台不够怎么拆。',
    lead: '内存数据库天生怕三件事：断电、装不下、单点故障。Redis 对应的答案是**持久化**、**淘汰策略**、**主从、哨兵与集群**。每一个方案都有代价，面试官最爱追问的就是代价。',
    tldr: [
      'RDB 是某一刻的**快照**，恢复快但会丢最近几分钟；AOF 记录**每条写命令**，最多丢 1 秒但文件大。生产一般==两个都开，用混合格式==。',
      'fork 出子进程写快照，靠**写时复制**共享内存，主进程继续服务。',
      '过期键靠**惰性删除 + 定期删除**，两者都漏掉的由内存淘汰兜底。',
      '默认策略 {noeviction}：==内存满了写入直接报错==。纯缓存应改为 {allkeys-lru} 或 {allkeys-lfu}。',
      '哨兵：主观下线 → 客观下线（达到 quorum）→ 选出领头哨兵 → 提升从节点。',
      '主从复制是**异步**的，故障切换==可能丢数据==，脑裂时丢得更多。',
      'Cluster：{CRC16(key) % 16384} 得到槽，槽分配给节点；多 key 操作要用 {hash tag} 放进同一个槽。',
      '**MOVED** 是永久搬家，客户端更新映射；**ASK** 是正在搬，只临时问一次。',
    ],
    body: String.raw`
## 持久化：RDB 和 AOF

### RDB：给内存拍一张照片

难点在于：拍照要很久，这期间数据还在不停地变，==怎么保证照片是同一瞬间的==？答案是 {fork} 加写时复制。

@demo rdb-cow

### AOF：把每条写命令记下来

命令执行成功后追加到日志。什么时候真正写到磁盘，由 {appendfsync} 决定：

| 配置 | 何时 fsync | 最多丢失 | 性能 |
|---|---|---|---|
| {always} | 每条命令 | 几乎不丢 | 最慢 |
| **{everysec}**（默认） | 每秒一次，后台线程 | 约 1 秒 | 好 |
| {no} | 交给操作系统 | 几十秒 | 最好 |

日志越写越长，所以要定期**重写**：不是整理旧文件，而是==直接读取内存中的当前状态==，生成最精简的一组命令。同一个计数器自增了一万次，重写后只剩一条 {SET}。

| | RDB | AOF |
|---|---|---|
| 内容 | 二进制快照 | 写命令 |
| 文件大小 | 小 | 大 |
| 恢复速度 | 快 | 慢，要逐条重放 |
| 数据丢失 | 两次快照之间的全部 | 约 1 秒 |
| 对主进程的影响 | fork 瞬间卡顿、额外内存 | 持续的磁盘写入 |

**混合持久化**：重写时前半段写成 RDB 格式，之后的增量用 AOF 格式。==恢复既快又全==，5.0 起默认开启（前提是打开了 AOF）。

:::tip 为什么 AOF 是先执行命令，再写日志
和 MySQL 的 WAL 相反。好处是不用提前检查语法，写入日志的一定是正确的命令，也不会阻塞当前命令；代价是执行完还没写日志时宕机，就会丢失。
:::

## 过期的键什么时候真正被删除

绿色是有效的，红色是==已经过期却还占着内存==的。分别关掉两种机制看看。

@demo expire

- **惰性删除**：访问时发现过期就删。省 CPU，但没人访问的键会一直占内存。
- **定期删除**：每 100 毫秒随机抽查一批，过期比例较高就继续抽，但==总时间有上限==，避免卡住主线程。
- 从节点不会主动删除过期键，等主节点发来 {DEL}；不过 3.2 起读到过期键会返回空。

## 内存满了，删谁

三个缓存面对完全相同的访问序列。先观察一会儿，再点「来一次全量扫描」和「热点换一批」。

@demo evict

| 策略 | 范围 | 适合 |
|---|---|---|
| {noeviction}（默认） | 不删，写入报错 | 当数据库用 |
| {allkeys-lru} | 全部键，淘汰最久没访问的 | 通用缓存 |
| {allkeys-lfu} | 全部键，淘汰访问频率最低的 | 热点稳定、有扫描流量 |
| {volatile-lru} / {volatile-lfu} | 只在设置了过期时间的键里选 | 缓存和持久数据混用 |
| {volatile-ttl} | 最快要过期的 | 过期时间有业务含义时 |
| {allkeys-random} / {volatile-random} | 随机 | 访问均匀 |

:::deep Redis 的 LRU 是「近似」的
真正的 LRU 要给所有键维护一条链表，每次访问都要移动节点，内存和性能都划不来。Redis 只在每个对象上记录 24 位的最近访问时间，淘汰时==随机抽 5 个，删掉其中最久没用的==，并维护一个候选池提高准确度。

LFU 把这 24 位拆成两半：16 位记录上次衰减的时间，8 位是**对数计数器**，访问越多越难增长，所以 255 就能表示上百万次访问；一段时间没人访问就会自动衰减。
:::

## 主从和哨兵：主节点挂了谁来接班

@demo sentinel

- 哨兵至少部署 **3 个**，分布在不同机器上。==判断客观下线看 quorum，选领头哨兵要过半数==。
- 主从全量同步：主节点生成 RDB 发给从节点，期间的新命令存在缓冲区里再补发。断线重连时，如果缺失的部分还在**复制积压缓冲区**里，就只做增量同步。

## Cluster：把数据拆到多台机器

哨兵只解决了高可用，==写入能力和内存容量仍受限于一台机器==。Cluster 把键空间切成 16384 个槽，分给多个主节点。输入任意键，看它落在哪里（真实的 CRC16 算法）。

@demo cluster-slot

- 客户端会缓存「槽到节点」的映射，直接连对应节点。连错了，节点返回 **MOVED**，客户端更新映射后重试。
- 迁移槽的过程中，键可能已经搬走，旧节点返回 **ASK**，客户端==临时去新节点问一次，不更新映射==。
- 节点之间用 **Gossip** 协议互相通报状态，默认超过半数主节点认为某主节点下线，它的从节点就发起选举接替。

:::why 为什么是 16384 个槽
作者的解释：心跳包里要带上自己负责哪些槽，用位图表示。16384 个槽只要 2 KB，65536 个要 8 KB，太浪费带宽；而集群规模不建议超过 1000 个节点，16384 个槽已经足够均匀。
:::

| | 主从 | 哨兵 | Cluster |
|---|---|---|---|
| 解决 | 数据备份、读扩展 | 自动故障转移 | 自动故障转移 + 写扩展 + 容量扩展 |
| 主节点数量 | 1 | 1 | 多个 |
| 限制 | 手动切换 | 容量受单机限制 | 多 key 操作、事务、Lua 必须在同一个槽 |
`,
    myths: [
      { s: '键设置了过期时间，一到时间就会立刻从内存中删除。', v: false, w: '不会为每个键设置定时器，那样太耗 CPU。由惰性删除和定期抽查完成，到期后可能还会占用一段时间内存，但==读取时一定读不到==。' },
      { s: 'BGSAVE 期间主进程不能处理写请求。', v: false, w: '可以。子进程通过写时复制看到的是 fork 那一刻的数据。真正阻塞的是 fork 本身，以及 {SAVE} 命令。' },
      { s: '开启了 AOF 的 everysec，就最多只会丢 1 秒的数据。', v: false, w: '通常如此。但如果磁盘压力大，上一次 fsync 还没完成，主线程会推迟写入，超过 2 秒才会强制阻塞，所以==最坏可能丢约 2 秒==。' },
      { s: 'Redis Cluster 能保证强一致性。', v: false, w: '主从之间是异步复制，主节点返回成功后立即宕机，这次写入就可能丢失。{WAIT} 命令可以等待若干个副本确认，能降低概率，但仍不是强一致。' },
    ],
    qa: [
      { lv: 3, q: 'RDB 和 AOF 有什么区别？怎么选？', a: '- RDB：某一时刻的全量快照，二进制，体积小，恢复快；但会丢失上次快照之后的数据，fork 有开销\n- AOF：追加写命令，丢失少；文件大，恢复慢\n\n一般两者同时开启，并使用混合持久化。只当缓存、丢了能重建的，可以都不开或只开 RDB。', f: [
        { q: 'fork 会阻塞主线程吗？', a: '会，但时间短。fork 要复制页表，==内存越大越慢==，每 GB 大约十到二十毫秒。所以单实例内存建议控制在 10 GB 以内，并关闭透明大页。5.8 之前的内核上，fork 之后改一个字节就要复制整块 2 MB，延迟和内存都会变差；5.8 起会先拆开，[只复制 4 KB](#os-vm)，但大页的拆分和合并仍会带来延迟抖动。' },
        { q: 'BGSAVE 期间内存会翻倍吗？', a: '最坏情况会：如果期间所有页都被修改，每页都要复制一份。实际取决于写入量，一般预留 30% 到 50% 的内存。' },
        { q: '重启时两个文件都在，加载哪个？', a: '优先加载 AOF，因为数据更完整。混合持久化时，AOF 的前半段本身就是 RDB 格式。' },
      ] },
      { lv: 3, q: 'Redis 的过期删除策略和内存淘汰策略分别是什么？', a: '**过期删除**处理已到期的键：惰性删除（访问时检查）+ 定期删除（周期性随机抽查）。\n\n**内存淘汰**在内存达到 {maxmemory} 时触发，可能删除==还没过期==的键：noeviction、allkeys / volatile 搭配 lru、lfu、random，以及 volatile-ttl。', f: [
        { q: 'LRU 和 LFU 怎么选？', a: 'LRU 看最近是否访问过，偶尔的批量扫描会把真正的热点挤掉；LFU 看访问频率，能抵抗扫描，但热点变化时旧热点要一段时间才会衰减。热点稳定选 LFU，访问模式变化快选 LRU。' },
        { q: '数据库有 2000 万条数据，Redis 只存 20 万条，怎么保证都是热点？', a: '设置 maxmemory 为 20 万条对应的大小，淘汰策略用 allkeys-lfu 或 allkeys-lru，冷数据会自然被淘汰。' },
      ] },
      { lv: 3, q: '哨兵的故障转移流程是怎样的？', a: '1. **主观下线**：某个哨兵在 {down-after-milliseconds} 内没收到主节点回复\n2. **客观下线**：询问其他哨兵，达到 quorum 个同意\n3. **选举领头哨兵**：类似 Raft 的投票，需要过半\n4. **选新主**：排除不健康的，依次比较优先级、复制偏移量（最大的）、运行 ID（最小的）\n5. 让新主停止复制，其余从节点改为复制新主，并通过发布订阅通知客户端', f: [
        { q: '什么是脑裂？怎么减少数据丢失？', a: '主节点和哨兵、从节点之间网络断开，但还能和部分客户端通信。哨兵选出新主后，==同时存在两个主节点==。网络恢复后旧主变成从节点，清空数据重新同步，期间写入的全部丢失。\n\n配置 {min-replicas-to-write 1} 和 {min-replicas-max-lag 10}：主节点发现没有健康的从节点时拒绝写入，把损失限制在 10 秒左右。' },
        { q: '为什么哨兵至少要 3 个？', a: '2 个哨兵时，如果其中一个和主节点一起宕机，剩下 1 个达不到过半数（2 个的多数也是 2），无法选出领头哨兵，故障转移就不能进行。' },
      ] },
      { lv: 3, q: 'Redis Cluster 是怎么分片的？为什么不用一致性哈希？', a: '共 16384 个槽，{CRC16(key) mod 16384} 决定槽，每个主节点负责一部分槽。\n\n相比一致性哈希，槽是中间层，==数据与节点解耦==：扩缩容时按槽迁移，可以精确控制每个节点承担多少，也方便按机器配置分配权重。', f: [
        { q: 'MOVED 和 ASK 有什么区别？', a: 'MOVED：槽已经永久归别的节点，客户端应更新本地映射。ASK：槽正在迁移中，这个键已经搬过去了，客户端先向新节点发 {ASKING}，再发命令，但不更新映射，下一次还是先问旧节点。' },
        { q: '在 Cluster 里怎么使用 MGET 或 Lua 操作多个 key？', a: '所有 key 必须在同一个槽，否则报 CROSSSLOT 错误。用 **hash tag**：只对花括号里的内容做哈希，比如 {{user:1}:cart} 和 {{user:1}:order}。注意不要让所有键都用同一个 tag，会造成数据倾斜。' },
      ] },
      { lv: 2, q: 'Redis 主从复制的流程？', a: '1. 从节点发送 {PSYNC runid offset}\n2. 首次连接或偏移量太旧：**全量同步**。主节点执行 BGSAVE，发送 RDB，同时把新命令写入复制缓冲区，RDB 发完后补发\n3. 偏移量还在复制积压缓冲区内：**增量同步**，只补发缺失部分\n4. 之后持续传播命令', f: [
        { q: '复制积压缓冲区太小会怎样？', a: '从节点短暂断网后，缺失的数据已经被覆盖，只能重新全量同步，主节点再次 fork 和传输大文件，可能引发恶性循环。应当按「平均断线秒数 × 每秒写入量 × 2」设置 {repl-backlog-size}，默认只有 1 MB。' },
      ] },
    ],
    refs: [['Redis 文档：持久化', 'https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/'], ['Redis 文档：键淘汰', 'https://redis.io/docs/latest/develop/reference/eviction/'], ['Redis 文档：哨兵', 'https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/'], ['Redis Cluster 规范', 'https://redis.io/docs/latest/operate/oss_and_stack/reference/cluster-spec/'], ['为什么是 16384 个槽（作者回复）', 'https://github.com/redis/redis/issues/2576']],
  });

  /* ---------- 写时复制 ---------- */
  CS.demo('rdb-cow', {
    title: 'BGSAVE：一边拍照，一边继续营业', size: [920, 440],
    intro: '内存里有四个数据页。蓝线是主进程的页表，绿线是子进程的页表。',
    setup(s) {
      s.n.p = s.host(110, 182, 'cache', { label: '主进程', sub: '继续处理请求', tone: 'blue', k: 1.25 }); s.panel(300, 40, 320, 270, '物理内存');
      s.d.pg = ['A = 1', 'B = 2', 'C = 3', 'D = 4'].map((t, i) => s.box(530, 96 + i * 56, 120, 42, { label: t, tone: 'blue', mono: true, size: 16 })); s.d.pl = s.d.pg.map(p => s.link(s.n.p, p, { tone: 'blue', lw: 1.6 }));
      s.panel(700, 220, 180, 190, 'RDB 文件', { tone: 'green' }); s.d.f = 0; s.wr = async (i, t) => { await s.fly(s.d.pg[i], [790, 268 + s.d.f * 34], { label: t, tone: 'green', ms: 650, via: s.n.c ? [s.n.c] : [] }); s.text(790, 268 + s.d.f * 34, t, { mono: true, size: 15, weight: 600, tone: 'green' }); s.d.f++; };
    },
    steps: [
      { t: 'fork 出子进程，只复制页表', d: '==不复制数据==，两个进程的页表指向同一批物理页，并全部标记为只读。复制页表时主进程会短暂卡住，内存越大越久。', async run(s) { s.n.c = s.host(790, 104, 'gear', { label: '子进程', sub: '专心写文件', tone: 'green', k: 1.25 }); if (!s.instant) await s.n.c.pop(); s.d.cl = s.d.pg.map(p => s.link(s.n.c, p, { tone: 'green', lw: 1.6 })); s.d.pg.forEach(p => p.tone('gray')); } },
      { t: '子进程开始逐页写入文件', d: '此时它看到的数据和 fork 那一刻完全一样。', async run(s) { await s.wr(0, 'A = 1'); await s.wr(1, 'B = 2'); } },
      { t: '这时来了一条 SET C 9', d: '主进程要修改 C 所在的页，但它是只读的，触发缺页中断。', async run(s) { await s.fly([110, 340], s.n.p, { label: 'SET C 9', tone: 'orange', ms: 600 }); s.d.pg[2].tone('red'); if (!s.instant) await s.d.pg[2].shake(); } },
      { t: '写时复制：只复制被改的那一页', d: '内核把这一页（4 KB）复制一份给主进程修改。==子进程仍然指向旧页==，看到的 C 还是 3。其他三页依然共享，没有任何开销。', async run(s) { s.d.c2 = s.box(376, 208, 104, 42, { label: 'C = 3', tone: 'blue', mono: true, size: 16 }); if (!s.instant) { s.d.c2.set({ x: 530 }); await s.d.c2.to({ x: 376 }, 500); } s.d.pl[2].remove(); s.link(s.n.p, s.d.c2, { tone: 'blue', lw: 1.6 }); s.d.c2.label('C = 9'); s.d.pg[2].tone('gray'); if (!s.instant) await s.d.c2.pulse(1); } },
      { t: '子进程继续写完', d: '文件里是 A1、B2、C3、D4，==正好是 fork 那一瞬间的快照==，不会出现一半新一半旧。写完后替换旧的 RDB 文件，子进程退出，旧的 C 页被释放。如果期间几乎所有页都被改过，内存占用最多翻倍。', async run(s) { await s.wr(2, 'C = 3'); await s.wr(3, 'D = 4'); s.check(850, 240); } },
    ],
  });

  /* ---------- 过期删除 ---------- */
  CS.demo('expire', {
    type: 'sim', title: '过期键的清理', size: [920, 270],
    stats: [{ key: 'dead', label: '过期但仍占内存', tone: 'red' }, { key: 'lz', label: '惰性删除', tone: 'blue' }, { key: 'pd', label: '定期删除', tone: 'purple' }, { key: 'cpu', label: '定期抽查次数' }],
    controls: [{ type: 'toggle', key: 'lazy', label: '惰性删除', value: true }, { type: 'toggle', key: 'per', label: '定期删除', value: true }, { type: 'range', key: 'q', label: '每秒访问', min: 0, max: 60, step: 5, value: 15 }],
    intro: '每个格子是一个键，不断有新键写入，每个键存活 2 到 8 秒。',
    init(s) { const d = (s.d = { t: 0, a: [], lz: 0, pd: 0, ck: 0, acc: 0, pt: 0 }); for (let i = 0; i < 120; i++) { const x = 32 + (i % 24) * 37.2, y = 32 + Math.floor(i / 24) * 48, r = CS.S('rect', { x: x - 15, y: y - 18, width: 31, height: 36, rx: 4, class: 'bx' }, CS.S('g', { class: 't-green' }, s.mid)); d.a.push({ r, end: Math.random() * 8, on: true, fl: 0 }); } },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; const free = d.a.filter(o => !o.on); for (let i = 0; i < Math.min(free.length, Math.ceil(dt * 26)); i++) { const o = free[Math.floor(Math.random() * free.length)]; if (o.on || d.t - (o.off || 0) < 0.6) continue; o.on = true; o.end = d.t + 2 + Math.random() * 6; }
      const kill = (o, k) => { o.on = false; o.off = d.t; o.fl = k; d[k]++; };
      d.acc += dt * v.q; while (d.acc >= 1) { d.acc--; const o = d.a[Math.floor(Math.random() * 120)]; if (o.on && o.end < d.t && v.lazy) kill(o, 'lz'); else if (o.on) o.hit = d.t; }
      d.pt += dt; if (d.pt > 0.4) { d.pt = 0; if (v.per) for (let r = 0; r < 4; r++) { const live = d.a.filter(o => o.on); let bad = 0; for (let i = 0; i < 12; i++) { const o = live[Math.floor(Math.random() * live.length)]; d.ck++; if (o && o.on && o.end < d.t) { kill(o, 'pd'); bad++; } } if (bad / 12 <= 0.1) break; } }
      let dead = 0; d.a.forEach(o => { const ex = o.on && o.end < d.t; if (ex) dead++; const t = !o.on ? (d.t - o.off < 0.5 ? (o.fl === 'lz' ? 'blue' : 'purple') : 'gray') : ex ? 'red' : 'green', op = !o.on && d.t - o.off >= 0.5 ? 0.18 : 1; if (o.tn !== t) { o.tn = t; o.r.parentNode.setAttribute('class', 't-' + t); } const solid = !o.on && op === 1; if (o.so !== solid) { o.so = solid; o.r.setAttribute('class', 'bx' + (solid ? ' solid' : '')); } if (o.op !== op) { o.op = op; o.r.style.opacity = op; } });
      api.stat('dead', dead + ' / 120'); api.stat('lz', d.lz); api.stat('pd', d.pd); api.stat('cpu', d.ck);
      const m = !v.lazy && !v.per ? '两个都关掉：过期键永远留在内存里，全变成红色。' : v.lazy && !v.per ? '只有惰性删除：==没人访问的过期键会一直占着内存==。访问越少，红色越多。' : !v.lazy ? '只有定期删除：总有一些过期键还没抽到。如果不做惰性检查，客户端就可能读到已过期的数据，所以惰性删除必不可少。' : '两者配合：蓝色闪烁是访问时发现并删除，紫色闪烁是定期抽查删除。红色始终保持在很低的比例，CPU 开销也可控。'; if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- 淘汰策略 ---------- */
  const CAP = 24, POL = [['lru', 'LRU 最久没访问', 'blue'], ['lfu', 'LFU 访问最少', 'green'], ['rnd', '随机', 'gray']];
  CS.demo('evict', {
    type: 'sim', title: '同样的访问，三种淘汰策略', size: [920, 400],
    stats: [{ key: 'lru', label: 'LRU 最近命中率', tone: 'blue' }, { key: 'lfu', label: 'LFU 最近命中率', tone: 'green' }, { key: 'rnd', label: '随机 最近命中率' }],
    controls: [{ type: 'range', key: 'sp', label: '每秒访问', min: 10, max: 120, step: 10, value: 60 }, { type: 'button', label: '来一次全量扫描', tone: 'red', act: s => { s.d.scan = 60; } }, { type: 'button', label: '热点换一批', tone: 'yellow', act: s => { s.d.hot = (s.d.hot + 16) % 48; s.d.note = '热点换了一批。LRU 很快适应；LFU 里==旧热点的计数还很高，需要时间衰减==，命中率恢复得慢一些。'; s.d.nt = s.d.t; } }],
    intro: '橙色是当前的热点键，80% 的访问集中在它们身上。每个缓存只能放 24 个键。',
    init(s) {
      const d = (s.d = { t: 0, acc: 0, hot: 0, scan: 0, n: 0, c: {}, h: { lru: [], lfu: [], rnd: [] }, last: 0 });
      POL.forEach(([k, t, tone], i) => { const x0 = 22 + i * 300; s.panel(x0, 12, 276, 178, t, { tone }); const cells = Array.from({ length: CAP }, (_, j) => { const b = s.box(x0 + 30 + (j % 6) * 43, 58 + Math.floor(j / 6) * 34, 38, 28, { label: '', size: 12.5, mono: true, r: 4, tone: 'gray' }); return b; }); d.c[k] = { cells, slot: Array(CAP).fill(null), ix: new Map(), rec: [] }; });
      d.p = s.plot(60, 226, 820, 126, { xmax: 30, ymax: 100, yt: [0, 50, 100], yu: '%', xl: '最近 30 秒的命中率' }); POL.forEach(([k, , tone]) => d.p.line(k, tone, { lw: k === 'rnd' ? 1.8 : 2.8 }));
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; d.acc += dt * v.sp; const isHot = k => k < 100 && (k - d.hot + 64) % 64 < 16;
      while (d.acc >= 1) {
        d.acc--; d.n++; let k; if (d.scan > 0 && d.n % 2) { d.scan--; k = 100 + d.scan; if (d.scan === 59) d.nt = d.t; } else k = Math.random() < 0.8 ? (d.hot + Math.floor(Math.pow(Math.random(), 1.3) * 16)) % 64 : Math.floor(Math.random() * 64);
        POL.forEach(([p]) => { const c = d.c[p]; let i = c.ix.get(k); const hit = i != null; if (!hit) { i = c.slot.indexOf(null); if (i < 0) { const smp = p === 'rnd' ? [Math.floor(Math.random() * CAP)] : Array.from({ length: 5 }, () => Math.floor(Math.random() * CAP)); i = smp.reduce((a, b) => { const A = c.slot[a], B = c.slot[b]; return p === 'lfu' ? (B.f * Math.pow(0.5, (d.n - B.at) / 500) < A.f * Math.pow(0.5, (d.n - A.at) / 500) ? b : a) : B.at < A.at ? b : a; }); c.ix.delete(c.slot[i].k); } c.slot[i] = { k, at: d.n, f: 1 }; c.ix.set(k, i); c.cells[i].label(k >= 100 ? '扫' : k); } else { const o = c.slot[i]; o.f = o.f * Math.pow(0.5, (d.n - o.at) / 500) + 1; o.at = d.n; } if (k < 100) { c.rec.push(hit ? 1 : 0); if (c.rec.length > 90) c.rec.shift(); } });
      }
      POL.forEach(([p]) => { const c = d.c[p]; c.slot.forEach((o, i) => { const t = !o ? 'gray' : o.k >= 100 ? 'red' : isHot(o.k) ? 'orange' : 'gray'; if (c.cells[i]._t !== t) { c.cells[i]._t = t; c.cells[i].tone(t); } }); });
      if (d.t - d.last > 0.25) { d.last = d.t; POL.forEach(([p]) => { const r = d.c[p].rec, x = r.length > 20 ? (r.reduce((a, b) => a + b, 0) / r.length) * 100 : null; if (x != null) d.h[p].push([d.t, x]); while (d.h[p].length && d.h[p][0][0] < d.t - 30) d.h[p].shift(); d.p.L[p].pts = d.h[p].map(([t, y]) => [t - d.t + 30, y]); d.p.draw(p); api.stat(p, x == null ? '–' : Math.round(x) + '%'); }); }
      if (d.scan === 1) d.note = '一次全量扫描涌进来（红色）。==LRU 认为刚访问过的就是重要的，热点被大量挤出==；LFU 知道它们只被访问过一次，损失小得多。';
      if (d.note && d.t - d.nt > 14) d.note = null; const m = d.note || '稳定的热点下，LRU 和 LFU 都明显好于随机。随机策略会误删热点键。'; if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- 哨兵 ---------- */
  CS.demo('sentinel', {
    title: '主节点失联之后', size: [920, 470],
    options: [{ key: 'm', label: '场景', choices: [['ok', '主节点宕机'], ['split', '网络分区（脑裂）']] }],
    intro: '三个哨兵监视一主两从。',
    setup(s, o) {
      s.n.s = [0, 1, 2].map(i => s.host(300 + i * 170, 66, 'shield', { label: '哨兵 ' + (i + 1), tone: 'purple', k: 1.05 })); s.n.m = s.host(o.m === 'split' ? 170 : 300, 250, 'cache', { label: '主节点', sub: 'offset 1000', tone: 'orange', k: 1.2 });
      s.n.r = [0, 1].map(i => s.host(520 + i * 190, 250, 'cache', { label: '从节点 ' + (i + 1), sub: 'offset ' + [998, 990][i], tone: 'green', k: 1.2 })); s.n.c = s.host(o.m === 'split' ? 170 : 410, 408, 'service', { label: o.m === 'split' ? '客户端 1' : '客户端', tone: 'blue', k: 1.1 }); if (o.m === 'split') s.n.c2 = s.host(620, 408, 'service', { label: '客户端 2', tone: 'blue', k: 1.1 });
      s.up = (a, b) => { const n = s.line(a.x, a.y - 30, b.x, b.y + 64, { tone: 'blue' }); n.lab = CS.mkText(n.el, (a.x + b.x) / 2 + 26, (a.y + b.y) / 2 + 20, '写入', { size: 12.5, cls: 'halo mut' }); return n; }; s.d.w = s.up(s.n.c, s.n.m); s.d.rep = s.n.r.map((r, i) => s.path('M' + (s.n.m.x + 30) + ' 236C' + (s.n.m.x + 90) + ' ' + (180 - i * 22) + ' ' + (r.x - 90) + ' ' + (180 - i * 22) + ' ' + (r.x - 26) + ' 232', { tone: 'gray', dash: true })); s.n.say = s.text(o.m === 'split' ? 400 : 780, 408, '', { size: 15.5, weight: 700 });
    },
    steps: o => o.m === 'ok' ? [
      { t: '哨兵每秒 PING 一次', d: '同时哨兵之间通过主节点上的发布订阅频道互相发现。', async run(s) { await Promise.all(s.n.s.map(x => s.fly(x, s.n.m, { label: 'PING', tone: 'purple', ms: 600 }))); await Promise.all(s.n.s.map(x => s.fly(s.n.m, x, { label: 'PONG', tone: 'orange', ms: 600 }))); } },
      { t: '主节点宕机，哨兵 1 认为它「主观下线」', d: '超过 {down-after-milliseconds}（默认 30 秒）没有有效回复。==但可能只是哨兵 1 自己的网络有问题==，不能一个人说了算。', async run(s) { s.n.m.tone('red'); s.n.m.dim(0.6); await s.fly(s.n.s[0], s.n.m, { label: 'PING', tone: 'purple', ms: 700, lost: 0.7 }); s.n.s[0].tone('yellow'); } },
      { t: '问其他哨兵，达到 quorum，「客观下线」', d: 'quorum 设为 2，表示至少 2 个哨兵同意才算真的挂了。', async run(s) { await Promise.all([1, 2].map(i => s.fly(s.n.s[0], s.n.s[i], { label: '它挂了吗？', tone: 'yellow', ms: 600, arc: 34 }))); await Promise.all([1, 2].map(i => s.fly(s.n.s[i], s.n.s[0], { label: '同意', tone: 'green', ms: 600, arc: 34 }))); s.n.s.forEach(x => x.tone('yellow')); } },
      { t: '投票选出一个领头哨兵来执行切换', d: '每个哨兵在每一轮只有一票，先到先得，==得票超过半数==才能当选。避免多个哨兵同时切换出不同的主节点。', async run(s) { s.n.s.forEach(x => x.tone('purple')); await Promise.all([1, 2].map(i => s.fly(s.n.s[i], s.n.s[0], { label: '投你', tone: 'purple', ms: 600, arc: 34 }))); s.n.s[0].tone('orange'); if (!s.instant) await s.n.s[0].pulse(2); } },
      { t: '挑选新主：从节点 1 的数据最新', d: '先看优先级配置，再看复制偏移量，最后看运行 ID。offset 998 比 990 大，丢得最少。对它发送 {REPLICAOF NO ONE}。', async run(s) { s.d.rep.forEach(x => x.remove()); await s.fly(s.n.s[0], s.n.r[0], { label: 'REPLICAOF NO ONE', tone: 'orange', ms: 800 }); s.n.r[0].tone('orange').label('新主节点'); if (!s.instant) await s.n.r[0].pulse(1); } },
      { t: '其余从节点改道，通知客户端', d: '旧主节点恢复后，会被降为从节点。注意旧主 offset 是 1000，新主只有 998，==最后两条写入已经丢了==，这是异步复制的代价。', async run(s) { await s.fly(s.n.s[0], s.n.r[1], { label: '复制新主', tone: 'purple', ms: 600 }); s.path('M546 250H684', { tone: 'gray', dash: true }); s.d.w.remove(); await s.fly(s.n.s[0], s.n.c, { label: '新地址', tone: 'purple', ms: 700 }); s.up(s.n.c, s.n.r[0]); s.n.say.label('切换完成').tone('green'); } },
    ] : [
      { t: '网络断开，主节点被隔离在左边', d: '主节点其实==还活着==，客户端 1 也还能连上它。但右边的哨兵和从节点都联系不上它了。', async run(s) { s.d.cut = s.line(290, 150, 290, 450, { tone: 'red', dash: true, lw: 3 }); s.d.cutT = s.text(290, 458, '网络分区', { size: 13, tone: 'red', weight: 700 }); s.d.rep.forEach(x => x.remove()); await Promise.all(s.n.s.map(x => s.fly(x, s.n.m, { label: 'PING', tone: 'purple', ms: 700, lost: 0.6 }))); } },
      { t: '哨兵选出新主节点', d: '三个哨兵都在右边，一致认为主节点下线，提升从节点 1。此时==系统里有两个主节点==，这就是脑裂。', async run(s) { await s.fly(s.n.s[1], s.n.r[0], { label: '你来当主', tone: 'orange', ms: 700 }); s.n.r[0].tone('orange').label('新主节点'); s.up(s.n.c2, s.n.r[0]); } },
      { t: '客户端 1 还在往旧主写数据', d: '旧主完全不知道自己已经被取代，照常返回成功。', async run(s) { for (let i = 0; i < 3; i++) await s.fly(s.n.c, s.n.m, { label: '订单 ' + (i + 1), tone: 'blue', ms: 420 }); s.n.m.sub('offset 1003'); } },
      { t: '网络恢复，旧主被降级，数据清空', d: '旧主变成从节点，==丢弃自己的数据==，从新主全量同步。那三个订单永远消失了，客户端 1 却都收到过成功。', async run(s) { s.d.cut.remove(); s.d.cutT.remove(); s.d.w.remove(); await s.fly(s.n.r[0], s.n.m, { label: '全量同步', tone: 'orange', ms: 900 }); s.n.m.tone('green').label('从节点').sub('offset 998'); s.n.say.label('丢失 3 个订单').tone('red'); } },
      { t: '缓解：没有从节点跟随时，拒绝写入', d: '{min-replicas-to-write 1} 加 {min-replicas-max-lag 10}：主节点发现 10 秒内没有任何从节点回应，就==主动拒绝写请求==。这样最多丢 10 秒，不能完全避免。需要绝对不丢，应当用基于 Raft 的系统。', async run(s) { s.n.say.label('min-replicas-to-write 1').tone('yellow'); await s.wait(200); } },
    ],
  });

  /* ---------- 哈希槽 ---------- */
  const crc16 = (CS.crc16 = str => { let c = 0; for (const b of new TextEncoder().encode(str)) { c ^= b << 8; for (let i = 0; i < 8; i++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; } return c; });
  const tagOf = k => { const a = k.indexOf('{'); if (a < 0) return k; const b = k.indexOf('}', a + 1); return b > a + 1 ? k.slice(a + 1, b) : k; };
  CS.slotOf = k => crc16(tagOf(k)) % 16384;
  CS.demo('cluster-slot', {
    type: 'widget', title: '这个 key 在哪个节点', intro: '算法和真实的 {CLUSTER KEYSLOT} 命令完全一致，你可以在 redis-cli 里验证。',
    mount(root, api) {
      const v = { n: 3 }, inp = el('input', { type: 'text', value: 'user:1001', 'aria-label': '输入 key', maxlength: 60 }), chips = el('div.w-chips'), bar = el('div', { style: { display: 'flex', height: '54px', borderRadius: '6px', overflow: 'visible', position: 'relative', margin: '40px 0 14px' } }), out = el('div'), panel = el('div.d-panel');
      const TN = ['blue', 'green', 'orange', 'purple'], own = (slot, n) => { if (n === 3) return Math.min(2, Math.floor(slot / 5461.34)); const w = 5461.34, i = Math.min(2, Math.floor(slot / w)), off = slot - i * w; return off < w / 4 ? 3 : i; };
      const seen = [];
      const draw = () => {
        const k = inp.value, tag = tagOf(k), c = crc16(tag), slot = c % 16384, nd = own(slot, v.n); bar.textContent = '';
        const seg = v.n === 3 ? [[0, 5461, 0], [5461, 10923, 1], [10923, 16384, 2]] : [0, 1, 2].flatMap(i => { const a = i * 5461.34; return [[a, a + 1365, 3], [a + 1365, a + 5461.34, i]]; });
        seg.forEach(([a, b, i]) => bar.append(el('div.t-' + TN[i], { style: { width: ((b - a) / 16384) * 100 + '%', background: 'var(--f)', borderTop: '4px solid var(--e)', borderRight: '1px solid var(--stage)', color: 'var(--x)', display: 'grid', placeItems: 'center', font: '600 14px/1.2 var(--sans)', overflow: 'hidden' } }, b - a > 2000 ? '节点 ' + 'ABCD'[i] : 'D')));
        bar.append(el('div', { style: { position: 'absolute', left: (slot / 16384) * 100 + '%', top: '-10px', bottom: '-6px', width: '3px', background: 'var(--ink)', transition: 'left .35s' } }, el('b', { style: { position: 'absolute', bottom: '100%', left: slot > 13000 ? 'auto' : '0', right: slot > 13000 ? '0' : 'auto', transform: slot > 13000 ? '' : 'translateX(-30%)', whiteSpace: 'nowrap', font: '700 15px/1.6 var(--num)' } }, '槽 ' + slot)));
        const wrong = (nd + 1) % v.n, code = t => '<code>' + esc(t) + '</code>';
        out.innerHTML = '<p style="margin:0"><b>' + (tag !== k ? '只对花括号里的 ' + code(tag) + ' 计算：' : '') + '</b>CRC16 = ' + c + '，' + c + ' % 16384 = <b>' + slot + '</b>，由<b>节点 ' + 'ABCD'[nd] + '</b> 负责。</p><p style="margin:8px 0 0">如果客户端问错了，去问节点 ' + 'ABCD'[wrong] + '：<br><code>GET ' + esc(k) + '</code><br><code>(error) MOVED ' + slot + ' 10.0.0.' + (nd + 1) + ':6379</code></p>' + (v.n === 4 ? '<p style="margin:8px 0 0">' + inline('节点 D 从每个旧节点各接管了四分之一的槽。==只有这些槽里的键需要搬迁==，其余 75% 完全不动。') + '</p>' : '');
      };
      ['user:1001', 'user:1002', '{user:1001}:cart', '{user:1001}:order', 'foo', '你好'].forEach(k => chips.append(el('button', { type: 'button', onclick: () => { inp.value = k; draw(); }, style: { fontFamily: 'var(--mono)' } }, k)));
      inp.addEventListener('input', draw); root.append(el('div.w-row', el('label.w-in', { style: { flex: '1 1 260px' } }, '输入任意 key', inp)), chips, bar, out, panel); api.controls(panel, [{ type: 'seg', key: 'n', label: '集群规模', choices: [[3, '3 个主节点'], [4, '扩容到 4 个']], value: 3 }], v, draw); draw();
    },
  });
})();
