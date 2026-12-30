(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'io-models', line: 'B', no: 2, freq: 3,
    name: 'I/O 模型与 epoll', short: 'I/O 与 epoll', en: 'I/O Models, epoll & Reactor', kw: '阻塞 非阻塞 同步 异步 多路复用 select poll epoll 水平触发 边缘触发 LT ET Reactor Proactor 零拷贝 sendfile mmap io_uring Netty Nginx',
    sum: '一个线程怎么同时照看十万条连接。Redis、Nginx、Netty 快的共同秘密。',
    lead: '网络程序大部分时间都在**等**：等数据到达、等缓冲区可写。让一个线程傻等一条连接，一万条连接就要一万个线程。这一站的主线是：==怎样用最少的线程去等最多的连接==。',
    tldr: [
      '一次读分两段：**等数据就绪**，以及**从内核拷贝到用户空间**。',
      '阻塞与非阻塞看**第一段**等不等；同步与异步看**第二段**由谁完成。',
      'BIO、NIO、多路复用、信号驱动==都是同步 I/O==；只有 AIO / io_uring 是异步。',
      'select：最多 1024 个，每次全量拷贝、全量扫描；poll：去掉了数量限制；**epoll：只返回就绪的**。',
      'epoll = 红黑树（存所有关注的 fd）+ 就绪链表 + 回调。它==没有用 mmap 共享内存==。',
      'LT：没读完会一直通知；ET：只在状态变化时通知一次，必须**非阻塞 + 循环读到 EAGAIN**。',
      'Reactor = 多路复用 + 事件分发。Redis 单 Reactor 单线程，Netty 主从 Reactor，Nginx 多进程各一个。',
      '零拷贝指**CPU 不参与拷贝**：sendfile 配合网卡，只剩 2 次 DMA 拷贝、2 次上下文切换。',
    ],
    body: String.raw`
## 五种 I/O 模型

所有争论都源于没分清两个阶段。看动画时盯住左边应用线程的状态条：红色是干等，绿色是能做别的事。

@demo io5

| 模型 | 等数据时 | 拷贝数据时 | 系统调用 | 代表 |
|---|---|---|---|---|
| 阻塞 I/O | 阻塞 | 阻塞 | {read} | Java BIO |
| 非阻塞 I/O | 立即返回 {EAGAIN}，自己轮询 | 阻塞 | 反复 {read} | 很少单独使用 |
| I/O 多路复用 | 阻塞在 {epoll_wait}，但同时等很多个 | 阻塞 | {epoll_wait} + {read} | Nginx、Redis、Netty |
| 信号驱动 | 不阻塞，靠信号通知 | 阻塞 | {SIGIO} + {read} | 几乎不用 |
| 异步 I/O | 不阻塞 | **不阻塞**，内核做完再通知 | {io_uring} | 新一代存储、数据库 |

:::tip 一句话分清
**阻塞 / 非阻塞**：数据没准备好时，调用是等着还是马上返回。**同步 / 异步**：把数据从内核搬到用户空间这件事，是==我自己的线程去搬，还是内核搬好了通知我==。
:::

## select、poll、epoll

圆点是连接，黄色表示有数据到了。对比两种方式要检查多少个圆点才能找出它们。把连接数拉到最大，差距最明显。

@demo epoll-scan

| | select | poll | epoll |
|---|---|---|---|
| 数据结构 | 位图 | 数组 | 红黑树 + 就绪链表 |
| 数量上限 | 1024（{FD_SETSIZE}） | 无 | 无，受 fd 上限约束 |
| 每次调用 | 把==全部 fd== 拷进内核 | 把全部 fd 拷进内核 | 不用重复传，{epoll_ctl} 时登记一次 |
| 内核怎么找就绪的 | 遍历全部 | 遍历全部 | 网卡来数据时**回调**，直接挂到就绪链表 |
| 返回后 | 应用再遍历一遍 | 应用再遍历一遍 | 只拿到就绪的 |
| 复杂度 | O(n) | O(n) | 与就绪数量成正比 |

epoll 的三个调用分工明确：

~~~c
int ep = epoll_create1(0);                       // 建一个 epoll 实例
epoll_ctl(ep, EPOLL_CTL_ADD, fd, &ev);           // 登记：插入红黑树，并注册回调
int n = epoll_wait(ep, events, MAX, timeout);    // 等：把就绪链表里的事件拷贝给用户
for (int i = 0; i < n; i++) handle(events[i]);
~~~

:::warn 两个流传很广的错误说法
**「epoll 用 mmap 让内核和用户共享内存，所以快」**：错。源码里 {epoll_wait} 是用 {__put_user} 把事件拷贝到用户空间的。它快是因为==不用每次传全量 fd、不用全量扫描==，拷贝的只是少量就绪事件。

**「epoll 在任何情况下都比 select 快」**：错。连接很少而且都很活跃时，select 反而省去了维护红黑树和回调的开销。epoll 的优势在==大量连接、少量活跃==。
:::

## 水平触发和边缘触发

缓冲区来了 5 KB，应用每次只读 2 KB。看两种模式下后续会不会再通知。

@demo lt-et

- **LT（默认）**：只要还有数据没读完，每次 {epoll_wait} 都会返回它。不容易出错。
- **ET**：只在「从无到有」或又来了新数据时通知一次。必须把 fd 设为非阻塞，并==一直读到返回 EAGAIN==，否则剩下的数据就被遗忘了。好处是减少重复唤醒。
- 为什么 ET 必须非阻塞？因为要循环读到没有数据为止，最后那一次如果是阻塞的，线程就卡死在那里了。

Redis 用 LT，Nginx 用 ET，Netty 的 epoll 传输默认也用 ET。

## Reactor：把多路复用变成架构

多路复用只解决了「怎么等」。等到以后谁来读、谁来算、谁来写，就是 Reactor 模式要安排的事。三种结构对比：

@demo reactor

:::deep 惊群是什么
多个进程或线程同时等待同一个监听 fd，来了一个连接却把所有人都叫醒，最后只有一个抢到，其余白跑一趟。Linux 早已修复 {accept} 的惊群；epoll 场景则用 {EPOLLEXCLUSIVE}（4.5 起），或 {SO_REUSEPORT}（3.9 起）让每个进程有自己独立的监听队列，由内核分配连接。
:::

## 零拷贝：把文件发到网卡要搬几次

下载服务、消息队列都在做同一件事：从磁盘读文件，原样发到网络。最朴素的写法要拷贝 4 次。

@demo zerocopy

- **Kafka** 消费时用 {sendfile}，这是它吞吐高的重要原因之一。
- **RocketMQ** 选择 {mmap}，因为需要在用户态处理小块消息，而且要支持随机读写。
- 限制：{sendfile} 时应用看不到数据内容，所以==需要压缩或加密时就用不上==。启用 TLS 后，除非用内核 TLS（kTLS），否则数据必须回到用户态加密。
`,
    myths: [
      { s: 'I/O 多路复用（epoll）是异步 I/O。', v: false, w: '它是同步 I/O。epoll 只告诉你「可以读了」，数据仍要你自己调用 read 从内核拷贝出来，这个过程线程是阻塞的。' },
      { s: '用了 epoll，单次读写会比阻塞 I/O 更快。', v: false, w: '单条连接上反而多一次系统调用，延迟略高。它的价值是用很少的线程支撑大量连接，提高的是**并发能力**，不是单次速度。' },
      { s: '非阻塞 I/O 中，数据从内核拷贝到用户空间时线程也不会阻塞。', v: false, w: '非阻塞只影响「等数据」阶段。数据就绪后，read 仍要同步地把数据拷贝完才返回，只是这段时间通常很短。' },
    ],
    qa: [
      { lv: 3, q: 'select、poll、epoll 有什么区别？', a: '- **select**：位图存 fd，上限 1024；每次调用要把全部 fd 从用户态拷到内核态，内核线性扫描，返回后应用再扫描一遍\n- **poll**：用数组代替位图，没有数量上限，其他同 select\n- **epoll**：fd 通过 epoll_ctl 登记一次，存在红黑树里；数据到达时由回调加入就绪链表；epoll_wait 只返回就绪的 fd', f: [
        { q: 'epoll 为什么用红黑树来存 fd，而不用哈希表？', a: '需要支持频繁的增删查，红黑树稳定在 O(log n)，内存按需增长。哈希表虽然平均 O(1)，但连接数变化大时要扩容和搬迁，会产生抖动，还要预留空间。' },
        { q: '数据到达网卡之后，epoll 是怎么知道的？', a: '网卡用 DMA 把数据写入内存并触发中断，内核协议栈处理后放进对应 socket 的接收队列，然后唤醒该 socket 等待队列上的回调函数 {ep_poll_callback}，它把对应的节点加入 epoll 的就绪链表，并唤醒阻塞在 epoll_wait 上的线程。' },
        { q: '为什么 Redis、Nginx 用 epoll，而很多数据库连接还是一个线程一条连接？', a: '数据库连接数量少（几百），每条都在执行较重的查询，时间花在 CPU 和磁盘上，不在等网络。线程模型简单直接。连接数成千上万时才需要多路复用，或者在前面加连接池代理。' },
      ] },
      { lv: 3, q: '阻塞、非阻塞、同步、异步怎么区分？', a: '一次 I/O 分两步：等待数据就绪、把数据从内核拷贝到用户空间。\n\n- 阻塞 / 非阻塞：第一步没就绪时，调用是挂起等待还是立即返回\n- 同步 / 异步：第二步由应用线程自己完成是同步；由内核完成后再通知应用是异步\n\n所以多路复用是同步的，io_uring、Windows IOCP 是异步的。', f: [
        { q: '为什么 Linux 上很少用异步 I/O？', a: '早期的 POSIX AIO 是用户态线程模拟的，内核 libaio 只对直接 I/O 有效，都不好用，而 epoll 已经足够。5.1 内核引入的 **io_uring** 用两个共享的环形队列提交请求和收取结果，可以批量提交，大大减少系统调用，正逐步普及，不过因为出过安全漏洞，有些环境会禁用它。' },
      ] },
      { lv: 2, q: 'epoll 的水平触发和边缘触发有什么区别？', a: 'LT：只要缓冲区还有数据就会持续通知，编程简单，默认模式。ET：只在状态变化时通知一次，必须用非阻塞 fd，并循环读写到 EAGAIN。ET 减少了 epoll_wait 的重复返回，但容易漏读。', f: [
        { q: 'ET 模式下监听 fd 要注意什么？', a: '多个连接同时到达时可能只通知一次，accept 也必须循环到返回 EAGAIN，否则剩下的连接会一直躺在全连接队列里。' },
        { q: '用 LT 监听可写事件有什么坑？', a: '发送缓冲区大部分时间都是可写的，LT 会不停地通知，CPU 空转 100%。所以只在 write 返回 EAGAIN、确实写不下时才注册可写事件，写完立刻取消。' },
      ] },
      { lv: 2, q: 'Reactor 模型有哪几种？', a: '- **单 Reactor 单线程**：一个线程负责全部，简单无锁，但任何一个慢操作都会卡住所有人。Redis 命令执行就是这样\n- **单 Reactor 多线程**：主线程负责 I/O，业务丢给线程池，I/O 本身可能成为瓶颈\n- **主从 Reactor 多线程**：主 Reactor 只管接受连接，分给多个从 Reactor 负责读写。Netty 采用', f: [
        { q: 'Netty 的 EventLoop 里能不能执行数据库查询？', a: '不能。一个 EventLoop 负责很多条连接，阻塞几十毫秒，这些连接全都没响应。耗时操作要提交到单独的业务线程池。' },
        { q: 'Reactor 和 Proactor 有什么区别？', a: 'Reactor 基于同步 I/O，通知的是「可以读了」，由应用自己读；Proactor 基于异步 I/O，通知的是「已经读好了」，数据直接就在你给的缓冲区里。' },
      ] },
      { lv: 2, q: '什么是零拷贝？', a: '指减少或消除 CPU 参与的数据拷贝以及用户态、内核态切换。传统 read + write 需要 4 次拷贝（2 次 DMA、2 次 CPU）、4 次切换。{mmap} 省去一次 CPU 拷贝；{sendfile} 数据不经过用户态，只要 2 次切换；配合支持 SG-DMA 的网卡，CPU 拷贝降到 0 次。' },
    ],
    refs: [['man 7 epoll', 'https://man7.org/linux/man-pages/man7/epoll.7.html'], ['The C10K problem', 'http://www.kegel.com/c10k.html'], ['Linux 源码 fs/eventpoll.c', 'https://github.com/torvalds/linux/blob/master/fs/eventpoll.c'], ['Efficient data transfer through zero copy（IBM）', 'https://developer.ibm.com/articles/j-zerocopy/']],
  });

  /* ---------- 五种模型 ---------- */
  CS.demo('io5', {
    title: '一次读取，五种等法', size: o => [920, { bio: 368, nio: 398, mux: 414, sig: 406, aio: 358 }[o.m]],
    options: [{ key: 'm', label: '模型', choices: [['bio', '阻塞'], ['nio', '非阻塞'], ['mux', '多路复用'], ['sig', '信号驱动'], ['aio', '异步']] }],
    intro: '应用线程要从一条网络连接里读数据，数据还没到。',
    setup(s) { s.d.q = s.seq([{ id: 'a', x: 210, label: '应用线程', side: -1, tone: 'blue', w: 100 }, { id: 'k', x: 560, label: '内核', side: 1, tone: 'purple', w: 80 }, { id: 'n', x: 830, label: '网卡', side: 1, tone: 'gray', w: 70 }], { slope: 10, gap: 20 }); s.d.q.state('a', '运行', 'green'); },
    steps: o => {
      const data = async (s) => { const q = s.d.q; await q.msg('n', 'k', '数据到达', { tone: 'orange', pk: '数据' }); };
      const copy = async (s) => { const q = s.d.q; q.state('k', '拷贝到用户空间', 'yellow'); await q.adv(40, 500); };
      return {
        bio: [
          { t: '调用 read，线程被挂起', d: '内核没有数据，就把线程放进等待队列，让出 CPU。线程什么也做不了，但==不消耗 CPU==。', async run(s) { const q = s.d.q; await q.adv(24); await q.msg('a', 'k', 'read()', { tone: 'blue' }); q.state('a', '阻塞', 'red'); q.state('k', '等数据', 'gray'); await q.adv(60, 700); } },
          { t: '数据到达，内核拷贝', d: '拷贝期间线程仍然阻塞。', async run(s) { await data(s); await copy(s); } },
          { t: 'read 返回', d: '==两个阶段都在等==。写法最简单，但一条连接占一个线程，每个线程默认要 1 MB 左右的栈（虚拟内存），再加上切换开销，几千条连接就吃力了。', async run(s) { const q = s.d.q; await q.msg('k', 'a', '返回数据', { tone: 'orange' }); q.state('a', '运行', 'green'); q.state('k', '空闲', 'gray'); await q.adv(40); } },
        ],
        nio: [
          { t: '没数据就立刻返回 EAGAIN', d: '把 fd 设成 {O_NONBLOCK} 后，read 不会挂起线程。', async run(s) { const q = s.d.q; await q.adv(20); await q.msg('a', 'k', 'read()', { tone: 'blue', gap: 4 }); await q.msg('k', 'a', 'EAGAIN', { tone: 'red' }); } },
          { t: '自己不停地问', d: '线程没被挂起，可以先干点别的再来问。但==每问一次就是一次系统调用==，轮询大量连接时 CPU 都浪费在了空转上。', async run(s) { const q = s.d.q; q.state('a', '轮询', 'yellow'); for (let i = 0; i < 2; i++) { await q.msg('a', 'k', 'read()', { tone: 'blue', gap: 4, ms: 500 }); await q.msg('k', 'a', 'EAGAIN', { tone: 'red', ms: 500, gap: 14 }); } await data(s); } },
          { t: '数据到了，再问一次就读到', d: '注意拷贝这一段==仍然是阻塞的==，所以它依然是同步 I/O。', async run(s) { const q = s.d.q; await q.msg('a', 'k', 'read()', { tone: 'blue', gap: 4 }); q.state('a', '阻塞', 'red'); await copy(s); await q.msg('k', 'a', '返回数据', { tone: 'orange' }); q.state('a', '运行', 'green'); await q.adv(30); } },
        ],
        mux: [
          { t: '把一批连接交给 epoll，一起等', d: '线程确实阻塞了，但它==同时在等成千上万条连接==，任何一条有数据就会醒来。这就是「复用」的含义：复用的是线程。', async run(s) { const q = s.d.q; await q.adv(24); await q.msg('a', 'k', 'epoll_wait()', { sub: 'fd 3, 4, 5 … 10000', tone: 'blue' }); q.state('a', '阻塞', 'red'); q.state('k', '等任意一条', 'gray'); await q.adv(56, 700); } },
          { t: 'fd 5 有数据了', d: '内核返回就绪的连接列表，不包含数据本身。', async run(s) { const q = s.d.q; await data(s); await q.msg('k', 'a', 'fd 5 可读', { tone: 'orange' }); q.state('a', '运行', 'green'); await q.adv(16); } },
          { t: '再调用 read 把数据读出来', d: '一共==两次系统调用==，单看一条连接比阻塞 I/O 还慢一点。优势只在连接很多时才体现出来。拷贝阶段线程仍要等，所以是同步 I/O。', async run(s) { const q = s.d.q; await q.msg('a', 'k', 'read(5)', { tone: 'blue', gap: 4 }); q.state('a', '阻塞', 'red'); await copy(s); await q.msg('k', 'a', '返回数据', { tone: 'orange' }); q.state('a', '运行', 'green'); await q.adv(30); } },
        ],
        sig: [
          { t: '注册信号处理函数，立即返回', d: '告诉内核：有数据了给我发 SIGIO。', async run(s) { const q = s.d.q; await q.adv(24); await q.msg('a', 'k', 'sigaction(SIGIO)', { tone: 'blue', gap: 4 }); await q.msg('k', 'a', '已注册', { tone: 'gray' }); q.state('k', '等数据', 'gray'); await q.adv(50, 600); } },
          { t: '数据到达，内核发信号', d: '等待期间线程可以做别的事。', async run(s) { const q = s.d.q; await data(s); await q.msg('k', 'a', 'SIGIO', { tone: 'orange' }); } },
          { t: '收到信号后自己 read', d: '拷贝仍然要自己做。TCP 的很多事件都会触发同一个信号，分不清原因，信号还可能丢失合并，所以==实际几乎没人用==。', async run(s) { const q = s.d.q; await q.msg('a', 'k', 'read()', { tone: 'blue', gap: 4 }); q.state('a', '阻塞', 'red'); await copy(s); await q.msg('k', 'a', '返回数据', { tone: 'orange' }); q.state('a', '运行', 'green'); await q.adv(30); } },
        ],
        aio: [
          { t: '提交请求，连缓冲区地址一起给内核', d: '告诉内核：读好了直接放到这块内存里，然后通知我。调用立刻返回。', async run(s) { const q = s.d.q; await q.adv(24); await q.msg('a', 'k', '提交读请求', { sub: 'io_uring', tone: 'blue' }); q.state('k', '等数据', 'gray'); await q.adv(60, 700); } },
          { t: '等待和拷贝，全由内核完成', d: '应用线程一直是绿色的，==两个阶段都没有阻塞==。这才是真正的异步。', async run(s) { await data(s); await copy(s); } },
          { t: '通知：数据已经在你手里了', d: '对比多路复用：那边通知的是「可以来取了」，这边通知的是「==已经送到家了==」。io_uring 用共享的环形队列提交和收割，高负载时甚至可以完全不发起系统调用。', async run(s) { const q = s.d.q; await q.msg('k', 'a', '完成通知', { tone: 'green' }); q.state('k', '空闲', 'gray'); await q.adv(30); } },
        ],
      }[o.m];
    },
  });

  /* ---------- select 与 epoll 的扫描量 ---------- */
  CS.demo('epoll-scan', {
    type: 'sim', title: '谁有数据？select 挨个问，epoll 等通知', size: [920, 400],
    stats: [{ key: 'chk', label: '累计检查次数', tone: 'red' }, { key: 'ev', label: '处理的事件', tone: 'green' }, { key: 'eff', label: '平均每个事件检查几次' }, { key: 'wt', label: '事件平均等待', tone: 'blue' }],
    controls: [{ type: 'seg', key: 'm', label: '方式', choices: [['sel', 'select / poll'], ['ep', 'epoll']], reset: true }, { type: 'range', key: 'n', label: '连接数', min: 20, max: 300, step: 20, value: 160, reset: true }, { type: 'range', key: 'a', label: '每秒活跃的连接', min: 1, max: 40, value: 5 }],
    intro: '黄色圆点表示这条连接刚收到数据，正等着被处理。',
    init(s, v) {
      const d = (s.d = { t: 0, acc: 0, chk: 0, ev: 0, wt: [], p: 0, ph: 0, rest: 0, st: Array(v.n).fill(0), rdy: [] });
      const per = 25; d.c = [];
      s.text(24, 26, '所有连接', { size: 14.5, weight: 700, anchor: 'start' });
      const g = s.group(0, 0); for (let i = 0; i < v.n; i++) { const c = CS.S('circle', { cx: 36 + (i % per) * 22.5, cy: 56 + Math.floor(i / per) * 25, r: 8, style: 'fill:var(--panel);stroke:var(--gray-e);stroke-width:1.5' }, g.el); d.c.push(c); }
      s.panel(630, 14, 270, 344, v.m === 'sel' ? '应用线程' : '就绪链表 → 应用线程'); s.n.h = s.text(765, 60, '', { size: 15, weight: 700 }); s.n.h2 = s.text(765, 88, '', { size: 13, cls: 'mut' });
      d.bx = Array.from({ length: 24 }, (_, i) => s.box(660 + (i % 6) * 42, 134 + Math.floor(i / 6) * 38, 36, 28, { label: '', r: 5, size: 12.5, mono: true, tone: 'yellow' }).set({ o: 0 }));
      d.paint = (i, f) => { d.c[i].style.fill = f || (d.st[i] ? 'var(--yellow-e)' : 'var(--panel)'); };
    },
    tick(s, dt, v, api) {
      const d = s.d; d.t += dt; d.acc += dt * v.a;
      while (d.acc >= 1) { d.acc--; const i = Math.floor(Math.random() * v.n); if (!d.st[i]) { d.st[i] = d.t; d.paint(i); if (v.m === 'ep') d.rdy.push(i); } }
      const done = i => { d.ev++; d.wt.push(d.t - d.st[i]); if (d.wt.length > 60) d.wt.shift(); d.st[i] = 0; d.paint(i, 'var(--green-e)'); setTimeout(() => !d.st[i] && d.c[i] && d.paint(i), 260); };
      if (v.m === 'sel') {
        if (d.rest > 0) d.rest -= dt;
        else {
          let k = Math.max(1, Math.round(dt * 110)); // 每秒能检查约 110 个（慢动作）
          while (k-- > 0) {
            const i = d.p; if (d.lastP != null && !d.st[d.lastP]) d.paint(d.lastP); d.chk++;
            if (d.ph === 0) { d.paint(i, 'var(--blue-e)'); d.lastP = i; if (d.st[i]) d.found = (d.found || 0) + 1; } else { d.paint(i, d.st[i] ? null : 'var(--purple-e)'); d.lastP = i; if (d.st[i]) done(i); }
            if (++d.p >= v.n) { d.p = 0; if (d.ph === 0 && !d.found) { /* 没人就绪，继续睡 */ } else d.ph = 1 - d.ph; if (d.ph === 0) { d.found = 0; } d.rest = 0.12; d.paint(d.lastP); break; }
          }
        }
        s.n.h.label(d.ph === 0 ? '① 内核扫描全部连接' : '② 应用再扫描一遍').tone(d.ph === 0 ? 'blue' : 'purple'); s.n.h2.label(d.p + ' / ' + v.n + (d.ph === 0 ? '（事先还要拷贝 ' + v.n + ' 个 fd）' : '，遇到就绪的就处理'));
      } else {
        d.k = (d.k || 0) + dt; if (d.k > 0.12 && d.rdy.length) { d.k = 0; const i = d.rdy.shift(); d.chk++; done(i); }
        s.n.h.label(d.rdy.length ? '直接取就绪的处理' : '没有事件，阻塞睡眠').tone(d.rdy.length ? 'green' : 'gray'); s.n.h2.label('就绪 ' + d.rdy.length + ' 个');
        d.bx.forEach((b, i) => { const r = d.rdy[i]; b.set({ o: r == null ? 0 : 1 }); if (r != null) b.label(String(r)); });
      }
      api.stat('chk', d.chk); api.stat('ev', d.ev); api.stat('eff', d.ev ? (d.chk / d.ev).toFixed(1) : '–'); api.stat('wt', d.wt.length ? (d.wt.reduce((a, b) => a + b, 0) / d.wt.length).toFixed(2) + ' 秒' : '–');
      const m = v.m === 'sel' ? (v.a >= 30 && v.n <= 60 ? '连接少又很活跃时，几乎每次检查都不落空，select 一点也不差。' : '每轮都要把全部连接扫两遍，绝大多数是空的。==连接越多，每个事件分摊的检查次数越多==，等待也越久。') : '有数据的连接由回调直接挂进就绪链表，==总连接数再多也不影响==。检查次数永远等于事件数。';
      if (m !== d.m) { d.m = m; api.log(m); }
    },
  });

  /* ---------- LT / ET ---------- */
  CS.demo('lt-et', {
    title: '来了 5 KB，每次只读 2 KB', size: [920, 400],
    options: [{ key: 'm', label: '模式', choices: [['lt', 'LT 水平触发'], ['bad', 'ET，只读一次'], ['ok', 'ET，读到 EAGAIN']] }],
    intro: 'socket 接收缓冲区里有 5 KB 数据，每个格子是 1 KB。',
    setup(s, o) {
      s.panel(40, 40, 330, 150, 'socket 接收缓冲区'); s.d.b = s.cells(66, 92, ['1', '2', '3', '4', '5'], { w: 48, h: 48, gap: 8, tone: 'blue', size: 16 });
      s.n.ep = s.host(560, 116, 'gear', { label: 'epoll', tone: 'purple', k: 1.4 }); s.n.a = s.host(810, 116, 'thread', { label: '应用线程', tone: 'orange', k: 1.4 });
      s.link(s.n.ep, s.n.a); s.d.r = 0; s.d.y = 250; s.log = async (t, tone) => { const n = s.text(66, s.d.y, t, { size: 14.5, anchor: 'start', tone }); s.d.y += 27; if (!s.instant) { n.set({ o: 0 }); await n.show(200); } };
      s.notify = () => s.fly(s.n.ep, s.n.a, { label: '可读', tone: 'purple', ms: 600 });
      s.read = async n => { const r0 = s.d.r, k = s.d.b.slice(r0, r0 + n); s.d.r += k.length; await Promise.all(k.map((c, i) => c.to({ x: 726 + (r0 + i) * 42, y: 206, k: 0.7 }, 600))); await Promise.all(k.map(c => c.dim(0.25, 200))); };
    },
    steps: o => {
      const first = { t: '数据到达，epoll 通知一次', d: '两种模式的第一次通知没有区别。', async run(s) { s.d.b.forEach(c => !s.instant && c.pop(260)); await s.wait(300); await s.notify(); await s.log('epoll_wait 返回：可读'); await s.read(2); await s.log('read 了 2 KB，还剩 3 KB'); } };
      if (o.m === 'lt') return [first,
        { t: '还有数据？再通知', d: '**水平触发**：看的是「缓冲区现在是不是有数据」这个==状态==。只要不空，每次 {epoll_wait} 都返回它。', async run(s) { await s.notify(); await s.log('epoll_wait 再次返回：可读', 'purple'); await s.read(2); await s.log('read 了 2 KB，还剩 1 KB'); } },
        { t: '直到读完', d: '编程简单，不会漏数据。代价是多几次 {epoll_wait} 返回。', async run(s) { await s.notify(); await s.log('epoll_wait 第三次返回：可读', 'purple'); await s.read(1); await s.log('读完，不再通知', 'green'); } }];
      if (o.m === 'bad') return [first,
        { t: '再次 epoll_wait：没有任何动静', d: '**边缘触发**：看的是「有没有发生==变化==」。缓冲区从空变成有数据，已经通知过了。没有新数据到来，就不会再说第二次。', async run(s) { if (!s.instant) await s.n.ep.pulse(2, 1.1); await s.log('epoll_wait 阻塞……', 'red'); } },
        { t: '剩下的 3 KB 被遗忘在缓冲区', d: '应用在等通知，对方在等响应，==双方都觉得该对方说话了，连接假死==。直到对方再发新数据，才会顺带读到。这是 ET 最经典的 bug。', async run(s) { s.d.b.slice(2).forEach(c => c.tone('red')); if (!s.instant) await Promise.all(s.d.b.slice(2).map(c => c.shake())); await s.log('3 KB 数据滞留，请求永远得不到处理', 'red'); } }];
      return [{ ...first, t: '数据到达，epoll 只通知这一次', d: '所以应用要趁这一次机会全部读完。' },
        { t: '不返回 epoll_wait，继续循环读', d: '在同一次通知里反复 read。', async run(s) { await s.read(2); await s.log('read 了 2 KB，还剩 1 KB'); await s.read(1); await s.log('read 了 1 KB，还剩 0'); } },
        { t: '一直读到 EAGAIN 才算完', d: '最后这一次 read 没有数据。fd 是**非阻塞**的，所以立刻返回 EAGAIN；==如果是阻塞的，线程就会卡死在这里==，其他连接全部没人管。', async run(s) { await s.log('read 返回 EAGAIN，说明已经读空', 'green'); s.check(870, 80); } }];
    },
  });

  /* ---------- Reactor ---------- */
  CS.demo('reactor', {
    title: '三种 Reactor 结构', size: [920, 430],
    options: [{ key: 'm', label: '结构', choices: [['one', '单线程'], ['pool', '单 Reactor + 线程池'], ['multi', '主从 Reactor']] }],
    intro: '三个客户端同时发来请求。',
    setup(s, o) {
      s.n.c = [0, 1, 2].map(i => s.host(70, 90 + i * 120, 'laptop', { label: '客户端 ' + 'ABC'[i], tone: 'blue', k: 1 }));
      if (o.m === 'one') { s.panel(300, 50, 560, 320, '一个线程'); s.n.r = s.host(400, 210, 'gear', { label: 'Reactor', sub: 'epoll_wait', tone: 'purple', k: 1.3 }); s.n.h = ['accept', 'read → 执行 → write', 'read → 执行 → write'].map((t, i) => s.box(690, 110 + i * 100, 220, 48, { label: t, tone: 'orange', size: 14.5 })); s.n.h.forEach(h => s.link(s.n.r, h)); }
      if (o.m === 'pool') { s.n.r = s.host(360, 210, 'gear', { label: 'Reactor 线程', sub: '负责全部读写', tone: 'purple', k: 1.3 }); s.panel(560, 50, 320, 320, '业务线程池'); s.n.h = [0, 1, 2].map(i => s.box(720, 118 + i * 96, 230, 48, { label: '工作线程 ' + (i + 1), sub: '解码、计算、查库', tone: 'orange', size: 14.5, subMono: false })); s.n.h.forEach(h => s.link(s.n.r, h)); }
      if (o.m === 'multi') { s.n.r = s.host(270, 210, 'gear', { label: '主 Reactor', sub: '只 accept', tone: 'purple', k: 1.3 }); s.n.sub = [0, 1].map(i => s.host(480, 130 + i * 160, 'gear', { label: '从 Reactor ' + (i + 1), sub: '负责读写', tone: 'green', k: 1.15 })); s.panel(640, 50, 250, 320, '业务线程池'); s.n.h = [0, 1, 2].map(i => s.box(765, 118 + i * 96, 200, 46, { label: '工作线程 ' + (i + 1), tone: 'orange', size: 14.5 })); s.n.sub.forEach(x => s.link(s.n.r, x)); s.n.sub.forEach(x => s.n.h.forEach(h => s.link(x, h, { dash: true, lw: 1.2 }))); }
      s.n.c.forEach(c => s.link(c, s.n.r, { dash: true }));
    },
    steps: o => ({
      one: [
        { t: '同一个线程负责接连接、读、算、写', d: '一个 {epoll_wait} 循环，来什么事件就调用对应的处理函数，处理完再回来等。==没有锁、没有线程切换==。', async run(s) { for (let i = 0; i < 3; i++) await s.fly(s.n.c[i], s.n.r, { label: '连接', tone: 'blue', ms: 400 }); await s.fly(s.n.r, s.n.h[0], { label: 'accept', tone: 'purple', ms: 450 }); } },
        { t: '请求被逐个处理', d: 'A 处理完，才轮到 B。只要每个都很快（微秒级），一个线程就能撑起 10 万 QPS。', async run(s) { for (let i = 0; i < 2; i++) { await s.fly(s.n.c[i], s.n.r, { label: '请求 ' + 'AB'[i], tone: 'blue', ms: 450 }); await s.fly(s.n.r, s.n.h[1 + i], { label: '请求 ' + 'AB'[i], tone: 'purple', ms: 400 }); await s.fly(s.n.r, s.n.c[i], { label: '响应', tone: 'orange', ms: 450 }); } } },
        { t: '致命弱点：谁慢谁堵', d: '如果 A 执行了 {KEYS *}，耗时 2 秒，B 和 C 就要陪着等 2 秒。所以==Redis 严禁慢命令==。它适合纯内存、每个操作都极快的场景。', async run(s) { s.n.h[1].tone('red'); s.n.h[1].label('KEYS *  执行中…'); await s.fly(s.n.c[1], s.n.r, { label: '请求 B', tone: 'red', ms: 500, keep: true }); s.text(400, 330, 'B、C 都在等', { size: 15, weight: 700, tone: 'red' }); if (!s.instant) await s.n.r.shake(); } },
      ],
      pool: [
        { t: 'Reactor 读出请求，交给线程池', d: 'I/O 和业务分离，慢业务只占住一个工作线程。', async run(s) { for (let i = 0; i < 3; i++) { s.fly(s.n.c[i], s.n.r, { label: '请求 ' + 'ABC'[i], tone: 'blue', ms: 600 }).then(() => s.fly(s.n.r, s.n.h[i], { label: '请求 ' + 'ABC'[i], tone: 'purple', ms: 500 })); await s.wait(200); } await s.wait(1100); } },
        { t: '多个核心并行计算', d: 'A 很慢也不影响 B 和 C。', async run(s) { s.n.h[0].tone('red'); for (const i of [1, 2]) { await s.fly(s.n.h[i], s.n.r, { label: '结果', tone: 'orange', ms: 450 }); await s.fly(s.n.r, s.n.c[i], { label: '响应', tone: 'orange', ms: 450 }); } } },
        { t: '瓶颈转移到了 Reactor', d: '所有连接的读写仍挤在一个线程上。连接数巨大或收发数据量很大时，==这个线程的 CPU 先被打满==。另外结果要跨线程交回，需要同步。', async run(s) { s.n.r.tone('red'); for (let i = 0; i < 3; i++) { s.fly(s.n.c[i], s.n.r, { label: '大量数据', tone: 'red', ms: 700 }); await s.wait(120); } await s.wait(700); } },
      ],
      multi: [
        { t: '主 Reactor 只负责接新连接', d: '接到后按轮询分给某个从 Reactor，之后就不再管它。', async run(s) { for (let i = 0; i < 3; i++) { await s.fly(s.n.c[i], s.n.r, { label: '连接', tone: 'blue', ms: 350 }); await s.fly(s.n.r, s.n.sub[i % 2], { label: 'ABC'[i], tone: 'purple', ms: 350 }); } } },
        { t: '每个从 Reactor 管一批连接的读写', d: '==一条连接从生到死都归同一个从 Reactor==，所以单条连接的处理天然有序，不用加锁。从 Reactor 的数量一般是 CPU 核数的 1 到 2 倍。', async run(s) { for (let i = 0; i < 3; i++) { s.fly(s.n.c[i], s.n.sub[i % 2], { label: '请求 ' + 'ABC'[i], tone: 'blue', ms: 800 }); await s.wait(160); } await s.wait(800); } },
        { t: '耗时业务再交给线程池', d: 'Netty 的 bossGroup 就是主 Reactor，workerGroup 是从 Reactor。Nginx 是多进程版本，每个 worker 进程自己 accept、自己处理；Redis 6 以后的多线程 I/O 也借鉴了这个思路，但==命令执行仍是单线程==。', async run(s) { for (let i = 0; i < 3; i++) { s.fly(s.n.sub[i % 2], s.n.h[i], { label: 'ABC'[i], tone: 'green', ms: 600 }).then(() => s.fly(s.n.sub[i % 2], s.n.c[i], { label: '响应', tone: 'orange', ms: 800 })); await s.wait(200); } await s.wait(1300); } },
      ],
    }[o.m]),
  });

  /* ---------- 零拷贝 ---------- */
  CS.demo('zerocopy', {
    title: '把磁盘上的文件发到网络', size: [920, 440],
    options: [{ key: 'm', label: '方式', choices: [['rw', 'read + write'], ['mmap', 'mmap + write'], ['sf', 'sendfile'], ['sg', 'sendfile + SG-DMA']] }],
    intro: '数据要从左边的磁盘走到右边的网卡。看 CPU 亲自搬了几次。',
    setup(s, o) {
      s.panel(30, 20, 860, 130, '用户空间', { tone: 'blue' }); s.panel(30, 164, 860, 130, '内核空间', { tone: 'purple' });
      s.n.u = s.box(460, 90, 210, 54, { label: '应用缓冲区', tone: 'blue', dash: o.m === 'mmap' }); if (o.m === 'mmap') s.n.u.label('映射到页缓存'); if (o.m === 'sf' || o.m === 'sg') s.n.u.set({ o: 0.25 });
      s.n.p = s.box(270, 236, 190, 54, { label: '页缓存', tone: 'purple' }); s.n.k = s.box(650, 236, 190, 54, { label: 'socket 缓冲区', tone: 'purple' });
      s.n.d = s.host(270, 352, 'disk', { label: '磁盘', tone: 'gray', k: 1.1 }); s.n.nic = s.host(650, 352, 'router', { label: '网卡', tone: 'gray', k: 1.1 });
      s.d.c = { dma: 0, cpu: 0, sw: 0 }; s.n.c1 = s.text(810, 330, 'DMA 拷贝 0', { size: 14.5, weight: 600, tone: 'green' }); s.n.c2 = s.text(810, 358, 'CPU 拷贝 0', { size: 14.5, weight: 600, tone: 'red' }); s.n.c3 = s.text(810, 386, '上下文切换 0', { size: 14.5, weight: 600, tone: 'orange' });
      s.cp = async (a, b, k) => { await s.fly(a, b, { label: k === 'dma' ? 'DMA' : 'CPU 拷贝', tone: k === 'dma' ? 'green' : 'red', ms: 900 }); s.d.c[k]++; s.n.c1.label('DMA 拷贝 ' + s.d.c.dma); s.n.c2.label('CPU 拷贝 ' + s.d.c.cpu); if (!s.instant) (k === 'dma' ? s.n.c1 : s.n.c2).pulse(1); };
      s.sw = async (n = 1) => { s.d.c.sw += n; s.n.c3.label('上下文切换 ' + s.d.c.sw); if (!s.instant) await s.n.c3.pulse(1); };
    },
    steps: o => ({
      rw: [
        { t: 'read：切到内核，DMA 把数据读进页缓存', d: 'DMA 控制器直接在磁盘和内存之间传数据，CPU 不参与。', async run(s) { await s.sw(); await s.cp(s.n.d, s.n.p, 'dma'); } },
        { t: 'CPU 把数据拷贝到应用缓冲区，切回用户态', d: 'read 返回。应用拿到了数据，==但它并没有修改任何内容==。', async run(s) { await s.cp(s.n.p, s.n.u, 'cpu'); await s.sw(); } },
        { t: 'write：又切到内核，CPU 再拷贝一次', d: '同样的数据，从用户空间又搬回内核空间。', async run(s) { await s.sw(); await s.cp(s.n.u, s.n.k, 'cpu'); } },
        { t: 'DMA 发到网卡，切回用户态', d: '合计 **4 次拷贝（2 次 CPU）、4 次上下文切换**。中间那一趟用户空间之旅完全是多余的。', async run(s) { await s.cp(s.n.k, s.n.nic, 'dma'); await s.sw(); } },
      ],
      mmap: [
        { t: 'mmap：把页缓存映射进应用的地址空间', d: '应用和内核看到的是==同一块物理内存==，不需要拷贝就能读。真正的磁盘读取发生在第一次访问触发缺页时。', async run(s) { await s.sw(2); await s.cp(s.n.d, s.n.p, 'dma'); await s.arrow(s.n.p, s.n.u, { tone: 'blue', dash: true, label: '映射', lx: -26 }); } },
        { t: 'write：CPU 从页缓存拷到 socket 缓冲区', d: '省掉了一次 CPU 拷贝。', async run(s) { await s.sw(); await s.cp(s.n.p, s.n.k, 'cpu'); } },
        { t: 'DMA 发到网卡', d: '合计 **3 次拷贝（1 次 CPU）、4 次切换**。优点是应用能访问数据内容；缺点是有缺页开销，文件被截断时访问会收到 SIGBUS。', async run(s) { await s.cp(s.n.k, s.n.nic, 'dma'); await s.sw(); } },
      ],
      sf: [
        { t: 'sendfile：一次系统调用搞定', d: '参数是两个文件描述符：从这个文件，发到那个 socket。数据==完全不经过用户空间==。', async run(s) { await s.sw(); await s.cp(s.n.d, s.n.p, 'dma'); } },
        { t: '内核内部拷贝一次', d: '早期实现（Linux 2.1）里，仍要由 CPU 从页缓存拷到 socket 缓冲区。', async run(s) { await s.cp(s.n.p, s.n.k, 'cpu'); } },
        { t: 'DMA 发到网卡', d: '合计 **3 次拷贝（1 次 CPU）、2 次切换**。', async run(s) { await s.cp(s.n.k, s.n.nic, 'dma'); await s.sw(); } },
      ],
      sg: [
        { t: 'sendfile：DMA 读进页缓存', d: '和前面一样。', async run(s) { await s.sw(); await s.cp(s.n.d, s.n.p, 'dma'); } },
        { t: '只把「在哪、多长」写进 socket 缓冲区', d: '不拷贝数据本身，只拷贝几十字节的**描述符**（Linux 2.4 起）。', async run(s) { await s.fly(s.n.p, s.n.k, { label: '地址 + 长度', tone: 'gray', ms: 800 }); } },
        { t: '网卡直接去页缓存里取数据', d: '需要网卡支持 **SG-DMA**（分散收集）。合计 **2 次拷贝，CPU 拷贝 0 次，2 次切换**。这就是真正意义上的零拷贝，CPU 可以腾出来做别的事。', async run(s) { await s.cp(s.n.p, s.n.nic, 'dma'); await s.sw(); s.check(810, 300); } },
      ],
    }[o.m]),
  });
})();
