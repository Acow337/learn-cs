(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'os-process', line: 'O', no: 2, freq: 3,
    name: '进程与线程：从出生到收尸', short: '进程与线程', en: 'Processes, fork & Context Switch', kw: 'PCB task_struct fork exec 写时复制 COW vfork posix_spawn clone 僵尸进程 孤儿进程 wait waitpid SIGCHLD subreaper init 上下文切换 PCID TLB D 状态 不可中断睡眠 cswch pidstat',
    sum: '一个进程怎么生出来、怎么轮换着跑、怎么死，死后又由谁来收尸。',
    lead: '「程序」是硬盘上的一个文件，「进程」是它跑起来的样子。这一站跟着一个进程走完一生：==怎么出生，怎么和别人轮流用 CPU，怎么死，死后谁来收尸==。',
    tldr: [
      '进程是**资源**的单位（地址空间、打开的文件），线程是**调度**的单位（寄存器、栈）。',
      '在 Linux 内核里两者都是 {task_struct}，差别只在 {clone} 时共享了多少东西。',
      '{fork} 不复制内存，只复制**页表**，可写的页都改成只读；谁先写，谁才去复制那一页，这叫**写时复制**。',
      '{exec} 不产生新进程，只是把当前进程的地址空间整个换掉，==PID 不变==。',
      '**僵尸**：子进程死了，父进程还没 {wait}。它只剩一条登记，==kill -9 对它没用==。',
      '**孤儿**：父进程先死，子进程被 PID 1 或最近的 subreaper 收养，没有危害。',
      '上下文切换直接成本约 1 到 2 微秒；间接成本是缓存和 TLB 变冷，往往更贵。',
      'D 状态（不可中断睡眠）多半在等磁盘或网络存储，普通信号叫不醒它。',
    ],
    body: String.raw`
## 进程是一本账，线程是一支笔

内核给每个执行流都建了一个 {task_struct}，也就是教科书里的 **PCB**（进程控制块）。里面记着这些：

| 类别 | 记了什么 |
|---|---|
| 身份 | PID、父进程是谁、属于哪个用户 |
| 状态 | 在跑、在睡、被暂停，还是已经退出 |
| 调度 | 用什么策略、优先级、已经跑了多久 |
| 现场 | 没轮到它时，寄存器的值存在哪里 |
| 资源 | 指向地址空间、文件描述符表、信号处理表的**指针** |

最后一行是关键：资源只存指针。创建线程时，==新的 task_struct 和原来那个指向同一份资源==；创建进程时，各自一份。所以 Linux 内核里没有专门的「线程」结构，线程就是和别人共享得比较多的 task。

| 同一进程的线程之间 | |
|---|---|
| **共享** | 地址空间（代码、堆、全局变量）、文件描述符表、信号处理方式、当前目录、用户身份 |
| **各自独有** | 寄存器和程序计数器、栈、线程 ID、信号屏蔽字、errno |

进程、线程、协程怎么选，见[线程与线程池](#threads)。

:::deep getpid 返回的不是内核里的 pid
内核给每个 task 一个唯一编号，也就是线程 ID。同一进程的线程还共用一个 {tgid}，等于主线程的编号。{getpid()} 返回的是 {tgid}，{gettid()} 返回的才是内核里的那个编号。所以 {top -H} 能看到同一个进程下的一排线程，各有各的号。
:::

## 进程的几种状态

点下面的按钮给它制造事件，看它在哪些状态之间跳。特别留意两种睡眠：分别在 S 和 D 里按一下 {kill -9}。

@demo os-states

| {ps} 里的字母 | 含义 | 常见场景 |
|---|---|---|
| R | 正在运行，或在队列里等 CPU | 计算 |
| S | 可中断睡眠 | 等网络数据、等锁、{sleep} |
| D | **不可中断**睡眠 | 等磁盘、等 NFS |
| T / t | 被暂停 / 被调试器停住 | Ctrl+Z、gdb 断点 |
| Z | 僵尸 | 已退出，父进程还没收尸 |
| I | 空闲的内核线程 | 不计入负载 |

教科书分「就绪」和「运行」两种状态，Linux 把它们合成了一个 R。

:::warn D 状态为什么连 kill -9 都没反应
发信号只是在进程身上==登记一下==，要等它醒来、准备回用户态时才处理。而 D 状态约定了「不许被信号叫醒」，只能等它盼的那件事发生。内核后来加了一种折中的睡眠（{TASK_KILLABLE}）：不理会普通信号，但收到致命信号会醒，NFS 就用上了它。
:::

## fork 与写时复制

{fork} 之后，父子两个进程看到的内存一模一样，但物理内存==几乎没有复制==。看清楚哪一页在什么时候才真的多出一份。

@demo os-fork-cow

~~~c shell 执行一条命令，就是这三步
pid_t pid = fork();                   // 调用一次，返回两次
if (pid == 0) {                       // 子进程里返回 0
    execlp("ls", "ls", "-l", NULL);   // 换成 ls 的代码，成功了就不会再回来
    _exit(127);                       // 走到这里说明 exec 失败了
}
int status;
waitpid(pid, &status, 0);             // 父进程：等它结束，收尸
~~~

为什么拆成 {fork} 和 {exec} 两步？因为中间这段空隙非常有用：子进程可以先==重定向输入输出、降低权限、关掉不要的描述符==，再去执行新程序。shell 的 {ls > a.txt} 就是在这段空隙里做的手脚。

:::deep 内存很大的进程，fork 也会卡
fork 不复制数据，但要复制**页表**。数据占几十 GB 时，页表本身就有上百 MB，复制一次可能要几百毫秒，期间父进程停着。Redis 做[持久化](#redis-ha)时的延迟尖刺就是这么来的。{vfork} 和 {posix_spawn} 连页表都不复制，子进程先借用父进程的地址空间，只适合马上 {exec} 的场景。
:::

再来看一道高频小题：循环里 {fork}，最后一共有几个进程、打印几次？横轴是时间，每条横线是一个进程。

@demo os-fork-count

## 死后谁来收尸

进程一退出，内存、文件马上全部释放。但==退出码得留着给父进程看==，所以内核保留一条最小的登记，等父进程来取。

@demo os-zombie

:::case 容器里的僵尸越积越多
容器里的 PID 1 通常就是你的应用，它没有收养孤儿、替它们收尸的习惯，僵尸就会堆起来。用 {docker run --init}，或者把 {tini} 作为入口，让它来当这个 PID 1。更多见[部署与系统设计](#deploy)。
:::

## 上下文切换到底切了什么

看三种切换各要搬动什么。大部分步骤都一样，真正的差别在==页表和 TLB== 那两行。

@demo os-ctx

- **直接成本**：保存和恢复寄存器、换内核栈，必要时换页表。有人在 Linux 上实测，两个线程绑在同一个核上来回切换，每次约 1.2 到 1.5 微秒。
- **间接成本**：缓存、TLB、分支预测里装的都是上一位的东西，换人之后要重新热身。数据量大时，==这部分常常比直接成本高得多==。

{vmstat 1} 的 {cs} 一列是全机每秒的切换次数，{pidstat -w 1} 能分进程看，而且区分两种：

- {cswch/s} **自愿切换**：自己去等东西了。数值高，说明在等 I/O 或者等锁。
- {nvcswch/s} **非自愿切换**：时间片到了，或者来了更该跑的，被赶下来。数值高，说明 CPU 不够分。
`,
    myths: [
      { s: '子进程被 fork 出来的那一刻，父进程的全部内存会被复制一份。', v: false, w: '复制的是页表，不是数据。父子指向同一批物理页，可写的页都临时改成只读。之后谁写哪一页，才复制哪一页。' },
      { s: '用 kill -9 可以清除僵尸进程。', v: false, w: '僵尸已经死了，没有任何代码在跑，信号发过去没人处理。能让它消失的只有两件事：父进程调用 wait，或者父进程退出，由收养者来收。' },
      { s: 'fork 之后，父子进程对同一个已打开的文件，读写位置会互相影响。', v: true, w: '描述符表各有一份，但里面指向的是**同一个**打开文件对象，偏移量存在那个对象里。所以父进程读了 100 字节，子进程就从第 101 个字节接着读。' },
      { s: 'Linux 上切换线程在用户态就能完成，不用进内核。', v: false, w: 'Linux 的 pthread 是一对一的，每个线程都由内核调度，切换必须进内核。能在用户态切换的是协程，比如 Go 的 goroutine 和 Java 的虚拟线程。' },
    ],
    qa: [
      { lv: 3, q: '进程和线程有什么区别？', a: '- **定位**：进程是资源分配的单位，线程是 CPU 调度的单位\n- **资源**：进程有独立的地址空间；同一进程的线程共享地址空间和打开的文件，各自有栈和寄存器\n- **开销**：创建和切换线程更便宜，不用换地址空间\n- **通信**：线程直接读写共享内存，但要自己同步；进程之间要用 IPC\n- **健壮性**：一个线程段错误，整个进程都会被杀；进程之间互不连累', f: [
        { q: 'Linux 内核怎么区分进程和线程？', a: '内核里都是 task_struct，都由 clone 创建。带上 {CLONE_VM}、{CLONE_FILES}、{CLONE_SIGHAND}、{CLONE_THREAD} 等标志，共享地址空间、文件表、信号处理方式，并归入同一个线程组，就是线程；不共享，就是进程。fork 可以看成一个什么都不共享的 clone。' },
        { q: '一个线程访问了非法内存，为什么整个进程都没了？', a: 'SIGSEGV 的默认动作是终止整个进程，不是单个线程。而且线程共享地址空间，内存可能已经被写坏，让别的线程接着跑也不可靠。Java 能把空指针变成异常，是因为 JVM 自己接管了这个信号，确认是空指针引起的，就转成 NullPointerException。' },
        { q: '线程的栈有多大？开一万个线程会吃掉多少内存？', a: 'Linux 上 pthread 默认取 {ulimit -s} 的值，通常是 8 MB；Java 在 64 位 Linux 上默认 1 MB。这些都是**虚拟内存**，用到哪一页才分配哪一页，所以不会立刻吃掉几十 GB。真正的压力来自调度开销，以及每个线程实打实占用的内核栈（x86-64 上 16 KB）。' },
      ] },
      { lv: 3, q: 'fork 做了什么？什么是写时复制？', a: 'fork 创建一个几乎相同的子进程：新建 task_struct，复制页表和文件描述符表等。物理内存不复制，双方的页表指向同一批物理页，可写的页都改成只读。任何一方写某一页时触发缺页异常，内核复制这一页，再把它改成可写，这就是写时复制。\n\n返回值：父进程得到子进程的 PID，子进程得到 0。', f: [
        { q: 'fork 之后父子进程谁先运行？', a: '没有保证，由调度器决定，程序不能依赖这个顺序。需要先后关系，就用管道、信号量或 wait 来同步。' },
        { q: '多线程程序里调用 fork 有什么坑？', a: '子进程里只有**调用 fork 的那一个线程**，但内存是完整的一份，包括别的线程正拿着的锁。那些锁在子进程里再也没人释放，一碰就死锁。所以手册要求：fork 之后、exec 之前，只能调用异步信号安全的函数。' },
        { q: '父进程占了 20 GB 内存，fork 会慢在哪里？', a: '慢在复制页表。20 GB 按 4 KB 一页大约有 520 万个页表项，光页表就有 40 MB。之后父进程每写一页，还要多一次缺页和一次复制。换成大页，页表能小很多。副作用要看内核版本：5.8 之前，父进程在透明大页里改一个字节，就要整块复制 2 MB；从 5.8 起，内核会先把大页拆开，只复制要改的那 4 KB。' },
      ] },
      { lv: 3, q: '什么是僵尸进程？怎么处理？', a: '子进程退出后，内核保留它的 PID、退出码和资源统计，等父进程用 wait 来取。取之前它就是僵尸，状态为 Z。它的内存早已释放，但还占着一个 PID，堆多了会让系统创建不了新进程。\n\n处理：找到它的父进程（{ps -o ppid= -p PID}），修复父进程让它调用 wait；等不及就重启父进程，僵尸会被 init 收养并立刻清理。', f: [
        { q: '为什么不让子进程退出时直接消失？', a: '父进程可能需要知道它的退出码、用了多少 CPU，或者只是想确认它结束了。如果立刻消失，这些信息就没处取。而且 PID 一旦被别人复用，父进程再按这个号发信号，就可能误伤无辜。' },
        { q: '写代码时怎么避免产生僵尸？', a: '- 及时调用 wait 或 waitpid。常见做法是在 SIGCHLD 的处理函数里带 {WNOHANG} **循环**收，因为多个信号可能[合并成一个](#os-ipc)\n- 显式把 SIGCHLD 设为 {SIG_IGN}，子进程退出时内核直接清理\n- 连续 fork 两次，让中间那层立刻退出，孙子进程交给 init' },
        { q: '孤儿进程有危害吗？', a: '没有。父进程退出后，它被最近的 subreaper 祖先收养，没有就交给 PID 1，结束时由收养者收尸。传统的守护进程就是故意让自己变成孤儿，好脱离启动它的终端。' },
      ] },
      { lv: 3, q: '上下文切换保存了什么？为什么线程切换比进程切换快？', a: '保存的是 CPU 现场：通用寄存器、栈指针、程序计数器、浮点和向量寄存器等，再换到下一个任务的内核栈。\n\n跨进程还要==切换页表==，TLB 里的地址翻译大多用不上了，后面一段时间访问内存都会变慢。同一进程的线程共用一套页表，省掉了这一步。', f: [
        { q: '切换进程时，TLB 一定会被清空吗？', a: '不一定。x86 有 PCID，相当于给每条 TLB 记录贴上「属于哪个地址空间」的标签，切换时可以不清。Linux 在每个 CPU 上记住最近用过的几个地址空间（目前是 6 个），切回来时如果记录还有效就接着用。' },
        { q: '切换到内核线程要换页表吗？', a: '不用。内核线程没有自己的用户地址空间，直接借用上一个进程的页表，反正内核那部分大家都一样，这叫懒惰 TLB。如果接下来又切回原来的进程，就完全省掉了换页表。' },
        { q: '怎么判断上下文切换是不是太多？', a: '没有绝对标准，和自己平时的基线比。{vmstat 1} 看总量，{pidstat -w -t 1} 定位到线程。自愿切换猛涨，去查锁竞争和零碎的 I/O；非自愿切换猛涨，去看是不是线程数远多于核数。' },
      ] },
      { lv: 2, q: 'Linux 进程有哪些状态？', a: '- R：运行或就绪\n- S：可中断睡眠，等的东西到了或来了信号就醒\n- D：不可中断睡眠，信号叫不醒，多在等磁盘\n- T：被信号暂停；t：被调试器停住\n- Z：僵尸，已退出还没被收尸\n- I：空闲的内核线程', f: [
        { q: '遇到杀不掉的 D 状态进程怎么办？', a: '先看它卡在内核哪个函数：{ps -o pid,stat,wchan:32,cmd} 或 {cat /proc/PID/stack}。多半指向磁盘故障或失联的 NFS 服务器，修好存储它自己就会醒；修不好，只能重启机器。默认情况下，睡够 120 秒还没动静，内核日志里会有 hung task 的警告。' },
        { q: '大量 D 状态对系统有什么影响？', a: '它们不消耗 CPU，但 Linux 的负载==把 D 状态也算进去==，所以会看到负载很高、CPU 却很闲。怎么分辨见 [Linux 排查实战](#os-debug)。' },
      ] },
      { lv: 1, q: 'PID 为 0、1、2 的进程分别是什么？', a: '- **0**：空闲任务，每个 CPU 各有一个，没活干时就运行它\n- **1**：init，第一个用户态进程，现在多数发行版用 systemd，负责启动服务、收养孤儿\n- **2**：kthreadd，其他内核线程都由它创建', f: [
        { q: '用 ps 看，1 号和 2 号的父进程都是 0，为什么？', a: '它们是开机时由 0 号任务亲手创建的：==先创建 1 号，好让它拿到这个编号==，再创建 2 号。然后 0 号自己进入空闲循环。它不算普通进程，在 {ps} 里看不到。' },
      ] },
    ],
    refs: [['man 2 fork', 'https://man7.org/linux/man-pages/man2/fork.2.html'], ['man 2 wait（僵尸进程的定义）', 'https://man7.org/linux/man-pages/man2/wait.2.html'], ['man 7 pthreads（线程共享什么）', 'https://man7.org/linux/man-pages/man7/pthreads.7.html'], ['内核文档：Active MM 与懒惰 TLB', 'https://docs.kernel.org/mm/active_mm.html'], ['实测线程切换开销（Eli Bendersky）', 'https://eli.thegreenplace.net/2018/measuring-context-switching-and-memory-overheads-for-linux-threads/']],
  });

  /* ---------- 状态机 ---------- */
  const SP = { ready: [262, 82], run: [520, 82], S: [392, 250], D: [648, 250], T: [130, 250], Z: [770, 82], gone: [838, 250] };
  const SN = { ready: ['就绪', 'R · 等 CPU'], run: ['运行', 'R · 占着 CPU'], S: ['可中断睡眠', 'S'], D: ['不可中断睡眠', 'D'], T: ['暂停', 'T'], Z: ['僵尸', 'Z · 只剩登记'], gone: ['消失', '登记已销毁'] };
  const ev = (k) => (s, v, api) => {
    const d = s.d, c = d.at, go = (to, m) => { d.at = to; s.n[c].tone(); s.n[to].tone(to === 'run' ? 'green' : to === 'Z' ? 'red' : 'yellow'); s.n.tok.to({ x: SP[to][0], y: SP[to][1] - 44 }, 420); api.stat('st', { ready: 'R', run: 'R', gone: '–' }[to] || to); if (m) api.log(m); };
    const no = m => { s.n.tok.shake(); api.log(m); };
    const die = m => { d.pend = 0; go('Z', m); };
    if (c === 'gone') return no('它已经彻底消失了。点右上角的重置，再生一个。');
    if (k === 'pick') return c === 'ready' ? go('run', '调度器选中了它，从就绪变成运行。在 {ps} 里这两种都显示为 **R**。') : no('只有就绪队列里的任务才会被选中。');
    if (k === 'tick') return c === 'run' ? go('ready', '时间片用完，被换下来，回到队列里重新排队。这是一次==非自愿切换==。') : no('它现在没在占用 CPU。');
    if (k === 'net') return c === 'run' ? go('S', '{read} 一个还没有数据的 socket，主动让出 CPU。这是一次==自愿切换==。睡在 S 里，信号能叫醒它。') : no('没在运行，就发不起系统调用。');
    if (k === 'disk') return c === 'run' ? go('D', '等磁盘把数据送上来。内核不希望它在这个节骨眼上被打断，所以用不可中断的睡眠。') : no('没在运行，就发不起系统调用。');
    if (k === 'come') {
      if (c !== 'S' && c !== 'D') return no('它没有在等东西。');
      if (d.pend) return die('磁盘读完，它终于醒了。准备返回用户态时发现身上挂着 SIGKILL，==这时才死==。');
      return go('ready', '等的东西到了，回到**就绪**，而不是直接运行：还得排队等 CPU。');
    }
    if (k === 'stop') {
      if (c === 'T') return go('ready', '收到 SIGCONT，继续。{fg} 和 {bg} 命令发的就是它。');
      if (c === 'D') return no('D 状态不理会信号，要等醒来才处理。');
      if (c === 'Z') return no('僵尸已经死了，信号对它没有意义。');
      return go('T', '收到暂停信号，停在原地，内存都还在。Ctrl+Z 发的就是这类信号。');
    }
    if (k === 'kill') {
      if (c === 'Z') return no('它已经死了，不能再死一次。==僵尸只能由父进程来收==。');
      if (c === 'D') { d.pend = 1; return no('没有反应。信号已经登记，但 D 状态不会被信号叫醒。点「等的东西到了」，看它什么时候才死。'); }
      return die('SIGKILL 生效，进程退出，内存和文件全部释放，只留一条登记，变成**僵尸**。');
    }
    if (k === 'wait') return c === 'Z' ? go('gone', '父进程取走退出码，登记销毁，PID 可以给别人用了。') : no('它还活着。父进程调用 {wait} 会一直等到它退出。');
  };
  CS.demo('os-states', {
    type: 'sim', title: '给它制造事件，看状态怎么跳', size: [940, 330], quiet: true,
    stats: [{ key: 'st', label: 'ps 里显示的状态', tone: 'yellow', value: 'R' }],
    controls: [
      { type: 'button', label: '被调度器选中', act: ev('pick') }, { type: 'button', label: '时间片用完', act: ev('tick') }, { type: 'button', label: '等网络数据', act: ev('net') }, { type: 'button', label: '读磁盘', act: ev('disk') },
      { type: 'button', label: '等的东西到了', tone: 'green', act: ev('come') }, { type: 'button', label: '暂停 / 继续', act: ev('stop') }, { type: 'button', label: 'kill -9', tone: 'red', act: ev('kill') }, { type: 'button', label: '父进程 wait', tone: 'blue', act: ev('wait') },
    ],
    intro: '刚被 fork 出来，正在就绪队列里等 CPU。先点「被调度器选中」。',
    init(s, v, api) {
      const A = (a, b, label, o = {}) => s.arrow(a, b, Object.assign({ ms: 0, tone: 'gray', pad: 0, label, size: 12.5 }, o));
      for (const k in SP) s.n[k] = s.box(SP[k][0], SP[k][1], 136, 54, { label: SN[k][0], sub: SN[k][1], subMono: false });
      A([330, 72], [450, 72], '选中'); A([450, 94], [330, 94], '时间片用完', { ly: 26 });
      A([496, 110], [420, 221], '等网络', { lx: 32, ly: 14 }); A([372, 221], [286, 110], '数据到了', { lx: 38, ly: 0 });
      A([556, 110], [630, 221], '读磁盘', { lx: 34, ly: 0 }); s.path('M648 278V306H252V122', { tone: 'gray', lw: 2 }); A([252, 124], [252, 111], ''); s.text(450, 306, '磁盘读完', { size: 12.5, weight: 600, cls: 'halo' });
      A([588, 82], [700, 82], 'exit / kill'); A([786, 110], [824, 221], 'wait', { lx: 26, ly: 6 });
      A([214, 110], [150, 221], 'Ctrl+Z', { lx: -34, ly: 0 }); A([176, 221], [236, 110], 'fg', { lx: 12, ly: 30 });
      s.n.tok = s.packet(SP.ready[0], SP.ready[1] - 44, '进程', { tone: 'blue' });
      s.d.at = 'ready'; s.d.pend = 0; s.n.ready.tone('yellow'); api.stat('st', 'R');
    },
  });

  /* ---------- fork 与写时复制 ---------- */
  const PG = [['代码', '只读'], ['数据', '可写'], ['堆', '可写'], ['栈', '可写']];
  const FY = i => 92 + i * 60;
  const drawTable = (s, side, name, tone) => {
    const x = side === 'p' ? 20 : 680, g = s.panel(x, 16, 240, 306, name, { tone });
    s.n[side + 'g'] = g;
    s.d[side] = PG.map(([n, r], i) => s.box(x + 120, FY(i), 208, 46, { label: n, sub: r, tone, subMono: false }));
  };
  const wire = (s, side, i, f, tone) => { const k = side + i; if (s.d.w[k]) s.d.w[k].remove(); const y = FY(i), fy = s.d.fr[f].y; s.d.w[k] = side === 'p' ? s.line(246, y, 388, fy, { tone, lw: 2.2 }) : s.line(694, y, 552, fy, { tone, lw: 2.2 }); };
  const frame = (s, i, name, cnt, tone) => { s.d.fr[i] = s.box(470, i < 4 ? FY(i) : 92 + i * 60, 160, 46, { label: 'P' + (i + 1) + ' ' + name, sub: '引用 ' + cnt, tone: tone || 'gray', subMono: false }); return s.d.fr[i]; };
  const cowFork = { t: 'fork：只复制页表', d: '子进程得到一张一模一样的页表，指向==同一批物理页==。原本可写的页，在两边都被改成**只读**，并标记为写时复制。', async run(s) {
    drawTable(s, 'c', '子进程的页表', 'orange'); if (!s.instant) { s.n.cg.set({ o: 0 }); s.n.cg.show(400); s.d.c.forEach(b => b.pop(320)); await s.wait(380); }
    for (let i = 0; i < 4; i++) { wire(s, 'c', i, i, 'orange'); s.d.fr[i].sub('引用 2'); if (i) { s.d.p[i].sub('只读 · 写时复制').tone('yellow'); s.d.c[i].sub('只读 · 写时复制').tone('yellow'); } await s.wait(160); }
  } };
  CS.demo('os-fork-cow', {
    title: 'fork 之后，物理内存什么时候才真的多一份', size: [940, 400],
    options: [{ key: 'm', label: '之后', choices: [['w', '子进程写了一页'], ['e', '子进程马上 exec']] }],
    intro: '中间是物理内存，「引用」表示有几张页表指着它。左边是父进程的页表，一开始只有它。',
    setup(s) { s.d.w = {}; s.d.fr = {}; s.text(470, 34, '物理内存', { size: 14, weight: 700 }); drawTable(s, 'p', '父进程的页表', 'blue'); PG.forEach(([n], i) => { frame(s, i, n, 1); wire(s, 'p', i, i, 'blue'); }); },
    steps: o => [
      { t: 'fork 之前', d: '父进程有四页，代码只读，其余可写。每个物理页都只有它一个人用。', async run(s) { if (!s.instant) await Promise.all(s.d.p.map(b => b.pulse())); } },
      cowFork,
      ...(o.m === 'w' ? [
        { t: '大家都只读，相安无事', d: '读同一个物理页没有任何问题。代码页本来就是只读的，会==一直共享到底==，所以同一个程序开很多份，代码只占一份内存。', async run(s) { if (!s.instant) await Promise.all([s.d.fr[0].pulse(2), s.d.p[0].pulse(2), s.d.c[0].pulse(2)]); } },
        { t: '子进程要写「堆」这一页', d: '页表上写着只读，硬件不让写，触发**缺页异常**。内核一查：这页本来就该可写，只是被标了写时复制。', async run(s) { s.d.c[2].tone('red'); s.n.x = s.cross(664, FY(2) - 2); if (!s.instant) await s.d.c[2].shake(); } },
        { t: '内核复制这一页，只改子进程的页表', d: '新分配 P5，把内容拷过去，子进程的页表改指 P5，恢复可写，然后==重做刚才那条写指令==。P3 的引用降回 1。其他页依然共享。', async run(s) { s.n.x.remove(); const f = frame(s, 4, '堆（副本）', 1, 'orange'); if (!s.instant) await f.pop(); await s.fly(s.d.fr[2], f, { label: '拷贝 4 KB', tone: 'yellow', ms: 600, arc: -60 }); wire(s, 'c', 2, 4, 'orange'); s.d.c[2].sub('可写').tone('orange'); s.d.fr[2].sub('引用 1'); } },
        { t: '父进程后来也写了「堆」', d: '同样触发缺页。但这次内核发现 P3 只剩它一个人在用，==不必再复制==，直接改回可写就行。', async run(s) { s.d.p[2].tone('red'); await s.wait(420); s.d.p[2].sub('可写').tone('blue'); if (!s.instant) await s.d.fr[2].pulse(); } },
      ] : [
        { t: 'exec：把整个地址空间扔掉', d: '子进程要去运行另一个程序，刚拿到手的页表一页都没用上。物理页的引用全部降回 1。如果 fork 时真的复制了内存，==这会儿就全白费了==。', async run(s) { for (let i = 0; i < 4; i++) { s.d.w['c' + i].remove(); delete s.d.w['c' + i]; s.d.c[i].dim(0.3); s.d.fr[i].sub('引用 1'); await s.wait(120); } } },
        { t: '换上新程序', d: '按新程序的格式重建地址空间，从它的入口开始执行。==PID 不变，打开的文件也留着==（除非标记了 {O_CLOEXEC}），所以重定向才能传给新程序。', async run(s) { s.n.cg.label('子进程的页表（已换成 ls）'); ['ls 的代码', 'ls 的数据', '新的堆', '新的栈'].forEach((n, i) => { s.d.c[i].label(n).sub(i ? '可写' : '只读').tone('green').show(200); }); const f = frame(s, 4, 'ls 的代码', 1, 'green'); if (!s.instant) await f.pop(); wire(s, 'c', 0, 4, 'green'); } },
        { t: '父进程恢复正常', d: '父进程下次写这些页时，内核发现已经没人共享，直接改回可写。整件事的主要花费就是==复制了一次页表==。', async run(s) { for (let i = 1; i < 4; i++) { s.d.p[i].sub('可写').tone('blue'); await s.wait(140); } } },
      ]),
    ],
  });

  /* ---------- 循环里 fork ---------- */
  CS.demo('os-fork-count', {
    type: 'widget', title: '循环里 fork，最后有几个进程',
    intro: '竖线是一次 fork，圆点是一次 {printf}。不带换行时内容先留在用户态缓冲区，==fork 会把缓冲区一起复制==，所以打印次数对不上直觉。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), code = el('div.code', { style: { margin: '0 0 14px' } }), box = el('div', { style: { overflowX: 'auto' } }), out = el('div.w-grid', { style: { marginTop: '14px' } });
      root.append(bar, code, box, out);
      const draw = () => {
        const n = v.n, trick = v.c === 'x', nl = v.p === 'nl', src = trick ? 'fork() && fork() || fork();\nprintf("x\\n");' : 'for (int i = 0; i < ' + n + '; i++) {\n    fork();' + (v.p === 'no' ? '' : '\n    printf("x' + (nl ? '\\n' : '') + '");') + '\n}';
        code.innerHTML = CS.md('~~~c\n' + src + '\n~~~');
        /* 每个进程一行：row 行号，t 出生时刻 */
        let P = [{ row: 0, t: 0 }], F = [], cols;
        if (trick) { P = [{ row: 0, t: 0, n: '父进程' }, { row: 3, t: 1, n: 'C1：第一个 fork 得到 0' }, { row: 1, t: 2, n: 'C2：第二个 fork 得到 0' }, { row: 2, t: 3, n: 'C3：C2 执行第三个 fork' }, { row: 4, t: 3, n: 'C4：C1 执行第三个 fork' }]; F = [[0, 3, 1], [0, 1, 2], [1, 2, 3], [3, 4, 3]]; cols = 3; }
        else { cols = n; for (let r = 1; r <= n; r++) P.slice().forEach(p => { const row = p.row + 2 ** (n - r); P.push({ row, t: r }); F.push([p.row, row, r]); }); }
        const H = P.length, rh = H > 8 ? 20 : 28, W = 880, X = t => 90 + t * (trick ? 150 : 520 / cols), h = 26 + H * rh, Y = r => 20 + r * rh;
        const svg = CS.S('svg', { viewBox: '0 0 ' + W + ' ' + h, style: 'display:block;width:100%;min-width:620px;height:auto;font-family:var(--sans)' });
        P.forEach(p => { const g = CS.S('g', { class: 't-' + (p.row ? 'orange' : 'blue') }, svg); CS.S('line', { x1: X(p.t), x2: 690, y1: Y(p.row), y2: Y(p.row), stroke: 'var(--e)', 'stroke-width': 3, 'stroke-linecap': 'round' }, g); if (trick) { const t = CS.S('text', { x: 700, y: Y(p.row) + 5, 'font-size': 13, fill: 'var(--x)' }, g); t.textContent = p.n; } });
        F.forEach(([a, b, t]) => { CS.S('line', { x1: X(t), x2: X(t), y1: Y(a), y2: Y(b), stroke: 'var(--ink3)', 'stroke-width': 1.6, 'stroke-dasharray': '3 3' }, svg); });
        const lab = CS.S('text', { x: 78, y: Y(0) + 5, 'font-size': 13, 'text-anchor': 'end', fill: 'var(--ink2)' }, svg); lab.textContent = '父进程';
        if (!trick && v.p !== 'no') P.forEach(p => { for (let r = Math.max(1, p.t); r <= n; r++) CS.S('circle', { cx: X(r) + 26, cy: Y(p.row), r: 5, fill: nl ? 'var(--ok)' : 'var(--bg)', stroke: 'var(--ok)', 'stroke-width': 2 }, svg); });
        if (!trick && v.p !== 'no') P.forEach(p => { const t = CS.S('text', { x: 702, y: Y(p.row) + 5, 'font-size': 12.5, fill: 'var(--ink2)' }, svg); t.textContent = nl ? '自己打印 ' + (n - Math.max(1, p.t) + 1) + ' 次' : '退出时吐出 ' + n + ' 个 x'; });
        box.textContent = ''; box.append(svg);
        const pr = trick ? 5 : v.p === 'no' ? 0 : nl ? 2 ** (n + 1) - 2 : n * 2 ** n;
        out.textContent = '';
        [['进程总数（含父进程）', H + (trick ? '' : '　= 2 的 ' + n + ' 次方')], ['屏幕上一共几个 x', pr ? pr + (trick ? '' : nl ? '　= 2 + 4 + … + ' + 2 ** n : '　= ' + n + ' × ' + 2 ** n) : '没有打印'], ['为什么', trick ? '&& 和 || 会短路：返回 0 的那个跳过 && 右边' : v.p === 'no' ? '每一轮进程数翻倍' : nl ? '带换行，输出到终端时立刻写出' : '没换行，x 攒在缓冲区里，被子进程继承']].forEach(([a, b]) => out.append(el('div.w-cell', el('span', a), el('b', { style: { fontFamily: 'var(--sans)' } }, b))));
      };
      controls(bar, [{ type: 'seg', key: 'c', label: '代码', choices: [['f', '循环 fork'], ['x', '&& 和 || 混用']] }, { type: 'range', key: 'n', label: '循环次数', min: 1, max: 4, value: 3 }, { type: 'seg', key: 'p', label: '循环里打印', choices: [['no', '不打印'], ['nl', '带换行'], ['raw', '不带换行']], value: 'raw' }], v, draw);
      draw();
    },
  });

  /* ---------- 僵尸与孤儿 ---------- */
  const zbase = s => {
    s.n.pa = s.host(180, 92, 'gear', { label: '父进程', sub: 'PID 100', tone: 'blue' });
    s.n.ch = s.host(470, 92, 'gear', { label: '子进程', sub: 'PID 101', tone: 'orange' });
    s.n.in = s.host(760, 92, 'shield', { label: 'init', sub: 'PID 1', tone: 'purple' });
    s.d.T = s.table(120, 214, { title: '内核的进程表', cols: [{ w: 90, t: 'PID' }, { w: 90, t: 'PPID' }, { w: 130, t: '状态' }, { w: 130, t: '占用内存' }, { w: 260, t: '备注', mono: false }], rows: [['100', '1', 'S', '80 MB', '父进程'], ['101', '100', 'R', '50 MB', '子进程，正在干活']], rh: 34, size: 13.5 });
    s.n.lk = s.line(208, 92, 442, 92, { tone: 'gray', dash: true });
  };
  CS.demo('os-zombie', {
    title: '谁先死，决定了是僵尸还是孤儿', size: [940, 352],
    options: [{ key: 'm', label: '谁先退出', choices: [['z', '子进程先退出：僵尸'], ['o', '父进程先退出：孤儿']] }],
    intro: '上面是三个进程，下面是内核的进程表。注意看状态和内存两列。',
    setup: zbase,
    steps: o => (o.m === 'z' ? [
      { t: '父子都在正常运行', d: '子进程在干活，父进程在忙自己的事。', async run(s) { if (!s.instant) await Promise.all([s.n.pa.pulse(), s.n.ch.pulse()]); } },
      { t: '子进程退出，变成僵尸', d: '内存、文件当场全部释放，但 PID、退出码和资源统计还留着，状态变成 **Z**。内核给父进程发一个 SIGCHLD。', async run(s) { s.n.ch.tone('gray').dim(0.55); const r = s.d.T.rows[1]; r.put(2, 'Z').put(3, '0').put(4, '退出码 3，等人来取').tone('red'); await s.fly(s.n.ch, s.n.pa, { label: 'SIGCHLD', tone: 'yellow', ms: 800 }); } },
      { t: '父进程没理会', d: '父进程的代码里没写 {wait}，这条登记就一直留着。一两个没关系，==成千上万个就会把 PID 用光==，再也创建不出新进程。', async run(s) { if (!s.instant) await s.d.T.rows[1].shake(); s.n.q = s.chip(180, 26, '没调用 wait', { tone: 'red' }); } },
      { t: '试试 kill -9 101', d: '没有用。它==已经死了==，没有任何代码可以执行，信号送过去也没人处理。', async run(s) { await s.fly([470, 20], [470, 62], { label: 'SIGKILL', tone: 'red', ms: 420 }); s.n.x = s.cross(520, 50); if (!s.instant) await s.d.T.rows[1].shake(); } },
      { t: '正确做法：父进程调用 wait', d: '父进程拿到退出码 3，内核销毁登记，PID 101 可以给别人用了。', async run(s) { s.n.x.remove(); s.n.q.label('wait()').tone('green'); await s.fly(s.n.ch, s.n.pa, { label: '退出码 3', tone: 'green', ms: 800 }); s.n.ch.dim(0.12); s.n.lk.dim(0.15); s.d.T.del(s.d.T.rows[1]); } },
      { t: '父进程改不了怎么办', d: '那就让父进程退出。它名下的僵尸会被 PID 1 收养，==init 会马上替它们 wait==。所以重启父进程，僵尸就都没了。', async run(s) { const r = s.d.T.add(['101', '100', 'Z', '0', '还是没人收的那个僵尸'], { tone: 'red' }); s.n.ch.dim(0.55); s.n.q.label('程序没法改').tone('red'); await s.wait(700); s.n.pa.tone('gray').dim(0.2); s.n.q.label('重启 / 杀掉它'); s.d.T.del(s.d.T.rows[0]); s.n.l2 = s.line(498, 92, 732, 92, { tone: 'purple', lw: 2.4 }); r.put(1, '1').put(4, '改由 init 负责').tone('yellow'); await s.wait(500); await s.fly(s.n.ch, s.n.in, { label: '退出码 3', tone: 'green', ms: 700 }); s.n.ch.dim(0.12); s.n.l2.dim(0.15); s.d.T.del(r); } },
    ] : [
      { t: '父子都在正常运行', d: '子进程的 PPID 是 100。', async run(s) { if (!s.instant) await Promise.all([s.n.pa.pulse(), s.n.ch.pulse()]); } },
      { t: '父进程先退出了', d: '子进程还在跑，但它的 PPID 指向的进程已经不在了。', async run(s) { s.n.pa.tone('gray').dim(0.25); s.n.lk.dim(0.1); s.d.T.rows[0].put(2, 'Z').put(3, '0').put(4, '由它自己的父进程收尸').tone('red'); await s.wait(500); s.d.T.del(s.d.T.rows[0]); } },
      { t: '内核给它找一个新家长', d: '先沿着祖先往上找声明过「我愿意收养」的进程（{PR_SET_CHILD_SUBREAPER}），找不到就交给 PID 1。于是 PPID 变成了 1。', async run(s) { const r = s.d.T.rows.find(x => x.vals[0] === '101'); r.put(1, '1').put(4, '被 init 收养').tone('yellow'); s.n.l2 = s.line(498, 92, 732, 92, { tone: 'purple', lw: 2.4 }); if (!s.instant) await s.n.in.pulse(2); } },
      { t: '它照常运行，照常结束', d: '孤儿==没有任何危害==。它结束时由 init 收尸。{nohup} 启动的后台任务、传统的守护进程，走的都是这条路。', async run(s) { const r = s.d.T.rows.find(x => x.vals[0] === '101'); r.put(2, 'Z').put(3, '0').tone('red'); await s.fly(s.n.ch, s.n.in, { label: '退出码 0', tone: 'green', ms: 700 }); s.n.ch.dim(0.2); s.d.T.del(r); } },
    ]),
  });

  /* ---------- 上下文切换 ---------- */
  const OWN = { a: ['blue', 'A'], b: ['orange', 'B'], k: ['purple', '核'] };
  CS.demo('os-ctx', {
    title: 'CPU 从 A 换到 B，哪些东西要搬', size: [940, 420],
    options: [{ key: 'm', label: '换成', choices: [['t', '同进程的线程'], ['p', '另一个进程'], ['k', '内核线程']] }],
    intro: '中间是一个 CPU 核。每个小格表示里面装的是谁的东西：蓝色属于 A，橙色属于 B，紫色属于内核。',
    setup(s, o) {
      const nb = { t: '线程 B', p: '进程 B', k: '内核线程 B' }[o.m];
      s.panel(20, 16, 216, 252, o.m === 't' ? '线程 A（进程 100）' : '进程 A', { tone: 'blue' }); s.panel(704, 16, 216, 252, o.m === 't' ? '线程 B（进程 100）' : nb, { tone: 'orange' });
      s.panel(262, 16, 416, 388, 'CPU 核');
      s.n.sa = s.box(128, 96, 180, 60, { label: 'A 的现场', sub: '还在 CPU 里', dash: true, subMono: false }); s.n.sb = s.box(812, 96, 180, 60, { label: 'B 的现场', sub: '存在它的内核栈上', tone: 'orange', subMono: false });
      s.n.ma = s.box(128, 214, 180, 60, { label: o.m === 't' ? '共用的页表' : 'A 的页表', sub: '进程 100 的地址空间', tone: 'blue', subMono: false });
      s.n.mb = s.box(812, 214, 180, 60, o.m === 't' ? { label: '共用的页表', sub: '和 A 是同一份', tone: 'blue', subMono: false } : o.m === 'k' ? { label: '没有页表', sub: '不需要用户空间', dash: true, subMono: false } : { label: 'B 的页表', sub: '进程 200 的地址空间', tone: 'orange', subMono: false });
      [['寄存器', 74], ['栈指针', 134], ['CR3 页表', 194], ['TLB', 268], ['L1 / L2 缓存', 342]].forEach(([t, y]) => s.text(276, y, t, { size: 13.5, weight: 600, anchor: 'start' }));
      s.n.reg = s.box(520, 74, 280, 40, { label: 'A 的寄存器', tone: 'blue', size: 14 }); s.n.rsp = s.box(520, 134, 280, 40, { label: 'A 的栈', tone: 'blue', size: 14 }); s.n.cr3 = s.box(520, 194, 280, 40, { label: o.m === 't' ? '进程 100 的页表' : 'A 的页表', tone: 'blue', size: 14 });
      const row = y => s.cells(384, y - 18, Array(8).fill('A'), { w: 31, h: 36, gap: 3.4, tone: 'blue', size: 13 });
      s.d.tlb = row(268); s.d.l1 = row(342); [6, 7].forEach(i => { s.d.tlb[i].label('核').tone('purple'); });
      s.n.note = s.text(470, 385, '', { size: 13, cls: 'mut' });
    },
    steps: o => {
      const own = (c, k) => c.label(OWN[k][1]).tone(OWN[k][0]);
      return [
        { t: 'A 正在运行', d: '寄存器、TLB、缓存里装的都是 A 的东西，热乎着，跑得飞快。', async run(s) { if (!s.instant) await s.n.reg.pulse(); } },
        { t: '进内核，决定换人', d: '可能是 A 去等 I/O，也可能是时间片到了。先从用户态[进入内核](#os-syscall)，再由调度器选出下一个：B。', async run(s) { s.n.note.label('正在执行：调度器 schedule()'); s.n.rsp.label('A 的内核栈').tone('purple'); if (!s.instant) await s.n.rsp.pulse(); } },
        o.m === 't' ? { t: '页表：同一个进程，不用换', d: '内核一看，B 和 A 指向同一个地址空间，直接跳过。==TLB 里的翻译全部继续有效==，这就是线程切换便宜的地方。', async run(s) { s.n.cr3.tone('green'); s.n.ok = s.check(642, 194); if (!s.instant) await Promise.all(s.d.tlb.map(c => c.pulse())); } }
          : o.m === 'p' ? { t: '页表：换成 B 的', d: '把 B 的页表地址写进 {CR3}。TLB 里 A 的翻译对 B 毫无用处。有 PCID 的 CPU 会给记录贴上标签，==不必清空==，切回 A 时说不定还能用；没有 PCID 就只能全部作废。', async run(s) { s.n.cr3.tone('red'); if (!s.instant) await s.n.cr3.shake(); await s.fly(s.n.mb, s.n.cr3, { label: 'B 的页表地址', tone: 'orange', ms: 700 }); s.n.cr3.label('B 的页表').tone('orange'); s.d.tlb.forEach((c, i) => i < 6 && c.tone('gray').dim(0.45)); } }
            : { t: '页表：借用 A 的', d: '内核线程只访问内核空间，而内核那部分在每个进程的页表里都一样。所以==干脆不换==，借 A 的用着，这叫懒惰 TLB。', async run(s) { s.n.cr3.label('A 的页表（借用）').tone('green'); s.n.ok = s.check(642, 194); if (!s.instant) await s.n.cr3.pulse(); } },
        { t: '存下 A 的现场，装上 B 的', d: '把寄存器压进 A 的内核栈，记住栈顶位置；然后==把栈指针换成 B 的==，从 B 的内核栈里弹出它上次存的寄存器。栈一换，执行流就已经是 B 了。', async run(s) { await s.fly(s.n.reg, s.n.sa, { label: 'A 的寄存器', tone: 'blue', ms: 650 }); s.n.sa.sub('存在它的内核栈上').tone('blue').cls('dash', false); s.n.sa.rect.classList.remove('dash'); s.n.rsp.label('B 的内核栈').tone('purple'); await s.fly(s.n.sb, s.n.reg, { label: 'B 的寄存器', tone: 'orange', ms: 650 }); s.n.reg.label('B 的寄存器').tone('orange'); s.n.sb.sub('已装进 CPU').tone('gray'); } },
        { t: o.m === 'k' ? 'B 开始在内核里干活' : 'B 开始运行，但一开始是冷的', d: o.m === 't' ? '缓存里的共享数据还能接着用，只有 B 自己的那部分要重新加载。直接成本约 1 到 2 微秒。' : o.m === 'p' ? 'TLB 和缓存都要重新热身，==前面一小段会明显变慢==。{vmstat} 只告诉你切了多少次，不会告诉你这部分代价，所以常常被忽略。' : '干完活如果切回 A，页表从头到尾没动过，A 的 TLB 记录也还在，代价最小。', async run(s) { s.n.note.label('正在执行：B'); s.n.rsp.label(o.m === 'k' ? 'B 的内核栈' : 'B 的栈').tone(o.m === 'k' ? 'purple' : 'orange'); const nT = { t: 1, p: 6, k: 0 }[o.m], nL = { t: 4, p: 7, k: 2 }[o.m]; for (let i = 0; i < 8; i++) { if (i < nT) { s.d.tlb[i].show(120); own(s.d.tlb[i], 'b'); } if (i < nL) own(s.d.l1[i], 'b'); await s.wait(130); } } },
      ];
    },
  });
})();
