(() => {
  const CS = window.CS, { clamp } = CS;

  CS.chapter({
    id: 'case-logger', line: 'S', no: 8, freq: 2,
    name: '写一个日志库：一秒百万条，不拖慢业务', short: '高性能日志库', en: 'Fast Logging', kw: '异步日志 双缓冲 环形缓冲区 无锁队列 刷盘 fsync 页缓存 mmap 日志切割 logrotate copytruncate spdlog muduo Logback AsyncAppender log4j2 丢日志 背压',
    ask: '「让你写一个日志库，每秒要写上百万条，还不能拖慢业务线程。你怎么设计？」',
    uses: ['os-io', 'os-sync', 'locks', 'threads', 'os-fs', 'os-syscall'],
    sum: '亲手把缓冲区撑满、把电源拔掉，看日志到底丢在了哪里。',
    lead: '写日志看着简单，却能把内存、锁、系统调用、磁盘全部考一遍。核心只有一对矛盾：==写得快，就要先放在内存里；放在内存里，就可能丢==。',
    tldr: [
      '业务线程只做一件事：==把日志放进内存就走==，写磁盘交给后台线程。',
      '**双缓冲**：一块正在装，一块正在写盘；装满了就交换，交换的只是指针。',
      '攒够一大块再写，几万条日志只要一次系统调用。',
      '满了怎么办必须提前选好：==等、丢、还是继续要内存==。一般是丢低级别的，并记下丢了多少条。',
      '进程崩溃，丢的是还在程序缓冲区里的；断电，连内核页缓存里的也会丢。',
      '普通日志交给系统刷盘就行；错误日志立刻写出去；审计日志才需要每批 {fsync}。',
      '先判断级别，再拼字符串。不会输出的调试日志，不该花时间去格式化。',
      '日志切割用==改名加重新打开==。复制再清空的办法，中间会漏掉一小段。',
    ],
    body: String.raw`
## 先问清楚，再算一算

- 能不能丢？普通日志丢几条无所谓，==审计、交易流水一条都不能丢==，那其实已经不是日志，而是数据了。
- 业务能等多久？一般要求每条不超过一微秒。

> 每秒 100 万条 × 每条 100 字节 = 每秒 **100 MB**

普通固态硬盘顺序写，每秒 100 MB 并不难。所以瓶颈不在磁盘的速度，而在==每条日志都单独折腾一次==：拼字符串、抢锁、系统调用、等磁盘。

| 做法 | 每条日志要付出什么 |
|---|---|
| 每条都 {fsync} | 等磁盘确认，==几十微秒到几毫秒== |
| 每条都 {write} | 一次[系统调用](#os-syscall)，不到一微秒到几微秒 |
| 攒一大块再写 | 拷贝一百字节到内存，==几十纳秒== |

## 双缓冲：前面装，后面写

准备几块一样大的缓冲区。业务线程往当前这块里装，装满了就换一块空的，==换的只是指针，一瞬间完成==。后台线程拿着装满的那块，慢慢写磁盘。

把写入调到比磁盘还快，或者让磁盘卡住三秒，看看会发生什么：

@demo case-logbuf

~~~cpp 前台的全部工作（来自 muduo 的思路）
lock();
if (current.room() >= len) current.append(line, len);   // 绝大多数情况，只是一次拷贝
else { full.push(current); current = takeEmpty(); current.append(line, len); wake(writer); }
unlock();
~~~

后台线程一次把所有装满的都拿走，写盘时==不占着锁==。没装满也要定时写，muduo 是最多等 3 秒，否则最后几条迟迟看不到。

### 满了怎么办？

| 选择 | 后果 | 谁在用 |
|---|---|---|
| 等 | 业务跟着变慢，磁盘一卡，==整个服务都卡== | spdlog 默认 |
| 丢 | 业务不受影响，日志不完整 | Logback：队列剩两成时，先丢 INFO 及以下 |
| 再要内存 | 撑得久一点，最后内存耗尽，进程被杀 | 没有设上限的程序 |

muduo 的做法是折中：积压超过 25 块就只留两块，其余丢掉，并且==写一行「丢了多少」==。丢可以，但不能悄悄丢。

## 不想抢锁：先占位置，再慢慢写

线程很多时，一把锁也会变成瓶颈。[环形队列](#locks)的思路是：==抢的只是一个编号，拷贝内容可以同时进行==。

@demo case-slot

更彻底的办法是==每个线程一块自己的缓冲==，完全不抢，后台线程挨个去收。代价是占内存更多，而且不同线程的日志要按时间重新排一次。

## 崩溃、断电，到底丢了什么？

一条日志从产生到真正安全，要经过三站。切换不同的写法，然后点「程序崩溃」和「机器断电」：

@demo case-logcrash

- 程序崩溃，或者被 {kill -9}：==程序自己的缓冲区没了==，已经交给内核的不会丢。
- 机器断电：连内核[页缓存](#os-io)里的也没了，只有已经落盘的还在。
- 想要「程序崩了也不丢，又不想每条都系统调用」，可以把缓冲区用 mmap 映射到文件：写的是内存，而这块内存归内核管。

实际项目里的搭配：INFO 攒着写；==ERROR 写完立刻交给内核==；程序正常退出和收到崩溃信号时，把剩下的刷出去。

## 日志文件越来越大，怎么切？

@demo case-rotate

- **改名再重开**：nginx 收到 USR1 信号就会重新打开日志文件。
- **复制再清空**（copytruncate）：给不支持重新打开的程序用。官方手册写明：==复制和清空之间有一小段时间，这时写入的日志可能会丢==。
- 自己写库的话，最好由程序自己切：写之前看一眼大小或日期，该换就换。

:::tip 三个容易忽略的开销
- **拼字符串**。{log.debug("用户 {} 下单", id)} 用占位符，级别不够就直接返回，不会去拼。
- **行号和方法名**。Log4j2 的文档专门提醒：==计算调用位置很贵==，异步日志默认是关掉的。
- **时间格式化**。同一秒内的日志，年月日时分秒都一样，缓存起来，只更新毫秒。
:::

## 还能更快吗？

NanoLog 每秒能记 8000 万条。它==运行时根本不拼字符串==，只写下「第几号模板」和几个参数的原始数字，需要看的时候再用工具还原成文字。这就是把工作从最忙的时刻，挪到了不忙的时刻。

## 模拟面试

@demo case-logger-quest

:::say 两分钟版本
「业务线程只把日志拷进内存，由一个后台线程成批写盘。
我用双缓冲：一块装，一块写，装满就交换指针，锁里只有一次拷贝；写盘在锁外面做。没装满也每隔几秒写一次。
缓冲区总量有上限。满了以后，INFO 以下的丢掉并计数，ERROR 可以等一小会儿，==不能让日志拖垮业务==。
可靠性分两层：进程崩溃会丢程序缓冲区里的，所以错误日志立刻交给内核；断电会丢页缓存里的，普通日志接受这一点，审计日志单独走，每批 fsync。
文件按大小和日期切，用改名再重新打开，旧文件后台压缩，定期删除。」
:::
`,
    myths: [
      { s: '用了异步日志，日志就不会影响业务了。', v: false, w: '队列满的时候照样会影响。如果策略是「等」，磁盘一慢，所有业务线程都会卡在写日志上。线上很多「整个服务突然卡住」的故障就是这样来的。' },
      { s: '程序被 kill -9 之后，已经调用过 write 的日志不会丢。', v: true, w: 'write 成功以后，数据已经在内核的页缓存里，不属于这个进程了，内核稍后会把它写到磁盘。只有断电或者系统崩溃才会丢。' },
      { s: '每条日志后面都调用 fsync，最安全，所以应该这样做。', v: false, w: '安全是安全，但每条都要等磁盘确认，一秒只能写几百到几万条。普通日志不值得这个代价；需要时应该攒一批，一次 fsync。' },
      { s: '用复制再清空的方式切割日志，一条都不会丢。', v: false, w: '复制完成到清空之间，程序还在往原文件里写，这一小段会被一起清掉。logrotate 的手册明确说明了这一点。' },
    ],
    qa: [
      { lv: 3, q: '设计一个高性能的异步日志库，说说整体结构。', a: '三部分：\n\n1. **前台**：判断级别，格式化，拷进当前缓冲区，结束\n2. **缓冲**：几块固定大小的内存轮流用，装满就交换\n3. **后台**：一个线程把装满的成批写盘，定时兜底，负责切割和清理\n\n再说明三个选择：满了怎么办、什么时候落盘、文件怎么切。', f: [
        { q: '为什么后台只用一个线程写？', a: '写的是同一个文件，多个线程也得排队，还会打乱顺序。一个线程顺序写，==磁盘最喜欢==。如果真的不够快，瓶颈多半在格式化，应该让业务线程只传参数，由后台来拼字符串。' },
        { q: '格式化放在前台还是后台？', a: '放后台，业务线程更快；但参数如果是对象，==后台拼的时候它可能已经被改了==，所以要么先拷一份，要么只允许数字和字符串。多数库选择在前台格式化，简单又安全。' },
      ] },
      { lv: 3, q: '程序崩溃、kill -9、断电，分别会丢什么日志？', a: '- **程序崩溃或 kill -9**：丢掉还在程序自己缓冲区里的，最多几秒的量\n- **断电、系统崩溃**：再加上内核页缓存里还没落盘的，Linux 默认可能有几十秒\n- **已经 fsync 的**：不会丢', f: [
        { q: '怎么让崩溃前的最后几条日志留下来？它们往往最重要。', a: '三个办法：错误级别的日志立即交给内核；注册崩溃信号的处理函数，把缓冲区写出去；或者==用 mmap 做缓冲区==，进程死了，内容还在内核手里。' },
        { q: '为什么 kill -9 时没有机会刷缓冲区？', a: '这个信号不能被捕获，内核直接结束进程，任何收尾代码都不会执行。所以平时停服务应该先发普通的终止信号，==等它自己收尾，超时了再强杀==。' },
      ] },
      { lv: 2, q: '日志写得太快，后台来不及写盘，怎么办？', a: '缓冲区必须有上限，满了三选一：\n\n- **等**：适合日志比业务更重要的场合\n- **丢**：先丢低级别的，并统计丢了多少条\n- **扩**：临时多要一点内存，但要有总上限\n\n大多数业务服务选「丢低级别」，因为==日志是为业务服务的==。', f: [
        { q: '线上突然全部线程卡在写日志上，可能是什么原因？', a: '典型的是磁盘变慢，比如写满了，或者同一块盘上有别的程序在大量读写；队列随之塞满，而策略是「等」。处理：临时调高日志级别，止血；之后改成满了就丢，==日志和数据放在不同的盘上==。' },
      ] },
      { lv: 2, q: '多个线程同时写日志，怎么减少抢锁？', a: '从易到难：\n\n1. 锁里只做一次内存拷贝，格式化放在锁外\n2. 用原子操作抢位置，各自写各自的那一格\n3. ==每个线程一块缓冲==，后台统一收集，完全不抢\n\n先测再优化：一次加锁加拷贝只有几十到上百纳秒，大多数程序第一种就够了。', f: [
        { q: '抢位置的方案，有什么要小心的？', a: '位置抢到了，内容还没写完，后台不能把它读走。所以每一格要有一个「写好了」的标记，==后台遇到没写好的就必须停下==。如果某个线程恰好在这时被暂停，后面的日志就都被它挡住了。' },
      ] },
      { lv: 2, q: '日志切割有哪两种方式？各有什么问题？', a: '- **改名再重开**：把 app.log 改名，通知程序重新打开。不丢日志，但程序要支持\n- **复制再清空**：程序什么都不用改，但中间可能丢一小段，而且复制大文件很费磁盘', f: [
        { q: '改名之后，如果没有通知程序，会怎样？', a: '程序会==继续往改了名的旧文件里写==，因为它拿着的是文件本身，而不是文件名。新的 app.log 一直是空的。道理见[文件系统](#os-fs)。' },
        { q: '那直接把日志文件删掉呢？', a: '名字没了，但程序还开着它，空间不会释放，磁盘照样是满的，而且你再也看不到新日志。应该清空它，或者让程序重新打开。' },
      ] },
      { lv: 1, q: '容器里的日志应该怎么写？', a: '一般直接写到标准输出，由容器平台收走。容器随时可能被删，写在里面的文件会一起消失。要注意标准输出背后也有缓冲和上限，==平台那边收得慢，程序同样会被卡住==，所以异步和丢弃策略仍然需要。' },
    ],
    refs: [
      ['muduo 源码：AsyncLogging.cc', 'https://github.com/chenshuo/muduo/blob/master/muduo/base/AsyncLogging.cc'],
      ['spdlog：异步日志与满了怎么办', 'https://github.com/gabime/spdlog/wiki/Asynchronous-logging'],
      ['Logback：AsyncAppender 的队列与丢弃', 'https://logback.qos.ch/manual/appenders.html#AsyncAppender'],
      ['Log4j2：异步日志与位置信息', 'https://logging.apache.org/log4j/2.x/manual/async.html'],
      ['logrotate 手册：copytruncate', 'https://man7.org/linux/man-pages/man8/logrotate.8.html'],
      ['nginx：控制信号与重新打开日志', 'https://nginx.org/en/docs/control.html'],
      ['NanoLog 论文（USENIX ATC 2018）', 'https://www.usenix.org/conference/atc18/presentation/yang-stephen'],
    ],
  });

  /* ---------- 双缓冲 ---------- */
  CS.demo('case-logbuf', {
    type: 'sim', title: '一块在装，一块在写', size: [980, 380], minW: 680, intro: '每块缓冲区能装 4 万条。把「磁盘能写」调到比「业务要写」低，或者让磁盘卡住三秒。',
    stats: [{ key: 'b', label: '业务线程被卡住', tone: 'red' }, { key: 'x', label: '丢掉的日志', tone: 'orange' }, { key: 'm', label: '缓冲区占内存', tone: 'purple' }, { key: 'w', label: '写盘的系统调用', tone: 'blue' }],
    controls: [{ type: 'range', key: 'in', label: '业务要写', min: 1, max: 12, value: 5, fmt: v => v + ' 万条/秒' }, { type: 'range', key: 'out', label: '磁盘能写', min: 1, max: 12, value: 8, fmt: v => v + ' 万条/秒' }, { type: 'seg', key: 'p', label: '全满了就', choices: [['wait', '等'], ['drop', '丢'], ['grow', '再要内存']] }, { type: 'button', label: '磁盘卡住 3 秒', tone: 'red', act: (s, v, api) => { s.d.hang = 3; api.log('磁盘没有反应了。装满的缓冲区越积越多，看业务线程会不会受影响。'); } }],
    init(s, v, api) {
      const d = (s.d = { B: [], cur: 0, q: [], wr: -1, hang: 0, e: 0, blk: 0, t: 0, lost: 0, calls: 0, D: [], w: 0, say: '' }); s.T = [90, 190, 290].map((y, i) => s.host(66, y, 'thread', { label: '业务线程 ' + (i + 1), tone: 'blue', k: 0.85 })); s.k = s.host(910, 180, 'disk', { label: '磁盘', tone: 'green' });
      s.addB = () => { const i = d.B.length, x = 186 + i * 104, g = s.group(0, 0); CS.S('rect', { x, y: 80, width: 86, height: 200, rx: 8, class: 'pn' }, g.el); const r = CS.S('rect', { x: x + 4, y: 276, width: 78, height: 0, rx: 5, style: 'fill:var(--e)' }, g.el); const b = { x, g, r, f: 0, lab: s.text(x + 43, 302, '空的', { size: 13.5, weight: 650 }), pct: s.text(x + 43, 60, '', { size: 13.5, mono: true }) }; d.B.push(b); return b; };
      for (let i = 0; i < 3; i++) s.addB(); s.n.p = s.text(480, 352, '', { size: 15, weight: 650 });
    },
    tick(s, dt, v, api) {
      const d = s.d, CAP = 4; d.t += dt; d.hang = Math.max(0, d.hang - dt); let need = v.in * dt, blocked = false;
      while (need > 1e-9) { const c = d.B[d.cur], a = Math.min(need, CAP - c.f); c.f += a; need -= a; if (c.f >= CAP - 1e-9) { const e = d.B.findIndex((b, i) => i !== d.cur && i !== d.wr && !d.q.includes(i) && b.f === 0); if (e >= 0) { d.q.push(d.cur); d.cur = e; } else if (v.p === 'grow' && d.B.length < 6) { d.q.push(d.cur); s.addB(); d.cur = d.B.length - 1; } else { if (v.p === 'wait') { blocked = true; d.blk += need / v.in; } else d.lost += need; if (v.p === 'grow') d.oom = 1; break; } } }
      for (let cap = d.hang ? 0 : v.out * dt; ;) { if (d.wr < 0) { if (!d.q.length) break; d.wr = d.q.shift(); d.calls++; } const b = d.B[d.wr], u = Math.min(cap, b.f); b.f -= u; cap -= u; if (b.f > 1e-9) break; b.f = 0; d.wr = -1; }
      d.w += dt; if (d.w > 0.13) { d.w = 0; if (!blocked) { const i = Math.floor(Math.random() * 3), b = d.B[d.cur], n = s.group(92, [90, 190, 290][i], { layer: 'front' }); CS.S('circle', { r: 5, style: 'fill:var(--e)' }, n.el); n.tone(v.p !== 'wait' && need > 1e-9 ? 'red' : 'blue'); d.D.push([n, b.x + 43, 120]); } if (d.wr >= 0 && !d.hang) { const n = s.group(d.B[d.wr].x + 43, 260, { layer: 'front' }); CS.S('circle', { r: 5, style: 'fill:var(--e)' }, n.el); n.tone('green'); d.D.push([n, 886, 180]); } }
      for (let i = d.D.length - 1; i >= 0; i--) { const [n, x, y] = d.D[i], L = Math.min(1, dt * 7); n.set({ x: n.x + (x - n.x) * L, y: n.y + (y - n.y) * L }); if (Math.abs(n.x - x) < 8) { n.remove(); d.D.splice(i, 1); } }
      d.B.forEach((b, i) => { const st = i === d.cur ? ['正在装', 'blue'] : i === d.wr ? [d.hang ? '写不动' : '正在写盘', d.hang ? 'red' : 'green'] : d.q.includes(i) ? ['排队等写', 'yellow'] : ['空的', 'gray'], h = b.f / CAP * 192; b.r.setAttribute('y', 276 - h); b.r.setAttribute('height', h); if (b.st !== st[0]) { b.st = st[0]; b.g.tone(st[1]); b.lab.label(st[0]).tone(st[1]); } b.pct.label(b.f.toFixed(1) + ' 万'); });
      s.T.forEach(n => { const t = blocked ? 'red' : 'blue'; if (n.tn !== t) { n.tn = t; n.tone(t); } }); const kt = d.hang ? 'red' : 'green'; if (s.k.tn !== kt) { s.k.tn = kt; s.k.tone(kt); }
      const say = blocked ? 'b' : d.oom ? 'o' : v.p === 'drop' && need > 1e-9 ? 'x' : d.q.length ? 'q' : 'ok'; if (say !== d.say) { const was = d.say; d.say = say; if ('bxo'.includes(was || '-') && 'qok'.includes(say)) api.log('缓冲区腾出来了，业务恢复正常。刚才' + (was === 'b' ? '卡住的时间' : '丢掉的日志') + '都记在上面的数字里。'); s.n.p.label({ b: '所有缓冲区都满了，业务线程只能停下来等', o: '内存已经到上限，再要也没有了', x: '所有缓冲区都满了，新来的日志直接丢掉', q: '后台有些跟不上，装满的在排队', ok: '前台只管装，后台慢慢写，互不影响' }[say]).tone({ b: 'red', o: 'red', x: 'orange', q: 'yellow', ok: 'green' }[say]); if (say === 'b') api.log('==日志把业务拖住了==。用户的请求都卡在写日志这一步。换成「丢」试试。'); if (say === 'x') api.log('业务完全不受影响，但日志不完整了。==一定要记下丢了多少条==，否则排查问题时会被误导。'); if (say === 'o') api.log('缓冲区一直加到 6 块，仍然不够。磁盘长期比业务慢，==加内存只是推迟，不能解决==。'); }
      api.stat('b', d.t ? (d.blk / d.t * 100).toFixed(0) + '% 的时间' : '0%', d.blk > 0.05 ? 'red' : 'green'); api.stat('x', d.lost ? d.lost.toFixed(1) + ' 万条' : '0 条', d.lost ? 'orange' : 'green'); api.stat('m', d.B.length * 4 + ' MB'); api.stat('w', d.calls + ' 次');
    },
  });

  /* ---------- 抢位置 ---------- */
  CS.demo('case-slot', {
    title: '三个线程同时写，后台按顺序取', size: [980, 420], minW: 680,
    options: [{ key: 'm', label: '办法', choices: [['lock', '一把锁'], ['claim', '先抢编号']] }],
    intro: '中间是环形队列的 8 个格子。每个格子放一条日志，后台线程从左往右取走。',
    setup(s) {
      s.H = ['甲', '乙', '丙'].map((t, i) => s.host(240 + i * 250, 62, 'thread', { label: '线程' + t, tone: 'blue' })); s.C = Array.from({ length: 8 }, (_, i) => s.box(140 + i * 100, 230, 88, 58, { label: '', sub: '第 ' + (i + 5) + ' 格', tone: 'gray', dash: true, size: 14.5, subMono: false })); s.n.r = s.host(140, 356, 'gear', { label: '后台线程', tone: 'orange' }); s.msg = s.text(600, 356, '', { size: 17, weight: 700 });
      s.fill = async (t, i, tone) => { if (!s.instant) await s.fly(s.H[t], s.C[i], { label: '写入', tone: 'blue', ms: 520 }); s.C[i].label(['甲的日志', '乙的日志', '丙的日志'][t]).tone(tone || 'green').sub('写好了'); }; s.take = async i => { if (!s.instant) { await s.n.r.to({ x: 140 + i * 100 }, 260); await s.C[i].pulse(); } else s.n.r.set({ x: 140 + i * 100 }); s.C[i].tone('orange').sub('已取走'); };
    },
    steps: o => o.m === 'lock' ? [
      { t: '甲拿到锁，乙和丙只能等', d: '甲在锁里拷贝自己的日志。这段时间里，==别人什么也做不了==。', async run(s) { s.n.k = s.box(490, 146, 150, 36, { label: '锁：甲拿着', tone: 'yellow', size: 14.5 }); s.H[1].tone('gray'); s.H[2].tone('gray'); s.msg.label('乙、丙在等锁').tone('red'); await s.fill(0, 0); } },
      { t: '轮到乙，再轮到丙', d: '三次拷贝一个接一个。线程越多，排的队越长。', async run(s) { s.n.k.label('锁：乙拿着'); s.H[1].tone('blue'); await s.fill(1, 1); s.n.k.label('锁：丙拿着'); s.H[2].tone('blue'); await s.fill(2, 2); s.msg.label('一共等了三次拷贝的时间').tone('red'); } },
      { t: '后台按顺序取走', d: '简单、可靠、顺序清楚。==日志量不是特别大时，这样就够了==。', async run(s) { s.n.k.label('锁：没人用').tone('gray'); for (const i of [0, 1, 2]) await s.take(i); s.msg.label('全部取走').tone('green'); } },
    ] : [
      { t: '三个线程各抢一个编号', d: '用一条原子的「加一」指令拿到 5、6、7 号。==抢的只是一个数字，几纳秒就结束==，不需要锁。', async run(s) { for (let i = 0; i < 3; i++) { if (!s.instant) await s.arrow(s.H[i], s.C[i], { tone: 'yellow', ms: 260, dash: true }); s.C[i].label('有人占了').tone('yellow').sub('还没写好'); } s.msg.label('位置分好了，互不干扰').tone('green'); } },
      { t: '同时拷贝，谁先写完谁先标记', d: '乙和丙先写好了；甲刚抢到位置，就被系统暂停了。', async run(s) { await Promise.all([s.fill(1, 1), s.fill(2, 2)]); s.H[0].tone('gray').label('线程甲，被暂停'); } },
      { t: '后台到第 5 格，停下了', d: '第 6、7 格明明写好了，但==第 5 格还没写好，不能跳过==，否则顺序就乱了，甲的日志也会漏掉。', async run(s) { if (!s.instant) await s.C[0].shake(); s.msg.label('第 5 格没写好，只能等').tone('red'); } },
      { t: '甲恢复运行，写完，后台一口气取走', d: '这就是抢编号的代价：某个线程偶尔被暂停，会挡住后面所有的。好在通常只有几毫秒。', async run(s) { s.H[0].tone('blue').label('线程甲'); await s.fill(0, 0); for (const i of [0, 1, 2]) await s.take(i); s.msg.label('全部取走').tone('green'); } },
    ],
  });

  /* ---------- 崩溃与断电 ---------- */
  CS.demo('case-logcrash', {
    type: 'sim', title: '崩溃和断电，各丢了什么', size: [980, 360], minW: 660, intro: '每个小方块是一条日志，从左往右走。==只有到了最右边的磁盘才算真正安全==。',
    stats: [{ key: 'a', label: '写好的日志', tone: 'green' }, { key: 'c', label: '最近一次丢了', tone: 'red' }, { key: 'w', label: '交给内核的次数', tone: 'purple' }, { key: 'f', label: '等磁盘确认的次数', tone: 'orange' }],
    controls: [{ type: 'seg', key: 'u', label: '什么时候交给内核', choices: [['3', '攒 3 秒'], ['0', '每条都交']] }, { type: 'seg', key: 'k', label: '什么时候落盘', choices: [['sys', '系统自己决定'], ['1', '每秒 fsync']] }, { type: 'toggle', key: 'mm', label: '缓冲区用 mmap' }, { type: 'button', label: '程序崩溃', tone: 'red', act: (s, v, api) => s.boom('crash', v, api) }, { type: 'button', label: '机器断电', tone: 'red', act: (s, v, api) => s.boom('power', v, api) }],
    init(s, v, api) {
      const d = (s.d = { L: [], id: 0, e: 0, tu: 0, tk: 0, w: 0, f: 0, dead: 0, F: [], safe: 0 }); s.P = [s.panel(24, 50, 300, 210, '程序自己的缓冲区', { tone: 'blue' }), s.panel(344, 50, 300, 210, '内核的页缓存', { tone: 'purple' }), s.panel(664, 50, 292, 210, '磁盘', { tone: 'green' })]; s.n.t0 = s.text(174, 284, '', { size: 14, cls: 'mut' }); s.n.t1 = s.text(494, 284, '', { size: 14, cls: 'mut' }); s.text(810, 284, '真正安全', { size: 14, cls: 'mut' }); s.n.big = s.text(490, 326, '', { size: 18, weight: 750 });
      s.boom = (k, v, api) => { if (d.dead > 0) return; const hit = d.L.filter(l => k === 'power' ? l.z < 2 : l.z === 0 && !v.mm), n0 = hit.filter(l => l.z === 0).length, n1 = hit.length - n0; d.dead = 2.2; d.lost = hit.length; hit.forEach(l => { l.n.tone('red'); d.F.push(l.n); }); d.L = d.L.filter(l => !hit.includes(l)); s.n.big.label(k === 'power' ? '断电了' : '程序没了').tone('red');
        api.log(k === 'crash' ? (v.mm ? '**程序崩溃，一条都没丢。** 缓冲区是映射到文件的内存，归内核管，进程没了它还在。' : hit.length ? '**程序崩溃，丢了 ' + hit.length + ' 条**，都是还没交给内核的。==已经在页缓存里的安然无恙==，内核会接着把它们写到磁盘。' : '**程序崩溃，一条都没丢。** 每条都立刻交给了内核。') : hit.length ? '**断电，丢了 ' + hit.length + ' 条**：程序缓冲区里 ' + n0 + ' 条，页缓存里 ' + n1 + ' 条。==内存里的东西断电全没==，mmap 也救不了。' : '**断电，运气好，刚好都落盘了。**'); };
    },
    tick(s, dt, v, api) {
      const d = s.d; if (d.dead > 0) { d.dead -= dt; if (d.dead <= 0) s.n.big.label('重新启动，继续写').tone('green'); }
      else { d.e += dt * 5; while (d.e > 1) { d.e--; const n = s.box(30, 300, 42, 28, { label: String(++d.id), tone: 'blue', size: 13.5, mono: true, r: 5 }); d.L.push({ n, z: 0 }); if (v.u === '0') { d.L[d.L.length - 1].z = 1; d.w++; } } if (v.u === '3') { d.tu += dt; if (d.tu > 3) { d.tu = 0; const g = d.L.filter(l => l.z === 0); if (g.length) d.w++; g.forEach(l => (l.z = 1)); } } }
      d.tk += dt; if (d.tk > (v.k === '1' ? 1 : 6)) { d.tk = 0; const g = d.L.filter(l => l.z === 1); if (g.length && v.k === '1') d.f++; g.forEach(l => { l.z = 2; d.safe++; }); }
      const c = [0, 0, 0], L = Math.min(1, dt * 8), z2 = d.L.filter(l => l.z === 2); if (z2.length > 18) { const o = z2[0]; o.n.remove(); d.L.splice(d.L.indexOf(o), 1); }
      d.L.forEach(l => { const i = c[l.z]++, x = [54, 374, 694][l.z] + (i % 6) * 47, y = 96 + Math.floor(i / 6) * 36; l.n.set({ x: l.n.x + (x - l.n.x) * L, y: l.n.y + (y - l.n.y) * L }); if (l.t !== l.z) { l.t = l.z; l.n.tone(['blue', 'purple', 'green'][l.z]); } });
      for (let i = d.F.length - 1; i >= 0; i--) { const n = d.F[i]; n.set({ y: n.y + dt * 60, o: n.o - dt * 0.9 }); if (n.o <= 0) { n.remove(); d.F.splice(i, 1); } }
      const t0 = v.mm ? '映射到文件，由内核保管' : c[0] + ' 条，程序一死就没', t1 = c[1] + ' 条，断电就没'; s.n.t0.label(t0); s.n.t1.label(t1); if (d.mm !== v.mm) { d.mm = v.mm; s.P[0].tone(v.mm ? 'purple' : 'blue'); }
      api.stat('a', d.safe + ' 条'); api.stat('c', d.lost == null ? '还没试' : d.lost + ' 条', d.lost ? 'red' : 'green'); api.stat('w', d.w + ' 次'); api.stat('f', d.f + ' 次');
    },
  });

  /* ---------- 日志切割 ---------- */
  CS.demo('case-rotate', {
    title: '给正在写的日志文件换一个', size: [980, 400], minW: 660,
    options: [{ key: 'm', label: '办法', choices: [['mv', '改名，再重新打开'], ['ct', '复制，再清空']] }],
    intro: '程序一直开着 app.log 往里写。现在要把它切成昨天的和今天的两个文件。',
    setup(s, o) {
      s.app = s.host(90, 180, 'server', { label: '正在写日志的程序', tone: 'blue' }); s.F1 = s.box(430, 180, 220, 130, { label: 'app.log', sub: '第 1~100 条', tone: 'green', size: 17, subMono: false }); s.w = s.link(s.app, s.F1, { label: '一直开着它' }); s.n.m = s.text(490, 360, '', { size: 17, weight: 700 });
    },
    steps: o => o.m === 'mv' ? [
      { t: '先把文件改名', d: '改名只改了目录里的名字，文件本身没动。==程序手里拿着的是文件，不是名字==，所以它毫无察觉，继续往里写。', async run(s) { s.F1.label('app.log.1'); if (!s.instant) await s.F1.pulse(); await s.fly(s.app, s.F1, { label: '第 101 条', tone: 'blue' }); s.F1.sub('第 1~101 条'); s.n.m.label('改了名，写入照旧，一条没丢').tone('green'); } },
      { t: '通知程序：重新打开日志', d: '比如给 nginx 发 USR1 信号。程序按名字再打开一次 app.log，没有就新建一个。', async run(s) { s.n.sg = s.chip(90, 96, '重新打开', { tone: 'yellow', solid: true, size: 13.5 }); if (!s.instant) await s.n.sg.pop(); s.F2 = s.box(800, 180, 220, 130, { label: 'app.log', sub: '新的，空的', tone: 'green', size: 17, subMono: false }); if (!s.instant) await s.F2.pop(); } },
      { t: '新日志写进新文件', d: '从第 102 条开始写新文件。旧文件不会再有人写，可以放心压缩、上传、删除。', async run(s) { s.w.remove(); s.path('M130 150C230 40 660 30 740 108', { tone: 'blue', lw: 2.2 }); await s.fly([130, 150], s.F2, { label: '第 102 条', tone: 'blue', arc: -90 }); s.F2.sub('第 102 条'); s.F1.tone('gray'); s.n.m.label('101 在旧文件，102 在新文件，连得上').tone('green'); } },
    ] : [
      { t: '先把内容复制一份', d: '把 app.log 复制成 app.log.1。文件很大时要花好几秒，这期间程序还在写。', async run(s) { s.F2 = s.box(800, 180, 220, 130, { label: 'app.log.1', sub: '第 1~100 条', tone: 'gray', size: 17, subMono: false }); if (!s.instant) { await s.fly(s.F1, s.F2, { label: '复制 1~100', tone: 'purple', ms: 1000 }); await s.F2.pop(); } } },
      { t: '就在这时，又写进来两条', d: '复制已经结束，清空还没开始。第 101、102 条只在原文件里，副本里没有。', async run(s) { await s.fly(s.app, s.F1, { label: '第 101 条', tone: 'blue' }); await s.fly(s.app, s.F1, { label: '第 102 条', tone: 'blue' }); s.F1.sub('第 1~102 条'); s.n.m.label('副本里只有前 100 条').tone('yellow'); } },
      { t: '清空原文件，两条日志没了', d: '==第 101、102 条既不在副本里，也被清掉了。== 好处是程序什么都不用改。如果日志很重要，就不要用这种办法。', async run(s) { s.F1.sub('空的'); if (!s.instant) await s.F1.pulse(); await s.fly(s.app, s.F1, { label: '第 103 条', tone: 'blue' }); s.F1.sub('第 103 条'); s.n.m.label('丢了第 101、102 条').tone('red'); s.n.lost = s.box(615, 180, 116, 54, { label: '101、102', sub: '两边都没有', tone: 'red', dash: true, size: 14.5, subMono: false }); if (!s.instant) await s.n.lost.pop(); } },
    ],
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-logger-quest', {
    title: '日志库上线的第一年',
    rounds: [
      { q: '「业务线程每写一条日志，都要等磁盘。每秒 5 万条就到头了。」', opts: [
        { t: '业务线程只拷进内存，后台一个线程成批写盘，用两块缓冲区轮流换。', s: 2, big: '每条约 100 纳秒', r: '把==等磁盘这件事从业务线程里拿走==，几万条合成一次系统调用。' },
        { t: '开 8 个线程一起写同一个文件。', s: 0, big: '更慢了，顺序也乱了', r: '同一个文件的写入还是要排队，反而多了线程切换和抢锁。' },
        { t: '换成更快的固态硬盘。', s: 1, big: '每秒 12 万条', r: '有改善，但每条日志仍然要一次系统调用、一次等待。问题出在做法，不在硬件。' },
      ] },
      { q: '「磁盘被另一个程序占满了带宽，日志写不出去，缓冲区全满。」', opts: [
        { t: 'INFO 以下的直接丢，并记下丢了多少条；ERROR 稍微等一等。', s: 2, big: '业务没有感觉', r: '==日志是为业务服务的==，不能反过来拖垮业务。记下数量，排查时心里有数。' },
        { t: '让业务线程等，日志一条都不能少。', s: 0, big: '全站请求超时', r: '所有线程都卡在写日志上，磁盘的问题变成了整个服务的故障。' },
        { t: '继续申请内存，先都存着。', s: 1, big: '撑了 4 分钟，内存耗尽', r: '短暂的抖动可以这样扛过去，但必须有上限，否则最后进程会被系统杀掉。' },
      ] },
      { q: '「程序崩溃了，偏偏最后几秒的日志没有，查不出原因。」', opts: [
        { t: '错误级别的日志立刻交给内核；再注册崩溃信号，退出前把缓冲区写出去。', s: 2, big: '看到了最后一行', r: '交给内核以后，进程死了也不会丢。==重要的先走，普通的攒着==。' },
        { t: '每条日志都 fsync。', s: 1, big: '不丢，但慢了几百倍', r: '能防断电，可是这里只是进程崩溃，交给内核就足够了，不需要等磁盘。' },
        { t: '把缓冲区调大一点。', s: 0, big: '丢得更多了', r: '缓冲区越大，崩溃时留在里面的就越多。' },
      ] },
      { q: '「日志文件 80 GB 了，磁盘快满。值班的人执行了 rm app.log，磁盘还是满的。」', opts: [
        { t: '程序还开着这个文件，空间没有释放。让它重新打开日志；以后按大小自动切割、定期删除。', s: 2, big: '空间回来了', r: '==删掉的只是名字==，文件要等最后一个使用者关闭才会真正消失。' },
        { t: '重启机器。', s: 1, big: '有用，服务断了 3 分钟', r: '进程退出，文件关闭，空间确实会释放。但只要让程序重新打开日志就行，没必要重启。' },
        { t: '再多删几个旧文件。', s: 0, big: '80 GB 仍然占着', r: '没有找到真正的原因，过一会儿又满了。' },
      ] },
      { q: '「上线后发现，关掉了调试日志，写日志还是占了 8% 的处理器。」', opts: [
        { t: '把字符串拼接改成占位符，先判断级别；再把行号、方法名的计算关掉。', s: 2, big: '降到了 1%', r: '不会输出的日志，==连拼字符串都不该做==。查找调用位置尤其贵。' },
        { t: '把后台线程的优先级调低。', s: 0, big: '没有变化', r: '开销在业务线程里，在拼那些根本不会输出的字符串，和后台线程无关。' },
        { t: '把所有调试日志的代码删掉。', s: 1, big: '有用，下次排查抓瞎', r: '开销没了，但线上出问题时就没有办法临时打开调试日志了。' },
      ] },
    ],
    end: '放进内存就走，成批写，满了有主意，崩了知道丢什么。',
  });
})();
