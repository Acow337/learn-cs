(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'os-deadlock', line: 'O', no: 6, freq: 3,
    name: '死锁：谁都不肯先松手', short: '死锁', en: 'Deadlock', kw: '四个必要条件 互斥 占有并等待 不可抢占 循环等待 资源分配图 进度图 哲学家就餐 银行家算法 安全序列 安全状态 死锁预防 避免 检测 恢复 鸵鸟算法 活锁 饥饿 lockdep',
    sum: '四个条件凑齐才会死锁，拆掉一个就行。顺便亲手当一回银行家。',
    lead: '死锁不是「程序慢」，是==一群人互相等，而且永远等不到==。它最讨厌的地方在于看运气：同样的代码跑一万次都没事，第一万零一次卡死。所以要从道理上堵住，不能靠多测几遍。',
    tldr: [
      '四个必要条件：**互斥、占有并等待、不可抢占、循环等待**。缺一个就不会死锁。',
      '最实用的预防：==给所有锁排个顺序，永远从小到大拿==，循环就形不成。',
      '资源分配图里：每种资源只有一份时，有环就是死锁；有多份时，==有环也未必==。',
      '哲学家就餐：限制最多 4 人上桌、让一个人反着拿、两根一起拿，都能解。',
      '银行家算法：批准之前先演算一遍，看==能不能排出一个让所有人都做完的顺序==。',
      '不安全状态 ≠ 死锁，只是「有可能走到死锁」。',
      '通用操作系统基本**不管**用户程序的死锁；数据库会自动检测，回滚其中一方。',
      '活锁是都在动但没进展；饥饿是总轮不到某一个人。',
    ],
    body: String.raw`
## 四个条件，缺一不可

| 条件 | 意思 | 怎么拆掉它 | 代价 |
|---|---|---|---|
| 互斥 | 一次只能一个人用 | 改成可共享，比如只读数据、写时复制 | 很多资源天生做不到 |
| 占有并等待 | 手里拿着，又去等别的 | 一次申请齐，要么全给要么不给 | 利用率低，而且要预先知道需要哪些 |
| 不可抢占 | 别人手里的不能硬抢 | 等不到就放下已有的，过会儿重来 | 要能回退，还可能变成活锁 |
| 循环等待 | 等待关系首尾相接 | ==给资源编号，只许从小到大拿== | 需要整个项目都遵守 |

把「谁拿着什么、谁在等什么」画成图，死锁就看得见了：

@demo os-rag

## 为什么有时候出事，有时候没事

两个线程、两把锁，拿的顺序相反。横着走是 A 前进一步，竖着走是 B 前进一步，==每一种交错执行就是图上的一条路==。自己走走看：

@demo os-progress

黄色格子就是「已经没救了」的地方：此刻谁都没卡住，但往后无论怎么走都会撞墙。程序平时没事，是因为恰好绕开了它。改成==相同的顺序==，黄色区域整个消失。

## 哲学家就餐

五个人围坐一圈，每两人之间一根筷子，吃饭要同时拿左右两根。如果大家同时拿起左手那根，就全都在等右手那根。

@demo os-philo

| 办法 | 拆掉了哪个条件 | 评价 |
|---|---|---|
| 最多让 4 个人上桌 | 循环等待：总有一人能凑齐两根 | 简单，用一个初值为 4 的信号量就行 |
| 让其中一个人先拿右边 | 循环等待：等待关系连不成一圈 | 等价于给筷子编号，从小到大拿 |
| 两根都空闲才一起拿 | 占有并等待 | 并发度好，但某个人可能一直被左右邻居夹击而饿着 |

## 四种对策

- **预防**：从设计上拆掉一个条件，比如固定加锁顺序。
- **避免**：条件都在，但每次分配前先算一算，危险就不批。银行家算法。
- **检测与恢复**：放手去跑，定期找环，找到就牺牲一个。数据库就是这么做的。
- **不管**：假装没有，出了事重启。又叫**鸵鸟算法**，Linux 和 Windows 对普通程序都是这个态度，因为前三种太贵，而死锁很少见。

### 银行家算法：批准之前，先推演

银行家不能把钱全借出去，得留够让==至少一个客户能做完、还钱、再借给下一个==。每来一个申请，查三件事：

1. 有没有超过他当初报的最大需求？
2. 手头够不够？
3. 假装批了，还能不能排出一个**安全序列**，让所有人依次做完？

@demo os-banker

:::think 为什么没有系统真的用它
它要求每个进程一开始就报清楚最多要多少资源，进程数还不能变；每次分配都要跑一遍检查，开销是资源种类数 × 进程数的平方。现实里程序自己都不知道会用多少内存。它的价值在思路：==看的不是「现在够不够」，而是「以后会不会走进死胡同」==。
:::

## 现实里怎么对付死锁

**写代码时**：

- 固定加锁顺序。对象没有天然顺序时，用编号或地址来排。
- 持锁时间尽量短，==不要拿着锁去调用外部代码==、发网络请求或等另一个线程。
- 不得不拿多把锁时，用带超时的 {tryLock}，失败就全部放下，随机等一会儿再来。

**出了事怎么认**：进程还在，CPU 占用却接近 0，请求全部卡住。

~~~bash 看每个线程停在哪
jstack 进程号                                  # Java 会直接写明 Found one Java-level deadlock
gdb -p 进程号 -batch -ex 'thread apply all bt'   # C/C++：找停在加锁处、互相等待的线程
~~~

:::deep 内核自己怎么防
Linux 开发者用一个叫 **lockdep** 的工具：它记录每一类锁曾经以什么顺序被拿过，只要发现出现过「先 A 后 B」，又出现了「先 B 后 A」，就立刻报警，==不需要真的死锁一次==。正式发行版一般不打开它，因为太慢。线上另有一个看门任务，发现有进程在不可中断睡眠里超过 120 秒，就往内核日志里打一条警告。
:::

数据库的死锁检测和回滚在[事务与锁](#mysql-tx)，Java 里两把锁的例子在[锁与 CAS](#locks)。

## 死锁的两个亲戚

| | 现象 | 例子 | 解法 |
|---|---|---|---|
| 死锁 | 互相等，全都不动 | 各拿一把锁，等对方那把 | 拆掉四个条件之一 |
| 活锁 | 都在动，但没有进展 | 两人在走廊里同时往同一边让路 | 重试时加==随机==等待 |
| 饥饿 | 别人都在跑，就是轮不到某一个 | 写者被源源不断的读者挡住 | 排队、老化、公平锁 |
`,
    myths: [
      { s: '资源分配图里出现了环，就说明已经死锁。', v: false, w: '只有每种资源都**只有一份**时才成立。有多份时，环外面的人用完归还，环就可能解开。环是必要条件，不总是充分条件。' },
      { s: '所有代码都按同一个顺序拿锁，就不会因为这些锁而死锁。', v: true, w: '循环等待要求有人拿着编号大的、去等编号小的。人人从小到大拿，这种情况不可能出现，环就闭合不了。' },
      { s: '银行家算法判断系统进入了「不安全状态」，就是已经死锁了。', v: false, w: '不安全只是说：==如果==每个进程都按最大需求来要，就排不出能全部做完的顺序。实际上它们可能要不了那么多，或者提前归还，不一定会死锁。' },
      { s: '死锁至少要两个线程，单线程程序不会死锁。', v: false, w: '一个线程对同一把不可重入的锁加两次，第二次就会等自己放锁，永远等不到。这也是可重入锁存在的理由。' },
    ],
    qa: [
      { lv: 3, q: '什么是死锁？产生的四个必要条件是什么？怎么破坏？', a: '两个或多个执行者各自占着一部分资源，又在等对方占着的，谁都无法继续。\n\n- **互斥**：改成可共享的数据结构\n- **占有并等待**：一次性申请全部资源\n- **不可抢占**：{tryLock} 加超时，拿不到就释放已有的\n- **循环等待**：给锁编号，按固定顺序获取\n\n实践中最常用的是最后一种。', f: [
        { q: '四个条件都满足，就一定会死锁吗？', a: '不一定。它们是必要条件，满足了只是「可能」。比如占有并等待和循环等待，要在特定的执行顺序下才会同时出现。每种资源只有一份时，真的形成了循环等待，才确定是死锁。' },
        { q: '转账要同时锁两个账户，怎么避免死锁？', a: '按账户编号从小到大加锁，不管谁转给谁。编号可能相同的对象，再加一把全局的「加时赛」锁来裁决。放到数据库里，就是让所有事务按主键顺序更新这两行。' },
        { q: '锁太多，没法全局排序怎么办？', a: '一是用 {tryLock} 加超时，失败就全放掉、随机退避后重来；二是减少嵌套，把「拿着锁调用别人」改成先复制出数据、放开锁再调用；三是把相关的状态交给一个线程专门管理，用消息传递代替加锁。' },
      ] },
      { lv: 3, q: '讲讲银行家算法。', a: '每个进程先声明最大需求。来了一个申请，依次检查：不超过它还需要的量；不超过当前可用的量；==假设批准后系统仍然安全==。\n\n安全性检查：拿当前可用的量去找一个「剩余需求能被满足」的进程，假设它做完并归还全部资源，可用量增加，再找下一个。所有进程都能排进去就是安全，得到的顺序叫安全序列。只有安全才真的分配，否则让它等。', f: [
        { q: '安全序列唯一吗？', a: '不一定，可以有很多个，只要能找到一个就算安全。而且查找时不需要回溯：只要某个进程现在能满足，先让它做完只会让可用资源变多，不会让别人变得更难满足。' },
        { q: '时间复杂度是多少？', a: 'O(m × n²)，m 是资源种类，n 是进程数。最坏情况要扫 n 轮，每轮看 n 个进程，每个进程比较 m 种资源。' },
        { q: '它和死锁检测算法有什么区别？', a: '流程几乎一样，但用的数据不同。避免用的是「**最大**还可能要多少」，是未雨绸缪；检测用的是「**现在**正在申请多少」，判断眼下有没有已经死锁的进程。' },
      ] },
      { lv: 2, q: '哲学家就餐问题怎么解决？', a: '- 用初值为 4 的信号量，最多 4 人同时去拿筷子\n- 让一个人（或所有偶数号的人）反着拿\n- 加一把锁，只有左右两根都空闲时才一起拿起来\n\n前两种破坏循环等待，第三种破坏占有并等待。', f: [
        { q: '为什么限制 4 个人就一定不会死锁？', a: '5 根筷子分给 4 个人，哪怕每人先拿一根，还剩一根。这一根旁边至少有一个已经拿了一根的人，他能凑齐一双，吃完就会放下两根，别人接着能吃。' },
        { q: '哪种办法并发度最高？', a: '5 个人最多同时有 2 个人在吃。「两根一起拿」不会有人占着一根干等，通常最接近这个上限，但要防止某个人被左右邻居轮流夹击而饿死，可以再加排队机制。' },
      ] },
      { lv: 3, q: '线上怀疑发生了死锁，怎么排查？', a: '1. 先看现象：请求卡住不返回，CPU 却很低，线程数在涨\n2. 导出线程栈：Java 用 {jstack}，它会自动找出互相等待的线程；C/C++ 用 {gdb} 导出所有线程的调用栈\n3. 找到谁拿着哪把锁、在等哪把锁，画出等待关系\n4. 对照代码，统一加锁顺序', f: [
        { q: '栈里没有报告死锁，但就是全部卡住，可能是什么？', a: '- **线程池自己等自己**：任务里又提交子任务到同一个池，并等它的结果，池满了就卡死\n- **等不到的外部资源**：数据库连接池耗尽、下游没设超时\n- **丢了通知**：条件变量没人唤醒\n\n这些 {jstack} 不会标成死锁，要看大家==停在同一行代码==的是谁。' },
        { q: '数据库的死锁怎么处理？', a: 'InnoDB 会自动检测，回滚代价较小的一方，应用收到死锁错误后==应该重试整个事务==。用 {SHOW ENGINE INNODB STATUS} 能看到最近一次的详情。根治办法是让事务按固定顺序访问行、缩短事务、建好索引以减少锁的范围。' },
      ] },
      { lv: 2, q: '死锁、活锁、饥饿有什么区别？', a: '- **死锁**：互相等待，都不动，自己解不开\n- **活锁**：都在不停地动作和让步，但没有实质进展，CPU 可能很高\n- **饥饿**：系统整体在前进，只是某一个总是轮不到', f: [
        { q: '举个后端里活锁的例子。', a: '两个事务冲突后都立刻回滚重试，又以同样的节奏再次冲突；或者一条「毒消息」处理失败、放回队列、马上又被取出，永远循环。解法是重试加随机退避、限制次数，超过就丢进死信队列。' },
      ] },
    ],
    refs: [['OSTEP：常见并发问题（死锁，PDF）', 'https://pages.cs.wisc.edu/~remzi/OSTEP/threads-bugs.pdf'], ['内核文档：lockdep 的设计', 'https://docs.kernel.org/locking/lockdep-design.html'], ['内核文档：hung_task 参数', 'https://docs.kernel.org/admin-guide/sysctl/kernel.html'], ['MySQL 手册：InnoDB 死锁', 'https://dev.mysql.com/doc/refman/8.4/en/innodb-deadlocks.html']],
  });

  /* ---------- 资源分配图 ---------- */
  CS.demo('os-rag', {
    title: '画出来，环就藏不住了', size: [940, 380],
    options: [{ key: 'm', label: '每种资源', value: 'one', choices: [['one', '只有一份'], ['two', '有两份']] }],
    setup(s, o) {
      const P = (k, x, y, n, t) => { s.n[k] = s.box(x, y, 76, 76, { r: 38, label: n, tone: t, size: 17 }); }, R = (k, x, y, n, c) => { s.n[k] = s.box(x, y, 118, 78, { label: n, tone: 'gray', size: 15, ty: -14, r: 4 }); s.d[k] = Array.from({ length: c }, (_, i) => CS.S('circle', { cx: (i - (c - 1) / 2) * 34, cy: 15, r: 7, style: 'fill:var(--e)' }, s.n[k].el)); };
      if (o.m === 'one') { P('p1', 190, 190, 'P1', 'blue'); P('p2', 750, 190, 'P2', 'orange'); R('r1', 470, 70, '资源 R1', 1); R('r2', 470, 310, '资源 R2', 1); } else { P('p1', 250, 190, 'P1', 'blue'); P('p3', 690, 190, 'P3', 'orange'); P('p2', 850, 70, 'P2', 'gray'); P('p4', 90, 310, 'P4', 'gray'); R('r1', 470, 70, '资源 R1', 2); R('r2', 470, 310, '资源 R2', 2); }
      s.line(20, 28, 60, 28, { tone: 'green', lw: 3 }); s.text(70, 28, '已经拿到', { size: 13, anchor: 'start', cls: 'mut' }); s.line(20, 52, 60, 52, { tone: 'red', lw: 3, dash: true }); s.text(70, 52, '正在等', { size: 13, anchor: 'start', cls: 'mut' });
    },
    steps: o => {
      const own = (s, r, p, id) => s.arrow(s.n[r], s.n[p], { tone: 'green', ms: 500, lw: 3 }).then(n => { s.n[id] = n; }), want = (s, p, r, id) => s.arrow(s.n[p], s.n[r], { tone: 'red', ms: 500, lw: 3, dash: true }).then(n => { s.n[id] = n; });
      return o.m === 'one' ? [
        { t: 'P1 拿到了 R1', d: '箭头从资源指向进程，表示已经归它了。', run: s => own(s, 'r1', 'p1', 'e1') },
        { t: 'P2 拿到了 R2', d: '到这里互不相干，一切正常。', run: s => own(s, 'r2', 'p2', 'e2') },
        { t: 'P1 还想要 R2', d: '箭头从进程指向资源，表示在等。R2 在 P2 手里，==P1 只能等 P2==。这时还不算死锁，P2 干完就好了。', run: s => want(s, 'p1', 'r2', 'e3') },
        { t: 'P2 也想要 R1：环闭合了', d: 'P1 → R2 → P2 → R1 → P1，顺着箭头走一圈回到原点。每种资源只有一份，==有环就是死锁==。', async run(s) { await want(s, 'p2', 'r1', 'e4'); s.n.t = s.text(470, 190, '死锁', { size: 30, weight: 800, tone: 'red' }); if (!s.instant) await Promise.all([s.n.t.pop(), s.n.p1.shake(), s.n.p2.shake()]); } },
        { t: '假如 P2 也先拿 R1', d: '规定人人先拿 R1 再拿 R2。那么 P2 一开始就会卡在 R1 上，==手里没有 R2==，P1 顺利拿到 R2，做完归还。环根本形不成。', async run(s) { ['e2', 'e3', 'e4', 't'].forEach(k => s.n[k].hide()); await s.wait(300); await want(s, 'p2', 'r1', 'e5'); await own(s, 'r2', 'p1', 'e6'); s.n.ok = s.check(190, 128); } },
      ] : [
        { t: 'R1 的两份给了 P2 和 P3', d: '方块里的每个圆点是一份。', async run(s) { await Promise.all([own(s, 'r1', 'p2', 'e1'), own(s, 'r1', 'p3', 'e2')]); } },
        { t: 'R2 的两份给了 P1 和 P4', d: '资源全分出去了，暂时没人在等。', async run(s) { await Promise.all([own(s, 'r2', 'p1', 'e3'), own(s, 'r2', 'p4', 'e4')]); } },
        { t: 'P1 要 R1，P3 要 R2：出现了环', d: 'P1 → R1 → P3 → R2 → P1，确实是一个环。死锁了吗？==先别急着下结论。==', async run(s) { await Promise.all([want(s, 'p1', 'r1', 'e5'), want(s, 'p3', 'r2', 'e6')]); s.n.t = s.text(470, 190, '死锁？', { size: 26, weight: 800, tone: 'yellow' }); if (!s.instant) await s.n.t.pop(); } },
        { t: 'P4 不在环里，它会做完', d: 'P4 手里有一份 R2，而且它==什么都不等==。干完活就归还。', async run(s) { if (!s.instant) await s.n.p4.pulse(2); s.n.e4.hide(); s.n.p4.dim(0.3); s.n.c4 = s.check(90, 250); } },
        { t: 'P3 拿到它，环解开了', d: 'P3 凑齐资源，做完归还，P1 接着也能走。所以==多份资源时，有环不等于死锁==，要看环外面有没有人能帮忙解开。', async run(s) { s.n.e6.hide(); await own(s, 'r2', 'p3', 'e7'); s.n.t.label('没死锁').tone('green'); s.n.c3 = s.check(690, 128); if (!s.instant) await s.n.t.pop(); } },
      ];
    },
  });

  /* ---------- 进度图 ---------- */
  const OPS = { a: [['锁 1', 1, 1], ['干活'], ['锁 2', 2, 1], ['干活'], ['放 2', 2, 0], ['放 1', 1, 0]], b: [['锁 2', 2, 1], ['干活'], ['锁 1', 1, 1], ['干活'], ['放 1', 1, 0], ['放 2', 2, 0]] };
  CS.demo('os-progress', {
    type: 'widget', title: '每一种交错执行，都是图上的一条路',
    intro: '从左下角出发，走到右上角才算两个线程都做完。红格子表示两人同时拿着同一把锁，不可能走进去。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), wrap = el('div.w-two'), box = el('div', { style: { overflowX: 'auto' } }), side = el('div'), msg = el('div.w-msg'), st = el('div.w-grid', { style: { margin: '0 0 12px' } });
      root.append(bar, wrap); wrap.append(box, side);
      let pos = [0, 0], path = [[0, 0]], timer = 0, note = '';
      const B = () => (v.o === 'rev' ? OPS.b : OPS.a), holds = (ops, n, k) => { let h = false; for (let i = 0; i < n; i++) if (ops[i][1] === k) h = !!ops[i][2]; return h; };
      const bad = (a, b) => [1, 2].some(k => holds(OPS.a, a, k) && holds(B(), b, k)), okTo = (a, b) => a <= 6 && b <= 6 && !bad(a, b);
      const alive = () => { const m = {}; for (let a = 6; a >= 0; a--) for (let b = 6; b >= 0; b--) m[a + ',' + b] = !bad(a, b) && ((a === 6 && b === 6) || (a < 6 && m[a + 1 + ',' + b]) || (b < 6 && m[a + ',' + (b + 1)]) || false); return m; };
      const move = who => { const [a, b] = pos, n = who === 'a' ? [a + 1, b] : [a, b + 1], ops = who === 'a' ? OPS.a : B(), i = who === 'a' ? a : b, N = who === 'a' ? 'A' : 'B'; if (i >= 6) { note = N + ' 已经做完了。'; return false; } if (!okTo(...n)) { note = '==' + N + ' 卡住==：它要「' + ops[i][0] + '」，可这把锁在 ' + (N === 'A' ? 'B' : 'A') + ' 手里。'; return false; } pos = n; path.push(n); note = N + ' 执行：' + ops[i][0] + '。'; return true; };
      const reset = () => { clearInterval(timer); timer = 0; pos = [0, 0]; path = [[0, 0]]; note = ''; draw(); };
      const dead = () => { const [a, b] = pos; return !(a === 6 && b === 6) && !(a < 6 && okTo(a + 1, b)) && !(b < 6 && okTo(a, b + 1)); };
      const auto = () => { if (timer) return; if (pos[0] === 6 && pos[1] === 6 || dead()) { pos = [0, 0]; path = [[0, 0]]; } timer = setInterval(() => { const opt = ['a', 'b'].filter(w => (w === 'a' ? okTo(pos[0] + 1, pos[1]) : okTo(pos[0], pos[1] + 1))); if (!opt.length || !root.isConnected) { clearInterval(timer); timer = 0; } else move(opt[Math.floor(Math.random() * opt.length)]); draw(); }, 260); };
      const draw = () => {
        const C = 52, X0 = 74, Y0 = 14, S = CS.S, W = X0 + 7 * C + 8, H = Y0 + 7 * C + 62, m = alive(), svg = S('svg', { viewBox: '0 0 ' + W + ' ' + H, style: 'display:block;width:100%;max-width:470px;min-width:330px;height:auto;font-family:var(--sans)' });
        for (let a = 0; a < 7; a++) for (let b = 0; b < 7; b++) { const no = bad(a, b), risk = !no && !m[a + ',' + b], g = S('g', { class: 't-' + (no ? 'red' : risk ? 'yellow' : a === 6 && b === 6 ? 'green' : 'gray') }, svg); S('rect', { x: X0 + a * C + 1.5, y: Y0 + (6 - b) * C + 1.5, width: C - 3, height: C - 3, rx: 4, fill: no || risk || (a === 6 && b === 6) ? 'var(--f)' : 'var(--panel)', stroke: 'var(--e)', 'stroke-width': no || risk ? 1.6 : 0.6, 'stroke-dasharray': no ? '4 3' : '' }, g); }
        const tx = (x, y, s, o) => { const t = S('text', Object.assign({ x, y, 'font-size': 12.5, 'text-anchor': 'middle', fill: 'var(--ink2)' }, o), svg); t.textContent = s; };
        OPS.a.forEach((p, i) => tx(X0 + (i + 1) * C, Y0 + 7 * C + 18, p[0], p[1] ? { 'font-weight': 700, fill: 'var(--ink)' } : {})); B().forEach((p, i) => tx(X0 - 8, Y0 + (6 - i) * C + 4, p[0], Object.assign({ 'text-anchor': 'end' }, p[1] ? { 'font-weight': 700, fill: 'var(--ink)' } : {})));
        tx(X0 + 3.5 * C, Y0 + 7 * C + 44, '线程 A 的进度 →', { 'font-size': 13.5, 'font-weight': 600 }); const g = S('g', { transform: 'translate(14 ' + (Y0 + 3.5 * C) + ') rotate(-90)' }, svg), t = S('text', { 'font-size': 13.5, 'font-weight': 600, 'text-anchor': 'middle', fill: 'var(--ink2)' }, g); t.textContent = '线程 B 的进度 →';
        const ctr = ([a, b]) => [X0 + (a + 0.5) * C, Y0 + (6.5 - b) * C], P = path.map(ctr), gg = S('g', { class: 't-blue' }, svg); S('polyline', { points: P.map(p => p.join(',')).join(' '), fill: 'none', stroke: 'var(--e)', 'stroke-width': 4, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, gg); const [cx, cy] = ctr(pos); S('circle', { cx, cy, r: 10, fill: dead() ? 'var(--bad)' : 'var(--e)', stroke: 'var(--panel)', 'stroke-width': 3 }, S('g', { class: dead() ? 't-red' : 't-blue' }, svg));
        box.textContent = ''; box.append(svg);
        const own = k => (holds(OPS.a, pos[0], k) ? 'A' : holds(B(), pos[1], k) ? 'B' : '空闲');
        st.textContent = ''; st.append(...[1, 2].map(k => el('div.w-cell', el('span', '锁 ' + k), el('b', own(k)))));
        const risk = !m[pos.join(',')], fin = pos[0] === 6 && pos[1] === 6;
        msg.innerHTML = CS.inline((note ? note + ' ' : '') + (fin ? '**两个线程都做完了。**' : dead() ? '**死锁。** A 拿着锁 1 等锁 2，B 拿着锁 2 等锁 1，两个方向都走不动。' : risk ? '**已经进入黄色区域**：现在还能走，但无论怎么走都到不了终点。' : v.o === 'same' ? '两人都是先锁 1 再锁 2，图上==没有黄色格子==：怎么走都能到终点。' : '试着让 A 先走一步拿到锁 1，再让 B 走一步拿到锁 2。'));
      };
      controls(bar, [{ type: 'seg', key: 'o', label: '拿锁顺序', choices: [['rev', '相反'], ['same', '相同']] }], v, reset);
      side.append(st, el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '0 0 12px' } }, el('button.c-btn.t-blue', { onclick: () => { move('a'); draw(); } }, 'A 走一步'), el('button.c-btn.t-orange', { onclick: () => { move('b'); draw(); } }, 'B 走一步'), el('button.c-btn', { onclick: auto }, '随机跑一次'), el('button.c-btn', { onclick: reset }, '重来')), msg);
      draw(); return () => clearInterval(timer);
    },
  });

  /* ---------- 哲学家就餐 ---------- */
  CS.demo('os-philo', {
    type: 'sim', title: '五个人，五根筷子', size: [940, 420],
    stats: [{ key: 'n', label: '一共吃了', tone: 'green' }, { key: 'c', label: '平均同时在吃', tone: 'blue' }, { key: 'w', label: '手里拿一根干等', tone: 'yellow' }, { key: 'd', label: '状态', tone: 'red' }],
    controls: [{ type: 'seg', key: 'm', label: '办法', choices: [['left', '都先拿左手'], ['four', '最多 4 人上桌'], ['rev', '一人反着拿'], ['both', '两根一起拿']], reset: true }, { type: 'range', key: 't', label: '思考多久', min: 0, max: 2, step: 0.1, value: 0.4, fmt: x => x.toFixed(1) + ' 秒' }],
    init(s) {
      const d = (s.d = { t: 0, P: [], F: Array(5).fill(-1), eat: 0, sum: 0, dead: 0 }), CX = 270, CY = 212;
      CS.S('circle', { cx: CX, cy: CY, r: 98, class: 'pn' }, s.back); s.n.mid = s.text(CX, CY, '', { size: 19, weight: 800, tone: 'red' });
      d.fk = d.F.map((_, i) => { const a = -Math.PI / 2 + (i - 0.5) * Math.PI * 0.4; const g = s.group(CX + Math.cos(a) * 82, CY + Math.sin(a) * 82).tone('gray'); g.home = [g.x, g.y]; CS.S('line', { x1: -Math.cos(a) * 20, y1: -Math.sin(a) * 20, x2: Math.cos(a) * 20, y2: Math.sin(a) * 20, style: 'stroke:var(--e);stroke-width:6;stroke-linecap:round' }, g.el); return g; });
      for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + i * Math.PI * 0.4, x = CX + Math.cos(a) * 158, y = CY + Math.sin(a) * 158; const n = s.box(x, y, 74, 74, { r: 37, label: '哲学家 ' + (i + 1), sub: '思考', tone: 'gray', size: 12.5, subSize: 12.5, subMono: false }); d.P.push({ i, n, st: 'think', w: 0.2 + Math.random() * 0.5, has: [], meals: 0, x, y }); s.text(590, 66 + i * 58, '哲学家 ' + (i + 1), { size: 13.5, anchor: 'start', weight: 600 }); CS.S('rect', { x: 676, y: 56 + i * 58, width: 200, height: 20, rx: 4, class: 'pn' }, s.back); d.P[i].bar = CS.S('rect', { x: 676, y: 56 + i * 58, width: 0, height: 20, rx: 4, style: 'fill:var(--e)' }, s.group(0, 0).tone('green').el); d.P[i].tx = s.text(886, 66 + i * 58, '0', { size: 14, weight: 700, anchor: 'start' }); }
      s.text(590, 26, '每人吃了几次', { size: 13.5, weight: 600, anchor: 'start', cls: 'mut' });
    },
    tick(s, dt, v, api) {
      const d = s.d, L = i => i, R = i => (i + 1) % 5; d.t += dt;
      const seq = i => (v.m === 'rev' && i === 4 ? [R(i), L(i)] : [L(i), R(i)]), seated = () => d.P.filter(p => p.st === 'one' || p.st === 'two' || p.st === 'eat').length;
      d.P.forEach(p => {
        const [a, b] = seq(p.i);
        if (p.st === 'think') { p.w -= dt; if (p.w <= 0) p.st = 'hungry'; }
        if (p.st === 'hungry') {
          if (v.m === 'both') { if (d.F[a] < 0 && d.F[b] < 0) { d.F[a] = d.F[b] = p.i; p.st = 'eat'; p.w = 0.9; } }
          else if (d.F[a] < 0 && (v.m !== 'four' || seated() < 4)) { d.F[a] = p.i; p.st = 'one'; p.w = 0.55; }
        } else if (p.st === 'one') { p.w -= dt; if (p.w <= 0) p.st = 'two'; }
        if (p.st === 'two' && d.F[b] < 0) { d.F[b] = p.i; p.st = 'eat'; p.w = 0.9; }
        if (p.st === 'eat') { p.w -= dt; if (p.w <= 0) { d.F[a] = d.F[b] = -1; p.meals++; d.eat++; p.st = 'think'; p.w = v.t * (0.6 + Math.random() * 0.8) + 0.05; } }
      });
      const k = Math.min(1, dt * 12);
      d.fk.forEach((g, i) => { const o = d.F[i], h = g.home, p = o < 0 ? null : d.P[o], tx = p ? h[0] + (p.x - h[0]) * 0.3 : h[0], ty = p ? h[1] + (p.y - h[1]) * 0.3 : h[1]; g.set({ x: g.x + (tx - g.x) * k, y: g.y + (ty - g.y) * k }); g.tone(!p ? 'gray' : p.st === 'eat' ? 'green' : 'yellow'); });
      d.P.forEach(p => { const m = { think: ['思考', 'gray'], hungry: ['饿了', 'blue'], one: ['拿到一根', 'yellow'], two: ['等另一根', 'red'], eat: ['在吃', 'green'] }[p.st]; p.n.sub(m[0]).tone(m[1]); const M = Math.max(10, ...d.P.map(q => q.meals)); p.bar.setAttribute('width', 200 * p.meals / M); p.tx.label(String(p.meals)); });
      const ne = d.P.filter(p => p.st === 'eat').length, dl = d.P.every(p => p.st === 'two'); d.sum += ne * dt; d.dead = dl ? d.dead + dt : 0;
      s.n.mid.label(dl ? '死锁' : '');
      api.stat('n', d.eat + ' 次'); api.stat('c', (d.sum / d.t).toFixed(2) + ' 人'); api.stat('w', d.P.filter(p => p.st === 'two' || p.st === 'one').length + ' 人'); api.stat('d', dl ? '死锁 ' + d.dead.toFixed(0) + ' 秒' : '正常', dl ? 'red' : 'green');
      const g = dl ? '五个人各拿着左手那根，都在等右手那根，==没有人会先放下==。换一种办法，或者重新来过再碰碰运气。' : { left: '人人先拿左边。能不能撞上死锁全看时机，把思考时间调短，==很快就会全体卡住==。', four: '最多 4 个人能伸手，==5 根筷子里总有一根多出来==，一定有人能凑齐一双。', rev: '最后一个人先拿右边。他和第一个人抢的是同一根，==等待关系连不成一圈==。', both: '两根都空着才动手，==没有人拿着一根干等==。看右边的次数，留意有没有人明显吃得少。' }[v.m];
      if (g !== d.g) { d.g = g; api.log(g); }
    },
  });

  /* ---------- 银行家算法 ---------- */
  CS.demo('os-banker', {
    type: 'widget', title: '当一回银行家：批，还是不批',
    intro: '三种资源的总量是 A 10、B 5、C 7。先点「申请」试一组，批准后会真的记账，再试下一组。',
    mount(root, { controls }) {
      const MAX = [[7, 5, 3], [3, 2, 2], [9, 0, 2], [2, 2, 2], [4, 3, 3]], A0 = [[0, 1, 0], [2, 0, 0], [3, 0, 2], [2, 1, 1], [0, 0, 2]], TOT = [10, 5, 7], v = {};
      let A = A0.map(r => r.slice()), res = null;
      const avail = M => TOT.map((t, k) => t - M.reduce((a, r) => a + r[k], 0)), need = (M, i) => MAX[i].map((m, k) => m - M[i][k]), le = (x, y) => x.every((n, k) => n <= y[k]), S = x => '(' + x.join(', ') + ')';
      const safe = M => { let w = avail(M), left = [0, 1, 2, 3, 4], seq = []; for (;;) { const p = left.find(i => le(need(M, i), w)); if (p == null) break; w = w.map((x, k) => x + M[p][k]); seq.push([p, w.slice(), need(M, p)]); left = left.filter(i => i !== p); } return { ok: !left.length, seq, left, w }; };
      const tab = el('div.tbl', { style: { margin: '0 0 14px' } }), bar = el('div.d-panel'), out = el('div'); root.append(tab, bar, out);
      const refs = controls(bar, [{ type: 'seg', key: 'p', label: '谁来申请', choices: [[1, 'P1'], [0, 'P0'], [2, 'P2'], [3, 'P3'], [4, 'P4']] }, { type: 'range', key: 'a', label: 'A 要几个', min: 0, max: 5, value: 1 }, { type: 'range', key: 'b', label: 'B 要几个', min: 0, max: 5, value: 0 }, { type: 'range', key: 'c', label: 'C 要几个', min: 0, max: 5, value: 2 }], v, () => { res = null; draw(); });
      const ask = () => { const r = [v.a, v.b, v.c], n = need(A, v.p), av = avail(A); res = { p: v.p, r, n, av }; if (!le(r, n)) res.st = 1; else if (!le(r, av)) res.st = 2; else { const M = A.map(x => x.slice()); M[v.p] = M[v.p].map((x, k) => x + r[k]); res.s = safe(M); if (res.s.ok) { A = M; res.st = 0; } else res.st = 3; res.w0 = avail(M); } draw(); };
      const pre = (p, r) => { refs.p.set(p); refs.a.set(r[0]); refs.b.set(r[1]); refs.c.set(r[2]); ask(); };
      root.insertBefore(el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '0 0 12px' } }, el('button.c-btn.t-blue', { onclick: ask }, '申请'), el('button.c-btn', { onclick: () => { A = A0.map(r => r.slice()); res = null; draw(); } }, '恢复初始'), el('span', { style: { alignSelf: 'center', color: 'var(--ink2)', fontSize: '14px' } }, '现成的例子：'), ...[[1, [1, 0, 2]], [4, [3, 3, 0]], [0, [0, 2, 0]]].map(([p, r]) => el('button.c-btn', { onclick: () => pre(p, r) }, 'P' + p + ' 要 ' + S(r)))), out);
      const line = (ok, h) => el('div', { style: { display: 'flex', gap: '10px', padding: '6px 0', alignItems: 'baseline' } }, el('b', { style: { color: ok == null ? 'var(--ink3)' : ok ? 'var(--ok)' : 'var(--bad)', width: '18px', flex: 'none' } }, ok == null ? '–' : ok ? '✓' : '✗'), el('span', { html: CS.inline(h) }));
      const draw = () => {
        const av = avail(A); tab.textContent = '';
        tab.append(el('table', el('thead', el('tr', ['进程', '已经拿到 (A, B, C)', '最多要 (A, B, C)', '还需要 (A, B, C)'].map(t => el('th', t)))), el('tbody', MAX.map((m, i) => el('tr', { style: { background: i === v.p ? 'var(--bg3)' : '' } }, el('td', el('b', 'P' + i)), el('td', el('code', S(A[i]))), el('td', el('code', S(m))), el('td', el('code', S(need(A, i)))))), el('tr', el('td', el('b', '可用')), el('td', el('b', { style: { color: 'var(--ok)', fontFamily: 'var(--mono)' } }, S(av))), el('td'), el('td')))));
        out.textContent = ''; if (!res) { out.append(el('div.w-msg', { html: CS.inline('现在是安全的，其中一个安全序列：**' + safe(A).seq.map(x => 'P' + x[0]).join(' → ') + '**。调好数量，点「申请」。') })); return; }
        const { st, r, n, av: a0, s: q, w0 } = res, N = 'P' + res.p;
        out.append(line(st !== 1, '申请 ' + S(r) + ' 有没有超过还需要的 ' + S(n) + '？' + (st === 1 ? '**超了，说话不算数，直接拒绝。**' : '没超。')));
        out.append(line(st === 1 ? null : st !== 2, '手头的 ' + S(a0) + ' 够不够？' + (st === 1 ? '' : st === 2 ? '**不够，' + N + ' 先等着。**' : '够。')));
        out.append(line(st === 1 || st === 2 ? null : st === 0, '假装批准，能不能排出安全序列？' + (st === 3 ? '**排不出来。**' : st === 0 ? '**可以。**' : '')));
        if (q) {
          const row = el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', margin: '10px 0' } }), card = (t, a, b) => el('div.t-' + t, { style: { border: '1.5px solid var(--e)', background: 'var(--f)', color: 'var(--x)', borderRadius: '6px', padding: '6px 10px', fontSize: '13.5px', lineHeight: 1.45 } }, el('b', a), el('br'), b);
          row.append(card('gray', '假装批准后', '可用 ' + S(w0))); q.seq.forEach(([p, w]) => row.append(el('span', '→'), card('green', 'P' + p + ' 能做完', '归还后可用 ' + S(w)))); if (!q.ok) row.append(el('span', '→'), card('red', '卡住了', q.left.map(i => 'P' + i).join('、') + ' 都不够')); out.append(row);
        }
        out.append(el('div.w-msg', { html: CS.inline(st === 0 ? '**批准。** 账已经记上。安全序列：' + q.seq.map(x => 'P' + x[0]).join(' → ') + '。' : st === 3 ? '**拒绝。** 手头明明够，但批了之后' + (q.seq.length ? '，就算等 ' + q.seq.map(x => 'P' + x[0]).join('、') + ' 做完归还，也只有 ' : '剩下 ') + S(q.w) + '，满足不了任何一个还没做完的进程。==不是已经死锁，而是可能走进死胡同==，所以让 ' + N + ' 等一等。' : st === 2 ? '**等待。** 不是拒绝，等别人归还了再说。' : '**拒绝。** 最大需求是当初自己报的，不能超。') }));
      };
      draw();
    },
  });
})();
