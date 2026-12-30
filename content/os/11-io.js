(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'os-io', line: 'O', no: 11, freq: 3,
    name: '页缓存与磁盘 I/O：写成功了，真的写进去了吗', short: '页缓存与 I/O', en: 'Page Cache & Disk I/O', kw: '页缓存 page cache 脏页 dirty 回写 writeback fsync fdatasync sync O_SYNC O_DIRECT 直接 IO 缓冲 IO 预读 readahead mmap msync dirty_ratio dirty_background_ratio 磁盘调度 电梯算法 SSTF SCAN CSCAN LOOK mq-deadline SSD 写放大 drop_caches 原子替换 rename',
    sum: '从你的变量到断电也不丢，中间隔着好几层缓存。哪一层负责快，哪一层负责稳，得分得清。',
    lead: '{write} 返回成功，只说明==内核收下了==，不说明磁盘写好了。从一个变量到「断电也不丢」，中间隔着好几层缓存。这一站把每一层都走一遍，看看数据会在哪里丢。',
    tldr: [
      '{write} 默认只写到内存里的**页缓存**。程序崩溃不会丢，==断电会丢==。',
      '真正落盘要等 {fsync} 返回，它会一直等到磁盘确认，包括让磁盘清空自己的缓存。',
      '读文件先查页缓存，没有才读盘，而且会**预读**后面的内容，所以顺序读特别快。',
      '脏页什么时候写回：放了超过 30 秒、总量超过 10%、有人调用 fsync、内存紧张。',
      '脏页逼近 20% 时，==写入的线程会被强制放慢==，写入忽快忽慢多半是它。',
      '安全地替换一个文件：写临时文件 → fsync → 改名 → fsync 目录。',
      '**直接 I/O** 绕开页缓存。数据库常用它，因为它们有自己的缓存，不想存两份。',
      '机械硬盘怕来回寻道，要靠电梯算法排序；固态硬盘没有磁头，通常不用重排。',
    ],
    body: String.raw`
## 一次写入，要过四层

@demo os-io-path

| 数据停在 | 程序崩溃 | 系统崩溃、断电 |
|---|---|---|
| C 库的缓冲区（{fwrite} 之后） | 丢 | 丢 |
| 页缓存（{write} 之后） | 不丢 | 丢 |
| 磁盘自带的缓存 | 不丢 | 可能丢，看磁盘有没有断电保护 |
| 介质（{fsync} 之后） | 不丢 | 不丢 |

## 页缓存：闲着的内存不用白不用

内核会把读过、写过的文件内容留在内存里，下次直接用。所以跑久了的机器，空闲内存总是所剩无几，这很正常：==缓存随时可以让出来==。

缓存好不好用，全看命中率。别小看那一两个百分点：

@demo os-hit

:::tip 顺序读为什么快这么多
内核发现你在按顺序读，就会提前把后面的内容也读进来，默认最多 128 KB。等你真的要用时，它已经在内存里了。==随机读猜不中，每次都得实打实等磁盘==。数据库的[索引](#mysql-index)和[消息队列](#mq)的顺序写，都是在迎合这个特点。
:::

## 脏页什么时候写回

在内存里改过、还没写到磁盘的页叫**脏页**。内核不会马上写，因为同一页可能接着又被改，攒一攒还能合并成大块。但总得有个头：

- **放得太久**：超过 30 秒。后台线程每 5 秒醒来检查一次
- **攒得太多**：超过可用内存的 10%，后台开始写；接近 20%，连写入的线程也一起减速
- **有人催**：{fsync}、{sync}
- **内存紧张**：要[回收](#os-paging)脏页，得先写回去

@demo os-dirty

:::case 平时写得飞快，每隔一阵就卡一下
内存大的机器上，10% 可能就是几十 GB。脏页攒了一大堆才开始写，磁盘被瞬间打满，别的读写跟着排队，写入的线程也被强制减速。办法是==让它早点开始、小步写==：把 {vm.dirty_background_bytes} 设成几百 MB，或者让程序自己隔一段就 {fsync} 一次。
:::

## 怎样才算真的存好了

| 调用 | 等到什么程度 |
|---|---|
| {fsync(fd)} | 这个文件的内容和元数据都落盘 |
| {fdatasync(fd)} | 内容落盘，元数据只写必要的，比如文件变长了；修改时间这类就不管 |
| {sync()} | 整个系统的所有脏数据，Linux 会等全部写完才返回 |
| {O_SYNC}、{O_DSYNC} | 每次 {write} 都自带一次 fsync 或 fdatasync |

最常见的需求是**安全地改一个配置文件**。看看三种写法在每一步断电会怎样：

@demo os-atomic-save

:::warn fsync 也会失败，而且不能简单重试
写盘出错时，{fsync} 会返回错误，但 Linux 会把那些脏页标成干净的。==再调一次可能返回成功，数据其实已经丢了==。PostgreSQL 发现这个问题后改了做法：fsync 一失败就主动崩溃，重启后靠自己的日志恢复。
:::

## 绕开页缓存

| | 缓冲 I/O（默认） | 直接 I/O | mmap |
|---|---|---|---|
| 经过页缓存吗 | 经过 | 不经过 | 经过，直接映射到你的地址空间 |
| 内核与用户之间的复制 | 有一次 | 没有 | 没有 |
| 预读、合并写 | 内核代劳 | 全得自己做 | 内核代劳 |
| 谁在用 | 绝大多数程序 | 自带缓存的数据库 | 加载程序和动态库、只读的大文件 |

发送文件时怎么省掉复制，见[零拷贝](#io-models)。

## 磁盘自己怎么排队

机械硬盘要移动磁头、等盘片转过来，一次随机读写约 10 毫秒，大半花在移动上。所以调度的目标是==少走冤枉路==：

@demo os-disk-sched

| | 机械硬盘 | 固态硬盘 |
|---|---|---|
| 一次随机读 | 约 10 毫秒 | 约 0.1 毫秒 |
| 每秒随机读写次数 | 一两百 | 几万到上百万 |
| 改写 | 原地覆盖 | 只能写到空白页，要整块擦除后才能再用 |
| 适合的调度器 | {mq-deadline}：排序、合并，还保证不饿死 | 多队列的 NVMe 默认用 {none}，不重排 |

{cat /sys/block/磁盘名/queue/scheduler} 可以看当前用的是哪个，方括号里的就是。
`,
    myths: [
      { s: 'write 返回成功，数据就已经写到磁盘上了。', v: false, w: '默认只是复制进了内核的页缓存。之后由内核择机写回，断电可能丢掉最近几十秒的内容。需要确认落盘，就调用 {fsync}。' },
      { s: '程序写完文件后被 kill -9，已经 write 成功的数据不会丢。', v: true, w: '数据在内核的页缓存里，不归进程所有，进程死了照样会写回。会丢的是还在**程序自己缓冲区**里的，比如 {fwrite} 之后没来得及刷出的那部分。' },
      { s: 'free 显示空闲内存只剩几百 MB，说明内存快不够用了。', v: false, w: '大部分是页缓存，要用随时能让出来。应该看 **available** 那一列，它估算的是不用换页就能给新程序的内存。' },
      { s: '用 O_DIRECT 写入，返回之后断电也不会丢。', v: false, w: '它绕开的是**内核**的页缓存，数据可能还在磁盘自带的缓存里，新分配的块对应的元数据也可能没落盘。仍然要配合 {fsync} 或 {O_DSYNC}。' },
    ],
    qa: [
      { lv: 3, q: 'write 返回成功，数据落盘了吗？', a: '默认没有。{write} 把数据从用户内存复制到内核的页缓存，标成脏页就返回了。\n\n- **程序崩溃**：不丢，页缓存属于内核\n- **断电、系统崩溃**：会丢还没写回的部分\n\n要确保落盘，得调用 {fsync} 并检查返回值。', f: [
        { q: 'fwrite 和 write 有什么区别？', a: '{fwrite} 是 C 库函数，先攒在==程序自己的缓冲区==里，满了才调用 {write}，目的是减少系统调用。所以进程被杀时，fwrite 过、没刷出的数据会丢。要先 {fflush} 到内核，再 {fsync} 到磁盘，两步缺一不可。' },
        { q: 'fsync 成功返回，就绝对安全了吗？', a: '软件能做的到此为止了。它会让磁盘把自带的缓存也刷下去，但有的设备会谎报完成；macOS 上的 {fsync} 默认不会强制磁盘刷缓存，要用 {F_FULLFSYNC}。磁盘本身坏掉则要靠副本和备份。' },
        { q: '为什么数据库敢说提交成功就不丢？', a: '因为提交时会等日志 {fsync} 完成。只需要顺序写一小段日志，不用等数据页落盘，断电后靠日志重放。多个事务还可以[合并成一次 fsync](#mysql-log)。' },
      ] },
      { lv: 3, q: '脏页什么时候会被写回磁盘？', a: '- 脏了超过 30 秒，被每 5 秒醒一次的后台线程写回\n- 总量超过 {dirty_background_ratio}（默认 10%），后台线程开始写\n- 接近 {dirty_ratio}（默认 20%），==写入的线程被强制减速==\n- 调用 {fsync}、{sync}，或者内存紧张需要回收\n\n这里的百分比按**可用**内存算，不是总内存。', f: [
        { q: '为什么不立刻写？', a: '写内存只要微秒级，写磁盘慢几十到上万倍。拖一拖有两个好处：同一页短时间改很多次，只用写最后一次；相邻的页可以合并成一次大的顺序写。代价就是断电会丢，所以把「要不要等」的选择权交给程序。' },
        { q: '写入量很大的机器，这两个参数怎么调？', a: '一般是==把后台门槛调低==，让它早写、匀速写，避免攒一大堆再爆发。内存很大时，百分比太粗，用 {dirty_background_bytes} 和 {dirty_bytes} 直接写字节数。调高上限虽然能扛突发，但断电丢得更多，真撞线时卡得更久。' },
      ] },
      { lv: 2, q: '什么是页缓存？内存被它占满了要紧吗？', a: '内核用空闲内存缓存文件内容：读过的留着，写入的先存着。占满是好事，干净的页可以随时丢掉，让给程序用。\n\n判断内存够不够，看 {free} 的 **available**，再看有没有持续换页。', f: [
        { q: 'buffer 和 cache 有什么区别？', a: '**cache** 缓存的是文件内容；**buffer** 缓存的是直接按磁盘块读写的内容，比如文件系统的元数据块。现在的内核里两者其实是同一套页缓存，只是统计时分开显示。' },
        { q: '能不能定期清一下缓存？', a: '不建议。{echo 3 > /proc/sys/vm/drop_caches} 只丢干净的缓存，不会丢数据，但接下来的读==全都要重新走磁盘==，性能会突然变差。内核文档也说只适合测试和调试。' },
      ] },
      { lv: 3, q: '怎么安全地更新一个文件，保证断电后不是旧的就是新的，不会是半截？', a: '1. 在**同一个文件系统**里写一个临时文件\n2. {fsync} 临时文件，确认内容落盘\n3. {rename} 覆盖原来的名字，这一步是原子的\n4. {fsync} 所在的目录，确认改名也落盘', f: [
        { q: '为什么还要 fsync 目录？', a: '文件名存在目录里，改名改的是目录的内容。只 fsync 文件，不保证目录里的那一行也落盘了。同理，==新建一个重要文件之后，也应该 fsync 它所在的目录==。' },
        { q: '不做第 2 步会怎样？', a: '改名可能比内容先落盘，断电后看到的是新名字、空内容，也就是著名的「零长度文件」问题。ext4 会识别这种写法并主动帮你先写内容，但那是补救措施，别的文件系统不一定有。' },
        { q: '临时文件为什么要放在同一个文件系统？', a: '{rename} 不能跨文件系统，会报 EXDEV。用 {mv} 的话，它会改成先复制再删除，==就不再是原子的了==。所以临时文件通常直接放在目标文件旁边，而不是 {/tmp}。' },
      ] },
      { lv: 2, q: '数据库为什么要用直接 I/O 绕开页缓存？', a: '数据库自己有缓冲池，更清楚哪些页重要。如果再经过页缓存，==同一份数据在内存里存两份==，还多一次复制；写回的时机也不受自己控制。\n\n所以 MySQL 从 8.4 起，在支持的 Linux 上默认就用 {O_DIRECT} 读写数据文件。代价是要自己做预读、合并、异步，而且缓冲区地址和长度都要对齐。', f: [
        { q: 'Kafka 为什么反过来，完全依赖页缓存？', a: '它的读写都是顺序的，消费者通常紧跟着生产者，数据多半还在页缓存里，正好配合 sendfile 直接发走。而且它跑在 JVM 上，自己缓存会增加垃圾回收负担，==进程重启缓存也就没了==，页缓存却还在。' },
        { q: '用 mmap 来实现数据库可以吗？', a: '看起来省事，但有几个硬伤：内核随时可能把没提交的脏页写回，很难保证事务；缺页时线程直接卡住，没法异步；读盘出错变成 SIGBUS 信号，不好处理；大量换页时，各个核要互相通知刷新 TLB，开销很大。' },
      ] },
      { lv: 1, q: '磁盘调度算法有哪些？固态硬盘还需要吗？', a: '- **先来先服务**：公平，但磁头来回跑\n- **最短寻道优先**：总找最近的，远处的可能饿死\n- **SCAN（电梯）**：朝一个方向走到头再折返\n- **C-SCAN**：只在一个方向上服务，到头跳回起点，等待更均匀\n- **LOOK / C-LOOK**：走到最远的请求就回头，不走到尽头\n\n固态硬盘没有磁头，重排意义不大，而且调度本身的开销反而成了负担，所以 NVMe 默认不用调度器。', f: [
        { q: '固态硬盘的随机写，为什么写久了会变慢？', a: '闪存不能原地改写，只能写到空白页；擦除又必须整块来，一块有几 MB。快写满时，要先把块里还有用的页搬走才能擦，==写一份数据，实际要写好几份==，这叫写放大。留出一些空闲空间、定期执行 {fstrim}，都有帮助。' },
      ] },
    ],
    refs: [['man 2 fsync', 'https://man7.org/linux/man-pages/man2/fsync.2.html'], ['内核文档：脏页相关参数', 'https://docs.kernel.org/admin-guide/sysctl/vm.html'], ['LWN：怎样确保数据真的落盘', 'https://lwn.net/Articles/457667/'], ['PostgreSQL 维基：fsync 错误处理', 'https://wiki.postgresql.org/wiki/Fsync_Errors'], ['论文：数据库真的该用 mmap 吗（CIDR 2022，PDF）', 'https://www.cidrdb.org/cidr2022/papers/p13-crotty.pdf'], ['内核文档：切换 I/O 调度器', 'https://docs.kernel.org/block/switching-sched.html']],
  });

  /* ---------- 数据停在哪一层 ---------- */
  CS.demo('os-io-path', {
    title: '你的数据，现在停在哪一层', size: [940, 430],
    options: [{ key: 'k', label: '写法', value: 'buf', choices: [['buf', '普通写入'], ['dio', '直接 I/O'], ['map', '内存映射']] }],
    setup(s, o) {
      [['你的程序', 'blue'], ['内核的页缓存', 'purple'], ['磁盘自带的缓存（断电会丢）', 'orange'], ['磁盘介质（断电也不怕）', 'green']].forEach(([t, c], i) => s.panel(16, 14 + i * 94, 584, 82, t, { tone: c }));
      s.d.y = i => 64 + i * 94; s.n.v = s.box(150, 67, 190, 40, { label: '变量 buf', tone: 'blue' }); if (o.k === 'dio') { s.n.sk = s.text(420, 158, '绕过这一层', { size: 15, weight: 700, tone: 'gray' }); }
      s.panel(620, 14, 304, 364, '这一刻出事，数据还在吗', { tone: 'gray' }); s.n.p = s.box(772, 104, 264, 78, { label: '程序崩溃', sub: '', tone: 'gray', size: 17, subSize: 15, subMono: false }); s.n.w = s.box(772, 202, 264, 78, { label: '突然断电', sub: '', tone: 'gray', size: 17, subSize: 15, subMono: false }); s.n.r = s.box(772, 310, 264, 78, { label: '你的调用', sub: '还没开始', tone: 'gray', size: 17, subSize: 15, subMono: false }); s.n.code = s.text(24, 408, '', { size: 16, mono: true, weight: 700, anchor: 'start' });
    },
    steps: o => {
      const st = (s, c, p, w, r) => { s.n.code.label(c); [['p', p], ['w', w]].forEach(([k, x]) => s.n[k].sub(x === 1 ? '还在' : x === 0 ? '丢了' : x).tone(x === 1 ? 'green' : 'red')); s.n.r.sub(r[0]).tone(r[1]); }, OK = ['返回了，继续往下跑', 'green'], WAIT = ['还在等', 'yellow'];
      const put = async (s, i, t, from, sub) => { const tn = ['blue', 'purple', 'orange', 'green'][i]; await s.fly(from, [420, s.d.y(i)], { label: '数据', tone: tn, ms: 620 }); s.n['b' + i] = s.box(420, s.d.y(i), 250, 48, { label: t, sub, tone: tn, subMono: false }); if (!s.instant) await s.n['b' + i].pop(); }, at = (s, i) => [420, s.d.y(i)];
      if (o.k === 'buf') return [
        { t: 'fwrite：只是攒在程序自己手里', d: '为了少进内核，C 库先攒一批。此刻==内核完全不知道有这些数据==。', async run(s) { await put(s, 0, 'C 库缓冲区', [150, 67]); st(s, 'fwrite(buf, 1, n, fp);', 0, 0, OK); } },
        { t: 'fflush 触发 write：进了页缓存', d: '复制到内核内存，标成脏页，{write} 就返回成功了。==大多数程序写文件，到这里就结束了==。', async run(s) { await put(s, 1, '脏页', at(s, 0)); st(s, 'fflush(fp);   // 里面调用 write()', 1, 0, OK); } },
        { t: 'fsync：把脏页发给磁盘', d: '磁盘也有自己的小缓存，收到后先放在里面。这时候断电，==依然可能丢==。', async run(s) { await put(s, 2, '已收到，还没写', at(s, 1)); st(s, 'fsync(fd);', 1, '可能丢', WAIT); } },
        { t: 'fsync：再让磁盘清空缓存', d: '内核接着发一条刷新命令，等磁盘确认写进介质，{fsync} 才返回。==这时才敢告诉用户「保存成功」==。', async run(s) { await put(s, 3, '落盘了', at(s, 2)); s.n.b2.label('已经写下去了'); s.n.b1.label('干净页，留着加速读').tone('purple'); st(s, 'fsync(fd);   // 返回 0', 1, 1, OK); } },
        { t: '不调用 fsync，也会写，只是晚一些', d: '内核会在后台慢慢写回，通常在几十秒之内。日志、缓存这类丢几十秒也没关系的数据，不必每次都 fsync。', async run(s) { s.n.b2.hide(); s.n.b3.hide(); s.n.b1.label('脏页，等后台来写'); st(s, '// 这次不调用 fsync', 1, 0, OK); await s.wait(1300); await s.fly(at(s, 1), at(s, 2), { label: '数据', tone: 'orange', ms: 620 }); s.n.b2.show(); await s.fly(at(s, 2), at(s, 3), { label: '数据', tone: 'green', ms: 620 }); s.n.b3.show(); s.n.b1.label('干净页，留着加速读'); st(s, '// 没有 fsync：几十秒后，由内核自己写回', 1, 1, OK); } },
      ];
      if (o.k === 'dio') return [
        { t: '用 O_DIRECT 打开，内存得对齐', d: '缓冲区地址、文件位置、长度，通常都要是 512 字节或 4 KB 的整数倍，否则会报 {EINVAL}。', async run(s) { s.n.v.label('对齐的 buf'); st(s, 'fd = open(path, O_WRONLY | O_DIRECT);', 0, 0, OK); } },
        { t: 'write：从你的内存直接到磁盘', d: '不经过页缓存，省一次复制，也不会占两份内存。返回时数据==已经交给磁盘，但可能还在它的缓存里==。', async run(s) { await put(s, 2, '已收到，还没写', [150, 67]); st(s, 'write(fd, buf, 16384);', 1, '可能丢', OK); } },
        { t: '还是得 fsync', d: '刷掉磁盘自带的缓存，再把文件大小、块位置这些元数据也写好。', async run(s) { await put(s, 3, '落盘了', at(s, 2)); s.n.b2.label('已经写下去了'); st(s, 'fsync(fd);', 1, 1, OK); } },
        { t: '省下的活，都得自己干', d: '没有预读，没有合并，也没有缓存：==读同一块两次，就真的读两次磁盘==。所以只有自带缓存的数据库才适合用。', async run() {} },
      ];
      return [
        { t: 'mmap：把页缓存搬到你眼前', d: '页缓存里的那几页，直接映射进你的地址空间。之后读写文件==就像读写数组==。', async run(s) { s.n.v.label('指针 p'); s.n.b1 = s.box(420, 158, 250, 48, { label: '文件的页', tone: 'purple' }); await s.arrow([245, 78], [300, 150], { tone: 'blue', ms: 500, pad: 0 }); s.n.code.label('p = mmap(0, n, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);'); s.n.r.sub('返回了，还没读盘').tone('green'); } },
        { t: '改内存，就是改文件', d: '一条普通的赋值指令，直接改在页缓存上。==没有系统调用，也没有复制==。', async run(s) { await s.fly([150, 67], at(s, 1), { label: '写', tone: 'blue', ms: 600 }); s.n.b1.label('脏页'); if (!s.instant) await s.n.b1.pop(); st(s, "p[0] = 'x';", 1, 0, OK); } },
        { t: 'msync：等它落盘', d: '作用和 {fsync} 一样。不调用的话，内核照样在后台慢慢写回，==但顺序和时机都由不得你==。', async run(s) { await put(s, 2, '已收到', at(s, 1)); await put(s, 3, '落盘了', at(s, 2)); s.n.b2.label('已经写下去了'); s.n.b1.label('干净页'); st(s, 'msync(p, n, MS_SYNC);', 1, 1, OK); } },
        { t: '方便背后的代价', d: '每页第一次碰都要[缺页](#os-paging)；读盘出错时收到的不是错误码，而是 {SIGBUS} 信号；映射的文件被别人截短，再访问也会崩溃。', async run() {} },
      ];
    },
  });

  /* ---------- 命中率 ---------- */
  CS.demo('os-hit', {
    type: 'widget', title: '命中率差一个点，会差多少',
    intro: '按这个估算：从页缓存读一次约 1 微秒（含系统调用和复制），固态硬盘约 100 微秒，机械硬盘约 10 毫秒。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), out = el('div', { style: { margin: '4px 0 14px' } }), grid = el('div.w-grid', { style: { margin: '0 0 12px' } }), msg = el('div.w-msg'); root.append(bar, out, grid, msg);
      const strip = (t, a) => el('div', { style: { margin: '0 0 12px' } }, el('div', { style: { fontSize: '14px', color: 'var(--ink2)', margin: '0 0 5px' } }, t), el('div', { style: { display: 'flex', height: '44px', borderRadius: '6px', overflow: 'hidden', border: '1px solid var(--rule)' } }, [['green', a, '内存'], ['red', 100 - a, '磁盘']].map(([c, p, n]) => el('div.t-' + c, { style: { width: p + '%', background: 'var(--f)', color: 'var(--x)', display: 'grid', placeItems: 'center', overflow: 'hidden', whiteSpace: 'nowrap', fontWeight: 700, fontSize: '14px', boxShadow: 'inset 0 0 0 1px var(--e)' } }, p > 9 ? n + ' ' + (+p.toFixed(1)) + '%' : '')))), tm = u => (u >= 1000 ? +(u / 1000).toFixed(1) + ' 毫秒' : +u.toFixed(1) + ' 微秒'), sec = u => (u >= 60e6 ? +(u / 60e6).toFixed(1) + ' 分钟' : +(u / 1e6).toFixed(1) + ' 秒');
      const draw = () => {
        const h = v.h / 100, th = h, tmiss = (1 - h) * v.k, avg = th + tmiss, sh = th / avg * 100, nx = Math.min(1, h + 0.01), better = nx + (1 - nx) * v.k; out.textContent = ''; out.append(strip('按次数看：谁来应付这些读', v.h), strip('按时间看：时间花在谁身上', sh));
        grid.textContent = ''; grid.append(...[['平均读一次', tm(avg)], ['比全部命中慢', (avg >= 10 ? Math.round(avg) : +avg.toFixed(1)) + ' 倍'], ['读 10 万次要', sec(avg * 1e5)], ['命中率再高 1 个点', h >= 1 ? '到顶了' : '提速到 ' + +(avg / better).toFixed(1) + ' 倍']].map(([a, b]) => el('div.w-cell', el('span', a), el('b', b))));
        msg.innerHTML = CS.inline(h >= 1 ? '全部命中，磁盘快慢已经无所谓了。' : '只有 ' + +(100 - v.h).toFixed(1) + '% 没命中，却吃掉了 **' + (100 - sh).toFixed(0) + '% 的时间**。' + (v.h >= 97 ? '再掉 1 个点听着没什么，==平均耗时却会变成现在的 ' + +((h - 0.01 + (1.01 - h) * v.k) / avg).toFixed(1) + ' 倍==。' : '命中率到了这个水平，==整体速度基本由磁盘说了算==。'));
      };
      controls(bar, [{ type: 'range', key: 'h', label: '命中率', min: 80, max: 100, step: 0.5, value: 99, fmt: x => x + '%' }, { type: 'seg', key: 'k', label: '没命中时去读', choices: [[100, '固态硬盘'], [10000, '机械硬盘']] }], v, draw); draw();
    },
  });

  /* ---------- 脏页回写 ---------- */
  CS.demo('os-dirty', {
    type: 'sim', title: '脏页越攒越多，会发生什么', size: [940, 360],
    stats: [{ key: 'd', label: '还没落盘', tone: 'yellow' }, { key: 'w', label: '应用实际写入', tone: 'blue' }, { key: 'o', label: '最老的脏页', tone: 'purple' }, { key: 'l', label: '断电丢过', tone: 'red' }],
    controls: [{ type: 'range', key: 'w', label: '应用想写', min: 0, max: 1000, step: 50, value: 400, fmt: x => x + ' MB/秒' }, { type: 'seg', key: 'k', label: '磁盘', choices: [[120, '机械 120 MB/秒'], [500, '固态 500 MB/秒']] }, { type: 'toggle', key: 'b', label: '后台门槛降到 2%', value: false }, { type: 'button', label: '调用 fsync', act: s => { if (s.d.D > 0.001) s.d.sync = { t: 0 }; } }, { type: 'button', label: '拔电源', tone: 'red', act: s => { const d = s.d; d.lost = d.D; d.D = 0; d.B = []; d.sync = null; d.say = '断电！丢了 ' + d.lost.toFixed(2) + ' GB，**全是应用以为已经写成功的**。'; d.sayT = 14; } }],
    intro: '按 16 GB 可用内存计算，时间快进 4 倍。',
    init(s) {
      const d = (s.d = { t: 0, D: 0, B: [], H: [], sync: null, lost: 0, sayT: 0, show: '', hold: 0 }); d.y = g => 300 - g * 68; d.x = t => 60 + (t - d.t + 90) * (600 / 90);
      CS.S('rect', { x: 60, y: 28, width: 600, height: 272, rx: 6, class: 'pn' }, s.back); s.text(60, 14, '脏页（GB）', { size: 13, anchor: 'start', cls: 'mut' }); s.text(660, 318, '最近 90 秒', { size: 13, anchor: 'end', cls: 'mut' }); [0, 1, 2, 3, 4].forEach(g => s.text(52, d.y(g), String(g), { size: 12.5, anchor: 'end', cls: 'mut' }));
      d.g = s.group(0, 0); d.lb = ['green', 'yellow', 'red'].map(c => s.text(68, 0, '', { size: 13, weight: 700, anchor: 'start', tone: c, cls: 'halo' })); s.n.a = s.box(800, 84, 230, 70, { label: '你的程序', sub: '', tone: 'green', subMono: false }); s.n.k = s.box(800, 176, 230, 70, { label: '后台回写线程', sub: '', tone: 'gray', subMono: false }); s.n.f = s.box(800, 268, 230, 70, { label: 'fsync', sub: '没有人调用', tone: 'gray', subMono: false });
    },
    tick(s, dt, v, api) {
      const d = s.d, S = dt * 4, bg = v.b ? 0.32 : 1.6, th = 3.2, mid = (bg + th) / 2, set = (mid + th) / 2, disk = v.k / 1000, want = v.w / 1000; d.t += S;
      const slow = d.D > mid && want > disk * 0.98, rate = d.sync ? 0 : slow ? Math.min(want, disk * Math.max(0, Math.min(2, 1 + (set - d.D) / (th - set)))) : want;
      if (rate > 0) { const l = d.B[d.B.length - 1]; if (l && d.t - l.t < 1) l.a += rate * S; else d.B.push({ t: d.t, a: rate * S }); d.D += rate * S; }
      const old = d.B.length ? d.t - d.B[0].t : 0, fl = d.sync ? 'sync' : d.D > bg ? 'bg' : old > 30 ? 'age' : ''; let q = fl ? disk * S : 0; while (q > 1e-9 && d.B.length) { const b = d.B[0], u = Math.min(b.a, q); b.a -= u; q -= u; d.D -= u; if (b.a < 1e-7) d.B.shift(); if ((fl === 'bg' && d.D <= bg) || (fl === 'age' && d.B.length && d.t - d.B[0].t <= 30)) break; } if (!d.B.length) d.D = 0; if (fl) { d.show = fl; d.hold = 1.2; } else if ((d.hold -= dt) <= 0) d.show = '';
      if (d.sync) { d.sync.t += S; if (d.D < 1e-4) { d.say = 'fsync 返回了，等了 **' + d.sync.t.toFixed(1) + ' 秒**。攒得越多，等得越久，所以==要经常 fsync 的程序，应该少量多次==。'; d.sayT = 12; d.sync = null; } }
      d.H.push({ t: d.t, g: d.D, s: slow }); while (d.H[0].t < d.t - 90) d.H.shift(); d.g.el.textContent = '';
      [[bg, 'green', (v.b ? '2%' : '10%') + '：后台开始写'], [mid, 'yellow', '两条线的中点：开始给应用减速'], [th, 'red', '20%：不许再超过']].forEach(([g, c, t], i) => { CS.S('line', { x1: 60, x2: 660, y1: d.y(g), y2: d.y(g), style: 'stroke:var(--e);stroke-width:2;stroke-dasharray:5 4' }, CS.S('g', { class: 't-' + c }, d.g.el)); d.lb[i].label(t).set({ y: d.y(g) - 11 }); });
      const pts = d.H.map(h => d.x(h.t).toFixed(1) + ',' + d.y(h.g).toFixed(1)), g = CS.S('g', { class: 't-orange' }, d.g.el); CS.S('polygon', { points: [d.x(d.H[0].t).toFixed(1) + ',300', ...pts, '660,300'].join(' '), style: 'fill:var(--e);opacity:.14' }, g); CS.S('polyline', { points: pts.join(' '), style: 'fill:none;stroke:var(--e);stroke-width:3;stroke-linejoin:round' }, g);
      s.n.a.sub(d.sync ? '停下来等 fsync' : slow ? '被强制减速' : rate ? '写内存，飞快' : '没在写').tone(d.sync || slow ? 'red' : rate ? 'green' : 'gray'); s.n.k.sub({ sync: 'fsync 催着写', bg: '太多了，在写', age: '有超过 30 秒的，在写', '': '没事干' }[d.show]).tone(d.show ? 'purple' : 'gray'); s.n.f.sub(d.sync ? '已经等了 ' + d.sync.t.toFixed(1) + ' 秒' : '没有人调用').tone(d.sync ? 'yellow' : 'gray');
      api.stat('d', d.D.toFixed(2) + ' GB'); api.stat('w', Math.round(rate * 1000) + ' MB/秒'); api.stat('o', d.B.length ? Math.round(d.t - d.B[0].t) + ' 秒前' : '没有'); api.stat('l', d.lost.toFixed(2) + ' GB'); d.sayT = Math.max(0, d.sayT - S);
      const m = d.sayT ? d.say : d.sync ? 'fsync 要等这个文件的脏页全部写完。' : slow ? '脏页太多，内核==故意让写入的线程睡一会儿==，把速度压到和磁盘差不多。应用感觉到的就是「突然变卡」。' : d.show === 'bg' ? '超过后台门槛，回写线程开始干活。应用还==完全感觉不到==。' : d.show === 'age' ? '写得不多，但有的脏页已经放了 30 秒，也该写回去了。' : d.D ? '数据只在内存里，所以快。现在拔电源，==这些全都会丢==。' : '把「应用想写」调大试试。'; if (m !== d.gm) { d.gm = m; api.log(m); }
    },
  });

  /* ---------- 安全替换文件 ---------- */
  CS.demo('os-atomic-save', {
    title: '改一个配置文件，每一步断电会怎样', size: [940, 380],
    options: [{ key: 'k', label: '写法', value: 'over', choices: [['over', '直接覆盖'], ['ren', '临时文件 + 改名'], ['full', '再加上 fsync']] }],
    setup(s) {
      s.panel(16, 14, 584, 300, '目录里的名字，和它指向的内容', { tone: 'blue' }); s.n.f = s.box(130, 108, 190, 54, { label: 'config.json', mono: true, tone: 'blue', size: 16 }); s.n.c = s.box(450, 108, 260, 76, { label: '旧内容', sub: '完整，在磁盘上', tone: 'green', subMono: false }); s.d.l = s.arrow([225, 108], [320, 108], { tone: 'gray', ms: 0, pad: 0 });
      s.n.t = s.box(130, 236, 190, 54, { label: 'config.tmp', mono: true, tone: 'yellow', size: 16 }).set({ o: 0 }); s.n.d = s.box(450, 236, 260, 76, { label: '新内容', sub: '', tone: 'yellow', subMono: false }).set({ o: 0 });
      s.panel(620, 14, 304, 300, '就在这一刻', { tone: 'gray' }); ['别的程序来读', '程序自己崩溃', '突然断电'].forEach((t, i) => { s.n['r' + i] = s.box(772, 88 + i * 82, 270, 70, { label: t, sub: '旧的，完整', tone: 'green', subMono: false, size: 15.5, subSize: 14.5 }); }); s.n.code = s.text(24, 350, '', { size: 16, mono: true, weight: 700, anchor: 'start' });
    },
    steps: o => {
      const st = (s, c, ...r) => { s.n.code.label(c); r.forEach(([t, k], i) => { const b = s.n['r' + i]; b.sub(t).tone(k); if (!s.instant && k === 'red') b.pulse(1); }); }, OLD = ['旧的，完整', 'green'], NEW = ['新的，完整', 'green'];
      if (o.k === 'over') return [
        { t: '打开时带上截断：旧内容立刻没了', d: '新内容还没写，旧的已经清空。==从这一刻起，磁盘上可能没有一份可用的配置==。', async run(s) { s.n.c.label('空的').sub('0 字节').tone('red'); st(s, 'fd = open("config.json", O_WRONLY | O_TRUNC);', ['看到空文件', 'red'], ['留下空文件', 'red'], ['旧的，或者空的', 'red']); if (!s.instant) await s.n.c.shake(); } },
        { t: '写了一半', d: '大一点的文件要分好几次写。这时候别的程序来读，会读到半截内容，解析报错。', async run(s) { s.n.c.label('新内容，前半截').sub('还在内存里').tone('yellow'); st(s, 'write(fd, buf, 4096);', ['看到半截', 'red'], ['留下半截', 'red'], ['旧的、空的、半截都可能', 'red']); } },
        { t: '写完、关闭，还是没落盘', d: '{close} 不会帮你落盘。==从外面看已经是新的了，断电却说不准==。', async run(s) { s.n.c.label('新内容').sub('完整，还在内存里').tone('yellow'); st(s, 'close(fd);', NEW, NEW, ['空的、半截都可能', 'red']); } },
        { t: '补一个 fsync 也不够', d: '结果是对的了，但前面那段危险的时间躲不掉。换「临时文件 + 改名」看看。', async run(s) { s.n.c.sub('完整，在磁盘上').tone('green'); st(s, 'fsync(fd);   // 在 close 之前', NEW, NEW, NEW); } },
      ];
      const w = { t: '新内容写进旁边的临时文件', d: '原来的文件==一个字节都没碰==。出什么事都没关系，最多留下一个没用的临时文件。', async run(s) { s.n.t.show(200); s.d.k = s.arrow([225, 236], [320, 236], { tone: 'gray', ms: 200, pad: 0 }); await s.d.k; s.n.d.sub('完整，还在内存里'); await s.n.d.show(200); st(s, 'write(open("config.tmp", …), buf, n);', OLD, OLD, OLD); } };
      const ren = async s => { (await s.d.l).hide(); (await s.d.k).hide(); s.n.t.hide(); s.n.c.label('旧内容').sub('没有名字了，会被回收').tone('gray'); await s.arrow([225, 118], [320, 226], { tone: 'green', ms: 420, pad: 0 }); };
      if (o.k === 'ren') return [w,
        { t: '改名：一步到位地切换过去', d: '{rename} 是原子的：别的程序==要么看到旧的，要么看到新的==，没有中间状态。', async run(s) { await ren(s); st(s, 'rename("config.tmp", "config.json");', NEW, NEW, ['新名字，空内容', 'red']); } },
        { t: '可是断电之后，可能是个空文件', d: '改名只动了元数据，内容还在内存里。==改名先落盘、内容没落盘==，开机后就是一个 0 字节的配置。', async run(s) { s.n.d.label('0 字节').sub('内容没来得及落盘').tone('red'); st(s, '// 断电，重新开机之后', ['看到空文件', 'red'], ['一启动就报错', 'red'], ['已经发生了', 'red']); if (!s.instant) await s.n.d.shake(); } },
        { t: '别指望文件系统替你兜底', d: 'ext4 会认出这种写法，改名落盘之前先把内容写下去。但这是补救，别的文件系统不保证。切到「再加上 fsync」。', async run() {} },
      ];
      return [w,
        { t: 'fsync 临时文件：内容先落盘', d: '等它返回，新内容就稳稳地在磁盘上了，只是还没有正式的名字。', async run(s) { s.n.d.sub('完整，在磁盘上').tone('green'); st(s, 'fsync(tmp_fd);', OLD, OLD, OLD); if (!s.instant) await s.n.d.pop(); } },
        { t: '改名：原子切换', d: '断电的话，可能是旧的，也可能是新的，==但一定是完整的一份==。', async run(s) { await ren(s); st(s, 'rename("config.tmp", "config.json");', NEW, NEW, ['旧的或新的，都完整', 'green']); } },
        { t: 'fsync 目录：改名也落盘', d: '名字存在目录里，所以要对**目录**再调一次。返回之后，才能放心地说「已保存」。', async run(s) { st(s, 'fsync(dir_fd);', NEW, NEW, NEW); if (!s.instant) await s.n.f.pulse(1); } },
      ];
    },
  });

  /* ---------- 磁盘调度 ---------- */
  CS.demo('os-disk-sched', {
    type: 'widget', title: '磁头怎么走，路最短',
    intro: '横着是磁道号 0 到 199，从上往下是处理的先后。默认是教科书上的经典题目，可以换成你自己的。',
    mount(root, { controls }) {
      const AL = [['fcfs', '先来先服务', '谁先来先处理谁。公平，但磁头来回乱跑。'], ['sstf', '最短寻道', '总去离自己最近的。路短，但==远处的请求可能一直轮不到==。'], ['scan', 'SCAN', '像电梯：朝一个方向走到尽头，再掉头。刚掉头时，另一端的请求要等很久。'], ['look', 'LOOK', '改良的电梯：走到最远的请求就掉头，不白跑到尽头。'], ['cscan', 'C-SCAN', '只在一个方向上干活，到头后直接跳回起点。==每个请求等的时间更均匀==。'], ['clook', 'C-LOOK', '同上，但只在最远的两个请求之间来回。']];
      const v = {}, bar = el('div.d-panel'), pic = el('div', { style: { overflowX: 'auto', margin: '6px 0 12px' } }), tab = el('div.tbl', { style: { margin: '0 0 12px' } }), msg = el('div.w-msg'), inp = el('input.w-text', { value: '98 183 37 122 14 124 65 67', 'aria-label': '请求的磁道号', style: { fontFamily: 'var(--mono)' }, oninput: () => draw() });
      const go = (a, Q, H, up) => { const hi = Q.filter(x => (up ? x >= H : x <= H)).sort((x, y) => (up ? x - y : y - x)), lo = Q.filter(x => (up ? x < H : x > H)).sort((x, y) => (up ? y - x : x - y)), E = up ? 199 : 0, Z = 199 - E, r = lo.slice().reverse(), W = L => L.map(p => ({ p, q: 1 })); if (a === 'fcfs') return [{ p: H }, ...W(Q)]; if (a === 'sstf') { const L = Q.slice(), o = [{ p: H }]; let c = H; while (L.length) { let b = 0; L.forEach((x, i) => { if (Math.abs(x - c) < Math.abs(L[b] - c)) b = i; }); c = L.splice(b, 1)[0]; o.push({ p: c, q: 1 }); } return o; } if (a === 'scan') return [{ p: H }, ...W(hi), ...(lo.length ? [{ p: E }] : []), ...W(lo)]; if (a === 'look') return [{ p: H }, ...W(hi), ...W(lo)]; if (a === 'cscan') return [{ p: H }, ...W(hi), ...(lo.length ? [{ p: E }, { p: Z, j: 1 }] : []), ...W(r)]; return [{ p: H }, ...W(hi), ...W(r).map((x, i) => (i ? x : Object.assign(x, { j: 1 })))]; }, sum = P => P.reduce((s, x, i) => (i ? s + Math.abs(x.p - P[i - 1].p) : 0), 0);
      root.append(el('div.w-row', el('span', '请求队列'), inp), bar, pic, tab, msg);
      const refs = controls(bar, [{ type: 'seg', key: 'a', label: '算法', choices: AL.map(([k, n]) => [k, n]) }, { type: 'range', key: 'h', label: '磁头现在在', min: 0, max: 199, value: 53 }, { type: 'seg', key: 'u', label: '先往', choices: [[0, '小号'], [1, '大号']] }], v, () => draw());
      const draw = () => {
        const Q = (inp.value.match(/\d+/g) || []).map(Number).filter(x => x < 200).slice(0, 14); pic.textContent = ''; tab.textContent = ''; if (!Q.length) { msg.textContent = '先输入几个 0 到 199 之间的磁道号。'; return; }
        const P = go(v.a, Q, v.h, v.u), S = CS.S, H = 64 + (P.length - 1) * 24, X = p => 40 + p * 4.1, Y = i => 44 + i * 24, svg = S('svg', { viewBox: '0 0 900 ' + H, style: 'display:block;width:100%;min-width:560px;height:auto;font-family:var(--sans)' }); [0, 50, 100, 150, 199].forEach(p => { S('line', { x1: X(p), x2: X(p), y1: 26, y2: H - 8, stroke: 'var(--rule)' }, svg); S('text', { x: X(p), y: 16, 'text-anchor': 'middle', 'font-size': 13, fill: 'var(--ink2)' }, svg).textContent = p; });
        P.forEach((x, i) => { if (i) S('line', { x1: X(P[i - 1].p), y1: Y(i - 1), x2: X(x.p), y2: Y(i), style: 'stroke:var(--e);stroke-width:' + (x.j ? 1.8 : 3) + (x.j ? ';stroke-dasharray:5 4' : '') }, S('g', { class: x.j ? 't-gray' : 't-blue' }, svg)); }); P.forEach((x, i) => { const g = S('g', { class: 't-' + (i ? (x.q ? 'orange' : 'gray') : 'green') }, svg); S('circle', { cx: X(x.p), cy: Y(i), r: x.q || !i ? 6.5 : 4, style: 'fill:var(--e)' }, g); const L = x.p > 175; S('text', { x: X(x.p) + (L ? -13 : 13), y: Y(i) + 5, 'text-anchor': L ? 'end' : 'start', 'font-size': 14, 'font-weight': 700, style: 'fill:var(--x);paint-order:stroke;stroke:var(--stage);stroke-width:4px' }, g).textContent = i ? x.p + (x.q ? '' : '（尽头）') : '起点 ' + x.p; }); pic.append(svg);
        const T = AL.map(([k, n]) => [k, n, sum(go(k, Q, v.h, v.u))]), mn = Math.min(...T.map(t => t[2])); tab.append(el('table', el('thead', el('tr', T.map(t => el('th', t[1])))), el('tbody', el('tr', T.map(([k, , n]) => el('td', { style: { cursor: 'pointer', fontWeight: 700, background: k === v.a ? 'var(--exit)' : '', color: k === v.a ? 'var(--exit-ink)' : n === mn ? 'var(--ok)' : '' }, onclick: () => { refs.a.set(k); draw(); } }, n + ' 道'))))));
        const a = AL.find(x => x[0] === v.a); msg.innerHTML = CS.inline('**' + a[1] + '：磁头一共移动 ' + T.find(t => t[0] === v.a)[2] + ' 道。** ' + a[2] + (v.a[0] === 'c' ? '虚线是跳回去，也算进了总路程。' : ''));
      }; draw();
    },
  });
})();
