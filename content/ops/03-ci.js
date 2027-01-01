(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'ops-ci', line: 'D', no: 3, freq: 3,
    name: '持续集成：让每次合并都放心', short: '持续集成', en: 'Continuous Integration', kw: 'CI 流水线 pipeline GitHub Actions GitLab CI Jenkins runner job step 缓存 cache 制品 artifact 分片 shard 关键路径 不稳定的测试 flaky 重试 合并队列 merge queue 测试金字塔 单元测试 集成测试 端到端 退出码 pipefail monorepo',
    sum: '流水线怎么变快，红灯怎么才有人信，绿灯什么时候会骗人。',
    lead: '流水线只做一件事：找一台干净的机器，把你的代码从头跑一遍，然后告诉你行不行。难的是让它==够快==，快到大家愿意等；还要==够准==，红了就是真有问题，绿了就是真没问题。',
    tldr: [
      '每次都用==干净的机器从零开始==，所以「我电脑上是好的」不算数。',
      '合并之前的检查最好在 ==10 分钟==以内。超过了，大家就会攒着一起提交。',
      '总时间由**关键路径**决定：那一串必须一个等一个的任务。==不在这条线上的任务，再快也没用==。',
      '**缓存**是为了快，丢了只会变慢；**制品**是产出，丢了就没法发布。',
      '测试按金字塔分：单元测试最多，集成测试次之，端到端只测命脉。',
      '1000 个用例，每个只有千分之一的概率无缘无故失败，==流水线也有 63% 的概率是红的==。',
      '两个改动各自都绿，合起来可能是红的。**合并队列**测的是「合并以后的样子」。',
      '流水线只看退出码。{npm test | tee log} 默认取的是最后一个命令的结果，==测试挂了也是绿的==。',
    ],
    body: String.raw`
## 一台干净的机器，从零跑一遍

你推上代码，平台就分配一台全新的机器（叫 **runner**），执行仓库里写好的步骤，跑完就销毁。下一次又是全新的一台。

为什么每次都要从零开始？因为你的电脑上有太多「碰巧」：碰巧装过某个库，碰巧设过某个环境变量，碰巧有个忘了提交的文件。==干净的机器会把所有碰巧都暴露出来==。

~~~yaml .github/workflows/ci.yml
on:
  pull_request:                 # 有人发起或更新合并请求
  merge_group:                  # 进了合并队列，后面会讲
concurrency:                    # 同一个请求又推了新代码，旧的那次不用跑完了
  group: ci-${'$'}{{ github.ref }}
  cancel-in-progress: true
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix: { shard: [1, 2, 3, 4] }          # 四台机器，各跑四分之一
    steps:
      - uses: actions/checkout@<40 位提交编号>   # 固定到提交，不要写 v4 这种标签
      - uses: actions/setup-node@<40 位提交编号>
        with: { node-version-file: .nvmrc, cache: npm }
      - run: npm ci                             # 严格照锁文件装，对不上就报错
      - run: npx jest --shard=${'$'}{{ matrix.shard }}/4
~~~

别的平台换了名字，结构是一样的：

| | GitHub Actions | GitLab CI | Jenkins |
|---|---|---|---|
| 配置放在哪 | {.github/workflows/*.yml} | {.gitlab-ci.yml} | {Jenkinsfile} |
| 一组任务 | job | job，按 stage 分批 | stage |
| 干活的机器 | runner | runner | agent |
| 特点 | 现成的动作多，和仓库在一起 | 内建功能全，适合自己部署 | 最老、插件最多，要自己维护 |

配置放在仓库里，本身就是一大进步：流水线怎么改的、谁改的、为什么改，都有记录，也要经过评审。

## 从 40 分钟，压到 10 分钟

DORA 的建议是，测试最好几分钟跑完，==上限大约 10 分钟==。超过了，大家会先去干别的，回来早忘了刚才改了什么。

下面是一条真实感很强的慢流水线。先别急着加机器，看看时间到底花在哪：

@demo ops-pipeline

四种办法，要按顺序用：

1. **能同时做的，同时做**。代码规范和测试互不相干，没有理由排队。
2. **别重复下载**。依赖没变，就用上次的缓存。
3. **把最长的切开**。用例分成几份，每台机器跑一份。
4. **能不跑就不跑**。只改了文档，就跳过测试；大仓库里只跑受影响的模块。

:::key 先找关键路径，再优化
从开始到结束，==必须一个等一个的最长那一串==，叫关键路径。总时间就等于它的长度。把一个不在关键路径上的任务从 6 分钟优化到 1 分钟，总时间一秒都不会少。
:::

## 缓存和制品，不是一回事

| | 缓存 cache | 制品 artifact |
|---|---|---|
| 存什么 | 能重新得到的：下载好的依赖、编译的中间结果 | 这一次的产出：安装包、镜像、测试报告 |
| 丢了会怎样 | 慢一点，==结果必须一样== | 没法发布，出了事没法追查 |
| 怎么找到它 | 按键查找 | 跟着这一次运行走 |

缓存最关键的是**键**怎么写。依赖缓存的键里要有==锁文件的哈希==：锁文件变了，键就变了，自动存一份新的。

~~~yaml 键变了就是新的一份；找不到时，退而求其次用旧的
key: npm-${'$'}{{ runner.os }}-${'$'}{{ hashFiles('**/package-lock.json') }}
restore-keys: npm-${'$'}{{ runner.os }}-
~~~

GitHub 上的缓存==存了就不能改==，只能换一个新键；7 天没人用会被清掉，每个仓库默认 10 GB。所以流水线不能假设缓存一定在。

:::warn 缓存让结果变了，就是事故
键里漏了系统或者语言版本，就会拿到为别的环境编译的包，报一些莫名其妙的错。遇到「清掉缓存就好了」，==不要清完就算了，要去修那个键==。
:::

## 测试怎么分配：下面多，上面少

| | 测什么 | 一个要多久 | 抓不到什么 |
|---|---|---|---|
| **端到端** | 像用户一样，从头点到尾 | 几秒到几分钟 | 失败了，不知道是哪里的问题 |
| **集成** | 代码连着真的数据库、消息队列 | 几十毫秒到几秒 | 整条业务流程 |
| **单元** | 一个函数、一个类 | 几毫秒 | 拼在一起对不对 |

越往上越像真实情况，也越慢、越容易无缘无故失败、越难找原因。所以形状应该是==金字塔==：单元测试最多，端到端只留登录、下单、付款这几条命脉。

倒过来的叫「冰淇淋」：几乎没有单元测试，全靠几百个端到端的用例，跑一次两小时，天天有几个是红的。怎么改？==每修一个 bug，就在能抓住它的最低一层补一个测试==，慢慢把形状正过来。

## 时好时坏的测试，会毁掉整条流水线

代码没有变，这次过，下次不过，这种测试叫 **flaky**。每一个看起来都只是小毛病，放在一起却很要命：

@demo ops-flaky

> 至少有一个无缘无故失败的概率 = 1 − (1 − p)ᴺ
> p = 0.1%，N = 1000：**63%**

Google 在 2016 年公布过自己的数字：大约 1.5% 的测试结果是这种假失败，将近 16% 的用例多少有这个毛病；==从绿变红的那些时刻，84% 都和它有关==。

最大的损失不是重跑的时间，是**信任**。红灯十次有八次是假的，大家就会习惯点一下「重跑」，真正的问题也就这样混过去了。

:::warn 重试能让灯变绿，也能把真的 bug 藏起来
一个并发 bug 每次有 30% 的概率触发。不重试，每次流水线有 30% 的机会抓到它；失败后允许重试两次，三次都失败才算失败，==机会就只剩 2.7%==。所以重试必须留下记录：哪些用例重试过、重试了多少次。常客要隔离出去，限期修好。
:::

| 常见原因 | 怎么修 |
|---|---|
| 写死了 {sleep(2)}，机器一慢就不够 | 改成「等到某个条件成立」，给一个长一点的上限 |
| 依赖当前时间，月底、半夜就失败 | 时间从外面传进去，测试里固定住 |
| 用例之间共用一份数据，顺序一变就失败 | 每个用例自己造数据，自己清理 |
| 连了外部的真实服务 | 用替身，真实的另外单独测 |
| 代码本身有并发问题 | ==这是真 bug==，恭喜你找到了 |

## 各自都是绿的，合起来是红的

@demo ops-mergeq

为什么会这样？因为每个合并请求测试的是「我的改动加上==那时候的==主干」。等到真正合并，主干早就变了。

GitHub 的 {pull_request} 事件默认测的是「和主干合并以后的样子」，听起来很周到。可是主干后来又往前走了，它==不会自动重跑==。

**合并队列**补上了这个洞：排队合并，轮到谁，就用「最新主干 + 前面排着的 + 我」去测，过了才真正合进去。这样主干上的每一个状态，都是测过的。

:::tip 主干红了怎么办
第一条规矩：==停下手里的事，先让主干变绿==。几分钟内修不好，就先把那个改动撤掉，慢慢修。主干红着的时候，所有人都没法判断自己的改动对不对，拖一个小时就是全组停工一个小时。
:::

## 绿灯也会骗人

流水线并不知道你在测什么，它只看每个命令的**退出码**：0 是成功，其他都是失败。你来当一次流水线，看看下面这些步骤会亮什么灯：

@demo ops-exit
`,
    myths: [
      { s: '测试失败了，重新跑一次就过了，说明代码没有问题。', v: false, w: '时好时坏有两种可能：测试写得不好，或者==代码真的有并发问题==。后一种上了线照样会时好时坏。至少要记下来，不能重跑完就当没发生过。' },
      { s: '两个合并请求各自都通过了全部测试，合到一起也一定没问题。', v: false, w: '一个把函数改了名，另一个新写了一处对旧名字的调用，改的不是同一处，合并没有冲突，==合出来却编译不过==。要测的是合并以后的样子。' },
      { s: '流水线的一个步骤只要退出码是 0，就算成功，哪怕它什么都没测。', v: true, w: '测试文件名写错了、过滤条件写错了，一个用例都没跑到，有的工具照样返回 0。所以要看==跑了多少个用例==，数量突然变少就该报警。' },
      { s: '流水线里加的机器越多，跑得就越快。', v: false, w: '加到一定程度就没用了：总时间不会短于==关键路径==。镜像没打好，端到端测试就只能等着，旁边空着一百台机器也帮不上忙。' },
    ],
    qa: [
      { lv: 3, q: '你们的 CI 流水线有哪些步骤？怎么把它变快的？', a: '先说步骤和顺序：代码规范和编译 → 单元测试 → 集成测试 → 打镜像 → 扫描 → 端到端。==快的、容易失败的放前面==。\n\n再说怎么变快，要有数字：\n1. 先看时间花在哪，找出关键路径\n2. 互不依赖的并行跑\n3. 依赖和镜像层用缓存\n4. 最长的测试切成几份\n5. 只跑受影响的部分\n\n例如：原来 40 分钟，并行以后 22 分钟，加上缓存 17 分钟，把最慢的两类测试切成四份以后不到 10 分钟。', f: [
        { q: '机器加了一倍，为什么没有变快？', a: '说明瓶颈不在机器数量，在关键路径上：有一串任务必须前一个做完才能做后一个。这时要么把其中最长的拆开，要么==去掉不必要的依赖==，比如集成测试其实不用等镜像打好。' },
        { q: '分片以后，有一片特别慢，怎么办？', a: '因为是按文件个数平均分的，而有的文件特别慢。改成==按上次的耗时来分==，让每一片的总时间接近；单个特别慢的文件再拆开。总时间由最慢的那一片决定。' },
        { q: '缓存的键怎么设计？', a: '操作系统、语言版本、锁文件的哈希。锁文件一变，键就变。再配一个只有前缀的备用键，找不到精确的就用最近的旧缓存，只下载有变化的那几个包。原则是==缓存丢了只能变慢，不能变错==。' },
      ] },
      { lv: 3, q: '你们的测试是怎么分层的？覆盖率要求多少？', a: '按金字塔：单元测试最多，跑得快、定位准；集成测试连真的数据库，用容器临时拉起来；端到端只覆盖几条命脉。\n\n覆盖率可以看，但不作为目标。==它只能说明哪些代码没被测到，不能说明测到的就测对了==：一个没有断言的测试也能贡献覆盖率。更有用的是要求「改动的那几行要有测试」。', f: [
        { q: '单元测试里的替身（mock）写得太多，有什么问题？', a: '测的是「我以为对方会怎么回答」。对方改了接口，测试照样全绿，线上就挂了。办法：数据库这类用真的，拿容器跑；服务之间用==契约测试==，双方对着同一份约定各自验证。' },
        { q: '端到端测试又慢又不稳定，要不要删掉？', a: '删掉一部分。留下出错就要赔钱的几条，其余的下沉到集成测试。保留的那些挪到合并以后跑，或者只在发布前跑，不要堵在每一个合并请求上。' },
      ] },
      { lv: 2, q: '有些测试时好时坏，怎么处理？', a: '分三步：\n\n1. **看得见**：自动统计每个用例的失败和重试次数，列出常客\n2. **先隔离**：把常客移出「必须通过」的名单，但照样跑、照样记录，保证红灯重新可信\n3. **限期修**：指定负责人，到期没修好就删掉\n\n原因多半是写死的等待时间、依赖顺序、共用数据、依赖当前时间。也要警惕：==它可能是真的并发 bug==。', f: [
        { q: '直接配置「失败自动重试三次」不行吗？', a: '能让灯变绿，但会掩盖真正的问题：每次 30% 概率触发的 bug，重试两次以后被发现的机会只剩 2.7%。要重试可以，==必须把重试过的记下来==，并且设一个上限，超过就报警。' },
      ] },
      { lv: 2, q: '两个合并请求各自都通过了，合并后主干却坏了，怎么避免？', a: '用**合并队列**：排队合并，每个请求都拿「最新主干 + 排在前面的 + 自己」去测，通过了才真的合进去。\n\n几个测试同时进行，不用一个等一个；前面的失败了，就把它踢出去，后面的重新组合再测。', f: [
        { q: '不用合并队列，还有别的办法吗？', a: '最简单的是要求合并之前必须先更新到最新主干，再跑一遍。人少的时候够用；人多了会变成抢跑：你刚更新完，别人又合了一个，只好再来一次。合并队列就是把这件事自动化。' },
        { q: '每天要合几百个，一个一个测来不及，怎么办？', a: '一次测一批：把十个请求合在一起测，过了就一起合；失败了再对半拆开，找出是哪一个。==失败得越少，成批测试越划算==，所以前提还是把不稳定的测试治好。' },
      ] },
      { lv: 2, q: '流水线显示成功，可是测试其实失败了，可能是什么原因？', a: '流水线只看退出码，常见的有：\n\n- {npm test | tee log}：默认取管道里最后一个命令的结果，要加 {set -o pipefail}\n- 后面跟了 {|| true}，当初为了临时放行加的，忘了删\n- 放到后台跑，{wait} 不带参数永远返回 0\n- {curl} 收到 500 也算成功，要加 {--fail}\n- {kubectl apply} 只是提交了申请，要用 {kubectl rollout status} 等结果\n- 过滤条件写错，==一个用例都没跑==', f: [
        { q: 'GitHub Actions 不是默认就会遇错停止吗？', a: '默认带了 {set -e}，一条命令失败就停。但是==不带 pipefail==，管道中间的失败看不见。在步骤里明确写上 {shell: bash}，才会同时打开 pipefail。' },
      ] },
      { lv: 1, q: '自己搭的 runner 和平台提供的，怎么选？', a: '平台提供的：每次都是全新的机器，不用维护，适合大多数情况。\n\n自己搭的：能访问内网、有特殊硬件、机器多时更便宜。代价是要自己升级、扩容、清理。\n\n安全上有一条红线：==公开仓库不要用自己搭的长期 runner==。任何人都能发起合并请求，让自己的代码跑在你的机器上。', f: [
        { q: '必须自己搭的话，怎么降低风险？', a: '每个任务用一台一次性的机器或虚拟机，跑完就销毁；机器上不放长期密钥，需要时[临时换取](#ops-security)；和生产网络隔开；外部贡献者的流水线要先经过人工批准。' },
      ] },
      { lv: 1, q: '一个大仓库里有几十个服务，每次改动都要全部测一遍吗？', a: '不用。按依赖关系算出==受影响的部分==：改了订单服务，就测订单服务，加上依赖它的那些；改了公共库，就测所有用到它的。\n\n简单做法是按目录触发；更准确的是用懂依赖关系的构建工具，例如 Bazel、Nx、Turborepo，它们还能把别人已经跑过的结果直接拿来用。', f: [
        { q: '只跑受影响的，会不会漏？', a: '会，如果依赖关系没有写清楚，比如两个服务只通过数据库里的一张表联系，工具看不出来。所以合并以后或者每天晚上，再==完整跑一遍==兜底。' },
      ] },
    ],
    refs: [
      ['DORA：持续集成（测试时间上限）', 'https://dora.dev/capabilities/continuous-integration/'],
      ['GitHub 文档：工作流语法（shell 与退出码）', 'https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax'],
      ['GitHub 文档：依赖缓存', 'https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching'],
      ['GitHub 文档：合并队列是怎么工作的', 'https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue'],
      ['GitHub 文档：pull_request 事件检出的是什么', 'https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request'],
      ['Google 测试博客：不稳定的测试（2016 年的数字）', 'https://testing.googleblog.com/2016/05/flaky-tests-at-google-and-how-we.html'],
      ['Martin Fowler：测试金字塔', 'https://martinfowler.com/bliki/TestPyramid.html'],
    ],
  });

  /* ---------- 流水线排期 ---------- */
  const JOB = [['lint', '代码规范', 2, null, 'blue'], ['unit', '单元测试', 6, null, 'orange'], ['integ', '集成测试', 12, null, 'orange'], ['image', '打镜像', 5, null, 'green'], ['scan', '扫描漏洞', 2, 'image', 'purple'], ['e2e', '端到端测试', 10, 'image', 'orange']];
  const plan = o => {
    const prep = o.cache ? 1 : 3.5, J = []; JOB.forEach(([g, name, w, dep, tone], k) => { const n = o.par && (g === 'integ' || g === 'e2e') ? o.split : 1; for (let i = 0; i < n; i++) { const part = n === 1 ? w : i === 0 ? w * 1.15 / n : (w - w * 1.15 / n) / (n - 1), p = o.par ? (g === 'scan' ? 0.5 : prep) : k ? 0 : prep; J.push({ id: g + i, g, name: name + (n > 1 ? ' ' + (i + 1) + '/' + n : ''), prep: p, dur: p + part, dep: o.par ? dep : k ? JOB[k - 1][0] : null, tone }); } });
    const M = o.par ? o.m : 1, tail = {}, by = g => J.filter(j => j.g === g), rest = j => { if (tail[j.id] == null) { const ch = J.filter(x => x.dep === j.g); tail[j.id] = j.dur + (ch.length ? Math.max(...ch.map(rest)) : 0); } return tail[j.id]; }; J.forEach(rest);
    const free = Array(M).fill(0), last = Array(M).fill(null); let t = 0, todo = J.slice(); while (todo.length) { const rd = todo.filter(j => !j.dep || by(j.dep).every(x => x.end != null && x.end <= t + 1e-9)).sort((a, b) => tail[b.id] - tail[a.id]); let put = false; for (const j of rd) { const k = free.findIndex(f => f <= t + 1e-9); if (k < 0) break; j.at = t; j.end = t + j.dur; j.lane = k; j.was = last[k]; free[k] = j.end; last[k] = j; todo = todo.filter(x => x !== j); put = true; } if (!put || todo.length) { const nx = [...free, ...J.filter(j => j.end != null).map(j => j.end)].filter(x => x > t + 1e-9); if (!nx.length) break; t = Math.min(...nx); } }
    const total = Math.max(...J.map(j => j.end)), crit = []; let c = J.find(j => j.end === total), waits = 0; while (c) { crit.unshift(c); if (c.at < 1e-9) break; const d = c.dep ? by(c.dep).find(x => Math.abs(x.end - c.at) < 1e-9) : null; if (d) c = d; else { waits++; c = J.find(x => x !== c && x.lane === c.lane && Math.abs(x.end - c.at) < 1e-9) || J.find(x => Math.abs(x.end - c.at) < 1e-9); } }
    return { J, total, crit, waits, work: J.reduce((a, j) => a + j.dur, 0), used: Math.max(...J.map(j => j.lane)) + 1, M };
  };
  CS.demo('ops-pipeline', {
    type: 'widget', model: plan, title: '同样的活，怎么排才快',
    intro: '每个任务在自己的机器上都要先准备环境（灰色那段）：拉代码、装依赖。分片很难切得完全均匀，这里让最慢的一片多花 15%。',
    mount(root, { controls }) {
      const v = {}, W = 940, X0 = 66, S = CS.S, svg = S('svg', { role: 'img', 'aria-label': '流水线排期图' }), stage = el('div.d-stage', { style: { border: '1px solid var(--rule)', borderRadius: '8px' } }, el('div.d-svg', svg)), bar = el('div.d-panel'), grid = el('div.w-grid', { style: { margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }), hist = [], tip = el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', margin: '0 0 12px' } }); stage.style.setProperty('--minw', '660px');
      const draw = () => {
        const P = plan({ par: v.par === 'yes', cache: v.cache, split: v.split, m: v.m }), px = (W - X0 - 14) / 41, H = Math.max(6, P.used) * 38 + 40, x = t => X0 + t * px; svg.textContent = ''; svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); const txt = (a, b, s, o) => { const e = S('text', Object.assign({ x: a, y: b, 'font-size': 13 }, o), svg); e.textContent = s; return e; };
        for (let t = 0; t <= 40; t += 5) { S('path', { d: 'M' + x(t) + ' 12V' + (H - 26), stroke: 'var(--rule)', 'stroke-width': 1 }, svg); txt(x(t), H - 9, t + (t === 40 ? ' 分钟' : ''), { 'text-anchor': t === 40 ? 'end' : 'middle', class: 'mut' }); } for (let i = 0; i < P.used; i++) txt(10, 12 + i * 38 + 23, '机器 ' + (i + 1), { class: 'mut' });
        P.J.forEach(j => { const y = 14 + j.lane * 38, on = P.crit.includes(j), g = S('g', { class: 't-' + j.tone }, svg), w = j.dur * px; S('rect', { x: x(j.at), y, width: Math.max(2, w - 2), height: 31, rx: 5, style: 'fill:var(--f);stroke:var(--e);stroke-width:' + (on ? 3 : 1.2) }, g); if (j.prep) S('rect', { x: x(j.at) + 1.5, y: y + 1.5, width: Math.max(1, j.prep * px - 3), height: 28, rx: 4, style: 'fill:var(--ink3);opacity:.32' }, g); const room = w - j.prep * px - 6, nm = room > CS.textW(j.name, 13) ? j.name : (j.name.match(/\d+\/\d+$/) || [{ lint: '规范', scan: '扫描' }[j.g] || ''])[0]; if (nm && room > CS.textW(nm, 12.5)) { const e = S('text', { x: x(j.at) + j.prep * px + (w - j.prep * px) / 2, y: y + 20.5, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': on ? 700 : 500 }, g); e.textContent = nm; } });
        const end = x(P.total); S('path', { d: 'M' + end + ' 6V' + (H - 24), stroke: 'var(--bad)', 'stroke-width': 2.5 }, svg);
        const names = []; P.crit.forEach(j => { const n = j.name.replace(/ \d+\/\d+$/, ''); if (names[names.length - 1] !== n) names.push(n); }); grid.textContent = ''; [['总共要等', P.total.toFixed(1).replace('.0', '') + ' 分钟'], ['关键路径（粗框）', names.length > 3 ? '从头排到尾' : names.join(' → ')], ['机器一共忙了', P.work.toFixed(1).replace('.0', '') + ' 分钟'], ['用到的机器', P.used + ' 台']].forEach(([a, b]) => grid.append(el('div.w-cell', el('span', a), el('b', { style: { fontFamily: 'var(--sans)' } }, b))));
        const big = P.crit.reduce((a, j) => (j.dur > a.dur ? j : a)), bn = big.name.replace(/ \d+\/\d+$/, '');
        msg.innerHTML = CS.inline(v.par !== 'yes' ? '所有任务在一台机器上排队，加机器没有用。先看哪些任务==其实不用等别人==，改成同时跑。' : P.waits && P.used >= P.M ? '有任务已经可以开始了，却在==等空闲的机器==。现在加机器还有用。' : P.total <= 10 ? '**到 10 分钟以内了。** 再切下去，每一片都要先花 ' + (v.cache ? 1 : 3.5) + ' 分钟准备环境，==机器费用在涨，时间却省不下多少==。' : '机器够用了，再加也不会更快。最短时间卡在关键路径上：==' + names.join(' → ') + '==。' + (!v.cache ? '每个任务都在重复装依赖，先打开缓存。' : v.split < 4 ? '其中最长的是「' + bn + '」，把它切开。' : '试试去掉不必要的等待。'));
      };
      controls(bar, [{ type: 'seg', key: 'par', label: '怎么跑', value: 'no', choices: [['no', '一台机器排队'], ['yes', '各自一台']] }, { type: 'toggle', key: 'cache', label: '缓存依赖', value: false }, { type: 'range', key: 'split', label: '最慢的两类测试切成', min: 1, max: 6, value: 1, fmt: x => x + ' 份' }, { type: 'range', key: 'm', label: '最多用几台机器', min: 1, max: 16, value: 6, fmt: x => x + ' 台' }], v, draw);
      root.append(stage, bar, grid, msg); draw();
    },
  });

  /* ---------- 时好时坏 ---------- */
  CS.demo('ops-flaky', {
    type: 'widget', title: '一千个「几乎不会失败」的测试',
    intro: '每个小格是一次完整的流水线。代码一个字都没改，红的全是冤枉的。',
    mount(root, { controls }) {
      const N = [20, 100, 300, 1000, 3000, 10000], P = [0.001, 0.01, 0.05, 0.1, 0.5, 1, 2], v = {}, bar = el('div.d-panel'), box = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(25,minmax(0,1fr))', gap: '4px', margin: '0 0 12px' } }), grid = el('div.w-grid', { style: { margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }), pc = x => (x >= 0.9995 ? '几乎 100%' : x < 0.0005 && x > 0 ? '不到 0.1%' : (x * 100).toFixed(x < 0.1 ? 1 : 0) + '%'); let roll = Array.from({ length: 100 }, Math.random);
      const cells = Array.from({ length: 100 }, () => { const c = el('i', { style: { height: '20px', borderRadius: '4px', transition: 'background .25s' } }); box.append(c); return c; });
      const draw = () => { const n = N[v.n], p = P[v.p] / 100, one = Math.pow(p, v.r + 1), bad = 1 - Math.pow(1 - one, n), real = Math.pow(0.3, v.r + 1); let red = 0; cells.forEach((c, i) => { const b = roll[i] < bad; red += b; c.style.background = b ? 'var(--bad)' : 'color-mix(in srgb, var(--ok) 45%, var(--bg2))'; }); grid.textContent = ''; [['一次流水线白白变红的概率', pc(bad)], ['这 100 次里，冤枉的红灯', red + ' 次'], ['一个真的并发 bug，一次就被抓到的机会', pc(real)]].forEach(([a, b]) => grid.append(el('div.w-cell', el('span', a), el('b', b))));
        msg.innerHTML = CS.inline((v.r ? '一个用例要连着失败 ' + (v.r + 1) + ' 次才算失败，假的红灯少了。可是真的 bug 也一样：每次有 30% 概率触发的并发问题，==被抓到的机会从 30% 掉到了 ' + pc(real) + '==。' : bad > 0.2 ? '红灯多半是假的。用不了几天，大家看见红灯的第一反应就是点「重跑」，==真的出问题时也一样==。' : bad > 0.02 ? '偶尔冤枉一次，还能忍。用例再多一些，就不行了。' : '红灯基本都是真的，看见了会有人去查。这才是流水线该有的样子。')); };
      controls(bar, [{ type: 'range', key: 'n', label: '有多少个用例', min: 0, max: 5, value: 3, fmt: x => N[x].toLocaleString('en-US') + ' 个' }, { type: 'range', key: 'p', label: '每个用例无故失败', min: 0, max: 6, value: 3, fmt: x => P[x] + '%' }, { type: 'range', key: 'r', label: '失败后重试', min: 0, max: 3, value: 0, fmt: x => (x ? x + ' 次' : '不重试') }, { type: 'button', label: '再跑 100 次', act: () => { roll = Array.from({ length: 100 }, Math.random); draw(); } }], v, c => { if (c && c.act) c.act(); else draw(); });
      root.append(box, bar, grid, msg); draw();
    },
  });

  /* ---------- 合并队列 ---------- */
  CS.demo('ops-mergeq', {
    title: '两个绿灯，合出一个红灯', size: [980, 430], minW: 720,
    options: [{ key: 'k', label: '怎么合', choices: [['raw', '通过了就直接合'], ['queue', '用合并队列'], ['bad', '排前面的是坏的']] }],
    setup(s, o) {
      const q = o.k !== 'raw'; s.card = (k, y, a, b, tone) => { s.panel(20, y, 256, 120, '', {}); s.n[k] = s.box(148, y + 38, 226, 46, { label: a, tone, size: 16 }); s.text(148, y + 78, b, { size: 14, cls: 'mut' }); s.n[k + 't'] = s.text(148, y + 101, '自己测过：通过', { size: 14, weight: 700, tone: 'green' }); };
      s.card('a', 44, '合并请求 A', o.k === 'bad' ? '改坏了登录' : 'getUser 改名叫 findUser', 'blue'); s.card('b', 230, '合并请求 B', o.k === 'bad' ? '加了一个导出按钮' : '新写了一处 getUser()', 'orange');
      s.panel(q ? 330 : 380, 44, q ? 330 : 230, 298, q ? '合并队列：先试合，再测试' : '（没有队列）'); s.panel(714, 44, 246, 298, '主干 main'); s.d.m = []; s.push = async (t, tone) => { const n = s.box(837, 96 + s.d.m.length * 58, 206, 44, { label: t, tone, size: 15.5 }); s.d.m.push(n); if (!s.instant) await n.pop(); return n; }; s.push('原来的代码', 'gray'); s.n.st = s.text(837, 372, '主干：正常', { size: 18, weight: 700, tone: 'green' }); s.n.l = s.text(490, 408, '', { size: 16, weight: 600 });
      s.say = (t, tone) => s.n.l.label(t).tone(tone || null); s.main = (t, tone) => s.n.st.label('主干：' + t).tone(tone); s.try = async (k, y, a, b) => { const n = s.box(495, y, 290, 56, { label: a, sub: b, tone: 'yellow', size: 16, subSize: 13.5 }); s.n[k] = n; if (!s.instant) await n.pop(); return n; };
    },
    steps: o => {
      if (o.k === 'raw') return [
        { t: '两个请求，各自都通过了', d: 'A 把函数 {getUser} 改名叫 {findUser}，所有调用都改了。B 在另一个文件里新写了一处 {getUser()}。它们测试的时候，==都以为主干还是原来的样子==。', async run(s) { if (!s.instant) { s.n.a.pulse(1); await s.n.b.pulse(1); } s.say('改的是不同的文件，Git 不会报冲突'); } },
        { t: 'A 先合进去', d: '主干上从此没有 {getUser} 了，只有 {findUser}。一切正常。', async run(s) { await s.fly(s.n.a, [714, 154], { label: 'A', tone: 'blue', ms: 900 }); await s.push('A：已经改名', 'blue'); } },
        { t: 'B 也合进去，用的是昨天的绿灯', d: 'B 的测试结果是在旧主干上跑出来的，==现在已经不算数了==。可是平台看到的是「通过」，放行。', async run(s) { await s.fly(s.n.b, [714, 212], { label: 'B', tone: 'orange', ms: 900 }); const n = await s.push('B：调用 getUser()', 'red'); s.main('编译不过', 'red'); s.say('getUser 不存在，==谁都没有写错==，合起来却是坏的'.replace(/==/g, ''), 'red'); if (!s.instant) await n.shake(); } },
        { t: '接下来，所有人都被拖下水', d: '每个从主干拉代码的人，拿到的都是坏的。他们的流水线全部变红，还以为是自己的错。团队越大，这种事==每天都会发生==。', async run(s) { for (let i = 0; i < 3; i++) { const h = s.host(420 + i * 74, 200, 'laptop', { label: '', tone: 'red' }); if (!s.instant) { await h.pop(); } } s.text(495, 262, '其他同事全都红了', { size: 15, weight: 700, tone: 'red' }); } },
        { t: '问题出在测了什么', d: '要测的不是「我的改动」，而是==「我的改动合进去以后的主干」==。切到「用合并队列」看看。', async run(s) { s.say('测试对象应该是：最新主干 + 前面排着的 + 我'); } }];
      if (o.k === 'queue') return [
        { t: '点「合并」，其实是去排队', d: '两个请求按先后进入队列，这时主干还没有变。', async run(s) { await s.fly(s.n.a, [500, 120], { label: 'A', tone: 'blue', ms: 700 }); await s.fly(s.n.b, [500, 236], { label: 'B', tone: 'orange', ms: 700 }); } },
        { t: '先在临时分支上试着合', d: '给 A 建一个临时分支：主干 + A。给 B 也建一个：==主干 + A + B==，因为 A 排在它前面。两个分支同时开始测试，不用等。', async run(s) { await s.try('t1', 116, '主干 + A', '测试中……'); await s.try('t2', 236, '主干 + A + B', '测试中……'); } },
        { t: 'A 通过，A + B 没通过', d: '改名和新调用碰到一起，问题在这里就暴露了，==主干还是好好的==。', async run(s) { await s.wait(500); s.n.t1.tone('green').sub('通过'); await s.wait(300); s.n.t2.tone('red').sub('getUser 不存在'); if (!s.instant) await s.n.t2.shake(); } },
        { t: 'A 合进主干，B 被请出队列', d: 'B 的作者收到通知：在最新的主干上，你的代码编译不过。把调用改成 {findUser()}，重新排队就行。', async run(s) { await s.fly(s.n.t1, [714, 154], { label: 'A', tone: 'blue', ms: 800 }); await s.push('A：已经改名', 'blue'); s.n.t1.remove(); await s.fly(s.n.t2, s.n.b, { label: '请改一下', tone: 'red', ms: 900 }); s.n.t2.remove(); s.n.bt.label('在最新主干上：没通过').tone('red'); s.n.b.tone('red'); } },
        { t: '主干上的每个状态，都是测过的', d: '代价是要多等一会儿：合并之前还得再跑一遍测试。所以==流水线越快，合并队列越好用==。', async run(s) { s.say('主干从头到尾没有坏过', 'green'); } }];
      return [
        { t: '这次，坏的那个排在前面', d: 'A 改坏了登录，但它自己的分支太旧，没测出来。B 没有任何问题。', async run(s) { await s.fly(s.n.a, [500, 120], { label: 'A', tone: 'blue', ms: 600 }); await s.fly(s.n.b, [500, 236], { label: 'B', tone: 'orange', ms: 600 }); await s.try('t1', 116, '主干 + A', '测试中……'); await s.try('t2', 236, '主干 + A + B', '测试中……'); } },
        { t: '主干 + A 失败了', d: 'A 被请出队列。', async run(s) { s.n.t1.tone('red').sub('登录失败'); if (!s.instant) await s.n.t1.shake(); await s.fly(s.n.t1, s.n.a, { label: '请改一下', tone: 'red', ms: 800 }); s.n.t1.remove(); s.n.a.tone('red'); s.n.at.label('在最新主干上：没通过').tone('red'); } },
        { t: 'B 的测试作废，重新来', d: '「主干 + A + B」里有 A，而 A 已经不来了，这个结果没有意义。==要重新组合成「主干 + B」再测一遍==。前面每走一个，后面的都要重来，所以坏请求越多，队列越慢。', async run(s) { s.n.t2.tone('gray').sub('作废'); await s.wait(400); s.n.t2.remove(); await s.try('t3', 116, '主干 + B', '测试中……'); await s.wait(500); s.n.t3.tone('green').sub('通过'); } },
        { t: 'B 顺利合并', d: 'B 的作者什么都不用做。一个人的错误，==没有耽误别人==。', async run(s) { await s.fly(s.n.t3, [714, 154], { label: 'B', tone: 'orange', ms: 800 }); s.n.t3.remove(); await s.push('B：导出按钮', 'orange'); s.say('坏的挡在外面，好的照常进去', 'green'); } }];
    },
  });

  /* ---------- 退出码 ---------- */
  const EXIT = [
    ['npm test | tee test.log', '有 3 个用例失败', 0, '管道的结果是==最后一个命令==的结果，{tee} 写文件成功了，所以是 0。默认的 {bash -e} 不管管道中间。', '写上 {shell: bash}，或者 {set -o pipefail}'],
    ['npm test\necho "测试结束"', '有 3 个用例失败', 1, '默认带着 {-e}，{npm test} 失败就当场停下，{echo} 根本不会执行。要是没有 {-e}，最后一句 {echo} 成功，就变成绿灯了。', '不用改，这样是对的'],
    ['curl https://staging.example.com/health', '接口返回 500', 0, '对 {curl} 来说，拿到了回答就是成功，==不管回答的是什么==。', '加上 {--fail}，4xx 和 5xx 会返回 22'],
    ['kubectl apply -f app.yaml', '新版本一启动就崩溃', 0, '{apply} 只是把「我想要什么」交上去，集群收下就返回 0。==后面起没起来，它不管==。', '接着写 {kubectl rollout status deploy/app --timeout=5m}'],
    ['grep -c ERROR app.log', '日志里一个 ERROR 都没有', 1, '{grep} 找不到东西就返回 1，它不知道「找不到」才是好消息。', '写成 {if grep -q ERROR app.log; then exit 1; fi}。只写 {! grep} 要小心：==放在脚本中间时，{-e} 不会为它停下=='],
    ['./test-a.sh &\n./test-b.sh &\nwait', 'test-a 失败了', 0, '放到后台的命令，失败了没人看见；==不带参数的 {wait} 永远返回 0==。', '记下每个进程号，逐个 {wait 进程号}'],
    ['export VERSION=$(git describe --tags)\n./build.sh', '仓库里没有标签，git describe 报错', 0, '{export} 自己成功了，盖住了里面那条命令的失败。于是带着==空的版本号==继续往下打包。', '分两行：先 {VERSION=$(…)}，再 {export VERSION}'],
    ['npm audit || true', '发现 5 个高危漏洞', 0, '{|| true} 的意思就是「不管怎样都算成功」。当初为了赶进度加上的，后来==谁都忘了它在那里==。', '给豁免写上原因和到期时间，到期自动变红'],
  ];
  CS.demo('ops-exit', {
    type: 'widget', model: EXIT, title: '你来当流水线：亮绿灯还是红灯',
    intro: '条件：GitHub Actions，没有写 shell，也就是默认的 bash -e。每一题都用真的 bash 试过。',
    mount(root) {
      let i = 0, ok = 0, done; const head = el('p', { style: { margin: '0 0 10px', fontSize: '14.5px', color: 'var(--ink2)' } }), code = el('pre', { style: { margin: '0 0 10px', padding: '12px 14px', background: 'var(--bg2)', border: '1px solid var(--rule)', borderRadius: '8px', font: '15px/1.7 var(--mono)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }), fact = el('p', { style: { margin: '0 0 12px', lineHeight: 1.7 } }), btns = el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); root.append(head, code, fact, btns, msg);
      const show = () => {
        done = false; if (i >= EXIT.length) { head.textContent = '做完了'; code.textContent = '答对 ' + ok + ' / ' + EXIT.length; fact.textContent = ''; btns.textContent = ''; btns.append(el('button.c-btn', { onclick: () => { i = ok = 0; show(); } }, '再来一遍')); msg.innerHTML = CS.inline('记住一句话：==流水线只认退出码，不认你的意图==。加一个检查以后，先故意弄坏一次，看它会不会红。'); return; }
        const [c, f, red, why, fix] = EXIT[i]; head.textContent = '第 ' + (i + 1) + ' 题，共 ' + EXIT.length + ' 题'; code.textContent = c; fact.innerHTML = CS.inline('实际情况：**' + f + '**。这一步会亮什么灯？'); msg.innerHTML = CS.inline('先猜，再看答案。'); btns.textContent = '';
        const go = g => { if (done) return; done = true; const right = g === red; ok += right; msg.innerHTML = CS.inline((right ? '✅ ' : '❌ ') + '**' + (red ? '红灯' : '绿灯') + '**' + (red || i === 1 ? '' : '，可是它不该绿') + '。' + why) + '<br>' + CS.inline('**怎么写**：' + fix); btns.textContent = ''; btns.append(el('button.c-btn.t-blue', { onclick: () => { i++; show(); } }, i + 1 < EXIT.length ? '下一题' : '看结果')); };
        btns.append(el('button.c-btn.t-green', { onclick: () => go(0) }, '绿灯'), el('button.c-btn.t-red', { onclick: () => go(1) }, '红灯'));
      };
      show();
    },
  });
})();
