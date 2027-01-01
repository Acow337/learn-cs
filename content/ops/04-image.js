(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'ops-image', line: 'D', no: 4, freq: 3,
    name: '镜像与制品：只构建一次', short: '镜像与制品', en: 'Container Images & Artifacts', kw: 'Docker 镜像 image Dockerfile 分层 layer overlay2 写时复制 copy-up whiteout 多阶段构建 multi-stage 构建缓存 标签 tag latest 摘要 digest 镜像仓库 registry alpine distroless musl 多架构 exec format error imagePullPolicy OCI BuildKit',
    sum: '一层一层怎么叠、怎么拉、怎么瘦，为什么不能相信标签。',
    lead: '把程序和它需要的一切装进一个箱子，贴上封条，从此到哪里都一样。这个箱子就是镜像。它的三个秘密：==一层一层叠出来的，每一层都按内容编号，封好以后谁也改不了==。',
    tldr: [
      '镜像 = ==一叠只读的层 + 一张清单==。每层只记录和下一层相比的变化。',
      '每一层都按内容的 SHA-256 编号。拉镜像先比编号，==本机有的层不再下载==。',
      '容器启动时，在最上面加一层可写的。改文件要先==把整个文件复制上来==，删文件只是盖一张「已删除」的纸条。',
      '所以在后面的指令里删文件，==镜像不会变小，秘密也还在里面==。',
      '写 Dockerfile：==不常变的放前面，常变的放后面==。先拷依赖清单、装依赖，再拷代码。',
      '瘦身最有效的一招是**多阶段构建**：编译工具留在上一阶段，只把成品拷过来。',
      '标签是可以挪的便利贴，**摘要**才是身份证。==部署用摘要==。',
      '只构建一次，从测试到生产搬的是同一个摘要。',
    ],
    body: String.raw`
## 一叠只读的层，加一张清单

镜像里没有虚拟机，也没有内核，就是一堆文件，按「哪一步产生的」分成几层。它在仓库里由四种东西拼成：

| | 是什么 | 好比 |
|---|---|---|
| **索引** index | 一个名字对应好几个平台：amd64 一份，arm64 一份 | 书架上的分类牌 |
| **清单** manifest | 某个平台的镜像有哪些层，每层的摘要和大小 | 装箱单 |
| **配置** config | 启动命令、环境变量、工作目录，还有每层解压后的摘要 | 使用说明 |
| **层** layer | 一个压缩包，装着这一步增加、修改、删除的文件 | 一个个纸箱 |

它们之间全部用==摘要==互相指着：摘要就是内容的 SHA-256。内容变一个字节，摘要就完全不同，所以拿到摘要，就等于锁定了每一个字节。

@demo ops-pull

:::key 拉取为什么可以很快
一百个服务用同一个基础镜像，每台机器上那几层==只存一份、只下载一次==。这也是要统一基础镜像的原因：大家用的基础镜像五花八门，就谁也省不到谁的。
:::

## 一层一层叠起来，容器看到的是合成图

内核用 **overlayfs** 把这些层叠在一起：从最上面往下看，每个文件看到的是最先碰到的那一份。下面几层都是只读的，==只有最上面那层可以写==，它跟着容器生，跟着容器死。

@demo ops-overlay

- **改一个字节，也要复制整个文件**。只在第一次写时发生。所以数据库这种大文件，要放到**数据卷**上，绕开这套机制。
- **删文件不会腾出空间**。下层是只读的，只能在上面盖一个叫 {.wh.文件名} 的标记，表示「当它不存在」。
- **镜像的大小是各层相加**，不是你最后看到的那些文件相加。

:::warn 删掉的秘密，别人照样拿得到
在一条指令里 {COPY} 进密钥，用完了再 {RUN rm}，容器里确实看不到了。可是任何人拿到镜像，==把那一层单独解开就是==。用 {ARG} 传密钥也不行，{docker history} 里直接能看到。正确的做法是构建时临时挂载，用完不留痕迹：

~~~dockerfile
RUN --mount=type=secret,id=npmrc,target=/root/.npmrc npm ci
~~~
:::

## 指令的顺序，决定你每次等多久

构建时每条指令都会检查：我和我依赖的文件变了吗？没变就直接用上次的结果。但是有一条规则：==从第一个变了的开始，后面的全部重做==。

@demo ops-layer-cache

~~~dockerfile 一个可以直接照抄的结构
# syntax=docker/dockerfile:1
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./      # 先只拷依赖清单，它不常变
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .                                     # 代码天天变，放在后面
RUN npm run build && npm prune --omit=dev    # 打包，再去掉只有开发才用的依赖

FROM gcr.io/distroless/nodejs26-debian13:nonroot
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
CMD ["dist/server.js"]
~~~

:::case 装的软件永远是半年前的
{RUN apt-get update} 单独写一行，{RUN apt-get install} 写在下一行。半年后你在第二行加了一个包，第一行没变，==于是用的还是半年前的软件列表==，装到旧版本，甚至直接 404。这两句必须写在同一条 {RUN} 里。
:::

## 镜像瘦身：小在哪里，代价是什么

小镜像拉得快、扩容快，里面的东西少，漏洞也少。勾一勾，看哪一招最管用：

@demo ops-slim

基础镜像是真实数字，2026 年 12 月 31 日从仓库查到的压缩大小：

| 基础镜像 | 大小 | 里面有什么 | 代价 |
|---|---|---|---|
| {node:26} | 447 MB | 整套 Debian，带编译器 | 又大，漏洞又多 |
| {node:26-slim} | 87 MB | 精简的 Debian | 缺什么要自己装 |
| {node:26-alpine} | 63 MB | Alpine，C 库是 musl | 有的预编译包跑不起来 |
| {distroless/nodejs26} | 62 MB | 只有运行时，==没有 shell== | 进不去，排查要用别的办法 |

:::deep Alpine 的坑，都来自 musl
Alpine 用的 C 库是 **musl**，不是大多数发行版的 glibc。三个常见的坑：为 glibc 编译的二进制跑不起来；==新线程的栈默认只有 128 KB==，glibc 一般是 2 到 10 MB，递归深一点就崩溃；解析域名时会同时问所有的 DNS 服务器，谁先回答用谁，直到 1.2.4 版才支持用 TCP 查询。省下的二十几兆，不一定值得。
:::

:::tip 镜像里没有 shell，出了问题怎么进去看
不用进去，往旁边塞一个带工具的临时容器：{kubectl debug -it 某个Pod --image=busybox --target=app}。它和目标容器共用网络和进程视图，==正式镜像里不用为了排查留后门==。
:::

## 标签会变，摘要不会

{app:v42} 这种**标签**，只是仓库里一条可以随时改的记录。谁有权限，谁就能让它指向另一个镜像。最典型的就是 {latest}：它没有任何特殊含义，==只是你没写标签时的默认值==，并不保证是最新的。

| 你写的 | Kubernetes 默认怎么拉 | 会怎样 |
|---|---|---|
| {app}，没写标签 | 每次都问仓库（Always） | 今天和明天可能不一样 |
| {app:latest} | 每次都问仓库（Always） | 同上 |
| {app:v42} | 本机有就不问（IfNotPresent） | 标签被覆盖后，==新旧机器各跑各的== |
| {app@sha256:…} | 本机有就不问 | 永远是同一个 |

所以：

- 标签用提交编号，比如 {app:a1b2c3d}，一眼能对上代码；仓库里打开**禁止覆盖**。
- 真正部署的时候写摘要。流水线推完镜像就能拿到它。
- 从预发到生产，==搬的是同一个摘要，不重新构建==。重新构建时依赖可能已经更新了，等于没测过。

:::think 基础镜像也用摘要锁死，安全补丁怎么办？
锁死保证了每次构建都一样，代价是不会自动更新。两件事要一起做：锁定摘要，再用机器人（Dependabot、Renovate）==定期发起合并请求来升级它==。这样升级也走流水线，也有测试，也能回滚。
:::

## 在 Mac 上打的包，服务器上跑不了

~~~bash
exec /usr/local/bin/node: exec format error
~~~

这是==处理器架构对不上==：苹果芯片的电脑打出来的是 arm64，服务器是 amd64。让流水线来构建就不会有这个问题；两种都要，就一次构建多个平台，放进同一个索引，机器拉取时会自己挑：

~~~bash
docker buildx build --platform linux/amd64,linux/arm64 -t registry.example.com/app:a1b2c3d --push .
~~~

:::case 扩容扩到一半，拉不到镜像了
公司出口只有一个 IP，几十台新机器同时去 Docker Hub 拉基础镜像。没登录的用户，每个 IPv4 地址==每 6 小时只能拉 100 次==，超过就返回 429。平时没事，偏偏在最需要扩容的时候出事。所以要有自己的镜像仓库，外面的镜像先缓存一份进来。
:::
`,
    myths: [
      { s: '在 Dockerfile 最后加一条 RUN rm 把安装包删掉，镜像就会变小。', v: false, w: '安装包所在的那一层已经封好了，删除只是在上面==盖了一个标记==。要在==同一条 RUN== 里下载、安装、删除，或者用多阶段构建。' },
      { s: '容器里修改一个 2 GB 的文件，哪怕只改一个字节，也会先把整个文件复制一份。', v: true, w: 'overlayfs 按文件工作，不按数据块。第一次写要把整个文件从只读层复制到可写层，之后再写就不用了。所以大文件应该放在==数据卷==上。' },
      { s: '两台机器都显示 app:latest，它们跑的就是同一份代码。', v: false, w: '标签可以随时指向别的镜像。一台是昨天拉的，一台是今天拉的，内容可能完全不同。要比==摘要==。' },
      { s: '密钥 COPY 进镜像，构建完马上删掉，就不会泄露。', v: false, w: '那一层还在镜像里，单独解开就能拿到。应该用 {--mount=type=secret} 临时挂载；已经推送出去的，==马上作废那把密钥==。' },
    ],
    qa: [
      { lv: 3, q: 'Docker 镜像为什么要分层？', a: '三个好处，都来自「每层按内容编号」：\n\n- **传得少**：拉取和推送时，对方已经有的层直接跳过\n- **存得少**：同一台机器上，相同的层只存一份，几十个容器共用，连页缓存都能共享\n- **构建快**：前面没变的层直接用缓存\n\n启动容器时，只要在最上面加一个空的可写层，==所以容器启动几乎不用复制任何东西==。', f: [
        { q: '容器里删掉了大文件，为什么镜像没有变小？', a: '文件在下面的只读层里，删不掉，只能在上层放一个标记把它遮住。镜像大小是各层相加，反而多了一个标记。要在产生它的==同一条指令==里删。' },
        { q: '几个容器同时写同一个镜像里的文件，会互相影响吗？', a: '不会。每个容器有自己的可写层，第一次写时各自复制一份，之后改的都是自己那份。容器删除，这一层也就没了，所以==要留下的数据必须放数据卷==。' },
        { q: '是不是层数越少越好？', a: '不必刻意追求。只有产生文件的指令才会加层，而且太少会让缓存变粗：一处变了全部重来。真正影响大小的是==每层里装了什么==。硬上限也存在，overlay2 最多叠 128 层。' },
      ] },
      { lv: 3, q: '怎么写 Dockerfile，才能构建快、镜像小？', a: '**构建快**：\n- 不常变的放前面，先拷依赖清单、装依赖，再拷代码\n- {.dockerignore} 排除 {.git}、{node_modules}、文档\n- 包管理器的下载目录用缓存挂载\n\n**镜像小**：\n- 多阶段构建，编译工具不带进成品\n- 用 slim 或 distroless 作基础\n- 下载、安装、清理写在同一条 {RUN}\n\n**安全**：不用 root 运行，不把密钥写进去。', f: [
        { q: '为什么要先拷 package.json，而不是一次把代码全拷进去？', a: '指令一旦发现依赖的文件变了，后面全部重做。一次全拷，改一行代码就会让「装依赖」也跟着重来。分开以后，==只有依赖清单变了才需要重新安装==，平时改代码只重做最后两步。' },
        { q: '流水线每次都是新机器，本地没有缓存，怎么办？', a: '把构建缓存存到外面：推到镜像仓库里当作一个特殊的标签，或者用流水线平台的缓存，下次构建时先读回来。BuildKit 用 {--cache-to} 和 {--cache-from} 指定。' },
      ] },
      { lv: 3, q: '生产环境为什么不能用 latest 标签？', a: '因为它==不确定==：\n\n- 不知道现在跑的是哪个版本，出了事对不上代码\n- 机器重启、扩容时重新拉取，==可能悄悄换成了新版本==，新旧混着跑\n- 想回滚，「上一个 latest」已经没有名字了\n\n用提交编号做标签，部署时写摘要。', f: [
        { q: '用 v42 这种固定标签，是不是就安全了？', a: '仍然可以被覆盖。而且 Kubernetes 对非 latest 的标签默认「本机有就不拉」，一旦有人重推了 v42，==老机器跑旧的，新机器跑新的==，查起来非常头疼。所以仓库要打开禁止覆盖，部署用摘要。' },
        { q: '怎么保证预发测过的，就是上生产的那个？', a: '流水线构建一次，记下摘要，之后每个环境都部署这个摘要，只换配置。再进一步，构建时签名，集群在部署时[验证签名](#ops-security)，不是我们流水线产出的一律拒绝。' },
      ] },
      { lv: 2, q: '一个 1.2 GB 的镜像，怎么减到 100 MB？', a: '先看大在哪，用 {docker history} 或者 dive 逐层看。然后：\n\n1. **多阶段构建**：去掉编译器、源码、开发依赖，通常一下少掉大半\n2. **换基础镜像**：从完整版换成 slim，再考虑 distroless\n3. **{.dockerignore}**：{.git}、测试数据、文档不要拷进去\n4. **同一条 RUN 里清理**：包管理器的缓存', f: [
        { q: '为什么不直接用 Alpine？', a: '它用的是 musl，不是 glibc。有的预编译包没有 musl 版，要现场编译，构建反而更慢；线程栈默认只有 128 KB；DNS 的行为也不一样。Go 这类静态编译的程序没有这些问题，Python 和 Node 带原生扩展的要测过再用。' },
        { q: '镜像小，对线上有什么实际好处？', a: '扩容快：新机器要先拉完镜像才能启动，几十秒的差别在流量突增时很要命。攻击面小：没有 shell、没有包管理器，==漏洞扫描的报告也会短很多==。省钱：跨机房的流量和存储都要钱。' },
      ] },
      { lv: 2, q: '构建时要从私有仓库拉依赖，密钥怎么传才不会留在镜像里？', a: '用 BuildKit 的密钥挂载：{RUN --mount=type=secret,id=npmrc npm ci}，构建时加 {--secret id=npmrc,src=…}。密钥只在这条指令执行期间出现，==不写进任何一层，也不进缓存==。', f: [
        { q: '用 ARG 传进去，再在最后删掉，行不行？', a: '不行。构建参数会留在镜像的历史记录里，{docker history} 就能看到。文档里也明确说不要用它传密钥。' },
        { q: '多阶段构建时，密钥只用在前一个阶段，是不是就安全了？', a: '最终镜像里确实没有，但前一阶段的层还留在构建缓存里；如果缓存推到了公共仓库，照样泄露。所以还是用密钥挂载。' },
      ] },
      { lv: 1, q: '拉镜像的时候，具体发生了什么？', a: '1. 用标签问仓库，得到**索引**，挑出和自己平台匹配的那一项\n2. 按摘要取**清单**，里面是每一层的摘要和大小\n3. 和本地已有的层比较，==只下载缺的==，几层同时下载\n4. 每下载完一层，重新算一遍 SHA-256，对得上才解压\n5. 用 overlayfs 叠起来，再按配置里的命令启动', f: [
        { q: '几百台机器同时拉一个大镜像，仓库扛不住怎么办？', a: '几种办法：在机房内放一个缓存仓库；用 P2P 分发（如 Dragonfly），机器之间互相传；提前把基础镜像预热到机器上；或者按需加载，先启动再边用边下。' },
      ] },
      { lv: 1, q: '容器里先打开一个文件读，再打开它写，读到的会是新内容吗？', a: '不一定。第一次打开时读的是只读层里的那份；写的时候把文件复制到了可写层，==两个描述符指向的已经不是同一个文件了==，前一个看不到后来的修改。这是 overlayfs 和普通文件系统不一样的地方。', f: [
        { q: '怎么避免？', a: '先 {touch} 一下，让它先复制上来，之后不管读写都是同一份。更干脆的是把需要写的目录挂成数据卷，不走 overlayfs。' },
      ] },
    ],
    refs: [
      ['OCI 镜像规范：层与「已删除」标记', 'https://github.com/opencontainers/image-spec/blob/main/layer.md'],
      ['OCI 镜像规范：描述符与摘要', 'https://github.com/opencontainers/image-spec/blob/main/descriptor.md'],
      ['Docker 文档：overlay2 的读、写、删', 'https://docs.docker.com/engine/storage/drivers/overlayfs-driver/'],
      ['Docker 文档：构建缓存的优化', 'https://docs.docker.com/build/cache/optimize/'],
      ['Docker 文档：多阶段构建', 'https://docs.docker.com/build/building/multi-stage/'],
      ['Docker 文档：编写 Dockerfile 的最佳实践', 'https://docs.docker.com/build/building/best-practices/'],
      ['Docker Hub 的拉取次数限制', 'https://docs.docker.com/docker-hub/usage/'],
      ['Kubernetes 文档：镜像与拉取策略', 'https://kubernetes.io/docs/concepts/containers/images/'],
      ['musl 与 glibc 的行为差异', 'https://wiki.musl-libc.org/functional-differences-from-glibc.html'],
      ['Google distroless 镜像', 'https://github.com/GoogleContainerTools/distroless'],
    ],
  });

  /* ---------- 拉取 ---------- */
  CS.demo('ops-pull', {
    title: '拉一个镜像，到底拉了什么', size: [980, 460], minW: 740,
    options: [{ key: 'k', label: '情况', choices: [['first', '第一次拉'], ['again', '只改了代码'], ['drift', '标签被挪走'], ['bad', '内容被动过']] }],
    intro: '前两层是真实的 node:26-slim；依赖和代码两层是假设的大小。',
    setup(s, o) {
      s.L = [['Debian 系统', '95e67d9a…', '29.9 MB'], ['Node 运行时', '37bfa1bf…', '57.3 MB'], ['依赖包', '6d02c7e1…', '62 MB'], ['你的代码', o.k === 'again' ? 'b84f09d2…' : '1c3aa57e…', '1.8 MB']]; s.Y = i => 262 + i * 46;
      if (o.k === 'drift') { s.panel(20, 20, 270, 420, '机器 1：昨天部署'); s.panel(355, 20, 270, 420, '镜像仓库'); s.panel(690, 20, 270, 420, '机器 2：今天扩容'); s.n.m1 = s.host(155, 100, 'server', { label: '' }); s.n.m2 = s.host(825, 100, 'server', { label: '' }); s.n.tag = s.box(490, 92, 200, 46, { label: 'app:latest', tone: 'yellow', mono: true }); s.n.old = s.box(490, 200, 220, 52, { label: '3f9c1a7e…', sub: '昨天的代码', tone: 'blue', mono: true, subMono: false }); s.n.p1 = s.path('M490 116V173', { tone: 'yellow', lw: 2.5 }); s.r1 = s.box(155, 200, 220, 52, { label: '', tone: 'gray', mono: true, subMono: false, sub: '' }); s.r2 = s.box(825, 200, 220, 52, { label: '', tone: 'gray', mono: true, subMono: false, sub: '' }); s.n.x1 = s.text(155, 286, '', { size: 15, weight: 700 }); s.n.x2 = s.text(825, 286, '', { size: 15, weight: 700 }); s.n.l = s.text(490, 412, '', { size: 16, weight: 700 }); return; }
      s.panel(20, 20, 330, 420, '这台机器：amd64'); s.panel(590, 20, 370, 420, '镜像仓库'); s.n.st = s.text(185, 78, '', { size: 16, weight: 700 }); s.n.c = s.box(185, 130, 250, 50, { label: '容器', tone: 'gray', dash: true }).set({ o: 0.35 }); s.text(40, 214, '本机已有的层', { size: 13.5, cls: 'mut', anchor: 'start' }); s.n.tag = s.box(775, 74, 200, 40, { label: o.k === 'again' ? 'app:v43' : 'app:v42', tone: 'yellow', mono: true }); s.n.idx = s.box(775, 130, 290, 40, { label: '索引：每个平台一份', tone: 'purple', size: 15 }); s.n.amd = s.box(696, 184, 140, 38, { label: 'amd64', tone: 'gray', mono: true, size: 15 }); s.n.arm = s.box(854, 184, 140, 38, { label: 'arm64', tone: 'gray', mono: true, size: 15 }); s.path('M775 94V109', { tone: 'gray', lw: 2 }); s.path('M736 150L706 164M814 150L844 164', { tone: 'gray', lw: 2 });
      s.d.r = s.L.map(([a, b, c], i) => s.box(775, s.Y(i), 330, 38, { label: a + '　' + b + '　' + c, tone: 'gray', size: 14 }).set({ o: 0.35 })); s.d.h = s.L.map((x, i) => s.box(185, s.Y(i), 290, 38, { label: '', tone: 'gray', dash: true, size: 14 })); s.have = i => s.d.h[i].label(s.L[i][0] + '　' + s.L[i][1]).tone('green'); if (o.k === 'again') [0, 1, 2].forEach(s.have);
    },
    steps: o => {
      const ask = { t: '用标签问：它现在是谁？', d: '仓库里，标签只是一条记录，指向一个**索引**。索引里写着：amd64 是哪个清单，arm64 是哪个清单，==都用摘要指着==。', async run(s) { await s.fly([350, 74], s.n.tag, { label: o.k === 'again' ? 'app:v43 是哪个？' : 'app:v42 是哪个？', tone: 'blue', ms: 800 }); if (!s.instant) await s.n.tag.pulse(1); s.n.st.label('问到了索引'); } };
      const mani = { t: '挑自己的平台，拿到清单', d: '这台机器是 amd64，就按摘要去取 amd64 的**清单**。上面列着每一层的摘要和大小，==现在还没有下载任何一层==。', async run(s) { s.n.amd.tone('blue'); if (!s.instant) await s.n.amd.pulse(1); for (const r of s.d.r) { r.tone('blue').set({ o: 1 }); await s.wait(120); } await s.fly(s.n.amd, [350, 78], { label: '清单', tone: 'purple', ms: 800 }); s.n.st.label(o.k === 'again' ? '一共 151 MB，先看看有没有现成的' : '一共 151 MB'); } };
      const get = async (s, i, ok) => { await s.fly(s.d.r[i], s.d.h[i], { label: s.L[i][2], tone: 'orange', ms: 700 + i * 60 }); if (ok !== false) s.have(i); };
      if (o.k === 'first') return [ask, mani,
        { t: '一层都没有，全部下载', d: '各层互不相干，==可以同时下载==。最大的那层决定要等多久。', async run(s) { await Promise.all([0, 1, 2, 3].map(i => get(s, i))); s.n.st.label('下载了 151 MB'); } },
        { t: '每一层都重新算一遍摘要', d: '把下载到的内容做一次 SHA-256，和清单上写的比。一样，才解压。==所以从哪里下载的并不重要，缓存服务器、同事的机器都行==。', async run(s) { for (const h of s.d.h) { if (!s.instant) await h.pulse(1, 1.05); } s.n.st.label('四层都对得上').tone('green'); } },
        { t: '叠起来，加一个可写层，启动', d: '四层原样不动，上面加一个空的可写层，再按配置里的命令启动。没有复制文件，所以启动很快。', async run(s) { s.n.c.label('容器：可写层是空的').tone('yellow').set({ o: 1 }); if (!s.instant) await s.n.c.pop(); s.n.st.label('启动了').tone('green'); } }];
      if (o.k === 'again') return [ask, mani,
        { t: '前三层的摘要，本机都有', d: '改代码不影响系统、运行时和依赖，它们的内容没变，==摘要也就没变==，直接跳过。', async run(s) { for (const i of [0, 1, 2]) { s.d.r[i].tone('green'); if (!s.instant) await s.d.h[i].pulse(1, 1.05); } s.n.st.label('149 MB 不用下载').tone('green'); } },
        { t: '只下载 1.8 MB', d: '==省掉了约 99%==。这就是要把常变的东西放在最后一层的原因：前面的层都能一直用下去。', async run(s) { await get(s, 3); s.n.st.label('只下载了 1.8 MB').tone('green'); } }];
      if (o.k === 'bad') return [ask, mani,
        { t: '有一层在半路被改了', d: '也许是缓存服务器的磁盘坏了，也许是有人故意塞了东西。大小可以做得一样，名字也一样。', async run(s) { await Promise.all([0, 1, 3].map(i => get(s, i))); await get(s, 2, false); s.d.h[2].label('依赖包　（内容被动过）').tone('yellow'); } },
        { t: '算出来的摘要对不上', d: '清单说应该是 {6d02c7e1…}，实际算出来是 {e07b55c4…}。==一个字节不同，摘要就完全不同==，想凑出一样的摘要，现实中做不到。', async run(s) { s.d.h[2].label('依赖包　e07b55c4…　对不上').tone('red'); s.n.st.label('拒绝：摘要对不上').tone('red'); if (!s.instant) await s.d.h[2].shake(); } },
        { t: '可是，标签本身没有人保护', d: '要是有人把 {app:v42} 这条记录直接指向了另一个索引，摘要是能对上的，==只是换了一个人==。所以部署要写摘要，更进一步要[验证签名](#ops-security)。', async run(s) { if (!s.instant) await s.n.tag.shake(); s.n.tag.tone('red'); } }];
      return [
        { t: '昨天：机器 1 拉了 app:latest', d: '那时这个标签指向 {3f9c1a7e…}。机器记下的是摘要对应的内容。', async run(s) { await s.fly(s.n.old, s.r1, { label: 'app:latest', tone: 'blue', ms: 900 }); s.r1.label('3f9c1a7e…').sub('昨天的代码').tone('blue'); s.n.x1.label('显示：app:latest'); } },
        { t: '今天早上：流水线推了新版本', d: '还是叫 {latest}。标签被改成指向新的镜像，==旧的还在，只是没有名字了==。机器 1 毫不知情。', async run(s) { s.n.new = s.box(490, 308, 220, 52, { label: '81bae4d0…', sub: '今天的代码', tone: 'orange', mono: true, subMono: false }); if (!s.instant) await s.n.new.pop(); s.n.p1.remove(); s.path('M392 100C366 130 366 280 378 300', { tone: 'yellow', lw: 2.5 }); s.n.old.tone('gray'); } },
        { t: '晚上：流量涨了，扩容一台', d: '机器 2 去拉 {app:latest}，拿到的是今天的代码。==没有人发布，新版本却自己上线了==。', async run(s) { await s.fly(s.n.new, s.r2, { label: 'app:latest', tone: 'orange', ms: 900 }); s.r2.label('81bae4d0…').sub('今天的代码').tone('orange'); s.n.x2.label('显示：app:latest'); s.n.l.label('名字一样，代码不一样').tone('red'); } },
        { t: '想回滚？回到哪个 latest？', d: '一半用户看到新功能，一半看不到，日志上两台机器写着同样的版本。想退回去，可是「上一个 latest」已经没有名字了。', async run(s) { if (!s.instant) { s.n.m1.shake(); await s.n.m2.shake(); } s.n.m1.tone('red'); s.n.m2.tone('red'); } },
        { t: '写摘要，就不会漂', d: '部署文件里写 {app@sha256:3f9c1a7e…}。不管标签挪到哪、什么时候扩容，==拿到的永远是同一个==。想换版本，就改这个摘要，走一次正式发布。', async run(s) { await s.fly(s.n.old, s.r2, { label: '@sha256:3f9c1a7e…', tone: 'blue', ms: 1000 }); s.r2.label('3f9c1a7e…').sub('昨天的代码').tone('blue'); s.n.x2.label('显示：app@sha256:3f9c…'); s.n.x1.label('显示：app@sha256:3f9c…'); s.n.old.tone('blue'); s.n.m1.tone('green'); s.n.m2.tone('green'); s.n.l.label('两台完全一样').tone('green'); } }];
    },
  });

  /* ---------- 叠加文件系统 ---------- */
  const Lay = () => {
    const A = { L: [['基础系统', { '/bin/sh': ['v1', 1] }], ['拷进来的文件', { '/app/app.conf': ['v1', 0.001], '/app/data.db': ['v1', 200] }], ['RUN 下载安装包', { '/tmp/pkg.tar': ['v1', 120] }]], T: {}, k: 1 };
    const down = f => { for (let i = A.L.length - 1; i >= 0; i--) if (f in A.L[i][1]) return A.L[i][1][f] ? [A.L[i][0], A.L[i][1][f], i] : null; return null; }; A.see = f => (f in A.T ? (A.T[f] ? ['可写层', A.T[f], 9] : null) : down(f)); A.files = () => [...new Set(A.L.flatMap(l => Object.keys(l[1])).concat(Object.keys(A.T)))].sort();
    A.size = l => Object.values(l).reduce((a, x) => a + (x ? x[1] : 0), 0); A.read = f => { const r = A.see(f); return r ? '从最上层往下找，在「' + r[0] + '」里找到 {' + f + '}。只是读，==什么都没复制==。' : '{' + f + '} 不存在：在上层先碰到了「已删除」的标记，就不再往下找了。'; };
    A.write = (f, size) => { const r = A.see(f); A.k++; if (!r) { A.T[f] = ['v' + A.k, size]; return '下面没有（或者已经删了），直接在可写层新建 {' + f + '}。'; } const first = !(f in A.T); A.T[f] = ['v' + A.k, r[1][1]]; return first ? (r[1][1] >= 1 ? '只改一个字节，也要先把 =='+ r[1][1] + ' MB 整个复制到可写层==，再改。这叫 copy-up。' : '先把整个文件复制到可写层，再改。只读层里的旧内容还在，被遮住了。') : '可写层里已经有一份了，直接改，==不用再复制==。'; };
    A.del = f => { const r = A.see(f); if (!r) return '{' + f + '} 本来就看不到。'; if (down(f)) { A.T[f] = null; return '下面的层是只读的，删不掉。在可写层放一个标记 {' + f.replace(/[^/]+$/, x => '.wh.' + x) + '}，==假装它不存在==。镜像一个字节都没变小。'; } delete A.T[f]; return '这个文件只在可写层里，真的删掉了。'; };
    A.commit = () => { if (!Object.keys(A.T).length) return '可写层是空的，没有东西可以打包。'; if (A.L.length > 5) return '层数够多了，点「重来」再试。'; const n = Object.values(A.T).filter(x => !x).length; A.L.push(['第 ' + (A.L.length + 1) + ' 层', A.T]); A.T = {}; return '可写层封起来，成了新的一层，==以后再也不能改==，上面又是一个空的可写层。' + (n ? '「已删除」的标记也一起打包进去了，下面的内容还在，谁都能解开来看。' : ''); }; return A;
  };
  CS.demo('ops-overlay', {
    type: 'widget', model: Lay, title: '改文件、删文件，动的都是最上面那层',
    intro: '每一列是一层，左边是底，右边是顶。最右边是容器看到的样子。',
    mount(root) {
      let A; const tb = el('div', { style: { overflowX: 'auto' } }), grid = el('div.w-grid', { style: { margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite', style: { margin: '0 0 12px' } }), mb = x => (x >= 1 ? x + ' MB' : x ? '1 KB' : '0');
      const cell = (t, tone, o) => el('td' + (tone ? '.t-' + tone : ''), { style: Object.assign({ padding: '7px 9px', textAlign: 'center', border: '1px solid var(--rule)', background: tone ? 'var(--f)' : 'transparent', color: tone ? 'var(--x)' : 'var(--ink3)', font: '13.5px var(--mono)', whiteSpace: 'nowrap' }, o) }, t);
      const draw = m => {
        const F = A.files(), T = el('table', { style: { borderCollapse: 'collapse', width: '100%', minWidth: 330 + A.L.length * 105 + 'px' } }), H = (t, tone) => el('th' + (tone ? '.t-' + tone : ''), { style: { padding: '7px 8px', fontSize: '13px', border: '1px solid var(--rule)', background: tone ? 'var(--f)' : 'var(--bg3)', color: tone ? 'var(--x)' : 'var(--ink)', whiteSpace: 'nowrap' } }, t); T.append(el('tr', H('文件'), A.L.map(l => H(l[0])), H('可写层', 'yellow'), H('容器看到的', 'green')));
        F.forEach(f => { const top = A.see(f), hid = i => !top || top[2] !== i; T.append(el('tr', el('td', { style: { padding: '7px 9px', border: '1px solid var(--rule)', font: '13.5px var(--mono)', whiteSpace: 'nowrap' } }, f), A.L.map((l, i) => { const x = l[1][f]; return f in l[1] ? (x ? cell(x[0] + '，' + mb(x[1]), 'blue', hid(i) ? { opacity: 0.45, textDecoration: 'line-through' } : {}) : cell('已删除标记', 'red')) : cell('·'); }), f in A.T ? (A.T[f] ? cell(A.T[f][0] + '，' + mb(A.T[f][1]), 'yellow') : cell('已删除标记', 'red')) : cell('·'), top ? cell(top[1][0], 'green') : cell('看不到', '', { color: 'var(--bad)' }))); }); tb.textContent = ''; tb.append(T);
        const im = A.L.reduce((a, l) => a + A.size(l[1]), 0), vis = F.reduce((a, f) => a + (A.see(f) ? A.see(f)[1][1] : 0), 0); grid.textContent = ''; [['镜像大小：各层相加', mb(Math.round(im))], ['可写层占用', A.size(A.T) ? mb(+A.size(A.T).toFixed(3) < 1 ? A.size(A.T) : Math.round(A.size(A.T))) : '0'], ['容器看到的文件加起来', mb(Math.round(vis))]].forEach(([a, b]) => grid.append(el('div.w-cell', el('span', a), el('b', b)))); msg.innerHTML = CS.inline(m);
      };
      const B = (t, fn, tone) => el('button.c-btn' + (tone ? '.t-' + tone : ''), { onclick: () => draw(fn()) }, t), reset = () => { A = Lay(); return '一个刚启动的容器：可写层是空的。先读，再改，再删，看看每一步动了哪里。'; };
      root.append(tb, grid, msg, el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, B('读 app.conf', () => A.read('/app/app.conf')), B('改 app.conf', () => A.write('/app/app.conf', 0.001)), B('改 data.db 的一个字节', () => A.write('/app/data.db', 200)), B('删 pkg.tar', () => A.del('/tmp/pkg.tar')), B('写 run.log', () => A.write('/app/run.log', 5)), B('删 run.log', () => A.del('/app/run.log')), B('打包成新的一层', () => A.commit(), 'blue'), B('重来', reset, 'red'))); draw(reset());
    },
  });

  /* ---------- 构建缓存 ---------- */
  const DF = {
    bad: [['FROM node:26-slim', ['base'], 0, 87], ['WORKDIR /app', [], 0, 0], ['COPY . .', ['src', 'pkg', 'doc'], 1, 6], ['RUN npm ci', [], 45, 62], ['RUN npm run build', [], 20, 3]],
    good: [['FROM node:26-slim', ['base'], 0, 87], ['WORKDIR /app', [], 0, 0], ['COPY package*.json ./', ['pkg'], 1, 0.1], ['RUN npm ci', [], 45, 62], ['COPY . .', ['src', 'pkg', 'doc'], 1, 6], ['RUN npm run build', [], 20, 3]],
    mount: [['FROM node:26-slim', ['base'], 0, 87], ['WORKDIR /app', [], 0, 0], ['COPY package*.json ./', ['pkg'], 1, 0.1], ['RUN --mount=type=cache,target=/root/.npm npm ci', [], 14, 62], ['COPY . .', ['src', 'pkg', 'doc'], 1, 6], ['RUN npm run build', [], 20, 3]],
  };
  const build = (k, ch, ign) => { let miss = false; return DF[k].map(([t, dep, sec, mb]) => { const d = ign ? dep.filter(x => x !== 'doc') : dep; miss = miss || d.some(x => ch.includes(x)); return { t, hit: !miss, sec: miss ? sec : 0, mb: miss ? mb : 0 }; }); };
  CS.demo('ops-layer-cache', {
    type: 'widget', model: build, title: '改了一行，要重做几步',
    intro: '绿色是直接用上次的结果，红色是要重新执行。时间是一个中等大小项目的示例，机器上留着上一次构建的缓存。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), list = el('div', { style: { display: 'grid', gap: '6px' } }), grid = el('div.w-grid', { style: { margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }), CH = { none: [], src: ['src'], pkg: ['pkg'], doc: ['doc'], base: ['base'] }; let run = 0;
      const draw = async () => {
        const me = ++run, R = build(v.k, CH[v.c], v.ign); list.textContent = ''; const sec = R.reduce((a, r) => a + r.sec, 0), mb = R.reduce((a, r) => a + r.mb, 0), first = R.findIndex(r => !r.hit), slow = R.some(r => !r.hit && /npm ci/.test(r.t));
        const rows = R.map(r => { const n = el('div.t-' + (r.hit ? 'green' : 'red'), { style: { display: 'flex', gap: '10px', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', padding: '9px 12px', borderRadius: '7px', border: '1.5px solid var(--e)', background: 'var(--f)', color: 'var(--x)', opacity: CS.reduced() ? 1 : 0.15, transition: 'opacity .25s' } }, el('code', { style: { font: '600 14px var(--mono)', background: 'none', padding: 0, color: 'inherit', overflowWrap: 'anywhere' } }, r.t), el('span', { style: { fontSize: '13.5px', whiteSpace: 'nowrap' } }, r.hit ? '用缓存' : '重做' + (r.sec ? '，' + r.sec + ' 秒' : ''))); list.append(n); return n; });
        grid.textContent = ''; [['这次构建要等', sec ? sec + ' 秒' : '几乎不用等'], ['要重新上传、下载的层', mb ? '约 ' + Math.round(mb) + ' MB' : '0'], ['重做了几步', R.filter(r => !r.hit).length + ' / ' + R.length]].forEach(([a, b]) => grid.append(el('div.w-cell', el('span', a), el('b', b))));
        msg.innerHTML = CS.inline(first < 0 ? '什么都没变，全部用缓存。' + (v.c === 'doc' ? '文档被 {.dockerignore} 挡在外面，构建根本不知道它变过。' : '') : v.c === 'base' ? '基础镜像换了，==下面的每一步都站在它上面==，只能全部重来。' : v.c === 'doc' && slow ? '只改了一句说明文档，==却要重装所有依赖==。因为 {COPY . .} 把文档也算进去了。' : v.c === 'doc' ? '文档变了，{COPY . .} 不得不重做，好在依赖没受影响。写一个 {.dockerignore} 把文档排除掉。' : v.c === 'src' && slow ? '依赖一个都没变，可是「装依赖」排在「拷代码」的后面，==被连累着重做了 45 秒==。换个顺序试试。' : v.c === 'src' ? '只重做最后两步。改代码是最常见的情况，==每次能省 45 秒==。' : v.k === 'mount' ? '依赖清单变了，{npm ci} 必须重跑。但是下载过的包还在缓存目录里，==只需要下载新加的那一个==。' : '依赖清单变了，必须重装，这是应该的。用缓存挂载，还能再快一些。');
        for (const n of rows) { if (me !== run) return; n.style.opacity = 1; await new Promise(r => setTimeout(r, CS.reduced() ? 0 : 130)); }
      };
      controls(bar, [{ type: 'seg', key: 'k', label: '写法', value: 'bad', choices: [['bad', '先拷全部代码'], ['good', '先拷依赖清单'], ['mount', '再加缓存挂载']] }, { type: 'seg', key: 'c', label: '这次改了', value: 'src', choices: [['src', '一行代码'], ['pkg', '加一个依赖'], ['doc', '说明文档'], ['base', '基础镜像']] }, { type: 'toggle', key: 'ign', label: '.dockerignore 排除文档', value: false }], v, draw);
      root.append(bar, el('div', { style: { height: '12px' } }), list, grid, msg); draw(); return () => { run = -1; };
    },
  });

  /* ---------- 瘦身 ---------- */
  CS.demo('ops-slim', {
    type: 'widget', title: '从六百多兆，减到九十几兆',
    intro: '基础镜像是真实的压缩大小；其余几块按一个中等大小的 Node 项目举例。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), strip = el('div', { style: { display: 'flex', height: '56px', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--rule)', background: 'var(--bg3)' } }), key = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px 14px', margin: '10px 0', fontSize: '14px', color: 'var(--ink2)' } }), grid = el('div.w-grid', { style: { margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }), BASE = { full: ['完整版', 447, '有', 'glibc'], slim: ['slim', 87, '有', 'glibc'], alpine: ['alpine', 63, '有', 'musl'], dl: ['distroless', 62, '没有', 'glibc'] };
      const draw = () => {
        const b = BASE[v.b], P = [['基础镜像', b[1], 'gray'], ['运行时依赖', 28, 'blue'], ['你的代码', 2, 'green']]; if (!v.ms) P.push(['开发依赖和编译工具', 95, 'orange'], ['npm 下载缓存', v.cl ? 0 : 45, 'yellow'], ['源码、.git、测试数据', v.ign ? 6 : 36, 'red']); const sum = P.reduce((a, p) => a + p[1], 0); strip.textContent = ''; key.textContent = '';
        P.filter(p => p[1]).forEach(([t, n, c]) => { strip.append(el('div.t-' + c, { title: t + ' ' + n + ' MB', style: { width: n / 653 * 100 + '%', background: 'var(--e)', opacity: 0.82, transition: 'width .35s', borderRight: '1px solid var(--bg)' } })); key.append(el('span.t-' + c, { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } }, el('i', { style: { width: '12px', height: '12px', borderRadius: '3px', background: 'var(--e)' } }), t + ' ' + n + ' MB')); });
        grid.textContent = ''; [['镜像大小', sum + ' MB'], ['新机器拉一次（100 Mbps）', Math.round(sum * 8 / 100) + ' 秒'], ['里面有 shell 吗', b[2]], ['C 库', b[3]]].forEach(([a, x]) => grid.append(el('div.w-cell', el('span', a), el('b', x))));
        msg.innerHTML = CS.inline(!v.ms && (v.cl || v.ign) ? '一处一处地扫，能省一点。==换成多阶段构建，这几样一次就全没了==，根本不用操心清理。' : !v.ms && v.b === 'full' ? '现在有 ' + sum + ' MB，可真正要运行的只有 30 MB。最大的一块是基础镜像，其次是==只有构建时才用得上的东西==。' : !v.ms ? '基础镜像小了，可是编译工具、缓存、源码还都在里面。打开多阶段构建。' : v.b === 'full' ? '多阶段把构建用的东西全留在了上一个阶段。剩下的大头是基础镜像：运行时不需要编译器，换成 slim。' : v.b === 'alpine' ? '比 slim 小了二十几兆，换来的是 musl：带原生扩展的包要重新测一遍。==省的这点空间，不一定抵得过排查一次怪问题的时间==。' : v.b === 'dl' ? '和 alpine 差不多小，C 库还是 glibc，兼容性好。没有 shell，坏人进来了没工具可用；==你排查时也一样，要用临时容器==。' : '到这里已经够小了，而且最省心：该有的都有，兼容性没有问题。大多数团队停在这一步就很好。');
      };
      controls(bar, [{ type: 'seg', key: 'b', label: '基础镜像', value: 'full', choices: [['full', '完整版'], ['slim', 'slim'], ['alpine', 'alpine'], ['dl', 'distroless']] }, { type: 'toggle', key: 'ms', label: '多阶段构建', value: false }, { type: 'toggle', key: 'cl', label: '同一条 RUN 里清缓存', value: false }, { type: 'toggle', key: 'ign', label: '写 .dockerignore', value: false }], v, draw);
      root.append(strip, key, bar, grid, msg); draw();
    },
  });
})();
