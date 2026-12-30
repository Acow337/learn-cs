(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'os-sched', line: 'O', no: 3, freq: 3,
    name: 'CPU 调度：下一个让谁跑', short: 'CPU 调度', en: 'CPU Scheduling, CFS & EEVDF', kw: 'FCFS 先来先服务 SJF 短作业优先 SRTF HRRN 高响应比 时间片轮转 RR 多级反馈队列 MLFQ CFS EEVDF vruntime nice 权重 lag 实时调度 SCHED_FIFO SCHED_RR SCHED_DEADLINE sched_ext 抢占 cpu.max 限流 护航效应',
    sum: '几个核，几百个想跑的线程，谁先谁后。从教科书算法讲到 Linux 今天用的 EEVDF。',
    lead: 'CPU 只有几个核，想跑的线程却有几百个。调度器每隔几毫秒就要回答一次：==下一个让谁跑，跑多久==。没有完美答案，因为「总量大」「响应快」「人人公平」三个目标互相打架。',
    tldr: [
      '周转时间 = 完成 − 到达；等待时间 = 周转 − 运行；响应时间 = 第一次得到 CPU − 到达。',
      '先来先服务最简单，但一个长任务排在前面，后面全被堵住，叫**护航效应**。',
      '短作业优先的平均等待最短，但要==预先知道运行时间==，长任务还可能饿死。',
      '时间片轮转响应快。片太短，切换吃掉 CPU；片太长，退化成先来先服务。',
      '**多级反馈队列**不用预知：新来的先给高优先级，份额用完就降级，再定期把所有人提回顶层。',
      'Linux 普通任务从 6.6 起用 **EEVDF**：先看==谁被亏欠==，再从中挑==截止时间最早==的。',
      'nice 每差一级，权重约差 1.25 倍；分到的份额 = 自己的权重 ÷ 总权重。',
      '实时任务永远排在普通任务前面，{SCHED_FIFO} 没有时间片，靠保底机制防止它把整个核占死。',
    ],
    body: String.raw`
## 先说清楚在优化什么

| 指标 | 怎么算 | 谁最在乎 |
|---|---|---|
| 周转时间 | 完成时刻 − 到达时刻 | 离线批处理 |
| 等待时间 | 周转时间 − 真正运行的时间 | 用来比较算法好坏 |
| 响应时间 | 第一次得到 CPU − 到达时刻 | 交互程序、在线服务 |
| 吞吐量 | 单位时间完成多少任务 | 服务器 |
| 公平 | 每个人分到的份额合不合理 | 多用户、多租户 |

这些目标会打架：想让周转短，就要让短任务插队；想让人人公平，就得不停地切换，切换本身又耗时间。

## 经典算法：自己排一遍

改一改到达时间和运行时间，或者直接换一组预设。细线表示在等，方块表示在跑。

@demo os-gantt

| 算法 | 会不会中途换人 | 好处 | 毛病 |
|---|---|---|---|
| 先来先服务 FCFS | 不会 | 最简单，不会饿死 | 护航效应：小任务被大任务堵住 |
| 短作业优先 SJF | 不会 | 平均等待短 | 要预知时长，长任务可能饿死 |
| 最短剩余时间 SRTF | 会 | 平均等待最短 | 同上，切换更多 |
| 高响应比优先 HRRN | 不会 | 照顾短任务，也照顾等得久的 | 仍要预知时长 |
| 时间片轮转 RR | 会 | 响应快，人人有份 | 平均周转通常较长 |

> 响应比 =（已等待时间 + 运行时间）÷ 运行时间

所有任务同时到达时，可以证明 SJF 的平均等待时间最短；有先有后时，最短的是 SRTF。但它们都有一个致命的前提：==谁会提前告诉你自己要跑多久？==

:::tip 时间片该取多长
要远大于一次切换的开销，又要让大多数短任务一片就能跑完。假设每次切换总共花 5 微秒：时间片取 100 微秒，差不多 5% 的 CPU 耗在切换上；取 3 毫秒，只剩不到 0.2%。
:::

## 多级反馈队列：不预知，但会观察

既然不知道一个任务要跑多久，就==看它过去的表现来猜==。每次只用一小会儿就去等 I/O 的，多半是交互程序；一口气把份额用光的，多半是计算任务。

@demo os-mlfq

规则只有四条：

1. 高优先级队列有人，就先跑高的；同一队列里轮流跑。
2. 新来的任务先放进**最高**一级。
3. 在某一级==累计==用完了份额，就降一级，不管中途让出过几次。
4. 每隔一段时间，把所有任务**提回最高一级**。

第 3 条的「累计」是用来防作弊的：如果只看「这次有没有用完」，程序可以每次用到 90% 就假装去等 I/O，永远赖在顶层。第 4 条防止长任务饿死，也给了中途改变行为的程序一次重新做人的机会。Windows 和 BSD 系的调度器都有它的影子。

## Linux 怎么做到公平：从 CFS 到 EEVDF

2007 年进入 2.6.23 的 **CFS** 思路很优雅：给每个任务记一个**虚拟运行时间**，跑得越久涨得越多，权重越大涨得越慢；每次都挑数值最小的那个来跑。时间一长，大家的虚拟时间齐头并进，就是公平。

> 虚拟运行时间的增量 = 实际运行时间 × 1024 ÷ 权重

它的短板是只会说「谁跑得少」，不会说「谁比较急」。2023 年的 6.6 换成了 **EEVDF**，分两步选人：

- 先看资格：虚拟时间没有超过平均线的，说明==被亏欠了==（lag 不小于 0），才有资格。
- 再看紧急：有资格的人里，==虚拟截止时间最早==的先跑。截止时间 = 开始时的虚拟时间 + 自己申请的时间片 ÷ 权重。

@demo os-fair

| nice | −20 | −10 | −5 | 0 | 5 | 10 | 19 |
|---|---|---|---|---|---|---|---|
| 权重 | 88761 | 9548 | 3121 | 1024 | 335 | 110 | 15 |

nice 改的是**抢 CPU 时的份额**，不是上限。两个 nice 0 的任务各得一半；把其中一个调到 nice 5，它分到 335 ÷ (1024 + 335)，约 25%。如果机器上只有它自己，照样能跑满。

:::deep 短时间片到底换来了什么
在 EEVDF 里，申请的时间片越短，截止时间就越早，==轮到得越勤，但总份额不变==。对延迟敏感的程序，从 6.12 起可以用 {sched_setattr} 给自己申请更短的片。默认的片长是 0.7 毫秒 × (1 + log₂ 核数)，核数最多按 8 算，所以 8 核以上的机器是 2.8 毫秒（6.15 之前基数是 0.75 毫秒，对应 3 毫秒）。
:::

## 普通任务上面，还有别的阶层

调度器按「调度类」从高到低挨个问，上面的有人要跑，就轮不到下面：

| 调度类 | 策略 | 特点 |
|---|---|---|
| deadline | {SCHED_DEADLINE} | 声明「每 P 毫秒给我 R 毫秒」，先检查答不答应得起 |
| 实时 | {SCHED_FIFO}、{SCHED_RR} | 优先级 1 到 99，大的先跑。FIFO 不限时，RR 的时间片默认 100 毫秒 |
| 公平 | {SCHED_OTHER}、{SCHED_BATCH}、{SCHED_IDLE} | 绝大多数程序都在这里 |
| ext | {SCHED_EXT} | 6.12 起，可以用 eBPF 自己写调度策略 |

:::warn 实时线程写成死循环会怎样
它会把同一个核上的普通任务全部压住，包括你的 SSH。内核留了保底：老版本限制实时任务每秒最多跑 0.95 秒；6.12 起改由专门的保底机制，每秒给普通任务留出 50 毫秒。机器不会彻底死掉，但会慢得像死了一样。
:::

:::case CPU 只用了 40%，接口却时不时卡一下
容器的 CPU 限额是另一层机制：cgroup 每 100 毫秒发一次配额，==用完就全体停下，等下一个周期==。限 2 核就是每周期 200 毫秒的 CPU 时间，十几个线程一拥而上，二十毫秒就能花光，剩下八十毫秒只能干等。平均利用率看着不高，延迟却全是尖刺。看 {cpu.stat} 里的 {nr_throttled} 就能确认。
:::

## 什么时候会发生调度

- **主动让出**：等 I/O、等锁、睡眠、退出。
- **被动换下**：时钟中断发现它该让位了，或者更该跑的任务被唤醒。这时只是贴一个标记，等到返回用户态、退出中断这类==安全的时机==才真正切换，见[时钟中断那条时间线](#os-syscall)。

:::deep 内核态能不能被抢占
用户态随时可以被抢占，内核态要看编译时选的抢占模型。过去服务器发行版多用 voluntary，只在约定好的几个点让出。6.13 加入了 lazy 模型：先贴标记，拖到返回用户态或下一次时钟中断再切。从 7.0 起，支持 lazy 的架构（包括 x86 和 ARM64）只剩 full 和 lazy 两种可选。追求硬实时的 PREEMPT_RT 则在 6.12 进入主线。
:::
`,
    myths: [
      { s: '把 nice 从 0 调到 5，这个程序最多就只能用 25% 的 CPU。', v: false, w: 'nice 只在**有人竞争**时起作用，决定的是相对份额。核空闲时它照样能跑满 100%。想限制上限要用 cgroup 的配额。' },
      { s: 'Linux 6.6 以后，选普通任务不再是简单地挑虚拟运行时间最小的那个。', v: true, w: 'EEVDF 先筛出没有超支的任务，再从里面挑虚拟截止时间最早的。虚拟运行时间还在用，但只用来判断有没有资格。' },
      { s: '时间片越短，系统响应越快，所以越短越好。', v: false, w: '每次切换都有直接开销，还会让缓存变冷。片短到和切换开销一个量级时，CPU 大部分时间都在换人，谁也跑不快。' },
      { s: '实时任务响应最快，所以把在线服务都设成 SCHED_FIFO 最好。', v: false, w: '实时任务会压住所有普通任务，包括内核里跑在普通优先级的线程、日志、监控。它适合每次只跑一小会儿、对时延有硬要求的任务，不适合吃 CPU 的业务逻辑。' },
    ],
    qa: [
      { lv: 3, q: '常见的进程调度算法有哪些？各有什么优缺点？', a: '- **先来先服务**：简单，不会饿死；短任务会被前面的长任务堵住\n- **短作业优先 / 最短剩余时间**：平均等待最短；要预知时长，长任务可能饿死\n- **高响应比优先**：响应比 =（等待 + 运行）÷ 运行，兼顾短任务和等得久的\n- **时间片轮转**：响应快、公平；平均周转较长，片长不好选\n- **优先级调度**：重要的先跑；低优先级可能饿死，要靠老化来提升\n- **多级反馈队列**：不用预知，根据行为动态调整，综合最好', f: [
        { q: '短作业优先需要知道运行时间，实际系统怎么办？', a: '两种思路。一是**用历史估计未来**：下次的预测值 = α × 上次实际值 +（1 − α）× 上次预测值，越近的历史权重越大。二是干脆不预测，像多级反馈队列那样，先当短任务对待，露馅了再降级。' },
        { q: '什么是护航效应？', a: '一个长任务占着 CPU，后面一串短任务只能跟着等，像车队被一辆慢车压着走。更糟的是长任务一去做 I/O，后面的短任务很快跑完也都去排队等 I/O，CPU 又空了下来，两种资源的利用率都低。' },
        { q: '时间片应该设多大？', a: '明显大于一次切换的总开销，同时让多数短任务一片之内能跑完。太小，切换占比过高；太大，退化成先来先服务，交互会卡。Linux 目前默认在 0.7 到 2.8 毫秒之间，随核数变化。' },
      ] },
      { lv: 3, q: 'CFS 是怎么做到公平的？', a: '给每个任务维护虚拟运行时间：实际运行时间 × 1024 ÷ 权重。用红黑树按它排序，每次选最左边、也就是最小的来运行。权重大的涨得慢，自然跑得多。长期看，所有任务的虚拟时间基本一致，实际得到的 CPU 就和权重成正比。', f: [
        { q: 'nice 值是怎么影响 CPU 分配的？', a: 'nice 映射成权重，nice 0 是 1024，每差一级约差 1.25 倍。份额 = 自己的权重 ÷ 所有可运行任务的总权重。两个任务差一级时，大约是 55% 对 45%，也就是常说的「差一级差 10% 左右」。' },
        { q: '一个任务睡了很久才醒，虚拟时间很小，会不会一直霸占 CPU？', a: '不会。CFS 在唤醒时会把它的虚拟时间拉到队列最小值附近，最多给一点补偿。EEVDF 的做法更讲究：睡之前欠它多少（lag），醒来还按这个数放回去，==睡觉期间不累积新的欠账==。' },
        { q: '为什么用红黑树，不用堆？', a: '不仅要取最小值，还要频繁删除中间的节点，任务睡眠、改优先级、迁移到别的核都会发生。红黑树的增删查都是 O(log n)，最左节点还能缓存。EEVDF 依然用红黑树，改成按截止时间排序，并在每个节点上记录子树里最小的虚拟时间，从而快速找到「有资格且最急」的那个。' },
      ] },
      { lv: 2, q: 'EEVDF 和 CFS 有什么不同？', a: 'CFS 只比较虚拟运行时间，谁小谁跑，表达不了「我不多要，但我很急」。EEVDF 加了两个概念：\n\n- **lag**：应得减去实得。大于等于 0 才有资格被选\n- **虚拟截止时间**：由申请的时间片和权重决定，有资格的里面挑最早的\n\n份额依旧由权重决定，延迟则由时间片长短决定，==两件事终于分开了==。', f: [
        { q: '为什么要先看资格？只看截止时间不行吗？', a: '不行。申请很短时间片的任务截止时间总是很早，如果不看资格，它就能连续被选中，拿走超出份额的 CPU。有了资格限制，跑超了就得等平均线追上来。' },
        { q: '任务能不能靠睡一小觉来逃掉自己的超支？', a: '早期会有这个漏洞。现在的内核用了延迟出队：欠着账去睡的任务先不移出队列，等虚拟时间把它的欠账追平了再真正移走，所以睡一下赖不掉。' },
      ] },
      { lv: 2, q: '多级反馈队列是怎么工作的？', a: '设多个优先级队列。新任务进最高级；高级别优先，同级轮转；在一个级别累计用完份额就降一级；周期性地把全部任务提回最高级。这样短任务和交互任务停在高处，响应快；长任务沉到低处，用更长的时间片跑，切换少。', f: [
        { q: '怎么防止低优先级的任务饿死？', a: '周期性地全部提回最高级，保证每个任务至少能定期跑一会儿。另一种做法叫**老化**：等得越久，优先级慢慢升高。' },
        { q: '有人每次在份额快用完时主动让出 CPU，怎么办？', a: '按**累计**用量来判断降级，不因为中途让出就清零。用了十次，每次 10%，照样算用完。' },
      ] },
      { lv: 2, q: 'SCHED_FIFO 和 SCHED_RR 有什么区别？', a: '都是实时策略，优先级 1 到 99，永远先于普通任务。FIFO 一旦开跑，除非自己让出、阻塞，或者来了更高优先级的，否则一直跑。RR 在此基础上给同优先级的任务加了时间片（默认 100 毫秒），用完就排到同级队尾。', f: [
        { q: '什么场景适合用 SCHED_DEADLINE？', a: '周期性、有明确时限的任务，比如音视频处理、机器人控制。它声明运行时间、截止时间和周期，内核先做准入检查，加起来超过容量就拒绝；答应了就按最早截止时间优先来保证。' },
      ] },
      { lv: 2, q: '什么时候会发生进程调度？', a: '- 主动：等 I/O、等锁、睡眠、退出、调用 sched_yield\n- 被动：时钟中断发现当前任务该让位，或有更该运行的任务被唤醒\n\n被动的情况只是设置一个「需要调度」的标记，到了返回用户态、退出中断等安全点才真正切换。', f: [
        { q: '为什么中断处理函数里不能直接切换进程？', a: '中断只是借着当前任务的时间在跑，在 x86-64 上用的还是每个 CPU 专门的中断栈。它本身不是一个任务，没有自己的 task_struct 可以挂起再恢复。在里面睡眠或切换，这次中断就再也回不来了。所以只能贴标记，等中断退出时再处理。' },
        { q: '多核机器上，调度还要多考虑什么？', a: '每个核有自己的运行队列，避免所有核抢一把锁；于是需要**负载均衡**，把任务从忙的核搬到闲的核。但搬家会让缓存变冷，跨 NUMA 节点还会让内存访问变慢，所以又要讲究**亲和性**。对延迟极敏感的程序会用 {taskset} 或 cpuset 把线程绑在固定的核上。' },
      ] },
    ],
    refs: [['内核文档：EEVDF 调度器', 'https://docs.kernel.org/scheduler/sched-eevdf.html'], ['内核文档：CFS 设计', 'https://docs.kernel.org/scheduler/sched-design-CFS.html'], ['man 7 sched（调度策略与优先级）', 'https://man7.org/linux/man-pages/man7/sched.7.html'], ['OSTEP：多级反馈队列（PDF）', 'https://pages.cs.wisc.edu/~remzi/OSTEP/cpu-sched-mlfq.pdf'], ['内核文档：CFS 带宽控制（容器限额）', 'https://docs.kernel.org/scheduler/sched-bwc.html']],
  });

  const TN = ['blue', 'orange', 'green', 'purple'];

  /* ---------- 经典算法甘特图 ---------- */
  const ALG = [['fcfs', '先来先服务'], ['sjf', '短作业优先'], ['srtf', '最短剩余时间'], ['hrrn', '高响应比'], ['rr', '时间片轮转']];
  function plan(alg, J, q) {
    const n = J.length, left = J.map(j => j.b), first = Array(n).fill(null), end = Array(n).fill(0), seg = [];
    let t = 0, done = 0, last = -1;
    const run = (p, len, merge) => { const l = seg[seg.length - 1]; if (merge && l && l.p === p && l.e === t) l.e = t + len; else seg.push({ p, s: t, e: t + len }); if (first[p] == null) first[p] = t; t += len; left[p] -= len; last = p; if (left[p] <= 0) { end[p] = t; done++; } };
    const next = () => Math.min(...J.filter((j, i) => left[i] > 0).map(j => j.a));
    if (alg === 'rr') {
      const Q = [], seen = Array(n).fill(false);
      const come = () => J.map((j, i) => [j.a, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).forEach(([a, i]) => { if (a <= t && !seen[i]) { seen[i] = true; Q.push(i); } });
      while (done < n) { come(); if (!Q.length) { t = next(); continue; } const p = Q.shift(); run(p, Math.min(q, left[p])); come(); if (left[p] > 0) Q.push(p); }
    } else {
      while (done < n) {
        const R = J.map((j, i) => i).filter(i => J[i].a <= t && left[i] > 0);
        if (!R.length) { t = next(); continue; }
        const key = { fcfs: i => J[i].a, sjf: i => J[i].b, srtf: i => left[i] - (i === last ? 0.5 : 0), hrrn: i => -(t - J[i].a + J[i].b) / J[i].b }[alg];
        const p = R.sort((a, b) => key(a) - key(b) || J[a].a - J[b].a || a - b)[0];
        if (alg === 'srtf') { const nx = Math.min(...J.filter(j => j.a > t).map(j => j.a)); run(p, Math.min(left[p], nx - t), true); } else run(p, left[p], true);
      }
    }
    const m = J.map((j, i) => ({ ta: end[i] - j.a, wt: end[i] - j.a - j.b, rt: first[i] - j.a, end: end[i] })), avg = k => m.reduce((a, x) => a + x[k], 0) / n;
    let sw = 0; seg.forEach((x, i) => { if (i && seg[i - 1].p !== x.p) sw++; });
    return { seg, m, ta: avg('ta'), wt: avg('wt'), rt: avg('rt'), sw, T: t };
  }
  const JOBS = { mix: [[0, 7], [2, 4], [4, 1], [5, 4]], conv: [[0, 12], [1, 2], [2, 1], [3, 2]], same: [[0, 6], [0, 8], [0, 7], [0, 3]] };
  CS.demo('os-gantt', {
    type: 'widget', title: '四个任务，五种排法',
    intro: '约定：时间片用完时，如果恰好有新任务到达，新任务排在前面。点下面对比表里的任意一行，可以切换算法。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), box = el('div', { style: { overflowX: 'auto' } }), info = el('div.tbl', { style: { margin: '14px 0 0' } }), cmp = el('div.tbl', { style: { margin: '14px 0 0' } });
      let J = JOBS.mix.map(([a, b]) => ({ a, b }));
      root.append(bar, box, info, cmp);
      const refs = controls(bar, [{ type: 'seg', key: 'alg', label: '算法', choices: ALG }, { type: 'range', key: 'q', label: '轮转的时间片', min: 1, max: 8, value: 2 }, { type: 'seg', key: 'set', label: '任务', choices: [['mix', '有先有后'], ['conv', '长任务先到'], ['same', '同时到达']] }], v, c => { if (c.key === 'set') J = JOBS[v.set].map(([a, b]) => ({ a, b })); draw(c.key === 'set'); });
      /* 上表：可编辑的任务 */
      const inp = (i, k, max) => el('input', { type: 'number', min: k === 'b' ? 1 : 0, max, value: J[i][k], 'aria-label': 'P' + (i + 1) + (k === 'a' ? ' 到达时间' : ' 运行时间'), style: { width: '64px', height: '34px', padding: '0 8px', border: '1.5px solid var(--gray-e)', borderRadius: '6px', background: 'var(--bg)', color: 'var(--ink)', font: '15px var(--mono)' }, oninput: e => { const lo = k === 'b' ? 1 : 0; J[i][k] = Math.max(lo, Math.min(max, Math.round(+e.target.value) || lo)); draw(false); } });
      let cells = [];
      const table = () => {
        info.textContent = ''; cells = [];
        const tb = el('tbody');
        J.forEach((j, i) => { const c = [0, 1, 2, 3].map(() => el('td')); cells.push(c); tb.append(el('tr', el('td', el('b.t-' + TN[i], { style: { color: 'var(--e)' } }, 'P' + (i + 1))), el('td', inp(i, 'a', 20)), el('td', inp(i, 'b', 15)), c)); });
        info.append(el('table', el('thead', el('tr', ['任务', '到达', '运行', '完成', '周转', '等待', '响应'].map(t => el('th', t)))), tb));
      };
      const draw = fresh => {
        if (fresh) table();
        const r = plan(v.alg, J, v.q), W = 900, X0 = 58, u = (W - X0 - 14) / Math.max(r.T, 1), Y = i => 24 + i * 38, h = Y(4) + 24;
        const svg = CS.S('svg', { viewBox: '0 0 ' + W + ' ' + h, style: 'display:block;width:100%;min-width:600px;height:auto;font-family:var(--sans)' });
        const step = r.T > 30 ? 5 : r.T > 18 ? 2 : 1;
        for (let t = 0; t <= r.T; t += step) { CS.S('line', { x1: X0 + t * u, x2: X0 + t * u, y1: 8, y2: Y(4) - 6, stroke: 'var(--rule)', 'stroke-dasharray': '3 4' }, svg); const x = CS.S('text', { x: X0 + t * u, y: Y(4) + 12, 'font-size': 12.5, 'text-anchor': 'middle', fill: 'var(--ink2)' }, svg); x.textContent = t; }
        J.forEach((j, i) => {
          const g = CS.S('g', { class: 't-' + TN[i] }, svg), y = Y(i), t = CS.S('text', { x: 10, y: y + 15, 'font-size': 15, 'font-weight': 700, fill: 'var(--e)' }, g); t.textContent = 'P' + (i + 1);
          CS.S('line', { x1: X0 + j.a * u, x2: X0 + r.m[i].end * u, y1: y + 11, y2: y + 11, stroke: 'var(--e)', 'stroke-width': 2, 'stroke-dasharray': '2 4' }, g);
          CS.S('circle', { cx: X0 + j.a * u, cy: y + 11, r: 4.5, fill: 'var(--stage)', stroke: 'var(--e)', 'stroke-width': 2.4 }, g);
        });
        r.seg.forEach(x => { const g = CS.S('g', { class: 't-' + TN[x.p] }, svg); CS.S('rect', { x: X0 + x.s * u + 1, y: Y(x.p) - 3, width: Math.max(2, (x.e - x.s) * u - 2), height: 28, rx: 4, fill: 'var(--e)' }, g); if ((x.e - x.s) * u > 20) { const t = CS.S('text', { x: X0 + (x.s + x.e) / 2 * u, y: Y(x.p) + 16, 'font-size': 13, 'font-weight': 700, 'text-anchor': 'middle', fill: 'var(--on)' }, g); t.textContent = x.e - x.s; } });
        box.textContent = ''; box.append(svg);
        r.m.forEach((m, i) => [m.end, m.ta, m.wt, m.rt].forEach((x, k) => { cells[i][k].textContent = x; }));
        const all = ALG.map(([k, n]) => [k, n, plan(k, J, v.q)]), best = f => Math.min(...all.map(a => a[2][f])).toFixed(2);
        cmp.textContent = '';
        cmp.append(el('table', el('thead', el('tr', ['算法', '平均周转', '平均等待', '平均响应', '换人次数'].map(t => el('th', t)))), el('tbody', all.map(([k, n, x]) => el('tr', { style: { cursor: 'pointer', background: k === v.alg ? 'var(--bg3)' : '' }, onclick: () => { refs.alg.set(k); draw(false); } }, el('td', el('b', n)), ['ta', 'wt', 'rt'].map(f => { const s = x[f].toFixed(2); return el('td', s === best(f) ? el('b', { style: { color: 'var(--ok)' } }, s + ' 最好') : s); }), el('td', String(x.sw)))))));
      };
      draw(true);
    },
  });

  /* ---------- 多级反馈队列 ---------- */
  const QS = [0.4, 0.8, 1.6], QY = [58, 122, 186], KIND = { io: ['交互', 'green'], cpu: ['计算', 'blue'], ch: ['作弊', 'red'] };
  CS.demo('os-mlfq', {
    type: 'sim', title: '三级队列：谁能留在上面', size: [940, 356],
    stats: [{ key: 'r', label: '交互任务平均等多久', tone: 'green' }, { key: 'c', label: '计算任务分到', tone: 'blue' }, { key: 'x', label: '作弊任务分到', tone: 'red' }],
    controls: [
      { type: 'seg', key: 'acc', label: '降级规则', choices: [[1, '累计用完就降级'], [0, '主动让出就清零']] }, { type: 'toggle', key: 'boost', label: '每 6 秒全部提回顶层', value: true },
      { type: 'button', label: '加一个交互任务', tone: 'green', act: (s) => add(s, 'io') }, { type: 'button', label: '加一个计算任务', tone: 'blue', act: (s) => add(s, 'cpu') }, { type: 'button', label: '加一个作弊任务', tone: 'red', act: (s) => add(s, 'ch') },
    ],
    intro: '交互任务每次只用一点点就去等输入；计算任务永远不让；作弊任务每次用到九成就假装去等 I/O。',
    init(s, v) {
      const d = (s.d = { t: 0, T: [], Q: [[], [], []], cur: null, lb: 0, resp: [], use: [], strip: [], id: 0 });
      QS.forEach((q, i) => { s.panel(16, QY[i] - 27, 640, 54, '', { tone: ['yellow', 'gray', 'gray'][i] }); s.text(28, QY[i] - 9, ['顶层队列', '中层队列', '底层队列'][i], { size: 13.5, weight: 700, anchor: 'start' }); s.text(28, QY[i] + 10, '份额 ' + q + ' 秒', { size: 12.5, anchor: 'start', cls: 'mut' }); });
      s.n.cpu = s.box(790, 82, 132, 84, { label: '', dash: true }); s.text(790, 26, 'CPU', { size: 14.5, weight: 700 }); s.text(790, 160, '在等 I/O', { size: 13, cls: 'mut' });
      s.n.boost = s.text(336, 224, '', { size: 13, tone: 'yellow', weight: 700 });
      s.text(16, 248, '最近 10 秒，CPU 在谁手上', { size: 13, weight: 600, anchor: 'start' });
      CS.S('rect', { x: 16, y: 262, width: 908, height: 74, rx: 6, class: 'pn' }, s.back); d.g = s.group(0, 0);
      ['io', 'cpu', 'cpu'].forEach(k => add(s, k));
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt;
      const ready = (t, head) => { t.st = 'rdy'; if (head) d.Q[t.q].unshift(t); else d.Q[t.q].push(t); };
      d.T.forEach(t => { if (t.st === 'io' && (t.w -= dt) <= 0) { t.at = d.t; t.b = t.k === 'io' ? 0.12 : 0.9 * QS[t.q]; ready(t); } });
      if (v.boost && d.t - d.lb > 6) { d.lb = d.t; d.Q = [[...d.Q[0], ...d.Q[1], ...d.Q[2]], [], []]; d.T.forEach(t => { t.q = 0; t.u = 0; }); s.n.boost.label('↑ 全部提回顶层').set({ o: 1 }); s.n.boost.to({ o: 0 }, 1500); } else if (!v.boost) d.lb = d.t;
      const top = d.Q.findIndex(q => q.length);
      if (d.cur && top >= 0 && top < d.cur.q) { ready(d.cur, true); d.cur = null; }
      if (!d.cur && top >= 0) { d.cur = d.Q[top].shift(); d.cur.st = 'run'; if (d.cur.at != null) { if (d.cur.k === 'io') { d.resp.push(d.t - d.cur.at); if (d.resp.length > 12) d.resp.shift(); } d.cur.at = null; } d.strip.push({ k: d.cur, s: d.t, e: d.t }); }
      const c = d.cur;
      if (c) {
        c.u += dt; c.b -= dt; const l = d.strip[d.strip.length - 1]; l.e = d.t;
        if (c.k !== 'cpu' && c.b <= 0) { c.st = 'io'; c.w = c.k === 'io' ? 1.1 : 0.06; if (!v.acc) c.u = 0; if (v.acc && c.u >= QS[c.q]) { c.q = Math.min(2, c.q + 1); c.u = 0; } d.cur = null; }
        else if (c.u >= QS[c.q]) { c.q = Math.min(2, c.q + 1); c.u = 0; ready(c); d.cur = null; }
      }
      /* 摆放 */
      const at = (t, x, y) => { const k = Math.min(1, dt * 12); t.n.set({ x: t.n.x + (x - t.n.x) * k, y: t.n.y + (y - t.n.y) * k }); t.bar.setAttribute('width', 44 * Math.min(1, t.u / QS[t.q])); };
      d.Q.forEach((q, i) => q.forEach((t, j) => at(t, 616 - j * 62, QY[i]))); if (d.cur) at(d.cur, 790, 82); d.T.filter(t => t.st === 'io').forEach((t, j) => at(t, 700 + (j % 4) * 62, 196 + Math.floor(j / 4) * 44));
      while (d.strip.length && d.strip[0].e < d.t - 10) d.strip.shift();
      d.g.el.textContent = ''; const use = { io: 0, cpu: 0, ch: 0 }; let tot = 0;
      d.strip.forEach(q => { const a = Math.max(q.s, d.t - 10), w = q.e - a; if (w <= 0) return; use[q.k.k] += w; tot += w; const row = { io: 0, cpu: 1, ch: 2 }[q.k.k]; CS.S('rect', { x: 16 + (a - d.t + 10) * 90.8, y: 267 + row * 22, width: Math.max(1.5, w * 90.8), height: 19, rx: 2, style: 'fill:var(--e)' }, CS.S('g', { class: 't-' + KIND[q.k.k][1] }, d.g.el)); });
      const has = k => d.T.some(t => t.k === k), pc = k => (has(k) && tot ? Math.round(use[k] / tot * 100) + '%' : '–');
      api.stat('r', d.resp.length ? Math.round(d.resp.reduce((a, b) => a + b, 0) / d.resp.length * 1000) + ' 毫秒' : '–'); api.stat('c', pc('cpu')); api.stat('x', pc('ch'));
      const m = has('ch') && !v.acc ? '作弊得逞：每次用到九成就让一下，计数清零，==永远赖在顶层==。' + (v.boost ? '计算任务只能靠定期提升喘口气。' : '计算任务再也轮不到了。') + '切到「累计用完就降级」试试。' : has('ch') ? '按累计算，十次九成照样算用完，作弊任务和计算任务一起沉到了下面。' : !v.boost ? '不再提回顶层。换成「主动让出就清零」，再加两个作弊任务，底层的计算任务就会==彻底饿死==。' : '计算任务很快沉底，交互任务一直留在顶层，==来了就能马上跑==。没有人事先告诉调度器谁是谁。';
      if (m !== d.m) { d.m = m; api.log(m); }
    },
  });
  function add(s, k) {
    const d = s.d; if (d.T.length >= 8) return;
    const t = { k, q: 0, u: 0, b: k === 'cpu' ? 1e9 : k === 'io' ? 0.12 : 0.9 * QS[0], st: 'rdy', at: d.t, id: ++d.id };
    t.n = s.box(120, QY[0], 54, 38, { label: KIND[k][0], tone: KIND[k][1], size: 13.5, ty: -4 }); CS.S('rect', { x: -22, y: 9, width: 44, height: 5, rx: 2.5, style: 'fill:var(--stage)' }, t.n.el); t.bar = CS.S('rect', { x: -22, y: 9, width: 0, height: 5, rx: 2.5, style: 'fill:var(--e)' }, t.n.el);
    d.T.push(t); d.Q[0].push(t);
  }

  /* ---------- CFS 与 EEVDF ---------- */
  const WT = { '-5': 3121, '-4': 2501, '-3': 1991, '-2': 1586, '-1': 1277, 0: 1024, 1: 820, 2: 655, 3: 526, 4: 423, 5: 335, 6: 272, 7: 215, 8: 172, 9: 137, 10: 110 };
  CS.demo('os-fair', {
    type: 'sim', title: '下一个选谁：CFS 看进度，EEVDF 看资格和截止时间', size: [940, 420],
    stats: [{ key: 'a', label: 'A 分到（应得）', tone: 'blue' }, { key: 'b', label: 'B 分到（应得）', tone: 'orange' }, { key: 'c', label: 'C 分到（应得）', tone: 'green' }, { key: 'g', label: 'C 两次运行最多隔', tone: 'yellow' }],
    controls: [{ type: 'seg', key: 'm', label: '规则', choices: [['e', 'EEVDF（6.6 起）'], ['c', 'CFS']], reset: true }, { type: 'range', key: 'nb', label: 'B 的 nice', min: -5, max: 10, value: 0 }, { type: 'range', key: 'sc', label: 'C 申请的时间片', min: 0.5, max: 3, step: 0.5, value: 3, fmt: x => x.toFixed(1) + ' ms' }],
    intro: '横轴是虚拟时间，越靠右说明跑得越多。竖线是所有人的加权平均进度。圆点是当前进度，条的右端是虚拟截止时间。',
    init(s) {
      const d = (s.d = { t: 0, V: 0, cur: 0, strip: [], hold: 0, P: [] });
      s.text(16, 22, '虚拟时间 →', { size: 13, anchor: 'start', cls: 'mut' });
      CS.S('rect', { x: 120, y: 34, width: 804, height: 226, rx: 8, class: 'pn' }, s.back);
      s.n.v = s.line(522, 34, 522, 260, { tone: 'ink', lw: 2.4, layer: 'mid' }); s.n.vt = s.text(522, 20, '平均线 V', { size: 13.5, weight: 700, cls: 'halo' });
      ['A', 'B', 'C'].forEach((k, i) => {
        const y = 72 + i * 74, p = { k, v: 0, dl: 3, used: 0, gap: 0, last: 0, w: 1024, sl: 3, y };
        s.n['l' + i] = s.text(16, y, k, { size: 18, weight: 700, anchor: 'start', tone: TN[i] }); s.n['w' + i] = s.text(40, y, '', { size: 12.5, anchor: 'start', cls: 'mut' });
        const g = s.group(0, 0).tone(TN[i]); p.bar = CS.S('rect', { x: 0, y: y - 9, width: 0, height: 18, rx: 4, class: 'bx' }, g.el); p.end = CS.S('rect', { x: 0, y: y - 15, width: 4, height: 30, rx: 2, style: 'fill:var(--e)' }, g.el);
        p.n = s.box(0, y, 30, 30, { label: k, r: 15, tone: TN[i], size: 14 }); p.tag = s.text(0, y + 28, '', { size: 12.5, weight: 600, cls: 'halo' }); d.P.push(p);
      });
      s.text(16, 286, '真实时间：最近 45 毫秒谁在跑', { size: 13, weight: 600, anchor: 'start' }); CS.S('rect', { x: 16, y: 300, width: 908, height: 96, rx: 6, class: 'pn' }, s.back); d.g = s.group(0, 0);
    },
    tick(s, dt, v, api) {
      const d = s.d, P = d.P, ms = Math.min(0.12, dt * 6); // 每秒播放 6 毫秒
      P[1].w = WT[v.nb]; P[2].sl = v.sc; const W = P.reduce((a, p) => a + p.w, 0);
      let left = ms;
      while (left > 1e-6) {
        const st = Math.min(0.05, left); left -= st; const c = P[d.cur];
        d.t += st; c.v += st * 1024 / c.w; c.used += st; const l = d.strip[d.strip.length - 1]; if (l && l.p === d.cur) l.e = d.t; else { d.strip.push({ p: d.cur, s: d.t - st, e: d.t }); if (d.cur === 2) { P[2].gap = Math.max(P[2].gap * 0.9, d.t - st - P[2].last); } } if (d.cur === 2) P[2].last = d.t;
        d.V = P.reduce((a, p) => a + p.v * p.w, 0) / W;
        const expired = v.m === 'e' ? c.v >= c.dl : (d.hold += st) >= Math.max(0.75, 9 * c.w / W);
        if (expired) {
          if (v.m === 'e') { c.dl = c.v + c.sl * 1024 / c.w; const E = P.map((p, i) => i).filter(i => P[i].v <= d.V + 1e-9); d.cur = (E.length ? E : [0, 1, 2]).sort((a, b) => P[a].dl - P[b].dl)[0]; }
          else { d.hold = 0; d.cur = [0, 1, 2].sort((a, b) => P[a].v - P[b].v)[0]; }
        }
      }
      const X = x => 522 + (x - d.V) * 38, cl = x => Math.max(134, Math.min(910, x));
      P.forEach((p, i) => {
        const x = cl(X(p.v)), e = cl(X(p.dl)), ok = p.v <= d.V + 1e-9; p.n.set({ x }); p.n.tone(i === d.cur ? 'yellow' : TN[i]);
        const show = v.m === 'e'; p.bar.setAttribute('x', x); p.bar.setAttribute('width', show ? Math.max(0, e - x) : 0); p.end.setAttribute('x', e - 2); p.end.style.opacity = show ? 1 : 0;
        p.tag.set({ x }).label(i === d.cur ? '正在跑' : show ? (ok ? '有资格' : '超支，先等等') : '').tone(i === d.cur ? 'yellow' : ok ? 'green' : 'red');
        s.n['w' + i].label('nice ' + (i === 1 ? v.nb : 0) + '\n权重 ' + p.w);
      });
      while (d.strip.length && d.strip[0].e < d.t - 45) d.strip.shift();
      d.g.el.textContent = ''; d.strip.forEach(q => { const a = Math.max(q.s, d.t - 45); CS.S('rect', { x: 16 + (a - d.t + 45) * 20.17, y: 306 + q.p * 29, width: Math.max(1.5, (q.e - a) * 20.17), height: 26, rx: 3, style: 'fill:var(--e)' }, CS.S('g', { class: 't-' + TN[q.p] }, d.g.el)); });
      const tot = P.reduce((a, p) => a + p.used, 0); ['a', 'b', 'c'].forEach((k, i) => api.stat(k, Math.round(P[i].used / tot * 100) + '%（' + Math.round(P[i].w / W * 100) + '%）')); api.stat('g', P[2].gap.toFixed(1) + ' ms');
      if (tot > 90) P.forEach(p => { p.used /= 2; });
      const m = v.m === 'c' ? 'CFS：每次都挑==圆点最靠左==的那个。份额公平，但 C 想快点轮到也没处说，它的时间片设置不起作用。' : v.sc < 2 ? 'C 申请的片更短，截止时间更早，于是==轮到得更勤、每次跑得更短==。看它的份额：几乎没变。' : v.nb !== 0 ? 'B 的权重变了，它的圆点' + (v.nb > 0 ? '走得更快，很快就越过平均线，所以跑得少' : '走得更慢，总落在平均线左边，所以跑得多') + '。' : 'EEVDF：先排除越过平均线的（超支），再从剩下的里面挑==截止时间最靠左==的。';
      if (m !== d.m) { d.m = m; api.log(m); }
    },
  });
})();
