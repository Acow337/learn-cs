(() => {
  const CS = window.CS, { el } = CS;
  const dash = (n, on) => (n.rect.classList.toggle('dash', on), n);

  CS.chapter({
    id: 'os-alloc', line: 'O', no: 9, freq: 3,
    name: '内存分配：从 malloc 到 OOM', short: '内存分配', en: 'malloc, Buddy System, Slab & OOM', kw: 'malloc free brk sbrk mmap munmap ptmalloc tcache arena jemalloc tcmalloc 伙伴系统 buddy slab slub kmalloc 内部碎片 外部碎片 overcommit OOM Killer oom_score_adj 137 内存泄漏 RSS malloc_trim',
    sum: '几十字节是怎么从 4 KB 的页里切出来的，free 之后去了哪，全用光了又会杀掉谁。',
    lead: '内存分配像一条供应链：==内核按页批发，malloc 按字节零售==。搞清楚每一层手里留着什么货，就能回答两个最常见的疑问：free 了为什么内存不降？没人动它，进程为什么被杀了？',
    tldr: [
      'malloc 是 C 库里的函数，不是系统调用。它一次多要一些，再慢慢零售。',
      '小块从**堆**里切（{brk}）；超过 128 KB 的大块用 **mmap** 单独要，这个门槛会自动调整。',
      '实际占用 = 你要的 + 8 字节头，再对齐到 16。所以 free 不用告诉它有多大。',
      'free 小块只是放回分配器手里，==不会马上还给系统==；mmap 来的大块会立刻归还。',
      '**伙伴系统**管物理页：按 2 的幂切开，释放时和自己的伙伴合并，解决外部碎片。',
      '**slab** 管内核小对象：把页切成一样大的格子，解决内部碎片，还能复用热缓存。',
      '内核允许**超额承诺**：申请时不较真，真用到没有了，才请出 OOM Killer。',
      'OOM 按占用内存打分，{oom_score_adj} 可以加减分，−1000 表示永远不杀。',
    ],
    body: String.raw`
## 一条供应链，四层

| 谁 | 经手的单位 | 怎么补货 |
|---|---|---|
| 你的代码 | 几个字节到几 MB | {malloc}、{new} |
| 用户态分配器（glibc、jemalloc） | 切成小块零售 | {brk} 或 {mmap}，向内核要一段虚拟地址 |
| 伙伴系统 | 物理页，按 1、2、4、8… 页 | 缺页时才真正给，不够就触发[回收](#os-paging) |
| slab | 内核自己用的小对象 | 向伙伴系统要整页，切成格子 |

## malloc：库里的零售商

每次要几十字节都进一趟内核就太贵了。所以分配器一次多要一点，之后尽量在用户态解决：

@demo os-malloc

每一块前面有 8 字节的**头**，记着自己多大，所以 {free(p)} 只要一个指针。两头加上对齐，100 字节实际占 112。

| | brk（移动堆顶） | mmap（单独一块） |
|---|---|---|
| 用在 | 小块 | 超过门槛的大块，默认 128 KB |
| 释放后 | 留在分配器手里，==只有堆顶那一段能还给内核== | 立刻整块归还 |
| 毛病 | 容易留下空洞 | 每次都要系统调用，还要重新缺页、清零 |

多线程同时 malloc 会抢锁，所以每个线程有自己的小抽屉（tcache），最近释放的小块先放里面，==取用不加锁==。抽屉没有时，再去多个**分配区**（arena）里拿，64 位系统上最多有核数 × 8 个。

:::case 容器里的程序，内存比预想的多出好几百 MB
分配区多了，每个都会留着一些没归还的空闲内存，而且一段就预留 64 MB 的地址。线程很多的程序会因此显得内存虚高，Java 的本地内存就常被它坑。常见的缓解办法：设置环境变量 {MALLOC_ARENA_MAX=2}，或者换成 jemalloc、tcmalloc。
:::

## 伙伴系统：物理页的批发商

内核手里的空闲页，按 1、2、4、8…直到 1024 页（4 MB）分成 11 个等级排好队。要多少，就向上取到最近的 2 的幂。

@demo os-buddy

合并时怎么知道谁是伙伴？==把起点页号的某一位取反就行==：4 页的块，伙伴的起点就是自己的起点异或 4。一条指令算出来，不用查找。

:::warn 空闲内存还很多，却分配失败
因为要的是**连续**的物理页。跑久了，空闲页零零碎碎，单页很多，连着的大块一个都没有，这就是外部碎片。{cat /proc/buddyinfo} 能看到每个等级还剩几块。内核会尝试搬动页面来拼出大块，叫内存规整，搬的时候会有延迟。普通程序不怕这个，因为虚拟地址连续就够了。
:::

## slab：内核的小零件柜

内核频繁地创建目录项、inode、套接字这些几十到几百字节的小东西，每个都给一整页太浪费。slab 的做法是把页切成一样大的格子，用完放回格子，下次直接拿：

@demo os-slab

好处有三个：几乎没有浪费；拿和还都只是移动一下空闲链表；刚还回来的格子多半==还在 CPU 缓存里，再用很快==。现在的内核只剩 SLUB 这一种实现，SLOB 和老的 SLAB 分别在 6.4 和 6.8 被删掉了。用 {slabtop} 可以看各类对象占了多少。

## 实在没有了：OOM Killer

内核答应你的内存，可以比实际拥有的多，叫**超额承诺**。原因是大多数程序要得多、用得少，fork 之后更是如此。

| {overcommit_memory} | 态度 |
|---|---|
| 0（默认） | 只拒绝一眼看上去就离谱的：==单次==申请超过物理内存加 swap |
| 1 | 来者不拒 |
| 2 | 严格记账，总承诺不超过 swap + 一半内存（比例可调） |

承诺总有兑现不了的时候。回收、换出、规整都试过还是不够，内核就挑一个进程杀掉：

@demo os-oom

:::case 进程莫名其妙没了，日志里什么都没有
程序是被 SIGKILL 杀掉的，来不及写日志。到内核日志里找：{dmesg -T | grep -i 'killed process'}。容器的退出码是 **137**，也就是 128 + 9，再看平台有没有标出 OOMKilled。==要分清是整台机器不够，还是这个容器超过了自己的上限==，后者哪怕机器还有大把空闲内存也会被杀。
:::
`,
    myths: [
      { s: 'free 之后，内存马上就还给操作系统了，所以进程占用会立刻下降。', v: false, w: '小块只是还给了分配器，留着下次用。只有堆顶连成一大片的空闲，或者 mmap 来的大块，才会还给系统。所以 RSS 不降不等于泄漏。' },
      { s: 'malloc(100) 在堆里实际占用的，比 100 字节多。', v: true, w: '要加上 8 字节的头，再对齐到 16 字节，一共 112。大量申请几个字节的小对象，浪费会非常可观：malloc(1) 也要占 32 字节。' },
      { s: '内存不足时，内核会杀掉那个正在申请内存的进程。', v: false, w: '默认是给所有进程打分，杀得分最高的，通常是占内存最多的那个，==往往就是你的数据库==。触发者可能只是个小进程，刚好踩中了最后一根稻草。' },
      { s: '伙伴系统解决了所有的碎片问题。', v: false, w: '它缓解的是**外部**碎片。代价是只能给 2 的幂，要 5 页就得给 8 页，浪费的 3 页是**内部**碎片。所以小对象要靠 slab 来补。' },
    ],
    qa: [
      { lv: 3, q: 'malloc 的底层是怎么工作的？', a: 'malloc 是 C 库函数。\n\n- 先看线程自己的缓存里有没有合适的块，有就直接返回，不加锁\n- 没有，就去分配区的各种空闲链表里找，找不到再从堆顶切\n- 堆不够了，用 {brk} 把堆顶往上推，一次多要一些\n- 超过门槛（默认 128 KB）的大块，直接用 {mmap} 单独映射\n\n到这里拿到的只是==虚拟地址==，第一次写入时触发缺页，才分配物理页。', f: [
        { q: 'free 只传一个指针，怎么知道要释放多大？', a: '每一块内存前面有一个隐藏的头，记录了块的大小和几个标志位。free 把指针往前挪一点就能读到。这也是为什么越界写会引发莫名其妙的崩溃：==写坏了后面那块的头==，等到 free 时才爆发。' },
        { q: 'new 和 malloc 有什么区别？', a: 'new 是 C++ 运算符，会调用构造函数、返回带类型的指针，失败抛异常；malloc 只给一块原始内存，失败返回空指针。new 的底层通常还是调用 malloc。' },
        { q: '为什么不全部用 mmap？', a: '每次都要系统调用；释放后再申请，又要重新缺页、重新清零；最小单位是一页，几十字节也要占 4 KB。所以只有大块才值得。' },
      ] },
      { lv: 3, q: 'free 之后，内存会还给操作系统吗？为什么进程的内存一直不降？', a: '分情况。mmap 来的大块立刻归还。堆里的小块先留在分配器手里：能和相邻的空闲块合并，如果连到堆顶、并且超过 128 KB，才会把堆顶往回缩。==只要堆顶附近还有一小块在用，下面空出再多也缩不回去==。所以内存冲高之后不回落，是很常见的正常现象。', f: [
        { q: '怎么判断是内存泄漏，还是分配器留着没还？', a: '看趋势。同样的负载反复跑：如果 RSS 涨到某个高度后**稳定下来**，是分配器在复用；如果==每一轮都往上涨、没有上限==，才像泄漏。也可以调用 {malloc_trim(0)}，马上大幅下降的话，就说明是空闲内存没归还。' },
        { q: '换成 jemalloc 为什么经常有效？', a: '它把相近大小的对象放在一起，空洞更少；还会按时间把长期不用的页主动还给系统。Redis 在 Linux 上默认就用它。代价是要额外引入依赖，表现和版本、参数有关，换之前要压测。' },
      ] },
      { lv: 2, q: '伙伴系统和 slab 分别解决什么问题？', a: '伙伴系统管理**物理页**，按 2 的幂分配，释放时和相邻的伙伴合并，减少外部碎片。\n\nslab 建在它上面，管理**比页小的内核对象**，把整页切成同样大小的格子，减少内部碎片，并且每个 CPU 有自己的空闲链表，分配几乎不加锁。\n\n打个比方，一个是批发仓库，一个是零件柜。', f: [
        { q: '伙伴的地址怎么算？', a: '大小为 2 的 k 次方页的块，起点一定是它的整数倍。伙伴的起始页号 = 自己的页号==异或 2 的 k 次方==。例如 4 页的块起点是 8，伙伴起点就是 12；反过来 12 的伙伴就是 8。两个都空闲，才能合并成起点为 8 的 8 页大块。' },
        { q: '用户程序的 malloc 用不用 slab？', a: '不直接用。slab 是内核给自己用的，用户态分配器有自己的一套，但思路相通：tcache、jemalloc 也都是按大小分级、线程本地缓存。' },
      ] },
      { lv: 3, q: 'OOM Killer 是怎么选进程的？怎么保护重要的进程？', a: '给每个进程打分：==占用的物理内存 + 换出的部分 + 页表==，再加上 {oom_score_adj} 换算出来的调整量，得分最高的被杀。\n\n保护办法是把 {oom_score_adj} 调低，范围 −1000 到 1000，−1000 表示绝不选它。systemd 服务可以用 {OOMScoreAdjust} 配置。不过保护了它，被杀的就是别人，根本办法还是限制内存用量、留足余量。', f: [
        { q: '容器里的 OOM 和整机 OOM 有什么区别？', a: '容器有自己的内存上限。超过上限又回收不出来时，内核==只在这个容器里==挑一个杀，和整机剩多少内存无关。内核日志里写的是 {Memory cgroup out of memory}。如果杀的是容器的主进程，整个容器就退出，退出码 137。\n\nKubernetes 从 1.28 起，在 cgroup v2 的机器上默认==把容器里的进程一起杀掉==，免得只死一个，剩下的半死不活。' },
        { q: 'Kubernetes 里谁先被杀？', a: '按服务质量等级设置调整值：请求和上限都写满且相等的 Guaranteed 是 −997，几乎不会被选中；什么都没写的 BestEffort 是 1000，最先被杀；中间的 Burstable 按请求量计算，请求得越多越安全。' },
      ] },
      { lv: 2, q: '机器只有 16 GB 内存，程序申请了 100 GB，会成功吗？', a: '默认策略下，==一次==申请 100 GB 会失败，因为超过了物理内存加 swap 的总量。但分成一百次、每次 1 GB，通常都会成功，因为内核只检查单次是否离谱。拿到的都是虚拟地址，等真正写入、物理内存用光时，才会触发 OOM。', f: [
        { q: '为什么要允许超额承诺？', a: '很多程序申请的远多于使用的；最典型的是 fork：一个 10 GB 的进程 fork 后马上 exec，理论上需要再来 10 GB，实际几乎用不到。如果严格记账，这种 fork 会直接失败。Redis 建议把 {overcommit_memory} 设成 1，也是怕后台保存时 fork 不出来。' },
      ] },
      { lv: 2, q: '怎么排查内存泄漏？', a: '1. 先确认：固定负载下，RSS 是不是一直涨、没有上限\n2. 分清是哪一类：语言自己的堆，还是堆外（本地库、线程栈、映射文件）\n3. 用工具定位：C/C++ 用 AddressSanitizer 或 Valgrind；Java 对比两次堆转储；Go 用 pprof 的 heap\n4. 不方便重启时，可以用 eBPF 的 {memleak} 挂上去，看哪些调用栈只申请不释放', f: [
        { q: '进程的内存不高，机器的可用内存却一直少，怎么查？', a: '看是不是内核用掉了。{free} 里的 buff/cache 大多可以回收；{slabtop} 看内核对象，常见的是目录项和 inode 缓存涨得很大；还有 tmpfs、共享内存也算在缓存里，但==不能随便回收==。具体步骤在[排查实战](#os-debug)。' },
      ] },
    ],
    refs: [['man 3 mallopt（门槛与分配区参数）', 'https://man7.org/linux/man-pages/man3/mallopt.3.html'], ['man 3 malloc_trim', 'https://man7.org/linux/man-pages/man3/malloc_trim.3.html'], ['内核文档：超额承诺', 'https://docs.kernel.org/mm/overcommit-accounting.html'], ['内核文档：内存分配指南', 'https://docs.kernel.org/core-api/memory-allocation.html'], ['Kubernetes 文档：节点压力驱逐与 OOM', 'https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/']],
  });

  /* ---------- malloc 三种剧情 ---------- */
  CS.demo('os-malloc', {
    title: '这块内存从哪来，又回到哪去', size: [940, 410],
    options: [{ key: 's', label: '剧情', value: 'small', choices: [['small', '小块'], ['big', '大块'], ['hole', '释放了却不还']] }],
    setup(s, o) {
      s.n.code = s.text(24, 30, '', { size: 17, mono: true, weight: 700, anchor: 'start' });
      s.n.sys = s.box(590, 34, 190, 44, { label: '系统调用 0 次', tone: 'gray', size: 15 }); s.n.rss = s.box(806, 34, 220, 44, { label: '物理内存 0', tone: 'gray', size: 15 }); s.d.sys = 0;
      if (o.s !== 'hole') { s.panel(16, 72, 300, 84, '线程的小抽屉 tcache', { tone: 'yellow' }); s.n.tc = s.text(166, 124, '（空）', { size: 14, cls: 'mut' }); }
      s.panel(16, 176, 908, 104, '堆：从低地址往高地址长', { tone: 'green' }); s.n.he = s.text(470, 236, '（还没有）', { size: 14, cls: 'mut' }); s.panel(16, 300, 908, 92, '映射区', { tone: 'blue' }); s.n.me = s.text(470, 350, '（空）', { size: 14, cls: 'mut' });
      if (o.s === 'hole') { s.n.he.hide(); s.d.b = Array.from({ length: 16 }, (_, i) => s.box(60 + i * 52, 232, 48, 56, { label: '', tone: 'orange', r: 3 })); s.d.b[15].label('在用').tone('red'); s.n.brk = s.text(896, 232, '← 堆顶', { size: 13, weight: 700 }); s.n.brk.set({ x: 892 }); s.n.rss.label('物理内存 100 MB').tone('red'); }
    },
    steps: o => {
      const sys = (s, n, t) => { s.d.sys += n; s.n.sys.label('系统调用 ' + s.d.sys + ' 次').tone(n ? 'red' : 'green'); if (!s.instant) s.n.sys.pop(); }, code = (s, t) => s.n.code.label(t), chunk = async (s, i, t, tone) => { const n = (s.n['c' + i] = s.box(92 + i * 128, 236, 120, 54, { label: t, sub: '112 字节', tone, subMono: false, r: 4 })); if (!s.instant) await n.pop(); };
      if (o.s === 'small') return [
        { t: '第一次 malloc(100)：先向内核多要一点', d: '先用 {brk} 问现在到哪了，再往上推 132 KB。==一次多要些，后面慢慢切==，不用次次进内核。', async run(s) { code(s, 'p = malloc(100);'); s.n.he.hide(); s.n.top = s.box(470, 236, 880, 58, { label: '还没切的 132 KB', tone: 'gray', dash: true, r: 4 }); sys(s, 2); if (!s.instant) await s.n.top.pop(); } },
        { t: '从头上切下 112 字节', d: '100 字节，加 8 字节的头，向上对齐到 16 的倍数，正好 112。', async run(s) { s.n.top.set({ x: 538 }); s.n.top.rect.setAttribute('width', 744); s.n.top.rect.setAttribute('x', -372); await chunk(s, 0, 'p', 'orange'); s.n.rss.label('物理内存 4 KB').tone('green'); } },
        { t: '接着 malloc，全在用户态解决', d: '又要了两次，系统调用次数==一次都没涨==。', async run(s) { code(s, 'q = malloc(100); r = malloc(100);'); s.n.top.set({ x: 666 }); s.n.top.rect.setAttribute('width', 488); s.n.top.rect.setAttribute('x', -244); await chunk(s, 1, 'q', 'orange'); await chunk(s, 2, 'r', 'orange'); sys(s, 0); } },
        { t: 'free(q)：放进抽屉，没还给内核', d: '每个线程、每种大小都有一个小抽屉，默认放 7 个（glibc 2.43 起放宽到 16 个）。==物理内存一点没降==。', async run(s) { code(s, 'free(q);'); s.n.c1.tone('gray').label('空闲'); s.n.tc.hide(); await s.fly([220, 210], [90, 132], { label: 'q', tone: 'yellow', ms: 600 }); s.n.t1 = s.box(90, 124, 100, 40, { label: '112 字节', tone: 'yellow', size: 13.5 }); sys(s, 0); } },
        { t: '再要 100 字节：直接从抽屉里拿', d: '不加锁、不查链表、不进内核。刚用过的内存多半还在 CPU 缓存里，==所以后放进去的先拿出来==。', async run(s) { code(s, 't = malloc(100);   // 和 q 是同一个地址'); await s.fly([90, 124], [220, 210], { label: '拿走', tone: 'yellow', ms: 600 }); s.n.t1.hide(); s.n.c1.label('t').tone('orange'); sys(s, 0); } },
      ];
      if (o.s === 'big') return [
        { t: 'malloc(1 MB)：超过门槛，单独要一块', d: '默认门槛是 128 KB。大块混在堆里会留下大空洞，所以用 {mmap} 单独映射。', async run(s) { code(s, 'p = malloc(1 << 20);'); s.n.me.hide(); s.n.m = s.box(470, 350, 700, 50, { label: '1 MB 虚拟地址（还没有物理页）', tone: 'gray', dash: true }); sys(s, 1); s.n.rss.label('物理内存 +0'); if (!s.instant) await s.n.m.pop(); } },
        { t: '写进去，物理内存才真的涨', d: '每碰到一页就触发一次[缺页](#os-paging)，写满 1 MB 大约要缺页 256 次。', async run(s) { code(s, 'memset(p, 1, 1 << 20);'); const g = s.group(0, 0).tone('blue'), r = CS.S('rect', { x: 120, y: 325, width: 0, height: 50, rx: 8, style: 'fill:var(--e);opacity:.35' }, g.el); s.n.f = g; await s.tween(1100, t => { r.setAttribute('width', 700 * t); s.n.rss.label('物理内存 ' + (t < 1 ? Math.round(t * 1024) + ' KB' : '1 MB')); }); dash(s.n.m.label('1 MB，已经有了物理页').tone('blue'), false); s.n.rss.tone('red'); } },
        { t: 'free(p)：整块立刻还给内核', d: '调用 {munmap}，虚拟地址和物理内存一起消失。这时再访问 p，就是段错误。', async run(s) { code(s, 'free(p);'); s.n.f.hide(); await s.n.m.hide(); s.n.me.label('（空）'); s.n.me.show(); sys(s, 1); s.n.rss.label('物理内存 0').tone('green'); } },
        { t: '门槛会自己往上调', d: '释放过一次 1 MB 的块，分配器就认为你可能反复用这么大的内存，把门槛提到 1 MB 以上（64 位最高 32 MB）。==下次同样的申请改从堆里走==：堆顶推上去一次，之后反复申请释放都不用再进内核，也省掉了重新缺页和清零。', async run(s) { code(s, 'p = malloc(1 << 20);   // 第二次'); s.n.he.hide(); s.n.top = s.box(470, 236, 700, 56, { label: '这次从堆里切', tone: 'green' }); sys(s, 2); if (!s.instant) await s.n.top.pop(); } },
      ];
      return [
        { t: '处理一个大请求，堆涨到了 100 MB', d: '里面全是小对象，每块都不大，但加起来很多。', async run(s) { code(s, '// 处理请求中'); if (!s.instant) await s.n.rss.pulse(1); } },
        { t: '处理完，几乎全部 free 掉', d: '只剩最后分配的那一小块还在用，比如往缓存里放了一条记录。', async run(s) { code(s, 'for (...) free(obj[i]);'); for (let i = 0; i < 15; i++) { s.d.b[i].label('').tone('gray'); if (!s.instant) await s.wait(40); } } },
        { t: '堆顶被它顶着，缩不回去', d: '堆只能从顶上往回缩，中间空出再多都没用。==物理内存还是 100 MB==。', async run(s) { s.n.x = s.cross(840, 188); s.n.t = s.text(700, 188, '想往回缩，被挡住了', { size: 14, weight: 700, tone: 'red', cls: 'halo' }); if (!s.instant) await s.d.b[15].shake(); } },
        { t: '看着像泄漏，其实是备用的', d: '下一个大请求来了，直接用这些空闲块，内存==不会继续涨==。这就是和泄漏的区别。', async run(s) { code(s, '// 又来一个请求'); s.n.x.hide(); s.n.t.hide(); for (let i = 0; i < 9; i++) { s.d.b[i].tone('orange'); if (!s.instant) await s.wait(50); } s.n.rss.tone('yellow'); } },
        { t: '真想还给系统，有两条路', d: '调用 {malloc_trim(0)}，它会把中间==整页都空闲==的部分也还掉；或者换成会定期归还的 jemalloc、tcmalloc。', async run(s) { code(s, 'malloc_trim(0);'); for (let i = 0; i < 15; i++) { s.d.b[i].tone('gray').cls('dash', true).dim(0.35); if (!s.instant) await s.wait(30); } s.n.rss.label('物理内存 约 7 MB').tone('green'); sys(s, 1); } },
      ];
    },
  });

  /* ---------- 伙伴系统 ---------- */
  const PAL = ['blue', 'orange', 'green', 'purple', 'red'];
  CS.demo('os-buddy', {
    type: 'widget', title: '64 页的小仓库：切开，再合上',
    intro: '点「要几页」来申请，点彩色的块来释放。留意释放时谁和谁能合并。',
    mount(root) {
      let B, id, last = '';
      const bar = el('div', { style: { display: 'flex', gap: '3px', height: '92px', margin: '0 0 6px', minWidth: '620px' } }), ruler = el('div', { style: { display: 'flex', justifyContent: 'space-between', font: '12.5px var(--num)', color: 'var(--ink2)', minWidth: '620px', margin: '0 0 12px' } }, ['第 0 页', '16', '32', '48', '64'].map(t => el('span', t))), lst = el('div.w-grid', { style: { margin: '0 0 12px' } }), msg = el('div.w-msg');
      const reset = () => { B = [{ o: 0, k: 6, u: 0 }]; id = 0; last = '整个仓库是一块 64 页的空闲区。'; draw(); };
      const ask = (n, quiet) => {
        const k = Math.ceil(Math.log2(n)), c = B.filter(b => !b.u && b.k >= k).sort((a, b) => a.k - b.k || a.o - b.o)[0]; if (!c) { const fr = B.filter(b => !b.u).reduce((a, b) => a + (1 << b.k), 0); last = '**分配失败。** 空闲一共还有 ' + fr + ' 页，' + (fr >= 1 << k ? '==但没有连续的 ' + (1 << k) + ' 页==，这就是外部碎片。' : '不够 ' + (1 << k) + ' 页。'); if (!quiet) draw(); return; }
        const log = []; while (c.k > k) { c.k--; const nb = { o: c.o + (1 << c.k), k: c.k, u: 0, hot: 1 }; B.splice(B.indexOf(c) + 1, 0, nb); log.push((2 << c.k) + ' → ' + (1 << c.k) + ' + ' + (1 << c.k)); }
        c.u = n; c.id = ++id; c.hot = 1; last = '要 ' + n + ' 页' + (1 << k !== n ? '，向上取到 **' + (1 << k) + ' 页**，浪费 ' + ((1 << k) - n) + ' 页（内部碎片）' : '') + '。' + (log.length ? '没有正好的，把大块一分为二：' + log.join('，') + '。' : '正好有现成的，直接给。'); if (!quiet) draw();
      };
      const free = (b, quiet) => { b.u = 0; b.hot = 1; const log = []; for (;;) { if (b.k >= 6) break; const y = B.find(x => x !== b && !x.u && x.k === b.k && x.o === (b.o ^ (1 << b.k))); if (!y) { const w = B.find(x => x.o <= (b.o ^ (1 << b.k)) && x.o + (1 << x.k) > (b.o ^ (1 << b.k))); last = (log.length ? '释放后合并：' + log.join('；') + '。' : '已释放。') + '再往上，伙伴的起点是 ' + b.o + ' 异或 ' + (1 << b.k) + ' = ' + (b.o ^ (1 << b.k)) + '，' + (w && w.u ? '它还在用' : '它被切碎了，没有整块空闲') + '，==到此为止==。'; break; } log.push('起点 ' + b.o + ' 和 ' + y.o + ' 各 ' + (1 << b.k) + ' 页 → ' + (2 << b.k) + ' 页'); B.splice(B.indexOf(y), 1); b.o = Math.min(b.o, y.o); b.k++; } if (b.k === 6) last = '一路合并回了完整的 64 页：' + log.join('；') + '。'; B.sort((x, y) => x.o - y.o); if (!quiet) draw(); };
      const frag = () => { reset(); for (let i = 0; i < 32; i++) ask(2, true); B.filter((b, i) => i % 2).forEach(b => free(b, true)); last = '每隔一块释放一块：空闲的加起来有 32 页，==却连一个 4 页的连续块都没有==。现在点「要 4 页」试试。'; draw(); };
      const draw = () => {
        bar.textContent = ''; B.forEach(b => { const n = 1 << b.k; bar.append(el('button' + (b.u ? '.t-' + PAL[b.id % 5] : '.t-gray'), { title: b.u ? '点击释放' : '空闲', style: { flex: n + ' 1 0', minWidth: 0, borderRadius: '5px', border: '1.5px ' + (b.u ? 'solid' : 'dashed') + ' var(--e)', background: b.u ? 'var(--f)' : 'transparent', color: 'var(--x)', font: '600 13px var(--num)', cursor: b.u ? 'pointer' : 'default', boxShadow: b.hot ? 'inset 0 0 0 2px var(--exit)' : 'none', overflow: 'hidden', padding: 0 }, onclick: () => b.u && free(b) }, n >= 4 ? (b.u ? '用 ' + b.u : '空 ' + n) : n >= 2 ? String(n) : '')); b.hot = 0; });
        lst.textContent = ''; [0, 1, 2, 3, 4, 5, 6].forEach(k => { const f = B.filter(b => !b.u && b.k === k); lst.append(el('div.w-cell', el('span', (1 << k) + ' 页的空闲块'), el('b', f.length ? f.length + ' 个' : '–'))); }); msg.innerHTML = CS.inline(last);
      };
      const btn = (t, f, c) => el('button.c-btn' + (c || ''), { onclick: f }, t);
      root.append(el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '0 0 14px' } }, [1, 2, 4, 5, 8, 16].map(n => btn('要 ' + n + ' 页', () => ask(n), '.t-blue')), btn('制造碎片', frag), btn('全部清空', reset)), el('div', { style: { overflowX: 'auto' } }, bar, ruler), lst, msg); reset(); ask(5);
    },
  });

  /* ---------- slab ---------- */
  CS.demo('os-slab', {
    type: 'widget', title: '一页切成同样大的格子',
    intro: '拖动大小，看内核会挑哪种格子。然后拿几个、还几个，观察空闲链表的顺序。为了好画，这里一次只切一页，真实的内核常常一次切好几页。',
    mount(root, { controls }) {
      const SZ = [32, 64, 96, 128, 192, 256, 512, 1024, 2048, 4096], v = {}, bar = el('div.d-panel'), grid = el('div.w-grid', { style: { margin: '0 0 12px' } }), page = el('div', { style: { display: 'grid', gap: '3px', margin: '0 0 12px' } }), fl = el('div', { style: { font: '14px/1.6 var(--mono)', margin: '0 0 12px', overflowWrap: 'anywhere' } }), msg = el('div.w-msg'); let used, free, sz = 0, note = '';
      const init = () => { const n = Math.floor(4096 / sz); used = []; free = Array.from({ length: n }, (_, i) => i); note = ''; };
      const draw = () => {
        const s = SZ.find(x => x >= v.b), n = Math.floor(4096 / s); if (s !== sz) { sz = s; init(); }
        grid.textContent = ''; grid.append(...[['你要的', v.b + ' 字节'], ['挑中的格子', s + ' 字节'], ['每个浪费', (s - v.b) + ' 字节（' + Math.round((s - v.b) / s * 100) + '%）'], ['要是直接给一整页', '浪费 ' + Math.round((4096 - v.b) / 40.96) + '%']].map(([a, b]) => el('div.w-cell', el('span', a), el('b', b))));
        page.textContent = ''; const C = n >= 64 ? 16 : n >= 16 ? 8 : n >= 8 ? 8 : n; page.style.gridTemplateColumns = 'repeat(' + C + ', minmax(0, 1fr))'; for (let i = 0; i < n; i++) { const u = used.includes(i), nx = free[0] === i; page.append(el('button.t-' + (u ? 'orange' : nx ? 'yellow' : 'gray'), { title: u ? '还回去' : '', style: { height: (n >= 64 ? 26 : n >= 16 ? 36 : 56) + 'px', borderRadius: '4px', border: '1.5px solid var(--e)', background: 'var(--f)', color: 'var(--x)', font: '600 12.5px var(--num)', padding: 0, cursor: u ? 'pointer' : 'default' }, onclick: () => { if (!u) return; give(i); } }, String(i))); }
        fl.textContent = '空闲链表：' + (free.length ? free.slice(0, 10).join(' → ') + (free.length > 10 ? ' → …' : '') : '空了，得再向伙伴系统要一页'); msg.innerHTML = CS.inline(note || '一页 4096 字节，切成 ' + n + ' 个 ' + s + ' 字节的格子。黄色是下一个会被拿走的。');
      };
      const take = () => { if (!free.length) { note = '这一页已经发完了。内核会==向伙伴系统再要一页==，切好接着发。'; draw(); return; } const i = free.shift(); used.push(i); note = '拿走 ' + i + ' 号：只是把链表头往后移一格，==不用搜索==。'; draw(); }, give = i => { used = used.filter(x => x !== i); free.unshift(i); note = i + ' 号还回来，插到链表**最前面**。下次先发它，因为它多半==还在 CPU 缓存里==。'; draw(); };
      root.append(bar, grid, el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '0 0 12px' } }, el('button.c-btn.t-orange', { onclick: take }, '拿一个'), el('button.c-btn', { onclick: () => used.length && give(used[used.length - 1]) }, '还最后拿的'), el('button.c-btn', { onclick: () => used.length && give(used[0]) }, '还最早拿的')), page, fl, msg);
      controls(bar, [{ type: 'range', key: 'b', label: '对象大小', min: 24, max: 4096, step: 8, value: 200, fmt: x => x + ' 字节' }], v, () => { note = ''; draw(); }); draw(); take(); take(); take();
    },
  });

  /* ---------- OOM 打分 ---------- */
  CS.demo('os-oom', {
    type: 'widget', title: '内存没了，谁会被杀',
    intro: '机器有 16 GB 内存，容器的上限是 6 GB。得分用占上限的千分比加调整值来示意，内核内部的单位不同，排名一样。',
    mount(root, { controls }) {
      const P = [['mysqld', 812, 8.2, 0, 0], ['java', 4127, 4.6, 0, 1], ['node', 4190, 1.1, 0, 1], ['backup', 5521, 1.4, 0, 0], ['sshd', 640, 0.01, -1000, 0]].map(([n, pid, gb, adj, box]) => ({ n, pid, gb, adj, box })), v = {}, bar = el('div.d-panel'), tab = el('div.tbl', { style: { margin: '0 0 12px' } }), msg = el('div.w-msg'), cap = () => (v.w === 'box' ? 6 : 16); let dead = null;
      root.append(bar, tab, el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '0 0 12px' } }, el('button.c-btn.t-red', { onclick: () => { dead = pick(); draw(); } }, '内存耗尽！'), el('button.c-btn', { onclick: () => { P.forEach(p => { p.adj = p.n === 'sshd' ? -1000 : 0; }); dead = null; draw(true); } }, '恢复')), msg);
      const score = p => (p.adj <= -1000 ? -Infinity : Math.round(p.gb / cap() * 1000 + p.adj)), pool = () => P.filter(p => v.w === 'all' || p.box), pick = () => pool().slice().sort((a, b) => score(b) - score(a)).find(p => score(p) > -Infinity);
      let rows = [];
      const build = () => { rows = []; const tb = el('tbody'); P.forEach(p => { const c = { sc: el('td'), st: el('td'), av: el('b', { style: { font: '600 13.5px var(--mono)', minWidth: '48px', display: 'inline-block' } }) }, r = el('input', { type: 'range', min: -1000, max: 1000, step: 50, value: p.adj, 'aria-label': p.n + ' 的 oom_score_adj', style: { width: '130px', verticalAlign: 'middle' }, oninput: e => { p.adj = +e.target.value; dead = null; draw(); } }); rows.push(c); c.tr = el('tr', el('td', el('b', p.n), el('span', { style: { color: 'var(--ink2)', fontSize: '13px' } }, p.box ? '（容器里）' : '')), el('td', p.gb + ' GB'), el('td', { style: { whiteSpace: 'nowrap' } }, r, ' ', c.av), c.sc, c.st); tb.append(c.tr); }); tab.textContent = ''; tab.append(el('table', el('thead', el('tr', ['进程', '占用内存', 'oom_score_adj', '得分', '状态'].map(t => el('th', t)))), tb)); };
      const draw = re => {
        if (re) build(); const w = pick();
        P.forEach((p, i) => { const s = score(p), c = rows[i], inn = pool().includes(p); c.av.textContent = String(p.adj).replace('-', '−'); c.sc.textContent = ''; c.sc.append(el('b', { style: { color: p === w ? 'var(--bad)' : '' } }, !inn ? '–' : s === -Infinity ? '免死' : String(s).replace('-', '−'))); c.st.textContent = p === dead ? '已被杀' : !inn ? '不参与' : p === w ? '下一个就是它' : ''; c.st.style.color = p === dead || p === w ? 'var(--bad)' : 'var(--ink2)'; c.tr.style.opacity = inn ? 1 : 0.45; c.tr.style.background = p === dead ? 'color-mix(in srgb, var(--bad) 12%, transparent)' : ''; });
        msg.innerHTML = dead ? '<p style="margin:0 0 8px;font:13px/1.5 var(--mono);overflow-wrap:anywhere">' + CS.esc((v.w === 'all' ? 'Out of memory' : 'Memory cgroup out of memory') + ': Killed process ' + dead.pid + ' (' + dead.n + ') total-vm:' + Math.round(dead.gb * 1.8 * 1048576) + 'kB, anon-rss:' + Math.round(dead.gb * 1048576) + 'kB, …, oom_score_adj:' + dead.adj) + '</p><p style="margin:0">' + CS.inline(dead.n === 'mysqld' ? '占内存最多的往往就是最重要的那个。把 mysqld 的调整值拉到 −500 再试一次。' : v.w === 'box' ? '==只在这个容器里挑==，打分也按容器的上限算，外面的 mysqld 占得再多也不参与。机器可能还有大把空闲内存。新版 Kubernetes 默认会把这个容器里的进程一起杀掉。' : '调整值改变了结果。但要记住：保护一个，就等于把刀口转向别人。') + '</p>' : w ? CS.inline('现在得分最高的是 **' + w.n + '**。拖动 {oom_score_adj}，看看能不能换个人。') : '所有进程都免死，内核没有人可杀，只能主动崩溃（panic），整台机器停摆。';
      };
      controls(bar, [{ type: 'seg', key: 'w', label: '哪里不够了', choices: [['all', '整台机器'], ['box', '容器超过自己的 6 GB']] }], v, () => { dead = null; draw(); }); draw(true);
    },
  });
})();
