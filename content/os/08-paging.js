(() => {
  const CS = window.CS, { el } = CS;
  const dash = (n, on) => (n.rect.classList.toggle('dash', on), n);

  CS.chapter({
    id: 'os-paging', line: 'O', no: 8, freq: 3,
    name: '缺页与页面置换：内存不够时赶谁走', short: '页面置换', en: 'Page Faults & Page Replacement', kw: '缺页中断 缺页异常 主缺页 次缺页 major minor page fault FIFO LRU OPT 最佳置换 Clock 时钟算法 二次机会 LFU Belady 异常 抖动 工作集 swap swappiness kswapd 直接回收 水位 MGLRU 手写 LRU 活跃链表',
    sum: '先答应，用到才给；不够了，就得挑一个赶出去。挑谁，直接决定系统是流畅还是卡死。',
    lead: '程序申请内存时，内核只是==口头答应==，等你真的碰到那一页才临时补上，这就是缺页。内存总会用完，于是有了下一个问题：==赶谁走，将来才不会后悔？==',
    tldr: [
      '缺页不是错误，是按需分配的正常流程；只有访问**不合法**的地址才会变成段错误。',
      '**次缺页**不碰磁盘，微秒级；**主缺页**要等磁盘，慢上百倍到上万倍。',
      '置换算法：OPT 最好但做不到；FIFO 最简单；LRU 效果好但太贵；**Clock** 用一个访问位来近似。',
      'Belady 异常：FIFO 给更多内存，缺页反而可能变多。LRU 和 OPT 不会。',
      'Linux 用活跃、不活跃两组链表，==访问过两次才算热==，一次性扫大文件不会冲掉热数据。',
      '文件页可以直接丢或写回原文件；**匿名页**（堆、栈）只能写进 swap，没有 swap 就无处可去。',
      '空闲内存低于 low，后台的 {kswapd} 开始回收；低于 min，==申请内存的线程要亲自动手==，延迟飙升。',
      '**抖动**：工作集总和超过物理内存，时间全花在换页上，CPU 很闲，系统却像死了。',
    ],
    body: String.raw`
## 缺页：访问了一个「现在不在」的页

页表项的存在位是 0，CPU 就触发异常，陷入内核。内核先判断合不合法，再决定怎么补。切换四种情况看看：

@demo os-fault

| | 次缺页 minor | 主缺页 major |
|---|---|---|
| 原因 | 第一次碰到新内存；写时复制；文件内容已在页缓存里 | 内容还在磁盘上，或者被换出去了 |
| 要读盘吗 | 不用 | 要，进程会睡一觉 |
| 耗时 | 微秒级 | 固态硬盘约一百微秒，机械硬盘约十毫秒 |
| 多了要紧吗 | 一般不要紧 | ==持续出现就是内存不够== |

~~~bash 看一个程序缺了多少页
ps -o min_flt,maj_flt,cmd -p 进程号     # 次缺页、主缺页的累计次数
/usr/bin/time -v ./app                 # 跑完后给出两个数字
~~~

## 赶谁走：四种经典算法

输入一串页号，看每种算法怎么换，再看内存块数变化时缺页次数怎么变。

@demo os-replace

| 算法 | 赶谁走 | 好处 | 毛病 |
|---|---|---|---|
| OPT 最佳置换 | 将来最久不会用到的 | 理论最优，用来当标尺 | 要预知未来，做不到 |
| FIFO 先进先出 | 最早进来的 | 简单 | 不管热不热，还有 Belady 异常 |
| LRU 最近最少使用 | 最久没被访问的 | 用过去猜未来，效果接近 OPT | 每次访问都要记账，太贵 |
| Clock 时钟 | 指针扫到的、访问位为 0 的 | 近似 LRU，几乎没有额外开销 | 只知道「用过没有」，不知道多久前 |

:::deep 为什么 LRU 没有 Belady 异常
LRU 和 OPT 有一个好性质：==给 4 块内存时留住的页，一定包含给 3 块时留住的那些==。所以内存变大，命中只多不少。有这种性质的算法叫**栈算法**。FIFO 按进来的先后赶人，多一块内存会改变整个队列的节奏，包含关系就被打破了。Clock 本质上是改良的 FIFO，所以同样可能中招，上面的表里就能看到。
:::

真正的 LRU 要求每次读写内存都更新一次顺序，软件根本插不上手。硬件只肯帮一点小忙：访问过，就把页表项的**访问位**置 1。Clock 算法就靠这一位：

@demo os-clock

:::tip 面试常让手写 LRU 缓存
缓存里的 LRU 完全做得到，因为每次访问都经过你的代码。用**哈希表 + 双向链表**：哈希表 O(1) 找到节点，链表 O(1) 把它挪到头部，满了就删尾部。

~~~java 用现成的 LinkedHashMap，几行就够
class LRU<K, V> extends LinkedHashMap<K, V> {
  private final int cap;
  LRU(int cap) { super(16, 0.75f, true); this.cap = cap; }   // true：按访问顺序排
  @Override protected boolean removeEldestEntry(Map.Entry<K, V> e) {
    return size() > cap;                                     // 超了就删最久没用的
  }
}
~~~
:::

## Linux 实际怎么做

内核把可回收的页分成**活跃**和**不活跃**两组链表。新来的页先进不活跃的那组，==再被访问一次，才升到活跃组==；回收从不活跃链表的尾部开始。这样一来，备份程序把大文件从头读到尾，每页只用一次，不会把真正的热数据挤出去。

两组链表又各分两种页，回收代价完全不同：

| | 文件页 | 匿名页 |
|---|---|---|
| 是什么 | 文件缓存、程序代码、映射的文件 | 堆、栈，没有对应的文件 |
| 干净的 | 直接丢，下次从文件重读 | 不适用 |
| 脏的 | 先写回原文件，再丢 | 只能写到 **swap** |
| 没有 swap | 不受影响 | ==完全没法回收== |

{swappiness} 决定更愿意动哪一种。它==不是「内存用到百分之几才开始换」==，而是在比较两种页的回收代价，默认 60，可以调到 200。设成 0 也不等于关闭 swap，只是尽量不碰匿名页。

:::deep 新一代的回收算法 MGLRU
两组链表太粗，只能分出「热」和「不热」。6.1 合入的多代 LRU 把页分成好几代，按访问时间逐代变老，回收最老的一代，扫描的开销也更小。官方内核默认没有打开，不过 Fedora、Ubuntu、Android 和 Debian 13 都已启用。
:::

## 什么时候回收：三条水位线

等内存用光再回收就来不及了。内核给每块内存区画了三条线：

@demo os-watermark

所以「内存快满了，程序就变卡」是有原因的：==原本由后台做的活，落到了你自己头上==。{/proc/vmstat} 里 {allocstall} 开头的几行和 {pgscan_direct} 在涨，就说明已经发生。

## 抖动：越忙越没有进展

每个程序在一小段时间里真正反复用到的页，叫**工作集**。只要所有工作集加起来放得下，一切正常；一旦放不下，刚换出的页马上又要用，系统就垮了：

@demo os-thrash

办法只有几个：加内存；少跑几个；给某些程序设内存上限，==让一个死，好过大家一起卡==。

:::case 监控里 swap 用了 2 GB，要紧吗
不一定。内核会把长期没人碰的匿名页提前换出去，腾出来做文件缓存，这是好事。真正该看的是==有没有持续在换==：{vmstat 1} 里的 {si} 和 {so} 两列一直不为 0，才说明内存真的不够。
:::
`,
    myths: [
      { s: '发生了缺页中断，说明程序写错了，或者内存不够了。', v: false, w: '绝大多数是正常的次缺页：malloc 得到的内存第一次被碰到、fork 之后第一次写、程序刚启动加载代码。要警惕的是**持续的主缺页**，以及访问非法地址引发的段错误。' },
      { s: '用 FIFO 算法时，多给几块内存，缺页次数一定不会增加。', v: false, w: '这就是 Belady 异常。访问串 1 2 3 4 1 2 5 1 2 3 4 5，3 块内存缺页 9 次，4 块反而 10 次。' },
      { s: 'swappiness 设成 60，表示内存用到 60% 才开始用 swap。', v: false, w: '它是回收匿名页和文件页的==相对代价==，范围 0 到 200。内存充足时，不管设成多少都不会回收。' },
      { s: '就算关掉了 swap，内存紧张时系统照样可能疯狂读磁盘。', v: true, w: '没有 swap，匿名页动不了，内核只能拼命回收文件页，其中就有正在运行的程序代码。刚丢掉又要从磁盘读回来，一样会抖动，而且卡得更死。' },
    ],
    qa: [
      { lv: 3, q: '什么是缺页中断？处理过程是怎样的？', a: '访问的虚拟页在页表里标记为不存在（或权限不符），CPU 触发异常，陷入内核。\n\n1. 保存现场，取得出错的地址\n2. 查这个地址是否属于进程的合法区域，权限对不对；不对就发 SIGSEGV\n3. 合法，找一个空闲物理页，没有就先回收\n4. 按情况填内容：清零、从磁盘读、或者复制一份\n5. 更新页表，返回用户态，==重新执行刚才那条指令==', f: [
        { q: '次缺页和主缺页有什么区别？', a: '看要不要读磁盘。次缺页只需分配或映射一页，微秒级；主缺页要等磁盘，进程会睡眠，慢几百到上万倍。监控里主缺页持续偏高，说明内存不够，或者刚启动还在加载。' },
        { q: '它和普通的硬件中断有什么不同？', a: '来源不同：缺页是当前指令自己引发的，是同步的异常；硬件中断来自外部设备，和当前指令无关。返回的位置也不同：缺页处理完要==重新执行出错的那条==，中断则从下一条继续。而且缺页处理运行在进程上下文，可以睡眠，中断处理函数不行。' },
        { q: 'malloc 返回之后，物理内存就分配好了吗？', a: '通常没有。malloc 拿到的只是一段虚拟地址，第一次写入时才逐页触发次缺页，真正分配。所以有的程序会在启动时把内存先摸一遍，避免运行中出现延迟尖刺。' },
      ] },
      { lv: 3, q: '常见的页面置换算法有哪些？', a: '- **OPT**：换出将来最久不用的，理论最优，无法实现\n- **FIFO**：换出最早进来的，简单，有 Belady 异常\n- **LRU**：换出最久没用的，效果好，精确实现太贵\n- **Clock**：每页一个访问位，指针转圈，遇到 1 就清零放过，遇到 0 就换出，是 LRU 的廉价近似\n- **LFU**：换出访问次数最少的，但旧热点会赖着不走', f: [
        { q: '手写一个 LRU 缓存，要求 O(1)。', a: '哈希表加双向链表。哈希表的值是链表节点。\n\n- get：查哈希表，找到就把节点移到链表头\n- put：已存在就更新并移到头部；不存在就新建插到头部，超出容量就删除链表尾部的节点，同时从哈希表里移除\n\n注意节点里要==同时存 key==，否则删尾节点时不知道该从哈希表里删谁。加上两个哨兵头尾节点，可以省掉一堆判空。' },
        { q: '什么是 Belady 异常？', a: '用 FIFO 时，分配的物理块增多，缺页次数反而变多。LRU 和 OPT 属于栈算法，n+1 块时保留的页总是包含 n 块时保留的页，所以不会出现。' },
        { q: '操作系统为什么不用真正的 LRU？', a: '每次内存访问都要更新顺序，而内存访问每秒几十亿次，由软件来做不可能，由硬件来做成本太高。硬件只提供一个访问位，系统定期检查并清零，用「最近一段时间有没有用过」近似「多久没用」。' },
      ] },
      { lv: 2, q: 'Linux 的内存回收是怎么做的？', a: '把页分成活跃和不活跃两组链表，再按文件页、匿名页分开。新页进不活跃链表，再次被访问才晋升；回收从不活跃链表尾部挑。干净的文件页直接丢，脏页先写回，匿名页要写进 swap。\n\n空闲内存低于 low 水位时，后台线程 kswapd 开始回收，直到 high；低于 min 时，申请内存的线程要自己做直接回收。', f: [
        { q: '为什么要分活跃和不活跃两组？', a: '防止「只用一次」的页挤掉真正的热页。比如全盘备份、日志扫描，会读进大量只用一次的内容。让它们先待在不活跃链表里，没有第二次访问就直接淘汰。MySQL 的缓冲池把 LRU 分成新旧两段，也是同样的道理。' },
        { q: '回收还是不够，会怎样？', a: '先尝试整理和更激进的回收，实在挤不出来，就触发 OOM，按打分挑一个进程杀掉，见[内存分配](#os-alloc)。' },
      ] },
      { lv: 2, q: '内存快满的时候，为什么程序会突然变慢？', a: '空闲内存低于 min 水位后，==申请内存的线程要先自己去回收==，可能要扫描大量页，甚至等脏页写回磁盘，一次分配从不到一微秒变成几十毫秒。同时热的代码页也可能被丢掉，再用时又要读盘。', f: [
        { q: '怎么判断是这个原因？', a: '- {vmstat 1}：{si}、{so} 持续不为 0，{free} 很低\n- {/proc/vmstat}：{allocstall} 开头的几行、{pgscan_direct} 在增长\n- {/proc/pressure/memory}：{some}、{full} 的数值明显升高\n\n缓解办法有加内存、限制缓存型程序的用量，或者调大 {vm.min_free_kbytes}、{vm.watermark_scale_factor}，让后台回收更早开始。' },
      ] },
      { lv: 2, q: '什么是抖动？怎么解决？', a: '所有进程的工作集之和超过了物理内存，页刚换出就又要换入，系统把大部分时间花在等磁盘上。表现是 CPU 利用率低、磁盘忙、所有程序都极慢。\n\n解决：增加内存、减少同时运行的进程、给进程设内存上限、优化程序让访问更集中。', f: [
        { q: '工作集是什么？', a: '一个进程在最近一段时间里实际访问过的页的集合。给够工作集大小的内存，缺页就很少；给不够，缺页会急剧上升。它和进程申请了多少内存没有直接关系。' },
      ] },
      { lv: 1, q: '服务器上该不该开 swap？', a: '看场景。开一点 swap，可以把长期不用的匿名页换出去，也给突发情况留了缓冲；对延迟敏感的服务，宁可直接 OOM 重启，也不愿意变得极慢，常会关闭或把 swappiness 调低。', f: [
        { q: 'Kubernetes 为什么默认不允许开？', a: '调度是按内存请求量来算的，用了 swap，「用了多少内存」就说不清，性能也难以预测。所以 kubelet 发现开着 swap，默认会拒绝启动。新版本支持了受控地使用 swap，需要显式配置。' },
      ] },
    ],
    refs: [['OSTEP：页面置换策略（PDF）', 'https://pages.cs.wisc.edu/~remzi/OSTEP/vm-beyondphys-policy.pdf'], ['内核文档：vm 参数（swappiness、水位）', 'https://docs.kernel.org/admin-guide/sysctl/vm.html'], ['内核文档：多代 LRU', 'https://docs.kernel.org/admin-guide/mm/multigen_lru.html'], ['内核源码注释：活跃与不活跃链表', 'https://github.com/torvalds/linux/blob/master/mm/workingset.c'], ['为 swap 辩护（内核开发者 Chris Down）', 'https://chrisdown.name/2018/01/02/in-defence-of-swap.html']],
  });

  /* ---------- 缺页的四种情况 ---------- */
  CS.demo('os-fault', {
    title: '缺了一页，内核怎么补', size: [940, 400],
    options: [{ key: 'k', label: '情况', value: 'minor', choices: [['minor', '第一次碰到'], ['major', '内容在磁盘上'], ['cow', '写时复制'], ['bad', '非法访问']] }],
    setup(s, o) {
      s.panel(16, 14, 216, 270, '进程眼里的页', { tone: 'blue' }); s.panel(252, 14, 392, 270, '内核', { tone: 'purple' }); s.panel(664, 14, 260, 200, '物理内存', { tone: 'gray' });
      s.d.pg = ['代码', '数据', o.k === 'bad' ? '地址 0' : o.k === 'cow' ? '共享的页' : '这一页', '栈'].map((t, i) => s.box(124, 70 + i * 56, 176, 46, { label: t, sub: i === 2 ? (o.k === 'cow' ? '在内存里，只读' : '存在位 = 0') : '在内存里', tone: i === 2 ? (o.k === 'cow' ? 'yellow' : 'red') : 'gray', subMono: false, dash: i === 2 && o.k !== 'cow' }));
      s.d.q = ['① 这个地址合法吗？', '② 内容现在在哪？', '③ 补上，改页表'].map((t, i) => s.box(448, 78 + i * 72, 348, 54, { label: t, sub: '', tone: 'gray', subMono: false, size: 14.5 }));
      s.d.f = Array.from({ length: 6 }, (_, i) => s.box(712 + (i % 3) * 82, 84 + Math.floor(i / 3) * 70, 74, 56, { label: i === 4 ? '空闲' : '已用', tone: i === 4 ? 'green' : 'gray', size: 13.5, r: 4 }));
      if (o.k === 'cow') s.d.f[1].label('共享页').tone('yellow'); if (o.k === 'major') s.n.dk = s.host(874, 258, 'disk', { label: '磁盘', tone: 'blue', k: 0.95 });
      s.n.st = s.box(124, 340, 216, 56, { label: '进程', sub: '运行中', tone: 'green', subMono: false }); s.n.tm = s.text(590, 344, '', { size: 16, weight: 700 });
    },
    steps: o => {
      const ask = async (s, i, a, tone) => { s.d.q[i].sub(a).tone(tone); if (!s.instant) await s.d.q[i].pop(); }, hit = { minor: '刚 malloc 到的内存，第一次写它。页表里这一项还是空的。', major: '要用的内容还在磁盘上：可能是程序代码、映射的文件，也可能是被换出去的页。', cow: 'fork 之后父子共用这一页，标成了只读。现在要往里写。', bad: '程序用了一个空指针。' };
      const first = [{ t: o.k === 'cow' ? '往只读的页里写，触发异常' : '访问一个不在内存里的页', d: hit[o.k] + 'CPU 立刻停下当前指令，陷入内核。', async run(s) { await s.arrow(s.d.pg[2], [252, 182], { tone: 'red', ms: 420 }); s.n.st.sub('停在这条指令上').tone('yellow'); if (!s.instant) await s.d.pg[2].shake(); } }];
      const back = { t: '返回，把那条指令重新执行一遍', d: '程序完全不知道中间发生过什么，==只是这一条指令慢了一点==。', async run(s) { s.n.st.sub('继续运行').tone('green'); s.n.ok = s.check(212, 340); } };
      const map = async (s, i, t) => { s.n.mp = s.path('M794 184V303H242V194', { tone: 'green', dash: true, lw: 2.5, layer: 'mid' }); await s.arrow([242, 194], [212, 194], { tone: 'green', ms: 260, pad: 0 }); dash(s.d.pg[2].sub(t).tone('green'), false); };
      if (o.k === 'bad') return [...first,
        { t: '查一遍合法区域：不在里面', d: '内核翻看这个进程的地址区域清单，地址 0 ==不属于任何一段==。只读区域里写、不可执行的地方执行，结果也一样。', async run(s) { await ask(s, 0, '不合法', 'red'); } },
        { t: '发信号 SIGSEGV，进程终止', d: '这就是熟悉的「段错误」。缺页异常本身没有对错，==合法就补，不合法就杀==。', async run(s) { await s.fly([448, 110], [124, 312], { label: 'SIGSEGV', tone: 'red', ms: 700 }); s.n.st.sub('Segmentation fault').tone('red'); s.n.x = s.cross(214, 340); if (!s.instant) await s.n.st.shake(); } }];
      const legal = { t: '先查清单：地址合法', d: '在进程登记过的区域里，权限也允许。那就想办法补上。', async run(s) { await ask(s, 0, '合法，继续', 'green'); } };
      if (o.k === 'minor') return [...first, legal,
        { t: '从来没人用过，给一页新的', d: '找一个空闲物理页，==先全部清零==，免得泄露别的进程留下的数据。', async run(s) { await ask(s, 1, '还没有内容，要一页全新的', 'yellow'); s.d.f[4].label('清零').tone('yellow'); if (!s.instant) await s.d.f[4].pulse(1); s.d.f[4].label('给它').tone('green'); } },
        { t: '填好页表', d: '把物理页号写进去，存在位改成 1。没有碰磁盘，所以很快，这叫**次缺页**。', async run(s) { await ask(s, 2, '存在位 = 1', 'green'); await map(s, 4, '在内存里了'); s.n.tm.label('次缺页：微秒级').tone('green'); } }, back];
      if (o.k === 'major') return [...first, legal,
        { t: '内容在磁盘上，发起读取', d: '这要等很久，所以==进程被挂起，CPU 让给别人==。', async run(s) { await ask(s, 1, '在磁盘上，得读回来', 'red'); s.n.st.sub('睡眠，等磁盘').tone('gray'); await s.fly([448, 170], [874, 240], { label: '读这一页', tone: 'purple', ms: 700 }); } },
        { t: '读完了，中断通知', d: '数据放进空闲物理页，进程被重新唤醒。这叫**主缺页**。', async run(s) { await s.fly([874, 240], [794, 180], { label: '4 KB', tone: 'blue', ms: 600 }); s.d.f[4].label('给它').tone('green'); await ask(s, 2, '存在位 = 1', 'green'); await map(s, 4, '在内存里了'); s.n.st.sub('被唤醒，排队等 CPU').tone('yellow'); s.n.tm.label('主缺页：固态约 100 微秒，机械约 10 毫秒').tone('red'); } }, back];
      return [...first, legal,
        { t: '页就在内存里，只是不许写', d: '内核一看：这是 fork 之后共享的页，==不是真的只读，是在等人写它==。', async run(s) { await ask(s, 1, '在内存里，是共享的', 'yellow'); if (!s.instant) await s.d.f[1].pulse(1); } },
        { t: '复制一份，各用各的', d: '拿一个空闲页，把 4 KB 内容抄过去，再把页表指向新的那份，标成可写。对方继续用原来的。', async run(s) { await s.fly([794, 84], [794, 154], { label: '复制 4 KB', tone: 'yellow', ms: 700 }); s.d.f[4].label('自己的').tone('green'); await ask(s, 2, '指向新页，可写', 'green'); await map(s, 4, '自己的，可写'); s.n.tm.label('也是次缺页：微秒级').tone('green'); } }, back];
    },
  });

  /* ---------- 置换算法逐步对比 ---------- */
  const RA = [['fifo', 'FIFO'], ['lru', 'LRU'], ['opt', 'OPT'], ['clock', 'Clock']];
  function rep(alg, R, F) {
    const fr = Array(F).fill(null), inn = Array(F).fill(-1), use = Array(F).fill(-1), bit = Array(F).fill(0), out = []; let hand = 0, miss = 0;
    R.forEach((p, t) => {
      let i = fr.indexOf(p); const hit = i >= 0; let gone = null;
      if (!hit) {
        miss++; i = fr.indexOf(null);
        if (i < 0) {
          if (alg === 'fifo') i = inn.indexOf(Math.min(...inn)); else if (alg === 'lru') i = use.indexOf(Math.min(...use));
          else if (alg === 'opt') { const nx = fr.map(q => { const k = R.indexOf(q, t + 1); return k < 0 ? 1e9 : k; }); i = nx.indexOf(Math.max(...nx)); } else { while (bit[hand]) { bit[hand] = 0; hand = (hand + 1) % F; } i = hand; }
          gone = fr[i];
        }
        if (alg === 'clock') hand = (i + 1) % F; fr[i] = p; inn[i] = t;
      }
      use[i] = t; bit[i] = 1; out.push({ p, hit, i, gone, fr: fr.slice(), bit: bit.slice(), hand });
    });
    return { out, miss };
  }
  CS.demo('os-replace', {
    type: 'widget', title: '同一串访问，换四种算法',
    intro: '可以自己输入页号，用空格或逗号隔开，最多 24 个。红色是缺页，格子里的数字是这一刻内存里的页。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), box = el('div', { style: { overflowX: 'auto', padding: '4px 0 8px' } }), cmp = el('div.tbl', { style: { margin: '10px 0 12px' } }), msg = el('div.w-msg');
      const EX = { Belady: '1 2 3 4 1 2 5 1 2 3 4 5', 教科书长串: '7 0 1 2 0 3 0 4 2 3 0 3 2 1 2 0 1 7 0 1', '循环访问（LRU 的噩梦）': '1 2 3 4 1 2 3 4 1 2 3 4' };
      const inp = el('input.w-text', { value: EX.Belady, 'aria-label': '页面访问串', style: { fontFamily: 'var(--mono)' }, oninput: () => draw() });
      root.append(el('div.w-row', el('span', '访问串'), inp, ...Object.entries(EX).map(([k, x]) => el('button.c-btn', { onclick: () => { inp.value = x; draw(); } }, k))), bar, box, cmp, msg);
      const refs = controls(bar, [{ type: 'seg', key: 'a', label: '算法', choices: RA }, { type: 'range', key: 'f', label: '物理块数', min: 1, max: 6, value: 3 }], v, () => draw());
      const draw = () => {
        const R = (inp.value.match(/\d+/g) || []).slice(0, 24).map(Number); box.textContent = ''; cmp.textContent = ''; if (!R.length) { msg.textContent = '先输入几个页号。'; return; }
        const r = rep(v.a, R, v.f), W = 34, cell = (t, tone, st) => el('div' + (tone ? '.t-' + tone : ''), { style: Object.assign({ width: W + 'px', height: '32px', flex: 'none', display: 'grid', placeItems: 'center', borderRadius: '4px', font: '600 14px var(--mono)', border: '1px solid ' + (tone ? 'var(--e)' : 'var(--rule)'), background: tone ? 'var(--f)' : 'transparent', color: tone ? 'var(--x)' : 'var(--ink)' }, st) }, t), lab = t => el('div', { style: { width: '64px', flex: 'none', fontSize: '13px', color: 'var(--ink2)', alignSelf: 'center' } }, t), row = (l, cs) => el('div', { style: { display: 'flex', gap: '4px', margin: '0 0 4px' } }, lab(l), cs);
        box.append(row('访问', R.map(p => cell(String(p), '', { border: 'none', fontWeight: 800 }))));
        for (let k = 0; k < v.f; k++) box.append(row('块 ' + (k + 1), r.out.map(o => cell(o.fr[k] == null ? '' : String(o.fr[k]) + (v.a === 'clock' && o.fr[k] != null ? (o.bit[k] ? '¹' : '⁰') : ''), o.i === k ? (o.hit ? 'green' : 'red') : ''))));
        box.append(row('结果', r.out.map(o => cell(o.hit ? '中' : '缺', '', { border: 'none', font: '700 13px var(--sans)', color: o.hit ? 'var(--ok)' : 'var(--bad)' }))), row('赶走了', r.out.map(o => cell(o.gone == null ? '' : String(o.gone), '', { border: 'none', color: 'var(--ink3)' }))));
        const N = [1, 2, 3, 4, 5, 6], T = RA.map(([k, n]) => [k, n, N.map(f => rep(k, R, f).miss)]);
        cmp.append(el('table', el('thead', el('tr', el('th', '缺页次数'), N.map(f => el('th', f + ' 块')))), el('tbody', T.map(([k, n, m]) => el('tr', el('td', el('b', n)), m.map((x, i) => { const up = i && x > m[i - 1]; return el('td', { style: { cursor: 'pointer', background: k === v.a && N[i] === v.f ? 'var(--exit)' : '', color: k === v.a && N[i] === v.f ? 'var(--exit-ink)' : up ? 'var(--bad)' : '', fontWeight: up || (k === v.a && N[i] === v.f) ? 700 : 400 }, onclick: () => { refs.a.set(k); refs.f.set(N[i]); draw(); } }, x + (up ? ' ↑' : '')); }))))));
        const fi = T[0][2], bad = N.filter((f, i) => i && fi[i] > fi[i - 1]);
        msg.innerHTML = CS.inline('**' + RA.find(x => x[0] === v.a)[1] + '，' + v.f + ' 块：缺页 ' + r.miss + ' 次，共访问 ' + R.length + ' 次，缺页率 ' + Math.round(r.miss / R.length * 100) + '%。** ' + (bad.length ? '注意表里带箭头的数：FIFO 从 ' + (bad[0] - 1) + ' 块加到 ' + bad[0] + ' 块，缺页==反而变多==，这就是 Belady 异常。' : v.a === 'clock' ? '数字右上角的小 1、小 0 就是访问位。' : 'OPT 是下限，谁也不可能比它少。点表格里任意一格，可以切换过去看。'));
      };
      draw();
    },
  });

  /* ---------- Clock ---------- */
  CS.demo('os-clock', {
    type: 'sim', title: '指针转圈：给每页第二次机会', size: [940, 420],
    stats: [{ key: 'n', label: '已经赶走', tone: 'red' }, { key: 's', label: '每次平均扫过', tone: 'yellow' }, { key: 'r', label: '赶走的是第几久没用的', tone: 'green' }],
    controls: [{ type: 'range', key: 'v', label: '每秒访问几次', min: 0, max: 8, value: 3 }, { type: 'seg', key: 'h', label: '访问分布', choices: [[1, '集中在少数页'], [0, '比较平均']] }, { type: 'button', label: '需要腾出一页', tone: 'red', act: s => { if (!s.d.sw) s.d.sw = { n: 0, t: 0 }; } }],
    intro: '每隔几秒会自动需要一页。右边的名单是真正的先后顺序，算法自己是看不到的。',
    init(s) {
      const d = (s.d = { t: 0, acc: 0, P: [], hand: 0, id: 8, next: 2.5, ev: [], sw: null }); const CX = 270, CY = 214;
      CS.S('circle', { cx: CX, cy: CY, r: 150, fill: 'none', stroke: 'var(--rule)', 'stroke-width': 2 }, s.back);
      for (let i = 0; i < 8; i++) { const a = -Math.PI / 2 + i * Math.PI / 4; d.P.push({ nm: 'P' + (i + 1), a: i % 3 ? 1 : 0, last: -i * 0.7 - 0.1, hot: i % 4 === 0, n: s.box(CX + Math.cos(a) * 150, CY + Math.sin(a) * 150, 96, 58, { label: 'P' + (i + 1), sub: '', tone: 'gray', subMono: false }) }); }
      s.n.hd = s.group(CX, CY).tone('yellow'); CS.S('line', { x1: 0, y1: 0, x2: 0, y2: -96, style: 'stroke:var(--e);stroke-width:5;stroke-linecap:round' }, s.n.hd.el); CS.S('path', { d: 'M0 -112 -9 -92 9 -92z', style: 'fill:var(--e)' }, s.n.hd.el); CS.S('circle', { cx: CX, cy: CY, r: 8, style: 'fill:var(--ink)' }, s.mid);
      s.n.say = s.text(CX, CY + 40, '', { size: 14, weight: 700, cls: 'halo' }); d.ang = 0;
      s.panel(560, 14, 364, 392, '真正的先后（最上面是刚用过的）', { tone: 'gray' }); d.rk = Array.from({ length: 8 }, (_, i) => s.box(742, 68 + i * 42, 330, 34, { label: '', tone: 'gray', size: 14, r: 5 }));
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; d.acc += v.v * dt;
      while (d.acc >= 1) { d.acc--; const H = d.P.filter(p => p.hot), p = v.h && Math.random() < 0.8 && H.length ? H[Math.floor(Math.random() * H.length)] : d.P[Math.floor(Math.random() * 8)]; p.a = 1; p.last = d.t; p.fl = 0.35; }
      if (!d.sw && d.t > d.next) d.sw = { n: 0, t: 0 };
      if (d.sw) {
        d.sw.t += dt;
        if (d.sw.t > 0.5) {
          d.sw.t = 0; const p = d.P[d.hand]; d.sw.n++;
          if (p.a) { p.a = 0; s.n.say.label(p.nm + '：访问位是 1，清零，放过').tone('yellow'); } else {
            const rank = d.P.slice().sort((a, b) => a.last - b.last).indexOf(p) + 1; d.ev.push({ n: d.sw.n, r: rank }); s.n.say.label(p.nm + '：访问位是 0，就是它').tone('red'); p.nm = 'P' + (++d.id); p.a = 1; p.last = d.t; p.nw = 0.9; p.hot = d.P.filter(q => q.hot && q !== p).length < 2; d.sw = null; d.next = d.t + 3.5;
          }
          d.hand = (d.hand + 1) % 8; d.ta = (d.ta || 0) + 45; s.n.say.set({ y: d.hand > 2 && d.hand < 6 ? 174 : 254 }); // 躲开指针
        }
      }
      d.ang += ((d.ta || 0) - d.ang) * Math.min(1, dt * 10); s.n.hd.el.setAttribute('transform', 'translate(270 214) rotate(' + d.ang.toFixed(1) + ')');
      d.P.forEach(p => { p.fl = Math.max(0, (p.fl || 0) - dt); p.nw = Math.max(0, (p.nw || 0) - dt); p.n.label(p.nm).sub('访问位 ' + p.a).tone(p.nw ? 'red' : p.fl ? 'blue' : p.a ? 'green' : 'gray'); });
      d.P.slice().sort((a, b) => b.last - a.last).forEach((p, i) => d.rk[i].label(p.nm + '　' + (d.t - p.last < 0.5 ? '刚刚' : (d.t - p.last).toFixed(1) + ' 秒前')).tone(p.a ? 'green' : 'gray'));
      const E = d.ev, avg = k => (E.length ? (E.reduce((a, x) => a + x[k], 0) / E.length).toFixed(1) : '–'); api.stat('n', E.length + ' 页'); api.stat('s', E.length ? avg('n') + ' 页' : '–'); api.stat('r', E.length ? '第 ' + avg('r') + ' 久' : '–');
      const m = v.v === 0 ? '没有人访问，访问位清零后再也不会变 1，==退化成了先进先出==。' : v.v > 6 && !v.h ? '访问太密，每一页的访问位都是 1，指针要==转整整一圈==才能找到目标。这也是 Linux 不只用一个环的原因。' : '绿色是访问位为 1。指针经过时先清零，==转回来还是 0，说明这段时间真的没人用==。不求找出最久没用的，只求别赶走刚用过的。';
      if (m !== d.g) { d.g = m; api.log(m); }
    },
  });

  /* ---------- 三条水位 ---------- */
  const WM = { high: 420, low: 320, min: 160 };
  CS.demo('os-watermark', {
    type: 'sim', title: '后台回收，还是自己动手', size: [940, 360],
    stats: [{ key: 'f', label: '空闲内存', tone: 'blue' }, { key: 'k', label: '后台回收 kswapd', tone: 'purple' }, { key: 'd', label: '申请内存的线程', tone: 'red' }, { key: 'n', label: '被迫自己回收', tone: 'yellow' }],
    controls: [{ type: 'range', key: 'a', label: '程序每秒要多少', min: 0, max: 400, step: 20, value: 140, fmt: x => x + ' MB' }, { type: 'seg', key: 'c', label: '能回收的主要是', choices: [[1, '干净的文件页'], [0, '脏页和匿名页']] }, { type: 'button', label: '突然要 250 MB', tone: 'red', act: s => { s.d.f = Math.max(0, s.d.f - 250); } }],
    intro: '数字是示意，真实机器上三条线离得更近。干净的文件页直接丢，每秒能回收约 300 MB；要写盘的只有约 90 MB。',
    init(s) {
      const d = (s.d = { t: 0, f: 700, on: false, H: [], stall: 0 }); d.y = f => 300 - f * 0.32; d.x = t => 60 + (t - d.t + 24) * 25;
      CS.S('rect', { x: 60, y: 28, width: 600, height: 272, rx: 6, class: 'pn' }, s.back); s.text(60, 14, '空闲内存（MB）', { size: 13, anchor: 'start', cls: 'mut' }); s.text(660, 318, '最近 24 秒', { size: 13, anchor: 'end', cls: 'mut' });
      [['high', 'green', '睡回去'], ['low', 'yellow', '叫醒 kswapd'], ['min', 'red', '自己动手']].forEach(([k, c, t]) => { s.line(60, d.y(WM[k]), 660, d.y(WM[k]), { tone: c, dash: true, lw: 2 }); s.text(68, d.y(WM[k]) - 11, k + '：' + t, { size: 13, weight: 700, anchor: 'start', tone: c, cls: 'halo' }); });
      [0, 200, 400, 600, 800].forEach(f => s.text(52, d.y(f), String(f), { size: 12.5, anchor: 'end', cls: 'mut' }));
      d.g = s.group(0, 0); s.n.k = s.box(800, 96, 230, 70, { label: 'kswapd', sub: '在睡觉', tone: 'gray', subMono: false }); s.n.p = s.box(800, 206, 230, 70, { label: '你的线程', sub: '要内存，立刻拿到', tone: 'green', subMono: false });
    },
    tick(s, dt, v, api) {
      const d = s.d, R = v.c ? 300 : 90; d.t += dt; if (d.f < WM.low) d.on = true; if (d.f >= WM.high) d.on = false;
      const direct = d.f <= WM.min && v.a > 0; let gain = d.on ? R : 0, need = v.a; if (direct) { gain += R * 0.6; need = Math.min(need, gain + (d.f > 8 ? 30 : 0)); d.stall += dt; }
      d.f = Math.max(0, Math.min(800, d.f + (gain - need) * dt + (v.a === 0 && !d.on && d.f < 700 ? 20 * dt : 0)));
      d.H.push({ t: d.t, f: d.f, r: direct }); while (d.H[0].t < d.t - 24) d.H.shift();
      d.g.el.textContent = ''; let run = null; d.H.forEach((h, i) => { if (h.r) { if (run == null) run = h.t; } if ((!h.r || i === d.H.length - 1) && run != null) { CS.S('rect', { x: d.x(run), y: 28, width: Math.max(1, d.x(h.t) - d.x(run)), height: 272, style: 'fill:var(--e);opacity:.16' }, CS.S('g', { class: 't-red' }, d.g.el)); run = null; } });
      CS.S('polyline', { points: d.H.map(h => d.x(h.t).toFixed(1) + ',' + d.y(h.f).toFixed(1)).join(' '), style: 'fill:none;stroke:var(--e);stroke-width:3;stroke-linejoin:round' }, CS.S('g', { class: 't-blue' }, d.g.el));
      s.n.k.sub(d.on ? '正在后台回收' : '在睡觉').tone(d.on ? 'purple' : 'gray'); s.n.p.sub(direct ? '卡住，先亲自回收' : '要内存，立刻拿到').tone(direct ? 'red' : 'green');
      api.stat('f', Math.round(d.f) + ' MB'); api.stat('k', d.on ? '在干活' : '在睡觉'); api.stat('d', direct ? '卡住了' : '不用等', direct ? 'red' : 'green'); api.stat('n', d.stall.toFixed(1) + ' 秒');
      const m = direct ? '跌破 min：后台来不及，==要内存的线程被抓去亲自回收==，这段时间它自己的活全停了。红色底就是延迟尖刺。' : d.on ? '低于 low，kswapd 醒来，一直回收到 high 才停。==程序完全感觉不到==。' : v.a > 300 && v.c ? '要得比后台能回收的还快，早晚会跌破 min。' : '空闲内存还多，没人干活。把回收对象换成「脏页和匿名页」，再把需求调到 200，看看会怎样。';
      if (m !== d.gm) { d.gm = m; api.log(m); }
    },
  });

  /* ---------- 抖动 ---------- */
  CS.demo('os-thrash', {
    type: 'widget', title: '多开一个进程，全体崩溃',
    intro: '示意模型：内存够用时，进程越多 CPU 越忙；装不下时，每个进程都在等换页。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), box = el('div', { style: { overflowX: 'auto' } }), grid = el('div.w-grid', { style: { margin: '0 0 12px' } }), msg = el('div.w-msg'); root.append(bar, grid, box, msg);
      const util = (n, w, m) => { const r = Math.min(1, m / (n * w)), p = 1 - 0.28 * r ** 9; return 1 - p ** n; };
      const draw = () => {
        const W = 900, H = 300, X = n => 60 + (n - 1) * 27.6, Y = u => 250 - u * 220, S = CS.S, svg = S('svg', { viewBox: '0 0 ' + W + ' ' + H, style: 'display:block;width:100%;min-width:560px;height:auto;font-family:var(--sans)' }), tx = (x, y, t, o) => { S('text', Object.assign({ x, y, 'font-size': 13, fill: 'var(--ink2)', 'text-anchor': 'middle' }, o), svg).textContent = t; };
        [0, 0.25, 0.5, 0.75, 1].forEach(u => { S('line', { x1: 60, x2: 860, y1: Y(u), y2: Y(u), stroke: 'var(--rule)' }, svg); tx(52, Y(u) + 4, u * 100 + '%', { 'text-anchor': 'end' }); }); [1, 5, 10, 15, 20, 25, 30].forEach(n => tx(X(n), 270, String(n))); tx(460, 292, '同时运行的进程数'); tx(60, 16, 'CPU 利用率', { 'text-anchor': 'start' });
        const lim = v.m / v.w; if (lim <= 30) { const g = S('g', { class: 't-red' }, svg); S('rect', { x: X(lim), y: 30, width: 860 - X(lim), height: 220, style: 'fill:var(--e);opacity:.1' }, g); S('line', { x1: X(lim), x2: X(lim), y1: 30, y2: 250, stroke: 'var(--e)', 'stroke-width': 2, 'stroke-dasharray': '5 4' }, g); tx(X(lim) + (lim > 24 ? -8 : 8), 242, '内存刚好装满', { 'text-anchor': lim > 24 ? 'end' : 'start', fill: 'var(--bad)', 'font-weight': 700 }); }
        const P = []; for (let n = 1; n <= 30; n += 0.25) P.push(X(n).toFixed(1) + ',' + Y(util(n, v.w, v.m)).toFixed(1)); const g = S('g', { class: 't-blue' }, svg); S('polyline', { points: P.join(' '), style: 'fill:none;stroke:var(--e);stroke-width:3.5;stroke-linejoin:round' }, g); const u = util(v.n, v.w, v.m); S('circle', { cx: X(v.n), cy: Y(u), r: 8, style: 'fill:var(--exit);stroke:var(--ink);stroke-width:2.5' }, svg);
        box.textContent = ''; box.append(svg); const need = v.n * v.w, over = need > v.m;
        grid.textContent = ''; grid.append(...[['工作集总和', need + ' GB'], ['物理内存', v.m + ' GB'], ['CPU 利用率', Math.round(u * 100) + '%'], ['状态', over ? (u < 0.35 ? '抖动' : '开始缺页') : '正常']].map(([a, b], i) => el('div.w-cell', el('span', a), el('b', { style: { color: i === 3 ? (over ? 'var(--bad)' : 'var(--ok)') : '' } }, b))));
        msg.innerHTML = CS.inline(over ? (u < 0.35 ? '**抖动。** CPU 明明很闲，所有程序却都卡住，因为大家都在等磁盘换页。这时最危险的反应是「CPU 才 ' + Math.round(u * 100) + '%，还能再开几个」，==只会更糟==。' : '工作集已经放不下了，缺页开始增多。再加一两个，曲线就会==断崖式下跌==。') : '放得下。进程多一些，一个等 I/O 时另一个能顶上，CPU 利用率上升。继续往右拖。');
      };
      controls(bar, [{ type: 'range', key: 'n', label: '进程数', min: 1, max: 30, value: 10 }, { type: 'range', key: 'w', label: '每个的工作集', min: 0.5, max: 4, step: 0.5, value: 1, fmt: x => x + ' GB' }, { type: 'seg', key: 'm', label: '物理内存', choices: [[16, '16 GB'], [8, '8 GB'], [32, '32 GB']] }], v, draw); draw();
    },
  });
})();
