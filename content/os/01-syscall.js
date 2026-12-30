(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'os-syscall', line: 'O', no: 1, freq: 3,
    name: '用户态、内核态与系统调用', short: '系统调用', en: 'User Mode, Kernel Mode & System Calls', kw: '特权级 Ring 0 Ring 3 陷入 trap 中断 异常 上半部 下半部 软中断 softirq ksoftirqd vDSO strace syscall int 0x80 KPTI PTI 熔断 Meltdown errno 宏内核 微内核',
    sum: '程序怎样把控制权交给内核，又怎样拿回来。后面所有的站都从这道门进出。',
    lead: '你的程序其实什么大事都干不了：读文件、发网络包，甚至多要一页内存，都得请内核代劳。这一站讲清楚==程序怎样把控制权交给内核，内核又怎样把它收回来==。',
    tldr: [
      'CPU 有特权级：应用跑在 Ring 3，内核跑在 Ring 0。**越权由硬件检查**，不靠程序自觉。',
      '进内核只有三扇门：**系统调用**（主动敲门）、**异常**（自己的指令触发）、**中断**（外部设备来喊）。',
      'x86-64 的约定：编号放 {rax}，参数依次放 {rdi rsi rdx r10 r8 r9}，然后执行 {syscall}。',
      '{syscall} 指令==不换栈，也不保存现场==，这两件事是内核入口代码自己做的。',
      '系统调用不等于上下文切换：从头到尾是**同一个线程**，只是换了特权级。',
      '一次空的系统调用约 0.1 到 0.2 微秒，**贵在次数**，所以能攒一批就别一个一个来。',
      'vDSO 让 {clock_gettime} 在用户态就能算出时间，==根本不进内核==，strace 也看不到。',
      '中断分两半：上半部关着中断只做急事；下半部开着中断慢慢收包、跑协议栈。',
    ],
    body: String.raw`
## 为什么要把 CPU 分成两种模式

如果任何程序都能直接改页表、关中断、写磁盘，那么一个小 bug 就能让整台机器陪葬。所以 CPU 自己带了一把锁：==特权级==。在 x86 上，内核跑在 Ring 0，应用跑在 Ring 3；ARM 管它们叫 EL1 和 EL0，RISC-V 叫 S 模式和 U 模式，意思都一样。

| 想做的事 | 用户态 | 内核态 |
|---|---|---|
| 算术、跳转、读写自己的内存 | 可以 | 可以 |
| 访问内核的内存 | 不行，页表项里标着「仅限内核」 | 可以 |
| 关中断、停机（{cli}、{hlt}） | 触发保护异常，进程收到 {SIGSEGV} | 可以 |
| 换一套页表（写 {CR3}） | 同上 | 可以 |

:::key 特权是硬件查的
每条指令执行时，CPU 都拿当前特权级去比对。所以就算你知道某个内核函数的地址，直接跳过去也没用：那一页在页表里标着不许用户态访问，==一碰就触发异常==。
:::

那应用要读文件怎么办？自己进不去，只能敲门请内核代办。这扇门就是系统调用。

## 一次系统调用的完整旅程

盯住黄色的「CPU」，看它怎样越过中间那条红线，右边是同一时刻几个关键寄存器的内容。看完再切到 vDSO：同样是找内核要东西，它压根没过线。

@demo os-syscall-trip

~~~c 绕过包装函数，自己发起一次系统调用
#include <unistd.h>
#include <sys/syscall.h>

int main(void) {
    syscall(SYS_write, 1, "hi", 2);   // rax=1  rdi=1  rsi=字符串地址  rdx=2
    return 0;
}
~~~

| 架构 | 指令 | 编号放在 | 参数依次放在 | 返回值 |
|---|---|---|---|---|
| x86-64 | {syscall} | {rax} | {rdi rsi rdx r10 r8 r9} | {rax} |
| ARM64 | {svc #0} | {w8} | {x0} 到 {x5} | {x0} |
| RISC-V | {ecall} | {a7} | {a0} 到 {a5} | {a0} |

:::warn 教科书和现实的两处出入
**「用 int 0x80 触发软中断进内核」**：那是 32 位时代的做法，现在只留着兼容 32 位程序。64 位程序用专门的 {syscall} 指令，省掉了查中断描述符表那一套。

**「CPU 会自动切换到内核栈」**：从用户态走中断和异常时，硬件确实会换栈，但 {syscall} 指令==不换==。它主要做三件事：返回地址存进 {rcx}，标志位存进 {r11}，然后提权并跳到预先登记的入口。它还会按预先设好的掩码清掉一批标志位，Linux 借此在进门的瞬间关掉中断。换栈是内核入口代码的第一件要紧事。
:::

:::deep 最新的 CPU 又改回来了：FRED
较新的 x86 处理器支持一套新的进出机制，叫 **FRED**。开启之后，系统调用、异常、中断都走同一个入口：==硬件自己换好栈、存好返回现场==，返回也改用专门的 {eretu} 指令。主线内核从 7.1 起，遇到支持它的 CPU 会默认启用。面试时按上面的传统流程讲就行，能补上这一句是加分项。
:::

:::deep 第四个参数为什么用 r10
普通函数调用的第四个参数放在 {rcx}。但 {syscall} 指令要拿 {rcx} 存返回地址，会把它冲掉，所以系统调用的约定把第四个参数改放到 {r10}。这次搬家由 libc 的包装函数完成。
:::

:::deep 熔断漏洞之后，过门变贵了
2018 年公开的 Meltdown 漏洞，让用户态有办法偷看内核内存。Linux 的对策是**页表隔离**（PTI）：用户态和内核态各用一套页表，用户那套里几乎看不到内核。代价是每次进出都要多写一次 {CR3}，内核文档给的量级是每次一百个周期左右。2020 年内核邮件列表里有一次实测（见页底出处）：同一台机器上，空的 {getpid} 从 0.08 微秒涨到了 0.20 微秒。硬件上不受影响的 CPU，内核会自动不启用它。
:::

## 进内核的三扇门

系统调用是主动敲门。另外两扇是被动的：自己的指令出了状况，叫**异常**；外部设备来喊人，叫**中断**。下面三条时间线，看 CPU 在每一刻停在哪一层。

@demo os-three-doors

| | 系统调用 | 异常 | 中断 |
|---|---|---|---|
| 谁触发 | 程序主动执行 {syscall} | 当前这条指令 | 网卡、磁盘、时钟等设备 |
| 和当前指令 | 同步 | 同步 | **异步**，毫无关系 |
| 处理完回到 | 下一条指令 | 看类型：重做、跳过或终止 | 被打断的地方 |
| 例子 | {read}、{write} | 缺页、除零、断点 | 网卡收包、定时器到点 |

异常还要再细分，差别在==返回地址指向哪条指令==：

- **故障**（fault）：指向==出事的那条==，修好以后重做一遍。缺页就是它，所以程序对缺页毫无察觉。
- **陷阱**（trap）：指向==下一条==。调试器打断点用的 {int3} 就是它。
- **终止**（abort）：现场已经不可靠，回不去了。硬件校验错误属于这一类。

:::warn 「软中断」有两个意思
一个是**软件触发中断的指令** {int n}，老式系统调用用的就是它。另一个是 Linux 内核的 **softirq**，是中断下半部的一种执行机制，{top} 里的 {si} 说的是它。面试时先问清楚说的是哪一个。
:::

## 中断为什么要分成两半

硬中断处理期间，这个 CPU 上的中断是关着的。如果在里面把整个协议栈跑完，后面的中断都得干等，网卡的接收队列很快就会溢出丢包。于是拆成两段：

| | 上半部（硬中断） | 下半部 |
|---|---|---|
| 什么时候 | 立刻 | 稍后，通常紧跟在硬中断后面 |
| 中断开关 | 关 | 开 |
| 干什么 | 应答设备，登记「有活要干」 | 收包、跑协议栈、唤醒进程 |
| 能不能睡眠 | 不能 | 软中断不能；工作队列、线程化中断可以 |

软中断也不能没完没了：一轮最多处理 2 毫秒或重来 10 次，还没干完就交给每个 CPU 上的内核线程 {ksoftirqd}，让它和普通进程一起排队，免得把应用饿死。

:::case top 里有一个核的 si 特别高
流量大时常看到某个核被软中断占满，别的核却闲着，说明收包中断全落在了一个核上。先看 {/proc/interrupts} 和 {/proc/softirqs} 确认，再用网卡多队列（RSS）或软件分流（RPS）摊到多个核。
:::

## 过一次门有多贵，怎么省

单看一次不贵，贵在次数。下面六条跑道同时读一个 1 GB 的文件（已经在内存里），唯一的差别是每次 {read} 要多少字节。红色是花在过门上的时间，绿色是真正在拷贝。

@demo os-syscall-cost

省钱的思路都是==少过门==：

- **攒一批**：{printf}、{fread} 在用户态有自己的缓冲区，攒够了才调一次 {write} 或 {read}。
- **一次多带几件**：{writev} 一次写多块内存，{epoll_wait} 一次拿回多个事件。
- **不过门**：vDSO 直接在用户态读时间；[io_uring](#io-models) 用共享的环形队列提交请求。
- **不来回搬**：[零拷贝](#io-models)让数据不必绕道用户态。
`,
    myths: [
      { s: '系统调用就是一次进程上下文切换。', v: false, w: '系统调用只是同一个线程换了特权级，地址空间没变，跑的还是它。只有当它在内核里需要等待，或者返回前发现该让位了，才会真的换别的线程上来。' },
      { s: '以 root 身份运行的程序跑在内核态。', v: false, w: 'root 是内核里的权限概念，表示「检查权限时放行」。它的代码照样跑在 Ring 3，照样要走系统调用，执行特权指令照样会被打死。' },
      { s: '调用 clock_gettime 通常不会进入内核。', v: true, w: '它走的是 vDSO：内核把一小段代码和几页只读数据映射到每个进程里，函数在用户态读计数器、自己换算。只有时钟源不支持时才退回真正的系统调用。' },
      { s: '每调用一次 printf，就会发生一次 write 系统调用。', v: false, w: '标准库有自己的缓冲区。输出到终端时通常按行刷新，重定向到文件时攒满一整块才写。这也是程序崩溃后「最后几行日志不见了」的常见原因。' },
    ],
    qa: [
      { lv: 3, q: '用户态和内核态有什么区别？为什么要区分？', a: '- **区别**：CPU 的特权级不同。用户态只能执行普通指令、访问自己的内存；内核态可以执行特权指令、访问全部内存和设备\n- **为什么**：隔离。一个程序出错或作恶，不能连累别的程序和整个系统；硬件由内核统一管理和仲裁\n\n从用户态进内核态只有三种途径：系统调用、异常、中断。', f: [
        { q: '进出一次内核，开销具体花在哪里？', a: '直接开销：换特权级、换栈、保存和恢复寄存器；开启页表隔离时来回各写一次 CR3；还有针对推测执行漏洞的各种缓解措施。间接开销：内核代码挤占了缓存、TLB 和分支预测器，回到用户态后要重新热身。' },
        { q: '内核代码执行时，算是谁在跑？', a: '系统调用和异常里，内核是在**替当前进程干活**，叫进程上下文，用的是这个线程自己的内核栈，可以睡眠。中断里只是借用了恰好在跑的那个进程的时间，叫中断上下文，两者毫无关系，所以不能睡眠。' },
        { q: '怎么看一个程序调用了哪些系统调用？', a: '{strace -c 程序} 统计次数和耗时，{strace -f -p PID} 跟踪正在运行的进程和它的线程。strace 靠 ptrace 实现，每次系统调用要停两回，会把程序拖慢很多，线上优先用 {perf trace} 或基于 eBPF 的工具。' },
      ] },
      { lv: 3, q: '一次系统调用的完整过程是怎样的？', a: '1. 应用调用 libc 的包装函数，仍在用户态\n2. 包装函数把编号放进 rax、参数放进约定的寄存器\n3. 执行 syscall 指令：返回地址存进 rcx，标志位存进 r11，提权并跳到内核入口\n4. 入口代码换到这个线程的内核栈，保存全部用户态寄存器\n5. 按编号分发到处理函数，检查参数，执行\n6. 返回值放进 rax，检查有没有信号、要不要调度，然后恢复寄存器，用 sysret 返回\n7. 包装函数把负的返回值翻译成 errno', f: [
        { q: 'errno 是内核设置的吗？', a: '不是。内核只返回一个负数，比如 -2 表示文件不存在。libc 的包装函数看到 -4095 到 -1 之间的值，就取相反数存进**线程私有**的 errno，再向调用者返回 -1。Go 在 Linux 上直接发起系统调用，就是自己解析这个负数的。' },
        { q: '内核为什么不直接使用用户传来的指针？', a: '那个地址可能非法、可能故意指向内核，也可能对应的页还没有物理内存。所以要用 {copy_from_user} 这类函数：先查范围，真遇到缺页也能妥善处理，失败就返回 EFAULT，而不是让内核崩溃。先拷贝再检查，还能防止另一个线程在检查之后偷偷改掉内容。' },
        { q: '「系统调用表」现在还在用吗？', a: '概念还在，实现变了。x86-64 的内核源码里写着 sys_call_table 已不再用于系统调用分发，只留给跟踪工具查地址；真正的分发改成了一个大 switch，用直接跳转代替间接跳转，减少被推测执行类漏洞利用的机会。' },
      ] },
      { lv: 2, q: '中断和异常有什么区别？', a: '- **中断**：由外部设备触发，异步，和正在执行的指令无关，比如网卡、磁盘、时钟\n- **异常**：由当前指令触发，同步，比如缺页、除零、断点\n\n异常按返回位置再分三类：故障（重做当前指令）、陷阱（执行下一条）、终止（回不去）。', f: [
        { q: '缺页处理完，程序为什么毫无察觉？', a: '缺页属于故障，CPU 保存的返回地址就是出事的那条指令，并且把状态恢复到它执行之前。内核填好页表再返回，这条指令重新执行一遍，这次能找到内存，程序只觉得它慢了一点。' },
        { q: '时钟中断有什么用？', a: '让内核定期拿回控制权。哪怕一个程序是死循环、从不发起系统调用，时钟中断也会打断它：内核更新它的运行时间，发现该换人了就做个标记，返回用户态之前切走。没有它，就没有抢占式多任务。' },
      ] },
      { lv: 2, q: '中断处理为什么要分上半部和下半部？', a: '上半部执行时本 CPU 的中断是关着的，必须尽快结束，否则会耽误甚至丢失后面的中断。所以只在上半部应答设备、登记任务；耗时的收包、协议栈处理放到下半部，在开着中断的情况下执行。', f: [
        { q: '软中断、tasklet、工作队列有什么区别？', a: '- **软中断**：种类在编译时就定死（现在 10 种），同一种可以在多个 CPU 上同时跑，性能最高，留给网络、块设备、定时器\n- **tasklet**：建立在软中断上，同一个不会并发执行，写起来简单，但内核已标记为不推荐\n- **工作队列、线程化中断**：在内核线程里执行，可以睡眠，驱动大多用它们' },
        { q: 'ksoftirqd 占用 CPU 很高说明什么？', a: '说明软中断一轮处理不完，工作被转交给了内核线程，最常见的原因是收包量很大，或者中断集中在一个核上。看 {/proc/softirqs} 是哪一类在涨，再考虑多队列、RPS、中断合并。' },
      ] },
      { lv: 2, q: '系统调用和上下文切换是一回事吗？', a: '不是。系统调用是同一个线程在用户态和内核态之间来回，也叫模式切换：不换线程，不换地址空间。上下文切换是换成另一个线程来跑，要保存和恢复整套寄存器、换内核栈，跨进程时还要换页表。', f: [
        { q: '什么情况下系统调用会引发上下文切换？', a: '- 要等东西：读一个还没数据的 socket、抢一把别人占着的锁\n- 返回用户态之前发现该让位了：时间片用完，或者更该运行的线程醒了\n- 主动让出：{nanosleep}、{sched_yield}' },
      ] },
      { lv: 1, q: '宏内核和微内核有什么区别？', a: '- **宏内核**：文件系统、驱动、协议栈都在内核态，彼此直接函数调用，快；但一个驱动出错可能拖垮整个系统。Linux 是宏内核，同时支持动态加载模块\n- **微内核**：内核只留调度、内存管理和进程间通信，其余作为用户态服务运行，隔离好、容易验证，代价是大量的进程间通信。代表有 QNX、seL4', f: [
        { q: 'macOS 和 Windows 属于哪一种？', a: '一般叫混合内核。macOS 的 XNU 把 Mach 微内核和 BSD 的代码放在同一个内核地址空间里运行；Windows NT 也把大部分系统服务留在内核态。结构上借鉴微内核，性能上靠近宏内核。' },
      ] },
    ],
    refs: [['Linux 源码 entry_64.S（系统调用入口）', 'https://github.com/torvalds/linux/blob/master/arch/x86/entry/entry_64.S'], ['内核文档：FRED（新的进出机制）', 'https://docs.kernel.org/arch/x86/x86_64/fred.html'], ['man 2 syscall（各架构调用约定）', 'https://man7.org/linux/man-pages/man2/syscall.2.html'], ['man 7 vdso', 'https://man7.org/linux/man-pages/man7/vdso.7.html'], ['内核文档：页表隔离 PTI', 'https://docs.kernel.org/arch/x86/pti.html'], ['内核邮件：打开 PTI 前后的 getpid 实测（2020）', 'https://lkml.iu.edu/hypermail/linux/kernel/2011.2/04453.html'], ['内核文档：x86 内核栈', 'https://docs.kernel.org/arch/x86/kernel-stacks.html']],
  });

  /* ---------- 系统调用之旅 ---------- */
  const put = (s, m) => { s.d.T.rows.forEach(r => r.tone()); for (const k in m) s.d.R[k].put(1, m[k]).tone('yellow'); };
  const go = (s, pts, ms) => (async () => { for (const p of pts) await s.n.pc.to({ x: p[0], y: p[1] }, ms || 420); })();
  const lit = (s, k, tone) => { if (s.d.on) s.n[s.d.on].tone(s.d.on0); s.d.on = k; if (k) { s.d.on0 = tone || 'blue'; s.n[k].tone('yellow'); } };

  CS.demo('os-syscall-trip', {
    title: '从用户态到内核态，再回来', size: [940, 474],
    options: [{ key: 'm', label: '调用', choices: [['sys', 'write：真的进内核'], ['vdso', 'clock_gettime：走 vDSO']] }],
    intro: '上半边是用户态，下半边是内核态。中间的红线只能从指定的门越过。',
    setup(s, o) {
      s.panel(16, 14, 600, 196, '用户态 · Ring 3', { tone: 'blue' });
      s.panel(16, 254, 600, 206, '内核态 · Ring 0', { tone: 'purple' });
      s.line(16, 232, 616, 232, { tone: 'red', dash: true, lw: 2.4 });
      s.text(560, 232, '特权边界', { size: 13, tone: 'red', weight: 700, cls: 'halo' });
      s.panel(636, 14, 290, 446, 'CPU 寄存器');
      const list = o.m === 'sys'
        ? [['CPL', '3（用户态）'], ['rip', '你的代码'], ['rsp', '用户栈'], ['rax', '–'], ['rdi', '–'], ['rsi', '–'], ['rdx', '–'], ['rcx', '–'], ['r11', '–']]
        : [['CPL', '3（用户态）'], ['rip', '你的代码'], ['rsp', '用户栈'], ['tsc', '一直在走']];
      s.d.T = s.table(652, 50, { cols: [{ w: 66, t: '名称' }, { w: 192, t: '内容', mono: false }], rows: list, rh: 36, size: 13.5 });
      s.d.R = {}; list.forEach((r, i) => { s.d.R[r[0]] = s.d.T.rows[i]; });
      if (o.m === 'sys') {
        s.n.app = s.box(120, 116, 160, 58, { label: '你的代码', sub: 'write(1, "hi", 2)', tone: 'blue', subSize: 12 });
        s.n.lib = s.box(330, 116, 170, 58, { label: 'libc 包装函数', sub: '填寄存器', tone: 'blue', subMono: false });
        s.n.buf = s.box(530, 116, 130, 58, { label: '用户缓冲区', sub: '"hi"', tone: 'gray' });
        s.n.ent = s.box(318, 324, 172, 56, { label: '入口代码', sub: '换栈、存现场', tone: 'purple', subMono: false });
        s.n.dis = s.box(500, 324, 152, 56, { label: '按编号分发', sub: '1 号 → write', tone: 'purple', subMono: false });
        s.n.fn = s.box(500, 418, 152, 56, { label: 'sys_write', sub: '检查参数，干活', tone: 'purple', subMono: false });
        s.n.ex = s.box(318, 418, 172, 56, { label: '出口代码', sub: '恢复现场、sysret', tone: 'purple', subMono: false });
        s.text(98, 296, '这个线程的内核栈', { size: 13, weight: 600 });
        s.d.st = s.cells(34, 312, ['', '', '', ''], { w: 128, h: 28, gap: 4, vert: true, size: 12.5 });
        s.n.pc = s.packet(120, 66, 'CPU', { tone: 'yellow', size: 13 });
      } else {
        s.n.app = s.box(120, 116, 160, 58, { label: '你的代码', sub: 'clock_gettime()', tone: 'blue', subSize: 12 });
        s.n.lib = s.box(306, 116, 130, 58, { label: 'libc', sub: '转到 vDSO', tone: 'blue', subMono: false });
        s.n.vd = s.box(502, 74, 180, 52, { label: 'vDSO 代码', sub: '内核提供的函数', tone: 'green', subMono: false });
        s.n.vv = s.box(502, 160, 180, 52, { label: '只读数据', sub: '基准时间、换算系数', tone: 'green', subMono: false });
        s.n.tk = s.box(502, 372, 180, 56, { label: '时钟中断', sub: '定期更新基准', tone: 'purple', subMono: false });
        s.n.pc = s.packet(120, 66, 'CPU', { tone: 'yellow', size: 13 });
      }
      lit(s, 'app', 'blue');
    },
    steps: o => (o.m === 'sys' ? [
      { t: 'write 只是 libc 里的一个普通函数', d: '你调用的 {write} 并不是内核代码，而是 libc 提供的==包装函数==。走到这里全是普通的函数调用，CPU 一直在 Ring 3。', async run(s) { lit(s, 'lib', 'blue'); put(s, { rip: 'libc 的 write()' }); await go(s, [[330, 66]]); } },
      { t: '把编号和参数放进寄存器', d: '内核靠==编号==认系统调用，{write} 在 x86-64 上是 1 号。参数依次是：文件描述符、缓冲区地址、字节数。', async run(s) { put(s, { rax: '1（write 的编号）', rdi: '1（标准输出）', rsi: '缓冲区地址', rdx: '2（字节数）' }); if (!s.instant) await s.n.lib.pulse(); } },
      { t: '执行 syscall，越过边界', d: '硬件主要做三件事：返回地址存进 {rcx}，标志位存进 {r11}，特权级 3 变 0 并跳到登记好的入口，中断也在同一瞬间关上。注意 {rsp}：==栈指针还是用户的==，其他寄存器也一个都没存。', async run(s) { await go(s, [[330, 186], [300, 232]], 380); put(s, { CPL: '0（内核态）', rip: '内核入口代码', rcx: '用户态的返回地址', r11: '原来的标志位' }); lit(s, 'ent', 'purple'); await go(s, [[300, 282]], 320); } },
      { t: '入口代码：先换栈，再保存现场', d: '先换到==这个线程自己的内核栈==（开着页表隔离的话还要先换页表），再把用户态的寄存器整个压进去。有了这份现场，才敢放心地用寄存器干活。', async run(s) { put(s, { rsp: '内核栈' }); const L = ['用户态 rsp', '用户态 rip', '标志位', '其余寄存器']; for (let i = 0; i < 4; i++) { s.d.st[i].label(L[i]).tone('purple'); if (!s.instant) await s.d.st[i].pop(200); } } },
      { t: '按编号找到处理函数', d: '1 号对应 {sys_write}。内核==不信任任何参数==：编号有没有越界、描述符是不是打开的、有没有写权限，都要查。', async run(s) { lit(s, 'dis', 'purple'); await go(s, [[414, 372], [500, 372]], 320); lit(s, 'fn', 'purple'); put(s, { rip: 'sys_write' }); } },
      { t: '把数据从用户内存拷进来', d: '用的是 {copy_from_user}，而不是直接拿指针来读：那个地址可能非法，也可能还没有对应的物理内存，要保证出了错也只是返回 EFAULT。', async run(s) { s.n.a0 = s.path('M596 130V418', { tone: 'yellow', dash: true, lw: 2 }); s.n.a1 = await s.arrow([596, 418], [579, 418], { tone: 'yellow', ms: 120, pad: 0 }); await s.fly([596, 140], [596, 412], { label: 'hi', tone: 'yellow', ms: 700 }); } },
      { t: '返回值放进 rax，恢复现场', d: '回用户态之前，内核会顺路看两眼：==有没有信号要处理，是不是该换别的线程了==。都没有，就从内核栈恢复寄存器，执行 {sysret}。', async run(s) { s.n.a0.remove(); s.n.a1.remove(); lit(s, 'ex', 'purple'); await go(s, [[414, 372], [318, 372]], 320); put(s, { rax: '2（写了 2 个字节）', rip: '内核出口代码' }); s.d.st.forEach(c => c.label('').tone()); } },
      { t: '回到用户态', d: '特权级回到 3，从 {rcx} 里的地址接着跑。如果 {rax} 落在 −4095 到 −1 之间，包装函数就把它翻译成 {errno}，向你返回 −1。', async run(s) { await go(s, [[196, 372], [196, 232], [196, 66], [330, 66]], 300); lit(s, 'lib', 'blue'); put(s, { CPL: '3（用户态）', rip: 'libc 的 write()', rsp: '用户栈' }); await s.wait(300); lit(s, 'app', 'blue'); await go(s, [[120, 66]]); } },
    ] : [
      { t: '进程启动时，内核就塞进来两块东西', d: '一块是代码，叫 **vDSO**；另一块是只读数据，放着内核算好的时间基准。它们映射在==每个进程自己的地址空间==里，用户态可以直接读。', async run(s) { if (!s.instant) { s.n.vd.pulse(); await s.n.vv.pulse(); } } },
      { t: '内核在后台更新数据', d: '时钟中断里，内核定期把「基准时间、当时的计数器读数、换算系数」写进数据页。内核能写，用户态只能读。', async run(s) { lit(s, 'app', 'blue'); s.n.a1 = await s.arrow([502, 342], [502, 188], { tone: 'purple', ms: 520 }); if (!s.instant) await s.n.vv.pulse(); } },
      { t: '应用调用 clock_gettime', d: 'libc 直接跳进 vDSO 里的函数，==就是一次普通的函数调用==，没有执行 {syscall}。', async run(s) { lit(s, 'lib', 'blue'); await go(s, [[306, 66]], 300); lit(s, 'vd', 'green'); put(s, { rip: 'vDSO 里的函数' }); await go(s, [[404, 66], [404, 34], [502, 34]], 220); } },
      { t: '读计数器，自己算出现在几点', d: '现在 = 基准时间 +（计数器现值 − 基准读数）× 换算系数。如果读的过程中内核正好在更新，数据页上的序号会变，重读一遍就行，==不需要加锁==。', async run(s) { put(s, { tsc: '读出当前值' }); s.n.a2 = await s.arrow([502, 134], [502, 102], { tone: 'green', ms: 300 }); if (!s.instant) await s.n.vv.pulse(); } },
      { t: '拿着结果回来，全程没进内核', d: '{CPL} 从头到尾都是 3，所以 strace 里也看不到这次调用。能这么干，是因为它==只读==；凡是要改变系统状态的事，一步也省不掉。', async run(s) { lit(s, 'app', 'blue'); put(s, { CPL: '3（从没变过）', rip: '你的代码' }); await go(s, [[404, 34], [404, 66], [120, 66]], 260); } },
    ]),
  });

  /* ---------- 三扇门：CPU 停在哪一层 ---------- */
  const LANE = [['dev', '设备', 'gray'], ['irq', '硬中断（上半部）', 'red'], ['soft', '软中断（下半部）', 'orange'], ['kern', '内核态（进程上下文）', 'purple'], ['user', '用户态', 'blue']];
  const LY = { dev: 50, irq: 124, soft: 198, kern: 272, user: 346 };
  const seg = async (s, lane, w, label, tone, ms) => {
    const d = s.d, y = LY[lane], x = d.x;
    if (d.lane && d.lane !== lane) { s.line(x, LY[d.lane], x, y, { tone: 'ink', lw: 2.4 }); await s.n.pc.to({ x, y: y - 32 }, 220); }
    const g = s.group(x, y).tone(tone), r = CS.S('rect', { x: 0, y: -19, width: 0, height: 38, rx: 5, class: 'bx' }, g.el), t = CS.mkText(g.el, w / 2, 0, label, { size: 13.5, weight: 600 });
    t.style.opacity = 0; d.lane = lane;
    await s.tween(ms || Math.max(420, w * 4), k => { r.setAttribute('width', w * k); s.n.pc.set({ x: x + w * k, y: y - 32 }); if (k > 0.6) t.style.opacity = 1; }, CS.EASE.lin);
    t.style.opacity = 1; d.x = x + w;
  };
  CS.demo('os-three-doors', {
    title: '同一个 CPU，一会儿在用户态，一会儿在内核', size: [940, 392],
    options: [{ key: 'm', label: '触发者', choices: [['fault', '缺页异常'], ['irq', '网卡中断'], ['tick', '时钟中断']] }],
    intro: '横轴是时间。彩色条表示 CPU 这一刻正在哪一层干活，同一时刻只会有一条。',
    setup(s) {
      LANE.forEach(([k, n, t]) => { s.text(14, LY[k], n, { size: 13.5, weight: 600, anchor: 'start', tone: t }); s.line(172, LY[k], 926, LY[k], { tone: 'gray', lw: 1, dash: true }); });
      s.d.x = 180; s.n.pc = s.packet(180, LY.user - 32, 'CPU', { tone: 'yellow', size: 12 });
      s.text(926, 380, '时间 →', { size: 12.5, cls: 'mut', anchor: 'end' });
    },
    steps: o => ({
      fault: [
        { t: '程序写一个地址', d: '这是一条普通的写内存指令。地址是合法的，但对应的物理页==还没有分配==，页表项里标着「不存在」。', async run(s) { await seg(s, 'user', 150, '程序运行', 'blue'); s.n.x = s.cross(s.d.x, LY.user + 30); } },
        { t: 'CPU 触发缺页异常，跳进内核', d: '出事的正是当前这条指令，所以叫**同步**。内核检查这个地址归不归你管：归你管，就==分配一页、填好页表==；不归你管，就发 {SIGSEGV}。', async run(s) { await seg(s, 'kern', 240, '缺页处理：分配一页，填页表', 'purple'); } },
        { t: '回来，把刚才那条指令重做一遍', d: '返回地址指向==出事的那条指令==，而不是下一条。这一次页表填好了，写入成功。', async run(s) { await seg(s, 'user', 150, '重做这条指令', 'green'); } },
        { t: '程序继续，毫无察觉', d: '从程序的角度看，只是这一条指令慢了一点。「先答应你，等你真的用到再给」，[虚拟内存](#os-paging)的很多花招都靠它。', async run(s) { await seg(s, 'user', 180, '继续往下跑', 'blue'); } },
      ],
      irq: [
        { t: '进程 A 正在用户态算东西', d: '它没有发起任何系统调用，也没有访问网络。', async run(s) { await seg(s, 'user', 130, '进程 A', 'blue'); } },
        { t: '网卡收到包，发出中断', d: '网卡先用 DMA 把包写进内存，再拉中断线。这个包多半是==别的进程==要的，和 A 正在执行的指令没有任何关系，所以叫**异步**。', async run(s) { s.n.pk = s.chip(s.d.x, LY.dev, '包到达', { tone: 'gray' }); if (!s.instant) await s.n.pk.pop(); s.n.ar = await s.arrow([s.d.x, LY.dev + 16], [s.d.x, LY.irq - 21], { tone: 'red', ms: 300, pad: 0 }); } },
        { t: '上半部：应答，登记，马上走', d: '这期间本 CPU 的中断是关着的，所以必须==快进快出==：告诉网卡「知道了」，登记一个收包软中断，结束。', async run(s) { await seg(s, 'irq', 120, '应答，登记', 'red'); } },
        { t: '下半部：收包，跑协议栈', d: '中断重新打开。把接收队列里的包一批批收上来，过一遍 IP 和 TCP，放进 socket 的接收缓冲区，再==唤醒等数据的进程 B==。', async run(s) { await seg(s, 'soft', 260, '收包、跑协议栈、唤醒进程 B', 'orange'); } },
        { t: 'A 从被打断的地方继续', d: 'A 完全不知道刚才发生过什么。B 现在是就绪状态，什么时候能跑，由[调度器](#os-sched)决定。', async run(s) { await seg(s, 'user', 150, '进程 A 继续', 'blue'); } },
      ],
      tick: [
        { t: '进程 A 是一个死循环', d: '{while (1);} 从不发起系统调用，也不会缺页。如果只有前两扇门，内核就==再也拿不回 CPU==。', async run(s) { await seg(s, 'user', 170, '进程 A：while (1)', 'blue'); } },
        { t: '定时器到点，硬件打断它', d: '时钟中断按固定频率到来，主线内核的默认配置是每秒 250 次。它不管程序愿不愿意。', async run(s) { s.n.pk = s.chip(s.d.x, LY.dev, '定时器', { tone: 'gray' }); if (!s.instant) await s.n.pk.pop(); s.n.ar = await s.arrow([s.d.x, LY.dev + 16], [s.d.x, LY.irq - 21], { tone: 'red', ms: 300, pad: 0 }); } },
        { t: '记账，贴一个「该换人」的标记', d: '给 A 记上这一段运行时间，发现它的份额用完了，就在它身上贴个标记。注意==中断处理函数里并不直接切换==。', async run(s) { await seg(s, 'irq', 130, '记账，贴标记', 'red'); } },
        { t: '返回用户态之前，检查标记', d: '每次从内核回用户态都要检查一遍。看到标记，就调用调度器，保存 A 的现场，换上 B 的。', async run(s) { await seg(s, 'kern', 170, '调度器：切换到 B', 'purple'); } },
        { t: '进程 B 开始运行', d: '这就是**抢占**：操作系统不需要程序配合，==靠时钟定期把控制权拿回来==。', async run(s) { await seg(s, 'user', 190, '进程 B', 'green'); } },
      ],
    }[o.m]),
  });

  /* ---------- 过门的代价 ---------- */
  const SZ = [[1, '1 字节'], [16, '16 字节'], [256, '256 字节'], [4096, '4 KB'], [65536, '64 KB'], [1048576, '1 MB']];
  const GB = 2 ** 30, human = t => (t >= 60 ? Math.floor(t / 60) + ' 分 ' + Math.round(t % 60) + ' 秒' : t >= 1 ? t.toFixed(1) + ' 秒' : Math.round(t * 1000) + ' 毫秒');
  const cnt = n => (n >= 1e8 ? (n / 1e8).toFixed(1) + ' 亿次' : n >= 1e4 ? +(n / 1e4).toFixed(n < 1e5 ? 1 : 0) + ' 万次' : n + ' 次');
  CS.demo('os-syscall-cost', {
    type: 'sim', title: '六条跑道同时读 1 GB，每次要的字节数不同', size: [940, 372],
    stats: [{ key: 't', label: '已经过去（慢放 12 倍）' }, { key: 'c', label: '每次过门', tone: 'red' }, { key: 'x', label: '1 字节比 4 KB 慢', tone: 'yellow' }],
    controls: [{ type: 'seg', key: 'pti', label: '页表隔离 PTI', choices: [[1, '开：0.20 微秒'], [0, '关：0.08 微秒']], reset: true }, { type: 'range', key: 'bw', label: '拷贝速度', min: 2, max: 20, step: 1, value: 10, fmt: x => x + ' GB/s', reset: true }],
    intro: '红色是花在过门上的时间，绿色是拷贝数据的时间。过门的单价取自 getpid 的一次实测，真实的 read 还要更贵一些。',
    init(s, v, api) {
      const c = v.pti ? 0.2e-6 : 0.08e-6, d = (s.d = { t: 0, done: 0, L: [] });
      SZ.forEach(([b, n], i) => {
        const y = 36 + i * 56, N = GB / b, fix = N * c, cp = GB / (v.bw * 1e9), T = fix + cp;
        s.text(112, y, '每次 ' + n, { size: 14, weight: 600, anchor: 'end' });
        CS.S('rect', { x: 124, y: y - 16, width: 540, height: 32, rx: 5, class: 'pn' }, s.back);
        const r = CS.S('rect', { x: 124, y: y - 16, width: 0, height: 32, rx: 4, class: 'bx' }, s.group(0, 0).tone('red').el), g = CS.S('rect', { x: 124, y: y - 16, width: 0, height: 32, rx: 4, class: 'bx' }, s.group(0, 0).tone('green').el);
        s.text(680, y - 9, human(T), { size: 14.5, weight: 700, anchor: 'start' }); s.text(680, y + 11, cnt(N) + '，过门占 ' + (fix / T * 100).toFixed(fix / T > 0.1 ? 0 : 1) + '%', { size: 12.5, anchor: 'start', cls: 'mut' });
        d.L.push({ T, sh: fix / T, r, g, y, ok: 0 });
      });
      api.stat('c', (c * 1e6).toFixed(2) + ' 微秒'); api.stat('x', Math.round(d.L[0].T / d.L[3].T) + ' 倍');
    },
    tick(s, dt, v, api) {
      const d = s.d; if (d.t > d.L[2].T * 1.15) return; // 第三条到终点就停表
      d.t += dt / 12; api.stat('t', d.t < 1 ? Math.round(d.t * 1000) + ' 毫秒' : d.t.toFixed(2) + ' 秒');
      d.L.forEach((l, i) => {
        const p = Math.min(1, d.t / l.T), w = 540 * p; l.r.setAttribute('width', w * l.sh); l.g.setAttribute('x', 124 + w * l.sh); l.g.setAttribute('width', w * (1 - l.sh));
        if (p >= 1 && !l.ok) { l.ok = 1; d.done++; s.check(644, l.y); }
      });
      const m = d.L[2].ok ? '每次读 1 字节的那条还要跑 **' + human(d.L[0].T - d.t) + '**。一次读 64 KB 之后，再加大就几乎不再变快了，因为==过门的钱已经摊薄到可以忽略==。' : d.L[3].ok ? '4 KB 往上的几条早已到终点。上面几条的时间几乎全是红色：==大部分力气花在了进出门上==。' : null;
      if (m && m !== d.m && (!d.lt || d.t - d.lt > 0.08)) { d.m = m; d.lt = d.t; api.log(m); }
    },
  });
})();
