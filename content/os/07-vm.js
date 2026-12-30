(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'os-vm', line: 'O', no: 7, freq: 3,
    name: '虚拟内存：人人都以为自己独占内存', short: '虚拟内存', en: 'Virtual Memory, Page Tables & TLB', kw: '虚拟地址 物理地址 分页 分段 段页式 页表 多级页表 PTE 页表项 MMU CR3 TLB 快表 大页 HugePage THP 地址空间布局 堆 栈 mmap ASLR 内部碎片 外部碎片 TLB shootdown',
    sum: '你打印出来的指针都是假地址。CPU 每次访问内存，都要先把它翻译成真的。',
    lead: '两个程序打印出同一个指针值，里面的内容却完全不同。因为你看到的都是**虚拟地址**，==每次访问内存，CPU 都要先查表翻译成物理地址==。多绕这一层，换来了隔离、共享，以及「内存好像用不完」的错觉。',
    tldr: [
      '虚拟内存解决三件事：**隔离**（互相看不见）、**连续的假象**（物理上可以很碎）、**按需分配**（用到才给）。',
      '内存按 **4 KB** 切成页。地址 = 虚拟页号 + 页内偏移，==只翻译页号，偏移不变==。',
      'x86-64 用四级页表，48 位地址切成 9 + 9 + 9 + 9 + 12。',
      '多级的意义是省内存：一张平铺的表要 512 GB，多级的话，==没用到的区域根本不建表==。',
      '每次翻译最坏要多访问 4 次内存，所以 CPU 里有 **TLB** 缓存最近的翻译结果。',
      '切换进程要换页表，TLB 里的旧翻译就不能用了；同进程的线程共用一套，所以切换更便宜。',
      '**大页**（2 MB）让一条 TLB 记录管更大的范围，适合数据库这类大内存程序。',
      '分页大小固定，浪费在页内（内部碎片）；分段大小不一，浪费在段与段之间（外部碎片）。',
    ],
    body: String.raw`
## 如果直接用真地址，会怎样

想象所有程序直接操作物理内存，立刻有三个麻烦：

- **互相踩**：一个程序的野指针，可能改坏另一个程序，甚至改坏内核。
- **地址不固定**：编译时不知道运行时会被装到哪里，每次加载都要改一遍所有地址。
- **装不下、放不整**：空闲内存加起来够，却是零零碎碎的，放不下一整块。

解法是计算机科学里最常用的那一招：==加一个中间层==。每个进程都有一套自己的虚拟地址，从 0 到很大，看起来又空又整齐；内核在背后维护一张对照表，记着每一页真正放在哪。

## 一个进程眼里的内存

点一点代码，看每个变量落在哪个区域。

@demo os-layout

64 位程序的地址其实只用了 48 位，用户空间有 128 TB。中间有一大片「不合法」的空洞，碰到就报错。

:::deep 每次运行，地址都不一样
系统会随机挪动栈、共享库、堆和程序自身的起始位置，叫**地址空间随机化**（ASLR）。攻击者就算找到了漏洞，也猜不准该跳到哪个地址。调试时想要固定的地址，gdb 默认会替你关掉它。
:::

## 翻译：把地址切开，一级一级查

内存按 4 KB 一页切开。地址的低 12 位是**页内偏移**（2¹² = 4096），翻译前后不变；高位是**虚拟页号**，要翻译成物理页号。

> 物理地址 = 物理页号 × 4096 + 页内偏移

@demo os-addr

为什么不用一张大表？48 位地址有 2³⁶ 个页，每条记录 8 字节，==一张表就要 512 GB==，而且每个进程都要一张。实际上绝大部分地址从来没用过。于是把表拆成四级，像文件夹一样：**上一级里没有的，下一级就不用建**。一个小程序的页表加起来只要几十 KB。

每一级用 9 位也不是随便定的：一张表正好占一页，4096 ÷ 8 = 512 = 2⁹。

@demo os-walk

走这张表的是 CPU 里的 **MMU**，纯硬件完成，软件不参与。内核只负责两件事：把表填好；切换进程时把新的表头地址写进 {CR3} 寄存器。

表里的每一条记录叫页表项，除了物理页号，还带着权限和状态：

@fields os-pte

:::key 几个会被反复用到的位
**P** 为 0 就触发[缺页](#os-paging)，按需分配、换出、内存映射全靠它。**R/W** 为 0 时写入会触发异常，[写时复制](#os-process)靠的就是它。**A** 和 **D** 由硬件自动置位，页面置换靠它们判断「最近用过没有」「改过没有」。
:::

## TLB：把翻译结果记下来

查四级表就是四次内存访问，每读一个变量都这样，程序要慢好几倍。好在程序的访问很集中，刚用过的页马上还会再用。所以 CPU 里有一小块极快的缓存，专门记「虚拟页号 → 物理页号」，就是 **TLB**，也叫快表。

@demo os-tlb

TLB 很小。以 AMD Zen 4 为例，数据侧第二级也只有 3072 条。用 4 KB 的页，全部加起来只能覆盖 **12 MB**；换成 2 MB 的大页，能覆盖 **6 GB**。

:::warn 改页表的代价比想象的大
多个核各有各的 TLB。一个线程解除了一段映射，别的核手里可能还留着旧翻译，内核必须==给它们发中断，让它们把旧的删掉==。所以频繁地 {mmap}、{munmap}，或者频繁改内存权限，在多核多线程程序里会特别慢。
:::

## 大页：一条记录管 2 MB

页表走到第三级就停下，剩下的 21 位全当偏移，一页就是 2 MB。

:::cols
**好处**

- TLB 覆盖范围放大 512 倍
- 少走一级，页表也小得多
- 缺页次数变少
---
**坏处**

- 只用几 KB 也占 2 MB，内部碎片变大
- 需要连续的 2 MB 物理内存，不一定凑得出来
- 合并、拆分大页要花时间，会带来延迟尖刺
:::

显式的大页要提前预留；**透明大页**由内核自动合并，不用改程序，但后台的整理和拆分可能带来卡顿。所以 Redis 建议关闭它，见[持久化那一站](#redis-ha)；而数据库缓冲池、Java 大堆这类长期占着一大块内存的程序，则适合主动用显式大页。

:::deep fork 之后写透明大页，到底复制多少
流传最广的说法是「改一个字节，要复制整整 2 MB」。这在 5.8 之前的内核上是对的，Redis 的建议就是那时写下的。从 5.8 起，内核会先把这一块的大页映射==拆成 4 KB 的小页，只复制要改的那一页==。代价换了一种：这块内存失去了大页的好处，要等后台慢慢合并回来。
:::

## 分段：另一条没走通的路

| | 分段 | 分页 |
|---|---|---|
| 怎么切 | 按逻辑：代码段、数据段、栈段，大小不一 | 按固定大小，一律 4 KB |
| 程序员看得见吗 | 看得见 | 看不见 |
| 浪费在哪 | 段和段之间的缝隙，叫**外部碎片** | 最后一页没用满，叫**内部碎片** |
| 换出 | 整段搬，慢 | 一页一页搬，灵活 |

教科书里还有**段页式**：先分段，段内再分页。x86-64 基本废掉了分段，段的起点一律当成 0，Linux 靠的就是分页。只有 {FS}、{GS} 两个段寄存器还在用，用来快速找到线程自己的变量。
`,
    myths: [
      { s: '虚拟内存就是把硬盘当内存用。', v: false, w: '那是交换空间（swap），只是虚拟内存的一个附带功能。关掉 swap，虚拟内存照样在工作：==隔离、按需分配、共享库、写时复制全都靠它==。' },
      { s: '两个进程里，同一个虚拟地址通常指向不同的物理内存。', v: true, w: '各有各的页表。例外是共享的部分，比如同一个动态库的代码、共享内存、fork 之后还没改过的页，它们会指向同一块物理内存。' },
      { s: '页表级数越多，查一次越慢，所以用一级页表最好。', v: false, w: '一级平铺的表要为整个地址空间建好，48 位就要 512 GB。多级用几次查表换来巨大的空间节省，再由 TLB 把查表次数压到几乎为零。' },
      { s: '线程切换一定不需要刷新 TLB，进程切换一定要全部刷新。', v: false, w: '前半句对，同进程的线程共用页表。后半句过时了：现代 CPU 给每条 TLB 记录带上地址空间编号（x86 上叫 PCID），切换进程时==不必全部清空==，换回来时还能接着用。' },
    ],
    qa: [
      { lv: 3, q: '为什么需要虚拟内存？', a: '- **隔离**：每个进程有独立的地址空间，不能碰别人的内存\n- **简化**：程序看到的是从低到高、连续整齐的空间，不用管物理上有多碎\n- **按需分配**：申请时只登记，真正碰到才给物理页，还能超额承诺\n- **共享**：动态库只在物理内存里放一份，大家映射同一块\n- **扩展**：不常用的页可以换到磁盘', f: [
        { q: '一个进程最多能用多少虚拟内存？', a: 'x86-64 四级页表是 48 位地址，一半给用户，128 TB。新一些的 CPU 支持五级页表，扩到 57 位，用户空间 64 PB，不过程序要主动要求才会拿到 128 TB 以上的地址。32 位系统总共只有 4 GB，通常用户 3 GB、内核 1 GB。' },
        { q: '虚拟内存用得很多，会不会把机器撑爆？', a: '不会，看的是物理内存。Java、Go 这类程序的虚拟内存常常远大于实际占用，多出来的只是登记了地址，没有真正的物理页。真正占内存的看 RSS，见[排查实战](#os-debug)。' },
      ] },
      { lv: 3, q: '虚拟地址是怎么翻译成物理地址的？', a: '把地址分成虚拟页号和页内偏移。先查 TLB，命中就直接得到物理页号。没命中，MMU 从 CR3 指向的顶级页表开始，用地址的四段 9 位依次作为下标，一级一级找到最后的页表项，取出物理页号，和 12 位偏移拼起来，再把结果填进 TLB。\n\n中间任何一级的「存在」位为 0，就触发缺页异常，交给内核处理。', f: [
        { q: '为什么要用多级页表？', a: '省内存。地址空间很大却极其稀疏，多级结构里==某个上级项为空，它下面的整棵子树都不用建==。顶级一项管 512 GB，没用到就只花 8 个字节。' },
        { q: '页表里存的地址，是虚拟的还是物理的？', a: '物理的。每一级存的都是下一级表的**物理页号**，CR3 里也是物理地址。如果存虚拟地址，查表本身又需要翻译，就没完没了了。' },
        { q: '四级页表就要四次内存访问，那不是慢了五倍？', a: '最坏才这样。绝大多数访问命中 TLB，一次都不用查。就算没命中，页表项自己也会进 CPU 缓存，硬件还专门缓存中间几级，通常只要再查最后一级。' },
      ] },
      { lv: 3, q: 'TLB 是什么？切换进程时怎么处理？', a: 'TLB 是 CPU 里缓存「虚拟页号 → 物理页号」的小表，利用局部性把翻译的开销压到几乎没有。\n\n不同进程的同一个虚拟地址对应不同物理页，所以换进程时旧记录不能直接用。老办法是全部清空；现在给每条记录带上地址空间编号，只认自己的那部分，不用清。内核自己的页可以标成全局的，切换时也会保留；开了页表隔离（PTI）时，它们大多不再标成全局。', f: [
        { q: '怎么减少 TLB 未命中？', a: '- 用大页，一条记录覆盖更大范围\n- 让数据更紧凑、访问更集中，比如用数组代替到处跳的链表\n- 减少进程间切换\n- 大矩阵分块计算，让每一块都在 TLB 覆盖范围内\n\n用 {perf stat -e dTLB-load-misses} 可以直接测出来。' },
        { q: '什么是 TLB 击落？', a: '一个核改了页表，别的核可能还缓存着旧翻译。内核要给正在跑这个进程的其他核发中断，让它们作废相应的记录，等它们都确认了才能继续。核越多越贵，这就是频繁解除映射会拖慢多线程程序的原因。ARM64 和较新的 AMD 处理器有「广播作废」的指令，能省掉发中断这一步。' },
      ] },
      { lv: 2, q: '分页和分段有什么区别？', a: '分段按逻辑划分，每段大小不同，方便按段设权限和共享，但会产生外部碎片。分页按固定大小划分，对程序透明，分配和换出都简单，但最后一页可能用不满，产生内部碎片。现代系统以分页为主。', f: [
        { q: '外部碎片和内部碎片分别是什么？', a: '**外部碎片**：空闲空间总量够，但都是小块，放不下一个大的。**内部碎片**：分给你的比你要的多，多出来的部分浪费在你自己手里。页越大，内部碎片越严重。' },
        { q: '页大小为什么是 4 KB？', a: '折中。太小，页表项变多、TLB 覆盖变小、缺页次数变多；太大，内部碎片变多、换入换出变慢。4 KB 是几十年前定下的，现在很多场景已经偏小，所以有了大页；ARM64 上也有系统用 16 KB 或 64 KB，苹果的 M 系列芯片就是 16 KB。' },
      ] },
      { lv: 2, q: '进程的地址空间从低到高有哪些部分？', a: '- **代码段**：只读、可执行；旁边是只读数据，如字符串常量\n- **数据段**：已初始化的全局变量和静态变量\n- **BSS 段**：没初始化的全局变量，文件里不占空间\n- **堆**：向上增长，小块 malloc\n- **映射区**：共享库、文件映射、大块 malloc、线程栈\n- **栈**：向下增长\n- 最上面是内核空间，用户态不能碰', f: [
        { q: '栈溢出是怎么回事？', a: '主线程的栈默认上限 8 MB。递归太深或局部数组太大，就会越过上限，碰到下面专门留空的**保护区**，触发段错误。Java 在栈的末尾自己也留了保护页，碰到时把它转成 {StackOverflowError} 抛出来。解决办法是改成循环、把大数组放到堆上，或者调大栈。' },
        { q: '为什么访问空指针会崩溃？', a: '地址 0 所在的那一页故意从不映射，页表项的「存在」位是 0。访问时触发缺页异常，内核发现这个地址不属于任何合法区域，就给进程发 SIGSEGV。这样空指针错误能立刻暴露，而不是悄悄读到垃圾数据。' },
        { q: 'BSS 为什么不占文件大小？', a: '它们的初值全是 0，文件里只要记下「这里有多大」就够了。加载时映射到全零的页，真正写入时才分配物理内存。' },
      ] },
      { lv: 2, q: '大页有什么好处和坏处？什么时候用？', a: '好处是 TLB 覆盖范围大、页表小、缺页少，适合几十 GB 的常驻内存，比如数据库缓冲池、Java 大堆、虚拟机。坏处是内部碎片大、需要连续物理内存，透明大页的后台合并和拆分会带来延迟尖刺。对延迟敏感、又会 fork 的程序（如 Redis）一般关掉透明大页；5.8 之前的内核尤其要关，因为那时写时复制是整块 2 MB 地复制。', f: [
        { q: '为什么多进程的数据库特别需要大页？', a: '以 PostgreSQL 为例，每个连接是一个进程，都映射同一块共享缓冲区，但==每个进程都要有自己的一份页表==。按 4 KB 的页，映射满 64 GB 要 128 MB 页表，几百个连接都访问过一遍，就是几十 GB 全花在页表上。换成 2 MB 的页，页表缩小到五百分之一。' },
      ] },
    ],
    refs: [['内核文档：页表', 'https://docs.kernel.org/mm/page_tables.html'], ['内核文档：x86-64 地址空间布局', 'https://docs.kernel.org/arch/x86/x86_64/mm.html'], ['内核文档：透明大页', 'https://docs.kernel.org/admin-guide/mm/transhuge.html'], ['内核提交：透明大页改为拆开再复制（5.8）', 'https://github.com/torvalds/linux/commit/3917c80280c93a7123f1a3a6dcdb10a3ea19737d'], ['OSTEP：更快的翻译 TLB（PDF）', 'https://pages.cs.wisc.edu/~remzi/OSTEP/vm-tlbs.pdf'], ['PostgreSQL 文档：在 Linux 上使用大页', 'https://www.postgresql.org/docs/current/kernel-resources.html']],
  });

  /* ---------- 地址空间布局 ---------- */
  CS.demo('os-layout', {
    type: 'widget', title: '这行代码里的东西，住在哪一层',
    intro: '点一行代码，或者直接点某个区域。地址是某次运行的样子，开了随机化，每次都会变。',
    mount(root) {
      const REG = [
        ['kern', '内核空间', 'ffff8000…', 'purple', 34, '只有内核态能访问。所有进程的这一半指向同一份内核，但用户态一碰就触发段错误。', '用户态不可访问'],
        ['hole', '（不合法的空洞）', '', 'gray', 22, '48 位地址以外的部分。不是「没分配」，而是==格式就不对==，CPU 直接报错。', '永远不可用'],
        ['stack', '栈 ↓', '7ffd4c21…', 'orange', 50, '局部变量、返回地址。进函数时压入，返回时弹出，不用手动释放。向低地址增长，主线程默认上限 8 MB。', '可读写'],
        ['mmap', '映射区', '7f3a5c1e…', 'blue', 58, '共享库、映射的文件、超过 128 KB 的大块 malloc、其他线程的栈，都在这里。', '各段不同'],
        ['heap', '堆 ↑', '55d0a3f2…', 'green', 50, '小块的 {malloc} 从这里切。向高地址增长，free 之后不一定马上还给系统，见[内存分配](#os-alloc)。', '可读写'],
        ['bss', 'BSS 段', '55d0a24c8…', 'yellow', 32, '没有初值的全局变量和静态变量，启动时全是 0。可执行文件里==只记大小，不占空间==。', '可读写'],
        ['data', '数据段', '55d0a24c7…', 'yellow', 32, '有初值的全局变量和静态变量。初值存在可执行文件里，启动时映射进来。', '可读写'],
        ['ro', '只读数据', '55d0a24c5…', 'gray', 32, '字符串常量、const 全局变量。往这里写会触发段错误。', '只读'],
        ['text', '代码段', '55d0a24c4…', 'purple', 32, '编译出来的机器指令。只读、可执行；同一个程序开几份，这部分在物理内存里只有一份。', '只读 + 可执行'],
        ['null', '空指针区', '0', 'red', 24, '最低的一段地址故意从不映射，这样空指针一用就会崩溃，不会悄悄读到垃圾。', '永远不映射'],
      ];
      const CODE = [['int counter = 1;', 'data', '有初值的全局变量'], ['static int total;', 'bss', '没有初值，启动时是 0'], ['const char *msg = "hello";', 'ro', '字符串内容在只读数据段；msg 这个指针变量自己在数据段'], ['int main(void) {', 'text', '函数编译出来的指令'], ['    int x = 5;', 'stack', '局部变量'], ['    char *p = malloc(100);', 'heap', 'p 自己在栈上，它指向的 100 字节在堆里'], ['    char *q = malloc(1 << 20);', 'mmap', '1 MB 超过了 128 KB 的门槛，直接用 mmap 单独要一块'], ['    printf("%s", msg);', 'mmap', 'printf 的代码在 libc.so 里，共享库映射在这里'], ['    *(int *)0 = 1;', 'null', '写空指针：段错误，进程被终止'], ['}', null]];
      const wrap = el('div.w-two'), left = el('div'), code = el('div', { style: { border: '1px solid var(--rule)', borderRadius: '8px', padding: '8px', background: 'var(--panel)', font: '14px/1.4 var(--mono)', overflowX: 'auto' } }), map = el('div', { style: { display: 'grid', gap: '3px' } }), msg = el('div.w-msg', { style: { marginTop: '12px' } }), RB = {}, LB = [];
      const pick = (k, why, line) => { const r = REG.find(q => q[0] === k); Object.entries(RB).forEach(([q, b]) => { b.style.outline = q === k ? '3px solid var(--exit)' : 'none'; b.style.outlineOffset = '-1px'; }); LB.forEach((b, i) => { b.style.background = i === line ? 'var(--bg3)' : ''; }); msg.innerHTML = '<p style="margin:0 0 8px">' + CS.inline('**' + r[1].replace(/[↑↓]/g, '').trim() + '**（' + r[6] + '）　' + (why ? why + '。' : '')) + '</p><p style="margin:0">' + CS.inline(r[5]) + '</p>'; };
      CODE.forEach(([t, k, why], i) => { const b = el('button', { style: { display: 'block', width: '100%', textAlign: 'left', padding: '5px 8px', whiteSpace: 'pre', borderRadius: '4px', font: 'inherit', color: 'var(--ink)', cursor: k ? 'pointer' : 'default' }, onclick: () => k && pick(k, why, i) }, t); LB.push(b); code.append(b); });
      REG.forEach(([k, n, a, c, h]) => { const b = el('button.t-' + c, { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', height: h + 'px', padding: '0 12px', borderRadius: '5px', border: '1.5px ' + (k === 'hole' ? 'dashed' : 'solid') + ' var(--e)', background: 'var(--f)', color: 'var(--x)', fontSize: '14px', fontWeight: 600, cursor: 'pointer' }, onclick: () => pick(k) }, el('span', n), el('span', { style: { font: '12.5px var(--mono)', opacity: 0.85 } }, a)); RB[k] = b; map.append(b); });
      left.append(code, msg); wrap.append(left, el('div', el('div', { style: { fontSize: '13px', color: 'var(--ink2)', margin: '0 0 6px' } }, '高地址'), map, el('div', { style: { fontSize: '13px', color: 'var(--ink2)', margin: '6px 0 0' } }, '低地址'))); root.append(wrap); pick('heap', CODE[5][2], 5);
    },
  });

  /* ---------- 拆地址 ---------- */
  CS.demo('os-addr', {
    type: 'widget', title: '一个地址怎么切成五段',
    intro: '改一改十六进制地址，看每一段下标怎么变。物理页号是演示用的假数据。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), bits = el('div', { style: { overflowX: 'auto', padding: '4px 0 10px' } }), grid = el('div.w-grid', { style: { margin: '0 0 12px' } }), msg = el('div.w-msg');
      let txt = '7f3a5c1e8a9c';
      const inp = el('input.w-text', { value: txt, spellcheck: false, 'aria-label': '十六进制虚拟地址', style: { fontFamily: 'var(--mono)' }, oninput: e => { txt = e.target.value; draw(); } });
      root.append(el('div.w-row', el('span', '虚拟地址 0x'), inp, ...[['同一页的下一个字节', 1n], ['下一页', 4096n], ['跨过 2 MB', 1n << 21n]].map(([t, d]) => el('button.c-btn', { onclick: () => { const n = parse(); if (n == null) return; txt = ((n + d) & ((1n << 47n) - 1n)).toString(16); inp.value = txt; draw(); } }, t))), bar, bits, grid, msg);
      const parse = () => { const t = txt.trim().replace(/^0x/i, '').replace(/[\s_]/g, ''); return /^[0-9a-f]{1,16}$/i.test(t) ? BigInt('0x' + t) : null; };
      const NAME = ['第 4 级下标', '第 3 级下标', '第 2 级下标', '第 1 级下标', '页内偏移'], TN = ['purple', 'blue', 'green', 'orange', 'yellow'];
      const draw = () => {
        const n = parse(); bits.textContent = ''; grid.textContent = '';
        if (n == null) { msg.innerHTML = '请输入十六进制数字，最多 16 位。'; return; }
        const up = n >> 47n; if (up !== 0n) { msg.innerHTML = CS.inline(up === (1n << 17n) - 1n ? '最高 17 位全是 1，这是**内核空间**的地址。用户程序访问它会触发段错误。' : '第 47 位以上不是全 0 也不是全 1，==格式就不合法==，CPU 连表都不查，直接报错。'); return; }
        const big = v.pg === 2, W = big ? [9, 9, 9, 21] : [9, 9, 9, 9, 12], nm = big ? [NAME[0], NAME[1], NAME[2], NAME[4]] : NAME, tn = big ? [TN[0], TN[1], TN[2], TN[4]] : TN; let sh = 48; const parts = W.map(w => { sh -= w; return Number((n >> BigInt(sh)) & ((1n << BigInt(w)) - 1n)); });
        const row = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } });
        W.forEach((w, i) => row.append(el('div.t-' + tn[i], { style: { flex: w + ' 1 ' + w * 10 + 'px', border: '1.5px solid var(--e)', background: 'var(--f)', color: 'var(--x)', borderRadius: '6px', padding: '8px 2px', textAlign: 'center' } }, el('div', { style: { font: '600 14px var(--mono)' } }, parts[i].toString(2).padStart(w, '0')), el('div', { style: { fontSize: '13px', marginTop: '4px' } }, nm[i]), el('div', { style: { fontSize: '13px' } }, w + ' 位')))); bits.append(row);
        nm.forEach((t, i) => grid.append(el('div.w-cell', el('span', t), el('b', String(parts[i])))));
        const vpn = n >> BigInt(big ? 21 : 12), pfn = Number((vpn * 2654435761n) % 4194304n), off = parts[parts.length - 1], pa = BigInt(big ? pfn >> 9 : pfn) * BigInt(big ? 2097152 : 4096) + BigInt(off);
        grid.append(el('div.w-cell', el('span', '虚拟页号'), el('b', '0x' + vpn.toString(16))), el('div.w-cell', el('span', '假设翻译得到物理地址'), el('b', '0x' + pa.toString(16))));
        msg.innerHTML = CS.inline((big ? '2 MB 的页：只查三级，低 21 位全是偏移。' : '4 KB 的页：查四级，低 12 位是偏移。') + '==偏移翻译前后一模一样==，看两个地址末尾的' + (big ? '五位' : '三位') + '十六进制数就知道。点「下一页」，只有第 1 级下标加 1；加到 511 再加，就会进位到上一级。');
      };
      controls(bar, [{ type: 'seg', key: 'pg', label: '页的大小', choices: [[4, '4 KB'], [2, '2 MB 大页']] }], v, draw); draw();
    },
  });

  /* ---------- 走页表 ---------- */
  const IX = [254, 233, 224, 488], TX = [196, 356, 516, 676, 836];
  CS.demo('os-walk', {
    title: '一次内存访问背后的四级查表', size: [940, 430],
    options: [{ key: 'm', label: '情况', value: 'miss', choices: [['miss', 'TLB 没命中'], ['hit', 'TLB 命中'], ['huge', '2 MB 大页']] }],
    setup(s, o) {
      const huge = o.m === 'huge', n = huge ? 3 : 4; s.d.m = 0;
      s.n.cpu = s.host(60, 52, 'cpu', { label: 'CPU', tone: 'blue', k: 0.9 });
      s.d.v = (huge ? [...IX.slice(0, 3), '偏移 21 位'] : [...IX, '偏移 0xa9c']).map((t, i, L) => s.box(TX[i] + (i === L.length - 1 && !huge ? 6 : 0), 48, i === L.length - 1 ? 150 : 128, 44, { label: String(t), sub: i === L.length - 1 ? '不翻译' : '第 ' + (4 - i) + ' 级', tone: ['purple', 'blue', 'green', 'orange', 'yellow'][i === L.length - 1 ? 4 : i], size: 16, mono: i < L.length - 1, subMono: false }));
      for (let i = 0; i < n; i++) { s.n['t' + i] = s.box(TX[i], 204, 128, 150, { label: '', tone: 'gray', r: 4 }); s.text(TX[i], 116, '第 ' + (4 - i) + ' 级页表', { size: 13, weight: 600 }); for (let k = 1; k < 5; k++) s.line(TX[i] - 64, 129 + k * 30, TX[i] + 64, 129 + k * 30, { layer: 'mid' }); s.n['r' + i] = s.text(TX[i], 204, '', { size: 14, mono: true, weight: 700 }); }
      s.n.cr = s.box(60, 204, 88, 50, { label: 'CR3', sub: '表头地址', tone: 'purple', subMono: false });
      s.n.mem = s.box(huge ? 756 : 850, 204, huge ? 200 : 132, 150, { label: '物理页', sub: huge ? '2 MB' : '4 KB', tone: 'gray' });
      s.panel(16, 316, 640, 92, 'TLB（在 CPU 里，极快）', { tone: 'yellow' }); s.n.tlb = s.box(340, 372, 560, 38, { label: o.m === 'hit' ? '页号 0x7f3a5c1e8  →  物理页 0x3b2f1' : '（没有这一页）', tone: o.m === 'hit' ? 'green' : 'gray', mono: o.m === 'hit', size: 14 });
      s.text(800, 340, '访问内存', { size: 14, cls: 'mut' }); s.n.c = s.text(800, 376, '0 次', { size: 26, weight: 800 });
    },
    steps: o => {
      const mem = s => { s.d.m++; s.n.c.label(s.d.m + ' 次').tone(s.d.m > 1 ? 'red' : 'green'); if (!s.instant) s.n.c.pop(); }, huge = o.m === 'huge';
      const cut = { t: 'CPU 要访问 0x7f3a5c1e8a9c', d: huge ? '前三段是三级下标，剩下 **21 位**全部当页内偏移。' : '切成五段：四个 9 位的下标，加 12 位的页内偏移。', async run(s) { for (const b of s.d.v) { if (!s.instant) await b.pop(); } } };
      const done = (s, x) => s.fly([s.d.v[s.d.v.length - 1].x, 70], [x, 160], { label: '偏移直接拼上', tone: 'yellow', ms: 700 });
      if (o.m === 'hit') return [cut,
        { t: '先问 TLB：有！', d: '用虚拟页号去比对，直接拿到物理页号。==四张表一张都不用查。==', async run(s) { await s.fly([60, 80], [200, 352], { label: '页号？', tone: 'blue', ms: 600 }); if (!s.instant) await s.n.tlb.pulse(1); } },
        { t: '拼上偏移，直接取数据', d: '整个过程只访问了 **1 次**内存，就是取数据那一次。程序的绝大多数访问都走这条路。', async run(s) { await Promise.all([s.fly([622, 372], [850, 285], { label: '0x3b2f1', tone: 'green', ms: 700 }), done(s, 850)]); s.n.mem.tone('green').label('取到数据'); mem(s); } }];
      const names = huge ? [0, 1, 2] : [0, 1, 2, 3];
      return [cut,
        { t: '先问 TLB：没有', d: '这一页最近没用过。只好去查内存里的页表，这件事由 MMU 硬件自动完成。', async run(s) { await s.fly([60, 80], [200, 352], { label: '页号？', tone: 'blue', ms: 600 }); s.n.tlb.tone('red'); if (!s.instant) await s.n.tlb.shake(); } },
        ...names.map((i, k) => ({ t: k === 0 ? '从 CR3 找到第 4 级，取第 ' + IX[0] + ' 项' : k === names.length - 1 ? (huge ? '第 2 级就到头了' : '第 1 级：拿到物理页号') : '第 ' + (4 - i) + ' 级，取第 ' + IX[i] + ' 项', d: k === 0 ? 'CR3 里存着当前进程顶级页表的==物理地址==。切换进程，换的就是它。' : k === names.length - 1 ? (huge ? '这一项的 PS 位是 1，表示「我直接指向一个 2 MB 的大页，不用再往下查」。' : '最后这一项就是**页表项**。MMU 顺便检查权限，再把「访问过」这一位置 1。') : '里面存的是下一级表放在哪个物理页。如果这一项是空的，就说明==下面那 ' + (i === 1 ? '1 GB' : '2 MB') + ' 整片都没用到==，当场触发缺页。', async run(s) { await s.arrow(k ? [TX[i - 1] + 64, 204] : [104, 204], [TX[i] - 64, 204], { tone: 'purple', ms: 450, pad: 0 }); s.n['r' + i].label('[' + IX[i] + ']').tone('yellow'); s.n['t' + i].tone('yellow'); mem(s); } })),
        { t: '拼上偏移，取到数据', d: huge ? '一共 4 次内存访问，比 4 KB 的页少一次。更大的好处在后面：==这一条 TLB 记录能管 2 MB==。' : '物理页号加上 12 位偏移，就是真正的物理地址。算上取数据，一共访问了 ==5 次内存==。', async run(s) { const X = huge ? 756 : 850; await s.arrow([TX[names.length - 1] + 64, 204], [X - (huge ? 100 : 66), 204], { tone: 'green', ms: 450, pad: 0 }); await done(s, X); s.n.mem.tone('green').label('取到数据'); mem(s); } },
        { t: '记进 TLB，下次就不用查了', d: '接下来访问同一页里的任何地址，都直接命中。读一个连续的数组，==每 ' + (huge ? '2 MB' : '4 KB') + ' 才需要查一次表==。', async run(s) { await s.fly([TX[names.length - 1], 270], [340, 350], { label: '记下来', tone: 'green', ms: 700 }); s.n.tlb.label(huge ? '大页号 0x3f9d2e0  →  2 MB 物理页' : '页号 0x7f3a5c1e8  →  物理页 0x3b2f1').tone('green'); if (!s.instant) await s.n.tlb.pulse(1); } }];
    },
  });

  /* ---------- 页表项 ---------- */
  CS.field('os-pte', {
    title: '一条页表项的 64 位（4 KB 页，x86-64）', tag: '位图', ruler: false, at: 3,
    rows: [
      { n: 'NX', en: 'No Execute', b: 1, tone: 'red', d: '为 1 表示**不可执行**。数据页、栈、堆都置 1，这样攻击者把代码写进缓冲区也跑不起来。' },
      { n: '保护键', en: 'Protection Key', b: 4, tone: 'gray', d: '给页分组，用户态可以快速切换整组的读写权限，不用逐页改页表。用得不多。' },
      { n: '软件用', b: 7, tone: 'gray', d: 'CPU 不看这几位，留给操作系统做标记。' },
      { n: '物理页号（高 20 位）', en: 'PFN', b: 20, tone: 'green', d: '这一页真正放在哪个物理页。和下面的低 20 位合起来共 40 位，乘以 4096 就是物理地址。**当 P 为 0 时，整条记录的含义由操作系统决定**，换出的页会在这里记下它在交换区的位置。' },
      { n: '物理页号（低 20 位）', en: 'PFN', b: 20, tone: 'green', d: '和上面一行的高 20 位合在一起。大页时含义略有不同：低位部分归入偏移。' },
      { n: '软件用', b: 3, tone: 'gray', d: 'CPU 不看，留给操作系统。Linux 用其中一位记录**软脏**：清零之后，就能知道哪些页又被改过，增量快照和热迁移会用到。' },
      { n: 'G', en: 'Global', b: 1, tone: 'gray', d: '全局页：切换进程时，这条 TLB 记录不用清掉。内核自己的页常用它。' },
      { n: 'PAT', b: 1, tone: 'gray', d: '和 PCD、PWT 一起决定这一页的缓存方式。在上一级的项里，同一个位置叫 **PS**，为 1 表示「到此为止，我就是大页」。' },
      { n: 'D', en: 'Dirty', b: 1, tone: 'yellow', d: '**脏位**：只要有人写过，硬件自动置 1。换出时如果是 0，说明磁盘上的那份还是新的，==直接丢掉就行，不用写回==。' },
      { n: 'A', en: 'Accessed', b: 1, tone: 'yellow', d: '**访问位**：读过或写过，硬件自动置 1。操作系统定期清零再来看，就知道哪些页最近没人用。Clock 算法靠的就是它。' },
      { n: 'PCD', b: 1, tone: 'gray', d: '为 1 表示不要缓存这一页。映射网卡、显卡这类设备的寄存器时会用。' },
      { n: 'PWT', b: 1, tone: 'gray', d: '写入策略：直写还是回写。' },
      { n: 'U/S', en: 'User / Supervisor', b: 1, tone: 'red', d: '为 0 表示只有内核态能访问。==用户态碰不到内核内存，靠的就是这一位==。' },
      { n: 'R/W', en: 'Read / Write', b: 1, tone: 'red', d: '为 0 表示只读，写入会触发异常。fork 之后父子共享的页就是把它清零，谁先写，谁触发复制。' },
      { n: 'P', en: 'Present', b: 1, tone: 'orange', d: '**存在位**：为 0 表示这一页现在不在内存里，访问会触发缺页异常。可能是还没分配、被换出去了，也可能是非法访问，由内核来分辨。' },
    ],
  });

  /* ---------- TLB 仿真 ---------- */
  CS.demo('os-tlb', {
    type: 'sim', title: '16 条记录的 TLB，够不够用', size: [940, 372],
    stats: [{ key: 'h', label: '命中率', tone: 'green' }, { key: 'c', label: 'TLB 能覆盖', tone: 'yellow' }, { key: 'w', label: '程序在用', tone: 'blue' }, { key: 'm', label: '平均每次多查几次表', tone: 'red' }],
    controls: [{ type: 'range', key: 'n', label: '程序反复访问的范围', min: 8, max: 128, step: 8, value: 48, fmt: x => x + ' 页' }, { type: 'seg', key: 'p', label: '访问方式', choices: [['seq', '逐页循环'], ['rnd', '完全随机'], ['hot', '八成集中在热点']] }, { type: 'seg', key: 'big', label: '页的大小', choices: [[0, '4 KB'], [1, '2 MB 大页']], reset: true }],
    intro: '右边每个小格是 4 KB。为了画得下，这里让一个大页等于 16 个小格，真实的大页等于 512 个。',
    init(s) {
      const d = (s.d = { t: 0, acc: 0, i: 0, T: [], log: [], tick: 0 });
      s.panel(16, 14, 300, 340, 'TLB：最多记 16 条，满了踢最久没用的', { tone: 'yellow' }); s.panel(336, 14, 588, 340, '程序的内存（128 页）', { tone: 'blue' });
      d.e = Array.from({ length: 16 }, (_, i) => s.box(58 + (i % 4) * 72, 84 + Math.floor(i / 4) * 66, 64, 54, { label: '', tone: 'gray', mono: true, size: 13.5, r: 5 }));
      d.c = Array.from({ length: 128 }, (_, i) => { const g = s.group(0, 0).tone('gray'); const r = CS.S('rect', { x: 352 + (i % 16) * 35, y: 48 + Math.floor(i / 16) * 36, width: 31, height: 32, rx: 3, style: 'fill:var(--f);stroke:var(--e);stroke-width:1' }, g.el); return { g, r }; });
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; d.acc += dt * 14; const span = v.big ? 16 : 1;
      while (d.acc >= 1) {
        d.acc--; d.tick++; let p;
        if (v.p === 'seq') { d.i = (d.i + 1) % v.n; p = d.i; } else if (v.p === 'rnd') p = Math.floor(Math.random() * v.n); else p = Math.random() < 0.8 ? Math.floor(Math.random() * Math.max(4, v.n * 0.2)) : Math.floor(Math.random() * v.n);
        const k = Math.floor(p / span), e = d.T.find(x => x.k === k); d.hit = !!e; d.p = p;
        if (e) e.u = d.tick; else { if (d.T.length < 16) d.T.push({ k, u: d.tick, s: d.T.length }); else { const o = d.T.reduce((a, b) => (a.u < b.u ? a : b)); o.k = k; o.u = d.tick; o.f = d.tick; } }
        d.log.push(d.hit ? 1 : 0); if (d.log.length > 120) d.log.shift();
      }
      const on = new Set(d.T.map(x => x.k));
      d.c.forEach((c, i) => { const inn = i < v.n, cov = on.has(Math.floor(i / span)); c.g.tone(i === d.p ? (d.hit ? 'yellow' : 'red') : !inn ? 'gray' : cov ? 'green' : 'blue'); c.r.style.opacity = inn || i === d.p ? 1 : 0.25; });
      d.e.forEach((b, i) => { const x = d.T[i], me = x && x.k === Math.floor(d.p / span); b.label(x ? (v.big ? '大页 ' : '页 ') + x.k : '').tone(me ? (d.hit ? 'yellow' : 'red') : x ? 'green' : 'gray'); });
      const h = d.log.length ? d.log.reduce((a, b) => a + b, 0) / d.log.length : 0, cov = 16 * span * 4;
      api.stat('h', Math.round(h * 100) + '%'); api.stat('c', cov + ' KB'); api.stat('w', v.n * 4 + ' KB'); api.stat('m', ((1 - h) * (v.big ? 3 : 4)).toFixed(2) + ' 次');
      const m = v.big ? '一条记录管 16 个小格，整个范围都罩得住，==几乎次次命中==。这就是大内存程序喜欢大页的原因。' : v.n <= 16 ? '用到的页不超过 16 个，全都记得住，几乎不用查表。' : v.p === 'seq' ? '范围比 TLB 大，又是循环访问：==每一条都在快要再用到之前被踢掉==，命中率几乎是 0。真实程序一页里会读很多次，不会这么惨。' : v.p === 'rnd' ? '随机跳：命中率大约就是「能覆盖的 ÷ 在用的」。哈希表、大链表就是这种访问方式。' : '真实程序多半是这样：==大部分访问集中在少数页上==，所以很小的 TLB 也够用。这就是局部性。';
      if (m !== d.g) { d.g = m; api.log(m); }
    },
  });
})();
