(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'ops-git', line: 'D', no: 2, freq: 3,
    name: 'Git：快照、分支与后悔药', short: 'Git 与协作', en: 'Git Internals & Workflow', kw: 'git merge rebase reset revert cherry-pick reflog bisect squash 快照 blob tree commit SHA-1 HEAD 分支 冲突 三方合并 暂存区 工作区 force-with-lease Git Flow GitHub Flow 主干开发 误提交密钥 分离头指针',
    sum: '提交存的是什么、合并和变基差在哪、误删了怎么找回来。',
    lead: 'Git 的命令多得记不住，是因为大家在背命令。其实它只有两样东西：==一堆永远不会被修改的快照，和几张贴在快照上的便利贴==。看懂这两样，每条命令都能自己推出来。',
    tldr: [
      '每次提交存的是==整个项目的快照==，不是差异。差异是拿两张快照现算的。',
      '每个对象的编号，就是它内容的哈希。提交里写着父提交的编号，所以==改一处历史，后面全部换号==。',
      '分支只是一个小文件，写着一个提交的编号；{HEAD} 写着你在哪个分支上。',
      '**merge** 保留分叉，多一个合并提交；**rebase** 把提交重做一遍，历史变直，编号全换。',
      '别人可能在用的提交，==不要变基，不要强推==。',
      '{reset} 的三档：{--soft} 只退提交，默认再退暂存区，{--hard} 连工作区一起退。',
      '已经推上去的，用 {revert} 加一个反向提交；误删的提交，用 {reflog} 找回来。',
      '密钥提交进去了，==先作废，再清理==。删文件没有用，历史里还在。',
    ],
    body: String.raw`
## 每次提交，都是一张完整的快照

很多人以为 Git 存的是「这次改了哪几行」。不是。==每次提交，Git 记下的是整个项目在那一刻的样子==。你看到的红红绿绿的差异，是拿两张快照现算出来的。

一张快照由三种对象拼成：

| 对象 | 里面是什么 | 好比 |
|---|---|---|
| **blob** | 一个文件的内容，不含文件名 | 一页纸 |
| **tree** | 一个目录：有哪些名字，各自指向哪个 blob 或子目录 | 目录页 |
| **commit** | 指向一个 tree，再加上父提交、作者、时间、说明 | 封面 |

每个对象的编号，就是它内容的 SHA-1。下面是真的在算，改一个字，看哪些编号跟着变：

@demo ops-git-hash

- **没变的文件不会再存一份**：两次提交里的 {b.txt} 一样，就指向同一个 blob。
- **改了历史，后面全变**：提交里写着父提交的编号，父亲变了，孩子也得换号。
- **坏了马上知道**：编号由内容算出来，传输中错了一个字节，一校验就对不上。

:::think 每次都存完整的文件，仓库不会撑爆吗？
没变的文件是共用的，变了的才新存一份，而且压缩过。对象多了以后，{git gc} 会把它们打成一个包，==到这时才按差异存==：找出相似的版本，只记不同的部分。所以「Git 存差异」这句话只在打包以后成立，而且那是为了省空间，和提交的概念无关。
:::

## 分支只是一张便利贴

新建分支快得没有感觉，因为它什么都没复制。==一个分支就是一个小文件，里面写着一个提交的编号==。你提交一次，这个文件就改成新的编号，相当于便利贴往前挪一格。

{HEAD} 也是一个小文件，写着「你现在在哪个分支上」。切换分支，就是改一下 {HEAD}，再把工作目录换成那个提交的样子。

亲手试一试，每个任务都可以先自己想，再看答案：

@demo ops-git-play

做的时候留意一件事：==提交从来没有被修改，也没有被搬走==。变基看起来像「搬」，其实是照着原样重做了一遍，旧的还在原地，只是没人指着它了。

:::deep HEAD 直接贴在提交上，会怎样
{git switch --detach} 或者检出一个标签之后，{HEAD} 不再指向分支，而是直接指向某个提交，这叫**分离头指针**。这时照样能提交，但是==没有任何分支跟着走==，一旦切回 {main}，这些提交就没人指着了。想留下它们，走之前 {git switch -c 新分支名}。
:::

## 合并、变基、压缩

两条线各自往前走了，要合到一起。有三种做法，外加一个绕不开的问题：冲突是怎么判断出来的？

@demo ops-merge-rebase

| | 合并 merge | 变基 rebase | 压缩 squash |
|---|---|---|---|
| 历史的样子 | 有分叉，有汇合 | 一条直线 | 一条直线，一个请求一个点 |
| 提交编号 | 原来的不变，多一个合并提交 | ==全部换成新的== | 几个变成一个新的 |
| 解决冲突 | 一次解决完 | 每个提交都可能要解决一次 | 一次解决完 |
| 撤掉整个功能 | 撤掉那个合并提交 | 要一个一个撤 | 撤一个就行 |
| 适合 | 想保留「这几个提交是一起的」 | 自己的分支，推给别人之前整理 | 分支里全是「改一下」「再改一下」 |

:::warn 一条不能破的规矩
==别人可能已经在用的提交，不要变基==。你手里的历史换了一批新编号，同事手里还是旧的；他一合并，旧的又回来了，同样的改动出现两遍。Git 的手册说得很直接：这会逼着下游的每一个人手工修历史。
:::

## 后悔药：撤到哪一步，用哪一种

同一个文件，Git 手里有三份：**工作区**里你正在改的，**暂存区**里准备提交的，**HEAD** 里上次提交的。{reset} 的三档，差别就在==往回退的时候带上几份==：

@demo ops-git-reset

| 我想…… | 用什么 | 改历史吗 |
|---|---|---|
| 丢掉还没暂存的改动 | {git restore 文件} | 不改，但==丢了就没了== |
| 退出暂存区，改动留着 | {git restore --staged 文件} | 不改 |
| 补一下刚才那次提交 | {git commit --amend} | 改，没推之前才用 |
| 撤掉最近的提交，改动留着重新整理 | {git reset --soft HEAD~1} | 改 |
| 撤掉最近的提交，什么都不要 | {git reset --hard HEAD~1} | 改 |
| 撤掉==已经推上去==的提交 | {git revert 编号} | 不改，加一个反向的提交 |
| 把误删的提交找回来 | 先 {git reflog} 查编号，再 {git reset --hard 编号} | 恢复原样 |

:::tip 只要提交过，就很难真的弄丢
{git reflog} 记着 {HEAD} 的每一次移动。默认情况下，和当前分支已经无关的记录留 30 天，其余的留 90 天。所以做危险操作之前，==先提交一次，就等于存了档==。反过来，从来没有 {add} 过的改动，被 {--hard} 冲掉就真的没了。
:::

## 团队怎么用分支

| | 主干开发 | GitHub Flow | Git Flow |
|---|---|---|---|
| 长期分支 | 只有主干 | 只有主干 | {main} 和 {develop}，外加发布分支、急修分支 |
| 功能分支活多久 | 几小时到一两天 | 几天 | 常常几周 |
| 没做完的功能 | 照样合进去，用[开关](#ops-release)关着 | 留在分支上 | 留在分支上 |
| 适合 | 一天发布很多次的服务 | 大多数团队 | 好几个版本同时有人在用的软件 |

:::case Git Flow 的作者自己怎么说
Git Flow 出自 2010 年的一篇博客。2020 年，作者在原文最上面加了一段说明：如果你的团队在做持续交付，建议用==简单得多的流程，不要硬套 Git Flow==。它仍然适合有明确版本号、几个版本同时在用的软件。
:::

**线上急修**怎么做？线上跑的是上周的版本，主干已经往前走了很多。先在主干上修好，再用 {cherry-pick} 把这==一个==提交搬到线上版本的分支，发布。顺序不要反过来：如果只在发布分支上修，忘了搬回主干，下次发版老问题又会回来。

## 两种常见的事故

### 强推，盖掉了同事的提交

变基以后，本地和远程的历史对不上，只能强推。如果同事在这期间推过新的提交，{--force} 会==直接把它抹掉==，没有任何提示。

~~~bash 强推，永远用这一种
git push --force-with-lease --force-if-includes
~~~

{--force-with-lease} 的意思是：远程分支还停在我上次看到的位置，才准覆盖；有人动过就拒绝。它有一个漏洞：编辑器常常在后台自动 {git fetch}，「上次看到的位置」被悄悄更新了，保护就失效。{--force-if-includes} 补上这一点，要求远程的最新提交==确实进过我的本地分支==。

主干则应该设成受保护分支，谁都不能强推。

### 密钥提交进去了

第一件事==不是删文件，是马上作废那把密钥==，换一把新的。删掉文件再提交，它还躺在历史里；改写历史再强推，别人的克隆、分叉和缓存里也还有。公开仓库一直有程序在扫，发现得往往比你快。

怎么防：提交之前用 {gitleaks} 这类工具扫一遍；打开平台的推送拦截；最根本的是[不用长期有效的密钥](#ops-security)。

## 上千个提交里，是谁引入的

上周还是好的，今天坏了，中间有 1000 个提交。一个个试太慢，对半切只要 10 次：

@demo ops-bisect

~~~bash 让 Git 自己查
git bisect start HEAD v2.3     # 现在是坏的，v2.3 是好的
git bisect run ./test.sh       # 每切一次就跑一遍脚本：返回 0 是好，1 是坏
git bisect reset               # 查完，回到原来的地方
~~~

脚本返回 125 表示「这个版本测不了，跳过」，比如编译不过。这个办法要好用，前提是==每个提交都能单独编译、单独测试==。这也是提交要小、要完整的原因。
`,
    myths: [
      { s: 'Git 每次提交，存的是和上一次的差异。', v: false, w: '提交指向的是一整棵目录树，也就是==完整的快照==，没变的文件共用同一份。只有打包压缩的时候才会按差异存，那是省空间的手段。' },
      { s: '用 git reset --hard 退掉的提交，之后还能找回来。', v: true, w: '提交本身没有被删除，只是没有分支指着了。{git reflog} 里能查到它的编号，再 reset 回去就行。默认至少保留 30 天。==找不回来的是从来没有 add 过的改动==。' },
      { s: '变基只是把提交换了个位置，还是原来那些提交。', v: false, w: '父提交变了，编号就变了，它们是==照着原样重做的一批新提交==。所以别人已经拉走的提交不能变基，否则两边会各有一份。' },
      { s: '密钥误提交了，把文件删掉再提交一次就安全了。', v: false, w: '历史里还能翻到它。就算改写历史再强推，别人的克隆里也有。唯一可靠的办法是==立刻作废这把密钥==，之后再谈清理历史。' },
    ],
    qa: [
      { lv: 3, q: 'git merge 和 git rebase 有什么区别？分别什么时候用？', a: '- **merge** 生成一个有==两个父亲==的合并提交，两条线的历史原样保留\n- **rebase** 把我的提交逐个在对方的最新提交后面==重做一遍==，历史变成直线，编号全部换新\n\n用法：自己的功能分支，推给别人之前用 rebase 跟上主干，历史干净；合进主干用 merge 或 squash；==多人共用的分支不要 rebase==。', f: [
        { q: '为什么 rebase 时，同一个冲突要解决好几次？', a: '因为它是一个提交一个提交地重做。如果你有五个提交都改了同一段，每重做一个都可能和主干冲突一次。办法：先把自己的几个提交压成一个，再变基；或者打开 {rerere}，让 Git 记住你上次怎么解决的，下次自动照做。' },
        { q: '变基以后推不上去，怎么办？', a: '因为远程还是旧的那批提交，历史对不上。确认这个分支只有自己在用，然后 {git push --force-with-lease}。不要用 {--force}，它不管远程有没有别人的新提交，都会盖掉。' },
        { q: '用 squash 合并有什么坏处？', a: '主干上的那个提交和原来的分支==没有父子关系==。所以 {git branch -d} 会提示这个分支还没合并；如果在原来的分支上继续开发、再合一次，同样的改动会再冲突一遍。所以 squash 合并以后，分支就该删掉，下一个功能从主干重新拉。' },
      ] },
      { lv: 3, q: 'reset、revert、restore 有什么区别？已经推上去的提交怎么撤销？', a: '- **restore**：恢复==文件==，不动提交\n- **reset**：把==分支==往回挪，后面的提交就不在历史里了。{--soft} 只挪分支，默认连暂存区一起退，{--hard} 连工作区也退\n- **revert**：==新加一个反向的提交==，历史只增不减\n\n已经推上去的用 revert，因为别人手里已经有这段历史了。', f: [
        { q: '误用了 reset --hard，怎么找回来？', a: '提交过的：{git reflog} 看看之前 HEAD 在哪，{git reset --hard HEAD@{1}} 就回来了。{add} 过但没提交的：内容还在对象库里，用 {git fsck --lost-found} 翻，文件名没了，要自己认。从没 {add} 过的：Git 帮不了，看看编辑器有没有本地历史。' },
        { q: '怎么撤销一个合并提交？', a: '{git revert -m 1 编号}，{-m 1} 表示以第一个父亲（主干那边）为准，撤掉另一边带来的所有改动。\n\n有一个坑：==撤销以后，再合一次这个分支，改动不会回来==，因为 Git 认为那些提交早就合过了。要想恢复，得先把那次 revert 再 revert 掉。' },
        { q: 'HEAD~1 和 HEAD^ 有什么区别？', a: '对普通提交来说一样，都是父提交。区别在合并提交上：{HEAD^2} 是==第二个父亲==，也就是被合进来的那边；{HEAD~2} 是一直沿着第一个父亲往回走两步。' },
      ] },
      { lv: 2, q: '你们团队的分支策略是什么？为什么这么选？', a: '先说发布方式，再说分支，因为==分支策略是由发布方式决定的==：\n\n- 网页服务、随时能发：主干开发或 GitHub Flow，功能分支不超过一两天，没做完的用开关关着\n- 客户端、SDK，几个版本同时在维护：需要发布分支，修复从主干搬过去\n\n分支活得越久，合并时冲突越多，所以共同的原则是==短==。', f: [
        { q: '线上有个紧急 bug，主干上已经有很多没测完的改动，怎么修？', a: '在主干上修好并合并，然后把这一个提交 cherry-pick 到线上版本对应的分支，走同一条流水线发布。先修主干，是为了避免修复只留在发布分支上，下次发版又被老代码覆盖。如果主干随时都能发，就没有这个烦恼。' },
        { q: '两个人改了同一个文件，一定会冲突吗？', a: '不一定。Git 会找到共同祖先，看每一处是谁改的：只有一边改了，就用改过的；==两边都改了同一处、或者紧挨着的行，才算冲突==。反过来，没有冲突也不代表没问题：一个人改了函数名，另一个人新写了一处调用，合并顺利，编译却过不去。' },
      ] },
      { lv: 2, q: '不小心把数据库密码提交到仓库了，怎么处理？', a: '1. ==立刻作废==：改密码、吊销密钥，这一步最重要\n2. **查有没有被用过**：看这段时间的访问日志\n3. **再清理**：用 {git filter-repo} 从历史里抹掉，通知所有人重新克隆\n4. **补上防线**：提交前扫描、推送拦截、改用密钥管理系统\n\n密码一旦作废，第 3 步其实常常可以不做。', f: [
        { q: '仓库是私有的，也要作废吗？', a: '要。能看到仓库的人、流水线、备份、每个人的电脑上都有一份，说不清谁看到过。而且私有仓库将来也可能公开。' },
        { q: '怎么从根上避免？', a: '代码里只写「从哪里取」，不写值。本地放在被忽略的文件里，线上由密钥系统注入。更进一步，让流水线用[短期凭证](#ops-security)，最多一小时就自动失效，就算泄露也没多大用处。' },
      ] },
      { lv: 2, q: '同事说他昨天推的代码不见了，可能是怎么回事，怎么找回来？', a: '最常见的是有人变基以后强推，把他的提交盖掉了。提交没有消失，只是远程分支不再指着它：\n\n1. 他自己的电脑上一定还有，看 {git reflog} 或者本地分支\n2. 拿到编号，建一个新分支推上去，再合并\n\n之后把分支设成禁止强推，个人分支统一用 {--force-with-lease}。', f: [
        { q: '为什么 --force-with-lease 也可能不管用？', a: '它比较的是「远程现在的位置」和「我本地记录的远程位置」。如果编辑器在后台自动拉取过，本地记录已经更新成同事推的那个，比较就会通过。加上 {--force-if-includes}，还会检查那个提交有没有真的进过我的分支。' },
      ] },
      { lv: 1, q: 'Git 底层是怎么存储的？', a: '是一个==按内容找东西==的数据库。内容前面加上类型和长度，算出 SHA-1，就是它的编号：\n\n- blob 存文件内容，tree 存目录，commit 指向一个 tree 和父提交\n- 分支、标签是指向某个提交的小文件\n- 平时一个对象一个压缩文件，对象多了再打包，包里按差异压缩', f: [
        { q: 'SHA-1 不是已经被攻破了吗，Git 还安全吗？', a: '2017 年有人造出了两个内容不同、SHA-1 相同的文件。Git 对已知的这类攻击有专门的检测，日常使用没有影响。Git 早就支持 SHA-256 的仓库，计划在 3.0 里把==新建仓库的默认算法==换成 SHA-256。' },
        { q: '仓库越来越大，克隆很慢，怎么办？', a: '- 只要最近的历史：{git clone --depth 1}，流水线里常用\n- 历史都要，文件内容用到再下载：{git clone --filter=blob:none}\n- 大文件不要放进 Git，用 Git LFS 或者制品仓库；已经放进去的，要改写历史才能真正变小' },
      ] },
      { lv: 1, q: '功能上周还是好的，现在坏了，中间几百个提交，怎么最快找到原因？', a: '用 {git bisect}：告诉它一个好的、一个坏的，它每次切到正中间让你测，几百个提交不到十次就能定位。能写成脚本的话，{git bisect run} 全自动。', f: [
        { q: '中间有些提交编译不过，怎么办？', a: '{git bisect skip} 跳过，脚本里返回 125 效果一样。跳过太多，最后可能只能给出一个范围。根本的办法是保证合进主干的每个提交都通过了流水线。' },
        { q: '问题时有时无，还能用二分吗？', a: '直接用会被误导：碰巧没复现，就把坏的标成了好的，后面全错。要先让它稳定复现，比如在脚本里连跑 50 次，有一次失败就算坏。' },
      ] },
    ],
    refs: [
      ['Pro Git：Git 对象（自己算一遍哈希）', 'https://git-scm.com/book/zh/v2/Git-%E5%86%85%E9%83%A8%E5%8E%9F%E7%90%86-Git-%E5%AF%B9%E8%B1%A1'],
      ['Git 手册：git-reset 的几种模式', 'https://git-scm.com/docs/git-reset'],
      ['Git 手册：git-rebase，从上游变基中恢复', 'https://git-scm.com/docs/git-rebase#_recovering_from_upstream_rebase'],
      ['Git 手册：git-push 的 --force-with-lease', 'https://git-scm.com/docs/git-push'],
      ['Git 手册：git-reflog 与过期时间', 'https://git-scm.com/docs/git-reflog'],
      ['Git 手册：git-bisect', 'https://git-scm.com/docs/git-bisect'],
      ['Git 3.0 计划中的不兼容改动', 'https://git-scm.com/docs/BreakingChanges'],
      ['Git Flow 原文和作者 2020 年的说明', 'https://nvie.com/posts/a-successful-git-branching-model/'],
      ['GitHub 文档：从仓库里移除敏感数据', 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository'],
    ],
  });

  /* ---------- 真的 SHA-1 ---------- */
  const bytes = s => [...new TextEncoder().encode(s)];
  const sha1 = B => {
    const n = B.length, W = new Uint32Array(80), M = new Uint8Array((((n + 8) >> 6) + 1) * 64), dv = new DataView(M.buffer), R = (x, k) => (x << k) | (x >>> (32 - k)), K = [0x5A827999, 0x6ED9EBA1, 0x8F1BBCDC, 0xCA62C1D6]; M.set(B); M[n] = 0x80; dv.setUint32(M.length - 4, n * 8);
    let h = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    for (let i = 0; i < M.length; i += 64) {
      for (let t = 0; t < 80; t++) W[t] = t < 16 ? dv.getUint32(i + t * 4) : R(W[t - 3] ^ W[t - 8] ^ W[t - 14] ^ W[t - 16], 1); let [a, b, c, d, e] = h;
      for (let t = 0; t < 80; t++) { const f = t < 20 ? (b & c) | (~b & d) : t > 39 && t < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d, x = (R(a, 5) + f + e + K[Math.floor(t / 20)] + W[t]) | 0; e = d; d = c; c = R(b, 30); b = a; a = x; } h = [a, b, c, d, e].map((x, j) => (h[j] + x) | 0);
    }
    return h.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
  };
  const obj = (type, body) => sha1([...bytes(type + ' ' + body.length), 0, ...body]), unhex = h => h.match(/../g).map(x => parseInt(x, 16));
  const Obj = { blob: s => obj('blob', bytes(s)), tree: list => obj('tree', list.flatMap(([name, id]) => [...bytes('100644 ' + name), 0, ...unhex(id)])), commit: (tree, parent, msg, t) => obj('commit', bytes('tree ' + tree + '\n' + (parent ? 'parent ' + parent + '\n' : '') + 'author me <me@example.com> ' + t + ' +0800\ncommitter me <me@example.com> ' + t + ' +0800\n\n' + msg + '\n')) };

  CS.demo('ops-git-hash', {
    type: 'widget', model: Obj, title: '改一个字，哪些编号会变',
    intro: '编号是照着 Git 的规则现算的：类型、空格、长度、一个零字节，再加内容，一起做 SHA-1。内容末尾带一个换行。',
    mount(root) {
      const v = { a: 'hello!', b: 'world', m: '第一次' }, inp = (k, label) => { const i = el('input.w-text', { value: v[k], maxlength: 14, 'aria-label': label, autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', style: { width: '100%' }, oninput: () => { v[k] = i.value; draw(); } }); return [i, el('label', { style: { display: 'block', fontSize: '14px', color: 'var(--ink2)', lineHeight: 1.9 } }, label, i)]; };
      const [ia, la] = inp('a', '第二次提交里的 a.txt'), [ib, lb] = inp('b', '第二次提交里的 b.txt'), [im, lm] = inp('m', '第一次提交的说明'), pic = el('div', { style: { overflowX: 'auto', margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' });
      const set = (a, b, m) => { ia.value = v.a = a; ib.value = v.b = b; im.value = v.m = m; draw(); };
      const all = x => { const A1 = Obj.blob('hello\n'), B1 = Obj.blob('world\n'), T1 = Obj.tree([['a.txt', A1], ['b.txt', B1]]), C1 = Obj.commit(T1, '', x.m, 1700000000), A2 = Obj.blob(x.a + '\n'), B2 = Obj.blob(x.b + '\n'), T2 = Obj.tree([['a.txt', A2], ['b.txt', B2]]); return { A1, B1, T1, C1, A2, B2, T2, C2: Obj.commit(T2, C1, '第二次', 1700003600) }; }, base = all({ a: 'hello!', b: 'world', m: '第一次' });
      const draw = () => {
        const h = all(v), S = CS.S, svg = S('svg', { viewBox: '0 0 900 316', style: 'display:block;width:100%;min-width:640px;height:auto;font-family:var(--sans)' }), blobs = {}; [['hello', h.A1], ['world', h.B1], [v.a, h.A2], [v.b, h.B2]].forEach(([t, id]) => { blobs[id] = t; });
        const ids = Object.keys(blobs), by = i => (ids.length === 1 ? 172 : 86 + i * (172 / (ids.length - 1))), wire = (x1, y1, x2, y2, t, k) => { S('path', { d: 'M' + x1 + ' ' + y1 + 'C' + (x1 + x2) / 2 + ' ' + y1 + ' ' + (x1 + x2) / 2 + ' ' + y2 + ' ' + (x2 - 8) + ' ' + y2, fill: 'none', stroke: 'var(--ink3)', 'stroke-width': 1.8 }, svg); S('path', { d: 'M' + x2 + ' ' + y2 + 'l-10 -5v10z', fill: 'var(--ink3)' }, svg); if (t) S('text', { x: x1 + 7, y: y1 + (k ? 17 : -7), 'font-size': 13, fill: 'var(--ink2)', style: 'paint-order:stroke;stroke:var(--bg2);stroke-width:4px' }, svg).textContent = t; };
        const box = (x, y, w, a, id, tone, old) => { const ch = old && old !== id, g = S('g', { class: 't-' + (ch ? 'red' : tone) }, svg); S('rect', { x: x - w / 2, y: y - 27, width: w, height: 54, rx: 7, style: 'fill:var(--f);stroke:var(--e);stroke-width:1.6' }, g); S('text', { x, y: y - 6, 'text-anchor': 'middle', 'font-size': 14.5, 'font-weight': 700, style: 'fill:var(--x)' }, g).textContent = a + (ch ? '　变了' : ''); S('text', { x, y: y + 15, 'text-anchor': 'middle', 'font-size': 14, style: 'fill:var(--x);font-family:var(--mono)' }, g).textContent = id.slice(0, 10); };
        [['commit：封面', 130], ['tree：目录', 440], ['blob：文件内容', 760]].forEach(([t, x]) => { S('text', { x, y: 24, 'text-anchor': 'middle', 'font-size': 14, fill: 'var(--ink2)' }, svg).textContent = t; });
        S('path', { d: 'M130 214V126', fill: 'none', stroke: 'var(--ink3)', 'stroke-width': 1.8 }, svg); S('path', { d: 'M130 115l-5 10h10z', fill: 'var(--ink3)' }, svg); S('text', { x: 142, y: 176, 'font-size': 13, fill: 'var(--ink2)' }, svg).textContent = '父提交';
        const same = h.T1 === h.T2, ty2 = same ? 86 : 244; wire(225, 86, 345, 86); wire(225, 244, 345, ty2 + (same ? 14 : 0)); [[h.A1, 72, 'a.txt'], [h.B1, 100, 'b.txt']].forEach(([id, y, t], k) => wire(535, y, 665, by(ids.indexOf(id)), t, k)); if (!same) [[h.A2, 230, 'a.txt'], [h.B2, 258, 'b.txt']].forEach(([id, y, t], k) => wire(535, y, 665, by(ids.indexOf(id)), t, k));
        box(130, 86, 190, '第一次提交', h.C1, 'blue', base.C1); box(130, 244, 190, '第二次提交', h.C2, 'blue', base.C2); box(440, 86, 190, same ? '两次共用的目录' : '第一次的目录', h.T1, 'purple'); if (!same) box(440, 244, 190, '第二次的目录', h.T2, 'purple', base.T2); ids.forEach((id, i) => box(760, by(i), 190, blobs[id] === '' ? '（空）' : blobs[id], id, 'green', Object.values(base).includes(id) ? '' : 'x'));
        pic.textContent = ''; pic.append(svg); const n = ids.length;
        msg.innerHTML = CS.inline(v.m !== '第一次' && v.a === 'hello!' && v.b === 'world' ? '只改了第一次提交的说明，文件一个字没动。可是第二次提交里写着父亲的编号，==于是它也跟着换号==。变基就是这么回事。' : same ? '两次提交的文件完全一样，算出来的目录编号也一样，所以==只存了一份==。两个提交仍然不同，因为说明、时间、父提交不一样。' : n === 4 ? '两个文件都变了，对象库里一共 4 份内容。' : n === 2 ? '内容一样的文件，不管叫什么名字、在哪次提交里，==都只存一份==。四个文件名，只用了 2 份内容。' : n === 1 ? '四个文件名，内容全都一样，只存了 1 份。' : h.A1 === h.A2 || h.B1 === h.B2 ? '两次提交，每次两个文件，对象库里只存了 ' + n + ' 份内容：==没变的那个文件是共用的==。' : '有几个文件内容相同，所以只存了 ' + n + ' 份。');
      };
      root.append(el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: '10px 14px' } }, la, lb, lm), el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '12px' } }, el('button.c-btn', { onclick: () => set('hello', 'world', '第一次') }, '把 a.txt 改回去'), el('button.c-btn', { onclick: () => set('world', 'world', '第一次') }, '两个文件写成一样'), el('button.c-btn', { onclick: () => set('hello!', 'world', '最初') }, '改第一次提交的说明'), el('button.c-btn.t-red', { onclick: () => set('hello!', 'world', '第一次') }, '复原')), pic, msg); draw();
    },
  });

  /* ---------- 小 Git：只管提交图，不管冲突 ---------- */
  const Git = () => {
    const C = {}, G = { C, L: [], B: {}, H: 'main', at: null, log: [], orig: null, k: 0, n: 0 }, head = () => (G.H ? G.B[G.H] : G.at), one = id => id + ' ' + C[id].m;
    const anc = id => { const S = new Set(), q = [id]; while (q.length) { const x = q.pop(); if (x && !S.has(x)) { S.add(x); q.push(...C[x].p); } } return S; };
    const name = n => { const b = n.replace(/′+$/, ''), c = G.L.filter(x => C[x].n.replace(/′+$/, '') === b).length; return b + '′'.repeat(c); };
    const mk = (n, m, p, t, d) => { const id = sha1(bytes(m + p + t + G.k++)).slice(0, 7); C[id] = { id, n, m, p, t, d }; G.L.push(id); return id; };
    const move = (id, why) => { if (G.H) G.B[G.H] = id; else G.at = id; G.log.unshift([id, why]); };
    const put = (t, [add, del]) => { const n = t.filter(x => !del.includes(x)).concat(add.filter(x => !t.includes(x))); return n.slice().sort().join() === t.slice().sort().join() ? null : n; };
    const base = (a, b) => { const A = anc(a), c = [...anc(b)].filter(x => A.has(x)); return c.filter(x => !c.some(y => y !== x && anc(y).has(x))); };
    const mix = (b, o, t) => [...new Set([...o, ...t])].filter(x => { const O = o.includes(x), T = t.includes(x); return O === T ? O : O === b.includes(x) ? T : O; });
    const rev = r => {
      const m = /^(.+?)((?:[~^]\d*)*)$/.exec(r || ''); if (!m) return null; const q = /^(?:HEAD|@)?@\{(\d+)\}$/.exec(m[1]), nm = m[1].replace(/'/g, '′'); let id = m[1] === 'HEAD' || m[1] === '@' ? head() : q ? (G.log[+q[1]] || [])[0] : m[1] === 'ORIG_HEAD' ? G.orig : G.B[m[1]] || G.L.find(x => C[x].n === nm) || (m[1].length > 3 && G.L.find(x => x.startsWith(m[1])));
      for (const [, op, k] of m[2].matchAll(/([~^])(\d*)/g)) { const n = k === '' ? 1 : +k; if (op === '^') { if (n && id) id = C[id].p[n - 1]; } else for (let i = 0; i < n && id; i++) id = C[id].p[0]; } return id || null;
    };
    const no = (out, tip) => ({ out, tip, bad: true }), miss = r => no("fatal: ambiguous argument '" + r + "': unknown revision", '找不到「' + r + '」。可以写分支名、{HEAD~1}、编号，或者图上的代号，比如 C4。');
    const go = (b, id, r) => { const was = G.H || G.at; if (b) { G.H = b; G.at = null; } else { G.H = ''; G.at = id; } G.log.unshift([head(), 'checkout: moving from ' + was + ' to ' + (b || r)]); };
    const list = (from, not) => { const X = anc(not), out = [], seen = new Set(), f = id => { if (!id || seen.has(id) || X.has(id)) return; seen.add(id); C[id].p.forEach(f); out.push(id); }; f(from); return out; };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const run = raw => {
      const a = (raw.trim().match(/"[^"]*"|'[^']*'|\S+/g) || []).map(x => x.replace(/^(["'])(.*)\1$/, '$2')); if (!a.length) return null; if (a[0] !== 'git') return no(a[0] + ': command not found', '这里只认 {git} 开头的命令。');
      const c = a[1], F = a.slice(2).filter(x => x.startsWith('-')), A = a.slice(2).filter(x => !x.startsWith('-')), has = (...x) => x.some(y => F.includes(y)), h = head(), cur = G.H || 'HEAD';
      if (c === 'commit') {
        const i = a.findIndex(x => /^-a?m$/.test(x)), m = i > 0 ? a[i + 1] : ''; if (i > 0 && !m) return no("error: switch `m' requires a value", '{-m} 后面要跟说明。');
        if (has('--amend')) { const o = C[h], id = mk(name(o.n), m || o.m, o.p, o.t, o.d); move(id, 'commit (amend): ' + (m || o.m)); return { out: '[' + (G.H || 'detached HEAD') + ' ' + id + '] ' + (m || o.m), tip: '不是修改，是==重做了一个新的==，编号从 ' + h + ' 变成 ' + id + '。旧的那个没人指着了。' }; }
        const n = 'C' + ++G.n, id = mk(n, m || n, h ? [h] : [], (h ? C[h].t : []).concat(n), [[n], []]); move(id, (h ? 'commit: ' : 'commit (initial): ') + (m || n)); return { out: '[' + (G.H || 'detached HEAD') + ' ' + id + '] ' + (m || n), tip: G.H ? '多了一个提交，{' + G.H + '} 往前挪一格。别的分支一动不动。' : '提交成功了，可是==没有任何分支跟着走==。切走之前记得 {git switch -c 新分支}。' };
      }
      if (c === 'branch') {
        if (has('-d', '-D', '--delete')) { const b = A[0]; if (!G.B[b]) return no("error: branch '" + b + "' not found"); if (b === G.H) return no("error: cannot delete branch '" + b + "' used by worktree", '人还站在这个分支上，先切到别的分支。'); if (!has('-D') && !anc(h).has(G.B[b])) return no("error: the branch '" + b + "' is not fully merged", '它上面还有没合并的提交。确定不要了，用 {-D}。'); const id = G.B[b]; delete G.B[b]; return { out: 'Deleted branch ' + b + ' (was ' + id + ').', tip: '撕掉的只是便利贴，==提交还在==。记住 ' + id + '，随时能用 {git branch ' + b + ' ' + id + '} 贴回来。' }; }
        if (!A.length) return { out: (G.H ? [] : ['* (HEAD detached at ' + h + ')']).concat(Object.keys(G.B).sort().map(b => (b === G.H ? '* ' : '  ') + b)).join('\n'), tip: '带星号的是当前分支。' }; const b = A[0], id = A[1] ? rev(A[1]) : h; if (!id) return miss(A[1]); if (G.B[b]) return no("fatal: a branch named '" + b + "' already exists"); if (!/^[\w][\w./-]{0,11}$/.test(b)) return no("fatal: '" + b + "' is not a valid branch name", '这里的分支名用英文，不超过 12 个字符。'); G.B[b] = id; return { out: '', tip: '在 ' + C[id].n + ' 上贴了一张新的便利贴。==你还站在 {' + cur + '} 上==，没有跟着过去。' };
      }
      if (c === 'switch' || c === 'checkout') {
        if (has('-c', '-b')) { const b = A[0], id = A[1] ? rev(A[1]) : h; if (!b) return no('fatal: missing branch name'); if (!id) return miss(A[1]); if (G.B[b]) return no("fatal: a branch named '" + b + "' already exists"); if (!/^[\w][\w./-]{0,11}$/.test(b)) return no("fatal: '" + b + "' is not a valid branch name", '这里的分支名用英文，不超过 12 个字符。'); G.B[b] = id; go(b); return { out: "Switched to a new branch '" + b + "'", tip: '新建分支并且站上去，接下来的提交都跟着 {' + b + '} 走。' }; }
        const r = A[0]; if (!r) return no('fatal: missing branch or commit argument'); if (G.B[r] && !has('--detach')) { if (r === G.H) { go(r); return { out: "Already on '" + r + "'", tip: '本来就在这个分支上。' }; } go(r); return { out: "Switched to branch '" + r + "'", tip: '{HEAD} 改成指向 {' + r + '}，工作目录换成它的样子。提交一个都没动。' }; }
        const id = rev(r); if (!id) return no(c === 'switch' ? 'fatal: invalid reference: ' + r : "error: pathspec '" + r + "' did not match any file(s) known to git"); if (c === 'switch' && !has('--detach', '-d')) return no("fatal: a branch is expected, got commit '" + r + "'", '{switch} 默认只认分支，防止你不小心进入分离状态。真要看这个提交，加上 {--detach}。'); const det = !G.H, o = C[h]; go('', id, r); return { out: (det ? 'Previous HEAD position was ' + one(o.id) + '\n' : '') + 'HEAD is now at ' + one(id), tip: '现在是**分离头指针**：{HEAD} 直接贴在提交上。随便看可以，在这里提交的话，没有分支会跟着走。' };
      }
      if (c === 'merge') {
        const r = A[0], t = rev(r); if (!t) return no("merge: " + r + " - not something we can merge"); if (has('--squash')) return no('', '压缩合并在下一个演示里。这里先试试普通的合并。'); if (anc(h).has(t)) return { out: 'Already up to date.', tip: '{' + r + '} 上的提交，这里全都有了，什么都不用做。' };
        if (anc(t).has(h) && !has('--no-ff')) { G.orig = h; move(t, 'merge ' + r + ': Fast-forward'); return { out: 'Updating ' + h + '..' + t + '\nFast-forward', tip: '**快进**：{' + cur + '} 自己没有新提交，所以==只要把便利贴往前挪==，没有产生合并提交。' }; } G.orig = h;
        const b = base(h, t); if (!b.length) return no('fatal: refusing to merge unrelated histories', '两边没有共同的祖先，Git 不肯合。'); const id = mk('M' + (G.L.filter(x => C[x].p.length > 1).length + 1), "Merge " + (G.B[r] ? 'branch' : 'commit') + " '" + r + "'" + (G.H && G.H !== 'main' ? ' into ' + G.H : G.H ? '' : ' into HEAD'), [h, t], mix(C[b[0]].t, C[h].t, C[t].t), null); G.crossed = b.length > 1; move(id, 'merge ' + r + ": Merge made by the 'ort' strategy."); return { out: "Merge made by the 'ort' strategy.", tip: '两边都有新提交，于是生成一个==有两个父亲==的合并提交。{' + cur + '} 往前走了，{' + r + '} 还在原地。' };
      }
      if (c === 'rebase') {
        const r = A[0], u = rev(r); if (!u) return no("fatal: invalid upstream '" + r + "'"); const L = list(h, u), up = anc(h).has(u), pic = L.filter(x => C[x].p.length < 2); if (up && pic.length === L.length) return { out: (G.H ? 'Current branch ' + G.H : 'HEAD') + ' is up to date.', tip: '已经接在 {' + r + '} 后面了，不用动。' };
        const theirs = list(u, h).map(x => C[x].d).filter(Boolean), b0 = G.H; G.orig = h; G.H = ''; G.at = u; G.log.unshift([u, 'rebase (start): checkout ' + r]); let k = 0; for (const x of pic) { const o = C[x]; if (theirs.some(d => same(d, o.d))) continue; const w = put(C[G.at].t, o.d); if (!w) continue; if (o.p[0] === G.at) { G.at = x; continue; } const id = mk(name(o.n), o.m, [G.at], w, o.d); G.at = id; G.log.unshift([id, 'rebase (pick): ' + o.m]); k++; }
        if (b0) { G.B[b0] = G.at; G.H = b0; G.at = null; G.log.unshift([G.B[b0], 'rebase (finish): returning to refs/heads/' + b0]); } return { out: 'Successfully rebased and updated ' + (b0 ? 'refs/heads/' + b0 : 'detached HEAD') + '.', tip: k ? '在 {' + r + '} 的后面，照着原样==重做了 ' + k + ' 个提交==，编号都是新的。旧的那几个还在，只是没人指着了。' : '没有需要重做的提交，{' + cur + '} 直接挪到了 {' + r + '} 的位置。' };
      }
      if (c === 'reset') { const r = A[0] || 'HEAD', id = rev(r); if (!id) return miss(r); const lost = [...anc(h)].filter(x => !anc(id).has(x)).length; G.orig = h; move(id, 'reset: moving to ' + r); return { out: has('--hard') ? 'HEAD is now at ' + one(id) : '', tip: (lost ? '{' + cur + '} 往回挪，' + (lost > 1 ? lost + ' 个提交' : '1 个提交') + '从历史里消失了。' : '{' + cur + '} 挪到了 ' + C[id].n + '。') + (lost ? '变灰的还能找回来：{git reflog}。' : '') + (has('--hard') ? '' : '（这里只画提交图，暂存区和工作区的区别看后面的演示。）') }; }
      if (c === 'revert') {
        const r = A.filter(x => !(has('-m') && x === '1'))[0], id = rev(r); if (!id) return miss(r); const o = C[id]; let d; if (o.p.length > 1) { if (!has('-m')) return no('error: commit ' + id + ' is a merge but no -m option was given.', '合并提交有两个父亲，要告诉 Git 以哪一边为准：{git revert -m 1 ' + o.n + '}。'); const p = C[o.p[0]].t; d = [p.filter(x => !o.t.includes(x)), o.t.filter(x => !p.includes(x))]; } else d = [o.d[1], o.d[0]];
        const w = put(C[h].t, d); if (!w) return no('', C[id].n + ' 的改动本来就不在当前这份代码里，没有东西可撤。'); const m = /^Revert "/.test(o.m) ? o.m.replace('Revert', 'Reapply') : 'Revert "' + o.m + '"', nid = mk(name('撤' + o.n.replace(/′+$/, '')), m, [h], w, d); move(nid, 'revert: ' + m); return { out: '[' + (G.H || 'detached HEAD') + ' ' + nid + '] ' + m, tip: '==加了一个反向的提交==，历史没有变短。' + o.n + ' 还在历史里，但它的改动已经不在当前代码里了。' };
      }
      if (c === 'cherry-pick') { const outs = []; let tip = ''; if (!A.length) return no('usage: git cherry-pick <commit>...'); for (const r of A) { const id = rev(r); if (!id) return miss(r); const o = C[id]; if (o.p.length > 1) return no('error: commit ' + id + ' is a merge but no -m option was given.'); const w = put(C[head()].t, o.d); if (!w) return no('The previous cherry-pick is now empty', o.n + ' 的改动这里已经有了，再搬一次是空的。Git 会停下来问你要不要。'); const nid = mk(name(o.n), o.m, [head()], w, o.d); move(nid, 'cherry-pick: ' + o.m); outs.push('[' + (G.H || 'detached HEAD') + ' ' + nid + '] ' + o.m); tip = '把 ' + o.n + ' 的==改动==在这里重做了一遍，得到新提交 ' + C[nid].n + '。原来那个还在原地。'; } return { out: outs.join('\n'), tip }; }
      if (c === 'reflog') return { out: G.log.map(([id, w], i) => id + ' HEAD@{' + i + '}: ' + w).join('\n'), tip: '{HEAD} 每动一次就记一行，最上面是现在。想回到哪一行，就 {git reset --hard HEAD@{行号}}。', long: 1 };
      if (c === 'log') { const out = [], seen = new Set(), q = [h]; while (q.length) { q.sort((x, y) => G.L.indexOf(y) - G.L.indexOf(x)); const x = q.shift(); if (seen.has(x)) continue; seen.add(x); const w = (x === h ? [G.H ? 'HEAD -> ' + G.H : 'HEAD'] : []).concat(Object.keys(G.B).filter(b => G.B[b] === x && b !== G.H)); out.push(x + (w.length ? ' (' + w.join(', ') + ')' : '') + ' ' + C[x].m); q.push(...C[x].p); } return { out: out.join('\n'), tip: '从当前提交出发，沿着父亲一路往回。==别的分支上的提交，这里看不到==。', long: 1 }; }
      if (c === 'status') return { out: (G.H ? 'On branch ' + G.H : 'HEAD detached at ' + h) + '\nnothing to commit, working tree clean', tip: '这里每次提交会自动带上一处新改动，不用自己改文件。' };
      if (c === 'add') return { out: '', tip: '这里不用 {add}，每次 {git commit} 会自动带上一处新改动。' }; if (/^(push|pull|fetch|clone|remote)$/.test(c)) return no('', '这里只有本地仓库，没有远程。');
      return no("git: '" + c + "' is not a git command. See 'git --help'.", '支持 commit、branch、switch、merge、rebase、reset、revert、cherry-pick、reflog、log。');
    };
    const lay = () => {
      const dep = {}, pos = {}, used = {}, live = new Set(); [...Object.values(G.B), head()].forEach(x => anc(x).forEach(y => live.add(y))); G.L.forEach(id => { dep[id] = C[id].p.length ? Math.max(...C[id].p.map(p => dep[p])) + 1 : 0; });
      const put = (x, ln) => { const ch = []; while (x && !pos[x]) { ch.push(x); x = C[x].p[0]; } while (ch.some(c => used[dep[c] + ',' + ln])) ln++; ch.forEach(c => { pos[c] = [dep[c], ln]; used[dep[c] + ',' + ln] = 1; }); };
      put(G.B.main, 0); Object.keys(G.B).forEach(b => put(G.B[b], 1)); put(head(), 1); const R = G.L.slice().reverse(); R.filter(x => live.has(x)).forEach(x => put(x, 1)); R.forEach(x => put(x, 1)); return { pos, live };
    };
    return Object.assign(G, { run, head, anc, lay, rev });
  };
  const START = ['git commit', 'git commit', 'git switch -c feat', 'git commit', 'git commit', 'git switch main', 'git commit'];
  const has = (G, b, ...x) => x.every(y => G.C[G.B[b]].t.includes(y));
  const TASK = [
    ['随便玩', START, '左边是老的，右边是新的，箭头指向父提交。想试什么就敲什么。', () => false, []],
    ['1 合并', START, '把 {feat} 合进 {main}，留下「这里合过一次」的痕迹。', G => G.C[G.B.main].p.length > 1 && has(G, 'main', 'C3', 'C4', 'C5'), ['git merge feat'], '合并提交有两个父亲，两条线的历史都原样留着。'],
    ['2 拉直', START, '让 {main} 上有全部五个改动，而且历史是一条直线，没有岔路。', G => has(G, 'main', 'C1', 'C2', 'C3', 'C4', 'C5') && [...G.anc(G.B.main)].every(x => G.C[x].p.length < 2), ['git switch feat', 'git rebase main', 'git switch main', 'git merge feat'], '先让 feat 接到 main 后面，再让 main 快进过去。原来的 C3、C4 还在，变灰了。'],
    ['3 找回来', START.concat('git commit', 'git commit', 'git reset --hard HEAD~2'), '刚才手滑，执行了 {git reset --hard HEAD~2}，{main} 上少了 C6 和 C7。把它们找回来。', G => has(G, 'main', 'C5', 'C6', 'C7'), ['git reflog', 'git reset --hard HEAD@{1}'], '提交过的东西很难真的丢，==reflog 记着 HEAD 去过的每个地方==。'],
    ['4 只要一个', START, 'C4 修好了一个线上问题，可是 C3 还没写完。只把 C4 搬到 {main}，不要 C3。', G => has(G, 'main', 'C4', 'C5') && !has(G, 'main', 'C3'), ['git cherry-pick C4'], '线上急修常用这一招。main 上的是一个新提交，和 feat 上的 C4 编号不同。'],
    ['5 撤回', START, 'C2 有问题。可是 {main} 已经推上去了，大家都在用。撤掉 C2 的改动，==不许改历史==。', G => !has(G, 'main', 'C2') && [...G.anc(G.B.main)].some(x => G.C[x].n === 'C5'), ['git revert C2'], '历史只增不减，别人拉取的时候什么意外都不会发生。'],
  ];

  CS.demo('ops-git-play', {
    type: 'widget', model: Git, tasks: TASK, title: '一个能敲命令的小 Git',
    intro: '点按钮，或者自己输入后按回车。为了好敲，可以用图上的代号（比如 C4）代替编号，真的 Git 里要写编号。',
    mount(root) {
      const mono = { fontFamily: 'var(--mono)', fontSize: '13px' }, bar = el('div.w-chips', { style: { marginBottom: '10px' } }), goal = el('p', { style: { margin: '0 0 10px', lineHeight: 1.7 } }), svg = CS.S('svg', { role: 'img', 'aria-label': '提交图' }), wrap = el('div.d-stage', { style: { border: '1px solid var(--rule)', borderRadius: '8px' } }), have = el('p', { style: { margin: '10px 0', fontSize: '14.5px', color: 'var(--ink2)', lineHeight: 1.9 } }), msg = el('div.w-msg', { 'aria-live': 'polite', style: { margin: '0 0 12px' } }), term = el('pre', { style: { margin: '12px 0', padding: '10px 12px', height: '138px', overflow: 'auto', background: 'var(--bg2)', border: '1px solid var(--rule)', borderRadius: '6px', font: '13px/1.6 var(--mono)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }, tabindex: 0, 'aria-label': '终端输出' });
      wrap.append(el('div.d-svg', svg)); wrap.style.setProperty('--minw', '620px'); const sc = new CS.Scene(svg, 900, 330), TONE = ['blue', 'orange', 'green', 'purple', 'yellow']; let G, T = 0, box = {}, tag = {}, hist = [], used = 0, done = false, seq = 0, tone = {};
      const X = c => 66 + c * 108, Y = l => 104 + l * 98, reach = b => G.anc(G.B[b]);
      const edges = P => { sc.back.textContent = ''; G.L.forEach(id => G.C[id].p.forEach(p => { const [a, la] = P.pos[id], [b, lb] = P.pos[p], x = X(a), y = Y(la), u = X(b), w = Y(lb), g = CS.S('g', { opacity: P.live.has(id) ? 1 : 0.35 }, sc.back), left = la <= lb; CS.S('path', { d: la === lb ? 'M' + (x - 42) + ' ' + y + 'H' + (u + 52) : la < lb ? 'M' + x + ' ' + (y + 23) + 'C' + x + ' ' + w + ' ' + x + ' ' + w + ' ' + (u + 52) + ' ' + w : 'M' + (x - 42) + ' ' + y + 'C' + u + ' ' + y + ' ' + u + ' ' + y + ' ' + u + ' ' + (w + 34), fill: 'none', stroke: 'var(--ink3)', 'stroke-width': 2 }, g); CS.S('path', { d: left ? 'M' + (u + 43) + ' ' + w + 'l11 -5.5v11z' : 'M' + u + ' ' + (w + 24) + 'l-5.5 11h11z', fill: 'var(--ink3)' }, g); })); };
      const draw = async () => {
        const me = ++seq, P = G.lay(), cols = Math.max(...G.L.map(x => P.pos[x][0])), lanes = Math.max(2, ...G.L.map(x => P.pos[x][1])); sc.size(Math.max(784, X(cols) + 70), Y(lanes) + 74); Object.keys(G.B).forEach(b => { if (!tone[b]) tone[b] = TONE.find(t => !Object.values(tone).includes(t)) || 'gray'; }); const own = id => { const L = ['main'].concat(Object.keys(G.B)).filter(b => G.B[b] && reach(b).has(id)); return L.length ? tone[L[0]] : P.live.has(id) ? 'gray' : 'gray'; };
        sc.back.textContent = ''; const jobs = []; for (const id in box) if (!G.C[id]) { box[id].remove(); delete box[id]; } G.L.forEach(id => { const [c, l] = P.pos[id], x = X(c), y = Y(l), t = own(id), o = P.live.has(id) ? 1 : 0.42; if (!box[id]) { box[id] = sc.box(x, y, 84, 46, { label: G.C[id].n, sub: id, tone: t, size: 15, subSize: 12.5, subMono: true }); box[id].set({ o }); if (!sc.instant) jobs.push(box[id].pop(260)); } else { box[id].tone(t); jobs.push(box[id].to({ x, y, o }, 320)); } });
        const at = {}, want = Object.keys(G.B).map(b => [b, G.B[b], b === G.H ? 'HEAD → ' + b : b]).concat(G.H ? [] : [['', G.at, 'HEAD']]); for (const k in tag) if (!want.some(w => w[0] === k && w[2] === tag[k].t)) { tag[k].n.remove(); delete tag[k]; }
        want.sort((p, q) => (q[0] === G.H) - (p[0] === G.H)).forEach(([k, id, t]) => { const [c, l] = P.pos[id], i = (at[id] = (at[id] || 0) + 1) - 1, x = X(c), y = l ? Y(l) + 41 + i * 27 : Y(l) - 41 - i * 27; if (!tag[k]) { tag[k] = { t, n: sc.chip(x, y, t, { tone: k ? tone[k] : 'yellow', size: 13.5 }) }; if (!sc.instant) jobs.push(tag[k].n.pop(260)); } else jobs.push(tag[k].n.to({ x, y }, 380)); });
        have.innerHTML = CS.inline('当前这份代码里有这些改动：' + G.C[G.head()].t.map(x => '**' + x + '**').join('、')); await Promise.all(jobs); if (me === seq && !sc.dead) edges(P);
      };
      const type = (c, quiet) => { const r = G.run(c); if (!r) return; hist.push('$ ' + c + (r.out ? '\n' + r.out : '')); if (!quiet && !r.bad) used++; if (G.L.length > 22) { msg.innerHTML = CS.inline('提交太多，画不下了。点「重来」再开始。'); } else msg.innerHTML = CS.inline(r.tip || (r.bad ? '命令没有成功，什么都没改变。' : '')); if (!done && !quiet && TASK[T][3](G)) { done = true; msg.innerHTML += '<br>' + CS.inline('✅ **做到了**，用了 ' + used + ' 条命令。' + TASK[T][5]); bar.children[T].style.boxShadow = 'inset 0 -3px 0 var(--ok)'; } term.textContent = hist.slice(-14).join('\n'); term.scrollTop = /reflog|log/.test(c) ? term.scrollHeight - Math.max(term.clientHeight, ((r.out || '').split('\n').length + 1.6) * 21) : 1e6; if (G.L.length <= 22) draw(); };
      const start = i => { T = i; G = Git(); hist = []; used = 0; done = false; tone = { main: 'blue', feat: 'orange' }; Object.values(box).forEach(n => n.remove()); Object.values(tag).forEach(t => t.n.remove()); box = {}; tag = {}; TASK[i][1].forEach(c => G.run(c)); [...bar.children].forEach((b, j) => b.setAttribute('aria-pressed', String(j === i))); goal.innerHTML = CS.inline((i ? '**任务**：' : '') + TASK[i][2]); msg.innerHTML = CS.inline(i ? '先自己试，实在想不出来再看答案。' : '蓝色的提交在 {main} 上，橙色的只在 {feat} 上，灰色的没有分支指着。'); hist = ['# 开局已经敲过：' + (i === 3 ? '……' : 'git commit 两次，git switch -c feat，git commit 两次，git switch main，git commit')]; if (i === 3) hist = ['$ git reset --hard HEAD~2\nHEAD is now at ' + G.head() + ' C5']; term.textContent = hist.join('\n'); ans.hidden = !i; sc.instant = true; draw(); setTimeout(() => { sc.instant = CS.reduced(); }, 0); };
      const ans = el('button.c-btn.t-green', { onclick: async () => { const t = T; start(t); ans.disabled = true; for (const c of TASK[t][4]) { await new Promise(r => setTimeout(r, 650)); if (sc.dead || T !== t) break; type(c); } ans.disabled = false; } }, '看答案'), inp = el('input.w-text', { placeholder: '自己输入，比如 git switch -c fix', 'aria-label': '输入 Git 命令', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', style: { fontFamily: 'var(--mono)', width: '100%' }, onkeydown: e => { if (e.key === 'Enter' && !e.isComposing) { type(inp.value.replace(/[“”]/g, '"').replace(/[‘’]/g, "'")); inp.value = ''; } } });
      TASK.forEach((t, i) => bar.append(el('button', { type: 'button', 'aria-pressed': 'false', style: { fontFamily: 'var(--sans)' }, onclick: () => start(i) }, t[0])));
      root.append(bar, goal, wrap, have, msg, el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, ['git commit', 'git switch main', 'git switch feat', 'git merge feat', 'git rebase main', 'git cherry-pick C4', 'git revert C2', 'git reset --hard HEAD~1', 'git reset --hard HEAD@{1}', 'git reflog', 'git log'].map(c => el('button.c-btn', { style: mono, onclick: () => type(c) }, c)), ans, el('button.c-btn.t-red', { onclick: () => start(T) }, '重来')), term, inp); start(0); return () => sc.destroy();
    },
  });

  /* ---------- 三种合法 ---------- */
  CS.demo('ops-merge-rebase', {
    title: '两条线，怎么合成一条', size: [980, 430], minW: 720,
    options: [{ key: 'k', label: '做法', choices: [['merge', '合并'], ['rebase', '变基'], ['squash', '压缩'], ['conf', '冲突怎么判断']] }],
    setup(s, o) {
      if (o.k === 'conf') { s.d.tb = s.table(40, 60, { title: '同一个配置文件里，隔得很远的四处', cols: [{ w: 150, t: '哪一处', mono: false }, { w: 160, t: '共同祖先' }, { w: 160, t: 'main' }, { w: 160, t: 'feat' }, { w: 250, t: '合并结果', mono: false }], min: 4, rh: 46, size: 16 }); s.n.why = s.text(490, 350, '', { size: 18, weight: 700 }); s.n.sub = s.text(490, 384, '', { size: 15, cls: 'mut' }); return; }
      s.text(30, 122, 'main', { size: 15, weight: 700, tone: 'blue', anchor: 'start' }); s.text(30, 262, 'feat', { size: 15, weight: 700, tone: 'orange', anchor: 'start' }); s.c = (k, x, y, tone, sub) => { const n = s.box(x, y, 82, 50, { label: k, sub, tone, size: 17, subMono: true, subSize: 13 }); s.n[k] = n; return n; }; s.to = (a, b, tone) => { const A = s.n[a], B = s.n[b], sy = A.y === B.y; return s.arrow(sy ? [A.x - 41, A.y] : A.y > B.y ? [A.x - 41, A.y - 12] : [A.x - 41, A.y + 12], sy ? [B.x + 41, B.y] : A.y > B.y ? [B.x + 30, B.y + 25] : [B.x + 41, B.y - 10], { tone: tone || 'gray', ms: 260, pad: 3 }); };
      s.c('A', 150, 116, 'blue', 'a1f0'); s.c('B', 280, 116, 'blue', 'b27c'); s.c('C', 410, 116, 'blue', 'c93e'); s.c('D', 410, 256, 'orange', 'd05a'); s.c('E', 540, 256, 'orange', 'e8b1'); s.n.m = s.chip(410, 66, 'main', { tone: 'blue', size: 15 }); s.n.f = s.chip(540, 306, 'feat', { tone: 'orange', size: 15 }); s.n.t = s.text(490, 382, '', { size: 17, weight: 700 });
    },
    steps: o => {
      const net = async s => { for (const [a, b] of [['B', 'A'], ['C', 'B'], ['D', 'B'], ['E', 'D']]) await s.to(a, b); };
      const same = { t: '两边都往前走了', d: '从 B 分出去以后，你在 {feat} 上提交了 D、E，同事在 {main} 上提交了 C。箭头指向==父提交==：每个提交只记得自己从哪来。', run: net };
      if (o.k === 'merge') return [same,
        { t: '先找共同祖先', d: '从两边一路往回走，第一个碰上的就是 B。有了它，才能分清==每一处改动是谁做的==。', async run(s) { await s.n.C.pulse(1); await s.n.E.pulse(1); s.n.B.tone('yellow'); await s.n.B.pulse(2); s.n.t.label('共同祖先：B'); } },
        { t: '生成一个合并提交，它有两个父亲', d: '第一个父亲是 {main} 原来的位置 C，第二个是 {feat} 的 E。{main} 挪到 M，{feat} 不动。', async run(s) { s.n.B.tone('blue'); const m = s.c('M', 670, 116, 'green', 'f3d9'); if (!s.instant) await m.pop(); await s.to('M', 'C', 'blue'); await s.to('M', 'E', 'orange'); await s.n.m.to({ x: 670 }, 500); s.n.t.label('M 有两个父亲：C 和 E'); } },
        { t: '历史原样保留', d: 'C、D、E 的编号一个都没变，谁在什么时候写的，清清楚楚。代价是分支一多，历史图会很乱。', async run(s) { for (const k of ['A', 'B', 'C', 'D', 'E']) if (!s.instant) s.n[k].pulse(1, 1.08); s.n.t.label('原来的编号都没有变'); } },
        { t: '想撤掉整个功能，撤一个提交就行', d: '{git revert -m 1 f3d9}：以第一个父亲为准，把 D、E 带来的改动一起撤掉。==以后再合并这个分支，这些改动不会自己回来==，要先撤掉那次撤销。', async run(s) { const r = s.c('撤M', 800, 116, 'red', '0a6c'); if (!s.instant) await r.pop(); await s.to('撤M', 'M', 'red'); await s.n.m.to({ x: 800 }, 400); s.n.t.label('一个反向提交，撤掉整个分支'); } }];
      if (o.k === 'rebase') return [same,
        { t: '把 D、E 的改动取下来', d: '站在 {feat} 上执行 {git rebase main}。Git 先列出「{feat} 有而 {main} 没有」的提交：D 和 E，==记下它们各自改了什么==。', async run(s) { s.n.d1 = s.chip(700, 230, 'D 改了什么', { tone: 'yellow', size: 14.5 }); s.n.d2 = s.chip(700, 268, 'E 改了什么', { tone: 'yellow', size: 14.5 }); if (!s.instant) { s.n.d1.pop(); await s.n.d2.pop(); } } },
        { t: '在 C 的后面，一个一个重做', d: '先重做 D，得到 D′；再重做 E，得到 E′。内容一样，==可是父亲不同、时间不同，所以编号是新的==。每一步都可能冲突，都要停下来解决。', async run(s) { for (const [k, x, p, d, id] of [['D′', 540, 'C', 'd1', '7c41'], ['E′', 670, 'D′', 'd2', '92ae']]) { await s.n[d].to({ x, y: 116 }, 520); s.n[d].remove(); const n = s.c(k, x, 116, 'orange', id); if (!s.instant) await n.pop(); await s.to(k, p, 'orange'); } } },
        { t: 'feat 贴到新的提交上', d: '旧的 D、E 没有被删除，只是没有分支指着它们了。{git reflog} 里还查得到，后悔了随时能回去。', async run(s) { await s.n.f.to({ x: 670, y: 166 }, 600); s.n.D.tone('gray').dim(0.4); s.n.E.tone('gray').dim(0.4); s.n.t.label('旧的 D、E 还在，只是没人指着了'); } },
        { t: 'main 快进过去，一条直线', d: '回到 {main} 执行 {git merge feat}：{main} 没有自己的新提交，==只要把便利贴往前挪==，不产生合并提交。', async run(s) { await s.n.m.to({ x: 670 }, 700); s.n.t.label('A → B → C → D′ → E′，没有岔路'); } },
        { t: '如果同事已经拉走了旧的 D、E', d: '他在旧的 E 后面写了 F，一推上来，旧的 D、E 又跟着回来了，==同样的改动出现两遍==。所以：别人可能在用的提交，不要变基。', async run(s) { s.n.D.tone('red').dim(1); s.n.E.tone('red').dim(1); const f = s.c('F', 670, 256, 'red', '3b0d'); if (!s.instant) await f.pop(); await s.to('F', 'E', 'red'); s.n.t.label('D 和 D′、E 和 E′，两份一样的改动').tone('red'); } }];
      if (o.k === 'squash') return [same,
        { t: '把 D、E 的改动合成一份', d: '{git merge --squash feat}：把 {feat} 上所有的改动加起来，放进暂存区。这时还没有提交。', async run(s) { s.n.d1 = s.chip(540, 190, 'D + E 的全部改动', { tone: 'yellow', size: 14.5 }); if (!s.instant) await s.n.d1.pop(); } },
        { t: '提交成一个点', d: 'S 只有==一个父亲== C。主干上一个合并请求就是一个提交，历史很干净，「改一下」「再改一下」都不见了。', async run(s) { await s.n.d1.to({ y: 116 }, 400); s.n.d1.remove(); const n = s.c('S', 540, 116, 'green', '61f7'); if (!s.instant) await n.pop(); await s.to('S', 'C', 'blue'); await s.n.m.to({ x: 540 }, 400); s.n.t.label('S 只有一个父亲，和 feat 没有任何连线'); } },
        { t: 'Git 不知道 feat 已经合过了', d: 'S 和 D、E 之间没有连线，所以 {git branch -d feat} 会拒绝，说它还没合并。', async run(s) { s.n.D.tone('yellow'); s.n.E.tone('yellow'); if (!s.instant) await s.n.f.shake(); s.n.t.label('error: the branch \'feat\' is not fully merged').tone('red'); } },
        { t: '在旧分支上继续写，会再冲突一次', d: '再加一个 F 然后合并，共同祖先仍然是 B，D、E 的改动又要重新比一遍。==压缩合并以后，这个分支就该删掉==，下一个功能从 {main} 重新拉。', async run(s) { const f = s.c('F', 670, 256, 'red', '3b0d'); if (!s.instant) await f.pop(); await s.to('F', 'E', 'red'); await s.n.f.to({ x: 670 }, 300); s.n.B.tone('yellow'); if (!s.instant) await s.n.B.pulse(1); s.n.t.label('共同祖先还是 B，D、E 要再比一遍').tone(null); } }];
      const row = (a, b, c, d, e, tone, w, sub) => async s => { const r = s.d.tb.add([a, b, c, d, '']); if (!s.instant) await s.wait(500); r.put(4, e); r.tone(tone); s.n.why.label(w).tone(tone); s.n.sub.label(sub); };
      return [
        { t: '光看两边，分不清是谁改的', d: '第 20 行，{main} 是 2，{feat} 是 0。是一边把 0 改成了 2，还是另一边把 2 改成了 0？==要有第三份来对照==，就是分叉之前的那个版本。所以叫三方合并。', async run(s) { s.n.why.label('main 是 2，feat 是 0，该听谁的？'); } },
        { t: '两边都没动', d: '三份一样，保持原样。', run: row('第 3 行　超时', '3s', '3s', '3s', '3s', 'gray', '谁都没改，不变', '') },
        { t: '只有一边改了，就听改过的', d: '祖先是 0，{feat} 还是 0，说明它没动过；{main} 改成了 2，那就用 2。', run: row('第 20 行　重试', '0', '2', '0', '2，用 main 的', 'blue', '只有 main 改了', '和祖先不一样的那边，就是改过的那边') },
        { t: '另一边也一样', d: '{feat} 把端口改成了 9090，{main} 没动，用 9090。到这里都不需要人。', run: row('第 41 行　端口', '8080', '8080', '9090', '9090，用 feat 的', 'orange', '只有 feat 改了', '') },
        { t: '两边都改了，还改得不一样', d: '这才是冲突。Git 不猜，==把两种写法都留在文件里，等人来决定==。人要做的不是二选一，而是弄清楚两边各自想干什么。', run: row('第 68 行　连接数', '10', '50', '100', '冲突，等人决定', 'red', '两边都改了：50 还是 100？', '改同一行，或者改紧挨着的两行，都算冲突') },
        { t: '没有冲突，也不等于没有问题', d: '同事把函数 {getUser} 改名叫 {findUser}，你在另一个文件里新写了一处 {getUser} 调用。改的不是同一处，合并一路绿灯，==合出来却编译不过==。所以合并以后一定要重新跑测试，[下一站](#ops-ci)的合并队列就是干这个的。', async run(s) { s.n.why.label('改的不是同一处，合起来照样会坏').tone('yellow'); s.n.sub.label('Git 只比较文字，不懂代码的意思'); } }];
    },
  });

  /* ---------- 三个地方 ---------- */
  const Area = () => {
    const A = { C: [1, 2, 3], gone: [], i: 3, w: 3, n: 3, add: new Set([1, 2, 3]) }, head = () => A.C[A.C.length - 1], v = x => 'v' + x, back = () => { if (A.C.length < 2) return '已经是第一个提交，不能再退了。'; A.gone.push(A.C.pop()); return ''; };
    const lose = o => { const L = [...new Set(o)].filter(x => x !== A.i && x !== A.w && !A.C.includes(x) && !A.gone.includes(x)); return L.map(x => (A.add.has(x) ? v(x) + ' 曾经 {add} 过，内容还能用 {git fsck --lost-found} 翻出来。' : '==' + v(x) + ' 从来没有 {add} 过，彻底没了==。')).join(''); };
    A.head = head; A.op = {
      edit: () => { A.w = ++A.n; return '只有工作区变成了 ' + v(A.w) + '。'; }, add: () => { if (A.i === A.w) return '工作区和暂存区已经一样了。'; const o = [A.i]; A.i = A.w; A.add.add(A.w); return '把工作区的 ' + v(A.w) + ' 复制一份到暂存区。' + lose(o); }, commit: () => { if (A.i === head()) return '暂存区和 HEAD 一样，没有东西可以提交。'; A.C.push(A.i); return '用暂存区里的 ' + v(A.i) + ' 生成一个新提交。' + (A.w !== A.i ? '工作区的 ' + v(A.w) + ' ==没有进去==，因为它没有暂存。' : ''); },
      soft: () => back() || '只有 HEAD 退回到 ' + v(head()) + '。==暂存区和工作区都没动==，直接再提交一次，就等于把两个提交合成了一个。', mixed: () => { const o = [A.i], e = back(); if (e) return e; A.i = head(); return 'HEAD 和暂存区都退回到 ' + v(head()) + '，==工作区里的改动还在==。这是不写选项时的默认行为。' + lose(o); }, hard: () => { const o = [A.i, A.w], e = back(); if (e) return e; A.i = A.w = head(); return '三份全部变成 ' + v(head()) + '。退掉的提交还能用 {git reflog} 找回来。' + lose(o); },
      unstage: () => { if (A.i === head()) return '暂存区里本来就没有新东西。'; const o = [A.i]; A.i = head(); return '暂存区恢复成 HEAD 的 ' + v(A.i) + '，工作区不动。' + lose(o); }, restore: () => { if (A.w === A.i) return '工作区本来就和暂存区一样。'; const o = [A.w]; A.w = A.i; return '用暂存区的 ' + v(A.i) + ' 盖掉工作区。' + lose(o); },
    }; return A;
  };
  CS.demo('ops-git-reset', {
    type: 'widget', model: Area, title: '同一个文件，三个地方各有一份',
    intro: '先点「改文件」造几个新版本，再试试往回退。颜色相同，就是内容相同。',
    mount(root) {
      const T = ['gray', 'green', 'blue', 'orange', 'purple', 'yellow', 'red'], tn = x => T[(x - 1) % 6 + 1], cards = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3,minmax(0,1fr))', gap: '10px' } }), chain = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', margin: '14px 0', minHeight: '34px', fontSize: '14.5px', color: 'var(--ink2)' } }), st = el('pre', { style: { margin: '0 0 12px', padding: '9px 12px', background: 'var(--bg2)', border: '1px solid var(--rule)', borderRadius: '6px', font: '13.5px/1.7 var(--mono)', whiteSpace: 'pre-wrap' } }), msg = el('div.w-msg', { 'aria-live': 'polite', style: { margin: '0 0 12px' } }); let A, old;
      const pill = (x, o) => el('span.t-' + tn(x), { style: { padding: '3px 11px', borderRadius: '99px', background: 'var(--f)', border: '1.5px solid var(--e)', color: 'var(--x)', font: '700 14.5px var(--mono)', opacity: o || 1 } }, 'v' + x);
      const draw = m => {
        const now = [A.w, A.i, A.head()]; cards.textContent = ''; [['工作区', '你正在改的'], ['暂存区', '准备提交的'], ['HEAD', '上次提交的']].forEach(([a, b], i) => cards.append(el('div.t-' + tn(now[i]), { style: { border: '2px solid var(--e)', background: 'var(--f)', borderRadius: '10px', padding: '12px 8px', textAlign: 'center', color: 'var(--x)', boxShadow: old && old[i] !== now[i] ? '0 0 0 4px var(--exit)' : 'none' } }, el('div', { style: { fontWeight: 700, fontSize: '15px' } }, a), el('div', { style: { font: '700 30px/1.5 var(--mono)' } }, 'v' + now[i]), el('div', { style: { fontSize: '13.5px' } }, b)))); old = now;
        chain.textContent = ''; chain.append('提交历史：'); A.C.forEach((x, i) => { if (i) chain.append('→'); chain.append(pill(x)); }); chain.append(el('b', { style: { color: 'var(--ink)' } }, '← HEAD')); if (A.gone.length) { chain.append('　reflog 里还有：'); [...new Set(A.gone)].forEach(x => chain.append(pill(x, 0.55))); }
        st.textContent = '$ git status\n' + (A.i === A.head() && A.w === A.i ? '干净，没有要提交的' : (A.i !== A.head() ? '要提交的改动：　　config.yml（暂存区和 HEAD 不同）' : '') + (A.i !== A.head() && A.w !== A.i ? '\n' : '') + (A.w !== A.i ? '还没暂存的改动：　config.yml（工作区和暂存区不同）' : '')); msg.innerHTML = CS.inline(m);
      };
      const B = (t, k, tone) => el('button.c-btn' + (tone ? '.t-' + tone : ''), { style: { fontFamily: k === 'edit' ? 'var(--sans)' : 'var(--mono)', fontSize: '13.5px' }, onclick: () => draw(A.op[k]()) }, t), reset = () => { A = Area(); old = null; A.op.edit(); A.op.add(); A.op.edit(); draw('v4 已经暂存，v5 还没有。现在三个地方各不相同，试试退回去会怎样。'); }, row = (t, ...b) => el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginTop: '8px' } }, el('span', { style: { fontSize: '14px', color: 'var(--ink2)', minWidth: '62px' } }, t), b);
      root.append(cards, chain, st, msg, row('往前走', B('改文件', 'edit', 'blue'), B('git add', 'add'), B('git commit', 'commit')), row('退提交', B('git reset --soft HEAD~1', 'soft'), B('git reset HEAD~1', 'mixed'), B('git reset --hard HEAD~1', 'hard', 'red')), row('退文件', B('git restore --staged', 'unstage'), B('git restore', 'restore', 'red'), el('button.c-btn', { onclick: reset }, '重来'))); reset();
    },
  });

  /* ---------- 二分找凶手 ---------- */
  CS.demo('ops-bisect', {
    type: 'widget', title: '一千个提交里，找出第一个坏的',
    intro: '最左边确定是好的，最右边确定是坏的。点色条上任意一处，就是去测那个提交。',
    mount(root) {
      const NS = [16, 100, 1000, 10000]; let N = 1000, bad, lo, hi, log, busy = 0, dead = false; const chips = el('div.w-chips', { style: { marginBottom: '12px' } }), bar = el('div', { role: 'button', tabindex: 0, 'aria-label': '色条，点击测试某个提交', style: { position: 'relative', height: '52px', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--rule)', cursor: 'pointer', background: 'var(--bg3)' } }), grid = el('div.w-grid', { style: { margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }), hist = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', margin: '12px 0', minHeight: '32px' } });
      const seg = (a, b, t, txt) => (b > a ? el('div' + (t ? '.t-' + t : ''), { style: { position: 'absolute', left: a / N * 100 + '%', width: (b - a) / N * 100 + '%', top: 0, bottom: 0, background: t ? 'var(--f)' : 'transparent', color: t ? 'var(--x)' : 'var(--ink2)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px', fontWeight: 700, overflow: 'hidden', whiteSpace: 'nowrap', transition: 'width .25s, left .25s' } }, (b - a) / N > 0.13 ? txt : '') : '');
      const draw = () => {
        [...chips.children].forEach((b, i) => b.setAttribute('aria-pressed', String(NS[i] === N))); const left = hi - lo, fin = left === 1; bar.textContent = ''; bar.append(seg(0, lo, 'green', '确定是好的'), seg(lo, hi, fin ? 'yellow' : '', '还不知道'), seg(hi, N, 'red', '确定是坏的'), fin ? el('div', { style: { position: 'absolute', left: 'calc(' + hi / N * 100 + '% - 2px)', width: '4px', top: 0, bottom: 0, background: 'var(--bad)' } }) : '');
        grid.textContent = ''; grid.append(...[['还剩几个嫌疑', left.toLocaleString('en-US')], ['已经测了', log.length + ' 次'], ['对半切最多要测', Math.ceil(Math.log2(N)) + ' 次'], ['从头一个个测，平均', Math.round(N / 2).toLocaleString('en-US') + ' 次']].map(([a, b]) => el('div.w-cell', el('span', a), el('b', b))));
        hist.textContent = ''; log.slice(-24).forEach(([k, b]) => hist.append(el('span.t-' + (b ? 'red' : 'green'), { style: { padding: '2px 10px', borderRadius: '99px', background: 'var(--f)', color: 'var(--x)', fontSize: '13.5px' } }, '第 ' + k + ' 个：' + (b ? '坏' : '好'))));
        msg.innerHTML = CS.inline(fin ? '找到了：==第 ' + hi + ' 个提交是第一个坏的==，测了 ' + log.length + ' 次。' + (log.length > Math.ceil(Math.log2(N)) ? '每次都切正中间的话，最多 ' + Math.ceil(Math.log2(N)) + ' 次。' : '提交数翻一倍，也只要多测一次。') : log.length ? '第 ' + lo + ' 个还是好的，第 ' + hi + ' 个已经坏了，凶手就在这中间。' : '提交按时间从左到右排，从某一个开始，后面全是坏的。先测哪一个最划算？');
      };
      const test = k => { if (hi - lo <= 1) return; k = Math.max(lo + 1, Math.min(hi - 1, k)); const b = k >= bad; log.push([k, b]); if (b) hi = k; else lo = k; draw(); }, fresh = () => { bad = 2 + Math.floor(Math.random() * (N - 2)); lo = 0; hi = N; log = []; busy++; draw(); }, mid = () => test(Math.floor((lo + hi) / 2));
      bar.onclick = e => { const r = bar.getBoundingClientRect(); test(Math.round((e.clientX - r.left) / r.width * N)); }; bar.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); mid(); } };
      NS.forEach(n => chips.append(el('button', { type: 'button', style: { fontFamily: 'var(--sans)' }, onclick: () => { N = n; fresh(); } }, n.toLocaleString('en-US') + ' 个提交')));
      root.append(chips, bar, grid, msg, hist, el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, el('button.c-btn.t-blue', { onclick: mid }, '测正中间那个'), el('button.c-btn', { onclick: async () => { const me = ++busy; while (hi - lo > 1 && me === busy && !dead) { mid(); await new Promise(r => setTimeout(r, CS.reduced() ? 0 : 420)); } } }, '自动查完'), el('button.c-btn.t-red', { onclick: fresh }, '换一个凶手'))); fresh(); return () => { dead = true; };
    },
  });
})();
