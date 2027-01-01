(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'ops-devops', line: 'D', no: 1, freq: 3,
    name: 'DevOps 全景：一行代码怎么走到用户面前', short: 'DevOps 全景', en: 'DevOps Overview', kw: 'DevOps CI CD 持续集成 持续交付 持续部署 流水线 pipeline DORA 前置时间 发布频率 变更失败率 返工率 MTTR 恢复时间 SRE 平台工程 小批量 预发环境 staging 金丝雀 主干开发 环境隔离',
    sum: '从 git push 到全部上线，中间有几道关，每一关在拦什么。',
    lead: '你改了一行代码，点了提交。从这一刻到用户真正用上它，中间要过七八道关。这条线就跟着这一行代码走：==怎么合进去、怎么打包、怎么上线、出了事怎么发现、半夜怎么救==。',
    tldr: [
      'DevOps 不是一个岗位，也不是一个工具，是让==写代码的人和跑服务的人对同一个结果负责==。',
      '**持续集成**：每天都合并到主干，每次合并都自动构建、自动测试。',
      '**持续交付**：随时**能**发，按不按按钮由人决定。**持续部署**：检查全过就**自动**上线。',
      '只构建一次：预发验过的那个镜像==原封不动==送进生产，变的只有配置。',
      '批量越小越安全。一次发 1 个改动，出事就是它；一次发 40 个，光找是谁就要半天。',
      '衡量看五个数：前置时间、发布频率、失败后的恢复时间；变更失败率、返工率。',
      '研究结论：==快和稳不是二选一==，做得好的团队五个数都好。',
      '出了事先止血：回滚、关开关、切流量。找原因放在后面。',
    ],
    body: String.raw`
## 开发想快，运维想稳

以前的分工是这样的：开发写完代码，打个包，连同一份说明文档交给运维。开发的考核是**功能上得多**，运维的考核是**故障出得少**。而大部分故障是变更引起的（Google 说自己约七成），所以对运维来说，==最稳的办法就是别让你发==。

结果是一个月攒一次大发布，半夜停机，一群人盯着。出了问题，开发说「我电脑上是好的」，运维说「我就是照文档做的」。

DevOps 要拆的就是这堵墙：==谁写的代码，谁就要关心它在线上跑得怎么样==；反过来，发布、监控、扩容这些事，要做成开发自己点一下就能完成的工具。

| | 以前 | 现在 |
|---|---|---|
| 发布 | 一个月一次，半夜，人来操作 | 一天很多次，白天，流水线来操作 |
| 环境 | 手工装，每台都有点不一样 | [写成代码](#ops-iac)，要几套有几套 |
| 出了问题 | 先争是谁的锅 | 先回滚，再一起[复盘](#ops-sre) |
| 知识在哪 | 在老张的脑子里 | 在仓库里，谁都能看、能改 |

:::tip DevOps、SRE、平台工程，是什么关系
**DevOps** 是一套理念：打破部门墙、自动化、小步快走、靠数据改进。**SRE** 是 Google 给出的一种具体做法，用[错误预算](#ops-sre)来决定什么时候该快、什么时候该停，Google 自己的比喻是「SRE 这个类，实现了 DevOps 这个接口」。**平台工程**是把流水线、集群、监控做成内部产品，让业务团队自助使用，不用人人都变成 Kubernetes 专家。
:::

## 跟着一行代码走一趟

切换三种情况，看看每一关拦住了什么：

@demo ops-journey

| 关卡 | 拦的是什么 | 细节在哪一站 |
|---|---|---|
| 合并请求 | 看不懂的、跑不过测试的代码 | [Git 与协作](#ops-git)、[持续集成](#ops-ci) |
| 打镜像 | 「我电脑上是好的」 | [镜像与制品](#ops-image) |
| 预发环境 | 配置不对、服务之间对不上 | 本站最后一节 |
| 金丝雀 | 只有真实流量才会暴露的问题 | [发布与回滚](#ops-release) |
| 监控 | 前面几关都漏掉的 | [监控与告警](#ops-metrics) |

:::think 最花时间的是哪一步？
上面的例子里，机器一共忙了 27 分钟，==等同事看代码等了 35 分钟==。真实团队里往往更夸张：改动本身半天写完，然后在各种队列里躺两个星期。所以优化交付速度，先看它在哪里**排队**，再看机器够不够快。
:::

## CI、CD、CD：三个词差在最后一步

| | 自动做到哪一步 | 人还要做什么 | 前提 |
|---|---|---|---|
| **持续集成** CI | 合并、构建、测试 | 决定什么时候打包、发布 | 频繁合并，有靠得住的自动测试 |
| **持续交付** CD | 一直到「随时能发」 | ==点一下发布== | 部署过程完全自动，能随时回滚 |
| **持续部署** CD | 一直到用户面前 | 什么都不用点 | 上面全部，加上金丝雀和自动回滚 |

持续部署很适合网页服务，但手机应用要过商店审核，固件要刷进设备，都做不到每次提交就上线。==持续交付则是所有软件都能追求的目标==。

:::warn 装了 Jenkins，不等于在做持续集成
如果每个人都在自己的分支上闷头写三个星期，月底再合到一起，那么流水线天天是绿的也没用，因为==根本没有「集成」==。DORA 的研究给出的标准是：同时活跃的分支不超过三个，每天至少合进主干一次，没有「封版期」。
:::

## 为什么一次只发一点点

假设每个改动有 5% 的概率带着问题。拖动「每次发几个」，看看会发生什么：

@demo ops-batch

> 一次发布出事的概率 = 1 − (1 − 5%)ⁿ
> 1 个改动：**5%**　　10 个：**40%**　　40 个：**87%**

小批量==并没有让坏改动变少==，该有几个还是几个。它真正改变的是另外三件事：

- **好找**：一次一个，出事就是它；一次 40 个，用二分法也要试五六轮。
- **不连累别人**：回滚时，只退回一个，而不是把 39 个好改动一起退掉。
- **记得住**：刚写完就上线，作者还记得每一行为什么这么写；一个月以后就要从头看起。

大功能怎么切成小块？先把代码合进去，但用[功能开关](#ops-release)关着，对用户不可见；全部写完了再打开。

## 怎么知道自己做得好不好

DORA 是 Google 旗下的一个研究项目，十多年来每年调查大量团队。它现在用五个数来衡量交付能力。点日历格子，加几次发布，看五个数怎么变：

@demo ops-dora

| | 指标 | 怎么算 |
|---|---|---|
| 快不快 | **变更前置时间** | 从代码提交，到它在生产环境跑起来，用了多久 |
| | **发布频率** | 一段时间里发布了多少次 |
| | **失败发布的恢复时间** | 一次发布出了问题、需要马上处理，多久恢复 |
| 稳不稳 | **变更失败率** | 需要马上回滚或打补丁的发布，占多少 |
| | **返工率** | 因为线上出事而临时加的发布，占多少 |

很多资料里还写着「四个指标」和 MTTR。变化是这样的：2023 年把「平均恢复时间」收窄成==只算发布引起的失败==，机房断电不再算在里面；2024 年加上了第五个，返工率。

:::warn 指标一旦变成考核，就会失真
要求「每人每天至少发布一次」，马上就会有人把一个改动拆成五次空发布。DORA 自己也提醒：别把指标当目标，别只看一个，==别拿一个手机应用和一个网页服务去比==。最有用的比较，是和三个月前的自己比。
:::

## 同一份代码，跑在好几个地方

| 环境 | 给谁用 | 特点 |
|---|---|---|
| 开发 | 自己 | 随便折腾，坏了重建 |
| 测试 | 测试同事、自动化测试 | 数据是造的，随时可以清空 |
| **预发** | 上线前最后确认 | ==尽量和生产一模一样== |
| **生产** | 真实用户 | 改动只能走流水线 |

这里只有一条铁律：==换环境，只换配置，不换包==。如果测试环境一个包、生产环境重新打一个包，中间依赖的版本可能已经变了，测试就白做了。

配置放在哪？数据库地址、开关这些放环境变量或配置中心；密码、证书放专门的[密钥管理](#ops-security)系统。代码仓库里只留「需要哪些配置」，不留值。

:::case 预发通过了，线上还是挂了，为什么？
最常见的差别有四个：**数据量**，预发表里一万行，线上一亿行，同一句 SQL 走了不同的[索引](#mysql-index)；**流量**，预发没有并发，锁冲突和缓存失效都不会出现；**数据的脏**，线上有五年前的老数据，字段是空的；**配置**，连接池、超时、开关不一样。所以预发只能挡住一部分，剩下的要靠==小流量试一下真实环境==。
:::
`,
    myths: [
      { s: '招两个 DevOps 工程师，我们就实现 DevOps 了。', v: false, w: '如果只是把「运维部」改名叫「DevOps 部」，开发照样写完就扔过去，墙还在那里。关键是==开发也要对线上负责==，并且有自助的工具能做到。' },
      { s: '发布越频繁，线上事故就越多。', v: false, w: '每次发布确实都有风险，但发得少意味着每次带的改动多，更容易出事，也更难找原因。DORA 多年的调查里，==速度和稳定是一起变好的==，不是此消彼长。' },
      { s: '持续交付和持续部署是一个意思，都叫 CD。', v: false, w: '差一个按钮。持续交付是「随时可以发」，发不发由人决定；持续部署是「检查通过就自动发」。很多受监管的行业只做前者。' },
      { s: '预发环境全部测过了，上线以后仍然可能出问题。', v: true, w: '数据量、并发、历史脏数据、第三方服务，这些在预发都很难做到和线上一样。所以上线本身也要分步走：先一小部分流量，看指标，再扩大。' },
    ],
    qa: [
      { lv: 3, q: '从提交代码到上线，你们的流程是怎样的？', a: '可以按关卡讲，每一关说清楚「拦什么、多久」：\n\n1. **合并请求**：自动跑代码规范、单元测试，至少一个同事评审\n2. **合进主干**：自动构建镜像，用提交编号打标签，扫描漏洞\n3. **预发**：部署同一个镜像，跑冒烟测试和核心流程\n4. **生产**：先发一小部分（金丝雀），看错误率和延迟，没问题再滚动更新\n5. **上线后**：观察十几分钟，有异常就回滚\n\n最后补一句==时间==：整个过程大约多久，哪一步最慢，你做过什么优化。', f: [
        { q: '怎么保证测试过的和线上跑的是同一份代码？', a: '只构建一次。镜像用提交编号做标签，==部署时用摘要（sha256）引用==，摘要由内容算出来，变一个字节就对不上。从预发到生产只改配置，不重新构建。' },
        { q: '这条流程里最慢的是哪一步，怎么优化？', a: '通常是等人：等评审、等排期、等审批窗口。办法是把改动拆小，一次评审十几分钟就能看完；规范类的问题交给机器查，人只看逻辑；低风险的改动取消人工审批。机器那部分再靠[并行和缓存](#ops-ci)提速。' },
        { q: '紧急修复也要走完整个流程吗？', a: '要走同一条流水线，可以跳过一部分慢的检查，但==不能绕开流水线直接改服务器==。否则下次正常发布会把手工改的内容覆盖掉，问题又回来。平时流水线跑得越快，紧急时就越没有绕开它的理由。' },
      ] },
      { lv: 3, q: '持续集成、持续交付、持续部署有什么区别？', a: '- **持续集成**：频繁把代码合到主干，每次都自动构建和测试，目的是尽早发现冲突和错误\n- **持续交付**：在此基础上，把部署也自动化，==主干随时处于可以发布的状态==，发布由人点按钮\n- **持续部署**：连按钮也去掉，检查全部通过就自动上生产', f: [
        { q: '什么样的系统不适合持续部署？', a: '发出去就收不回来的：手机应用要经过商店审核、用户还不一定更新；固件要刷进设备。还有受监管的行业，需要留下人工审批的记录。这些都可以做到持续交付。' },
        { q: '没有多少自动化测试，能做持续部署吗？', a: '不能。去掉人工确认的前提是==机器比人更可靠地发现问题==。可以先从持续集成做起，给核心流程补测试，再加上金丝雀和自动回滚，等连续一段时间都没有漏网的问题，再去掉按钮。' },
      ] },
      { lv: 2, q: '为什么说小批量发布更安全？', a: '假设每个改动有 5% 的概率有问题：一次发 1 个，出事概率 5%；一次发 40 个，出事概率 87%。\n\n坏改动的总数没有变，变的是：\n- 出事后**马上知道是哪一个**\n- 回滚**不连累**其他改动\n- 作者**还记得**自己写了什么，修得快\n- 每个功能**更早**到用户手里，更早知道有没有用', f: [
        { q: '一个大功能要写一个月，怎么小批量？', a: '- **功能开关**：代码每天合进主干并上线，但开关是关的，用户看不到\n- **先加后换**：新旧两套实现并存，先让一小部分调用走新的，最后删掉旧的\n- **按层切**：先上数据库的新字段，再上写入，再上读取，最后上界面，每一步都能单独上线、单独回滚' },
        { q: '每次发布都要停机半小时，怎么可能天天发？', a: '所以要先解决停机：[滚动更新或蓝绿](#deploy)让新旧版本同时在线，数据库改动做到[新旧代码都能用](#ops-release)。发布不再影响用户，才谈得上提高频率。' },
      ] },
      { lv: 2, q: '怎么衡量一个团队的交付能力？', a: '看 DORA 的五个指标：\n\n- **快**：变更前置时间、发布频率、失败发布的恢复时间\n- **稳**：变更失败率、返工率\n\n一定要==两边一起看==：只看快，会为了数字乱发；只看稳，会变成不敢发。', f: [
        { q: '前置时间从什么时候开始算？', a: '从代码提交到版本库开始，到它在生产环境跑起来为止。不包括需求讨论和写代码的时间，因为那部分差别太大，不好比较。' },
        { q: '以前说的 MTTR，为什么改了？', a: '原来的「平均恢复时间」把机房断电、光缆被挖断都算进去，和交付能力没什么关系。2023 年起只统计==由发布引起的、需要马上处理的失败==。另外平均值容易被一次大事故拉偏，看中位数更合适。' },
        { q: '这些指标怎么会被刷？', a: '把一个改动拆成几次空发布，发布频率就上去了；出了小问题不登记，失败率就下来了。所以不要拿它考核个人，也不要在差别很大的团队之间排名，用来看==自己的趋势==最合适。' },
      ] },
      { lv: 2, q: '什么是 DevOps？和 SRE 有什么关系？', a: 'DevOps 是一套理念：让开发和运维对同一个结果负责，靠自动化、小批量、快速反馈来做到又快又稳。\n\nSRE 是一种具体的落地方式，==用软件工程的方法做运维==：给服务定一个可靠性目标，剩下的「允许出错的额度」用来发布和冒险，额度用完就停下来修稳定性；同时限制重复性手工活的占比。', f: [
        { q: '公司很小，没有专门的运维，怎么开始？', a: '按收益排序：1. 代码进版本库，部署写成脚本，任何人都能一条命令发布；2. 加上自动测试和流水线；3. 有监控和告警，出事比用户先知道；4. 能一键回滚。集群、服务网格这些可以以后再说，优先用云厂商托管的服务。' },
        { q: '「谁开发谁运维」会不会让开发累死？', a: '如果只是把值班甩给开发，会的。所以要配套：平台把发布、监控、扩容做成自助的；告警只留真正需要人处理的；每次事故之后有时间去修根因。好处是，==被自己的代码半夜叫醒过，下次就会写好超时和降级==。' },
      ] },
      { lv: 1, q: '预发环境应该怎么建，数据从哪里来？', a: '原则是==除了规模，其他都和生产一样==：同样的镜像、同样的部署脚本、同样的中间件版本、同样的网络限制。机器可以少几台，但不要「生产是集群、预发是单机」。\n\n数据有两种来源：从生产抽一部分，==脱敏==以后导入；或者用脚本造，重点造出各种边界情况。', f: [
        { q: '脱敏具体要做什么？', a: '姓名、手机号、身份证、地址、银行卡都要替换。简单打码会让数据失去意义，更好的是==保持格式和对应关系的替换==：同一个手机号在每张表里都换成同一个假号码，这样关联查询还能用。脱敏要在离开生产环境之前完成。' },
        { q: '好几个团队共用一套预发，总是互相影响，怎么办？', a: '给每个合并请求临时拉起一套环境，用完就删；如果服务太多，拉不起全套，就只部署改动的那个服务，用请求头里的标记==把测试流量路由到它==，其他服务共用稳定版本。' },
      ] },
    ],
    refs: [
      ['DORA：软件交付的五个指标', 'https://dora.dev/guides/dora-metrics/'],
      ['DORA：指标的演变（四个变五个）', 'https://dora.dev/guides/dora-metrics/history/'],
      ['DORA：持续交付和持续部署的区别', 'https://dora.dev/capabilities/continuous-delivery/'],
      ['DORA：主干开发', 'https://dora.dev/capabilities/trunk-based-development/'],
      ['DORA：小批量工作', 'https://dora.dev/capabilities/working-in-small-batches/'],
      ['Google SRE 工作手册：SRE 与 DevOps 的关系', 'https://sre.google/workbook/how-sre-relates/'],
      ['Google SRE：约七成的故障来自变更', 'https://sre.google/sre-book/introduction/'],
      ['十二要素应用：配置与环境', 'https://12factor.net/zh_cn/config'],
    ],
  });

  /* ---------- 一行代码的旅程 ---------- */
  CS.demo('ops-journey', {
    title: '一行代码，走到用户面前', size: [980, 440], minW: 740,
    options: [{ key: 'm', label: '情况', choices: [['ok', '一路顺利'], ['fail', '测试没过'], ['bad', '上线后出错']] }],
    intro: '左下角记着过了哪些关、到了第几分钟；右下角是生产环境的 10 台机器。',
    setup(s) {
      const T = [['dev', 'laptop', '你的电脑'], ['repo', 'db', '代码仓库'], ['ci', 'gear', '流水线'], ['reg', 'box', '镜像仓库'], ['pre', 'server', '预发环境'], ['prod', 'cloud', '生产环境']];
      T.forEach(([k, i, l], j) => { s.n[k] = s.host(66 + j * 168, 62, i, { label: l, tone: j ? 'gray' : 'blue', k: 1.2 }); }); for (let i = 0; i < 5; i++) s.link(s.n[T[i][0]], s.n[T[i + 1][0]], { dash: true });
      s.d.tb = s.table(26, 146, { title: '过了哪些关', cols: [{ w: 136, t: '关卡', mono: false }, { w: 196, t: '结果', mono: false }, { w: 98, t: '第几分钟', mono: false }], min: 8, rh: 28, size: 14 });
      s.panel(484, 146, 470, 176, '生产环境'); s.d.v = Array.from({ length: 10 }, (_, i) => s.box(536 + (i % 5) * 91, 202 + Math.floor(i / 5) * 54, 78, 42, { label: 'v41', tone: 'blue', mono: true, size: 14.5 })); s.n.er = s.text(719, 302, '错误率 0.1%', { size: 14, cls: 'mut', weight: 600 });
      s.n.t = s.text(719, 366, '还没开始', { size: 19, weight: 700 }); s.n.w = s.text(719, 396, '', { size: 14, cls: 'mut' });
      s.row = (a, b, m, tone) => { s.d.tb.add([a, b, m], { tone }); if (m !== '') s.n.t.label('从提交开始，第 ' + m + ' 分钟'); }; s.up = (i, v, t) => { s.d.v[i].label(v).tone(t); if (!s.instant) s.d.v[i].pulse(1, 1.1); };
    },
    steps: o => {
      const push = { t: '推上去，发起合并请求', d: '改动先放在自己的分支上。它有一个编号 {a1b2c3d}，从现在起一路跟着它：==线上跑的到底是哪份代码，就靠这个编号对得上==。', async run(s) { await s.fly(s.n.dev, s.n.repo, { label: 'a1b2c3d', tone: 'blue', mono: true }); s.n.repo.tone('blue'); s.row('发起合并请求', '改动 1 行', '0', 'blue'); } };
      const check = { t: '仓库喊醒流水线，机器先查一遍', d: '流水线找一台==干净的机器==，把代码拉下来，从零开始跑：代码规范、单元测试。快的放前面，越早失败越省时间。', async run(s) { await s.fly(s.n.repo, s.n.ci, { label: '有新提交', tone: 'blue' }); s.n.ci.tone('yellow'); await s.wait(300); s.row('代码规范', '通过', '1', 'green'); await s.wait(260); s.row('单元测试', '428 个全过', '2', 'green'); s.n.ci.tone('green'); } };
      const review = { t: '同事看代码，点了同意', d: '机器查得出语法和已知的错误，查不出「这个需求理解错了」。这一步==花了 35 分钟，几乎全是在等人有空==。', async run(s) { await s.wait(500); s.row('同事评审', '同意，合进主干', '37', 'green'); s.n.w.label('其中等人：35 分钟'); s.n.repo.tone('green'); if (!s.instant) s.n.repo.pulse(); } };
      const image = { t: '打成镜像，存进镜像仓库', d: '把代码和它需要的一切装进一个箱子，贴上编号。==从这里往后只搬运，不再构建==，预发和生产用的是同一个箱子。', async run(s) { await s.fly(s.n.ci, s.n.reg, { label: 'app:a1b2c3d', tone: 'orange', mono: true, ms: 1000 }); s.n.reg.tone('orange'); s.row('打镜像、扫漏洞', '没有高危漏洞', '41', 'green'); } };
      const stage = { t: '先送到预发环境', d: '同一个镜像，只是配置不同。跑几条最重要的流程：登录、下单、付款。', async run(s) { await s.fly(s.n.reg, s.n.pre, { label: '同一个镜像', tone: 'orange' }); s.n.pre.tone('green'); s.row('预发环境', '核心流程走通', '47', 'green'); } };
      const canary = { t: '生产环境，先只换一台', d: '这一台叫**金丝雀**，只接十分之一的流量。盯 10 分钟：它的错误率、延迟，和另外九台一样吗？', async run(s) { await s.fly(s.n.pre, s.n.prod, { label: '先换 1 台', tone: 'orange' }); s.n.prod.tone('yellow'); s.up(0, 'v42', 'yellow'); await s.wait(500); s.n.er.label('v42 错误率 0.1%，v41 错误率 0.1%'); s.row('金丝雀 1 / 10', '指标和旧版一样', '57', 'green'); } };
      const all = { t: '没问题，再换剩下九台', d: '一台一台换，旧的那台处理完手上的请求才退出，==用户完全没有感觉==。', async run(s) { for (let i = 0; i < 10; i++) { s.up(i, 'v42', 'green'); await s.wait(90); } s.n.prod.tone('green'); s.n.er.label('错误率 0.1%'); s.row('全部上线', '10 / 10', '62', 'green'); } };
      const watch = { t: '上线不是终点', d: '监控继续盯着，结果回到你这里。从提交到全部用上，一共 62 分钟，==机器忙了 27 分钟，等人 35 分钟==。想更快，先想办法少等人。', async run(s) { await s.fly(s.n.prod, s.n.dev, { label: '一切正常', tone: 'green', arc: 40, ms: 1500 }); s.n.w.label('机器 27 分钟，等人 35 分钟'); } };
      if (o.m === 'ok') return [push, check, review, image, stage, canary, all, watch];
      if (o.m === 'fail') return [push,
        { t: '单元测试没过', d: '有 3 个用例失败。流水线变红，==这个改动被挡在主干外面==，后面的关卡一个都不会启动。', async run(s) { await s.fly(s.n.repo, s.n.ci, { label: '有新提交', tone: 'blue' }); s.row('代码规范', '通过', '1', 'green'); await s.wait(260); s.row('单元测试', '3 个失败', '2', 'red'); s.n.ci.tone('red'); if (!s.instant) await s.n.ci.shake(); } },
        { t: '第 2 分钟，你就知道了', d: '你还坐在电脑前，还记得刚才改了什么。==同一个错误，发现得越晚，修起来越贵==：在这里是几分钟，在线上就是一次事故。', async run(s) { await s.fly(s.n.ci, s.n.dev, { label: '3 个用例没过', tone: 'red', arc: 40, ms: 1300 }); s.n.dev.tone('red'); } },
        { t: '改好，再推一次', d: '新的提交有新的编号，流水线重新来一遍，这次全绿。', async run(s) { s.n.dev.tone('blue'); await s.fly(s.n.dev, s.n.repo, { label: 'e5f6a7b', tone: 'blue', mono: true }); s.row('改好再推', '新编号 e5f6a7b', '20', 'blue'); await s.fly(s.n.repo, s.n.ci, { label: '再跑一遍', tone: 'blue' }); s.n.ci.tone('green'); s.row('规范、单元测试', '全部通过', '22', 'green'); } },
        { t: '用户什么都不知道', d: '生产环境一直是 v41，没有任何人受影响。==流水线变红是它在正常工作==，不是坏事。', async run(s) { if (!s.instant) for (let i = 0; i < 10; i += 3) { s.d.v[i].pulse(1, 1.08); await s.wait(120); } s.n.er.label('错误率 0.1%，从头到尾没变过'); } }];
      return [
        { t: '前面的关都过了', d: '规范、测试、评审、预发，全部通过。可是有一种情况谁都没想到：==线上有一批五年前的老订单，某个字段是空的==。', async run(s) { for (const [a, b] of [['dev', 'repo'], ['repo', 'ci'], ['ci', 'reg'], ['reg', 'pre']]) { await s.fly(s.n[a], s.n[b], { label: '', w: 22, h: 16, tone: 'green', ms: 320 }); s.n[b].tone('green'); } s.row('检查和评审', '全部通过', '37', 'green'); s.row('预发环境', '核心流程走通', '47', 'green'); } },
        { t: '金丝雀的错误率跳了起来', d: '只换了一台，它的错误率是 4.8%，另外九台还是 0.1%。==两边同时在跑，一对比就知道是新版本的问题==，不是网络，也不是下游。', async run(s) { await s.fly(s.n.pre, s.n.prod, { label: '先换 1 台', tone: 'orange' }); s.up(0, 'v42', 'yellow'); await s.wait(500); s.up(0, 'v42', 'red'); s.n.er.label('v42 错误率 4.8%，v41 错误率 0.1%').tone('red'); s.n.prod.tone('red'); s.row('金丝雀 1 / 10', '错误率 4.8%', '50', 'red'); if (!s.instant) await s.d.v[0].shake(); } },
        { t: '自动停止，换回旧版', d: '发布系统发现指标超标，自己停下来，把那一台换回 v41。==只有约十分之一的请求经过它，持续了 3 分钟==，其中不到二十分之一真的出错。', async run(s) { s.up(0, 'v41', 'blue'); s.n.er.label('错误率 0.1%').tone(null); s.n.prod.tone('green'); s.row('自动回滚', '换回 v41', '51', 'yellow'); } },
        { t: '主干上也要撤掉', d: '用 {git revert} 生成一个反向的提交。否则主干上还留着坏代码，==下一个人发布时会把它再带上去==。', async run(s) { await s.fly(s.n.dev, s.n.repo, { label: '撤销 a1b2c3d', tone: 'yellow', ms: 900 }); s.row('撤销提交', 'git revert', '55', 'yellow'); } },
        { t: '补上漏掉的那一关', d: '复盘时不问「是谁写的」，而是问：==为什么前面几关都没拦住？== 给测试数据加上空字段的老订单，下次在第 2 分钟就能发现。', async run(s) { s.row('补一条测试', '老订单的空字段', '第二天', 'purple'); s.n.t.label('下次，在第 2 分钟就会发现'); await s.fly(s.n.dev, s.n.ci, { label: '新的用例', tone: 'purple', arc: 34, ms: 1100 }); s.n.ci.tone('purple'); } }];
    },
  });

  /* ---------- 批量大小 ---------- */
  CS.demo('ops-batch', {
    type: 'sim', title: '攒一车再发，还是做完一个发一个', size: [980, 380], minW: 700,
    stats: [{ key: 'w', label: '一个改动平均等多久', tone: 'yellow' }, { key: 'r', label: '出事的发布', tone: 'red' }, { key: 'f', label: '每次出事影响多久', tone: 'red' }, { key: 'g', label: '被连累退回的好改动', tone: 'purple' }],
    controls: [{ type: 'range', key: 'n', label: '每次发几个', min: 1, max: 40, value: 20, fmt: x => x + ' 个' }, { type: 'range', key: 'p', label: '每个改动有问题的概率', min: 0, max: 20, value: 5, fmt: x => x + '%' }, { type: 'button', label: '清零重来', act: (s, v, api) => api.reset() }],
    init(s, v, api) {
      s.d = { q: [], b: [], acc: 0, day: 0, ph: 'wait', t: 0, rel: 0, inc: 0, ws: 0, sh: 0, inn: 0, mins: 0, n: 0 };
      s.panel(20, 44, 330, 262, '写完了，等着发布'); s.panel(630, 44, 330, 262, '生产环境'); s.path('M352 175H626', { tone: 'gray', dash: true, lw: 2 }); s.n.go = s.text(489, 152, '', { size: 14.5, weight: 700 }); s.n.st = s.text(795, 332, '正常', { size: 17, weight: 700, tone: 'green' }); s.n.day = s.text(185, 332, '', { size: 14, cls: 'mut' });
      s.at = (side, i) => [(side ? 650 : 40) + (i % 10) * 30 + 10, 88 + Math.floor(i / 10) * 30]; this.say(v, api);
      for (let i = 0, k = Math.floor(v.n * 0.6); i < k; i++) { const [x, y] = s.at(0, i); s.d.q.push({ n: s.box(x, y, 24, 24, { label: '', tone: 'blue', r: 5 }), bad: Math.random() * 100 < v.p, at: -(k - i) / 5 }); }
    },
    say(v, api) { const p = 1 - Math.pow(1 - v.p / 100, v.n), r = v.n > 1 ? Math.ceil(Math.log2(v.n)) : 0; api.log('每次带 **' + v.n + '** 个改动，一次发布出事的概率是 **' + (p > 0.995 ? '99% 以上' : Math.round(p * 100) + '%') + '**。' + (v.n === 1 ? '出事了不用找，==就是它==，回滚 10 分钟。' : '出事以后就算用二分法找，每个问题也要试 **' + r + '** 轮。') + '画面里 1 秒大约是大半天，每天写完 5 个改动；每试一轮按 15 分钟算。'); },
    change(k, s, v, api) { this.say(v, api); },
    tick(s, dt, v, api) {
      const d = s.d; d.acc += dt * 4; d.day += dt * 0.8;
      while (d.acc >= 1) { d.acc--; if (d.q.length < 70) { const [x, y] = s.at(0, d.q.length), n = s.box(x, y, 24, 24, { label: '', tone: 'blue', r: 5 }); if (!s.instant) n.pop(200); d.q.push({ n, bad: Math.random() * 100 < v.p, at: d.day }); } }
      const lay = (L, side) => L.forEach((c, i) => { const [x, y] = s.at(side, i), k = Math.min(1, dt * 9); c.n.set({ x: c.n.x + (x - c.n.x) * k, y: c.n.y + (y - c.n.y) * k }); }); lay(d.q, 0);
      const ship = L => { L.forEach(c => { d.ws += d.day - c.at; d.sh++; c.n.tone('green'); c.n.out(500); }); };
      if (d.ph === 'wait') { if (d.q.length >= v.n) { d.b = d.q.splice(0, v.n); d.n = v.n; d.ph = 'go'; d.t = 0; d.rel++; d.k0 = 0; s.n.go.label('发布 ' + v.n + ' 个'); } }
      else if (d.ph === 'go') { d.t += dt; lay(d.b, 1); if (d.t > (d.n === 1 ? 0.16 : 0.75)) { s.n.go.label(''); const bad = d.b.filter(c => c.bad).length; if (bad) { d.inc++; d.inn += d.b.length - bad; d.mins += 10 + 15 * (d.n > 1 ? Math.ceil(Math.log2(d.n)) : 0) * bad; d.ph = 'find'; d.t = 0; d.c = d.b.slice(); d.b.forEach(c => c.n.tone('yellow')); } else { ship(d.b); d.b = []; d.ph = 'wait'; } } }
      else if (d.ph === 'find') {
        d.t += dt; lay(d.b, 1); if (d.t > (d.n === 1 ? 0.35 : 0.42)) { d.t = 0; if (d.c.length > 1) { const h = d.c.slice(0, Math.ceil(d.c.length / 2)), keep = h.some(c => c.bad) ? h : d.c.slice(h.length); d.c.forEach(c => { if (!keep.includes(c)) c.n.tone('gray'); }); d.c = keep; } else { const x = d.c[0]; x.n.tone('red'); x.n.to({ y: x.n.y + 46, o: 0 }, 520).then(() => x.n.remove()); d.b.splice(d.b.indexOf(x), 1); if (d.b.some(c => c.bad)) { d.c = d.b.slice(); d.b.forEach(c => c.n.tone('yellow')); } else { ship(d.b); d.b = []; d.ph = 'wait'; } } }
      }
      const m = d.ph === 'find' ? '出事了，正在找是谁：还剩 ' + d.c.length + ' 个嫌疑' : '正常'; if (m !== d.m) { d.m = m; s.n.st.label(m).tone(d.ph === 'find' ? 'red' : 'green'); } s.n.day.label('第 ' + Math.floor(d.day + 1) + ' 天，已经发布 ' + d.rel + ' 次');
      api.stat('w', d.sh ? (d.ws / d.sh < 0.95 ? '不到 1 天' : (d.ws / d.sh).toFixed(1) + ' 天') : '–'); api.stat('r', d.rel ? d.inc + ' / ' + d.rel : '0'); api.stat('f', d.inc ? Math.round(d.mins / d.inc) + ' 分钟' : '–'); api.stat('g', d.inn + ' 个');
    },
  });

  /* ---------- 五个指标 ---------- */
  CS.demo('ops-dora', {
    type: 'widget', title: '从四周的发布记录，算出五个指标',
    intro: '日历是四周，每个圆点是一次发布。先选要加哪一种，再点格子；也可以直接看三个现成的团队。',
    mount(root, { controls }) {
      const K = { ok: ['正常发布', 'green'], bad: ['出事，马上处理', 'red'], fix: ['临时加的修复', 'yellow'] }, LT = [[1, '1 小时'], [4, '4 小时'], [24, '1 天'], [72, '3 天'], [168, '1 周'], [504, '3 周'], [720, '1 个月']], RT = [[10, '10 分钟'], [30, '30 分钟'], [120, '2 小时'], [480, '8 小时'], [1440, '1 天'], [4320, '3 天']];
      const wd = f => Array.from({ length: 28 }, (_, i) => (i % 7 < 5 ? f(i) : [])), TEAM = { slow: ['一个月一发', () => { const a = wd(() => []); a[23] = ['bad']; a[24] = ['fix']; return a; }, 5, 4], good: ['每天都发', () => wd(i => (i === 9 ? ['ok', 'bad', 'fix'] : i === 22 ? ['bad', 'ok'] : i % 3 ? ['ok', 'ok'] : ['ok', 'ok', 'ok'])), 1, 1], mess: ['发得快，但是乱', () => wd(i => (i % 2 ? ['ok', 'bad', 'fix'] : ['bad', 'fix', 'ok', 'fix'])), 0, 2] };
      let D = TEAM.good[1](), brush = 'ok', on = 'good'; const v = {}, top = el('div.w-chips', { style: { marginBottom: '12px' } }), pen = el('div.w-chips', { style: { margin: '12px 0' } }), cal = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(7,minmax(0,1fr))', gap: '5px' } }), bar = el('div.d-panel'), out = el('div.w-grid', { style: { marginTop: '14px' } }), msg = el('p', { 'aria-live': 'polite', style: { margin: '14px 0 0', lineHeight: 1.75 } });
      root.append(top, cal, pen, bar, out, msg); const chip = (t, act, fn, tone) => el('button' + (tone ? '.t-' + tone : ''), { type: 'button', 'aria-pressed': String(act), style: { fontFamily: 'var(--sans)' }, onclick: fn }, t);
      const draw = () => {
        top.textContent = ''; Object.entries(TEAM).forEach(([k, t]) => top.append(chip(t[0], on === k, () => { on = k; D = t[1](); ref.lt.set(t[2]); ref.rt.set(t[3]); draw(); }))); top.append(chip('清空，自己加', on === '', () => { on = ''; D = D.map(() => []); draw(); }));
        pen.textContent = ''; pen.append(el('span', { style: { alignSelf: 'center', fontSize: '14px', color: 'var(--ink2)' } }, '点格子时加：')); Object.entries(K).forEach(([k, x]) => pen.append(chip(x[0], brush === k, () => { brush = k; draw(); }, x[1])));
        cal.textContent = ''; D.forEach((c, i) => cal.append(el('button', { type: 'button', 'aria-label': '第 ' + (i + 1) + ' 天，' + c.length + ' 次发布', style: { minHeight: '50px', borderRadius: '7px', border: '1px solid var(--rule)', background: i % 7 < 5 ? 'var(--panel)' : 'var(--bg3)', padding: '4px', display: 'flex', flexWrap: 'wrap', gap: '4px', alignContent: 'center', justifyContent: 'center' }, onclick: () => { on = null; if (c.length >= 6) c.length = 0; else c.push(brush); draw(); } }, c.map(x => el('i.t-' + K[x][1], { style: { width: '13px', height: '13px', borderRadius: '50%', background: 'var(--e)', display: 'block' } })))));
        const A = D.flat(), N = A.length, c = k => A.filter(x => x === k).length, pc = k => (N ? Math.round(c(k) / N * 100) : 0), pd = N / 20;
        out.textContent = ''; [['变更前置时间', LT[v.lt][1], '快'], ['发布频率', !N ? '没有发布' : pd >= 1 ? '每个工作日 ' + (pd % 1 ? pd.toFixed(1) : pd) + ' 次' : '每 ' + (1 / pd).toFixed(pd < 0.5 ? 0 : 1) + ' 个工作日一次', '快'], ['失败发布的恢复时间', c('bad') ? RT[v.rt][1] : '没有失败过', '快'], ['变更失败率', N ? c('bad') + ' / ' + N + ' = ' + pc('bad') + '%' : '–', '稳'], ['返工率', N ? c('fix') + ' / ' + N + ' = ' + pc('fix') + '%' : '–', '稳']].forEach(([a, b, k]) => out.append(el('div.w-cell', el('span', k + '：' + a), el('b', { style: { fontFamily: 'var(--sans)' } }, b))));
        const fast = pd >= 0.8 && v.lt <= 2, calm = pc('bad') <= 15 && pc('fix') <= 15;
        msg.innerHTML = CS.inline(!N ? '一次都没发布过，失败率当然是零，==但这不叫稳==。' : fast && calm ? '**又快又稳。** 失败还是会有，可是每次改动小、恢复快，影响有限。' : fast ? '**发得很快，但一半精力在救火。** 临时修复多，说明问题是带到线上才发现的，先补自动测试和金丝雀，别急着更快。' : pc('bad') > 30 ? '**又慢又不稳。** 攒了几周的改动一次上线，出了事很难知道是谁，恢复也慢。==发得少并没有换来稳定==。' : '发得不多，暂时还算稳。看看前置时间：代码写完以后，在哪里躺了这么久？');
      };
      const ref = controls(bar, [{ type: 'range', key: 'lt', label: '提交到上线，一般多久', min: 0, max: 6, value: 1, fmt: x => LT[x][1] }, { type: 'range', key: 'rt', label: '出事后，多久恢复', min: 0, max: 5, value: 1, fmt: x => RT[x][1] }], v, () => { on = null; draw(); }); draw();
    },
  });
})();
