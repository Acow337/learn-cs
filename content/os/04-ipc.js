(() => {
  const CS = window.CS;
  const dash = (n, on) => (n.rect.classList.toggle('dash', on), n);

  CS.chapter({
    id: 'os-ipc', line: 'O', no: 4, freq: 2,
    name: '进程间通信：隔着墙怎么说话', short: '进程间通信', en: 'Inter-Process Communication', kw: '管道 pipe 命名管道 FIFO 信号 signal SIGTERM SIGKILL SIGPIPE SIGCHLD 共享内存 shm mmap 消息队列 信号量 Unix 域套接字 socketpair SCM_RIGHTS 传递文件描述符 PIPE_BUF 优雅停机 异步信号安全',
    sum: '进程之间互相看不见内存。想说话有五条路：管道、信号、共享内存、消息队列、Unix 域套接字。',
    lead: '进程之间有一堵墙：我的地址在你那里毫无意义。这堵墙保证了安全，也带来一个问题，==想合作的时候怎么把话递过去？== 答案只有两类：请内核帮忙传，或者请内核在墙上开一扇共用的窗。',
    tldr: [
      '管道：内核里的一段缓冲区，**单向字节流**，默认 64 KB。写满了写端睡，读空了读端睡。',
      '写端全关，读到的是「结束」；读端全关，写的人会收到 **SIGPIPE**，默认直接被杀。',
      '共享内存最快：两边映射到==同一块物理内存==，不用拷贝，也不用系统调用。代价是同步全靠自己。',
      '消息队列保留消息边界，POSIX 版还能按优先级取。',
      '信号是==通知，不是数据==。同一种标准信号还没处理时再来几次，只算一次。',
      '{SIGTERM} 可以被接住、做清理；{SIGKILL} 和 {SIGSTOP} 谁都接不住。',
      'Unix 域套接字：双向、支持多个客户端，还能==把打开的文件描述符传给别的进程==，热升级就靠它。',
      '选型：父子间简单传数据用管道；同机服务用 Unix 套接字；大块数据才上共享内存；要跨机器就用 TCP。',
    ],
    body: String.raw`
## 五条路，先看全貌

| 方式 | 数据怎么走 | 有边界吗 | 典型用途 |
|---|---|---|---|
| 管道、命名管道 | 进内核，再出内核 | 没有，是字节流 | Shell 里的竖线、父子进程 |
| 共享内存 | 直接读写同一块内存 | 自己约定 | 大块数据，如 PostgreSQL 的共享缓冲区 |
| 消息队列 | 进内核，再出内核 | 有，一条是一条 | 小消息、任务分发 |
| 信号 | 只有一个编号，带不了多少数据 | 不适用 | 通知：该停了、孩子退出了 |
| Unix 域套接字 | 进内核，再出内核 | 两种都有 | 同机服务，如 MySQL、Docker 的本地连接 |

选一种方式，看同一句话从 A 到 B 要被搬几次。

@demo os-ipc-copy

信号量常和它们列在一起，但它传的不是数据，而是「现在能不能进」，放到[同步与互斥](#os-sync)那一站讲。

## 管道：最老，也最常用

{pipe()} 会给你两个文件描述符：一头只能写，一头只能读，中间是内核里的一段环形缓冲区，默认 16 页，也就是 64 KB。它自带节奏控制：

@demo os-pipe

Shell 里的 {ls | wc -l}，拆开看就是这几步：

~~~c 竖线背后发生的事（省略了出错检查）
int p[2];
pipe(p);                       // p[0] 读，p[1] 写

if (fork() == 0) {             // 左边的 ls
    dup2(p[1], 1);             // 让标准输出指向管道
    close(p[0]); close(p[1]);  // 原来的两个号码都关掉
    execlp("ls", "ls", NULL);  // 换成 ls，描述符保留
}
if (fork() == 0) {             // 右边的 wc
    dup2(p[0], 0);             // 让标准输入指向管道
    close(p[0]); close(p[1]);
    execlp("wc", "wc", "-l", NULL);
}
close(p[0]); close(p[1]);      // 父进程自己也要关！
wait(NULL); wait(NULL);
~~~

:::key 为什么多余的那一端一定要关
读端要等到==所有写端都关闭==才会读到「结束」。父进程要是忘了关自己手里的写端，{wc} 就永远等不到头，整条命令卡住。这是管道编程最常见的错误。
:::

匿名管道靠 fork 继承描述符，一般只用于有亲缘关系的进程。两个不相干的进程可以用**命名管道**：先 {mkfifo} 建一个带路径的入口，双方各自打开它。数据仍然在内核里流动，不会写到磁盘上。

## 共享内存：最快，也最容易出错

两边各自调用 {shm_open} 和 {mmap}，内核让两张页表指向==同一块物理内存==。从此读写就是普通的内存访问，不再经过内核。

:::warn 快的代价：没有人替你把关
A 写到一半，B 就能读到，看到的是半新半旧的数据。CPU 和编译器还可能打乱写入的顺序，「先写数据、再置标志位」在另一个进程眼里未必是这个次序。所以共享内存一定要配上同步手段：放在共享区里、设置成进程间共享的互斥锁，或者带正确内存序的原子变量。
:::

## 信号：内核拍一下你的肩膀

信号是唯一的**异步**方式：不管你在做什么，它都可能插进来。内核在进程的记录里标上「有信号待处理」，==等它下次要返回用户态时==，先绕道去跑处理函数，跑完再回到原来的地方。

@demo os-signal

| 信号 | 编号 | 谁会发 | 默认动作 | 能接住吗 |
|---|---|---|---|---|
| {SIGINT} | 2 | Ctrl-C | 终止 | 能 |
| {SIGKILL} | 9 | {kill -9}、内存不足时的内核 | 终止 | ==不能== |
| {SIGSEGV} | 11 | 访问了非法内存 | 终止并转储 | 能，但很难善后 |
| {SIGPIPE} | 13 | 往没人读的管道里写 | 终止 | 能 |
| {SIGTERM} | 15 | {kill} 默认、容器停止 | 终止 | 能，优雅停机就靠它 |
| {SIGCHLD} | 17 | 子进程退出 | 忽略 | 能 |
| {SIGSTOP} | 19 | {kill -STOP} | 暂停 | ==不能== |

:::warn 处理函数里别写 printf 和 malloc
信号可能正好在 {malloc} 拿着锁的时候插进来，处理函数里再调一次 {malloc}，就自己把自己锁死了。处理函数里只能调用「异步信号安全」的函数，比如 {write}、{_exit}。稳妥的写法是只改一个标志位，回到主循环再处理；或者干脆用 {signalfd}，把信号变成一个可以交给 epoll 的描述符。
:::

## Unix 域套接字：本机通信的万能选手

接口和 TCP 一样，也是 {socket}、{bind}、{listen}、{accept}，只是地址换成了一个文件路径。因为不出本机，它不走 TCP/IP 协议栈，没有分段、确认、重传和拥塞控制。Redis 官方文档的说法是，吞吐量可以比走本机回环的 TCP 高出约 50%；不过一次打包发送很多命令时，差距会缩小。

它还有两样 TCP 做不到的本事：能查出==对面是哪个进程、哪个用户==；能把一个==打开的文件描述符==递给对方。后者正是很多代理软件不断连接就能升级的关键：

@demo os-fdpass

:::case 本机连数据库报错 can't connect through socket
MySQL 客户端在主机名是 {localhost} 时，默认走的是 Unix 套接字文件，不是 TCP。报错说找不到套接字文件，往往是服务没起来，或者两边配置的文件路径不一致。把主机名换成 {127.0.0.1} 就会改走 TCP，可以用来判断问题出在哪一层。
:::
`,
    myths: [
      { s: '共享内存里，A 写完之后 B 马上就能安全地读，因为它们看的是同一块内存。', v: false, w: '同一块内存只保证看的是同一份，不保证看的时机。没有同步，B 可能读到写了一半的内容，也可能先看到标志位、后看到数据。必须配上锁或原子变量。' },
      { s: '多个进程同时往一个管道写，只要每次不超过 4096 字节，内容就不会互相穿插。', v: true, w: 'POSIX 保证不超过 {PIPE_BUF} 的写入是原子的，Linux 上这个值是 4096。超过之后就可能和别人的内容交错。' },
      { s: 'kill 命令就是用来杀死进程的。', v: false, w: '它做的是**发信号**。{kill -0} 用来探测进程还在不在，{kill -STOP} 让它暂停，{kill -HUP} 常被约定为重新加载配置。默认发的 SIGTERM 也只是「请你退出」，进程可以选择不理。' },
      { s: '收到了三次 SIGCHLD，说明正好有三个子进程退出。', v: false, w: '标准信号不排队，处理期间又退出几个，也只会再通知一次。所以处理函数里要循环调用 {waitpid}，直到没有可收的为止，否则会留下僵尸进程。' },
    ],
    qa: [
      { lv: 3, q: '进程间通信有哪些方式？各自适合什么场景？', a: '- **管道**：单向字节流，适合父子进程、命令拼接\n- **命名管道**：有路径，不相干的进程也能用\n- **消息队列**：有消息边界，适合小消息\n- **共享内存**：最快，适合大块数据，但要自己同步\n- **信号量**：不传数据，用来协调先后\n- **信号**：异步通知，几乎不带数据\n- **套接字**：最通用。Unix 域的只能同机，TCP 可以跨机器', f: [
        { q: '哪种最快？为什么？', a: '共享内存。管道和套接字要把数据从发送方拷进内核，再拷给接收方，还各要一次系统调用。共享内存映射好之后，双方直接读写同一块物理页，不拷贝也不进内核。' },
        { q: '既然共享内存最快，为什么平时很少直接用？', a: '同步要自己做，写错了很难查；一方崩溃时可能留下写了一半的数据或没释放的锁；没有「数据来了」的通知，要另外配信号量或 eventfd；而且只能同机。多数场景里通信开销根本不是瓶颈，用套接字更省心，以后拆到两台机器也不用改接口。' },
        { q: '你做项目的话会怎么选？', a: '先看是否同机。跨机器只能用网络。同机且数据量不大，用 Unix 域套接字或本机 HTTP、RPC，开发和排查都方便。只有测出拷贝确实是瓶颈，比如视频帧、大批量列式数据，才把数据放共享内存，用套接字传「数据在哪、多长」。' },
      ] },
      { lv: 3, q: '管道是怎么实现的？写满了会怎样？', a: '管道是内核里的一个环形缓冲区，默认 16 页共 64 KB，对外表现为两个文件描述符。写满时写端睡眠，等读端取走一些再唤醒；读空时读端睡眠，等有数据再唤醒。这种「满了就等」天然形成反压，让快的一方迁就慢的一方。', f: [
        { q: '执行 cat 大文件 | head -1，cat 会把整个文件读完吗？', a: '不会。head 拿到第一行就退出，管道的读端随之关闭。cat 再往里写，内核就给它发 SIGPIPE，默认动作是终止。所以 cat 会提前结束，它的退出码是 141，也就是 128 + 13。' },
        { q: '网络服务为什么要忽略 SIGPIPE？', a: '套接字也一样：对方已经关闭并回了 RST，再写就会触发 SIGPIPE，一个客户端断线就能让整个服务退出。忽略之后，写操作改为返回 {EPIPE} 错误，由程序自己处理。Java、Go 的运行时已经替你处理了网络连接上的这个问题，C 程序要自己来。' },
        { q: '匿名管道能双向通信吗？', a: 'Linux 上的管道是单向的。要双向就建两条，注意两边不能同时写满对方又都不读，否则会死锁。更简单的办法是 {socketpair}，一对就是双向的。' },
      ] },
      { lv: 3, q: 'kill 和 kill -9 有什么区别？', a: '{kill} 默认发 SIGTERM，进程可以注册处理函数，停止接新请求、处理完手上的、刷盘、关连接，再自己退出。{kill -9} 发 SIGKILL，不能捕获、不能屏蔽、不能忽略，==进程没有任何机会做清理==。所以应该先 SIGTERM，等一段时间还不退，再 SIGKILL。容器平台停止服务就是这个流程，默认的等待时间 Docker 是 10 秒，Kubernetes 是 30 秒。', f: [
        { q: '被 kill -9 之后，它打开的文件、内存、锁会泄漏吗？', a: '内核资源不会：文件描述符、内存、文件锁、网络连接都由内核统一回收。泄漏的是**业务上的状态**：没写完的文件、临时文件、分布式锁、注册中心里的登记，还有共享内存里没解开的锁。' },
        { q: '为什么有的进程 kill -9 也杀不掉？', a: '两种情况。一是==僵尸进程==，它已经死了，只等父进程收尸，应该去处理父进程。二是==不可中断睡眠==（状态 D），正在等磁盘或网络存储，信号要等它醒来才会处理，根子在底下的设备。' },
        { q: '优雅停机具体要做哪些事？', a: '收到 SIGTERM 后：先从注册中心或负载均衡摘掉自己，停止接收新请求；给在途请求一段时间跑完；停止消费消息、提交进度；把缓冲区刷出去；关闭连接池；最后退出。全程要有总时限，比平台的强杀时间短一些。' },
      ] },
      { lv: 2, q: '信号会丢吗？处理函数里有什么限制？', a: '标准信号会「合并」：同一种信号处于待处理状态时，内核只记一个标记，再来多少次都只算一次。编号 34 以上的实时信号会排队，按顺序逐个送达。\n\n处理函数可能打断任何代码，所以只能调用异步信号安全的函数，不能用 {malloc}、{printf} 或加锁。常见做法是只设标志位，或者用 {signalfd} 转成普通的读事件。', f: [
        { q: '信号是在什么时刻被处理的？', a: '内核先记下来，等进程==从内核态返回用户态==之前检查。有待处理的信号，就在用户栈上保存现场、改成先跑处理函数；函数结束后再通过一次专门的系统调用恢复现场，回到被打断的地方。' },
        { q: '多线程程序里，信号发给谁？', a: '用 {kill} 发给进程的信号，会交给任意一个没有屏蔽它的线程。常见做法是所有线程都屏蔽，专门留一个线程用 {sigwait} 等着处理。由某条指令触发的信号，比如段错误，则一定送给出错的那个线程。' },
      ] },
      { lv: 2, q: '使用共享内存要注意什么？', a: '- **同步**：互斥锁或信号量要放在共享区里，并设置为进程间共享\n- **不能存指针**：两边映射的地址可能不同，要存相对偏移\n- **生命周期**：共享内存对象不会随进程退出消失，要记得 {shm_unlink}\n- **崩溃处理**：持锁的一方可能突然死掉', f: [
        { q: '拿着锁的进程崩溃了怎么办？', a: '普通互斥锁会永远锁着，别人全部卡死。应该用 robust 属性的互斥锁：持有者死了，下一个加锁的人会拿到锁，同时得到 {EOWNERDEAD}，由它检查并修复数据，再标记为一致。用 {fcntl} 之类的文件锁也可以，进程退出时内核会自动释放。' },
      ] },
      { lv: 2, q: 'Unix 域套接字和走 127.0.0.1 的 TCP 有什么区别？', a: '两者接口相同，都是双向。Unix 域套接字用文件路径做地址，可以用文件权限控制谁能连；数据不经过 TCP/IP 协议栈，开销更小；还能传递文件描述符和对方的进程、用户身份。TCP 的好处是以后要拆到另一台机器时不用改代码，抓包排查也方便。', f: [
        { q: '传递文件描述符，传的是那个数字吗？', a: '不是。传的是内核里==那个打开的文件==的引用，效果相当于跨进程的 dup。接收方得到的是自己描述符表里的一个新号码，数字通常和原来的不同，但指向同一个对象。' },
        { q: '不断开连接就能升级程序，原理是什么？', a: '新进程启动后，通过 Unix 套接字从旧进程那里拿到**正在监听的套接字**，直接开始 accept。旧进程停止接收新连接，把手上的老连接处理完再退出。监听端口从头到尾没有关过，所以客户端感觉不到。Envoy 的热重启、HAProxy 的无缝重载都用了这个办法。' },
      ] },
    ],
    refs: [['man 7 pipe（容量、原子写、SIGPIPE）', 'https://man7.org/linux/man-pages/man7/pipe.7.html'], ['man 7 signal（信号列表与排队规则）', 'https://man7.org/linux/man-pages/man7/signal.7.html'], ['man 7 signal-safety（处理函数里能调用什么）', 'https://man7.org/linux/man-pages/man7/signal-safety.7.html'], ['man 7 unix（Unix 域套接字、传递描述符）', 'https://man7.org/linux/man-pages/man7/unix.7.html'], ['Envoy 文档：热重启', 'https://www.envoyproxy.io/docs/envoy/latest/intro/arch_overview/operations/hot_restart']],
  });

  /* ---------- 四种方式搬几次 ---------- */
  const scene = s => {
    s.panel(16, 14, 300, 176, '进程 A（用户空间）', { tone: 'blue' }); s.panel(624, 14, 300, 176, '进程 B（用户空间）', { tone: 'orange' });
    s.panel(16, 222, 908, 122, '内核', { tone: 'purple' }); s.line(470, 22, 470, 210, { tone: 'red', dash: true, lw: 2.4 }); s.n.wall = s.text(470, 196, '地址空间隔离', { size: 13, tone: 'red', weight: 600, cls: 'halo' });
    s.n.a = s.box(166, 106, 200, 56, { label: 'A 的内存', sub: '「余额 = 100」', tone: 'blue' }); s.n.b = s.box(774, 106, 200, 56, { label: 'B 的内存', sub: '（空）', tone: 'gray', dash: true });
    s.n.c = s.text(470, 372, '', { size: 15, weight: 700 }); s.d.copy = 0; s.d.sys = 0;
  };
  const cnt = (s, c, y) => { s.d.copy += c; s.d.sys += y; s.n.c.label('拷贝 ' + s.d.copy + ' 次　·　系统调用 ' + s.d.sys + ' 次'); if (!s.instant) s.n.c.pop(); };
  const wall = { t: '先承认这堵墙', d: 'A 手里的地址，到了 B 那里要么无效，要么指向完全不同的东西，这是[虚拟内存](#os-vm)故意做的。==想过去，只能找内核。==', async run(s) { await s.fly([266, 106], [450, 106], { label: '直接访问？', tone: 'red', lost: true, ms: 700 }); s.n.x = s.cross(470, 106); if (!s.instant) await s.n.wall.pop(); } };
  CS.demo('os-ipc-copy', {
    title: '同一句话，四种走法', size: [940, 392],
    options: [{ key: 'k', label: '方式', value: 'pipe', choices: [['pipe', '管道'], ['shm', '共享内存'], ['mq', '消息队列'], ['uds', 'Unix 域套接字']] }],
    setup: scene,
    steps: o => [wall, ...({
      pipe: [
        { t: 'A 写：从用户空间拷进内核', d: 'A 调用 {write()}，CPU 把数据从 A 的内存拷到内核的管道缓冲区。', async run(s) { s.n.x.hide(); s.n.k = s.box(470, 284, 240, 56, { label: '管道缓冲区', sub: '64 KB，先进先出', tone: 'purple' }); await s.fly([166, 136], [380, 284], { label: '第 1 次拷贝', tone: 'blue', ms: 900 }); s.n.k.sub('「余额 = 100」'); cnt(s, 1, 1); } },
        { t: 'B 读：再从内核拷出来', d: 'B 调用 {read()}，数据又拷到 B 的内存里。总共 **2 次拷贝、2 次系统调用**。', async run(s) { await s.fly([560, 284], [774, 136], { label: '第 2 次拷贝', tone: 'orange', ms: 900 }); s.n.b.sub('「余额 = 100」').tone('orange'); s.n.k.sub('（取走就没了）'); cnt(s, 1, 1); } },
        { t: '字节流：没有句子的概念', d: 'A 分两次写了「你好」「世界」，B 一次就可能全读到。==边界要自己约定==，比如用换行，或者先发长度。这和 [TCP 粘包](#tcp-reliable)是同一回事。', async run(s) { await s.fly([166, 136], [400, 284], { label: '你好', tone: 'blue', ms: 480 }); await s.fly([166, 136], [440, 284], { label: '世界', tone: 'blue', ms: 480 }); s.n.k.sub('你好世界'); await s.fly([560, 284], [774, 136], { label: '你好世界', tone: 'orange', ms: 700 }); s.n.b.sub('「你好世界」'); s.n.k.sub('（空）'); cnt(s, 3, 3); } },
      ],
      shm: [
        { t: '请内核开一扇共用的窗', d: '两边都 {mmap} 同一个共享内存对象，内核让两张页表指向==同一块物理内存==。', async run(s) { s.n.x.hide(); s.n.k = s.box(470, 284, 240, 56, { label: '同一块物理内存', sub: '（空）', tone: 'green' }); s.n.a.sub('映射到共享页').tone('green'); dash(s.n.b.sub('映射到共享页').tone('green'), false); await Promise.all([s.arrow(s.n.a, [348, 276], { tone: 'green', ms: 500, dash: true }), s.arrow(s.n.b, [592, 276], { tone: 'green', ms: 500, dash: true })]); cnt(s, 0, 4); s.n.t = s.text(470, 324, '建立映射要几次系统调用，之后就不用了', { size: 13, cls: 'mut' }); } },
        { t: 'A 直接写，内核完全不知情', d: '就是一条普通的内存写指令。==没有拷贝进内核，也没有系统调用。==', async run(s) { s.n.t.hide(); await s.fly([166, 136], [390, 284], { label: '写内存', tone: 'blue', ms: 600 }); s.n.k.sub('「余额 = 1」').tone('yellow'); if (!s.instant) await s.n.k.pulse(2); } },
        { t: '没有同步，就会读到半句话', d: 'A 才写到一半，B 就来读了，拿到的是「余额 = 1」。==没有人告诉 B 现在能不能读。==', async run(s) { await s.fly([550, 284], [774, 136], { label: '读到「余额 = 1」', tone: 'red', ms: 800 }); s.n.b.sub('以为只剩 1 块！').tone('red'); if (!s.instant) await s.n.b.shake(); } },
        { t: '配上信号量或锁', d: 'A 写完再「放行」，B 等到放行才读。信号量没有竞争时也不用进内核，所以依然很快。', async run(s) { s.n.m = s.box(470, 106, 150, 50, { label: '信号量', sub: '0：还不能读', tone: 'yellow' }); s.n.b.sub('等放行').tone('gray'); await s.fly([166, 136], [390, 284], { label: '写完', tone: 'blue', ms: 500 }); s.n.k.sub('「余额 = 100」').tone('green'); await s.fly([266, 106], [395, 106], { label: '放行', tone: 'green', ms: 420 }); s.n.m.sub('1：可以读了').tone('green'); await s.fly([550, 284], [774, 136], { label: '余额 = 100', tone: 'green', ms: 700 }); s.n.b.sub('「余额 = 100」').tone('green'); } },
      ],
      mq: [
        { t: 'A 发出三条消息', d: '每条都是一个整体，还可以带优先级。', async run(s) { s.n.x.hide(); s.d.q = []; s.n.a.sub('三条消息'); for (const [i, m] of [['日志', 1], ['告警', 9], ['日志', 1]].entries()) { await s.fly([166, 136], [340 + i * 130, 284], { label: m[0], tone: m[1] > 5 ? 'red' : 'blue', ms: 420 }); s.d.q.push(s.box(340 + i * 130, 284, 116, 50, { label: m[0], sub: '优先级 ' + m[1], tone: m[1] > 5 ? 'red' : 'blue' })); } cnt(s, 3, 3); } },
        { t: '内核按优先级排好', d: 'POSIX 消息队列会让==优先级高的排前面==，同级的先来先到。', async run(s) { const q = s.d.q; await Promise.all([q[1].to({ x: 340 }, 500), q[0].to({ x: 470 }, 500)]); s.n.t = s.text(300, 326, '↑ 先取这一条', { size: 13, tone: 'red', weight: 600, anchor: 'start' }); } },
        { t: 'B 一次取走完整的一条', d: '不会多，也不会少。边界是内核替你保管的，这是它比管道省心的地方。同样是**一进一出，两次拷贝**。', async run(s) { s.n.t.hide(); s.d.q[1].hide(); await s.fly([340, 284], [774, 136], { label: '告警', tone: 'red', ms: 900 }); dash(s.n.b.sub('「告警」').tone('orange'), false); cnt(s, 1, 1); } },
        { t: '容量不大', d: '默认一个队列最多放 ==10 条==，每条最多 8 KB。它适合传小而重要的消息，不适合传大块数据。', async run(s) { s.n.t2 = s.text(470, 328, '默认上限：10 条 × 8192 字节', { size: 14, weight: 700, tone: 'purple' }); if (!s.instant) await s.n.t2.pop(); } },
      ],
      uds: [
        { t: '像网络编程一样连上', d: 'B 监听一个文件路径，A 去连接它。连接是**双向**的，可以同时有很多个客户端。', async run(s) { s.n.x.hide(); s.n.k = s.box(400, 284, 210, 56, { label: 'B 的接收队列', sub: '（空）', tone: 'orange' }); s.n.k2 = s.box(640, 284, 210, 56, { label: 'A 的接收队列', sub: '（空）', tone: 'blue' }); s.n.t = s.text(150, 290, '/run/app.sock', { size: 14, mono: true, weight: 600 }); await s.arrow(s.n.a, s.n.b, { label: 'connect', tone: 'blue', ms: 600, ly: -10 }); } },
        { t: '请求过去', d: '拷进内核，直接挂到对方的接收队列；对方再读出来。中间==没有 TCP/IP 协议栈==。', async run(s) { await s.fly([166, 136], [380, 284], { label: '请求', tone: 'blue', ms: 700 }); s.n.k.sub('请求'); cnt(s, 1, 1); await s.fly([420, 284], [774, 136], { label: '请求', tone: 'blue', ms: 700 }); s.n.k.sub('（空）'); dash(s.n.b.sub('收到请求').tone('orange'), false); cnt(s, 1, 1); } },
        { t: '响应回来', d: '同一条连接就能回话。换成管道，得建两条。', async run(s) { await s.fly([774, 136], [660, 284], { label: '响应', tone: 'orange', ms: 600 }); s.n.k2.sub('响应'); await s.fly([620, 284], [166, 136], { label: '响应', tone: 'orange', ms: 800 }); s.n.k2.sub('（空）'); s.n.a.sub('收到响应'); cnt(s, 2, 2); } },
        { t: '还能验明正身', d: 'B 可以问内核：对面是谁？内核给出对方的进程号和用户号，==对方伪造不了==。数据库的本地免密登录就用到了它。', async run(s) { await s.fly([774, 136], [840, 250], { label: '对面是谁？', tone: 'orange', ms: 500 }); s.n.p = s.box(838, 284, 150, 50, { label: 'pid 4127', sub: 'uid 1000', tone: 'green', mono: true }); if (!s.instant) await s.n.p.pulse(2); } },
      ],
    })[o.k]],
  });

  /* ---------- 管道的反压 ---------- */
  CS.demo('os-pipe', {
    type: 'sim', title: '管道自带刹车', size: [940, 270],
    stats: [{ key: 'q', label: '管道里积了', tone: 'purple' }, { key: 'w', label: '写端', tone: 'blue' }, { key: 'r', label: '读端', tone: 'orange' }, { key: 'n', label: '读端一共拿到', tone: 'green' }],
    controls: [{ type: 'range', key: 'vw', label: '写的速度', min: 0, max: 60, step: 5, value: 40, fmt: x => x + ' KB/s' }, { type: 'range', key: 'vr', label: '读的速度', min: 0, max: 60, step: 5, value: 20, fmt: x => x + ' KB/s' }, { type: 'button', label: '关掉读端', tone: 'red', act: s => { s.d.rc = true; } }, { type: 'button', label: '关掉写端', tone: 'yellow', act: s => { s.d.wc = true; } }, { type: 'button', label: '重新来过', act: (s, v, api) => api.reset() }],
    init(s) {
      const d = (s.d = { q: 0, got: 0, rc: false, wc: false, dead: false, eof: false, acc: 0 });
      s.n.w = s.host(84, 118, 'gear', { label: '写端', sub: '', tone: 'blue', k: 1.1 }); s.n.r = s.host(856, 118, 'gear', { label: '读端', sub: '', tone: 'orange', k: 1.1 });
      CS.S('rect', { x: 166, y: 78, width: 608, height: 80, rx: 40, class: 'pn' }, s.back); s.text(470, 56, '管道缓冲区：16 页，每页 4 KB', { size: 14, weight: 600 });
      d.c = Array.from({ length: 16 }, (_, i) => { const x = 192 + i * 35; CS.S('rect', { x, y: 94, width: 30, height: 48, rx: 4, style: 'fill:var(--bg3)' }, s.back); return CS.S('rect', { x, y: 94, width: 30, height: 48, rx: 4, style: 'fill:var(--e)' }, s.group(0, 0).tone('purple').el); });
      s.n.m = s.text(470, 200, '', { size: 15, weight: 700 }); s.n.pt = s.text(188, 176, '← 从这头进', { size: 12.5, anchor: 'start', cls: 'mut' }); s.text(752, 176, '从这头出 →', { size: 12.5, anchor: 'end', cls: 'mut' });
    },
    tick(s, dt, v, api) {
      const d = s.d; let ws = '在写', rs = '在读';
      const full = d.q >= 63.99;
      if (d.wc) ws = '已关闭'; else if (d.dead) ws = '被 SIGPIPE 终止'; else if (d.rc && v.vw) { d.dead = true; } else if (v.vw === 0) ws = '没在写'; else { d.q = Math.min(64, d.q + v.vw * dt); if (full && v.vw > v.vr) ws = '睡眠，等空位'; }
      if (d.rc) rs = '已关闭'; else if (d.eof) rs = '读到结束，退出'; else if (v.vr) { const t = Math.min(d.q, v.vr * dt); d.q -= t; d.got += t; if (d.q <= 0.01) { if (d.wc || d.dead) { d.eof = true; } else if (v.vw < v.vr) rs = '睡眠，等数据'; } } else rs = '没在读';
      const lv = d.q / 4; d.c.forEach((r, i) => { const k = 15 - i, f = Math.max(0, Math.min(1, lv - k)); r.setAttribute('width', 30 * f); r.setAttribute('x', 192 + i * 35 + 30 * (1 - f)); });
      const bad = d.dead, slW = ws.startsWith('睡'), slR = rs.startsWith('睡');
      s.n.w.sub(ws).tone(bad ? 'red' : d.wc ? 'gray' : slW ? 'yellow' : 'blue'); s.n.r.sub(rs).tone(d.rc || d.eof ? 'gray' : slR ? 'yellow' : 'orange');
      const m = bad ? ['写端：往没人读的管道里写，收到 SIGPIPE', 'red'] : d.eof ? ['读端：管道空了、写端也全关了，read 返回 0', 'green'] : d.wc ? ['写端已关，管道里剩下的还能读完', 'yellow'] : slW ? ['满了：写端睡觉，速度被压到和读端一样', 'yellow'] : slR ? ['空了：读端睡觉，等写端来货', 'yellow'] : ['', 'gray'];
      s.n.m.label(m[0]).tone(m[1]);
      api.stat('q', Math.round(d.q) + ' / 64 KB'); api.stat('w', ws); api.stat('r', rs); api.stat('n', d.got.toFixed(0) + ' KB');
      const g = bad ? '读端没了，数据永远没人要，内核干脆让写端停下。{cat 大文件 | head -1} 能立刻结束，靠的就是这个。' : d.eof ? '写端==全部==关闭后，读端把剩下的读完，才会得到「结束」。只要还有一个写端开着，它就会一直等。' : slW ? '写得比读得快，64 KB 很快填满。之后写端==被内核按住==，不需要任何额外的流量控制。这就是**反压**。' : slR ? '读得比写得快，读端大部分时间在睡觉，==不会空转烧 CPU==。' : '拖一拖两边的速度，让管道写满或者读空。再试试关掉其中一头。';
      if (g !== d.g) { d.g = g; api.log(g); }
    },
  });

  /* ---------- 标准信号会合并，实时信号会排队 ---------- */
  CS.demo('os-signal', {
    type: 'sim', title: '同样发这么多次，谁会漏', size: [940, 372],
    stats: [{ key: 'a', label: '标准信号：发出 → 处理', tone: 'blue' }, { key: 'l', label: '被合并掉', tone: 'red' }, { key: 'b', label: '实时信号：发出 → 处理', tone: 'purple' }, { key: 'q', label: '实时信号排队', tone: 'yellow' }],
    controls: [{ type: 'range', key: 'v', label: '每秒各发几次', min: 0, max: 6, step: 0.5, value: 1.5 }, { type: 'toggle', key: 'mask', label: '屏蔽信号', value: false }, { type: 'button', label: '连发 5 个', tone: 'yellow', act: s => { s.d.burst = (s.d.burst || 0) + 5; } }],
    intro: '两个一样的进程，收到同样多的信号。处理一次要 0.35 秒，处理期间同一种信号会被暂时屏蔽。',
    init(s) {
      const d = (s.d = { t: 0, acc: 0, L: [] });
      [['SIGUSR1', '标准信号：只有一个标记位', 'blue', 96], ['SIGRTMIN', '实时信号：一条队列', 'purple', 268]].forEach(([n, t, c, y], i) => {
        s.panel(16, y - 78, 908, 156, t, { tone: c });
        const L = { c, y, rt: i === 1, q: 0, sent: 0, done: 0, busy: 0, strip: [] };
        s.host(84, y + 6, 'user', { label: '发送方', tone: c, k: 0.8 });
        s.text(380, y - 36, '内核的记录', { size: 13, cls: 'mut' });
        L.cell = Array.from({ length: i ? 10 : 1 }, (_, k) => s.box(i ? 262 + k * 27 : 380, y, i ? 24 : 64, 40, { label: i ? '' : '0', tone: 'gray', mono: true, size: 18, r: 4 }));
        L.more = s.text(380, y + 36, '', { size: 13, cls: 'mut' });
        s.text(560, y - 32, '进程正在执行', { size: 13, anchor: 'start', cls: 'mut' }); CS.S('rect', { x: 560, y: y - 18, width: 348, height: 58, rx: 6, class: 'pn' }, s.back);
        L.g = s.group(0, 0); L.st = s.text(734, y + 56, '', { size: 13.5, weight: 700 }); d.L.push(L);
      });
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; d.acc += v.v * dt;
      const send = () => d.L.forEach(L => { L.sent++; s.fly([112, L.y + 4], [L.rt ? 262 : 340, L.y], { label: '', tone: L.c, ms: 260, size: 9 }).then(() => {}); if (L.rt) L.q++; else L.q = 1; });
      while (d.acc >= 1) { d.acc--; send(); }
      if (d.burst) { d.bt = (d.bt || 0) + dt; if (d.bt > 0.09) { d.bt = 0; d.burst--; send(); } }
      d.L.forEach(L => {
        if (L.busy > 0) { L.busy -= dt; if (L.busy <= 0) L.done++; }
        if (L.busy <= 0 && L.q > 0 && !v.mask) { L.q--; L.busy = 0.35; }
        const k = L.busy > 0 ? 1 : 0, l = L.strip[L.strip.length - 1]; if (l && l.k === k) l.e = d.t; else L.strip.push({ k, s: d.t - dt, e: d.t });
        while (L.strip.length && L.strip[0].e < d.t - 6) L.strip.shift();
        L.g.el.textContent = ''; L.strip.forEach(q => { const a = Math.max(q.s, d.t - 6); CS.S('rect', { x: 560 + (a - d.t + 6) * 58, y: L.y + (q.k ? -14 : 14), width: Math.max(1, (q.e - a) * 58), height: 22, rx: 3, style: 'fill:var(--e)' }, CS.S('g', { class: 't-' + (q.k ? 'yellow' : 'gray') }, L.g.el)); });
        L.st.label(k ? '处理函数（插队）' : '主程序').tone(k ? 'yellow' : 'gray');
        if (L.rt) { L.cell.forEach((c, i) => c.tone(i < L.q ? 'purple' : 'gray')); L.more.label(L.q > 10 ? '后面还有 ' + (L.q - 10) + ' 个' : L.q ? '' : '（空）'); } else { L.cell[0].label(String(L.q)).tone(L.q ? 'blue' : 'gray'); L.more.label(L.q ? '有待处理的' : '没有'); }
      });
      const [A, B] = d.L, pend = A.q + (A.busy > 0 ? 1 : 0), lost = Math.max(0, A.sent - A.done - pend);
      api.stat('a', A.sent + ' → ' + A.done); api.stat('b', B.sent + ' → ' + B.done); api.stat('l', lost + ' 个'); api.stat('q', B.q + ' 个');
      const g = v.mask ? '屏蔽不是丢弃：信号先记在内核里，解除屏蔽再送达。但标准信号==不管来几次都只记一个 1==。' : lost > 0 ? '上面的进程漏掉了' + (lost > 3 ? '好几个' : ' ' + lost + ' 个') + '：标记位本来就是 1，再来还是 1。所以处理 {SIGCHLD} 时要==循环收尸==，不能一次只收一个。' : '现在来得不快，两边都没有漏。把频率调高，或者先打开「屏蔽信号」再连发几个。';
      if (g !== d.g) { d.g = g; api.log(g); }
    },
  });

  /* ---------- 传递文件描述符 ---------- */
  CS.demo('os-fdpass', {
    title: '不断连接的升级：把监听套接字递过去', size: [940, 420],
    setup(s) {
      s.panel(16, 14, 330, 172, '旧版本进程（pid 900）', { tone: 'blue' }); s.panel(594, 14, 330, 172, '新版本进程（pid 977）', { tone: 'orange' });
      s.panel(16, 214, 908, 112, '内核', { tone: 'purple' });
      s.n.ls = s.box(330, 270, 250, 60, { label: '监听套接字 :443', sub: '引用数 1', tone: 'green' }); s.n.cs = s.box(150, 270, 90, 60, { label: '老连接', sub: '×2', tone: 'gray' });
      s.n.f3 = s.box(230, 76, 180, 38, { label: 'fd 3 → 监听', tone: 'green', mono: true, size: 14 }); s.n.f7 = s.box(110, 132, 150, 38, { label: 'fd 7、8 → 连接', tone: 'gray', mono: true, size: 13 });
      s.d.old = [s.arrow([230, 95], [300, 240], { tone: 'green', ms: 0 }), s.arrow([110, 151], [140, 240], { tone: 'gray', ms: 0 })];
      s.n.new = s.text(759, 108, '（还没启动）', { size: 14, cls: 'mut' }); s.host(470, 366, 'user', { label: '客户端不停地来', tone: 'gray', k: 0.7 });
    },
    steps: [
      { t: '直接重启为什么不行', d: '旧进程一退，监听套接字跟着关闭。到新进程重新监听之前，这段空档里的连接都会被==拒绝==；手上没处理完的老连接也断了。', async run(s) { await s.fly([470, 344], [350, 304], { label: 'SYN', tone: 'gray', ms: 500 }); if (!s.instant) await s.n.ls.pulse(2); s.n.q = s.text(759, 108, '换人的空档，谁来接？', { size: 15, weight: 700, tone: 'red' }); s.n.new.hide(); } },
      { t: '新进程先启动，连上旧进程', d: '新版本不去绑定端口，而是通过一个 Unix 域套接字找到旧版本：「把监听套接字给我」。', async run(s) { s.n.q.hide(); s.n.tb = s.text(759, 76, '描述符表里还没有 :443', { size: 14, cls: 'mut' }); s.d.sock = await s.arrow([590, 140], [350, 140], { label: 'app.sock', tone: 'orange', ms: 600, ly: -10 }); await s.fly([590, 140], [350, 140], { label: '给我 :443', tone: 'orange', ms: 700 }); } },
      { t: '把描述符放进附加消息', d: '旧进程调用 {sendmsg}，在附加数据里写上 fd 3，类型是 {SCM_RIGHTS}。', async run(s) { await s.fly([230, 76], [470, 226], { label: 'fd 3', tone: 'green', ms: 700 }); s.n.k = s.box(620, 270, 190, 60, { label: '内核翻译', sub: 'fd 3 → 那个对象', tone: 'purple' }); } },
      { t: '内核在对方的表里装上一个新号码', d: '传过去的==不是数字 3，而是对象的引用==。新进程拿到的可能是 fd 5，指向的却是同一个监听套接字。引用数变成 2。', async run(s) { await s.fly([620, 240], [759, 95], { label: 'fd 5', tone: 'green', ms: 700 }); s.n.tb.hide(); s.n.f5 = s.box(759, 76, 180, 38, { label: 'fd 5 → 监听', tone: 'green', mono: true, size: 14 }); s.n.k.hide(); s.arrow([700, 95], [456, 262], { tone: 'green', ms: 0 }); s.n.ls.sub('引用数 2'); if (!s.instant) await s.n.ls.pop(); } },
      { t: '新连接归新版本，老连接归旧版本', d: '新进程开始 accept，旧进程停止 accept，专心把手上的老连接处理完。==端口从头到尾没有关过。==', async run(s) { s.n.f3.label('fd 3（不再 accept）').tone('gray'); for (let i = 0; i < 2; i++) { await s.fly([470, 344], [400, 304], { label: 'SYN', tone: 'gray', ms: 340 }); await s.fly([456, 262], [759, 132], { label: '新连接', tone: 'orange', ms: 460 }); } s.n.nc = s.box(759, 132, 170, 38, { label: 'fd 6、9 → 新连接', tone: 'orange', mono: true, size: 13 }); } },
      { t: '旧版本干完活，退出', d: '引用数回到 1，监听套接字还在。客户端全程没有感觉到换人。', async run(s) { s.n.f7.label('都处理完了'); s.n.cs.label('已结束').sub(''); await s.wait(400); [s.n.f3, s.n.f7, s.d.sock, ...(await Promise.all(s.d.old))].forEach(b => b.hide()); s.n.cs.dim(0.35); s.n.ls.sub('引用数 1'); s.n.ok = s.text(181, 106, '已退出', { size: 20, weight: 700, tone: 'gray' }); await s.fly([470, 344], [400, 304], { label: 'SYN', tone: 'gray', ms: 400 }); await s.fly([456, 262], [759, 132], { label: '照常服务', tone: 'green', ms: 500 }); } },
    ],
  });
})();
