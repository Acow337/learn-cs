(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'os-sync', line: 'O', no: 5, freq: 3,
    name: '同步与互斥：别踩到对方的脚', short: '同步与互斥', en: 'Synchronization & Mutual Exclusion', kw: '临界区 信号量 PV 操作 互斥锁 自旋锁 管程 条件变量 虚假唤醒 生产者消费者 读者写者 futex 优先级反转 优先级继承 RCU Hoare Mesa 忙等',
    sum: '多个人同时动一份数据，靠什么保证不乱。从信号量、管程讲到 Linux 锁的真面目 futex。',
    lead: '同步其实是两个问题。一个是==互斥==：同一时刻只许一个人动。另一个是==先后==：你得等我做完再开始。操作系统给的工具就几样：锁、信号量、条件变量，难的是用对。',
    tldr: [
      '临界区要满足：空闲让进、忙则等待、有限等待，最好还能**让权等待**（等不到就睡，别空转）。',
      '信号量 = 一个整数 + 一条等待队列。P 减一，不够就睡；V 加一，有人等就叫醒。',
      '初值决定用途：1 是互斥，N 是 N 个资源，0 是「等你做完我再走」。',
      '生产者消费者：==先 P 资源，再 P 锁==。反过来会抱着锁睡觉，直接死锁。',
      '条件变量的检查必须写在 **while** 里：被叫醒只说明「可能好了」，轮到你时也许又被别人拿走了。',
      '读写锁的策略决定谁会饿死；临界区很短时，它未必比普通锁快。',
      'Linux 的锁靠 **futex**：没人抢时全在用户态，==只有真的要等，才进内核睡觉==。',
      '优先级反转：高优先级被低优先级手里的锁拖住，又被中优先级插队。解法是**优先级继承**。',
    ],
    body: String.raw`
## 临界区：同一时刻只许一个人进

会动到共享数据的那段代码叫临界区。一个合格的进门规矩要满足四条：

| 要求 | 意思 | 不满足会怎样 |
|---|---|---|
| 空闲让进 | 里面没人，就该让进 | 白白浪费 |
| 忙则等待 | 里面有人，就得等 | 数据被改乱 |
| 有限等待 | 不能让谁无限等下去 | 有人饿死 |
| 让权等待 | 等的时候把 CPU 让出来 | 空转烧 CPU |

前三条是必须的，最后一条是「最好有」，自旋锁就故意不满足它。

靠什么实现？单核上关掉中断就行，但只有内核能这么做，多核上也不管用。真正的地基是 CPU 提供的==原子指令==：在一条指令里完成「看一眼并改掉」，中间谁也插不进来。交换和比较交换的细节在[锁与 CAS](#locks) 那一站。

## 信号量：一个整数，加一条等待队列

只有两个动作：

- **P**（{wait}）：减一。不够减，就去队列里睡觉。
- **V**（{post}）：加一。有人在睡，就叫醒一个。

同一个东西，初值不同，用途就不同：

| 初值 | 用途 | 例子 |
|---|---|---|
| 1 | 互斥 | 同一时刻只许一个人进 |
| N | 数资源 | 连接池还剩几条连接 |
| 0 | 定先后 | 主线程 P，等工作线程做完后 V |

生产者消费者问题把三种用法一次用全。先看正确的走法，再看两种常见的错误：

@demo os-prodcons

~~~c 环形缓冲区，容量 N
sem_t empty, full;              // 初值分别是 N 和 0
pthread_mutex_t mutex;

void put(item x) {
    sem_wait(&empty);           // 先占一个空位，没有就睡
    pthread_mutex_lock(&mutex);
    buf[in] = x;  in = (in + 1) % N;
    pthread_mutex_unlock(&mutex);
    sem_post(&full);            // 报告：多了一件产品
}

item get(void) {
    sem_wait(&full);            // 先占一件产品，没有就睡
    pthread_mutex_lock(&mutex);
    item x = buf[out];  out = (out + 1) % N;
    pthread_mutex_unlock(&mutex);
    sem_post(&empty);           // 报告：多了一个空位
    return x;
}
~~~

## 管程和条件变量：把「锁」和「等」绑在一起

信号量太灵活，P 和 V 散在各处，少写一个就出事。**管程**把共享数据、锁和等待队列包成一个整体：进门自动加锁，出门自动解锁；条件不满足就在里面的等待区睡下。Java 的 {synchronized} 加 {wait} / {notify} 就是一个管程。

关键动作是 {wait()}：它==一口气做完两件事，放开锁、去睡觉==。如果分成两步，刚放开锁还没睡下时别人发来通知，这个通知就丢了。

@demo os-monitor

:::key 为什么必须是 while
被叫醒的线程并没有立刻拿到锁，它只是回到门口重新排队。等真正进门时，条件可能又被别人改掉了。而且规范允许**虚假唤醒**，也就是没人通知，它自己醒了。用 {while} 再查一遍，两种情况都能挡住。
:::

:::deep 其实历史上有两种管程
Hoare 提出的版本里，发通知的人会==当场让位==，被叫醒的人立刻运行，条件一定还成立，用 {if} 就够。但实现起来要多切换两次。后来 Mesa 语言改成「只提个醒，你自己再确认」，简单又高效，今天的 Java、POSIX、Go 全都是 Mesa 语义。
:::

## 读者写者：大家一起看，一个人改

读和读不冲突，完全可以同时进行；写必须独占。难点在于==读者源源不断时，写者什么时候能进==。

@demo os-rw

| 策略 | 规则 | 谁会吃亏 |
|---|---|---|
| 读优先 | 只要没人在写，读者就能进 | 写者可能饿死 |
| 写优先 | 有写者在等，新来的读者就得排队 | 读者可能饿死 |
| 公平 | 按到达顺序 | 并发度低一些 |

现实里的选择：Linux 的 {pthread_rwlock} 默认偏向读者；Go 的 {RWMutex} 在有写者等待时会挡住新读者；Java 的 {ReentrantReadWriteLock} 可以选公平或非公平。

:::deep 读到飞起的 RCU
内核里有大量「几乎只读」的数据，比如路由表。连读写锁都嫌慢，因为每个读者都要改一次计数，多核之间来回抢同一条缓存行。**RCU** 让读者完全不加锁：写者先复制一份改好，再把指针一次性换过去，==等所有正在看旧版本的人都看完==，才释放旧数据。代价是写得慢，而且读者可能看到稍旧的版本。
:::

## 自旋还是睡觉

| | 自旋锁 | 互斥锁 |
|---|---|---|
| 等不到时 | 原地空转，反复试 | 睡觉，让出 CPU |
| 代价 | 白烧 CPU | 两次上下文切换，每次一到几微秒 |
| 适合 | 临界区极短，持有者正在别的核上跑 | 临界区较长，或里面要等 I/O |
| 能在中断里用吗 | 能 | 不能，因为会睡 |

判断标准很朴素：==预计等的时间比两次切换还短，就转一会儿；否则去睡==。实际的锁多半两样都占：先转几圈，拿不到再睡。Linux 内核的互斥锁就是这样，而且只在持有者正跑着的时候才转。

## 拆开一把 Linux 锁：futex

早年的锁每次都要进内核，太贵。2003 年的 2.6 内核带来了 **futex**（快速用户态互斥量），思路是：锁就是一个普通的整数，==没人抢时内核根本不知道它的存在==。

@demo os-futex

{pthread_mutex}、Java 线程挂起用的 {LockSupport.park}、Go 运行时在 Linux 上的线程休眠，最底下都是它。所以「加锁很慢」这个印象并不准确，慢的是**抢锁**。

## 优先级反转：火星上的反复重启

1997 年，火星探路者号着陆后不久就开始反复重启。原因是一个教科书级的并发问题：

@demo os-prio-inv

高优先级任务在等低优先级任务手里的锁，这本来很快就能结束；但中优先级任务插了进来，它和锁毫无关系，却让低优先级任务一直得不到 CPU，等于==间接压住了最高优先级的任务==。工程师从地球上远程打开了那把锁的**优先级继承**选项，问题就消失了。
`,
    myths: [
      { s: '初值为 1 的信号量，和互斥锁完全是一回事。', v: false, w: '效果相近，但互斥锁有**主人**：谁加锁谁解锁，所以能支持可重入、优先级继承和错误检查。信号量没有主人，任何线程都能 V，这正是它能用来做先后同步的原因。' },
      { s: '生产者消费者里，两个 V 操作的顺序可以交换，两个 P 操作不行。', v: true, w: 'V 不会让自己睡觉，先后只影响效率。P 可能睡着，如果先拿了锁再去等资源，就会抱着锁睡，别人也进不来帮你，于是死锁。' },
      { s: '每次加锁都要进入内核，所以锁很慢。', v: false, w: '没有竞争时，futex 类的锁只是一两条原子指令，完全在用户态。进内核、睡觉、被唤醒，都只发生在真的要等的时候。' },
      { s: '读多写少的场景，读写锁一定比普通互斥锁快。', v: false, w: '读锁也要原子地改读者计数，多个核会争抢同一条缓存行。临界区很短时，这笔开销可能比读本身还大。读的过程足够长，读写锁才划算。' },
    ],
    qa: [
      { lv: 3, q: '信号量和互斥锁有什么区别？', a: '- **语义**：互斥锁表示「这块地方归我」，有主人，谁加谁解；信号量表示「还剩几个」，没有主人\n- **数量**：互斥锁同时只放一个人进；信号量可以放 N 个\n- **用途**：互斥锁只做互斥；信号量还能做先后同步，一个线程 P，另一个线程 V\n- **特性**：互斥锁可以支持可重入、优先级继承，信号量做不到', f: [
        { q: '信号量的值能是负数吗？', a: '看定义。教科书的经典定义允许减到负数，绝对值就是正在排队的人数。POSIX 的信号量则保证==不会小于 0==，减不动就直接阻塞。两种说法等价，答的时候点明是哪一种。' },
        { q: '怎么用信号量保证「A 做完，B 才能做」？', a: '设一个初值为 0 的信号量。A 做完后 V 一次，B 开始前先 P。如果 B 先到，值是 0，它就睡；如果 A 先到，值已经是 1，B 直接通过。谁先到都不会错。' },
        { q: '信号处理函数里能用哪一个？', a: '能用 {sem_post}，它是异步信号安全的；不能用互斥锁，因为信号可能正好打断了持锁的代码，再去加锁会把自己锁死。' },
      ] },
      { lv: 3, q: '用信号量写生产者消费者。为什么两个 P 不能换顺序？', a: '三个信号量：empty 初值 N，full 初值 0，mutex 初值 1。\n\n生产者：P(empty)、P(mutex)、放入、V(mutex)、V(full)。消费者对称。\n\n如果先 P(mutex) 再 P(empty)，缓冲区满时生产者会==拿着锁睡在 empty 上==。消费者想取东西腾空位，却拿不到锁，双方互相等待，死锁。规律是：先等资源，再加锁。', f: [
        { q: '只有一个生产者、一个消费者，还需要 mutex 吗？', a: '如果是环形缓冲区，生产者只改 in，消费者只改 out，两人不会碰同一个格子，那么 empty 和 full 就够了，不需要 mutex。这正是单生产者单消费者无锁队列的基础。只要任何一方多于一个，就必须加锁。' },
        { q: '实际写代码时，你会用信号量吗？', a: '多半直接用现成的阻塞队列，比如 Java 的 {ArrayBlockingQueue}，内部是一把锁加两个条件变量；Go 用带缓冲的 channel。自己写的话，锁加条件变量更直观，也不容易写错顺序。' },
      ] },
      { lv: 3, q: '条件变量为什么要和互斥锁一起用？为什么判断条件要用 while？', a: '**配锁**：要检查的条件本身就是共享数据，检查时得有锁；{wait} 会原子地「放锁并睡觉」，避免刚放开锁、还没睡下时错过通知。\n\n**用 while**：被唤醒后要重新抢锁，等抢到时条件可能已被别人改变；另外规范允许虚假唤醒。所以醒来必须再查一遍。', f: [
        { q: '通知的时候用 notify 还是 notifyAll？', a: '所有等待者等的是同一个条件，而且叫醒一个就够用时，用 notify。只要==等待的条件不止一种==，比如有人等空位、有人等产品，notify 可能叫错人，叫醒的那个又睡回去，真正该醒的没醒，整个程序就卡住了。拿不准就用 notifyAll，或者像 Condition 那样分成两个队列。' },
        { q: '应该在解锁之前通知，还是解锁之后？', a: '两种都正确，前提是==修改条件时持有锁==。解锁后再通知，被叫醒的线程可以立刻拿到锁，少一次无谓的醒来又睡下；不过有的实现会把等待者直接挪到锁的队列上，差别不大。Java 要求必须在持有锁时调用 notify。' },
      ] },
      { lv: 2, q: '自旋锁和互斥锁该怎么选？', a: '看预计要等多久。临界区只有几条指令、持有者正在另一个核上跑，自旋更划算，因为睡一次再醒来要两次上下文切换。临界区长、里面可能等 I/O，或者线程数远多于核数，就用互斥锁，否则等的人把 CPU 都烧光了，持有者反而得不到运行。', f: [
        { q: '单核机器上，自旋锁有意义吗？', a: '用户态基本没有：我在转，持有者就没机会跑，只会把时间片白白用完。内核里的自旋锁在单核上会退化成「关抢占」，保证这段代码不被打断。' },
        { q: '为什么拿着自旋锁不能睡觉？', a: '内核里拿自旋锁会顺带关掉抢占。如果这时睡下去，换上来的任务也想要这把锁，它就会一直空转，而持有者又没机会被换回来，这个核就锁死了。所以可能睡眠的操作，比如等 I/O、可能触发回收的内存分配，都不能放在里面。' },
      ] },
      { lv: 2, q: 'Linux 上一把互斥锁是怎么实现的？', a: '靠 futex。锁是用户态内存里的一个整数：0 空闲，1 锁着，2 锁着并且可能有人在等。\n\n- 加锁：先用原子指令把 0 改成 1，成功就结束，不进内核\n- 失败：把它改成 2，然后调用 {futex(WAIT)} 睡觉\n- 解锁：改回 0；如果原来是 2，再调用 {futex(WAKE)} 叫醒一个', f: [
        { q: '刚准备去睡，锁就被释放了，会不会永远醒不来？', a: '不会。{futex(WAIT)} 会带上「我以为它现在是 2」这个值，内核在==持有内部锁的情况下再比较一次==。值已经变了，就直接返回，不睡。这一步比较和入队是原子的，所以不会错过唤醒。' },
        { q: '那锁的开销到底花在哪？', a: '没人抢时几乎没有。有人抢时，一是系统调用和上下文切换，二是锁所在的缓存行在多个核之间来回搬。所以优化锁的方向是==减少争抢==：缩短临界区、拆成多把锁、每个线程先攒自己的一份再汇总。' },
      ] },
      { lv: 2, q: '什么是优先级反转？怎么解决？', a: '低优先级任务持有锁，高优先级任务在等它；这时中优先级任务就绪，抢走了 CPU，低优先级任务无法运行、也就无法放锁。结果最高优先级的反而被中优先级的拖住。\n\n- **优先级继承**：有高优先级在等时，持锁者==临时升到同样的优先级==，放锁后恢复\n- **优先级天花板**：锁预先设定一个最高优先级，谁拿到锁就先升上去', f: [
        { q: 'Linux 普通程序需要担心这个问题吗？', a: '普通调度策略下，nice 只决定份额，不是绝对优先，每个任务迟早能分到时间，所以只会变慢，不会永远卡住。用了 {SCHED_FIFO} 这类实时策略就要认真对待，互斥锁要设置 {PTHREAD_PRIO_INHERIT} 属性，它底下用的是支持继承的那种 futex。' },
      ] },
    ],
    refs: [['Futexes Are Tricky（futex 锁的完整推导，PDF）', 'https://www.akkadia.org/drepper/futex.pdf'], ['man 2 futex', 'https://man7.org/linux/man-pages/man2/futex.2.html'], ['火星探路者事故：亲历者的说明', 'https://www.cs.cornell.edu/courses/cs614/1999sp/papers/pathfinder.html'], ['OSTEP：条件变量（PDF）', 'https://pages.cs.wisc.edu/~remzi/OSTEP/threads-cv.pdf'], ['内核文档：什么是 RCU', 'https://docs.kernel.org/RCU/whatisRCU.html']],
  });

  /* ---------- 生产者消费者 ---------- */
  const SEM = [['empty', '空位 empty', 'blue', 170], ['mutex', '锁 mutex', 'yellow', 470], ['full', '产品 full', 'green', 770]], CX = [360, 470, 580];
  const sem = (s, k, d) => { s.d.v[k] += d; s.n[k].label(String(s.d.v[k])); if (!s.instant) s.n[k].pop(); };
  const nap = (s, k, who) => s.n[k + 'q'].label(who ? '排队：' + who + ' 在睡' : '没人排队').tone(who ? 'red' : 'gray');
  const to = (s, from, k, op, tone, dy = 0) => s.fly([from, 150 + dy], [SEM.find(x => x[0] === k)[3], 240], { label: op + '(' + k + ')', tone, ms: 520 });
  const put = async (s, i, name, y = 124) => { await s.fly([176, y], [CX[i], 124], { label: name, tone: 'orange', ms: 420 }); s.n['c' + i].label(name).tone('orange'); };
  const take = async (s, i) => { const nm = s.n['c' + i].lab.textContent; s.n['c' + i].label('').tone('gray'); await s.fly([CX[i], 124], [764, 124], { label: nm, tone: 'orange', ms: 420 }); };
  CS.demo('os-prodcons', {
    title: '三个信号量怎么配合', size: [940, 380],
    options: [{ key: 'm', label: '写法', value: 'ok', choices: [['ok', '正确'], ['swap', '两个 P 写反'], ['no', '忘了 mutex']] }],
    setup(s, o) {
      const full = o.m === 'swap'; s.d.v = full ? { empty: 0, mutex: 1, full: 3 } : { empty: 2, mutex: 1, full: 1 };
      if (o.m === 'no') { s.n.p1 = s.box(98, 84, 156, 52, { label: '生产者甲', sub: '要放 B', tone: 'blue' }); s.n.p2 = s.box(98, 164, 156, 52, { label: '生产者乙', sub: '要放 C', tone: 'purple' }); } else s.n.p1 = s.box(98, 124, 156, 56, { label: '生产者', sub: full ? '要放 D' : '要放 B', tone: 'blue' });
      s.n.c = s.box(842, 124, 156, 56, { label: '消费者', sub: '等着取', tone: 'green' });
      s.text(470, 62, '缓冲区：3 个格子', { size: 13.5, weight: 600, cls: 'mut' });
      CX.forEach((x, i) => { const v = full ? 'ABC'[i] : i ? '' : 'A'; s.n['c' + i] = s.box(x, 124, 100, 64, { label: v, tone: v ? 'orange' : 'gray', size: 20, r: 4 }); });
      SEM.forEach(([k, t, c, x]) => { s.panel(x - 130, 222, 260, 136, t, { tone: c }); s.n[k] = s.text(x, 290, String(s.d.v[k]), { size: 40, weight: 800, mono: true, tone: c }); s.n[k + 'q'] = s.text(x, 336, '没人排队', { size: 13.5, weight: 600, tone: 'gray' }); });
      if (o.m === 'no') s.n.in = s.text(470, 178, 'in = 1（下一个该放的格子）', { size: 13.5, mono: true, weight: 600 });
    },
    steps: o => ({
      ok: [
        { t: '三个信号量，各管一件事', d: '{empty} 数空位，{full} 数产品，{mutex} 保证一次只有一个人动缓冲区。P 是「减一，不够就睡」，V 是「加一，有人等就叫醒」。', async run(s) { for (const [k] of SEM) if (!s.instant) await s.n[k].pop(); } },
        { t: '生产者：先占一个空位', d: 'P(empty)：还有 2 个空位，减成 1，直接通过。', async run(s) { await to(s, 98, 'empty', 'P', 'blue'); sem(s, 'empty', -1); } },
        { t: '拿锁，放进去，还锁', d: 'P(mutex) 到 V(mutex) 之间就是临界区，==越短越好==。', async run(s) { await to(s, 98, 'mutex', 'P', 'yellow'); sem(s, 'mutex', -1); await put(s, 1, 'B'); await to(s, 98, 'mutex', 'V', 'yellow'); sem(s, 'mutex', 1); } },
        { t: '报告：多了一件产品', d: 'V(full)：1 变成 2。如果正好有消费者在睡，这一下就会叫醒它。', async run(s) { await to(s, 98, 'full', 'V', 'green'); sem(s, 'full', 1); s.n.p1.sub('放完了'); } },
        { t: '消费者：完全对称', d: '先 P(full) 占一件产品，再拿锁取走，最后 V(empty) 还一个空位。', async run(s) { await to(s, 842, 'full', 'P', 'green'); sem(s, 'full', -1); await to(s, 842, 'mutex', 'P', 'yellow'); sem(s, 'mutex', -1); await take(s, 0); s.n.c.sub('拿到 A'); await to(s, 842, 'mutex', 'V', 'yellow'); sem(s, 'mutex', 1); await to(s, 842, 'empty', 'V', 'blue'); sem(s, 'empty', 1); } },
        { t: '一直放，直到放满', d: '又放了 C 和 D，空位归零。再来 P(empty) 就==减不动了，生产者睡下==，一点 CPU 都不占。', async run(s) { for (const [i, c] of [[2, 'C'], [0, 'D']]) { sem(s, 'empty', -1); await put(s, i, c); sem(s, 'full', 1); } await to(s, 98, 'empty', 'P', 'blue'); nap(s, 'empty', '生产者'); s.n.p1.sub('睡着了').tone('gray'); if (!s.instant) await s.n.p1.pulse(1); } },
        { t: '消费者取走一件，顺手叫醒它', d: 'V(empty) 发现有人在排队，直接把这个名额交给它。生产者醒来，接着往下走。', async run(s) { sem(s, 'full', -1); await take(s, 1); s.n.c.sub('拿到 B'); await to(s, 842, 'empty', 'V', 'blue'); await s.fly([170, 326], [98, 156], { label: '醒醒', tone: 'green', ms: 600 }); nap(s, 'empty', ''); s.n.p1.sub('继续放 E').tone('blue'); if (!s.instant) await s.n.p1.pop(); } },
      ],
      swap: [
        { t: '缓冲区正好满了', d: '有人把两个 P 写反了：先 P(mutex)，再 P(empty)。平时看不出毛病，==偏偏在满的时候出事==。', async run(s) { if (!s.instant) await s.n.empty.pop(); } },
        { t: '生产者先拿到了锁', d: 'P(mutex)：1 变 0，顺利通过。', async run(s) { await to(s, 98, 'mutex', 'P', 'yellow'); sem(s, 'mutex', -1); s.n.p1.sub('手里拿着锁').tone('yellow'); } },
        { t: '再去等空位，抱着锁睡着了', d: 'P(empty)：没有空位，睡。==注意锁还在它手里。==', async run(s) { await to(s, 98, 'empty', 'P', 'blue'); nap(s, 'empty', '生产者'); s.n.p1.sub('抱着锁睡着了').tone('red'); } },
        { t: '消费者想取，却进不了门', d: 'P(full) 没问题，可到了 P(mutex) 就卡住：锁被那个睡着的人拿着。', async run(s) { await to(s, 842, 'full', 'P', 'green'); sem(s, 'full', -1); await to(s, 842, 'mutex', 'P', 'yellow'); nap(s, 'mutex', '消费者'); s.n.c.sub('等锁').tone('red'); } },
        { t: '谁也叫不醒谁', d: '生产者等消费者腾出空位，消费者等生产者放开锁，==死锁==。记住顺序：先等资源，再加锁。', async run(s) { s.n.a = s.path('M176 104 C 300 20, 640 20, 764 104', { tone: 'red', lw: 2.5, dash: true }); s.n.t1 = s.text(470, 22, '等你腾空位  ⇄  等你放开锁', { size: 15, weight: 700, tone: 'red', cls: 'halo' }); if (!s.instant) await Promise.all([s.n.p1.shake(), s.n.c.shake()]); } },
      ],
      no: [
        { t: '两个生产者同时进来', d: '空位有 2 个，两人的 P(empty) 都通过了。到这里一切正常。', async run(s) { await Promise.all([to(s, 98, 'empty', 'P', 'blue', -20), to(s, 98, 'empty', 'P', 'purple', 30)]); sem(s, 'empty', -2); } },
        { t: '都读到：下一个该放 1 号格', d: '没有锁拦着，两人==同时==读了 {in}，看到的都是 1。', async run(s) { await Promise.all([s.fly([470, 178], [176, 84], { label: 'in = 1', tone: 'gray', ms: 600 }), s.fly([470, 178], [176, 164], { label: 'in = 1', tone: 'gray', ms: 600 })]); s.n.p1.sub('准备写 1 号格'); s.n.p2.sub('准备写 1 号格'); } },
        { t: '甲刚写完，乙又盖上去', d: 'B 被 C 覆盖，==就这样丢了一件==，没有任何报错。', async run(s) { await put(s, 1, 'B', 84); await s.wait(300); await put(s, 1, 'C', 164); s.n.c1.tone('red'); if (!s.instant) await s.n.c1.shake(); } },
        { t: '账面上却一切正常', d: '两人各把 {in} 加 1，各做一次 V(full)。账上写着 3 件产品，格子里其实只有 2 件，2 号格是空的。', async run(s) { s.n.in.label('in = 3，2 号格被跳过了').tone('red'); await Promise.all([to(s, 98, 'full', 'V', 'green', -20), to(s, 98, 'full', 'V', 'green', 30)]); sem(s, 'full', 2); } },
        { t: 'empty 和 full 管不了这个', d: '它们只管==数量==，不管谁写哪一格。改动共享的 {in} 和 {buf}，必须再加一把锁。', async run(s) { s.n.mutex.tone('red'); if (!s.instant) await s.n.mutex.pop(); s.n.t = s.text(470, 200, '缺的就是它 ↓', { size: 14, weight: 700, tone: 'red' }); } },
      ],
    })[o.m],
  });

  /* ---------- 条件变量：if 还是 while ---------- */
  CS.demo('os-monitor', {
    title: '被叫醒之后，还要不要再看一眼', size: [940, 400],
    options: [{ key: 'm', label: '判断写成', value: 'if', choices: [['if', 'if'], ['while', 'while']] }],
    setup(s, o) {
      s.panel(16, 14, 230, 246, '门口：等锁的人', { tone: 'gray' }); s.panel(266, 14, 408, 246, '屋里：同一时刻只有一个人', { tone: 'yellow' }); s.panel(694, 14, 230, 246, '等待区：睡着，等通知', { tone: 'purple' });
      s.n.cnt = s.box(566, 170, 150, 84, { label: '0', sub: '货物数量', size: 30, tone: 'gray', ty: 2, gap: 7 }); s.n.lock = s.host(330, 214, 'lock', { label: '锁：空闲', tone: 'green', k: 0.8 });
      s.n.a = s.box(130, 110, 150, 46, { label: '消费者甲', tone: 'blue' });
      CS.S('rect', { x: 16, y: 284, width: 908, height: 96, rx: 8, class: 'pn' }, s.back);
      s.n.l1 = s.text(34, 306, o.m + ' (count == 0)', { size: 15, mono: true, weight: 700, anchor: 'start', tone: o.m === 'if' ? 'red' : 'green' }); s.n.l2 = s.text(70, 332, 'cond.wait(lock);', { size: 15, mono: true, anchor: 'start' }); s.n.l3 = s.text(34, 358, 'count--;   // 取走一件', { size: 15, mono: true, anchor: 'start' });
      s.n.pc = s.text(330, 306, '', { size: 14, weight: 700, tone: 'yellow', anchor: 'start' });
    },
    steps: o => [
      { t: '甲进屋，发现没货', d: '甲拿到锁，检查 {count}，是 0。', async run(s) { await s.n.a.to({ x: 366, y: 110 }, 500); s.n.lock.label('锁：甲').tone('blue'); s.n.pc.label('← 甲：条件成立，没货'); } },
      { t: 'wait：放开锁，去睡觉', d: '两件事一口气做完，中间不会被人插进来。==锁必须放开==，不然生产者永远进不了屋。', async run(s) { s.n.pc.set({ y: 332 }).label('← 甲：睡在这一行'); s.n.lock.label('锁：空闲').tone('green'); await s.n.a.to({ x: 809, y: 110 }, 700); s.n.z = s.text(809, 146, 'z z z', { size: 14, cls: 'mut' }); } },
      { t: '生产者放进一件，发出通知', d: '{count} 变成 1，{notify} 叫醒甲。但甲==不是直接进屋==，它要先回到门口重新抢锁。', async run(s) { s.n.p = s.box(130, 110, 150, 46, { label: '生产者', tone: 'orange' }); await s.n.p.to({ x: 366 }, 420); s.n.lock.label('锁：生产者').tone('orange'); s.n.cnt.label('1').tone('orange'); await s.fly([440, 110], [734, 110], { label: 'notify', tone: 'orange', ms: 420 }); s.n.z.hide(); await s.n.a.to({ x: 130, y: 206 }, 700); s.n.pc.label('← 甲：醒了，但还没拿到锁'); } },
      { t: '乙抢先一步', d: '生产者一放锁，刚好路过的乙先抢到了，把唯一的一件取走。{count} 又变回 0。', async run(s) { s.n.p.hide(); s.n.b = s.box(130, 110, 150, 46, { label: '消费者乙', tone: 'green' }); s.n.lock.label('锁：乙').tone('green'); await s.n.b.to({ x: 366 }, 420); await s.fly([540, 160], [400, 110], { label: '取走', tone: 'green', ms: 500 }); s.n.cnt.label('0').tone('gray'); } },
      o.m === 'if'
        ? { t: '甲进屋，直接往下走：出错', d: '{if} 只查过一次，甲以为货还在，继续执行 {count--}。==从空仓库里取货==：轻则拿到脏数据，重则数组越界。', async run(s) { s.n.b.hide(); await s.n.a.to({ x: 366, y: 110 }, 500); s.n.lock.label('锁：甲').tone('blue'); s.n.pc.set({ y: 358 }).label('← 甲：没再检查，直接执行').tone('red'); s.n.cnt.label('−1').tone('red'); s.n.a.tone('red'); if (!s.instant) await s.n.cnt.shake(); } }
        : { t: '甲进屋，先回头再查一遍', d: '{while} 让它醒来后重新判断：还是没货，那就==接着睡==。多花一次判断，换来绝对正确。', async run(s) { s.n.b.hide(); await s.n.a.to({ x: 366, y: 110 }, 500); s.n.lock.label('锁：甲').tone('blue'); s.n.pc.set({ y: 306 }).label('← 甲：再查一遍，还是没货').tone('green'); await s.wait(700); s.n.pc.set({ y: 332 }).label('← 甲：继续睡'); s.n.lock.label('锁：空闲').tone('green'); await s.n.a.to({ x: 809, y: 110 }, 700); s.n.ok = s.check(809, 160); } },
    ],
  });

  /* ---------- 读者写者 ---------- */
  CS.demo('os-rw', {
    type: 'sim', title: '谁先进：三种策略，三种命运', size: [940, 330],
    stats: [{ key: 'r', label: '读者平均等', tone: 'blue' }, { key: 'w', label: '写者平均等', tone: 'orange' }, { key: 'm', label: '最久的写者已经等了', tone: 'red' }, { key: 'n', label: '平均同时在读', tone: 'green' }],
    controls: [{ type: 'seg', key: 'p', label: '策略', choices: [['r', '读优先'], ['w', '写优先'], ['f', '公平排队']], reset: true }, { type: 'range', key: 'vr', label: '每秒来几个读者', min: 0, max: 8, value: 5 }, { type: 'range', key: 'vw', label: '每秒来几个写者', min: 0, max: 2, step: 0.2, value: 0.4, fmt: x => x.toFixed(1) }],
    intro: '蓝色是读者，可以一起进；橙色是写者，必须独占。每个人在屋里待大约 0.7 秒。',
    init(s) {
      s.d = Object.assign(s.d, { t: 0, q: [], room: [], ar: 0, aw: 0.6, wr: [], ww: [], sum: 0 });
      s.panel(16, 20, 596, 200, '排队', { tone: 'gray' }); s.n.rm = s.panel(640, 20, 284, 200, '共享数据', { tone: 'green' });
      s.n.st = s.text(782, 250, '', { size: 15, weight: 700 }); s.text(590, 250, '← 队尾　　队头 →', { size: 13, cls: 'mut', anchor: 'end' });
      s.n.more = s.text(40, 250, '', { size: 13, anchor: 'start', cls: 'mut' }); s.n.bar = s.group(0, 0);
      CS.S('rect', { x: 16, y: 274, width: 908, height: 34, rx: 6, class: 'pn' }, s.back); s.d.hist = [];
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; d.ar += v.vr * dt * (0.4 + Math.random() * 1.2); d.aw += v.vw * dt * (0.4 + Math.random() * 1.2);
      const add = k => { if (d.q.length < 60) d.q.push({ k, at: d.t, n: s.box(30, 120, 30, 30, { r: 15, label: k === 'r' ? '读' : '写', tone: k === 'r' ? 'blue' : 'orange', size: 13.5, layer: 'front' }) }); };
      while (d.ar >= 1) { d.ar--; add('r'); } while (d.aw >= 1) { d.aw--; add('w'); }
      d.room = d.room.filter(p => { p.left -= dt; if (p.left > 0) return true; p.n.to({ o: 0, x: p.n.x + 30 }, 200).then(() => p.n.remove()); return false; });
      const wIn = () => d.room.some(p => p.k === 'w'), enter = p => { d.q.splice(d.q.indexOf(p), 1); let k = 0; while (d.room.some(q => q.slot === k)) k++; p.slot = k; p.left = 0.55 + Math.random() * 0.3; d.room.push(p); const L = p.k === 'r' ? d.wr : d.ww; L.push(d.t - p.at); if (L.length > 24) L.shift(); };
      if (v.p === 'f') while (d.q.length && (d.q[0].k === 'r' ? !wIn() : !d.room.length)) enter(d.q[0]);
      else {
        const W = () => d.q.find(p => p.k === 'w');
        if (v.p === 'r') { if (!wIn()) d.q.filter(p => p.k === 'r').forEach(enter); if (!d.room.length && W()) enter(W()); }
        else { if (W()) { if (!d.room.length) enter(W()); } else if (!wIn()) d.q.slice().forEach(enter); }
      }
      const k = Math.min(1, dt * 10), at = (n, x, y) => n.set({ x: n.x + (x - n.x) * k, y: n.y + (y - n.y) * k });
      d.q.forEach((p, i) => { const vis = i < 48; p.n.el.style.display = vis ? '' : 'none'; if (vis) at(p.n, 588 - (i % 16) * 35, 76 + Math.floor(i / 16) * 48); });
      d.room.forEach(p => { p.n.el.style.display = ''; at(p.n, 676 + (p.slot % 6) * 42, 84 + Math.floor(p.slot / 6) * 44); });
      const rd = d.room.filter(p => p.k === 'r').length, wr = wIn(); d.sum += rd * dt;
      s.n.st.label(wr ? '写者独占中' : rd ? rd + ' 个读者同时在读' : '空着').tone(wr ? 'orange' : rd ? 'blue' : 'gray'); s.n.more.label(d.q.length > 48 ? '还有 ' + (d.q.length - 48) + ' 个排不下' : '');
      const st = wr ? 'orange' : rd ? 'blue' : 'gray', l = d.hist[d.hist.length - 1]; if (l && l.k === st) l.e = d.t; else d.hist.push({ k: st, s: d.t - dt, e: d.t }); while (d.hist[0].e < d.t - 12) d.hist.shift();
      s.n.bar.el.textContent = ''; d.hist.forEach(q => { if (q.k === 'gray') return; const a = Math.max(q.s, d.t - 12); CS.S('rect', { x: 18 + (a - d.t + 12) * 75.3, y: 278, width: Math.max(1, (q.e - a) * 75.3), height: 26, rx: 2, style: 'fill:var(--e)' }, CS.S('g', { class: 't-' + q.k }, s.n.bar.el)); });
      const avg = L => (L.length ? (L.reduce((a, b) => a + b, 0) / L.length).toFixed(2) + ' 秒' : '–'), ow = d.q.filter(p => p.k === 'w').reduce((m, p) => Math.max(m, d.t - p.at), 0);
      api.stat('r', avg(d.wr)); api.stat('w', avg(d.ww)); api.stat('m', ow.toFixed(1) + ' 秒'); api.stat('n', (d.sum / d.t).toFixed(1));
      const m = v.p === 'r' ? (ow > 4 ? '读者一个接一个，屋里==永远不空==，写者一直进不去。这就是写者饥饿。把读者调少一点，它才有机会。' : '只要没人在写，新来的读者直接进，不管有没有写者在等。') : v.p === 'w' ? '有写者在等，==新来的读者一律先停下==。写者很快就能进。把写者调到每秒 2 个，轮到读者饿死。' : '严格按先来后到。谁都不会饿死，但一个写者排在中间，就会把后面的读者拦住，==同时在读的人变少了==。';
      if (m !== d.g) { d.g = m; api.log(m); }
    },
  });

  /* ---------- futex ---------- */
  CS.demo('os-futex', {
    title: '锁只是一个整数，内核只在需要睡觉时登场', size: [940, 420],
    options: [{ key: 'm', label: '情况', value: 'busy', choices: [['free', '没人抢'], ['busy', '有人抢']] }],
    setup(s) {
      s.panel(16, 14, 908, 210, '用户空间', { tone: 'gray' }); s.panel(16, 262, 908, 108, '内核', { tone: 'purple' });
      s.n.a = s.box(140, 118, 170, 60, { label: '线程 A', sub: '想加锁', tone: 'blue' }); s.n.b = s.box(800, 118, 170, 60, { label: '线程 B', sub: '在忙别的', tone: 'orange' });
      s.n.v = s.box(470, 118, 130, 96, { label: '0', tone: 'green', size: 44, mono: true, r: 6 }); s.n.vt = s.text(470, 186, '空闲', { size: 14.5, weight: 700, tone: 'green' }); s.text(470, 46, '锁：内存里的一个整数', { size: 13.5, weight: 600 });
      s.n.q = s.text(470, 324, '内核对这把锁一无所知', { size: 14, cls: 'mut' }); s.d.c = 0; s.n.c = s.text(470, 396, '系统调用 0 次', { size: 15, weight: 700 });
    },
    steps: o => {
      const val = (s, n, t, tone) => { s.n.v.label(String(n)).tone(tone); s.n.vt.label(t).tone(tone); if (!s.instant) s.n.v.pop(); }, sys = s => { s.d.c++; s.n.c.label('系统调用 ' + s.d.c + ' 次').tone('red'); if (!s.instant) s.n.c.pop(); };
      const first = { t: 'A 加锁：一条原子指令', d: '「如果是 0，就改成 1」。成功了，锁就归 A。==全程没有进内核。==', async run(s) { await s.fly([225, 118], [405, 118], { label: '0 → 1 ？', tone: 'blue', ms: 700 }); val(s, 1, '锁着，没人等', 'yellow'); s.n.a.sub('拿着锁').tone('yellow'); } };
      return o.m === 'free' ? [
        { t: '三个取值，三种状态', d: '**0** 空闲；**1** 锁着，没人在等；**2** 锁着，而且可能有人在睡觉等它。', async run(s) { s.n.k = s.text(140, 196, '0 空闲　1 锁着　2 锁着且有人等', { size: 13, cls: 'mut' }); s.n.k.set({ x: 160 }); if (!s.instant) await s.n.v.pulse(2); } }, first,
        { t: 'A 解锁：又一条原子指令', d: '换回 0，顺便看一眼原来的值。原来是 1，说明没人在睡，==不用通知任何人==。', async run(s) { await s.fly([225, 118], [405, 118], { label: '换成 0', tone: 'blue', ms: 700 }); val(s, 0, '空闲', 'green'); s.n.a.sub('原值是 1，走人').tone('blue'); } },
        { t: '绝大多数加锁都是这样', d: '一来一回两条原子指令，系统调用 0 次。所以==没人抢的锁非常便宜==，不必害怕加锁，要怕的是抢。', async run(s) { s.n.q.label('内核从头到尾不知道发生过什么'); if (!s.instant) await s.n.c.pop(); } },
      ] : [first,
        { t: 'B 也来加锁，失败了', d: '不是 0，说明有人拿着。B 把它改成 **2**，意思是「我要去睡了，==走的时候记得叫我==」。', async run(s) { await s.fly([715, 118], [535, 118], { label: '0 → 1 ？', tone: 'orange', ms: 600 }); s.n.x = s.cross(560, 84); await s.wait(300); s.n.x.hide(); await s.fly([715, 118], [535, 118], { label: '换成 2', tone: 'orange', ms: 600 }); val(s, 2, '锁着，有人等', 'red'); s.n.b.sub('没抢到'); } },
        { t: 'B 进内核睡觉', d: '{futex(WAIT, 地址, 2)}：内核先确认这个值==现在还是 2==，然后把 B 挂到这个地址对应的队列上。', async run(s) { await s.fly([800, 148], [640, 316], { label: 'WAIT，应该是 2', tone: 'orange', ms: 700 }); sys(s); s.n.q.hide(); s.n.qq = s.box(600, 316, 250, 50, { label: '等在这个地址上：B', tone: 'purple' }); await s.fly([474, 316], [470, 170], { label: '还是 2 吗？', tone: 'purple', ms: 500 }); s.n.b.sub('睡着了').tone('gray'); } },
        { t: 'A 解锁，发现有人在等', d: '换回 0 时看到原值是 2，于是必须进一趟内核：{futex(WAKE, 地址, 1)}，叫醒一个。', async run(s) { await s.fly([225, 118], [405, 118], { label: '换成 0', tone: 'blue', ms: 600 }); val(s, 0, '空闲', 'green'); s.n.a.sub('原值是 2！').tone('blue'); await s.fly([140, 148], [470, 316], { label: 'WAKE 1 个', tone: 'blue', ms: 700 }); sys(s); } },
        { t: 'B 醒来，重新去抢', d: '被叫醒==不等于拿到锁==，还得自己抢一次。B 直接换成 2，因为它不确定后面还有没有别人在睡。', async run(s) { s.n.qq.hide(); s.n.q.label('队列空了'); s.n.q.show(); await s.fly([600, 300], [800, 148], { label: '醒醒', tone: 'green', ms: 500 }); s.n.b.sub('再抢一次').tone('orange'); await s.fly([715, 118], [535, 118], { label: '换成 2', tone: 'orange', ms: 600 }); val(s, 2, '归 B 了', 'yellow'); s.n.b.sub('拿着锁').tone('yellow'); } },
        { t: '万一 A 在 B 睡下之前就放锁了呢', d: '那么内核比较时会发现值已经不是 2，==直接返回，不让 B 睡==。比较和入队在内核里是一个整体，所以不会有「刚错过通知就睡死」的事。', async run(s) { val(s, 0, 'A 抢先放了锁', 'green'); s.n.a.sub('已经放锁').tone('gray'); s.n.b.sub('正要去睡').tone('orange'); s.n.c.label('WAIT 马上返回，B 没有睡').tone('green'); s.n.q.label('').set({ x: 660 }); await s.fly([800, 148], [640, 316], { label: 'WAIT，应该是 2', tone: 'orange', ms: 700 }); await s.fly([474, 316], [470, 170], { label: '还是 2 吗？', tone: 'purple', ms: 500 }); s.n.w = s.box(230, 316, 330, 50, { label: '不是 2 了 → 返回 EAGAIN，回去重试', tone: 'green', size: 14 }); s.n.q.label('队列里没有 B'); if (!s.instant) await s.n.w.pulse(2); } },
      ];
    },
  });

  /* ---------- 优先级反转 ---------- */
  const PX = t => 168 + t * 7.5, PY = { hi: 74, mid: 158, lo: 242 };
  const bar = async (s, r, a, b, tone, label, ms) => { const g = s.group(0, 0).tone(tone), q = CS.S('rect', { x: PX(a), y: PY[r] - 19, width: 0, height: 38, rx: 4, style: 'fill:var(--e)' }, g.el); await s.tween(ms || 500, t => q.setAttribute('width', (PX(b) - PX(a)) * t)); if (label) s.text(PX((a + b) / 2), PY[r], label, { size: 13, weight: 700, cls: 'on' }); return g; };
  const wait = async (s, r, a, b, label, ms) => { const n = s.line(PX(a), PY[r], PX(a), PY[r], { tone: 'red', dash: true, lw: 3, layer: 'mid' }); await s.tween(ms || 500, t => n.line.setAttribute('x2', PX(a + (b - a) * t))); if (label) s.text(PX((a + b) / 2), PY[r] - 14, label, { size: 13, weight: 700, tone: 'red', cls: 'halo' }); };
  const mark = (s, t, str, tone, y = 296) => { s.line(PX(t), 48, PX(t), 276, { tone, dash: true, lw: 1.6 }); s.text(PX(t), y, str, { size: 13, weight: 600, tone }); };
  CS.demo('os-prio-inv', {
    title: '最重要的任务，被不相干的人拖死', size: [940, 330],
    options: [{ key: 'm', label: '那把锁', value: 'no', choices: [['no', '普通锁'], ['pi', '开启优先级继承']] }],
    setup(s) {
      [['hi', '高优先级', '总线管理', 'red'], ['mid', '中优先级', '通信', 'purple'], ['lo', '低优先级', '气象采集', 'blue']].forEach(([k, a, b, c]) => { CS.S('rect', { x: 160, y: PY[k] - 30, width: 764, height: 60, rx: 6, class: 'pn' }, s.back); s.text(16, PY[k] - 9, a, { size: 14.5, weight: 700, anchor: 'start', tone: c }); s.text(16, PY[k] + 11, b, { size: 13, anchor: 'start', cls: 'mut' }); });
      s.text(916, 20, '时间 →', { size: 13, anchor: 'end', cls: 'mut' }); s.text(168, 20, '黄色 = 拿着锁', { size: 13, anchor: 'start', tone: 'yellow', weight: 600 });
    },
    steps: o => [
      { t: '低优先级任务拿到了锁', d: '气象采集要用共享的信息总线，于是加了锁，正在里面干活。', async run(s) { await bar(s, 'lo', 0, 8, 'blue', ''); await bar(s, 'lo', 8, 22, 'yellow', '拿到锁'); } },
      { t: '高优先级任务醒来，也要这把锁', d: '它立刻抢到了 CPU，但锁不在手里，只能睡下等。这一步是正常的，==等一小会儿就好==。', async run(s) { await bar(s, 'hi', 22, 28, 'red', ''); mark(s, 28, '它也要锁', 'red'); await wait(s, 'hi', 28, 36, '', 300); } },
      ...(o.m === 'no' ? [
        { t: '低优先级任务继续干活', d: '眼看就要放锁了。', async run(s) { await bar(s, 'lo', 28, 34, 'yellow', ''); } },
        { t: '偏偏这时，中优先级任务来了', d: '它比低优先级的高，==于是抢走了 CPU==。它根本不用那把锁，却让拿着锁的人停了下来。', async run(s) { mark(s, 34, '', 'purple'); s.d.w = wait(s, 'hi', 36, 82, '等锁，等锁，等锁', 1800); await bar(s, 'mid', 34, 82, 'purple', '通信任务，跑了很久', 1800); await s.d.w; } },
        { t: '看门狗发现总线管理没按时完成', d: '它判断系统出了大问题，于是==重启整个系统==，每次重启都会丢掉一部分数据。', async run(s) { mark(s, 82, '看门狗：重启！', 'red'); s.n.x = s.cross(PX(90), PY.hi); if (!s.instant) await s.n.x.pulse(2); } },
      ] : [
        { t: '低优先级任务临时升级', d: '系统发现高优先级的在等它，就让它==暂时继承高优先级==，直到放锁为止。', async run(s) { s.n.up = s.text(PX(37), PY.lo - 40, '↑ 临时当成高优先级', { size: 13.5, weight: 700, tone: 'red', cls: 'halo' }); await bar(s, 'lo', 28, 36, 'yellow', ''); } },
        { t: '中优先级任务来了，插不进去', d: '现在拿着锁的人优先级比它高，==它只能等==。锁很快就放开了。', async run(s) { mark(s, 34, '', 'purple'); s.d.w = wait(s, 'mid', 34, 60, '', 900).then(() => { s.text(PX(52), PY.mid - 14, '插不了队', { size: 13, weight: 700, tone: 'red', cls: 'halo' }); }); s.d.v = wait(s, 'hi', 36, 44, '', 500); await bar(s, 'lo', 36, 44, 'yellow', '', 500); await s.d.v; mark(s, 44, '放锁，恢复低优先级', 'green'); await s.d.w; } },
        { t: '高优先级任务立刻继续，按时完成', d: '然后才轮到中优先级的。1997 年，工程师就是从地球上远程打开了这个选项，探测器再也没有因此重启。', async run(s) { await bar(s, 'hi', 44, 60, 'red', '按时完成', 700); s.n.ok = s.check(PX(65), PY.hi); await bar(s, 'mid', 60, 96, 'purple', '通信任务', 700); } },
      ]),
    ],
  });
})();
