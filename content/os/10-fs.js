(() => {
  const CS = window.CS, { el } = CS;
  const dash = (n, on) => (n.rect.classList.toggle('dash', on), n);

  CS.chapter({
    id: 'os-fs', line: 'O', no: 10, freq: 3,
    name: '文件系统：名字、档案、内容是三样东西', short: '文件系统', en: 'File System', kw: 'inode 目录项 dentry 硬链接 软链接 符号链接 文件描述符 打开文件表 偏移量 O_APPEND ext4 xfs extent 区段 间接块 日志文件系统 journal ordered fsck VFS 虚拟文件系统 df du lsof 删除文件空间没释放 inode 用完 atime mtime ctime',
    sum: '名字存在目录里，档案存在 inode 里，内容存在数据块里。分清这三样，链接、删除、改名全都通了。',
    lead: '我们说的「一个文件」，在磁盘上其实是分开放的三样东西：==名字、档案、内容==。想通这一点，硬链接、软链接、删了文件却不释放空间，就都不用死记了。',
    tldr: [
      '**inode** 是文件的档案：类型、权限、大小、时间、数据块在哪。==唯独没有文件名==。',
      '目录也是一种文件，内容是一张「名字 → inode 号」的对照表。',
      '**硬链接**是给同一个 inode 再起一个名字；**软链接**是一个新文件，内容是另一个路径。',
      '{rm} 删掉的是名字。链接数归零，==并且没有进程还打开着==，空间才会释放。',
      '打开之后有三层：文件描述符 → 打开的文件（偏移量在这层）→ inode。',
      'ext4 用**区段**记录连续的数据块，一条最多管 128 MB，比一块一个指针省得多。',
      '**日志**：先把要改的元数据写进日志区，再改正式位置。断电后重放日志，不用全盘检查。',
      '默认的 ordered 模式==只给元数据记日志==，保证结构不乱，不保证你刚写的内容还在。',
    ],
    body: String.raw`
## 名字、档案、内容，分开存

| | 存什么 | 放在哪 |
|---|---|---|
| 目录项 | 文件名，和它对应的 inode 号 | 上级目录的数据块里 |
| inode | 类型、权限、主人、大小、时间、链接数、数据块的位置 | 磁盘上专门的 inode 表，ext4 默认每个 256 字节 |
| 数据块 | 真正的内容 | 数据区，通常 4 KB 一块 |

目录自己也是文件，只不过内容是一张对照表。所以打开一个路径，要==一级一级地查==：

@demo os-path

:::tip 三个时间别搞混
{atime} 是上次读取的时间，{mtime} 是上次改**内容**的时间，{ctime} 是上次改**档案**的时间（改权限、改主人、链接数变化、内容变化都算），==它不是创建时间==。另外，atime 默认不会每次读都更新，否则光是读文件也会不停地引发写盘。
:::

## 硬链接和软链接

亲手敲几条命令，看看目录和 inode 分别怎么变：

@demo os-link

| | 硬链接 | 软链接（符号链接） |
|---|---|---|
| 本质 | 同一个 inode 的另一个名字 | 独立的小文件，里面写着目标路径 |
| inode 号 | 相同 | 不同 |
| 删掉原来的名字 | 不受影响 | 悬空，打不开了 |
| 跨文件系统 | 不行，inode 号只在自己那块盘里有效 | 可以 |
| 指向目录 | 不允许 | 可以 |

:::case 删了 50 GB 日志，磁盘还是满的
服务还开着那个文件。{rm} 只去掉了名字，==inode 和数据要等它关闭才会释放==。这时 {du} 找不到它，{df} 却照样算着。用 {lsof +L1} 可以列出「链接数是 0、却还被打开着」的文件。不方便重启的话，直接把它清空：{: > /proc/进程号/fd/编号}。日志轮转之后要通知程序重新打开文件，也是这个原因。
:::

## 打开之后：三张表

{open} 返回的数字叫**文件描述符**，它只是一个下标。读写到哪里了，记在中间那一层，内核里叫「打开的文件描述」。

@demo os-fd

~~~bash 重定向的顺序不同，结果就不同
./app > out.log 2>&1     # 先让 1 指向文件，2 再跟着 1：两样都进文件
./app 2>&1 > out.log     # 2 先跟着 1（还是屏幕），1 才改到文件：报错仍在屏幕上
~~~

## 怎么找到几 TB 的内容

inode 只有巴掌大，却要能找到一个超大文件的每一块。老的 ext2、ext3 用多级指针，ext4 改用区段：

@demo os-offset

区段还有一个好处：内核一看就知道后面一大段是连着的，可以==一次读一长串==。这也是碎片多了会变慢的原因。

:::case 明明还有空间，却报 No space left on device
看一眼 {df -i}，多半是 inode 用光了。ext4 在格式化时就按空间大小定好了数量，默认每 16 KB 配一个。存了海量小文件的盘，==inode 会比空间先用完==，而且不能单独增加，只能删文件、扩容，或者重新格式化。XFS 是边用边分配 inode 的，不容易遇到。
:::

## 写到一半断电：为什么要有日志

往文件末尾加一块数据，磁盘上要改三个地方，它们==不可能在同一瞬间写完==。自己选一选，断电时写完了哪几处：

@demo os-crash

早年只能在开机后全盘扫描来修，叫 fsck，盘越大等得越久。**日志**的思路和数据库的 [redo log](#mysql-log) 一样：先把打算做的事完整记下来，再真的去做。

@demo os-journal

| ext4 的模式 | 日志里记什么 | 断电之后 |
|---|---|---|
| ordered（默认） | 只记元数据，但要求数据先落盘 | 结构一致，也不会读到垃圾内容 |
| writeback | 只记元数据，不管先后 | 结构一致，但文件里可能冒出旧的脏数据 |
| journal | 数据和元数据都记 | 最稳，数据要写两遍。==官方已宣布弃用== |

:::warn 日志保护的是文件系统，不是你的数据
它保证断电后**结构**不乱。刚写进去的内容如果还在内存的页缓存里，照样会丢。到底什么时候才算落盘，是[下一站](#os-io)的事。
:::

## VFS：一套接口，几十种文件系统

ext4、XFS、网络盘、{/proc}，底下的实现完全不同，程序却都用同样的 {open} 和 {read}。因为中间隔着一层**虚拟文件系统**，它规定了四种对象：超级块（整个文件系统的总信息）、inode、目录项、打开的文件。每种文件系统各交一套操作函数，内核按需调用，==相当于用 C 语言写的多态==。

:::key 一切皆文件，但不是都一样
管道、套接字、终端、设备、{/proc} 里的内核数据，都能用文件描述符读写。不过能力有差别：普通文件放不进 [epoll](#io-models)，会直接报错，因为它没有「等待就绪」这回事。
:::
`,
    myths: [
      { s: '文件名保存在 inode 里。', v: false, w: '文件名保存在**上级目录的内容**里，是一条「名字 → inode 号」的记录。正因为分开存，一个 inode 才能有好几个名字，改名也不用碰文件本身。' },
      { s: '在同一个文件系统里，用 mv 移动 100 GB 的文件，一瞬间就能完成。', v: true, w: '只是在旧目录里删一行、新目录里加一行，inode 和数据都不动。跨文件系统就不行了，mv 会退化成==先复制、再删除==，要很久，中途失败还会留下半个文件。' },
      { s: 'ctime 是文件的创建时间。', v: false, w: '它是 inode 上次**变化**的时间，改一下权限就会更新。创建时间是另一个字段，ext4 也有记录，用 {stat} 看 Birth 那一行。' },
      { s: '用了带日志的文件系统，突然断电就不会丢数据了。', v: false, w: '默认模式只保证元数据一致，也就是不会出现两个文件抢同一块这种混乱。还没从内存写到磁盘的内容照样丢，要靠 {fsync}。' },
    ],
    qa: [
      { lv: 3, q: 'inode 是什么？里面有什么？', a: 'inode 是文件的元数据，在一个文件系统里，每个文件对应一个编号唯一的 inode。\n\n- **有**：类型和权限、所有者、大小、几个时间、链接数、数据块的位置\n- **没有**：==文件名==。名字存在上级目录的内容里', f: [
        { q: '为什么不把文件名放进 inode？', a: '分开之后，一个文件可以有多个名字，这就是硬链接；改名、移动只需要改目录；而且目录里只有「名字和编号」，查找时不用把每个文件的档案都读一遍。' },
        { q: '打开 /home/a.txt，要读几次盘？', a: '完全没有缓存时：读根目录的内容、读 home 的 inode 和内容、读 a.txt 的 inode，一共 4 次，再读内容又是 1 次以上。实际上目录项和 inode 大多缓存在内存里，==热路径上一次都不用读==。' },
        { q: '磁盘还有空间，为什么创建不了文件？', a: '先用 {df -i} 看 inode 是不是用完了。ext4 在格式化时就定好了数量，海量小文件会先把它耗尽。如果 inode 也够，再看用户配额、目录权限，还有 ext4 默认给 root 预留的 5% 空间。' },
      ] },
      { lv: 3, q: '硬链接和软链接有什么区别？', a: '硬链接是同一个 inode 的又一个名字，和原名地位平等，删掉任何一个都不影响另一个；不能跨文件系统，也不能指向目录。\n\n软链接是独立的文件，有自己的 inode，内容是目标的**路径**；可以跨文件系统、可以指向目录，==目标没了它就悬空==。', f: [
        { q: '为什么不允许给目录建硬链接？', a: '目录树会变成带环的图：遍历可能永远走不完，「上一级目录」也不再唯一，而且链接数没法可靠地判断什么时候能回收。{.} 和 {..} 是文件系统自己维护的例外。软链接也能成环，但内核能认出它是链接，解析时==最多跟 40 次==，超过就报错。' },
        { q: 'rm 到底删除了什么？', a: '调用的是 unlink：从目录里去掉这个名字，inode 的链接数减 1。只有链接数变成 0、并且没有任何进程打开着它，内核才回收 inode 和数据块。' },
      ] },
      { lv: 3, q: '打开一个文件，内核做了什么？返回的文件描述符是什么？', a: '1. 逐级解析路径，每一级先查目录项缓存，没有再读盘，同时检查目录的执行权限\n2. 找到 inode，检查读写权限\n3. 新建一个「打开的文件」，记录偏移量和打开方式，指向 inode\n4. 在进程的描述符表里找==最小的空位==，指向它，把下标返回\n\n所以文件描述符只是进程私有的一个下标，换个进程就没有意义。', f: [
        { q: '同一个文件打开两次，偏移量是共享的吗？', a: '不共享。每次 {open} 都新建一个「打开的文件」，各记各的偏移量。相反，{dup} 复制的描述符、{fork} 之后父子的描述符，指向的是==同一个==「打开的文件」，偏移量共享。' },
        { q: '多个进程往同一个日志文件里写，会互相覆盖吗？', a: '如果各自打开、又没用追加模式，会。用 {O_APPEND} 打开后，每次写之前先移到末尾，==移动和写入是一个原子步骤==，就不会覆盖了。前提是一条日志用一次 {write} 写完，而且不是在 NFS 上。' },
        { q: '父进程打开文件后 fork，子进程关掉它，父进程还能用吗？', a: '能。「打开的文件」上有引用计数，子进程关闭只是减 1，父进程那份还在。反过来，如果忘了在子进程里关掉不需要的描述符，就会出现「明明关了，对方却收不到结束」的怪问题，[管道](#os-ipc)里最常见。' },
      ] },
      { lv: 2, q: '删了一个大文件，磁盘空间没有释放，怎么回事？', a: '还有进程打开着它。名字删掉了，链接数为 0，但引用还在，inode 和数据块都不会回收。\n\n用 {lsof +L1} 或者 {ls -l /proc/进程号/fd} 找带 deleted 字样的条目，重启那个进程，或者让它重新打开文件。', f: [
        { q: '不能重启服务，怎么马上把空间腾出来？', a: '往 {/proc/进程号/fd/编号} 里写空内容，把文件截断为 0。如果程序是用追加模式写的，之后会从头开始；如果不是，它会从原来的偏移量继续写，文件看上去还是很大，不过==前面是空洞，不占实际空间==。' },
        { q: 'df 和 du 对不上，还有哪些原因？', a: '- {df} 问的是文件系统，{du} 是按名字一个个加起来的\n- 某个目录上又挂载了别的盘，把底下原有的文件盖住了，du 看不见\n- 稀疏文件：{ls -l} 显示的大小很大，实际占用很小\n- ext4 给 root 预留了 5%，所以已用加可用小于总量' },
      ] },
      { lv: 2, q: '日志文件系统解决了什么问题？', a: '一次写文件要改好几处：数据块、inode、位图。中途断电会让它们互相矛盾，比如块泄漏，或者同一块被分给两个文件。\n\n日志的做法是：先把要改的内容写进日志区，再写一条**提交记录**，最后才改正式位置。断电重启后，==有提交记录的重放一遍，没有的整条丢弃==，几秒就能恢复一致。', f: [
        { q: 'ext4 的三种模式有什么区别？', a: '- **ordered**：默认。只记元数据，但数据必须先落盘，才提交元数据\n- **writeback**：只记元数据，不管先后，断电后可能读到旧的脏内容\n- **journal**：数据也写进日志，最稳最慢，已经被宣布弃用' },
        { q: '那有了日志，应用还需要 fsync 吗？', a: '需要。日志默认 5 秒左右提交一次，保证的是「不乱」，不是「不丢」。想在返回成功之前确认数据已经落盘，必须调用 {fsync}。数据库就是这么做的，它在文件系统的日志之上还有自己的一套日志。' },
        { q: '一次提交记录本身写到一半断电呢？', a: '提交记录很小，还可以带校验和。恢复时发现它不完整或者校验不对，就当作没提交，整条事务丢弃，文件系统停在上一个一致的状态。' },
      ] },
      { lv: 1, q: '一个目录里放几百万个文件，会有什么问题？', a: '按名字打开单个文件并不慢，ext4 用哈希树给目录建了索引。慢的是**遍历**：{ls} 要全部读出来再排序，加上 {-l} 还得逐个读 inode；备份、删除、扫描也一样。另外每个文件至少要一个 inode 和一块空间，几百字节的文件也占 4 KB。', f: [
        { q: '那应该怎么存？', a: '常见做法有：按哈希值分成两级目录，比如 {ab/cd/abcd1234}；把小文件合并成大文件，再加一份索引；或者直接用对象存储。' },
      ] },
    ],
    refs: [['man 7 inode（字段与三个时间）', 'https://man7.org/linux/man-pages/man7/inode.7.html'], ['man 2 open（打开的文件描述、O_APPEND）', 'https://man7.org/linux/man-pages/man2/open.2.html'], ['内核文档：ext4 的磁盘结构', 'https://docs.kernel.org/filesystems/ext4/index.html'], ['内核文档：ext4 挂载选项与日志模式', 'https://docs.kernel.org/admin-guide/ext4.html'], ['内核文档：虚拟文件系统', 'https://docs.kernel.org/filesystems/vfs.html'], ['OSTEP：崩溃一致性与日志（PDF）', 'https://pages.cs.wisc.edu/~remzi/OSTEP/file-journaling.pdf']],
  });

  /* ---------- 路径解析 ---------- */
  CS.demo('os-path', {
    title: '从一个路径，找到那几块磁盘', size: [940, 424],
    options: [{ key: 'k', label: '情况', value: 'cold', choices: [['cold', '第一次打开'], ['warm', '再打开一次']] }],
    setup(s, o) {
      const cold = o.k === 'cold';
      s.text(24, 36, 'open("', { size: 18, mono: true, weight: 700, anchor: 'start' });
      s.d.seg = [['/', 108, 30], ['home/', 160, 66], ['a.txt', 232, 70]].map(([t, x, w]) => s.box(x, 36, w, 34, { label: t, mono: true, size: 16, tone: 'gray', r: 5 })); s.text(272, 36, '")', { size: 18, mono: true, weight: 700, anchor: 'start' });
      s.n.fd = s.text(330, 36, '', { size: 17, mono: true, weight: 700, anchor: 'start', tone: 'green' }); s.n.io = s.box(838, 36, 172, 44, { label: '读盘 0 次', tone: 'green', size: 15.5 }); s.d.io = 0;
      s.d.col = [['2', '目录，内容在块 5', ['bin → 11', 'home → 131', 'etc → 12']], ['131', '目录，内容在块 77', ['b.log → 140', 'a.txt → 262', 'tmp → 155']], ['262', '普通文件，内容在块 8001 起', ['块 8001', '块 8002', '块 8003']]].map(([n, t, r], i) => {
        const x = 160 + i * 310, c = { x }; c.i = s.box(x, 112, 252, 62, { label: 'inode ' + n, sub: t, tone: 'purple', subMono: false }); c.r = r.map((q, j) => s.box(x, 190 + j * 38, 252, 33, { label: q, mono: i < 2, size: 14, tone: 'gray', r: 4 })); [c.i, ...c.r].forEach(q => q.set({ o: 0.32 })); return c;
      });
      s.panel(16, 316, 908, 96, '目录项缓存：在内存里，记着查过的名字', { tone: 'green' });
      s.d.dc = [['/ → 2', 130], ['/home → 131', 370], ['/home/a.txt → 262', 670]].map(([t, x], i) => s.box(x, 374, i === 2 ? 290 : 190, 42, { label: t, mono: true, size: 14.5, tone: 'green' })); if (cold) s.d.dc.slice(1).forEach(q => q.set({ o: 0 }));
    },
    steps: o => {
      const io = (s, n) => { s.d.io += n; s.n.io.label('读盘 ' + s.d.io + ' 次').tone(s.d.io ? 'red' : 'green'); if (!s.instant && n) s.n.io.pop(); }, seg = (s, i) => s.d.seg.forEach((b, j) => b.tone(j === i ? 'yellow' : j < i ? 'green' : 'gray'));
      const lit = async (s, i, what) => { const c = s.d.col[i]; if (what === 'i') { await c.i.show(200); if (!s.instant) await c.i.pop(); } else { for (const q of c.r) await q.show(90); } }, hit = (s, i, j) => { s.d.col[i].r[j].tone('yellow'); };
      if (o.k === 'warm') return [
        { t: '每一级都在内存里查到了', d: '还是一级一级地走、一级一级地查权限，但名字全在**目录项缓存**里，==一次盘都不用读==。', async run(s) { for (let i = 0; i < 3; i++) { seg(s, i); s.d.dc[i].tone('yellow'); if (!s.instant) await s.d.dc[i].pulse(1); s.d.dc[i].tone('green'); } seg(s, 3); await lit(s, 2, 'i'); s.n.fd.label('= 3'); } },
        { t: '内容多半也在内存里', d: '前面读过的数据块留在页缓存里，{read} 直接从内存复制给你。所以同一个程序第二次启动，总是快得多。', async run(s) { await lit(s, 2, 'r'); s.d.col[2].r.forEach(q => q.tone('green')); s.n.t = s.text(780, 300, '来自页缓存', { size: 14, weight: 700, tone: 'green' }); } },
        { t: '连「不存在」也会被记住', d: '程序启动时，常常要在好几个目录里挨个找同一个库文件。==找不到这个结果也会缓存==，叫负目录项，免得每次都白跑一趟磁盘。', async run(s) { s.d.dc[2].label('/home/x.so → 没有').tone('red'); if (!s.instant) await s.d.dc[2].pop(); } },
      ];
      return [
        { t: '起点是固定的：根目录', d: '总得从某处开始。ext4 的根目录永远是 **2 号** inode，挂载时就读进内存了。', async run(s) { seg(s, 0); await lit(s, 0, 'i'); } },
        { t: '读根目录的内容，找到 home', d: '目录的内容就是一张「名字 → 编号」的表。查到 {home} 是 131 号。', async run(s) { seg(s, 1); io(s, 1); await lit(s, 0, 'r'); hit(s, 0, 1); await s.arrow([288, 228], [342, 112], { tone: 'yellow', ms: 420, pad: 0 }); s.d.dc[1].show(200); } },
        { t: '读 131 号的档案，再读它的内容', d: '档案说它是目录，你也有权限**穿过**它（目录的 x 权限），于是继续查表：{a.txt} 是 262 号。', async run(s) { seg(s, 2); io(s, 1); await lit(s, 1, 'i'); io(s, 1); await lit(s, 1, 'r'); hit(s, 1, 1); await s.arrow([598, 228], [652, 112], { tone: 'yellow', ms: 420, pad: 0 }); s.d.dc[2].show(200); } },
        { t: '读 262 号的档案，打开成功', d: '是普通文件，读权限也没问题，于是返回一个文件描述符。==到这一步，内容一个字节都没读==。', async run(s) { seg(s, 3); io(s, 1); await lit(s, 2, 'i'); s.n.fd.label('= 3'); } },
        { t: 'read：按档案里的位置取内容', d: '档案写明了内容在哪几块，直接去读，不用再管路径。之后就算有人把它改名，也不影响你。', async run(s) { io(s, 1); await lit(s, 2, 'r'); s.d.col[2].r.forEach(q => q.tone('blue')); } },
        { t: '一路查过的名字都留在缓存里', d: '下次再走这条路就不用读盘了。切到「再打开一次」看看区别。', async run(s) { if (!s.instant) await Promise.all(s.d.dc.map(q => q.pulse(2))); } },
      ];
    },
  });

  /* ---------- 链接小命令行 ---------- */
  CS.demo('os-link', {
    type: 'widget', title: '亲手敲：建链接、删除、占着不放',
    intro: '点按钮，或者自己输入后按回车。支持 echo x > a、ln、ln -s、rm、mv、cat、ls -li、tail -f a &、kill %1。',
    mount(root) {
      const NO = ': No such file or directory'; let nm, ino, nx, log, job;
      const pic = el('div', { style: { overflowX: 'auto', margin: '0 0 12px' } }), term = el('pre', { style: { margin: '0 0 12px', padding: '10px 12px', height: '132px', overflow: 'auto', background: 'var(--bg2)', border: '1px solid var(--rule)', borderRadius: '6px', font: '13px/1.6 var(--mono)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }, tabindex: 0, 'aria-label': '终端输出' }), grid = el('div.w-grid', { style: { margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' });
      const cnt = k => Object.values(nm).filter(x => x === k).length, follow = f => { for (let i = 0; i < 9; i++) { const n = ino[nm[f]]; if (!n || n.to == null) return f; f = n.to; } return null; };
      const gc = () => Object.keys(ino).forEach(k => { if (!cnt(+k) && job !== +k) delete ino[k]; }), dang = () => Object.keys(nm).filter(f => { const n = ino[nm[f]]; return n.to != null && nm[follow(f)] == null; });
      const sh = c => {
        c = c.trim().replace(/\s+/g, ' '); if (!c) return; let m, out = '', tip = '', full = Object.keys(nm).length > 4; const add = (f, node) => { nm[f] = nx; ino[nx++] = node; }, big = '画面放不下了，先删掉一个再试。';
        if ((m = c.match(/^echo (.+?) ?> ?(\w+)$/))) {
          const f = follow(m[2]), v = m[1].replace(/["']/g, '').slice(0, 12);
          if (f == null) out = 'bash: ' + m[2] + ': Too many levels of symbolic links'; else if (nm[f] != null) { ino[nm[f]].v = v; tip = '写的是 inode ' + nm[f] + ' 的内容，编号没变。' + (cnt(nm[f]) > 1 ? '它有 ' + cnt(nm[f]) + ' 个名字，==从哪个名字读，都是新内容==。' : ''); } else if (full) tip = big; else { const was = dang(); add(f, { v }); tip = '没有这个名字，于是新建一个 inode，再往目录里加一行。' + (was.length > dang().length ? '悬空的软链接==又能用了，但指向的是新文件==。' : ''); }
        } else if ((m = c.match(/^ln -s (\w+) (\w+)$/))) { if (nm[m[2]] != null) out = "ln: failed to create symbolic link '" + m[2] + "': File exists"; else if (full) tip = big; else { add(m[2], { to: m[1] }); tip = '新建了一个小文件，内容就是「' + m[1] + '」这个路径。它有自己的 inode。' + (nm[m[1]] == null ? '目标不存在也照样能建。' : ''); } } else if ((m = c.match(/^ln (\w+) (\w+)$/))) { if (nm[m[1]] == null) out = "ln: failed to access '" + m[1] + "'" + NO; else if (nm[m[2]] != null) out = "ln: failed to create hard link '" + m[2] + "': File exists"; else if (full) tip = big; else { nm[m[2]] = nm[m[1]]; tip = '没有复制任何数据，只在目录里多加了一行。两个名字==地位完全平等==，链接数变成 ' + cnt(nm[m[1]]) + '。'; } } else if ((m = c.match(/^rm (\w+)$/))) {
          if (nm[m[1]] == null) out = "rm: cannot remove '" + m[1] + "'" + NO; else { const k = nm[m[1]], b = dang().length; delete nm[m[1]]; const l = cnt(k); tip = l ? '只去掉了一个名字，还有 ' + l + ' 个名字指着 inode ' + k + '，==数据安然无恙==。' : job === k ? '名字没了，链接数是 0，可 tail 还打开着它，==空间没有释放==。注意看：du 找不到它，df 还算着。' : '最后一个名字没了，也没有人打开它，inode 和内容一起回收。'; if (dang().length > b) tip += '指着这个名字的软链接悬空了。'; gc(); }
        } else if ((m = c.match(/^mv (\w+) (\w+)$/))) { if (nm[m[1]] == null) out = "mv: cannot stat '" + m[1] + "'" + NO; else if (nm[m[1]] === nm[m[2]]) out = "mv: '" + m[1] + "' and '" + m[2] + "' are the same file"; else { const b = dang().length; nm[m[2]] = nm[m[1]]; delete nm[m[1]]; gc(); tip = '只改了目录里的名字，inode 号不变，数据一个字节都没动。' + (dang().length > b ? '指着旧名字的软链接断了。' : ''); } } else if ((m = c.match(/^cat (\w+)$/))) { const f = follow(m[1]); if (f == null) out = 'cat: ' + m[1] + ': Too many levels of symbolic links'; else if (nm[f] == null) { out = 'cat: ' + m[1] + NO; tip = nm[m[1]] != null ? '软链接自己还在，但它只记着路径，==路径那头没有东西==。' : ''; } else { out = ino[nm[f]].v; tip = f !== m[1] ? '先读软链接的内容得到路径「' + ino[nm[m[1]]].to + '」，再打开那个路径。' : '名字 → inode ' + nm[f] + ' → 内容。'; } } else if ((m = c.match(/^tail -f (\w+) ?&?$/))) {
          const f = follow(m[1]); if (job) out = '已经有一个 tail 在跑了，先 kill %1'; else if (f == null || nm[f] == null) out = "tail: cannot open '" + m[1] + "' for reading" + NO; else { job = nm[f]; out = '[1] 4242'; tip = 'tail 打开了 inode ' + job + '。从此它认的是 inode，==不再关心名字==。现在把名字删掉试试。'; }
        } else if (/^kill( %1)?$/.test(c)) { if (!job) out = 'bash: kill: %1: no such job'; else { const k = job; job = 0; gc(); out = '[1]+  Terminated'; tip = ino[k] ? 'tail 关掉了文件。名字还在，文件也还在。' : '最后一个使用者关掉了，==空间这才真正释放==。'; } } else if (/^ls( -\w+)?$/.test(c)) { out = Object.keys(nm).sort().map(f => { const n = ino[nm[f]], l = n.to != null; return nm[f] + ' ' + (l ? 'lrwxrwxrwx' : '-rw-r--r--') + ' ' + cnt(nm[f]) + ' me ' + (l ? n.to.length : n.v.length + 1) + ' ' + f + (l ? ' -> ' + n.to : ''); }).join('\n'); tip = '第一列是 inode 号，权限后面那一列是链接数。'; } else out = 'bash: ' + c.split(' ')[0] + ': 这里不支持这种写法';
        log.push([c, out]); draw(tip || (out ? '命令没有成功，什么都没改变。' : ''));
      };
      const draw = tip => {
        const F = Object.keys(nm).sort(), K = Object.keys(ino).map(Number).sort((a, b) => a - b), n = Math.max(F.length + (job ? 1 : 0), K.length, 3), H = 40 + n * 56, S = CS.S, svg = S('svg', { viewBox: '0 0 900 ' + H, style: 'display:block;width:100%;min-width:600px;height:auto;font-family:var(--sans)' }), bad = dang();
        const box = (x, y, w, a, b, tone, dash) => { const g = S('g', { class: 't-' + tone }, svg); S('rect', { x: x - w / 2, y: y - 21, width: w, height: 42, rx: 6, style: 'fill:var(--f);stroke:var(--e);stroke-width:1.5' + (dash ? ';stroke-dasharray:5 4' : '') }, g); S('text', { x, y: b ? y - 2 : y + 5, 'text-anchor': 'middle', 'font-size': 14.5, 'font-weight': 700, style: 'fill:var(--x)' }, g).textContent = a; if (b) S('text', { x, y: y + 14, 'text-anchor': 'middle', 'font-size': 12.5, style: 'fill:var(--x)' }, g).textContent = b; }, wire = (x1, y1, x2, y2, tone, dash) => { const g = S('g', { class: 't-' + tone }, svg), mx = (x1 + x2) / 2; S('path', { d: 'M' + x1 + ' ' + y1 + 'C' + mx + ' ' + y1 + ' ' + mx + ' ' + y2 + ' ' + x2 + ' ' + y2, style: 'fill:none;stroke:var(--e);stroke-width:2.2' + (dash ? ';stroke-dasharray:5 4' : '') }, g); S('circle', { cx: x2, cy: y2, r: 4, style: 'fill:var(--e)' }, g); };
        [['目录：名字', 110], ['inode：档案', 440], ['内容', 770]].forEach(([t, x]) => { S('text', { x, y: 18, 'text-anchor': 'middle', 'font-size': 13.5, fill: 'var(--ink2)' }, svg).textContent = t; }); const Y = i => 56 + i * 56;
        F.forEach((f, i) => wire(190, Y(i), 320, Y(K.indexOf(nm[f])), 'blue')); if (job) wire(190, Y(F.length), 320, Y(K.indexOf(job)), 'orange', 1); K.forEach((k, i) => wire(560, Y(i), 660, Y(i), ino[k].to != null ? 'yellow' : 'gray'));
        F.forEach((f, i) => box(110, Y(i), 160, f, bad.includes(f) ? '悬空' : '', bad.includes(f) ? 'red' : 'blue')); if (job) box(110, Y(F.length), 160, '进程 tail', '打开着', 'orange', 1);
        K.forEach((k, i) => { const v = ino[k], l = v.to != null; box(440, Y(i), 240, 'inode ' + k + (l ? '　符号链接' : '　普通文件'), '链接数 ' + cnt(k), cnt(k) ? 'purple' : 'red'); box(770, Y(i), 220, l ? '路径：' + v.to : v.v, l ? (nm[follow(v.to)] == null ? '那里没有东西' : '去找这个名字') : '', l ? 'yellow' : 'green', !cnt(k)); }); pic.textContent = ''; pic.append(svg);
        const all = K.filter(k => ino[k].to == null), seen = all.filter(k => cnt(k)); grid.textContent = ''; grid.append(...[['du（按名字一个个加）', seen.length * 4 + ' KB'], ['df（问文件系统）', all.length * 4 + ' KB'], ['两边一致吗', seen.length === all.length ? '一致' : '差 ' + (all.length - seen.length) * 4 + ' KB']].map(([a, b], i) => el('div.w-cell', el('span', a), el('b', { style: { color: i === 2 && seen.length !== all.length ? 'var(--bad)' : '' } }, b))));
        term.textContent = log.slice(-12).map(([c, o]) => '$ ' + c + (o ? '\n' + o : '')).join('\n'); term.scrollTop = 1e6; msg.innerHTML = CS.inline(tip || '');
      };
      const reset = () => { nm = {}; ino = {}; nx = 12; log = []; job = 0; sh('echo hello > a'); }, inp = el('input.w-text', { placeholder: '自己输入，比如 ln a b', 'aria-label': '输入命令', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', style: { fontFamily: 'var(--mono)' }, onkeydown: e => { if (e.key === 'Enter' && !e.isComposing) { sh(inp.value); inp.value = ''; } } });
      root.append(el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', margin: '0 0 12px' } }, ['ln a b', 'ln -s a c', 'rm a', 'cat b', 'cat c', 'tail -f b &', 'rm b', 'kill %1', 'mv a d', 'echo new > a', 'ls -li'].map(c => el('button.c-btn', { style: { fontFamily: 'var(--mono)', fontSize: '13.5px' }, onclick: () => sh(c) }, c)), el('button.c-btn.t-red', { onclick: reset }, '重来')), pic, grid, msg, el('div', { style: { height: '12px' } }), term, inp); reset(); sh('ln a b'); sh('ln -s a c');
    },
  });

  /* ---------- 三张表 ---------- */
  CS.demo('os-fd', {
    title: '两个描述符写同一个文件，会覆盖吗', size: [940, 400],
    options: [{ key: 'k', label: '写法', value: 'two', choices: [['two', '各自打开'], ['app', '都用追加模式'], ['dup', '> out 2>&1'], ['fork', 'fork 之后']] }],
    setup(s, o) {
      const fk = o.k === 'fork'; if (fk) { s.panel(16, 14, 220, 128, '父进程的描述符表', { tone: 'blue' }); s.n.cp = s.panel(16, 156, 220, 128, '子进程的描述符表', { tone: 'orange' }); s.n.cp.set({ o: 0.25 }); } else s.panel(16, 14, 220, 270, '进程的描述符表', { tone: 'blue' });
      s.panel(276, 14, 320, 270, '打开的文件（偏移量在这层）', { tone: 'purple' }); s.panel(636, 14, 288, 270, 'inode 262：out.log', { tone: 'green' });
      const ys = fk ? [64, 104] : [70, 118, 166, 214]; s.d.fd = (fk ? ['0 1 2 → 终端', '3'] : o.k === 'dup' ? ['0 → 终端', '1 → 终端', '2 → 终端', '3'] : ['0 1 2 → 终端', '3', '4', '']).map((t, i) => (t ? s.box(126, ys[i], 180, fk ? 32 : 38, { label: t, tone: 'gray', size: 14.5, r: 5 }) : null)); if (fk) s.d.c3 = s.box(126, 226, 180, 32, { label: '', tone: 'gray', size: 14.5, r: 5 }).set({ o: 0 });
      s.d.ch = Array.from({ length: 6 }, (_, i) => s.box(674 + i * 42, 130, 38, 50, { label: '', tone: 'gray', size: 20, mono: true, r: 4 })); s.d.ch.forEach((b, i) => s.text(674 + i * 42, 170, String(i), { size: 12.5, cls: 'mut' })); s.text(780, 92, '文件内容', { size: 13.5, cls: 'mut' }); s.n.code = s.text(24, 322, '', { size: 16, mono: true, weight: 700, anchor: 'start' }); s.n.res = s.text(24, 366, '', { size: 16, weight: 700, anchor: 'start' });
    },
    steps: o => {
      const code = (s, t) => s.n.code.label(t), res = (s, t, tone) => s.n.res.label(t).tone(tone), of = async (s, k, y, sub) => { s.d[k] = s.box(436, y, 270, 62, { label: '偏移量 0', sub, tone: 'purple', subMono: false }); if (!s.instant) await s.d[k].pop(); await s.arrow([571, y], [636, 150], { tone: 'gray', ms: 200, pad: 0 }); }, link = (s, y1, y2, tone) => s.arrow([216, y1], [301, y2], { tone: tone || 'blue', ms: 260, pad: 0 });
      const put = async (s, k, at, txt, tone, end) => { for (let i = 0; i < txt.length; i++) { const b = s.d.ch[at + i]; b.label(txt[i]).tone(tone); if (!s.instant) { b.pop(); await s.wait(110); } } s.d[k].label('偏移量 ' + (end != null ? end : at + txt.length)); if (!s.instant) await s.d[k].pulse(1); };
      if (o.k === 'two' || o.k === 'app') {
        const A = o.k === 'app', fl = A ? '只写，追加模式' : '只写';
        return [
          { t: '打开两次，得到两个「打开的文件」', d: '它们各记各的偏移量，==谁也不知道对方写到哪了==。两个进程各自打开，情况也一样。', async run(s) { code(s, A ? 'open("out.log", O_WRONLY | O_APPEND) 两次' : 'open("out.log", O_WRONLY) 两次'); s.d.fd[1].tone('blue'); await of(s, 'f1', 90, fl); await link(s, 118, 90); s.d.fd[2].tone('orange'); await of(s, 'f2', 200, fl); await link(s, 166, 200, 'orange'); } },
          { t: '用 3 号写入 AAAA', d: '从偏移量 0 开始写，写完变成 4。另一个偏移量还是 0。', async run(s) { code(s, 'write(3, "AAAA", 4);'); await put(s, 'f1', 0, 'AAAA', 'blue'); } },
          A ? { t: '用 4 号写入 BB：先跳到末尾', d: '追加模式下，每次写之前先把偏移量移到文件末尾，==移动和写入是一个原子步骤==，中间插不进别人。', async run(s) { code(s, 'write(4, "BB", 2);'); await put(s, 'f2', 4, 'BB', 'orange'); res(s, '内容是 AAAABB，一个都没丢', 'green'); } } : { t: '用 4 号写入 BB：把前面盖掉了', d: '它的偏移量是 0，于是从头写起，==直接覆盖了前两个 A==。', async run(s) { code(s, 'write(4, "BB", 2);'); await put(s, 'f2', 0, 'BB', 'red'); res(s, '内容变成 BBAA，前两个 A 没了', 'red'); if (!s.instant) await s.d.ch[0].shake(); } },
          A ? { t: '所以多进程写日志一定要用追加模式', d: '还有两个条件：==一条日志用一次 write 写完==，不要分几次拼；文件不在 NFS 上，NFS 做不到这个原子性。', async run() {} } : { t: '这就是日志互相覆盖的原因', d: '切到「都用追加模式」，看看怎么解决。', async run() {} },
        ];
      }
      if (o.k === 'dup') return [
        { t: '命令行先替你打开文件', d: '看到 {>}，shell 就打开 {out.log}，得到 3 号描述符。', async run(s) { code(s, 'fd = open("out.log", O_WRONLY | O_CREAT | O_TRUNC);'); s.d.fd[3].tone('green'); await of(s, 'f1', 140, '只写'); s.d.a = link(s, 214, 140, 'green'); await s.d.a; } },
        { t: 'dup2(3, 1)：让 1 号也指向它', d: '1 号是标准输出。复制的是指向，==不会再新建一个「打开的文件」==。3 号用完就关掉。', async run(s) { code(s, 'dup2(3, 1); close(3);'); s.d.fd[1].label('1').tone('blue'); await link(s, 118, 140); (await s.d.a).hide(); s.d.fd[3].label('').tone('gray').dim(0.25); } },
        { t: 'dup2(1, 2)：这就是 2>&1', d: '2 号是标准错误，让它==跟着 1 号现在指的地方==。两个描述符，共用一个偏移量。', async run(s) { code(s, 'dup2(1, 2);'); s.d.fd[2].label('2').tone('orange'); await link(s, 166, 140, 'orange'); } },
        { t: '正常输出和报错，一个接一个', d: '1 号写了 AAAA，偏移量到 4；2 号接着从 4 开始写。', async run(s) { code(s, 'write(1, "AAAA"); write(2, "BB");'); await put(s, 'f1', 0, 'AAAA', 'blue'); await put(s, 'f1', 4, 'BB', 'orange'); res(s, '内容是 AAAABB', 'green'); } },
        { t: '写成 > out 2> out 就不行了', d: '那样会==打开两次==，得到两个偏移量，回到「各自打开」的情形，互相覆盖。', async run() {} },
      ];
      return [
        { t: '父进程先打开文件', d: '得到 3 号描述符，偏移量是 0。', async run(s) { code(s, 'fd = open("out.log", O_WRONLY);'); s.d.fd[1].tone('blue'); await of(s, 'f1', 140, '只写，引用 1'); await link(s, 104, 140); } },
        { t: 'fork：描述符表复制一份', d: '子进程也有了 3 号，指向==同一个==「打开的文件」，引用计数变成 2。', async run(s) { code(s, 'pid = fork();'); s.n.cp.show(200); await s.d.c3.show(200); s.d.c3.label('3').tone('orange'); s.d.b = link(s, 226, 140, 'orange'); await s.d.b; s.d.f1.sub('只写，引用 2'); } },
        { t: '父子轮流写，不会覆盖', d: '偏移量是共用的，一个写完，另一个接着写。', async run(s) { code(s, '父 write(3, "AAAA")；子 write(3, "BB")'); await put(s, 'f1', 0, 'AAAA', 'blue'); await put(s, 'f1', 4, 'BB', 'orange'); res(s, '内容是 AAAABB', 'green'); } },
        { t: '子进程退出，不影响父进程', d: '子进程关闭时，引用计数减到 1，文件还开着。==减到 0 才真的关闭==。', async run(s) { code(s, '子进程 exit(0)'); (await s.d.b).hide(); s.n.cp.dim(0.25); s.d.c3.label('').tone('gray'); await s.d.c3.dim(0.2); s.d.f1.sub('只写，引用 1'); if (!s.instant) await s.d.f1.pulse(1); } },
      ];
    },
  });

  /* ---------- 多级指针与区段 ---------- */
  CS.demo('os-offset', {
    type: 'widget', title: '读文件的最后一块，要先查几次',
    intro: '两种格式都按 4 KB 一块计算。「额外读盘」指找到数据之前，先要读几个索引块。',
    mount(root, { controls }) {
      const K = 1024, M = K * K, G = M * K, T = G * K, SZ = [8 * K, 48 * K, 100 * K, 4 * M, 100 * M, 512 * M, G, 4 * G, 50 * G, 500 * G, 2 * T], f = b => (b >= T ? b / T + ' TB' : b >= G ? b / G + ' GB' : b >= M ? +(b / M).toFixed(1) + ' MB' : b >= K ? +(b / K).toFixed(1) + ' KB' : b + ' 字节'), v = {}, bar = el('div.d-panel'), out = el('div'), msg = el('div.w-msg');
      root.append(bar, out, msg);
      const chain = A => el('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 8px', margin: '0 0 4px' } }, A.map(([t, d, tone], i) => [i ? el('span', { style: { color: 'var(--ink2)', fontWeight: 700 } }, '→') : null, el('div.t-' + tone, { style: { border: '1.5px solid var(--e)', background: 'var(--f)', color: 'var(--x)', borderRadius: '6px', padding: '6px 12px', fontSize: '14px', lineHeight: 1.35, textAlign: 'center' } }, el('b', t), el('div', { style: { fontSize: '12.5px' } }, d))]));
      const head = (t, n) => el('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', margin: '16px 0 8px' } }, el('b', t), el('span', { style: { color: n ? 'var(--bad)' : 'var(--ok)', fontWeight: 700 } }, '额外读盘 ' + n + ' 次'));
      const draw = () => {
        const size = SZ[v.s], n = size / 4096 - 1, A = [['inode', '第 ' + (n < 12 ? n + 1 : n < 1036 ? 13 : n < 1036 + M ? 14 : 15) + ' 格（共 15 格）', 'purple']]; let k = n, d3 = 0;
        if (k >= 12) { k -= 12; if (k < 1024) { d3 = 1; A.push(['一级索引块', '第 ' + k + ' 项', 'yellow']); } else { k -= 1024; if (k < M) { d3 = 2; A.push(['二级索引块', '第 ' + (k >> 10) + ' 项', 'orange'], ['一级索引块', '第 ' + (k & 1023) + ' 项', 'yellow']); } else { k -= M; d3 = 3; A.push(['三级索引块', '第 ' + Math.floor(k / M) + ' 项', 'red'], ['二级索引块', '第 ' + (Math.floor(k / K) & 1023) + ' 项', 'orange'], ['一级索引块', '第 ' + (k % K) + ' 项', 'yellow']); } } }
        A.push(['数据块', '文件的第 ' + (n + 1).toLocaleString('en-US') + ' 块', 'green']); const piece = v.f ? Math.min(v.f, 128 * M) : 128 * M, E = Math.ceil(size / piece), d4 = E <= 4 ? 0 : E <= 4 * 340 ? 1 : E <= 4 * 340 * 340 ? 2 : E <= 4 * 340 ** 3 ? 3 : 4;
        const B = [['inode', E <= 4 ? '直接放得下 ' + E + ' 条' : '放索引，最多 4 项', 'purple'], ...Array.from({ length: d4 }, (_, i) => [i === d4 - 1 ? '区段块' : '索引块', i === d4 - 1 ? '最多 340 条区段' : '最多 340 项', 'yellow']), ['数据块', '起点 + 长度，算一下就到', 'green']], p3 = (size / 4096) * 4, p4 = E * 12;
        out.textContent = ''; out.append(head('ext2 / ext3：一块一个指针', d3), chain(A), head('ext4：一条区段管一长串', d4), chain(B), el('div.w-grid', { style: { margin: '16px 0 12px' } }, [['这个文件有多少块', (size / 4096).toLocaleString('en-US')], ['指针一共要占', f(p3)], ['区段有多少条', E.toLocaleString('en-US')], ['区段一共要占', f(p4)]].map(([a, b]) => el('div.w-cell', el('span', a), el('b', b)))));
        msg.innerHTML = CS.inline(size <= 48 * K ? '48 KB 以内，inode 里的 12 个直接指针就够用，不用读任何索引块。**大多数文件都很小**，所以这样设计。' : p3 < p4 ? '碎成这样，区段记录反而比指针还占地方。==区段的优势全靠连续==。' : v.f && v.f < 128 * M ? '文件被切碎之后，每一段都要单独一条记录，==区段的数量涨到了 ' + E.toLocaleString('en-US') + ' 条==。换成「完全连续」对比一下。' : '同样的文件，指针要占 ' + f(p3) + '，区段只要 ' + f(p4) + '。文件越大、越连续，差距越悬殊。');
      };
      controls(bar, [{ type: 'range', key: 's', label: '文件大小', min: 0, max: SZ.length - 1, value: 6, fmt: x => f(SZ[x]) }, { type: 'seg', key: 'f', label: '在磁盘上', choices: [[0, '完全连续'], [M, '每 1 MB 断一次'], [8 * K, '碎成 8 KB']] }], v, draw); draw();
    },
  });

  /* ---------- 断电时写完了哪几处 ---------- */
  CS.demo('os-crash', {
    type: 'widget', title: '断电的那一刻，写完了哪几处',
    intro: '往文件末尾追加一块数据，要改三个地方，磁盘不保证先后。点一下切换「写完了 / 没写完」。',
    mount(root) {
      const st = { d: 0, i: 1, b: 0 }, NM = { d: ['数据块', '新内容'], i: ['inode', '大小加一块，并指向它'], b: ['位图', '把这一块标成已占用'] };
      const R = { '000': ['等于没发生过', 'green', '一致', '旧内容，完整', '不浪费', '这次追加整个丢了，但文件还是原来的样子。'], '100': ['丢了，但不添乱', 'green', '一致', '旧内容，完整', '不浪费', '新内容写进了一个没人认领的块。没有档案指向它，位图也说它空闲，以后会被别人覆盖。'], '010': ['最危险', 'red', '不一致', '末尾是一块垃圾', '不浪费', '档案说文件变长了，==可那里还是以前留下的旧数据==。位图又说这块空闲，以后再分给别的文件，两个文件就会抢同一块。'], '001': ['空间泄漏', 'yellow', '不一致', '旧内容，完整', '丢了一块', '这一块标成了占用，却不属于任何文件，再也用不上了。'], '110': ['现在没事，以后出事', 'red', '不一致', '暂时正确', '不浪费', '读出来是对的。但位图说这块空闲，==下次分给别的文件，就会互相覆盖==。'], '101': ['空间泄漏', 'yellow', '不一致', '旧内容，完整', '丢了一块', '数据和位图都写了，却没有档案指向它，不知道属于哪个文件。'], '011': ['看着正常，读出垃圾', 'red', '一致', '末尾是一块垃圾', '不浪费', '档案和位图对得上，检查工具也发现不了，==但读出来的是以前的旧数据，甚至是别人的==。ordered 模式要求数据先落盘，防的就是这一种。'], '111': ['一切正常', 'green', '一致', '新内容，正确', '不浪费', '三处都写完了才断电，什么都没丢。'] };
      const row = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px', margin: '0 0 14px' } }), hd = el('div', { style: { font: '800 19px/1.3 var(--sans)', margin: '0 0 10px' } }), grid = el('div.w-grid', { style: { margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); root.append(row, hd, grid, msg);
      const draw = () => {
        row.textContent = ''; Object.keys(NM).forEach(k => row.append(el('button.t-' + (st[k] ? 'green' : 'gray'), { 'aria-pressed': String(!!st[k]), style: { textAlign: 'left', padding: '12px 14px', borderRadius: '8px', border: '1.5px ' + (st[k] ? 'solid' : 'dashed') + ' var(--e)', background: st[k] ? 'var(--f)' : 'transparent', color: 'var(--x)', cursor: 'pointer', font: 'inherit' }, onclick: () => { st[k] = st[k] ? 0 : 1; draw(); row.querySelectorAll('button')[Object.keys(NM).indexOf(k)].focus(); } }, el('b', { style: { fontSize: '16px' } }, NM[k][0]), el('div', { style: { fontSize: '13px', margin: '2px 0 6px' } }, NM[k][1]), el('div', { style: { fontWeight: 700, fontSize: '14px' } }, st[k] ? '✓ 写完了' : '还没写，断电了'))));
        const r = R['' + st.d + st.i + st.b]; hd.textContent = '开机之后：' + r[0]; hd.style.color = r[1] === 'red' ? 'var(--bad)' : r[1] === 'green' ? 'var(--ok)' : 'var(--ink)'; grid.textContent = ''; grid.append(...[['档案和位图', r[2]], ['文件内容', r[3]], ['磁盘空间', r[4]]].map(([a, b]) => el('div.w-cell', el('span', a), el('b', b)))); msg.innerHTML = CS.inline(r[5]);
      }; draw();
    },
  });

  /* ---------- 日志 ---------- */
  CS.demo('os-journal', {
    title: '先记日志，再动手', size: [940, 410],
    options: [{ key: 'k', label: '什么时候断电', value: 'late', choices: [['ok', '不断电'], ['early', '日志没写完'], ['late', '提交之后']] }],
    setup(s) {
      s.panel(16, 14, 908, 92, '内存：三处待写的修改', { tone: 'blue' }); s.panel(16, 122, 908, 100, '磁盘上的日志区', { tone: 'yellow' }); s.panel(16, 238, 908, 112, '磁盘上的正式位置', { tone: 'gray' });
      s.d.m = [['数据', 170], ['inode', 400], ['位图', 610]].map(([t, x]) => s.box(x, 66, 160, 46, { label: '新' + t, tone: 'blue' }).set({ o: 0 })); s.d.j = [['开始', 120], ['inode', 330], ['位图', 540], ['提交', 760]].map(([t, x], i) => s.box(x, 178, i % 3 ? 180 : 150, 50, { label: t, sub: '空', tone: 'gray', dash: true, subMono: false, r: 4 })); s.d.f = [['数据块', 170], ['inode', 400], ['位图', 610]].map(([t, x], i) => s.box(x, 302, 170, 58, { label: t, sub: i ? '旧' : '空闲', tone: 'gray', subMono: false, r: 4 }));
      s.n.r = s.box(822, 302, 180, 58, { label: '文件', sub: '旧的，完整', tone: 'green', subMono: false }); s.n.st = s.text(24, 382, '', { size: 16, weight: 700, anchor: 'start' });
    },
    steps: o => {
      const st = (s, t, tone) => s.n.st.label(t).tone(tone || 'gray'), jw = async (s, i, from) => { await s.fly(from, s.d.j[i], { label: s.d.j[i === 1 ? 1 : 2] && ['开始', 'inode', '位图', '提交'][i], tone: 'yellow', ms: 480 }); dash(s.d.j[i].sub('已写').tone('yellow'), false); }, fw = async (s, i, from, tone) => { await s.fly(from, s.d.f[i], { label: ['数据', 'inode', '位图'][i], tone: tone || 'blue', ms: 480 }); s.d.f[i].sub('新').tone('green'); };
      const off = async (s, t) => { s.n.pw = s.group(0, 0); CS.S('rect', { x: 16, y: 14, width: 908, height: 92, rx: 10, style: 'fill:var(--stage);stroke:var(--stage);stroke-width:4' }, s.n.pw.el); CS.S('rect', { x: 16, y: 14, width: 908, height: 92, rx: 10, style: 'fill:none;stroke:var(--ink3);stroke-width:1.5;stroke-dasharray:6 5' }, s.n.pw.el); s.d.m.forEach(b => b.hide()); s.n.pt = s.text(470, 60, '断电！内存里的全没了', { size: 20, weight: 800, tone: 'red' }); if (!s.instant) await s.n.pt.pulse(1); st(s, t, 'red'); }, on = s => { s.n.pt.label('重新开机，先检查日志区').tone('green'); };
      const A = [
        { t: '要追加一块数据，得改三处', d: '新内容写进一个空闲块，inode 的大小和指针要变，位图要把这块标成占用。现在都还在内存里。', async run(s) { for (const b of s.d.m) { b.show(150); if (!s.instant) await b.pop(); } st(s, '内存里准备好了，磁盘上还是旧的'); } },
        { t: '先写数据，直接写到正式位置', d: '默认的 ordered 模式：数据==不进日志，但必须最先落盘==。这时没有档案指向它，就算断电也不碍事。', async run(s) { await fw(s, 0, s.d.m[0]); s.d.f[0].sub('新内容，还没人指向'); s.d.f[0].tone('yellow'); st(s, '数据落盘了，但文件还看不见它'); } },
        { t: '把 inode 和位图写进日志区', d: '写的是修改之后的完整内容，放在一段连续的专用区域里，所以很快。', async run(s) { await jw(s, 0, [470, 66]); await jw(s, 1, s.d.m[1]); if (o.k === 'early') return off(s, '位图和提交记录都没来得及写'); await jw(s, 2, s.d.m[2]); st(s, '日志里有了，但还不算数'); } },
      ];
      if (o.k === 'early') return [...A,
        { t: '重启：日志不完整，整条丢弃', d: '找不到提交记录，说明没写完，==直接当作没发生过==。正式位置一个字节都没动过。', async run(s) { on(s); if (!s.instant) await s.d.j[3].shake(); s.d.j.forEach(b => dash(b.sub('丢弃').tone('gray'), true)); s.d.f[0].sub('空闲').tone('gray'); st(s, '文件是旧的，但是完整、一致', 'green'); if (!s.instant) await s.n.r.pulse(1); } },
        { t: '丢了最后一次写，但没有乱', d: '这就是日志的承诺：==要么全部生效，要么全部没有==。至于那次写能不能不丢，要看应用有没有等 {fsync} 返回。', async run() {} }];
      const C = { t: '写下提交记录：从现在起算数', d: '等前面的都落盘了，才写这一小块。==有它就算完成，没有它就当没发生==，这是整件事唯一的分界线。', async run(s) { await jw(s, 3, [760, 66]); s.d.j[3].sub('已提交').tone('green'); st(s, '已提交：不管再发生什么，这次修改都不会丢', 'green'); } };
      if (o.k === 'ok') return [...A, C,
        { t: '不着急，慢慢写回正式位置', d: '这一步叫检查点，可以攒一批再做。应用早就去干别的了。', async run(s) { await fw(s, 1, s.d.m[1]); await fw(s, 2, s.d.m[2]); s.d.f[0].sub('新').tone('green'); s.n.r.sub('新的，完整'); st(s, '正式位置也更新好了', 'green'); } },
        { t: '这段日志可以重复使用了', d: '日志区是一个环，用完就从头再来，所以不需要很大。', async run(s) { s.d.j.forEach(b => dash(b.sub('空').tone('gray'), true)); } }];
      return [...A, C,
        { t: '刚写回 inode，断电了', d: '正式位置上，inode 是新的，位图还是旧的，==两边对不上==。没有日志的话，这就是那种「以后会出事」的情况。', async run(s) { await fw(s, 1, s.d.m[1]); s.d.f[0].sub('新').tone('green'); s.n.r.sub('前后不一致').tone('red'); await off(s, '正式位置只写了一半'); } },
        { t: '重启：有提交记录，重放一遍', d: '把日志里的 inode 和位图==照抄到正式位置==。已经写过的再写一次也没关系，结果一样。', async run(s) { on(s); await fw(s, 1, s.d.j[1], 'yellow'); await fw(s, 2, s.d.j[2], 'yellow'); s.d.f[0].sub('新').tone('green'); s.n.r.sub('新的，完整').tone('green'); st(s, '恢复一致，而且一点没丢', 'green'); } },
        { t: '只看日志区，几秒就恢复完', d: '不用扫描整块磁盘。数据库的 [redo log](#mysql-log) 也是同一个道理。', async run(s) { s.d.j.forEach(b => dash(b.sub('空').tone('gray'), true)); } }];
    },
  });
})();
