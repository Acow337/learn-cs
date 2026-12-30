(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'os-debug', line: 'O', no: 12, freq: 3,
    name: '排查实战：机器慢了，从哪儿看起', short: '排查实战', en: 'Performance Troubleshooting', kw: '负载 load average uptime vmstat iostat top pidstat mpstat free sar dmesg perf 火焰图 flame graph iowait D 状态 PSI 压力 VIRT RES SHR PSS buff cache available CPU 100% 内存泄漏 磁盘慢 util await 上下文切换 软中断 steal 限流 throttled USE',
    sum: '负载高、CPU 高、内存涨、磁盘慢，分别看哪个命令的哪一列，看完能推出什么。',
    lead: '出了性能问题，最忌讳的是==凭感觉猜，然后重启==。系统其实早就把线索写在几个命令的输出里了。这一站教你按顺序看，并且看得懂每个数字在说什么。',
    tldr: [
      '对每种资源都问三件事：**用了多少、有没有排队、有没有报错**。这叫 USE 方法。',
      'Linux 的**负载** = 正在跑的 + 等 CPU 的 + ==卡在不可中断状态的（多半在等磁盘）==。',
      '负载高而 CPU 闲，去看磁盘和 D 状态的进程；负载要和**核数**比才有意义。',
      '{us} 高是业务代码在算，{sy} 高是内核在忙，{wa} 高是 CPU 闲着、有人在等磁盘，{st} 高是被别的虚拟机抢了。',
      'CPU 高：先找进程，再找线程，再用**火焰图**找函数，看最顶上哪一段最宽。',
      '内存看 {free} 的 **available**；看进程要看 RES，VIRT 很大不代表有问题。',
      '磁盘看**延迟和队列**，别只看 %util，固态硬盘 100% 不等于到顶。',
      '全都正常却很慢，多半是在==等别人==：锁、下游服务、连接池，或者容器被限流。',
    ],
    body: String.raw`
## 先想好要问什么

CPU、内存、磁盘、网络，每一种都问同样的三个问题，就不会漏：

| | 用了多少 | 有没有排队 | 有没有报错 |
|---|---|---|---|
| CPU | {vmstat} 的 us + sy | {vmstat} 的 r 大于核数 | 少见 |
| 内存 | {free} 的 available | {vmstat} 的 si、so 一直不为 0 | {dmesg} 里的 OOM |
| 磁盘 | {iostat} 的 %util | aqu-sz 和 await | {dmesg} 里的 I/O error |
| 网络 | {sar -n DEV} 的流量 | {ss -ltn} 的队列、{nstat} 的重传 | {ip -s link} 的 errors、dropped |

~~~bash 登上机器后的第一分钟
uptime               # 负载的三个数：在涨还是在跌
dmesg -T | tail      # 内核有没有喊救命：OOM、磁盘报错、丢包
vmstat 1             # 总览：谁在排队、有没有换页、CPU 花在哪
mpstat -P ALL 1      # 每个核分别多忙，是不是只有一个核满了
pidstat 1            # 是哪个进程，会滚动显示，方便看变化
iostat -xz 1         # 磁盘的延迟和队列
free -m              # 内存还剩多少可用
sar -n DEV 1         # 网卡流量
sar -n TCP,ETCP 1    # 新建了多少连接，重传了多少
top                  # 最后整体再看一眼
~~~

这十条是 Netflix 性能团队总结的顺序。{vmstat} 这类命令的==第一行通常是开机以来的平均值，要从第二行看起==。

## 负载：有多少任务在跑或在等

@demo os-load

- 和**核数**比。8 核的机器，负载 8 大约是刚好占满，16 就说明平均每个核上还有一个在排队
- 三个数是 1、5、15 分钟的平均，==左边比右边大，说明正在变糟==
- Linux 特有的一点：**不可中断睡眠**（D 状态）也算进去，所以负载高不等于 CPU 忙

:::tip 更直接的指标：压力
负载只说有多少人，不说等了多久。4.20 起的内核提供了 {/proc/pressure/cpu}、{memory}、{io} 三个文件。{some avg10=12.30} 的意思是，最近 10 秒里有 12.3% 的时间，==至少有一个任务因为缺这种资源而停着==；{full} 则是所有任务都停着，一点活都没干。
:::

## 看输出，猜病根

下面六台机器都「很慢」，配置都是 8 核 32 GB。先自己判断，再看解释：

@demo os-cases

| 看到的现象 | 多半是 | 接着做什么 |
|---|---|---|
| us 高，r 大于核数 | 业务代码在算 | 找线程、画火焰图 |
| sy 高，cs 几十万 | 线程太多、抢锁、系统调用太碎 | {perf top} 看内核在忙什么 |
| wa 高或 b 很大 | 磁盘慢 | {iostat} 看延迟，{pidstat -d} 找是谁 |
| si、so 一直不为 0 | 内存不够 | 看谁占得多，见[页面置换](#os-paging) |
| 只有一个核满，soft 高 | 网络中断都压在一个核上 | 打开网卡多队列，分散到各个核 |
| st 高 | 宿主机超卖，被邻居抢了 | 换机器，或者找云厂商 |

## CPU 高：一路找到那个函数

先用 {top} 找进程，再用 {top -H -p 进程号} 找线程。Java 接下来怎么对上代码，[部署与排查](#deploy)里有完整步骤。如果时间分散在很多线程里，就画**火焰图**：

~~~bash 每秒采样 99 次，采 30 秒
perf record -F 99 -a -g -- sleep 30
perf script | ./stackcollapse-perf.pl | ./flamegraph.pl > cpu.svg
~~~

@demo os-flame

看图只记三条：每一格是一个函数，**越宽占的时间越多**；下面是调用者，上面是被调用者；==最顶上又宽又平的那一段，就是真正在烧 CPU 的地方==。

:::warn 火焰图的横轴不是时间
从左到右是按函数名的字母顺序排的，和先后无关。另外，普通的 CPU 火焰图==只画在 CPU 上跑的部分==，等锁、等磁盘、等网络的时间全都看不见，那要用另一种「离 CPU」火焰图。
:::

## 内存涨：先分清是哪一种

@demo os-free

看单个进程时，{top} 里的三列别搞混：

| 列 | 含义 |
|---|---|
| VIRT | 占的虚拟地址，很多只是预留，==几十 GB 也不一定有问题== |
| RES | 真正占着的物理内存，包括和别人共享的部分 |
| SHR | RES 里可能与别人共享的部分，比如动态库 |
| PSS | 共享部分按人头平摊之后的占用，在 {/proc/进程号/smaps_rollup} 里。==要给多个进程求和就用它== |

确定是进程在涨之后，怎么区分泄漏和「分配器没还」，见[内存分配](#os-alloc)。

## 磁盘慢：看延迟，不要只看忙不忙

| {iostat -xz 1} 的列 | 看什么 |
|---|---|
| r/s、w/s | 每秒读写几次 |
| rkB/s、wkB/s | 每秒读写多少数据 |
| r_await、w_await | 平均一次要多少毫秒，==包括排队的时间== |
| aqu-sz | 平均有几个请求在排队或处理 |
| %util | 有请求在处理的时间占多少 |

机械硬盘 10 毫秒上下、固态硬盘 1 毫秒以内算正常。延迟明显变高、队列又长，才说明磁盘真的跟不上了。

:::case 四样资源都正常，接口却很慢
说明时间花在**等**上，没花在算上。依次怀疑：下游接口或数据库变慢；[连接池](#resilience)被占满，请求在排队；某把[锁](#locks)抢得厉害；DNS 解析慢；网络重传。容器里还要看一眼 {cpu.stat} 的 {nr_throttled}：==用量平均下来不高，也可能每 100 毫秒都被掐一次==，原理见[CPU 调度](#os-sched)。
:::
`,
    myths: [
      { s: '负载是 8，说明 CPU 已经跑满了。', v: false, w: '要看核数，32 核的机器上负载 8 很轻松。而且 Linux 的负载还包括卡在 D 状态等磁盘的任务，==CPU 可能闲得很==。' },
      { s: 'iowait 很高，说明 CPU 正忙着处理磁盘读写。', v: false, w: '恰恰相反，它是==空闲时间==的一种：CPU 没事可干，同时有任务在等 I/O。这时再加一个计算任务，iowait 会立刻下降，但磁盘的问题还在。内核文档也说这个数不可靠。' },
      { s: 'top 里一个进程的 CPU 占用可以超过 100%。', v: true, w: '默认按单个核来算，8 核机器上一个多线程的进程最高能到 800%。在 top 里按 Shift + I 可以切换成按总量计算。' },
      { s: 'iostat 的 %util 到了 100%，磁盘就到极限了。', v: false, w: '它只表示「一直有请求在处理」。固态硬盘能同时处理几十上百个请求，==只有 1 个和有 100 个，都显示 100%==。要看延迟有没有变高、队列有没有变长。' },
    ],
    qa: [
      { lv: 3, q: '负载很高，CPU 使用率却很低，是什么原因？', a: 'Linux 的负载除了正在跑和等 CPU 的，还包括**不可中断睡眠**（D 状态）的任务。所以多半是很多进程卡在等 I/O：\n\n1. {vmstat 1} 看 b 列和 wa\n2. {iostat -xz 1} 看磁盘的延迟和队列\n3. {ps -eo state,pid,wchan:30,cmd} 找出 D 状态的进程，看它卡在内核的哪个函数\n\n常见原因：磁盘太慢或者坏了、网络存储失去响应、内存不足在换页。', f: [
        { q: 'D 状态的进程能用 kill -9 杀掉吗？', a: '一般杀不掉。它在内核里等一件「很快就该完成」的事，期间不处理信号，等那件事完成了才会死。例如挂载的网络盘断了，就可能一直卡着。后来内核加了一种「可杀死」的等待，部分地方已经改用它，所以有的能杀掉。' },
        { q: '负载多高算高？', a: '先除以核数。长期大于 1 就值得看；但更重要的是==和平时比==，以及延迟有没有变差。压力指标 PSI 更直接，它说的是任务有百分之几的时间在干等。' },
        { q: '负载是怎么算出来的？', a: '内核每 5 秒数一次「正在跑 + 可运行 + 不可中断」的任务数，做指数衰减平均，衰减时间分别是 1、5、15 分钟。所以它不是严格的平均：==负载从 0 突然变成 8 并保持不变，1 分钟后第一个数大约只到 5==。' },
      ] },
      { lv: 3, q: '线上 CPU 飙到 100%，你怎么排查？', a: '1. {top} 找到进程，看是 us 高还是 sy 高\n2. {top -H -p 进程号} 找到线程\n3. 对上代码：Java 用 {jstack}，Go 用 pprof，通用办法是 {perf} 加火焰图\n4. 常见原因：死循环、正则回溯、频繁 GC、序列化大对象、流量突增\n\n紧急时==先保住现场再止血==：存好线程栈和火焰图，然后扩容、限流或者重启。', f: [
        { q: 'us 高和 sy 高，方向有什么不同？', a: '- **us 高**：时间花在自己的代码里，找热点函数\n- **sy 高**：时间花在内核里，常见的是系统调用太频繁、线程太多导致切换和抢锁、频繁申请释放内存。用 {strace -c} 数系统调用（有明显开销，慎用），或者用 {perf top}' },
        { q: '火焰图怎么看？', a: '每一格是一个函数，宽度是它出现在采样里的比例，纵向是调用关系。从上往下找==顶端最宽的平台==，那是正在执行的函数；再顺着往下看是谁调用的它。横轴按名字排序，不代表时间先后。' },
        { q: '为什么有时候火焰图很正常，接口却很慢？', a: '因为普通火焰图只采样在 CPU 上的线程。等锁、等数据库、等磁盘时线程在睡觉，不会被采到。这种情况要看离 CPU 火焰图，或者直接看链路追踪、线程栈里大家都停在哪。' },
      ] },
      { lv: 3, q: '一个进程的内存持续上涨，怎么排查？', a: '1. 先看是不是真的有问题：{free} 的 available 够不够，涨到一定高度会不会停\n2. 看涨的是哪一部分：{/proc/进程号/smaps_rollup} 里匿名内存多，是堆在涨；文件部分多，可能只是映射了大文件\n3. 用语言自己的工具：Java 对比两次堆转储，Go 看 heap 的 pprof，C/C++ 用 AddressSanitizer\n4. 堆正常但 RES 涨，去查堆外内存、线程数、本地库', f: [
        { q: 'VIRT、RES、SHR 分别是什么？', a: 'VIRT 是占的虚拟地址，很多只是预留；RES 是真正在物理内存里的；SHR 是 RES 中可能和别人共享的部分。判断占用看 RES，但把多个进程的 RES 加起来会==把共享部分重复算很多次==，要求和得用 PSS。' },
        { q: '所有进程加起来不多，但内存就是快没了，去哪找？', a: '- 内核自己用的：{slabtop} 看目录项、inode 缓存\n- tmpfs 和共享内存：{df -h -t tmpfs}、{ipcs -m}，算在 buff/cache 里，==但是回收不掉==\n- 大页：预留之后别人用不了，看 {/proc/meminfo} 的 HugePages\n- 页表：进程又多又大时也能占几个 GB' },
      ] },
      { lv: 2, q: '怎么判断磁盘是不是瓶颈？', a: '看 {iostat -xz 1}：\n\n- **延迟** r_await、w_await 有没有明显高于平时\n- **队列** aqu-sz 是不是很长\n- 次数和流量有没有到这块盘的上限，云盘还要看购买的规格\n\n再用 {pidstat -d 1} 找出是哪个进程在读写。', f: [
        { q: '%util 是 100%，是不是就到顶了？', a: '机械硬盘基本可以这么认为，它一次只能处理一个。固态硬盘和阵列能并行处理很多请求，100% 只说明一直没闲着。==延迟还低，就还有余量==。' },
        { q: '写入量不大，为什么磁盘还是很忙？', a: '看是不是==次数多、每次很小==：每秒几千次 fsync、日志逐条落盘、数据库小事务。解决办法是合并提交、批量写。也可能是内存不足，磁盘其实在忙着换页。' },
      ] },
      { lv: 2, q: '上下文切换太多，怎么查？', a: '先用 {vmstat 1} 看 cs 的总量，再用 {pidstat -wt 1} 看是哪个线程：\n\n- **自愿切换**（cswch）多：在等锁、等 I/O、等队列\n- **非自愿切换**（nvcswch）多：时间片用完被赶下来，说明可运行的线程比核多\n\n对应的办法是减少锁竞争、减少线程数，或者改用[多路复用](#io-models)。', f: [
        { q: '多少算多？', a: '没有固定的数。按一次直接开销几微秒估算，每秒 1 万次，大约吃掉一个核的百分之几，还可以接受；几十万次就很可观了。重点看==有没有比平时突然涨几倍==，以及 sy 是不是跟着高。切换本身的过程见[进程与线程](#os-process)。' },
      ] },
      { lv: 2, q: 'CPU、内存、磁盘、网络都正常，接口却很慢，可能是什么？', a: '说明线程在**等**，没在干活。按概率排查：\n\n1. 下游慢：数据库慢查询、第三方接口\n2. 排队：线程池、连接池满了\n3. 锁：应用里的锁、数据库的行锁\n4. 停顿：GC、容器 CPU 限流\n5. 网络：重传、DNS\n\n最快的办法是看==链路追踪==，或者连续打几次线程栈，看大家停在哪一行。', f: [
        { q: '怎么确认是容器被限流了？', a: '看 cgroup 的 {cpu.stat}：{nr_periods} 是经过了多少个周期，{nr_throttled} 是其中被掐过的次数，{throttled_usec} 是一共被掐了多久。限额按每 100 毫秒结算，线程多的程序可能前 20 毫秒就用完了份额，==剩下 80 毫秒全体停摆==，但看平均使用率并不高。' },
      ] },
    ],
    refs: [['Linux 性能分析的前 60 秒（Netflix，PDF）', 'https://www.brendangregg.com/Articles/Netflix_Linux_Perf_Analysis_60s.pdf'], ['Linux 负载的来历（Brendan Gregg）', 'https://www.brendangregg.com/blog/2017-08-08/linux-load-averages.html'], ['USE 方法', 'https://www.brendangregg.com/usemethod.html'], ['火焰图', 'https://www.brendangregg.com/flamegraphs.html'], ['内核文档：压力指标 PSI', 'https://docs.kernel.org/accounting/psi.html'], ['man 1 iostat（每一列的定义）', 'https://man7.org/linux/man-pages/man1/iostat.1.html']],
  });

  /* ---------- 负载 ---------- */
  CS.demo('os-load', {
    type: 'sim', title: '负载的三个数，是怎么动起来的', size: [940, 380],
    stats: [{ key: 'a', label: '1 分钟', tone: 'red' }, { key: 'b', label: '5 分钟', tone: 'yellow' }, { key: 'c', label: '15 分钟', tone: 'blue' }, { key: 'u', label: 'CPU 使用率', tone: 'green' }],
    controls: [{ type: 'range', key: 'r', label: '要算东西的任务', min: 0, max: 24, value: 4 }, { type: 'range', key: 'd', label: '卡在等磁盘的任务', min: 0, max: 24, value: 0 }, { type: 'seg', key: 'n', label: '核数', choices: [[8, '8 核'], [2, '2 核'], [16, '16 核']] }, { type: 'button', label: '突然来 16 个，只待 1 分钟', tone: 'red', act: s => { s.d.bu = 60; } }],
    intro: '时间快进 20 倍，每 5 秒采样一次，和内核的算法一样。',
    init(s) {
      const d = (s.d = { t: 0, acc: 0, L: [0, 0, 0], H: [], bu: 0 }); d.x = t => 60 + (t - d.t + 900) * (600 / 900); CS.S('rect', { x: 60, y: 28, width: 600, height: 280, rx: 6, class: 'pn' }, s.back); s.text(60, 14, '负载', { size: 13, anchor: 'start', cls: 'mut' }); s.text(660, 326, '最近 15 分钟', { size: 13, anchor: 'end', cls: 'mut' });
      d.ax = [0, 1, 2, 3, 4].map(() => s.text(52, 0, '', { size: 12.5, anchor: 'end', cls: 'mut' })); d.g = s.group(0, 0); d.nl = s.text(68, 0, '', { size: 13, weight: 700, anchor: 'start', tone: 'green', cls: 'halo' });
      s.panel(684, 28, 240, 150, 'CPU 核', { tone: 'green' }); d.cp = Array.from({ length: 16 }, (_, i) => s.box(712 + (i % 8) * 26.5, 86 + Math.floor(i / 8) * 44, 22, 34, { label: '', tone: 'gray', r: 3 })); s.panel(684, 194, 240, 114, '在等的', { tone: 'gray' }); s.n.q = s.box(804, 238, 212, 32, { label: '', tone: 'gray', size: 14 }); s.n.w = s.box(804, 278, 212, 32, { label: '', tone: 'gray', size: 14 });
    },
    tick(s, dt, v, api) {
      const d = s.d, R = v.r + (d.bu > 0 ? 16 : 0), n = R + v.d; d.acc += dt * 20;
      while (d.acc >= 5) { d.acc -= 5; d.t += 5; d.bu = Math.max(0, d.bu - 5); [60, 300, 900].forEach((T, i) => { const e = Math.exp(-5 / T); d.L[i] = d.L[i] * e + n * (1 - e); }); d.H.push({ t: d.t, L: d.L.slice(), n }); while (d.H[0].t < d.t - 900) d.H.shift(); }
      const mx = [8, 16, 24, 32, 48, 64].find(m => m >= Math.max(v.n * 1.15, ...d.H.map(h => Math.max(h.L[0], h.n * 0.9)), 6)) || 64, y = g => 308 - g / mx * 270; d.ax.forEach((t, i) => t.label(String(mx / 4 * i)).set({ y: y(mx / 4 * i) })); d.g.el.textContent = '';
      CS.S('line', { x1: 60, x2: 660, y1: y(v.n), y2: y(v.n), style: 'stroke:var(--e);stroke-width:2;stroke-dasharray:5 4' }, CS.S('g', { class: 't-green' }, d.g.el)); d.nl.label('核数 ' + v.n).set({ y: y(v.n) - 11 });
      if (d.H.length > 1) { CS.S('polyline', { points: d.H.map(h => d.x(h.t).toFixed(1) + ',' + y(h.n).toFixed(1)).join(' '), style: 'fill:none;stroke:var(--ink3);stroke-width:1.5;opacity:.6' }, d.g.el); ['blue', 'yellow', 'red'].forEach((c, i) => CS.S('polyline', { points: d.H.map(h => d.x(h.t).toFixed(1) + ',' + y(h.L[2 - i]).toFixed(1)).join(' '), style: 'fill:none;stroke:var(--e);stroke-width:3;stroke-linejoin:round' }, CS.S('g', { class: 't-' + c }, d.g.el))); }
      const on = Math.min(R, v.n); d.cp.forEach((b, i) => { b.set({ o: i < v.n ? 1 : 0 }); b.tone(i < on ? 'green' : 'gray'); }); s.n.q.label('排队等 CPU：' + Math.max(0, R - v.n) + ' 个').tone(R > v.n ? 'yellow' : 'gray'); s.n.w.label('等磁盘（D 状态）：' + v.d + ' 个').tone(v.d ? 'red' : 'gray');
      const U = Math.round(on / v.n * 100); ['a', 'b', 'c'].forEach((k, i) => api.stat(k, d.L[i].toFixed(2))); api.stat('u', U + '%');
      const m = d.bu > 0 ? '突发进行中：1 分钟的数反应最快，15 分钟的几乎不动。' : v.d > v.n && U < 60 ? '负载 ' + n + '，CPU 却只有 ' + U + '%：==任务都卡在磁盘上==，加 CPU 一点用都没有。' : R > v.n ? '任务比核多，有 ' + (R - v.n) + ' 个在排队。每个任务都会变慢。' : d.L[2] > d.L[0] + 1 ? '1 分钟的数比 15 分钟的小，说明==高峰已经过去==，正在恢复。' : d.L[0] > d.L[2] + 1.5 ? '1 分钟的数比 15 分钟的大，说明负载==正在往上走==。' : '灰线是真实的任务数，三条彩线都在慢慢追它。把「等磁盘的任务」拉高试试。'; if (m !== d.gm) { d.gm = m; api.log(m); }
    },
  });

  /* ---------- 六个病例 ---------- */
  const VM = 'procs -----------memory---------- ---swap-- -----io---- -system-- ------cpu-----\n r  b   swpd   free   buff  cache   si   so    bi    bo   in    cs us sy id wa st\n';
  const vm = (...L) => VM + L.map(a => a.map((x, i) => String(x).padStart([2, 2, 6, 6, 6, 6, 4, 4, 5, 5, 4, 5, 2, 2, 2, 2, 2][i])).join(' ')).join('\n');
  const CAUSE = [['cpu', '代码在拼命算'], ['disk', '磁盘跟不上'], ['mem', '内存不够在换页'], ['lock', '线程太多在抢锁'], ['net', '网络中断挤在一个核'], ['steal', '被别的虚拟机抢了']];
  const CASES = [
    { sym: '批量任务上线之后，接口从 50 毫秒变成 3 秒', out: [['uptime', ' 02:14:07 up 97 days,  5:31,  1 user,  load average: 31.20, 28.75, 20.11', ['31.20']], ['vmstat 1', vm([1, 29, 0, 6120344, 402112, 11873020, 0, 0, 2432, 768, 2104, 3921, 2, 1, 12, 85, 0]), [' 29 ', ' 85 ', '  2  1 12 85']], ['iostat -xz 1', 'Device    r/s    rkB/s  r_await   w/s   wkB/s  w_await  aqu-sz  %util\nsda     152.0   2432.0   176.40  48.0   768.0   210.55    36.9  100.0', ['176.40', '210.55', '36.9']]], ans: 'disk', why: '负载 31，CPU 却只用了 3%。b 列有 29 个任务卡着，正好对上。磁盘一次读写要近 200 毫秒，正常应该是十几毫秒，后面还排着 37 个。', next: '用 {pidstat -d 1} 找到读写最多的进程。这里是备份任务，给它限速，或者用 {ionice} 降低优先级。' },
    { sym: '促销开始后越来越慢，加了流量就更慢', out: [['uptime', ' 20:00:41 up 12 days,  1:02,  2 users,  load average: 23.81, 17.40, 9.02', ['23.81, 17.40, 9.02']], ['vmstat 1', vm([24, 0, 0, 6120344, 402112, 11873020, 0, 0, 0, 36, 9120, 14210, 97, 3, 0, 0, 0]), ['24  0', '97  3']], ['pidstat 1', '   PID    %usr  %system    %CPU   Command\n  4127  762.00    11.00  773.00   java', ['762.00']]], ans: 'cpu', why: 'us 占了 97%，等着跑的有 24 个，是核数的 3 倍。没有换页，没有等磁盘，时间全花在业务代码里。三个负载从右到左越来越大，还在恶化。', next: '先扩容或限流止血，再对这个进程画火焰图，找最宽的那个函数。' },
    { sym: '每天下午开始变卡，登录机器敲命令都要等好几秒', out: [['free -m', '               total        used        free      shared  buff/cache   available\nMem:           32011       31420         212          96        1030         591\nSwap:           8191        7630         561', ['591', '7630']], ['vmstat 1', vm([3, 14, 7813120, 217088, 1204, 1053516, 18432, 21504, 19012, 21700, 8830, 12044, 8, 22, 5, 65, 0]), ['18432 21504']], ['cat /proc/pressure/memory', 'some avg10=71.30 avg60=64.02 avg300=38.77 total=918273645\nfull avg10=52.18 avg60=47.60 avg300=27.31 total=640192837', ['71.30', '52.18']]], ans: 'mem', why: '看着也像磁盘慢，wa 有 65%，但真正的原因是 si 和 so 一直很大：==磁盘在忙着换页==。可用内存只剩 591 MB，超过一半的时间所有任务都停着。', next: '按 RES 排序找出占得最多的进程，看是泄漏还是配置过大。加内存，或者给它设上限。' },
    { sym: '把线程池从 200 调到 2000，吞吐反而掉了一半', out: [['vmstat 1', vm([48, 0, 0, 9120344, 402112, 7873020, 0, 0, 0, 12, 61200, 512340, 31, 62, 7, 0, 0]), ['512340', '31 62']], ['ls /proc/4127/task | wc -l', '2048', ['2048']], ['perf top', '  38.21%  [kernel]      native_queued_spin_lock_slowpath\n  11.64%  [kernel]      futex_wake\n   9.40%  [kernel]      __schedule\n   3.12%  libjvm.so     ObjectMonitor::enter', ['38.21%', '11.64%', '9.40%']]], ans: 'lock', why: '每秒切换 51 万次，内核用掉了 62% 的 CPU，比业务代码还多一倍。最热的几个函数都是抢锁、唤醒、切换线程。', next: '把线程数调回去，再找出大家在抢的那把锁，缩小范围或者拆成多把。' },
    { sym: '网关偶尔丢包、延迟抖动，可是整体 CPU 只有 18%', out: [['mpstat -P ALL 1', 'CPU    %usr    %sys  %iowait    %irq   %soft  %steal   %idle\nall    3.10    2.24     0.00    0.00   12.45    0.00   82.21\n  0    0.00    1.00     0.00    0.00   99.00    0.00    0.00\n  1    4.04    2.02     0.00    0.00    0.00    0.00   93.94\n  2    3.00    3.00     0.00    0.00    0.00    0.00   94.00', ['99.00']], ['top', '  PID USER      PR  NI   %CPU  COMMAND\n   14 root      20   0   99.3  ksoftirqd/0', ['99.3  ksoftirqd/0']], ['sar -n DEV 1', 'IFACE     rxpck/s     txpck/s     rxkB/s     txkB/s\neth0    812340.00   120410.00   98210.11   20118.42', ['812340.00']]], ans: 'net', why: '平均值骗了你：0 号核已经 100%，其他核都闲着。它的时间全花在 soft，也就是处理收到的网络包，每秒 81 万个。', next: '用 {ethtool -l} 看网卡队列，打开多队列；或者用 RPS 把收包分散到多个核。看 CPU ==一定要展开到每个核==。' },
    { sym: '同样的代码、同样的配置，只有这台云主机特别慢', out: [['uptime', ' 15:40:22 up 3 days, 11:20,  1 user,  load average: 11.42, 11.18, 10.96', ['11.42']], ['vmstat 1', vm([11, 0, 0, 14120344, 202112, 9873020, 0, 0, 0, 8, 5120, 8210, 52, 8, 2, 0, 38]), [' 38']], ['mpstat 1', 'CPU    %usr    %sys  %iowait    %soft  %steal   %idle\nall   51.60    8.10     0.00     0.20   38.05    2.05', ['38.05']]], ans: 'steal', why: 'st 有 38%：虚拟机想跑，宿主机却把 CPU 给了别人。机器里面怎么优化都没用。', next: '换一台、换成独享型规格，或者找云厂商。突发型的实例还要看 CPU 积分是不是用完了。' },
  ];
  CS.demo('os-cases', {
    type: 'widget', title: '六台慢机器，你来当医生',
    intro: '数字是编的，但前后对得上，格式和真实命令一致。',
    mount(root) {
      let c = 0; const done = {}, top = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', margin: '0 0 12px' } }), body = el('div'); root.append(top, body);
      const draw = () => {
        top.textContent = ''; CASES.forEach((k, i) => top.append(el('button.c-btn' + (i === c ? '.t-blue' : ''), { 'aria-pressed': String(i === c), onclick: () => { c = i; draw(); } }, '病例 ' + (i + 1) + (done[i] ? (done[i] === k.ans ? ' ✓' : ' ✗') : '')))); const k = CASES[c], pick = done[c]; body.textContent = '';
        body.append(el('p', { style: { margin: '0 0 12px', fontWeight: 700, fontSize: '17px' } }, k.sym)); k.out.forEach(([cmd, txt, hot]) => { let h = CS.esc(txt); if (pick) hot.slice().sort((a, b) => b.length - a.length).forEach((t, i) => { if (h.includes(t)) h = h.replace(t, '\u0001' + i + '\u0002'); }); if (pick) { const o = hot.slice().sort((a, b) => b.length - a.length); h = h.replace(/\u0001(\d)\u0002/g, (_, i) => '<mark style="background:var(--exit);color:var(--exit-ink);border-radius:3px;font-weight:700">' + o[i] + '</mark>'); } body.append(el('pre', { tabindex: 0, 'aria-label': cmd + ' 的输出', style: { margin: '0 0 10px', padding: '10px 12px', background: 'var(--bg2)', border: '1px solid var(--rule)', borderRadius: '6px', font: '12.5px/1.6 var(--mono)', overflowX: 'auto', whiteSpace: 'pre' }, html: '<b style="color:var(--ok)">$ ' + CS.esc(cmd) + '</b>\n' + h })); });
        body.append(el('p', { style: { margin: '14px 0 8px', color: 'var(--ink2)' } }, pick ? '你的判断：' : '病根是什么？'), el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '0 0 12px' } }, CAUSE.map(([id, t]) => el('button.c-btn' + (pick ? (id === k.ans ? '.t-green' : id === pick ? '.t-red' : '') : ''), { disabled: pick ? true : null, style: pick && id !== k.ans && id !== pick ? { opacity: 0.4 } : {}, onclick: () => { done[c] = id; draw(); } }, t))));
        if (pick) body.append(el('div.w-msg', { 'aria-live': 'polite', html: '<p style="margin:0 0 8px">' + CS.inline('**' + (pick === k.ans ? '判断对了。' : '再看看标黄的数字。') + '** ' + k.why) + '</p><p style="margin:0">' + CS.inline('**接下来：** ' + k.next) + '</p>' }), el('div', { style: { margin: '12px 0 0', display: 'flex', gap: '8px' } }, c < CASES.length - 1 ? el('button.c-btn', { onclick: () => { c++; draw(); } }, '下一个病例') : null, el('button.c-btn', { onclick: () => { delete done[c]; draw(); } }, '重新判断')));
      }; draw();
    },
  });

  /* ---------- 火焰图 ---------- */
  CS.demo('os-flame', {
    type: 'widget', title: '火焰图：点出最该优化的函数',
    intro: '点任意一格，看它一共占多少、自己占多少。格子太窄时名字会被截断，点一下就能看到全名。',
    mount(root) {
      const T = fix => ['全部采样', 0, [['gc.collect', 10, []], ['http.serve', 2, [['auth.check', 7, []], ['db.query', 3, [['json.decode', 9, []]]], ['list.render', 4, [['escapeHtml', 8, []], ['formatPrice', 3, [...(fix ? [] : [['regex.compile', 26, [['regex.parse', 12, []]]]]), ['regex.match', 8, []]]]]], ['log.write', 8, []]]]]];
      let fix = 0, sel = ''; const all = n => n[1] + n[2].reduce((a, c) => a + all(c), 0), LV = 7, bar = el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '0 0 12px' } }), box = el('div', { style: { position: 'relative', height: LV * 36 + 'px', minWidth: '620px' } }), grid = el('div.w-grid', { style: { margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); root.append(bar, el('div', { style: { overflowX: 'auto' } }, box), grid, msg);
      const draw = () => {
        const tr = T(fix), W = 100; box.textContent = ''; bar.textContent = ''; bar.append(el('button.c-btn' + (fix ? '' : '.t-red'), { onclick: () => { fix = 0; sel = ''; draw(); } }, '优化前'), el('button.c-btn' + (fix ? '.t-green' : ''), { onclick: () => { fix = 1; sel = ''; draw(); } }, '正则只编译一次之后')); let S = null;
        const walk = (n, x, lv, path) => { const w = all(n) / W * 100, me = path + '/' + n[0], leaf = n[1] / all(n); if (me === sel) S = { n, path }; box.append(el('button.t-' + (lv === 0 ? 'gray' : leaf > 0.6 ? 'red' : leaf > 0.3 ? 'orange' : 'yellow'), { title: n[0] + '：' + all(n) + '%', 'aria-pressed': String(me === sel), style: { position: 'absolute', left: x + '%', width: 'calc(' + w + '% - 2px)', bottom: lv * 36 + 'px', height: '33px', border: '1.5px solid var(--e)', background: 'var(--f)', color: 'var(--x)', borderRadius: '3px', font: '600 13px/1 var(--mono)', padding: '0 6px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left', cursor: 'pointer', boxShadow: me === sel ? '0 0 0 3px var(--exit)' : 'none', zIndex: me === sel ? 2 : 1 }, onclick: () => { sel = me; draw(); } }, n[0])); let cx = x; n[2].slice().sort((a, b) => (a[0] < b[0] ? -1 : 1)).forEach(c => { walk(c, cx, lv + 1, me); cx += all(c) / W * 100; }); }; walk(tr, 0, 0, '');
        const tot = all(tr), n = S && S.n; grid.textContent = ''; grid.append(...[['选中的函数', n ? n[0] : '还没选'], ['连同它调用的一共', n ? all(n) + '%' : '–'], ['它自己', n ? n[1] + '%' : '–'], ['总的 CPU 用量', tot + '%' + (fix ? '，省了 ' + (100 - tot) + '%' : '')]].map(([a, b]) => el('div.w-cell', el('span', a), el('b', b))));
        msg.innerHTML = CS.inline(fix ? '那一整片都消失了，总用量降了 38%。同样的机器，==能多扛六成的流量==。每次先砍最宽的，再重新采样看下一个。' : !n ? '从最顶上往下看，找又宽又平的那一段。左右顺序是按名字排的，不代表先后。' : /^regex\.(compile|parse)$/.test(n[0]) ? '**就是它。** 每格式化一次价格，都把同一个正则重新编译一遍，白白花掉 38% 的 CPU。把它提到外面只编译一次。点上面的按钮看效果。' : n[0] === 'formatPrice' || n[0] === 'list.render' || n[0] === 'http.serve' || n[0] === '全部采样' ? '它很宽，但==自己只占 ' + n[1] + '%==，时间都花在它调用的函数里。继续往上找。' : n[0] === 'gc.collect' ? '垃圾回收占 10%，不算离谱。分配少了，它也会跟着降。' : '它自己占 ' + n[1] + '%，优化到 0 也只能省这么多。先看有没有更宽的。');
      }; draw();
    },
  });

  /* ---------- free ---------- */
  CS.demo('os-free', {
    type: 'widget', title: 'free 的每一列，都是谁占的',
    intro: '机器一共 32 GB。用的是较新的版本，used 的算法是总量减去可用；旧版本的 used 会小一些。',
    mount(root, { controls }) {
      const TT = 32011, v = {}, bar = el('div.d-panel'), st = el('div', { style: { display: 'flex', height: '64px', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--rule)', margin: '4px 0 12px' } }), pre = el('pre', { tabindex: 0, 'aria-label': 'free 的输出', style: { margin: '0 0 12px', padding: '10px 12px', background: 'var(--bg2)', border: '1px solid var(--rule)', borderRadius: '6px', font: '13px/1.7 var(--mono)', overflowX: 'auto', whiteSpace: 'pre' } }), msg = el('div.w-msg'); root.append(bar, st, pre, msg);
      const draw = () => {
        const G = 1024, base = 700, app = v.a * G + base, sh = v.s * G, room = TT - app - sh, over = room < 300, cache = over ? 0 : Math.min(v.c * G, room - 212), free = Math.max(0, room - cache), av = Math.max(0, Math.round(free + cache * 0.97 - 250)), P = n => String(Math.round(n)).padStart(12);
        st.textContent = ''; [['程序和内核', app, 'orange'], ['tmpfs、共享内存', sh, 'purple'], ['文件缓存', cache, 'blue'], ['空闲', free, 'gray']].forEach(([t, n, c]) => { const w = n / TT * 100; if (w > 0.2) st.append(el('div.t-' + c, { title: t, style: { width: w + '%', background: 'var(--f)', color: 'var(--x)', boxShadow: 'inset 0 0 0 1px var(--e)', display: 'grid', placeItems: 'center', overflow: 'hidden', whiteSpace: 'nowrap', fontSize: '13.5px', fontWeight: 700, textAlign: 'center', lineHeight: 1.35 } }, w > 11 ? el('span', t, el('br'), (n / G).toFixed(1) + ' GB') : '')); });
        pre.innerHTML = '<b style="color:var(--ok)">$ free -m</b>\n     ' + ['total', 'used', 'free', 'shared', 'buff/cache', 'available'].map(x => x.padStart(12)).join('') + '\nMem: ' + P(TT) + P(TT - av) + P(free) + P(sh) + P(cache + sh) + P(av).replace(/\S+/, '<b style="background:var(--exit);color:var(--exit-ink)">$&</b>');
        msg.innerHTML = CS.inline(over ? '装不下了：程序和 tmpfs 加起来超过了物理内存，要么换页，要么 [OOM](#os-alloc)。' : av < 2000 ? '**真的紧张了。** 可用只剩 ' + (av / G).toFixed(1) + ' GB，缓存也快被挤光，读文件会开始变慢。' : sh > 8 * G ? 'buff/cache 看着有 ' + ((cache + sh) / G).toFixed(1) + ' GB，但其中 ' + v.s + ' GB 是 tmpfs，==不是缓存，回收不掉==。所以 available 远小于 free 加 buff/cache。常见的坑：程序往 {/dev/shm} 或 {/tmp} 里写了大文件。' : free < 1500 ? 'free 只剩 ' + Math.round(free) + ' MB，看着吓人，==其实还能用 ' + (av / G).toFixed(1) + ' GB==。缓存随时可以让出来。' : 'free 和 available 差得不多，因为还没怎么用缓存。把「文件缓存」拉高，看看哪几列会变。');
      };
      controls(bar, [{ type: 'range', key: 'a', label: '程序', min: 1, max: 32, value: 12, fmt: x => x + ' GB' }, { type: 'range', key: 'c', label: '文件缓存', min: 0, max: 30, value: 20, fmt: x => x + ' GB' }, { type: 'range', key: 's', label: 'tmpfs、共享内存', min: 0, max: 16, value: 0, fmt: x => x + ' GB' }], v, draw); draw();
    },
  });
})();
