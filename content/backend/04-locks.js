(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'locks', line: 'B', no: 4, freq: 3,
    name: '锁、CAS 与内存可见性', short: '锁与 CAS', en: 'Locks, CAS & Memory Model', kw: '竞态 volatile synchronized ReentrantLock AQS JMM happens-before 乐观锁 悲观锁 ABA 死锁 LongAdder ConcurrentHashMap 自旋 锁升级',
    sum: '一句 i++ 为什么会出错，以及从 volatile 到 AQS 的一整套解法。',
    lead: '并发 bug 的根源只有三个：==操作不是一口气完成的（原子性）、别人改了我看不见（可见性）、代码没按我写的顺序执行（有序性）==。所有锁和并发工具，都是在用不同的代价解决这三件事。',
    tldr: [
      '{i++} 是**读、改、写**三步，两个线程交错就会丢失更新。',
      'volatile 保证**可见性和有序性**，==不保证原子性==。',
      'CAS：比较并交换，一条 CPU 指令完成，失败就重试；适合**竞争不激烈**的场景。',
      'CAS 三个问题：**ABA**（加版本号）、自旋耗 CPU、只能管一个变量。',
      'synchronized 是 JVM 关键字，自动释放；ReentrantLock 是 API，支持公平、可中断、超时、多条件。',
      'AQS = 一个 {state} 整数 + 一条等待队列，ReentrantLock、Semaphore、CountDownLatch 都基于它。',
      '死锁四条件：**互斥、占有并等待、不可抢占、循环等待**；最实用的预防是==按固定顺序加锁==。',
      'ConcurrentHashMap（JDK 8）：空桶用 CAS，非空桶用 synchronized 锁住桶的头节点。',
    ],
    body: String.raw`
## i++ 为什么会少算

两个线程各加一次，结果却只加了 1。切换三种写法，看问题出在哪一步、又是怎么被挡住的。

@demo race

线程可以在**任意两条机器指令之间**被打断，而 {i++} 会编译成好几条指令。多核机器上甚至不需要打断，两个核心本来就在同时执行。

## 可见性：我改了，你却看不见

CPU 有多级缓存，编译器会把变量放进寄存器，还会调整指令顺序。这些优化在单线程里感觉不到，多线程下就会露馅。

@demo jmm

**volatile 做了两件事**：

1. 写入时立即让其他核心的缓存副本失效，读取时必须拿最新值，保证**可见性**。
2. 插入**内存屏障**，禁止它前后的读写被重排序，保证**有序性**。

最经典的考点是双重检查单例：

~~~java
class Singleton {
  private static volatile Singleton instance;      // 少了 volatile 就有隐患
  static Singleton get() {
    if (instance == null) {                        // 第一次检查：避免每次都加锁
      synchronized (Singleton.class) {
        if (instance == null)                      // 第二次检查：防止重复创建
          instance = new Singleton();              // 分配内存 → 初始化 → 赋值，后两步可能重排
      }
    }
    return instance;
  }
}
~~~

如果「赋值」被排到「初始化」前面，另一个线程在第一次检查时会看到非空的引用，==拿到一个还没初始化完的对象==。

:::deep happens-before 到底在说什么
Java 内存模型用它定义「A 的结果对 B 可见」。常用规则：同一线程内按代码顺序；**解锁先于后续对同一把锁的加锁**；**volatile 写先于后续的读**；线程 {start()} 先于线程内的动作；线程内的动作先于别人从 {join()} 返回；并且可以传递。

只要两个操作之间推导不出 happens-before 关系，又至少有一个是写，就是数据竞争，结果不可依赖。
:::

## CAS：不加锁也能安全更新

{compareAndSwap(地址, 期望旧值, 新值)}：如果内存里还是我上次看到的值，就改成新值，否则什么都不做并告诉我失败。x86 上对应 {lock cmpxchg} 一条指令，由硬件保证原子性。

@demo cas-aba

| | 悲观锁 | 乐观锁 |
|---|---|---|
| 态度 | 先假设会冲突，动手前先锁 | 先假设不会冲突，提交时再检查 |
| 实现 | synchronized、{SELECT … FOR UPDATE} | CAS、数据库版本号 |
| 冲突时 | 排队等待，让出 CPU | 失败重试，自旋消耗 CPU |
| 适合 | 写多、临界区长 | 读多写少、临界区极短 |

竞争非常激烈时，大量 CAS 失败空转。{LongAdder} 的办法是==把一个数拆成多个单元，各线程加各自的，求和时再汇总==，用空间换取更少的冲突。

## synchronized 和 ReentrantLock

| | synchronized | ReentrantLock |
|---|---|---|
| 层面 | JVM 关键字，{monitorenter} / {monitorexit} | Java 类，基于 AQS |
| 释放 | 自动，异常也会释放 | **必须在 finally 里手动 unlock** |
| 公平性 | 非公平 | 可选公平 |
| 等锁时可中断、可超时 | 不行 | {lockInterruptibly}、{tryLock(1, SECONDS)} |
| 条件队列 | 一个（wait / notify） | 多个 Condition，可以精确唤醒 |
| 可重入 | 是 | 是 |

性能上早已没有明显差距，==优先用 synchronized==，需要高级功能时再用 ReentrantLock。

:::deep 锁升级：无锁 → 轻量级 → 重量级
JDK 6 起，synchronized 不会一上来就找操作系统。没有竞争时用 CAS 把锁记录写进对象头，这是**轻量级锁**；CAS 失败会自旋一会儿；仍抢不到就膨胀为**重量级锁**，线程挂起，由操作系统唤醒。

很多资料还会讲**偏向锁**。它在 JDK 15 被默认关闭并废弃，后续版本中已移除，因为撤销成本高、维护复杂，现代应用收益很小。面试时说清楚这个版本变化会加分。
:::

## AQS：Java 并发包的地基

抽象队列同步器只有两样东西：一个 {volatile int state} 和一条双向等待队列。子类只需定义「state 怎样算抢到」。

@demo aqs

- **ReentrantLock**：state 表示重入次数，0 为空闲。
- **Semaphore**：state 是剩余许可数，减到 0 就排队。
- **CountDownLatch**：state 是倒计数，减到 0 时唤醒所有等待者，==不能重复使用==。
- **ReentrantReadWriteLock**：state 高 16 位是读锁数量，低 16 位是写锁重入数。

## 死锁

@demo deadlock

破坏任何一个条件即可：

- **循环等待**：所有代码==按同一顺序==获取锁，比如转账时总是先锁账号小的。最常用。
- **占有并等待**：一次性申请全部资源。
- **不可抢占**：用 {tryLock} 加超时，拿不到就释放已有的锁，随机等一会儿重试。

排查：{jstack} 会直接打印 {Found one Java-level deadlock} 和互相等待的线程；MySQL 会自动检测并回滚代价较小的事务，详情看 {SHOW ENGINE INNODB STATUS}。

## ConcurrentHashMap 怎么做到又快又安全

| | JDK 7 | JDK 8 起 |
|---|---|---|
| 结构 | 16 个 Segment，每段一把锁 | 数组 + 链表 + 红黑树 |
| 锁粒度 | 段 | **单个桶** |
| 写入 | 锁住整段 | 空桶直接 CAS；非空桶 synchronized 锁头节点 |
| 读取 | 基本不加锁 | 完全不加锁，靠 volatile |
| 扩容 | 段内单线程 | **多个线程一起搬** |

- 链表长度达到 8 **且**数组长度不小于 64 才转红黑树，否则优先扩容；退化到 6 时变回链表。
- {size()} 是近似值，用类似 LongAdder 的分段计数。
- 键和值都==不允许 null==：并发环境下 {get} 返回 null 时，无法区分是没有这个键，还是值就是 null。
- 单个方法原子，组合起来不原子。「先查再放」要用 {putIfAbsent} 或 {computeIfAbsent}。
`,
    myths: [
      { s: 'volatile 修饰的 count 变量，多线程执行 count++ 是安全的。', v: false, w: 'volatile 只保证每次读到最新值，但 count++ 是读、改、写三步，中间仍会被别的线程插入。要用 AtomicInteger、LongAdder 或加锁。' },
      { s: '乐观锁不加锁，所以性能一定比悲观锁好。', v: false, w: '冲突多时，大量重试比排队更浪费。临界区较长、写冲突频繁时，悲观锁总吞吐反而更高。' },
      { s: '线程调用 sleep() 时会释放自己持有的锁。', v: false, w: 'sleep 只让出 CPU，**不释放锁**。{wait()} 才会释放锁，而且必须在 synchronized 块里调用，并放在 while 循环中检查条件，防止虚假唤醒。' },
      { s: '公平锁更合理，应该默认使用。', v: false, w: '公平锁要严格排队，每次都涉及线程唤醒和切换，吞吐明显更低。非公平锁允许刚到的线程直接抢，省掉一次切换，所以是默认选择。' },
    ],
    qa: [
      { lv: 3, q: 'volatile 的作用和原理是什么？', a: '保证可见性和有序性，不保证原子性。写 volatile 变量时，JVM 插入内存屏障，把修改刷新出去，并通过缓存一致性协议（如 MESI）让其他核心的副本失效；屏障同时禁止指令重排。适合做状态标志、双重检查单例。', f: [
        { q: '已经有 MESI 缓存一致性协议了，为什么还需要 volatile？', a: '两个原因。一是编译器可能把变量优化进寄存器，根本不去访问缓存；二是 CPU 有写缓冲区和失效队列，写入不会立刻对其他核心可见。MESI 保证缓存行最终一致，内存屏障才保证==在这一刻之前的写已经生效==。' },
        { q: 'i++ 用什么替代？', a: '低竞争用 AtomicInteger；高并发统计用 LongAdder（{sum()} 不是强一致快照）；需要和其他变量一起保持一致时用锁。' },
      ] },
      { lv: 3, q: 'synchronized 和 ReentrantLock 有什么区别？', a: '前者是关键字，由 JVM 实现，自动释放；后者是类，基于 AQS，必须手动释放。ReentrantLock 额外支持公平锁、可中断、超时尝试、多个条件队列。都是可重入的。没有特殊需求优先用 synchronized。', f: [
        { q: '什么是可重入？为什么需要？', a: '同一线程可以重复获取自己已持有的锁，内部用计数器记录次数。否则一个同步方法调用另一个同步方法就会自己把自己锁死，递归和继承场景也无法使用。' },
        { q: 'ReentrantLock 非公平锁是怎么「插队」的？', a: '新来的线程不管队列里有没有人，先直接 CAS 抢一次，抢不到才排队。而一旦进了队列，就仍然按先后顺序唤醒。' },
      ] },
      { lv: 3, q: '什么是死锁？怎么避免和排查？', a: '多个线程互相等待对方持有的资源，谁都无法继续。四个必要条件：互斥、占有并等待、不可抢占、循环等待。\n\n预防：固定加锁顺序、缩小锁范围、使用带超时的 tryLock、一次性申请。\n\n排查：jstack 或 arthas {thread -b}；数据库看死锁日志。', f: [
        { q: '活锁和饥饿是什么？', a: '**活锁**：线程没有阻塞，但一直在互相谦让、重试，没有进展，加随机退避解决。**饥饿**：某个线程长期得不到资源，比如非公平锁下运气不好，或优先级过低。' },
      ] },
      { lv: 2, q: 'CAS 是什么？有什么问题？', a: '比较并交换，由 CPU 指令保证原子性，是乐观锁的基础。问题：\n\n- **ABA**：值被改成 B 又改回 A，CAS 察觉不到。用版本号，如 {AtomicStampedReference}\n- **自旋开销**：竞争激烈时 CPU 空转\n- **单变量**：多个变量要封装成一个对象用 AtomicReference，或者加锁', f: [
        { q: 'ABA 在实际业务中真的会出问题吗？', a: '单纯的计数器不会，因为只关心值。涉及引用和结构时会，比如无锁栈：弹出 A 时 A 的 next 已经变了，CAS 却成功，导致链表指向已释放的节点。账户余额场景也应当用版本号，而不是比较余额。' },
      ] },
      { lv: 2, q: 'AQS 的原理是什么？', a: '用一个 volatile 的 state 表示同步状态，用 CAS 修改；抢锁失败的线程封装成节点进入双向队列，并用 {LockSupport.park} 挂起；释放时唤醒后继节点。采用模板方法模式，子类只实现 {tryAcquire} / {tryRelease}（独占）或 {tryAcquireShared} / {tryReleaseShared}（共享）。' },
      { lv: 2, q: 'ConcurrentHashMap 在 JDK 8 中是怎么保证线程安全的？', a: '- 桶为空：用 CAS 放入首个节点\n- 桶非空：synchronized 锁住该桶的头节点再操作\n- 读操作：节点的 val 和 next 都是 volatile，无需加锁\n- 扩容：用 ForwardingNode 标记已迁移的桶，其他线程遇到会帮忙一起迁移', f: [
        { q: 'HashMap 在多线程下会有什么问题？', a: 'JDK 7 头插法扩容时可能形成环形链表，导致 {get} 死循环，CPU 100%。JDK 8 改成尾插法，不再成环，但仍会丢数据、size 不准。' },
      ] },
    ],
    refs: [['JSR-133 FAQ：Java 内存模型', 'https://www.cs.umd.edu/~pugh/java/memoryModel/jsr-133-faq.html'], ['JEP 374：弃用偏向锁', 'https://openjdk.org/jeps/374'], ['The java.util.concurrent Synchronizer Framework（Doug Lea）', 'https://gee.cs.oswego.edu/dl/papers/aqs.pdf'], ['The Go Memory Model', 'https://go.dev/ref/mem']],
  });

  /* ---------- 竞态 ---------- */
  CS.demo('race', {
    title: '两个线程各执行一次 i++', size: o => [920, o.m === 'cas' ? 460 : 400],
    options: [{ key: 'm', label: '写法', choices: [['no', '不加锁'], ['lock', '加锁'], ['cas', 'CAS']] }],
    intro: '初始值 i = 0，正确结果应该是 2。',
    setup(s) {
      s.n.mem = s.box(460, 90, 150, 76, { label: 'i = 0', sub: '主内存', tone: 'yellow', size: 24, subMono: false });
      s.n.a = s.host(130, 90, 'thread', { label: '线程 A', tone: 'blue', k: 1.3 }); s.n.b = s.host(790, 90, 'thread', { label: '线程 B', tone: 'orange', k: 1.3 });
      s.n.ra = s.box(130, 192, 170, 38, { label: '寄存器：–', tone: 'blue', size: 14.5, mono: true }); s.n.rb = s.box(790, 192, 170, 38, { label: '寄存器：–', tone: 'orange', size: 14.5, mono: true });
      s.line(40, 236, 880, 236, { lw: 1.2 }); s.d.y = 262; s.d.k = 0;
      s.op = async (w, t, tone) => { s.d.k++; const x = w === 'a' ? 130 : 790; s.text(460, s.d.y, '时刻 ' + s.d.k, { size: 12.5, cls: 'mut' }); const b = s.box(x, s.d.y, 220, 26, { label: t, tone: tone || (w === 'a' ? 'blue' : 'orange'), size: 13.5, mono: true, r: 4 }); s.d.y += 30; if (!s.instant) await b.pop(220); };
      s.rd = async (w, v) => { const h = s.n[w]; await s.fly(s.n.mem, s.n['r' + w], { label: String(v), tone: 'yellow', ms: 500 }); s.n['r' + w].label('寄存器：' + v); };
      s.wr = async (w, v) => { await s.fly(s.n['r' + w], s.n.mem, { label: String(v), tone: w === 'a' ? 'blue' : 'orange', ms: 500 }); s.n.mem.label('i = ' + v); if (!s.instant) await s.n.mem.pulse(1); };
    },
    steps: o => ({
      no: [
        { t: 'A 读到 0', d: '第一步：把内存里的 i 读进自己的寄存器。', async run(s) { await s.op('a', '读 i → 0'); await s.rd('a', 0); } },
        { t: 'B 也读到 0', d: 'A 还没来得及写回，B 就来读了。', async run(s) { await s.op('b', '读 i → 0'); await s.rd('b', 0); } },
        { t: '各自加 1，都得到 1', d: '两个线程都以为自己是第一个。', async run(s) { await s.op('a', '0 + 1 = 1'); s.n.ra.label('寄存器：1'); await s.op('b', '0 + 1 = 1'); s.n.rb.label('寄存器：1'); } },
        { t: '先后写回，A 的结果被覆盖', d: '最终 i = 1，==少了一次==。这叫**丢失更新**。它只在特定交错顺序下发生，所以测试时往往一切正常，上线后偶尔出错。', async run(s) { await s.wr('a', 1); await s.wr('b', 1); s.n.mem.tone('red'); s.text(460, 154, '应该是 2', { size: 16, weight: 700, tone: 'red' }); } },
      ],
      lock: [
        { t: 'A 先拿到锁', d: '锁保证同一时刻只有一个线程在执行这段代码。', async run(s) { s.n.lk = s.host(320, 90, 'lock', { label: 'A 持有', tone: 'blue', k: 1 }); if (!s.instant) await s.n.lk.pop(); await s.op('a', 'lock()'); } },
        { t: 'B 来晚了，只能等', d: 'B 被挂起，让出 CPU。==读、改、写三步变成了一个不可分割的整体==。', async run(s) { await s.op('b', 'lock() 阻塞', 'gray'); s.n.b.tone('gray'); await s.rd('a', 0); s.n.ra.label('寄存器：1'); await s.wr('a', 1); await s.op('a', 'i++，unlock()'); } },
        { t: 'A 释放，B 接着来', d: '释放锁时会把修改刷新到主内存，B 加锁后一定能读到最新值 1。所以锁==同时保证了原子性和可见性==。', async run(s) { s.n.lk.to({ x: 600 }, 500); s.n.lk.label('B 持有').tone('orange'); s.n.b.tone('orange'); await s.rd('b', 1); s.n.rb.label('寄存器：2'); await s.wr('b', 2); await s.op('b', 'i++，unlock()'); s.n.mem.tone('green'); } },
        { t: '结果正确，代价是排队', d: '线程挂起和唤醒要进内核，约几微秒。临界区越短越好，不要在锁里做网络请求。', async run(s) { s.check(560, 60); } },
      ],
      cas: [
        { t: '两个线程都读到 0', d: '不加锁，大家随便读。', async run(s) { await s.op('a', '读 i → 0'); s.rd('a', 0); await s.op('b', '读 i → 0'); await s.rd('b', 0); } },
        { t: 'A：如果还是 0，就改成 1', d: '比较和写入由一条 CPU 指令完成，中间不可能插入别的操作。内存里确实是 0，成功。', async run(s) { await s.op('a', 'CAS(0 → 1) 成功', 'green'); await s.wr('a', 1); } },
        { t: 'B：如果还是 0，就改成 1', d: '内存里已经是 1 了，和期望的 0 不符，==失败，什么都不改==。B 知道有人抢先了一步。', async run(s) { await s.op('b', 'CAS(0 → 1) 失败', 'red'); await s.fly(s.n.rb, s.n.mem, { label: '0 ≠ 1', tone: 'red', ms: 500, lost: 0.8 }); } },
        { t: 'B 重新读取，再试一次', d: '读到 1，尝试改成 2，成功。这个「失败就重来」的循环叫**自旋**。', async run(s) { await s.op('b', '重读 i → 1'); await s.rd('b', 1); await s.op('b', 'CAS(1 → 2) 成功', 'green'); await s.wr('b', 2); s.n.mem.tone('green'); s.check(560, 60); } },
      ],
    }[o.m]),
  });

  /* ---------- 可见性 ---------- */
  CS.demo('jmm', {
    title: '主线程改了 running，工作线程却停不下来', size: [920, 430],
    options: [{ key: 'm', label: 'running 变量', choices: [['no', '普通变量'], ['vo', 'volatile']] }],
    intro: '工作线程执行 while (running) { }，主线程想让它停下。',
    setup(s, o) {
      s.n.a = s.host(190, 76, 'cpu', { label: '核心 1：工作线程', tone: 'blue', k: 1.25 }); s.n.b = s.host(730, 76, 'cpu', { label: '核心 2：主线程', tone: 'orange', k: 1.25 });
      s.n.ca = s.box(190, 212, 230, 60, { label: 'running = true', sub: '寄存器 / 缓存里的副本', tone: 'blue', mono: true, subMono: false }); s.n.cb = s.box(730, 212, 230, 60, { label: '（空）', sub: '寄存器 / 缓存里的副本', tone: 'orange', mono: true, subMono: false });
      s.n.m = s.box(460, 362, 300, 62, { label: 'running = true', sub: '主内存', tone: 'yellow', mono: true, subMono: false });
      s.link(s.n.ca, s.n.m, { dash: true }); s.link(s.n.cb, s.n.m, { dash: true }); s.n.say = s.text(190, 280, '', { size: 14, weight: 700 });
    },
    steps: o => [
      { t: '工作线程把变量读进来', d: '循环执行几万次后，即时编译器发现循环体里没有人修改 running，' + (o.m === 'no' ? '于是==把它提到循环外只读一次==，之后一直用寄存器里的副本。' : '但它被声明为 volatile，编译器不敢做这种优化。'), async run(s) { await s.fly(s.n.m, s.n.ca, { label: 'true', tone: 'yellow', ms: 700 }); s.n.say.label('循环中…').tone('blue'); if (!s.instant) await s.n.a.pulse(3, 1.08); } },
      { t: '主线程把它改成 false', d: o.m === 'no' ? '修改先停留在核心 2 自己的写缓冲区或缓存里，之后才到主内存。' : '写 volatile 变量后插入**内存屏障**，强制把修改刷新出去。', async run(s) { s.n.cb.label('running = false'); await s.fly(s.n.cb, s.n.m, { label: 'false', tone: 'orange', ms: o.m === 'no' ? 1200 : 600 }); s.n.m.label('running = false'); } },
      o.m === 'no'
        ? { t: '工作线程毫不知情，永远循环', d: '主内存已经变了，但它==再也没有去看过==。单步调试或加一句打印时 bug 往往消失，因为打印内部有锁，顺带刷新了内存，这让问题更难排查。', async run(s) { s.n.ca.tone('red'); s.n.say.label('还是 true，停不下来').tone('red'); if (!s.instant) { await s.n.a.pulse(2, 1.08); await s.n.a.shake(); } } }
        : { t: '其他核心的副本立即失效', d: '缓存一致性协议通知核心 1：你那份作废了。', async run(s) { await s.fly(s.n.m, s.n.ca, { label: '失效', tone: 'red', ms: 600 }); s.n.ca.label('（已失效）').tone('gray'); } },
      o.m === 'no'
        ? { t: '怎么修', d: '加 volatile；或使用 {AtomicBoolean}；或用标准的中断机制 {Thread.interrupt()}。Go 里对应的是 {context} 取消或关闭 channel，不要裸读一个共享的布尔变量。', async run(s) { await s.wait(200); } }
        : { t: '下一次循环必须重新读取', d: '读到 false，循环结束。注意：volatile 解决了「看得见」，但==解决不了「读改写」被打断==，{count++} 依然不安全。', async run(s) { await s.fly(s.n.m, s.n.ca, { label: 'false', tone: 'yellow', ms: 700 }); s.n.ca.label('running = false').tone('green'); s.n.say.label('退出循环').tone('green'); s.check(250, 40); } },
    ],
  });

  /* ---------- ABA ---------- */
  CS.demo('cas-aba', {
    title: 'ABA：值没变，但事情已经变了', size: [920, 400],
    options: [{ key: 'm', label: '做法', choices: [['no', '只比较值'], ['ver', '带版本号']] }],
    intro: '一个无锁栈，栈顶是 A，下面依次是 B、C。线程 1 想弹出 A。',
    setup(s, o) {
      s.n.t1 = s.host(110, 90, 'thread', { label: '线程 1', tone: 'blue', k: 1.2 }); s.n.t2 = s.host(810, 90, 'thread', { label: '线程 2', tone: 'orange', k: 1.2 });
      s.n.top = s.box(300, 190, 130, 44, { label: 'top', sub: o.m === 'ver' ? '版本 1' : null, tone: 'yellow', size: 15 });
      s.d.nd = {}; ['A', 'B', 'C'].forEach((k, i) => { s.d.nd[k] = s.box(460 + i * 120, 190, 70, 48, { label: k, tone: 'gray', size: 18 }); });
      s.d.ar = {}; s.lnk = async (a, b, k) => { if (s.d.ar[k]) s.d.ar[k].remove(); s.d.ar[k] = b ? await s.arrow(a, b, { tone: 'ink', ms: 300 }) : null; };
      s.n.p1 = s.text(110, 166, '', { size: 13.5, mono: true, weight: 600 }); s.n.res = s.text(460, 356, '', { size: 16, weight: 700 }); s.d.ver = 1;
      return Promise.all([s.lnk(s.n.top, s.d.nd.A, 't'), s.lnk(s.d.nd.A, s.d.nd.B, 'ab'), s.lnk(s.d.nd.B, s.d.nd.C, 'bc')]);
    },
    steps: o => {
      const bump = s => { s.d.ver++; if (o.m === 'ver') s.n.top.sub('版本 ' + s.d.ver); };
      return [
        { t: '线程 1：记下 top = A，下一个是 B', d: '它准备执行 {CAS(top, A, B)}，==就在这时被切走了==。', async run(s) { await s.fly(s.n.top, s.n.t1, { label: 'A，next = B', tone: 'yellow', ms: 700 }); s.n.p1.label(o.m === 'ver' ? '期望 A@1 → B' : '期望 A → B').tone('blue'); s.n.t1.dim(0.4); } },
        { t: '线程 2：弹出 A，再弹出 B', d: '两次正常操作，栈里只剩 C。B 已经被释放。', async run(s) { await s.lnk(s.n.top, s.d.nd.B, 't'); bump(s); await s.d.nd.A.to({ y: 100 }, 400); await s.lnk(null, null, 'ab'); await s.lnk(null, null, 'bc'); await s.d.nd.B.to({ y: 290 }, 400); s.d.nd.B.tone('red').label('B').dim(0.5); await s.lnk(s.n.top, s.d.nd.C, 't'); bump(s); } },
        { t: '线程 2：又把 A 压回栈顶', d: '现在 top 又等于 A 了，但 A 的下一个是 **C**，不再是 B。', async run(s) { await s.d.nd.A.to({ y: 190 }, 400); await s.lnk(s.d.nd.A, s.d.nd.C, 'ab'); await s.lnk(s.n.top, s.d.nd.A, 't'); bump(s); } },
        o.m === 'no'
          ? { t: '线程 1 醒来：top 还是 A，CAS 成功', d: '它把 top 指向了**已经释放的 B**。==C 丢失了，栈指向一块无效内存==。值确实和期望一样，但世界已经变过了。', async run(s) { s.n.t1.show(); await s.fly(s.n.t1, s.n.top, { label: 'CAS(A → B)', tone: 'blue', ms: 800 }); await s.lnk(s.n.top, s.d.nd.B, 't'); s.d.nd.B.show(); s.n.top.tone('red'); s.n.res.label('栈被破坏：C 丢失，top 指向已释放的 B').tone('red'); } }
          : { t: '线程 1 醒来：值相同，版本不同', d: '期望的是 {A@1}，现在是 {A@4}，CAS 失败，重新读取后再试。这就是 {AtomicStampedReference} 和数据库 {WHERE version = 1} 的原理。', async run(s) { s.n.t1.show(); await s.fly(s.n.t1, s.n.top, { label: 'CAS(A@1 → B)', tone: 'blue', ms: 800, lost: 0.85 }); s.n.res.label('版本 1 ≠ 4，拒绝修改，重新来过').tone('green'); s.check(230, 150); } },
      ];
    },
  });

  /* ---------- AQS ---------- */
  CS.demo('aqs', {
    title: 'ReentrantLock 背后的 AQS', size: [920, 420],
    options: [{ key: 'm', label: '类型', choices: [['un', '非公平锁（默认）'], ['fair', '公平锁']] }],
    intro: 'state = 0 表示没人持有锁。',
    setup(s) {
      s.n.st = s.box(200, 76, 150, 60, { label: 'state = 0', tone: 'yellow', size: 18, mono: true }); s.n.ow = s.box(400, 76, 190, 60, { label: '持有者：无', tone: 'gray', size: 15 });
      s.panel(60, 210, 800, 120, '等待队列（双向链表，先进先出）'); s.n.hd = s.box(130, 278, 84, 44, { label: 'head', sub: null, tone: 'gray', size: 14 }); s.d.q = [];
      s.n.say = s.text(460, 380, '', { size: 15.5, weight: 700 });
      s.th = (id, x, y, tone = 'blue') => s.host(x, y, 'thread', { label: id, tone, k: 1.05 });
      s.enq = async (id, from) => { const x = 270 + s.d.q.length * 150; const n = s.box(from[0], from[1], 100, 44, { label: id, tone: 'orange', size: 15 }); await n.to({ x, y: 278 }, 700); s.d.q.push({ id, n }); const a = await s.arrow([x - 78, 278], [x - 52, 278], { tone: 'ink', pad: 0, ms: 160 }); s.d.q[s.d.q.length - 1].a = a; };
      s.hold = (id, k) => { s.n.st.label('state = ' + k); s.n.ow.label('持有者：' + (id || '无')).tone(id ? 'green' : 'gray'); };
    },
    steps: o => [
      { t: 'T1 来了：CAS 把 state 从 0 改成 1', d: '成功即拿到锁，并记录持有者是自己。没有竞争时，==加锁只需要一次 CAS==，非常快。', async run(s) { s.n.t1 = s.th('T1', 640, 80); await s.fly(s.n.t1, s.n.st, { label: 'CAS(0 → 1)', tone: 'blue', ms: 700 }); s.hold('T1', 1); } },
      { t: 'T1 再次加锁：重入', d: '发现持有者就是自己，直接 state + 1，不需要 CAS。释放时要减到 0 才算真正释放，所以==lock 几次就要 unlock 几次==。', async run(s) { await s.fly(s.n.t1, s.n.st, { label: '重入 +1', tone: 'blue', ms: 600 }); s.hold('T1', 2); await s.wait(300); await s.fly(s.n.t1, s.n.st, { label: 'unlock −1', tone: 'gray', ms: 600 }); s.hold('T1', 1); } },
      { t: 'T2、T3 抢锁失败，入队并挂起', d: '包装成节点挂到队尾，前驱是头节点时再试一次，还不行就用 {LockSupport.park()} 挂起，不再消耗 CPU。', async run(s) { await s.fly([640, 160], s.n.st, { label: 'T2：CAS 失败', tone: 'red', ms: 600, lost: 0.9 }); await s.enq('T2', [640, 160]); await s.enq('T3', [780, 160]); s.n.say.label('T2、T3 挂起中').tone('orange'); } },
      { t: 'T1 释放锁，准备唤醒 T2', d: 'state 减到 0，清空持有者，然后唤醒队列里的第一个线程。从唤醒到 T2 真正开始运行，==要经过一次线程调度，约几微秒==。', async run(s) { await s.fly(s.n.t1, s.n.st, { label: 'unlock', tone: 'green', ms: 500 }); s.hold(null, 0); s.n.t1.dim(0.3); const q = s.d.q[0]; q.n.tone('yellow'); if (!s.instant) await q.n.pulse(2, 1.08); s.n.say.label('unpark(T2)').tone('yellow'); } },
      o.m === 'un'
        ? { t: 'T4 恰好此时到来，直接抢走', d: '非公平锁允许新来的线程先 CAS 一次。T4 正在 CPU 上运行，不需要唤醒，抢到就能干活，==把 T2 醒来的那段空档利用起来了==，整体吞吐更高。T2 醒来发现没抢到，只好继续睡。', async run(s) { s.n.t4 = s.th('T4', 820, 80, 'purple'); if (!s.instant) await s.n.t4.pop(); await s.fly(s.n.t4, s.n.st, { label: 'CAS(0 → 1)', tone: 'purple', ms: 500 }); s.hold('T4（插队）', 1); s.d.q[0].n.tone('orange'); s.n.say.label('T2 被插队，继续等待').tone('red'); } }
        : { t: 'T4 到来：看到队列里有人，乖乖排队', d: '公平锁先调用 {hasQueuedPredecessors()}，有人在等就直接入队。不会饿死，但每次交接都要付出线程切换的代价。', async run(s) { await s.enq('T4', [780, 160]); const q = s.d.q[0]; await q.n.to({ x: 560, y: 76 }, 600); s.hold('T2', 1); s.d.q.forEach(x => x.a.out(100)); q.n.out(300); await Promise.all(s.d.q.slice(1).map((x, i) => x.n.to({ x: 270 + i * 150 }, 400))); for (let i = 0; i < s.d.q.length - 1; i++) await s.arrow([192 + i * 150, 278], [218 + i * 150, 278], { tone: 'ink', pad: 0, ms: 160 }); s.n.say.label('严格先来后到').tone('green'); } },
    ],
  });

  /* ---------- 死锁 ---------- */
  CS.demo('deadlock', {
    title: '互相转账引发的死锁', size: [920, 400],
    options: [{ key: 'm', label: '加锁顺序', choices: [['bad', '先锁自己'], ['ok', '先锁编号小的']] }],
    intro: '线程 1 执行「A 转给 B」，线程 2 同时执行「B 转给 A」。',
    setup(s) {
      s.n.t1 = s.host(150, 200, 'thread', { label: '线程 1：A → B', tone: 'blue', k: 1.3 }); s.n.t2 = s.host(770, 200, 'thread', { label: '线程 2：B → A', tone: 'orange', k: 1.3 });
      s.n.a = s.host(460, 80, 'lock', { label: '账户 A 的锁', tone: 'gray', k: 1.3 }); s.n.b = s.host(460, 290, 'lock', { label: '账户 B 的锁', tone: 'gray', k: 1.3 });
      s.n.say = s.text(460, 190, '', { size: 16, weight: 700, cls: 'halo' });
      s.own = (t, l) => { s.n[l].tone(t === 't1' ? 'blue' : 'orange'); return s.arrow(s.n[l], s.n[t], { tone: t === 't1' ? 'blue' : 'orange', label: '已持有', lw: 3 }); };
      s.want = (t, l) => s.arrow(s.n[t], s.n[l], { tone: 'red', dash: true, label: '等待' });
    },
    steps: o => o.m === 'bad' ? [
      { t: '两个线程各自锁住转出账户', d: '线程 1 锁 A，线程 2 锁 B，互不冲突，都成功了。', async run(s) { await Promise.all([s.own('t1', 'a'), s.own('t2', 'b')]); } },
      { t: '再去锁转入账户', d: '线程 1 要 B，但 B 在线程 2 手里；线程 2 要 A，但 A 在线程 1 手里。', async run(s) { await s.want('t1', 'b'); await s.want('t2', 'a'); } },
      { t: '形成一个环，谁都走不动', d: '沿着箭头走一圈能回到起点，这就是**循环等待**。没有外力干预，会永远等下去，后续所有涉及这两个账户的请求也会堆积。', async run(s) { s.n.say.label('死锁').tone('red'); if (!s.instant) { s.n.t1.shake(); await s.n.t2.shake(); } } },
    ] : [
      { t: '约定：不管转账方向，都先锁 A 再锁 B', d: '按账户编号排序后加锁。线程 1 先到，拿到 A。', async run(s) { await s.own('t1', 'a'); } },
      { t: '线程 2 也要先锁 A，于是等待', d: '关键在这里：==它在等待时手里没有 B==，所以不会卡住别人。', async run(s) { s.d.w = await s.want('t2', 'a'); } },
      { t: '线程 1 顺利拿到 B，完成转账', d: '没有环，必然有人能推进。', async run(s) { s.d.o = await s.own('t1', 'b'); s.n.say.label('A −100，B +100').tone('green'); s.check(230, 150); } },
      { t: '释放后线程 2 继续', d: '代价只是一点等待。数据库里也一样：==批量更新时先按主键排序==，能避免大部分死锁。', async run(s) { s.n.a.tone('orange'); s.n.b.tone('orange'); s.d.w.out(200); s.d.o.out(200); await Promise.all([s.arrow(s.n.b, s.n.t2, { tone: 'orange', label: '已持有', lw: 3 }), s.arrow(s.n.a, s.n.t2, { tone: 'orange', label: '已持有', lw: 3 })]); s.n.say.label('两笔转账都完成'); s.check(840, 150); } },
    ],
  });
})();
