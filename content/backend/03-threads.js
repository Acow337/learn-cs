(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'threads', line: 'B', no: 3, freq: 3,
    name: '线程、协程与线程池', short: '线程池', en: 'Threads, Coroutines & Pools', kw: '进程 线程 协程 上下文切换 ThreadPoolExecutor 核心线程 最大线程 拒绝策略 ThreadLocal 虚拟线程 goroutine GMP 工作窃取',
    sum: '线程池的七个参数怎么配合，协程为什么能开几十万个。',
    lead: '线程是操作系统调度的基本单位，创建和切换都不便宜，所以要用池子复用。线程池最大的误解是它的**扩张顺序**：==先填满核心线程，再填满队列，最后才增加到最大线程==。先在仿真里把它看明白。',
    tldr: [
      '进程是**资源分配**单位，线程是 **CPU 调度**单位，协程由用户态调度，切换不进内核。',
      '线程池顺序：核心线程 → **队列** → 非核心线程 → 拒绝策略。',
      '==无界队列会让 max 和拒绝策略永远不生效==，任务堆积直到内存溢出。',
      '线程数起点：CPU 密集 ≈ 核数；I/O 密集 ≈ 核数 × (1 + 等待时间 ÷ 计算时间)，最终以压测为准。',
      '不要用 {Executors} 的快捷方法，要手动指定有界队列、线程名和拒绝策略。',
      'ThreadLocal 用完必须 {remove()}，否则线程复用会**串数据**，还会内存泄漏。',
      'Go 的 GMP：G 协程，M 系统线程，P 执行许可证；阻塞时 P 转手，空闲时偷任务。',
      'Java 21 虚拟线程：阻塞时自动让出底层线程，适合 I/O 密集，不能加速计算。',
    ],
    body: String.raw`
## 进程、线程、协程

| | 进程 | 线程 | 协程 |
|---|---|---|---|
| 是什么 | 资源分配的单位 | CPU 调度的单位 | 用户态的执行流 |
| 地址空间 | 各自独立 | 共享进程的 | 共享进程的 |
| 自己独有的 | 全部 | 栈、寄存器、程序计数器 | 很小的栈、寄存器上下文 |
| 切换代价 | 最高，要换页表，TLB 失效 | 微秒级，要进内核 | 约百纳秒，不进内核 |
| 默认栈 | – | 约 1 MB（虚拟内存） | Go 初始 2 KB，可增长 |
| 谁来调度 | 操作系统 | 操作系统（抢占式） | 语言运行时 |
| 一个崩了 | 不影响别人 | 通常整个进程一起崩 | 同左 |

**上下文切换贵在哪**：直接成本是保存和恢复寄存器、进出内核，约几微秒；==间接成本是 CPU 缓存和 TLB 变冷==，切回来后要重新加载数据，往往更贵。

## 线程池到底怎么工作

拖动参数看任务去了哪里。推荐先试三种组合：默认参数；把到达速度拉到 8；再把队列容量调到 0。

@demo pool

~~~java 七个参数
new ThreadPoolExecutor(
    4,                                   // corePoolSize    常驻线程
    8,                                   // maximumPoolSize 上限
    60, TimeUnit.SECONDS,                // keepAliveTime   超出核心数的线程空闲多久后回收
    new ArrayBlockingQueue<>(200),       // workQueue       一定要有界
    new NamedThreadFactory("order"),     // threadFactory   起个能认出来的名字
    new CallerRunsPolicy());             // handler         满了怎么办
~~~

:::why 为什么先进队列，而不是先加线程
设计者认为线程是昂贵资源，短暂的突发让任务在队列里等一等就好，队列都满了说明确实忙不过来，再加人。这适合 CPU 密集型任务。但对 I/O 密集的 Web 服务来说不合适，所以 **Tomcat 改写了队列的入队逻辑**：==线程数没到 max 时假装队列满了，优先创建线程==。
:::

### 四种拒绝策略

| 策略 | 行为 | 适合 |
|---|---|---|
| {AbortPolicy}（默认） | 抛异常 | 必须感知到失败 |
| {CallerRunsPolicy} | 让提交任务的线程自己执行 | 不能丢，又能接受变慢，天然形成**反压** |
| {DiscardPolicy} | 悄悄丢掉 | 可以丢的日志、埋点 |
| {DiscardOldestPolicy} | 丢掉队列里最老的 | 只关心最新数据 |

### 线程数设多少

- **CPU 密集**（加密、压缩、计算）：核数，或核数 + 1。
- **I/O 密集**（查库、调接口）：{核数 × (1 + 等待时间 ÷ 计算时间)}。例如 8 核，每个请求计算 10 ms、等待 90 ms，得到 8 × 10 = 80。
- 这只是起点。还要考虑数据库连接池大小、下游承受能力、是否和其他线程池共用 CPU，==最后以压测结果为准==，并做成可动态调整。

:::warn 线上最常踩的四个坑
1. {Executors.newFixedThreadPool} 用的是==无界队列==，任务堆积到内存溢出；{newCachedThreadPool} 的线程数无上限。
2. {submit()} 提交的任务抛了异常不会打印，藏在 Future 里，不调用 {get()} 就永远不知道。
3. 父任务和子任务用**同一个池**：父任务占满线程等子任务，子任务在队列里等线程，==死锁==。
4. 所有业务共用一个池：一个慢接口把线程占光，其他接口一起瘫痪。应该按业务隔离。
:::

## ThreadLocal：线程私有的小抽屉

每个线程对象里有一个 {ThreadLocalMap}，键是 ThreadLocal 对象，值是你存的数据。常用来放用户信息、数据库连接、链路追踪 ID。

- 键是**弱引用**，值是**强引用**。ThreadLocal 对象被回收后，键变成 null，值却还被线程引用着。线程池里的线程长期不死，值就一直泄漏。
- 更严重的是==串数据==：线程被复用，上一个用户的信息还留在里面，下一个请求就读到了别人的身份。
- 所以必须写在 {finally} 里 {remove()}。
- 异步任务拿不到父线程的值，要用 TransmittableThreadLocal 之类的方案传递。

## Go 的 GMP 调度

goroutine 能开几十万个，靠的是把大量 G 复用到少量系统线程 M 上，中间用 P 作为「执行许可证」。

@demo gmp

- P 的数量由 {GOMAXPROCS} 决定，默认等于 CPU 核数。==Go 1.25 起会识别容器的 CPU 限额==；之前的版本在容器里会读到宿主机核数，导致过度调度被限流，要手动设置或引入 automaxprocs。
- 1.14 起支持**基于信号的异步抢占**，死循环也不会一直霸占 P。

## Java 虚拟线程

JDK 21 正式引入，思路和 goroutine 类似：虚拟线程遇到阻塞 I/O 时，JVM 自动把它从底层的载体线程上卸下来，载体线程去跑别的虚拟线程。

- 可以继续用==最简单的同步写法==，获得接近异步的并发能力。
- **不要池化**：创建极其便宜，用完就扔。要限制并发用信号量。
- 不能加速 CPU 密集任务。
- 早期在 {synchronized} 块里阻塞会把载体线程「钉住」，JDK 24 已经解决。
`,
    myths: [
      { s: '线程池里的线程数达到核心数后，再来任务就会创建新线程，直到最大线程数。', v: false, w: '会先放进**队列**，队列满了才创建非核心线程。如果用的是无界队列，永远不会超过核心线程数。' },
      { s: '线程池中的「核心线程」是固定的那几个，非核心线程是另外几个。', v: false, w: '线程没有身份标签。空闲回收时只看==当前总数是否超过 corePoolSize==，谁先超时谁先走，留下的未必是最早创建的。' },
      { s: '协程一定比线程快。', v: false, w: '快的是创建和切换，优势在大量 I/O 等待的场景。纯计算任务受限于 CPU 核数，用协程不会更快。' },
    ],
    qa: [
      { lv: 3, q: '线程池的工作流程和核心参数是什么？', a: '提交任务时：\n\n1. 线程数 < 核心数：创建新线程执行\n2. 否则尝试放入阻塞队列\n3. 队列满了且线程数 < 最大数：创建非核心线程\n4. 都满了：执行拒绝策略\n\n参数：核心线程数、最大线程数、空闲存活时间及单位、阻塞队列、线程工厂、拒绝策略。', f: [
        { q: '线程池怎么做到线程复用？', a: '工作线程启动后在 {runWorker} 里循环：执行完手头的任务，就调用 {getTask()} 从队列取下一个；队列空了就阻塞等待。超过核心数的线程用带超时的 {poll}，取不到就退出循环，线程结束。' },
        { q: '怎么在不重启的情况下调整线程池参数？', a: '{setCorePoolSize} 和 {setMaximumPoolSize} 支持运行时修改，配合配置中心即可。队列容量默认是 final，需要自己实现可变容量的队列。同时要监控活跃线程数、队列长度、拒绝次数、任务等待时间。' },
        { q: '应用要停机，线程池怎么关？', a: '{shutdown()} 不再接新任务，把队列里的执行完；{shutdownNow()} 尝试中断正在执行的，并返回未执行的任务。常规做法：先 shutdown，{awaitTermination} 等一段时间，超时再 shutdownNow。' },
      ] },
      { lv: 3, q: '进程、线程、协程有什么区别？', a: '- 进程拥有独立地址空间和资源，隔离性好，切换和通信代价大\n- 线程共享进程资源，是 CPU 调度单位，切换要进内核\n- 协程运行在线程之上，由用户态运行时调度，创建和切换极轻量，适合大量 I/O 等待', f: [
        { q: '同一进程的线程共享什么，不共享什么？', a: '共享：堆、全局变量、代码段、打开的文件、信号处理函数。不共享：栈、寄存器、程序计数器、errno、线程局部存储。' },
        { q: '进程间有哪些通信方式？', a: '管道、命名管道、消息队列、共享内存（最快，要配合信号量）、信号、套接字（可以跨机器）。' },
      ] },
      { lv: 2, q: 'ThreadLocal 的原理是什么？为什么会内存泄漏？', a: '每个线程持有一个 ThreadLocalMap，以 ThreadLocal 对象的弱引用为键。ThreadLocal 对象被回收后，键变为 null，但值仍被 线程 → Map → Entry → value 这条强引用链引用。线程池中线程长期存活，值就无法回收。解决办法是用完 {remove()}。', f: [
        { q: '键为什么设计成弱引用？改成强引用不是更简单吗？', a: '用强引用的话，即使业务代码不再使用这个 ThreadLocal，它也会因为被 Map 引用而永远无法回收，泄漏更严重。弱引用至少让键能被回收，后续 {get}、{set} 时会顺带清理键为 null 的条目。' },
      ] },
      { lv: 2, q: '介绍一下 Go 的 GMP 模型。', a: 'G 是 goroutine，M 是系统线程，P 是处理器，持有本地运行队列。M 必须绑定一个 P 才能执行 G。\n\n- 本地队列空了，先看全局队列和网络轮询器，再从其他 P **偷一半**\n- G 发生系统调用阻塞时，P 与该 M 解绑，交给其他 M 继续运行\n- G 等待网络 I/O 或 channel 时，只是把 G 挂起，M 继续执行别的 G', f: [
        { q: '为什么需要 P？只有 G 和 M 不行吗？', a: 'Go 1.0 就是那样，所有 M 抢一个全局队列，锁竞争严重；每个 M 都带一份内存缓存，系统调用阻塞时浪费很多。引入 P 之后，本地队列基本无锁，内存缓存跟着 P 走，数量固定。' },
        { q: 'goroutine 泄漏是怎么发生的？', a: '协程永远阻塞在没人收发的 channel、没有超时的网络调用、或拿不到的锁上。它占用的栈和引用的对象都无法回收。用 {context} 传递取消信号和超时，并监控 goroutine 数量。' },
      ] },
    ],
    refs: [['ThreadPoolExecutor 源码注释（OpenJDK）', 'https://github.com/openjdk/jdk/blob/master/src/java.base/share/classes/java/util/concurrent/ThreadPoolExecutor.java'], ['JEP 444：虚拟线程', 'https://openjdk.org/jeps/444'], ['JEP 491：synchronized 不再钉住虚拟线程', 'https://openjdk.org/jeps/491'], ['Go 调度器设计文档', 'https://go.dev/s/go11sched']],
  });

  /* ---------- 线程池 ---------- */
  CS.demo('pool', {
    type: 'sim', title: '线程池：核心线程 → 队列 → 非核心线程 → 拒绝', size: [920, 420],
    stats: [{ key: 'th', label: '线程数', tone: 'blue' }, { key: 'q', label: '队列长度', tone: 'yellow' }, { key: 'ok', label: '已完成', tone: 'green' }, { key: 'rj', label: '被拒绝', tone: 'red' }, { key: 'w', label: '平均排队' }],
    controls: [
      { type: 'range', key: 'rate', label: '每秒任务数', min: 0, max: 12, step: 0.5, value: 3 },
      { type: 'range', key: 'cost', label: '每个任务耗时', min: 0.3, max: 3, step: 0.1, value: 1, fmt: x => x.toFixed(1) + ' 秒' },
      { type: 'range', key: 'core', label: '核心线程', min: 1, max: 8, value: 4 },
      { type: 'range', key: 'max', label: '最大线程', min: 1, max: 8, value: 8 },
      { type: 'range', key: 'cap', label: '队列容量', min: 0, max: 12, value: 6 },
      { type: 'seg', key: 'pol', label: '拒绝策略', choices: [['abort', '抛异常'], ['caller', '调用者执行'], ['old', '丢最老的']] },
    ],
    intro: '蓝色是核心线程范围内的，橙色是临时增加的。临时线程空闲 3 秒后回收。',
    init(s, v) {
      const d = (s.d = { t: 0, acc: 0, id: 0, w: [], q: [], ok: 0, rj: 0, wt: [], busy: 0 });
      s.n.src = s.host(76, 120, 'gear', { label: '提交任务', tone: 'ink', k: 1.2 }); s.n.rj = s.host(76, 330, 'box', { label: '拒绝', tone: 'red', k: 1 });
      s.panel(210, 20, 690, 200, '工作线程'); s.panel(210, 238, 690, 110, '阻塞队列');
      d.s = Array.from({ length: 8 }, (_, i) => { const b = s.box(302 + (i % 4) * 168, 82 + Math.floor(i / 4) * 82, 152, 60, { label: '', sub: '', size: 14, subMono: false }); b.bar = CS.S('rect', { x: -70, y: 22, width: 0, height: 5, rx: 2, class: 'bar' }, b.el); return b; });
      d.c = s.cells(232, 278, Array(12).fill(''), { w: 48, h: 40, gap: 6, mono: true, size: 14 });
      s.n.say = s.text(460, 386, '', { size: 15, weight: 700 });
      s.submit = () => {
        const j = { id: ++d.id, at: d.t };
        const go = (to, tone) => s.fly(s.n.src, to, { label: String(j.id), tone, ms: 380, size: 12.5 });
        if (d.w.length < v.core) { const i = free(); d.w.push({ i, j, p: 0, core: 1, idle: 0 }); go(d.s[i], 'blue'); }
        else if (d.q.length < v.cap) { d.q.push(j); go(d.c[d.q.length - 1], 'yellow'); }
        else if (d.w.length < v.max) { const i = free(); d.w.push({ i, j, p: 0, idle: 0 }); go(d.s[i], 'orange'); }
        else {
          d.rj++;
          if (v.pol === 'old' && d.q.length) { d.q.shift(); d.q.push(j); go(d.c[v.cap - 1], 'yellow'); s.fly(d.c[0], s.n.rj, { label: '最老', tone: 'red', ms: 500 }); }
          else if (v.pol === 'caller') { d.busy = v.cost; go([76, 210], 'purple'); }
          else go(s.n.rj, 'red');
        }
      };
      const free = () => { for (let i = 0; i < 8; i++) if (!d.w.some(w => w.i === i)) return i; return 7; };
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; if (v.max < v.core) api.set('max', v.core);
      if (d.busy > 0) { d.busy -= dt; if (d.busy <= 0) { d.ok++; } } else { d.acc += dt * v.rate; while (d.acc >= 1 && d.busy <= 0) { d.acc--; s.submit(); } }
      for (const w of [...d.w]) {
        if (w.j) { w.p += dt; if (w.p >= v.cost) { d.ok++; w.j = null; w.p = 0; w.idle = 0; } }
        if (!w.j) { if (d.q.length) { w.j = d.q.shift(); w.p = 0; d.wt.push(d.t - w.j.at); if (d.wt.length > 40) d.wt.shift(); } else { w.idle += dt; if (d.w.length > v.core && w.idle > 3) d.w.splice(d.w.indexOf(w), 1); } }
      }
      while (d.q.length > v.cap) d.q.pop();
      const ord = d.w.map(w => w.i).sort((a, b) => a - b);
      d.s.forEach((b, i) => { const w = d.w.find(x => x.i === i), extra = w && ord.indexOf(i) >= v.core; const key = !w ? 'x' : w.j ? 'j' + w.j.id : 'idle'; const tone = !w ? null : extra ? 'orange' : 'blue'; if (b._k !== key || b._t !== tone) { b._k = key; b._t = tone; b.label(!w ? '' : w.j ? '任务 ' + w.j.id : '空闲'); b.sub(!w ? '' : extra ? '临时线程' : '核心线程'); b.tone(tone || 'gray'); b.set({ o: w ? 1 : 0.35 }); } b.bar.setAttribute('width', w && w.j ? 140 * Math.min(1, w.p / v.cost) : 0); });
      d.c.forEach((c, i) => { const on = i < v.cap, j = d.q[i], k = (on ? 1 : 0) + (j ? 'j' + j.id : ''); if (c._k !== k) { c._k = k; c.label(j ? String(j.id) : ''); c.tone(j ? 'yellow' : 'gray'); c.set({ o: on ? 1 : 0.15 }); } });
      s.n.src.tone(d.busy > 0 ? 'purple' : 'ink');
      api.stat('th', d.w.length + ' / ' + v.max); api.stat('q', d.q.length + ' / ' + v.cap); api.stat('ok', d.ok); api.stat('rj', d.rj); api.stat('w', d.wt.length ? (d.wt.reduce((a, b) => a + b, 0) / d.wt.length).toFixed(1) + ' 秒' : '0 秒');
      const st = d.busy > 0 ? ['提交任务的线程正在自己干活，暂时无法继续提交（反压）', 'purple'] : d.w.length >= v.max && d.q.length >= v.cap ? ['线程和队列都满了，新任务被拒绝', 'red'] : d.w.length > v.core ? ['队列满过，已扩容到 ' + d.w.length + ' 个线程', 'orange'] : d.q.length ? ['核心线程都在忙，新任务进队列等待', 'yellow'] : ['核心线程就够用', 'blue'];
      if (d.sy !== st[0]) { d.sy = st[0]; s.n.say.label(st[0]).tone(st[1]); }
      const need = v.rate * v.cost, m = v.cap === 0 ? '队列容量为 0（SynchronousQueue）：来一个任务就必须立刻有线程接手，直接扩到最大线程。{newCachedThreadPool} 就是这样。' : need > v.max ? '每秒需要 ' + need.toFixed(1) + ' 个线程的工作量，超过上限 ' + v.max + '。==队列再长也只是推迟拒绝，还会让每个任务等更久==。' : need <= v.core ? '根据利特尔法则，需要的线程数 = ' + v.rate + ' × ' + v.cost.toFixed(1) + ' = **' + need.toFixed(1) + '**，核心线程足够。把每秒任务数拉到 8 以上试试。' : '需要 **' + need.toFixed(1) + '** 个线程，核心线程不够。注意观察：==先等队列填满，橙色的临时线程才出现==。';
      if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- GMP ---------- */
  CS.demo('gmp', {
    title: 'Go 调度器：P 永远不闲着', size: [920, 460],
    intro: 'G 是协程，M 是系统线程，P 是执行许可证。M 必须拿到 P 才能运行 G。',
    setup(s) {
      s.d.g = {}; s.g = (id, x, y, tone = 'blue') => (s.d.g[id] = s.box(x, y, 46, 30, { label: 'G' + id, tone, size: 13.5, r: 15 }));
      s.d.px = [230, 610]; s.n.p = s.d.px.map((x, i) => s.box(x, 150, 90, 54, { label: 'P' + (i + 1), tone: 'yellow', size: 18 }));
      s.n.m = s.d.px.map((x, i) => s.host(x, 62, 'thread', { tone: 'orange', k: 1.15 })); s.n.ml = s.d.px.map((x, i) => s.text(x + 42, 62, 'M' + (i + 1), { size: 14, weight: 700, tone: 'orange', anchor: 'start' }));
      s.d.px.forEach(x => { s.line(x, 90, x, 122, { tone: 'orange', lw: 3 }); s.panel(x - 130, 206, 270, 56, ''); s.text(x - 118, 276, '本地队列', { size: 12.5, anchor: 'start', cls: 'mut' }); });
      s.panel(60, 350, 420, 84, '全局队列'); s.panel(520, 350, 360, 84, '网络轮询器（epoll）');
      s.g(1, 326, 150); s.g(2, 130, 234); s.g(3, 182, 234); s.g(4, 234, 234); s.g(5, 286, 234); s.g(6, 706, 150, 'green'); s.g(7, 510, 234, 'green'); s.g(8, 100, 400, 'gray'); s.g(9, 152, 400, 'gray');
      s.run = async (p, id) => { await s.d.g[id].to({ x: s.d.px[p] + 96, y: 150 }, 500); };
    },
    steps: [
      { t: '每个 P 有自己的队列，正在运行的在右边', d: 'M1 拿着 P1 运行 G1，M2 拿着 P2 运行 G6。取本地队列里的 G 几乎不需要加锁。本地队列最多 256 个，满了就把一半移到全局队列。', async run(s) { for (const k of [1, 6]) if (!s.instant) await s.d.g[k].pulse(2, 1.15); } },
      { t: 'G1 等网络：挂到轮询器，M 不阻塞', d: 'Go 把所有网络 I/O 都做成了非阻塞。G1 读不到数据时，运行时把它==从 M 上摘下来，交给 epoll 看着==，M1 立刻去跑 G2。写的是同步代码，实际是异步执行。', async run(s) { await s.d.g[1].to({ x: 570, y: 400 }, 700); s.d.g[1].tone('gray'); await s.run(0, 2); } },
      { t: 'G2 做系统调用：整个 M 被拖进内核', d: '读磁盘文件这类调用没法用 epoll，M1 会真的阻塞在内核里。如果 P1 跟着一起等，队列里的 G3、G4、G5 就全耽误了。', async run(s) { s.n.m[0].tone('red'); s.n.ml[0].label('M1 阻塞中').tone('red'); s.d.g[2].tone('red'); if (!s.instant) await s.n.m[0].shake(); } },
      { t: '交接：P1 转给另一个 M', d: '监控线程 sysmon 发现后，把 P1 从 M1 手里拿走，交给空闲的（或新建的）M3 继续运行。==阻塞的是线程，不是许可证==。', async run(s) { s.n.m[0].to({ x: 90, y: 62 }, 600); s.n.ml[0].to({ x: 122, y: 62 }, 600); s.d.g[2].to({ x: 90, y: 112 }, 600); await s.wait(500); const m3 = s.host(230, 62, 'thread', { tone: 'orange', k: 1.15 }), l = s.text(272, 62, 'M3', { size: 14, weight: 700, tone: 'orange', anchor: 'start' }); if (!s.instant) { l.pop(); await m3.pop(); } await s.run(0, 3); } },
      { t: 'P2 的活干完了：去偷', d: 'P2 的本地队列空了，先看全局队列和网络轮询器，都没有就随机挑一个 P，==偷走它一半的任务==。这样各个核心的负载自动均衡。', async run(s) { await s.d.g[6].out(200); await s.run(1, 7); await s.d.g[7].out(300); s.n.p[1].tone('gray'); await s.wait(200); s.n.p[1].tone('yellow'); await s.d.g[5].to({ x: 510, y: 234 }, 700); await s.run(1, 5); } },
      { t: 'G1 的数据到了，重新排队', d: '轮询器把就绪的 G1 放回队列等待执行。整个过程中系统线程只有三四个，却能照看成千上万个协程。', async run(s) { s.d.g[1].tone('blue'); await s.d.g[1].to({ x: 286, y: 234 }, 800); s.check(330, 206); } },
    ],
  });
})();
