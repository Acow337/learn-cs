(() => {
  const CS = window.CS, { el, S } = CS;

  CS.chapter({
    id: 'ops-release', line: 'D', no: 9, freq: 3,
    name: '发布与回滚：让出错的代价变小', short: '发布与回滚', en: 'Release & Rollback', kw: '滚动更新 蓝绿 金丝雀 灰度 canary maxSurge maxUnavailable 功能开关 特性开关 feature flag 放量 分桶 回滚 rollback 回退 先扩后缩 expand contract 数据库变更 兼容 preStop 优雅退出 SIGTERM 502 Argo Rollouts 发布冻结 Knight Capital 配置变更 影响面 爆炸半径',
    sum: '出错是迟早的事，能控制的是影响多少人、持续多久。',
    lead: '再多的测试，也保证不了上线不出错。高手和新手的区别在于：新手上线靠祈祷，高手==先想好出错了怎么办==。这一站讲怎样让每次出错只影响一小撮人，而且几分钟就能撤回来。',
    tldr: [
      '**部署**是把代码放上去，**发布**是让用户用到。==拆开这两件事==，上线就不可怕了。',
      '代价 = 流量 × 用到新版的比例 × 出错率 × 持续时间。金丝雀管比例，回滚管时间。',
      '{maxSurge} 最多多开几个，==向上取整==；{maxUnavailable} 最多少几个，==向下取整==。默认都是 25%。',
      '新版起不来，Deployment 只会==停住并报告，不会自动回滚==。',
      '连续 n 个请求没出错，真实错误率的上限大约是 ==3/n==。流量小，金丝雀就要看很久。',
      '功能开关按==用户编号的哈希==分桶：同一个人每次看到的都一样，放量时只增不减。',
      '改表结构要**先扩后缩**：先加新的，两边都写，确认没人用了再删旧的。',
      '发布时的零星 502，多半是退出太快：=={preStop} 里先等几秒==，让转发规则更新完。',
    ],
    body: String.raw`
## 部署不等于发布

把新代码放到线上的机器，叫**部署**。让用户用到新功能，叫**发布**。==把这两件事拆开==，是现代发布方法的核心：代码可以先悄悄上去，再一点一点放给用户。

出错是迟早的，能控制的是代价：

> 受影响的请求 = 每秒请求数 × 用到新版的比例 × 新版的出错率 × 从上线到撤回的时间

- **比例**：靠金丝雀和功能开关降下来。
- **出错率**：靠[测试和流水线](#ops-ci)降下来。
- **时间**：靠监控和快速回滚降下来。

## 滚动更新：每一步都是加减法

重建、滚动、蓝绿、金丝雀四种策略长什么样，在[部署与设计](#deploy)那一站有动画。这里往下挖一层：滚动更新时，==Kubernetes 每一步到底换几个==？

- {maxSurge}：最多==多开==几个。写百分比时==向上取整==。
- {maxUnavailable}：能接流量的最多==少==几个。写百分比时==向下取整==。

@demo ops-surge

:::warn 实际的 Pod 数可能比算出来的还多
正在退出的旧 Pod 不计入总数。如果退出要 30 秒，这 30 秒里它们照样占着 CPU 和内存。机器很满的时候，发布会因为==新的没地方放==而卡住。
:::

:::key 卡住了，Kubernetes 不会替你回滚
新版起不来，它就停在那里。默认 10 分钟没有进展，把状态标成 {ProgressDeadlineExceeded}，==然后就什么都不做了==。要靠流水线来看 {kubectl rollout status} 的退出码，不是 0 就执行 {kubectl rollout undo}；或者用 Argo Rollouts 这类工具。
:::

## 金丝雀：放多少，看多久

以前的矿工会带一只金丝雀下井，它对毒气比人敏感，它倒下了，人就赶紧跑。金丝雀发布也一样：先让一小部分真实流量走新版，和旧版==同时、并排==比较。

放多少好决定，难的是第二个问题：==看到什么程度，才算「没问题」？==

@demo ops-canary

:::think 看了 1000 个请求，一个错都没有，可以放心了吗？
只能说：真实的错误率==多半低于 0.3%==。有一条好记的规律，连续 n 次没出错，错误率的上限大约是 **3/n**（95% 的把握）。想确认低于 0.1%，至少要看 3000 个请求。
:::

看的时候，还有几条经验：

- **和旧版同时比，不要和昨天比**。昨天是周日，今天是周一，流量本来就不一样。
- **指标少而准**：错误率、P99 延迟、关键的业务量（比如下单成功数）。
- **避开低峰期**：很多性能问题，只有流量大的时候才冒出来。
- **流量太小的服务**，等几个小时也攒不够请求。不如先给公司内部用，再加上自动发的测试请求。

让机器来看指标，写出来是这样（Argo Rollouts）：

~~~yaml 每一步放多少、看什么
strategy:
  canary:
    steps:
      - setWeight: 5                 # 先放 5%
      - pause: { duration: 10m }
      - analysis:                    # 去查监控，不达标就自动撤回
          templates: [{ templateName: error-rate }]
      - setWeight: 50
      - pause: { duration: 10m }     # 后面没有步骤了，自动放到 100%
~~~

## 功能开关：代码先上线，功能慢慢开

金丝雀按==请求==切流量，功能开关按==用户==放量。新功能包在一个 {if} 里，开不开由配置决定，==改配置不用重新部署==。

@demo ops-flag

| 种类 | 用来做什么 | 应该活多久 |
|---|---|---|
| 发布开关 | 没写完的先藏起来，写完再放量 | 一两周，==放完就删== |
| 实验开关 | A/B 测试，比较两种做法 | 几小时到几周 |
| 运维开关 | 扛不住的时候，关掉次要的功能 | 少数几个可以长期留着 |
| 权限开关 | 会员才有的功能 | 长期 |

:::case 一个旧开关，45 分钟亏掉 4.6 亿美元
2012 年 8 月 1 日，美国的 Knight Capital 上线新的交易代码。工程师==手工==拷贝到 8 台服务器，漏了一台，没有人复查。新代码还==重复使用了一个旧开关==：在另外 7 台上，它代表新功能；在漏掉的那台上，它唤醒了一段 8 年没用过的旧代码，开始不停地下单。

更糟的是，慌乱中他们把那 7 台==正确的==也退回了旧版，结果 8 台一起出错。45 分钟，亏了 4.6 亿美元，公司随后被收购。

三个教训：部署要自动化，并且核对每一台的版本；==开关用完就删，名字绝不重复使用==；提前写好出事时怎么停。
:::

:::warn 改配置也是发布
2025 年 11 月 18 日，Cloudflare 大面积故障，核心流量约 3 个小时后才基本恢复。起因是一次数据库权限调整，让自动生成的一份配置文件==大了一倍==，又很快推到了全网所有机器，超出程序里写死的上限，程序直接崩溃。==代码会灰度，配置却常常一下子推到全部机器==。配置、开关、证书，都要走同样的灰度流程。
:::

## 数据库也要能回去：先扩后缩

滚动更新的那几分钟，==新旧两个版本一定同时在线==。所以表结构必须让两个版本都能用。拿「给一列改名」来看：

@demo ops-expand

口诀：==先加后删，加和删之间至少隔一次发布==。表特别大的时候，怎样加列、回填才不影响线上，看[不停机迁移](#case-migrate)。

## 最后几秒：为什么每次发布都有几个 502

删除一个旧 Pod 时，「让它退出」和「别再把流量转给它」这两件事是==同时开始==的。谁先完成，没有保证。

@demo ops-term

~~~yaml 等一等再退出
spec:
  terminationGracePeriodSeconds: 45   # 要大于：等待的时间 + 处理完的时间
  containers:
    - name: web
      lifecycle:
        preStop:
          sleep: { seconds: 10 }      # 先等转发规则更新完
~~~

## 回滚：要快，还要真的回得去

| 做法 | 大约多久 | 前提 |
|---|---|---|
| 关掉功能开关 | 几秒 | 功能包在开关里 |
| 蓝绿切回去 | 几秒到一分钟 | 旧的那套还没拆 |
| 重新部署上一个版本 | 几分钟 | 旧镜像还在，数据格式兼容 |
| 写个修复，重新走流水线 | 几十分钟 | 已经知道原因 |

==先止血，再查原因==。但有些情况，代码退得回去，世界退不回去：

| 回不去的原因 | 怎么预防 |
|---|---|
| 旧的列已经删了 | 先扩后缩，删除放到最后 |
| 新版写的数据，旧版看不懂 | 分两次发布：先发==看得懂==的，再发==会写==的 |
| 消息队列和缓存里已经有新格式 | 消息带版本号，缓存的键里带版本 |
| 短信发了，钱扣了 | 回滚代码没有用，要准备补偿的办法 |
| 旧镜像被清理了 | 制品库保留最近几个线上版本 |

## 模拟面试：从手工发版到流水线

你刚入职，团队还在用最原始的方式发版。面试官扮演你的主管，看你怎么一步步改。

@demo ops-release-quest
`,
    myths: [
      { s: '新版本起不来的时候，Kubernetes 的 Deployment 会自动回滚到上一个版本。', v: false, w: '它只会==停下来并报告状态==，不会往回退。自动回滚要靠流水线，或者 Argo Rollouts 之类的工具。' },
      { s: '10 个副本，maxSurge 和 maxUnavailable 都是 25%，那么最多多开 3 个，最多少 2 个。', v: true, w: '10 × 25% = 2.5。maxSurge ==向上==取整是 3，maxUnavailable ==向下==取整是 2。两边都偏向更安全。' },
      { s: '金丝雀跑了 1000 个请求，一个错误都没有，说明新版没有问题。', v: false, w: '只能说明错误率==大概低于 0.3%==。每天一亿个请求的话，0.3% 就是 30 万次失败。' },
      { s: '回滚只是把旧代码放回去，所以随时都能回到原来的样子。', v: false, w: '代码能退，==数据不能退==。旧列删了、新格式的数据写进去了、短信发出去了，都不会跟着代码一起退回来。' },
    ],
    qa: [
      { lv: 3, q: '线上发现新版本有问题，先回滚还是先找原因？', a: '==先回滚==。这时候每一分钟都有用户在受影响，目标是尽快恢复，不是尽快弄明白。\n\n回滚之前花十几秒==留下现场==：保存日志、线程和内存快照，或者留一台出问题的机器，只摘流量不重启。\n\n然后用监控确认真的恢复了，再慢慢查原因。', f: [
        { q: '什么情况下不能回滚？', a: '- 表结构已经不兼容，旧代码会直接报错\n- 新版写入的数据，旧版读不懂\n- 这次发布本身就是在==修一个更严重的问题==，比如安全漏洞\n- 问题和发布无关，只是刚好同时发生\n\n前两种要在设计时就避免，靠先扩后缩。' },
        { q: '怎么判断是不是这次发布引起的？', a: '看时间线：错误是不是==从发布那一刻开始涨==的；看分布：是不是只有新版本的实例在报错。所以监控图上要标出每次发布的时间，指标里要带版本号。' },
      ] },
      { lv: 3, q: '要改表结构，怎么和代码一起发布，做到不停机？', a: '==不要一起发布，拆成几步==，每一步都让新旧代码同时可用：\n1. 加新列，允许为空，旧代码不受影响\n2. 发布新代码：两列都写，还是读旧列\n3. 把历史数据分批抄到新列，核对一致\n4. 发布：改成读新列，仍然两列都写\n5. 观察几天，停止写旧列\n6. 最后删掉旧列', f: [
        { q: '为什么读新列之后，还要继续写旧列？', a: '==给自己留退路==。如果读新列出了问题，要退回上一个版本，它读的是旧列。旧列一直有人写，数据就是完整的，随时退得回去。' },
        { q: '回填历史数据会不会拖垮数据库？', a: '会，如果一条语句更新几千万行：长事务、大量的锁、主从延迟。要==按主键分批==，每批一两千行，批之间停一下，盯着主从延迟，超过阈值就暂停。' },
        { q: '每次都要这么多步，太麻烦了吧？', a: '大多数变更不用走全套。只加一列、加索引，第一步就结束了。需要走全套的是==改名、改类型、拆表、删列==这种不兼容的变更。小系统能接受停几分钟，直接停机做也是合理的选择。' },
      ] },
      { lv: 3, q: '滚动更新时，maxSurge 和 maxUnavailable 怎么设置？', a: '看你==更缺机器，还是更怕容量不够==：\n- **在线服务**：{maxUnavailable: 0}，{maxSurge: 25%}。能接流量的一个都不少，代价是临时多用一些资源\n- **资源很紧**：{maxSurge: 0}，{maxUnavailable: 1}。不多占机器，但发布期间少一个人干活，还更慢\n- **不能同时有两个版本**：用 {Recreate}，先全部停掉再启动，会有停机时间\n\n前提都是==配好就绪探针==，否则它以为新的已经能用了，其实还在启动。', f: [
        { q: '为什么发布的时候，看到的 Pod 数比 replicas 加 maxSurge 还多？', a: '正在退出的 Pod ==不计入总数==。旧 Pod 收到停止信号后，控制器马上就去开新的，旧的还在宽限期里慢慢收尾，所以同时存在的更多。估算资源时要把它们算上。' },
        { q: '就绪之后马上就算可用吗？', a: '默认是。有些程序刚就绪时看着正常，几秒后才崩溃，这样会把旧的全换掉。设置 {minReadySeconds}，比如 30，就要==稳定运行 30 秒==才算可用，坏版本会停在第一批。' },
      ] },
      { lv: 2, q: '金丝雀发布，先放多少流量，看多久？', a: '从==影响得起==的比例开始，比如 1% 到 5%，然后 25%、50%、100% 逐级放大。\n\n看多久取决于新版收到的请求数，不是时间。要想确认错误率低于 0.1%，至少要几千个请求。流量大的服务几分钟就够，流量小的可能要几小时。\n\n还要覆盖一段高峰期，并且让==缓存热起来、定时任务跑过一轮==。', f: [
        { q: '流量很小的服务，怎么做金丝雀？', a: '1% 的流量攒不够请求，就==换个做法==：比例直接放到一半；先给内部员工用；加上自动发的测试请求；或者把线上流量复制一份给新版，只看它报不报错，结果丢掉不用。' },
        { q: '错误率没有变化，就说明没问题吗？', a: '不一定。有些问题不报错：价格算错了、推荐变差了、返回了空列表。所以要看==业务指标==，比如下单数、支付成功率。还有些问题很慢才出现，比如内存泄漏，要看一段时间的趋势。' },
      ] },
      { lv: 2, q: '功能开关是怎么实现灰度放量的？', a: '用「开关名 + 用户编号」算一个哈希，对 100 取余，得到一个 0 到 99 的桶号。桶号==小于放量比例==的用户，就能看到新功能。\n\n好处有三个：\n- 同一个用户每次结果都一样，不会忽有忽无\n- 从 10% 放到 30%，原来的 10% 仍然在里面，==只增不减==\n- 不用存「谁开了谁没开」的名单', f: [
        { q: '哈希的时候，为什么要带上开关名？', a: '不带的话，每个开关的 1% 都是==同一批人==，他们永远第一个踩坑。做实验时更严重：几个实验的用户完全重叠，效果混在一起分不清。带上开关名，每个开关都重新洗一次牌。' },
        { q: '功能开关有什么代价？', a: '每个开关都让代码多一条分支，==10 个开关理论上有 1024 种组合==，不可能都测到。所以发布开关要登记负责人和到期时间，放量完成就把旧代码和开关一起删掉。' },
        { q: '开关服务挂了怎么办？', a: '客户端要在==本地缓存==上一次的值，并且每个开关在代码里写一个安全的默认值。开关服务出问题，不能影响主流程，也不能让所有开关一下子全部变化。' },
      ] },
      { lv: 2, q: '为什么每次发布都会出现少量 502？怎么消除？', a: '删除旧 Pod 时，两件事==同时发生==：给程序发停止信号；从转发名单里去掉它。后者要通知每台机器更新规则，比较慢。程序如果马上退出，这段时间转过来的请求就会连接失败。\n\n解决：\n1. {preStop} 里先等几秒，让转发规则更新完\n2. 程序收到 SIGTERM 后，==不再接新的，把手上的处理完==再退出\n3. 宽限时间要够长，超过就会被强制杀掉', f: [
        { q: '等几秒合适？', a: '取决于转发规则多久能更新完，集群越大越慢，没有固定答案，常见的是先取 5 到 15 秒。用的是云厂商的负载均衡，要看它==摘除后端需要多久==，可能更长。最好压测着发布一次，看还有没有 502。' },
        { q: '长连接怎么办？', a: '规则更新只影响==新建立==的连接，已有的长连接还连在旧 Pod 上。HTTP/1.1 可以在响应里带上 {Connection: close}，HTTP/2 和 gRPC 发一个 GOAWAY，让客户端主动换一条连接。WebSocket 要通知客户端重连，而且错开时间。' },
      ] },
      { lv: 1, q: '新旧两个版本会同时在线，接口怎么设计才不出错？', a: '一条原则：==只加不改不删==。\n- 新加的字段给默认值，对方看不懂也能忽略\n- 不改已有字段的含义和类型\n- 要删的字段，先确认没有人用了\n\n发布顺序：加字段时，==先发提供方，再发使用方==；删字段时反过来。', f: [
        { q: '新版往消息队列里发了新格式，旧版消费者怎么办？', a: '旧版要能==忽略不认识的字段==。如果是完全不兼容的格式，先发布能同时读两种格式的消费者，全部更新完，再让生产者开始发新格式。也可以用新的主题，两边并行一段时间。' },
      ] },
      { lv: 1, q: '出过几次事故以后，领导要求减少发布次数，你怎么看？', a: '直觉上更安全，实际上往往==更危险==。攒一个月再发，一次包含几百个改动：出了问题不知道是哪一个，回滚会连累其他功能，大家也因为很久不发而手生。\n\n更好的方向是==让每次发布更小==：改动小，容易审查，容易定位，回滚也没有负担。DORA 多年的调查也发现，[速度和稳定不是此消彼长](#ops-devops)的关系。', f: [
        { q: '那什么时候应该暂停发布？', a: '- 大促、春晚这种==输不起的时间段==\n- 错误预算已经用完，先把稳定性补上来，参考 [SLO 与应急](#ops-sre)\n- 正在处理事故\n\n暂停是临时措施，而且要说清楚什么时候恢复。' },
      ] },
    ],
    refs: [
      ['Kubernetes 文档：Deployment 的滚动更新', 'https://kubernetes.io/docs/concepts/workloads/controllers/deployment/'],
      ['Kubernetes 源码：取整与增减的计算', 'https://github.com/kubernetes/kubernetes/blob/master/pkg/controller/deployment/util/deployment_util.go'],
      ['Kubernetes 文档：Pod 的终止过程', 'https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/#pod-termination'],
      ['Google SRE 工作手册：金丝雀发布', 'https://sre.google/workbook/canarying-releases/'],
      ['DORA：审批该怎么做', 'https://dora.dev/capabilities/streamlining-change-approval/'],
      ['Argo Rollouts：金丝雀策略', 'https://argoproj.github.io/argo-rollouts/features/canary/'],
      ['Argo Rollouts：自动分析与撤回', 'https://argoproj.github.io/argo-rollouts/features/analysis/'],
      ['Feature Toggles（martinfowler.com）', 'https://martinfowler.com/articles/feature-toggles.html'],
      ['Parallel Change：先扩后缩（martinfowler.com）', 'https://martinfowler.com/bliki/ParallelChange.html'],
      ['统计学里的「三法则」（Wikipedia）', 'https://en.wikipedia.org/wiki/Rule_of_three_(statistics)'],
      ['Knight Capital 事故经过（Doug Seven）', 'https://dougseven.com/2014/04/17/knightmare-a-devops-cautionary-tale/'],
      ['Cloudflare 2025 年 11 月 18 日故障报告', 'https://blog.cloudflare.com/18-november-2025-outage/'],
    ],
  });

  /* ---------- 滚动更新的加减法：照着控制器源码 ---------- */
  const roll = (n, sp, up, bad) => {
    let sg = Math.ceil(n * sp / 100 - 1e-9), un = Math.floor(n * up / 100 + 1e-9), old = n, neu = 0, rd = 0, lo = n, hi = n, r = 0; const zero = !sg && !un; if (zero) un = 1;
    const out = [{ old, neu, rd }];
    for (;;) {
      for (let ch = true; ch;) { ch = false; const a = Math.min(n + sg - old - neu, n - neu); if (a > 0) { neu += a; ch = true; hi = Math.max(hi, old + neu); } const b = Math.min(old, old + rd - (n - un)); if (b > 0) { old -= b; ch = true; lo = Math.min(lo, old + rd); } }
      out.push({ old, neu, rd }); if (bad || (!old && rd === n)) break; rd = neu; r++;
    }
    return { out, sg, un, lo, hi, rounds: r, zero };
  };
  CS.demo('ops-surge', {
    type: 'widget', model: roll, title: '一次滚动更新，分几步换完', intro: '每一行是一个时刻，每个方块是一个 Pod。假设同一批新 Pod 同时启动好；正在退出的旧 Pod 没有画出来。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), grid = el('div.w-grid', { style: { margin: '0 0 12px', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' } }), list = el('div', { style: { display: 'grid', gap: '10px' } }), msg = el('div.w-msg', { 'aria-live': 'polite', style: { marginTop: '14px' } });
      const sq = (tone, dash) => el('span.t-' + tone, { style: { width: '20px', height: '20px', borderRadius: '4px', background: 'var(--f)', border: (dash ? '2px dashed' : '2px solid') + ' var(--e)', boxSizing: 'border-box' } }), cell = (a, b) => el('div.w-cell', el('span', a), el('b', b));
      const draw = () => {
        const zz = !v.s && !v.u, R = roll(v.n, v.s, v.u, v.b), L = R.out.length; grid.textContent = ''; list.textContent = '';
        if (zz) { msg.innerHTML = CS.inline('两个都写 0：既不许多开，又不许减少，==一步也走不了==。Kubernetes 会直接拒绝这个配置。'); return; }
        grid.append(cell('maxSurge 取整后', '多开 ' + R.sg + ' 个'), cell('maxUnavailable 取整后', '最多少 ' + R.un + ' 个'), cell('能接流量的，最少时', R.lo + ' 个'), cell('同时存在的，最多时', R.hi + ' 个'), cell('要等几轮启动', v.b ? '等不到' : R.rounds + ' 轮'));
        R.out.forEach((x, i) => {
          const t = i === 0 ? '发布之前' : i === 1 ? '开始更新' : i === L - 1 ? '全部换完' : '第 ' + (i - 1) + ' 批就绪后', box = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } });
          for (let k = 0; k < x.old; k++) box.append(sq('blue')); for (let k = 0; k < x.rd; k++) box.append(sq('green')); for (let k = 0; k < x.neu - x.rd; k++) box.append(sq(v.b ? 'red' : 'yellow', true));
          list.append(el('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(96px, 120px) 1fr', gap: '10px', alignItems: 'center' } }, el('div', { style: { fontSize: '14.5px', lineHeight: 1.35 } }, el('b', t), el('div', { style: { fontSize: '12.5px', color: 'var(--ink2)' } }, '能接 ' + (x.old + x.rd) + '，共 ' + (x.old + x.neu))), box));
        });
        list.append(el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px 16px', fontSize: '13px', color: 'var(--ink2)', alignItems: 'center' } }, ...[['blue', false, '旧版，在接流量'], [v.b ? 'red' : 'yellow', true, v.b ? '新版，起不来' : '新版，启动中'], ['green', false, '新版，在接流量']].map(([c, d, t]) => el('span', { style: { display: 'inline-flex', gap: '6px', alignItems: 'center' } }, sq(c, d), t))));
        msg.innerHTML = CS.inline(v.b ? (R.lo === 0 ? '旧的一开始就全停了，新的又起不来：==全站挂掉==。' : '新的一直没就绪，更新就==停在这一步==，不会继续杀旧的。还有 **' + R.lo + '** 个旧的在接流量。10 分钟后状态变成失败，但是==不会自动退回去==。') : R.zero ? '取整之后两个都是 0，本来一步也走不了。控制器会强行按「最多少 1 个」来办。' : !R.un ? '能接流量的==一直不少于 ' + v.n + ' 个==，最适合在线服务。代价是临时多用 ' + R.sg + ' 个 Pod 的资源。' : !R.sg ? '不用多余的机器，但是中间只剩 **' + R.lo + '** 个在扛全部流量' + (R.lo ? '。高峰期发布要当心。' : '，等于==先停机再启动==。') : '一边多开，一边减少，换得快。最少的时候剩 **' + R.lo + '** 个在接流量。');
      };
      controls(bar, [{ type: 'range', key: 'n', label: '副本数', min: 1, max: 12, step: 1, value: 10, fmt: x => x + ' 个' }, { type: 'seg', key: 's', label: 'maxSurge', value: 25, choices: [[0, '0'], [25, '25%'], [50, '50%'], [100, '100%']] }, { type: 'seg', key: 'u', label: 'maxUnavailable', value: 25, choices: [[0, '0'], [25, '25%'], [50, '50%'], [100, '100%']] }, { type: 'toggle', key: 'b', label: '新版有问题，起不来', value: false }], v, draw); root.append(bar, grid, list, msg); draw();
    },
  });

  /* ---------- 金丝雀：看到什么程度才算没问题 ---------- */
  const Z = 1.645, hi95 = k => { const x = k + 1; return x * Math.pow(1 - 1 / (9 * x) + Z / (3 * Math.sqrt(x)), 3); }, lo95 = k => (k ? k * Math.pow(Math.max(0, 1 - 1 / (9 * k) - Z / (3 * Math.sqrt(k))), 3) : 0);
  const rngOf = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pois = (l, r) => { if (l > 40) return Math.max(0, Math.round(l + Math.sqrt(l) * Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()))); const e = Math.exp(-l); let k = 0, p = 1; do { k++; p *= r(); } while (p > e); return k - 1; };
  const BASE = 0.001, GATE = 0.002, REAL = { same: 0.001, slight: 0.005, bad: 0.05 };
  const watch = (q, share, kind, seed) => {
    const r = rngOf(seed), p = REAL[kind], out = []; let t = 0.1, n = 0, k = 0, no = 0, ko = 0, end = null;
    for (let i = 0; i < 900 && !end; i++) { const t2 = t * 1.02, dt = i ? t2 - t : t; if (i) t = t2; const a = q * share * dt, b = q * (1 - share) * dt; n += a; no += b; k += pois(a * p, r); ko += pois(b * BASE, r); const lo = lo95(k) / n, hi = hi95(k) / n; if (k >= 5 && lo > GATE) end = 'back'; else if (hi < GATE) end = 'go'; out.push({ t, n, k, lo, hi, p: k / n, olo: lo95(ko) / no, ohi: hi95(ko) / no, op: ko / no }); }
    return { out, end, last: out[out.length - 1] };
  };
  const dur = t => (t < 10 ? t.toFixed(1) + ' 秒' : t < 60 ? Math.round(t) + ' 秒' : t < 3600 ? Math.round(t / 60) + ' 分钟' : t < 172800 ? (t / 3600).toFixed(1) + ' 小时' : (t / 86400).toFixed(1) + ' 天'), num = x => (x >= 1e8 ? (x / 1e8).toFixed(1) + ' 亿' : x >= 1e4 ? (x / 1e4).toFixed(1) + ' 万' : String(Math.round(x)));
  let seed = 11;
  CS.demo('ops-canary', {
    type: 'sim', model: { watch, hi95, lo95 }, title: '你来看金丝雀：什么时候敢放行', size: [980, 390], minW: 720,
    stats: [{ key: 't', label: '看了多久', tone: 'blue' }, { key: 'n', label: '新版收到的请求', tone: 'orange' }, { key: 'k', label: '新版出错', tone: 'red' }, { key: 'x', label: '要是一上来就全量，会错', tone: 'purple' }],
    controls: [{ type: 'seg', key: 'q', label: '整个服务的流量', value: 100, reset: true, choices: [[10, '每秒 10'], [100, '每秒 100'], [1000, '每秒 1000']] }, { type: 'seg', key: 's', label: '分给新版', value: 5, reset: true, choices: [[1, '1%'], [5, '5%'], [20, '20%'], [50, '50%']] }, { type: 'seg', key: 'r', label: '新版的真实水平', value: 'same', reset: true, choices: [['same', '和旧版一样'], ['slight', '小毛病 0.5%'], ['bad', '大毛病 5%']] }, { type: 'button', label: '换一批请求再来', act: (s, v, api) => { seed += 7; api.reset(); } }],
    init(s, v, api) {
      const R = s.d.R = watch(v.q, v.s / 100, v.r, seed * 7919 + v.q + v.s); s.d.i = 0; s.d.acc = 0; s.d.done = false; const X = s.d.X = p => 340 + Math.max(0, Math.min(1, (Math.log10(Math.max(p, 1e-4)) + 4) / 4)) * 600;
      s.host(70, 176, 'user', { label: '用户', tone: 'gray' }); s.n.a = s.box(236, 96, 120, 58, { label: '旧版', sub: (100 - v.s) + '%', tone: 'blue', size: 17 }); s.n.b = s.box(236, 256, 120, 58, { label: '新版', sub: v.s + '%', tone: 'orange', size: 17 }); s.line(104, 168, 172, 104, { tone: 'gray', lw: 2 }); s.line(104, 184, 172, 248, { tone: 'gray', lw: 2 });
      const ax = s.group(0, 0, { layer: 'back' }); S('rect', { x: X(1e-4), y: 40, width: X(1) - X(1e-4), height: 276, rx: 6, style: 'fill:var(--panel);stroke:var(--rule)' }, ax.el); [[1e-4, '0.01%'], [1e-3, '0.1%'], [1e-2, '1%'], [1e-1, '10%'], [1, '100%']].forEach(([p, t]) => { S('line', { x1: X(p), y1: 40, x2: X(p), y2: 316, style: 'stroke:var(--rule)' }, ax.el); s.text(X(p), 334, t, { size: 13, cls: 'mut' }); }); s.text(640, 360, '真实的错误率可能在这个范围里（95% 的把握）', { size: 14, cls: 'mut' });
      s.line(X(GATE), 40, X(GATE), 316, { tone: 'red', dash: true, lw: 2 }); s.text(X(GATE) + 8, 56, '底线：旧版的两倍，0.2%', { size: 13.5, tone: 'red', anchor: 'start', weight: 600 });
      const bar = (y, tone) => { const g = s.group(0, 0, { layer: 'mid' }).tone(tone), r = S('rect', { x: 0, y: y - 13, width: 10, height: 26, rx: 5, style: 'fill:var(--f);stroke:var(--e);stroke-width:2' }, g.el), c = S('circle', { cx: 0, cy: y, r: 6, style: 'fill:var(--e)' }, g.el); return { g, put(lo, hi, p) { const a = X(lo), b = X(hi); r.setAttribute('x', a); r.setAttribute('width', Math.max(4, b - a)); c.setAttribute('cx', X(p)); c.style.display = p > 0 ? '' : 'none'; } }; };
      s.d.b1 = bar(110, 'blue'); s.d.b2 = bar(230, 'orange'); s.n.v = s.box(190, 346, 180, 46, { label: '还看不出来', tone: 'yellow', size: 17 }); s.d.dots = Array.from({ length: 5 }, (_, i) => { const g = s.group(0, 0, { layer: 'mid' }).tone('blue'); S('circle', { r: 5, style: 'fill:var(--e)' }, g.el); g.set({ o: 0 }); return { g, u: i / 5, b: false, j: i }; }); s.d.c = 0;
      s.d.show = i => { const o = R.out[i]; s.d.b1.put(o.olo, o.ohi, o.op); s.d.b2.put(o.lo, o.hi, o.p); api.stat('t', dur(o.t)); api.stat('n', num(o.n)); api.stat('k', num(o.k) + ' 次', o.k ? 'red' : 'green'); api.stat('x', num(v.q * o.t * REAL[v.r]) + ' 次'); }; s.d.show(0);
      api.log('橙色横条是新版错误率的可能范围，请求越多，横条越短。规则：整条都在底线==右边==，撤回；整条都在==左边==，放行。时间会越走越快。');
    },
    tick(s, dt, v, api) {
      const d = s.d, R = d.R; d.dots.forEach(o => { o.u += dt * 0.9; if (o.u >= 1) { o.u -= 1; d.c = (d.c + 0.61803398875) % 1; o.b = d.c < v.s / 100; o.g.tone(o.b ? 'orange' : 'blue'); } o.g.set({ x: 100 + o.u * 74, y: o.b ? 182 + o.u * 68 : 170 - o.u * 68, o: d.done ? 0 : 1 }); }); if (d.done) return;
      d.acc += dt * 55; while (d.acc >= 1 && d.i < R.out.length - 1) { d.acc -= 1; d.i++; } d.show(d.i); if (d.i < R.out.length - 1) return; d.done = true; const L = R.last, full = v.q * L.t * REAL[v.r];
      if (R.end === 'back') { s.n.v.tone('red').label('有问题，撤回'); d.b2.g.tone('red'); api.log(v.r === 'same' ? '误报了：新版其实和旧版一样，只是运气不好，错误刚好扎堆。==宁可错撤，不可错放==，查清楚再发一次就行。点「换一批请求再来」。' : '看了 **' + dur(L.t) + '**，新版 ' + num(L.n) + ' 个请求里错了 ' + num(L.k) + ' 个，肯定超过底线，==撤回==。要是一上来就全量，同样的时间会错 **' + num(full) + '** 次。'); }
      else { s.n.v.tone('green').label('可以放行'); d.b2.g.tone('green'); api.log(v.r === 'same' ? '看了 **' + dur(L.t) + '**，新版收到 ' + num(L.n) + ' 个请求，才有把握说它没有比旧版差一倍。' + (L.t > 7200 ? '==流量太小，按这个比例看，一天也发不了几次==。把比例调大，或者换别的办法。' : '接着放大到下一档。') : '看走眼了：运气好，坏的请求刚好没碰上。点「换一批请求再来」。这就是为什么要==分几档慢慢放大==，每一档都再看一遍。'); }
    },
  });

  /* ---------- 功能开关：哈希分桶 ---------- */
  const fnv = t => { let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193) >>> 0; return h; }, bucket = (salt, u) => fnv(salt + 'user-' + u) % 100;
  CS.demo('ops-flag', {
    type: 'widget', model: { fnv, bucket }, title: '给 100 个用户放量', intro: '每个格子是一个用户，数字是用户编号。右下角带圆点的，是另一个新功能「新版首页」正在灰度的 20% 用户。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), grid = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(34px, 1fr))', gap: '5px', margin: '12px 0' } }), sum = el('div.w-grid', { style: { margin: '0 0 12px', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }), cells = []; let dice = Array.from({ length: 101 }, () => Math.random() * 100), prev = null, note = '';
      for (let i = 1; i <= 100; i++) { const dot = el('i', { style: { position: 'absolute', right: '3px', bottom: '3px', width: '7px', height: '7px', borderRadius: '50%', background: 'var(--ink)' } }), c = el('div', { style: { position: 'relative', height: '34px', borderRadius: '6px', display: 'grid', placeItems: 'center', font: '600 12.5px var(--num)', border: '1.5px solid var(--rule)', transition: 'background .2s' } }, String(i), dot); cells.push([c, dot]); grid.append(c); }
      const cell = (a, b) => el('div.w-cell', el('span', a), el('b', b));
      const draw = () => {
        const A = v.salt ? 'pay_v2.' : '', B = v.salt ? 'new_home.' : '', on = [], b2 = []; for (let i = 1; i <= 100; i++) { on[i] = (v.way === 'rand' ? dice[i] : bucket(A, i)) < v.p; b2[i] = bucket(B, i) < 20; }
        let n = 0, both = 0, chg = 0; cells.forEach(([c, dot], j) => { const i = j + 1; c.style.background = on[i] ? 'color-mix(in srgb, var(--D) 20%, var(--panel))' : 'var(--panel)'; c.style.borderColor = on[i] ? 'var(--D)' : 'var(--rule)'; c.style.color = on[i] ? 'var(--ink)' : 'var(--ink3)'; dot.style.display = b2[i] ? '' : 'none'; n += on[i]; both += on[i] && b2[i]; if (prev && prev[i] !== on[i]) chg++; });
        sum.textContent = ''; sum.append(cell('看到「新支付」的', n + ' 人'), cell('「新版首页」的 20%', b2.filter(Boolean).length + ' 人'), cell('两个都碰上的', both + ' 人'));
        msg.innerHTML = CS.inline(note === 'refresh' ? (v.way === 'rand' ? '刷新一次，**' + chg + '** 个人看到的变了：==刚才还有的按钮，刷新一下就没了==。用户会以为坏了。' : '刷新多少次都一样，==没有一个人变==。因为哈希的结果只和用户编号有关。') : note === 'kill' ? '一改配置，几秒钟全部关掉，==不用重新部署==。这就是最快的回滚。' : v.way === 'rand' ? '每次请求都抽一次签，比例是对的，但是==同一个人忽有忽无==。点「所有人刷新一次」看看。' : !v.salt ? '两个开关用同一个哈希，桶号完全一样。于是小比例灰度时，==倒霉的总是同一批人==：两个都碰上的有 ' + both + ' 个。' : '桶号小于 ' + v.p + ' 的用户能看到。把比例往上拖，已经看到的人==一个都不会退出去==，只会有新的人加进来。'); prev = on; note = '';
      };
      controls(bar, [{ type: 'range', key: 'p', label: '「新支付」放给', min: 0, max: 100, step: 5, value: 20, fmt: x => x + '%' }, { type: 'seg', key: 'way', label: '怎么决定给谁', value: 'hash', choices: [['hash', '按用户编号哈希'], ['rand', '每次请求随机']] }, { type: 'toggle', key: 'salt', label: '哈希时带上开关名', value: true }, { type: 'button', label: '所有人刷新一次', act: () => { dice = dice.map(() => Math.random() * 100); note = 'refresh'; draw(); } }, { type: 'button', label: '紧急关闭', tone: 'red', act: () => { const r = bar.querySelector('input[type=range]'); r.value = 0; r.dispatchEvent(new Event('input', { bubbles: true })); note = 'kill'; draw(); } }], v, c => { if (c && c.act) c.act(); else draw(); }); root.append(bar, grid, sum, msg); draw();
    },
  });

  /* ---------- 先扩后缩 ---------- */
  CS.demo('ops-expand', {
    title: '把 addr 这一列改名叫 address', size: [980, 440], minW: 740,
    options: [{ key: 'k', label: '怎么做', choices: [['all', '一步到位'], ['safe', '先扩后缩']] }],
    setup(s, o) {
      s.d.app = [0, 1, 2].map(i => s.box(170 + i * 210, 74, 186, 74, { label: '程序 v1', sub: '读 addr，写 addr', tone: 'blue', size: 17, subMono: false })); s.panel(60, 160, 640, 260, 'users 表'); s.id = [s.box(130, 214, 90, 36, { label: 'id', tone: 'gray', size: 15, mono: true }), ...[1, 2, 3].map(i => s.box(130, 214 + i * 46, 90, 36, { label: i === 3 ? '' : String(i), tone: 'gray', size: 15 }))]; s.id[3].set({ o: 0 });
      s.col = (x, name, vals, tone) => { const L = [s.box(x, 214, 200, 36, { label: name, tone, size: 16, mono: true }), ...vals.map((t, i) => s.box(x, 260 + i * 46, 200, 36, { label: t, tone: t === '空' ? 'gray' : tone, size: 15 }))]; if (vals.length < 3) L.push(s.box(x, 352, 200, 36, { label: '', tone: 'gray', size: 15 }).set({ o: 0 })); return L; };
      s.d.a = s.col(300, 'addr', ['北京', '上海'], 'blue'); s.n.r = s.box(842, 300, 232, 130, { label: '能退回上一版吗', sub: '现在就是最初的版本', tone: 'gray', size: 16, subMono: false }); s.back = (ok, t) => s.n.r.tone(ok ? 'green' : 'red').label(ok ? '退得回去' : '退不回去').sub(t); s.n.v = s.box(842, 74, 232, 74, { label: '线上：v1', tone: 'gray', size: 17 });
      s.ver = async (n, sub, tone) => { for (const a of s.d.app) { a.tone(tone).label('程序 ' + n).sub(sub); if (!s.instant) await a.pulse(1); } s.n.v.label('线上：' + n).tone(tone); }; s.put = (L, i, t, tone) => { L[i].label(t).tone(tone).set({ o: 1 }); };
    },
    steps: o => o.k === 'all' ? [
      { t: '第一步：直接改列名', d: '{ALTER TABLE users RENAME COLUMN addr TO address}。执行很快，不到一秒。', async run(s) { s.d.a[0].label('address').tone('orange'); if (!s.instant) await s.d.a[0].pulse(2); } },
      { t: '线上的旧程序立刻全部报错', d: '它们还在查 {addr}，数据库说==没有这一列==。新版还没发上去，用户已经在看错误页了。', async run(s) { for (const a of s.d.app) a.tone('red').sub("Unknown column 'addr'"); s.n.v.tone('red'); if (!s.instant) await Promise.all(s.d.app.map(a => a.shake())); } },
      { t: '滚动更新的几分钟里，一半好一半坏', d: '新版一个一个上去，每换一个好一点。反过来先发代码再改表，也一样：轮到==新版==报错。只要是一步到位，==中间总有一段是坏的==。', async run(s) { for (let i = 0; i < 2; i++) { s.d.app[i].tone('green').label('程序 v2').sub('读写 address'); if (!s.instant) await s.d.app[i].pulse(1); } s.n.v.label('线上：v1 和 v2'); } },
      { t: '更糟的是：新版有别的问题，想退回去', d: '旧程序要的 {addr} 已经不在了。==代码退得回去，表退不回去==。只能硬着头皮往前修。', async run(s) { s.back(false, 'v1 要的列没有了'); if (!s.instant) await s.n.r.shake(); } },
    ] : [
      { t: '一、扩：加一个新列，允许为空', d: '旧程序==根本不知道多了一列==，照常工作。这一步没有任何风险。', async run(s) { s.d.b = s.col(530, 'address', ['空', '空'], 'green'); if (!s.instant) await Promise.all(s.d.b.slice(0, 3).map(n => n.pop())); s.back(true, '没有动旧的东西'); } },
      { t: '二、发布 v2：两列都写，还是读旧列', d: '更新到一半时 v1 和 v2 同时在线，没关系，==大家读的都是 addr==。新来的用户，两列都有值。', async run(s) { await s.ver('v2', '读 addr，两列都写', 'purple'); s.id[3].set({ o: 1 }); s.id[3].label('3'); if (!s.instant) await Promise.all([s.fly(s.d.app[0], s.d.a[3], { label: '广州', tone: 'purple', ms: 620 }), s.fly(s.d.app[1], s.d.b[3], { label: '广州', tone: 'purple', ms: 620 })]); s.put(s.d.a, 3, '广州', 'blue'); s.put(s.d.b, 3, '广州', 'green'); s.back(true, 'v1 只看 addr，它是全的'); } },
      { t: '三、回填：把旧数据抄过去', d: '要等 v1 ==全部下线以后==再抄，否则 v1 新写的数据会漏掉。数据多的时候分批抄，抄完核对一遍。', async run(s) { for (const [i, t] of [[1, '北京'], [2, '上海']]) { await s.fly(s.d.a[i], s.d.b[i], { label: t, tone: 'yellow', ms: 520 }); s.put(s.d.b, i, t, 'green'); } } },
      { t: '四、发布 v3：改成读新列，还是两列都写', d: '为什么还写旧列？==给自己留退路==。万一 v3 不对，退回 v2，它读的 addr 一条都不缺。', async run(s) { await s.ver('v3', '读 address，两列都写', 'orange'); s.back(true, 'addr 一直有人在写'); } },
      { t: '五、看几天，再发布 v4：不碰旧列了', d: '先把旧列改成允许为空，不然新插入的行会报错。从这以后，addr 里的数据就==不完整==了：能退回 v3，但是不能再退到 v2。', async run(s) { await s.ver('v4', '只用 address', 'green'); for (const n of s.d.a.slice(0, 4)) n.tone('gray'); s.back(true, '能到 v3，到不了 v2'); } },
      { t: '六、缩：确认没人用了，删掉旧列', d: '查一遍还有没有别的程序、报表、定时任务在用。==删除是唯一不能反悔的一步==，所以放在最后。整个过程，没有一秒钟是坏的。', async run(s) { if (!s.instant) await Promise.all(s.d.a.map(n => n.out(320))); else s.d.a.forEach(n => n.remove()); s.n.r.tone('yellow').label('删完就不能反悔').sub('所以要等几天再删'); } },
    ],
  });

  /* ---------- 退出时的竞态 ---------- */
  CS.demo('ops-term', {
    title: '删除一个旧 Pod 的最后几十秒', size: [960, 520], minW: 720,
    options: [{ key: 'k', label: '情况', choices: [['no', '立刻退出'], ['ok', '先等 10 秒'], ['slow', '有个请求特别慢']] }],
    setup(s) { s.q = s.seq([{ id: 'c', x: 190, label: '控制面', icon: 'gear', tone: 'purple' }, { id: 'r', x: 480, label: '转发规则', sub: '每台机器一份', icon: 'lb', tone: 'blue' }, { id: 'p', x: 780, label: '旧 Pod', icon: 'server', tone: 'green' }], { top: 36, slope: 26, gap: 30, bottom: 508 }); s.q.state('p', '接流量', 'green', { mono: false }); s.say = (id, t, tone, o) => s.q.note(id, t, Object.assign({ tone, size: 13 }, o)); },
    steps: o => {
      const go = (txt, sub) => async s => { const y = s.q.y + 14; await Promise.all([s.q.msg('c', 'r', '把它从名单里去掉', { tone: 'purple', y, dy: 40, ms: 1100 }), s.q.msg('c', 'p', txt, { tone: 'red', y: y + 62, dy: 20, sub, ms: 900 })]); await s.q.adv(96, 200); };
      if (o.k === 'no') return [
        { t: '两件事同时开始', d: '一边通知程序退出，一边通知==每一台机器==更新转发规则。谁先完成，没有保证。', run: go('SIGTERM', '请退出') },
        { t: '程序很听话，马上退出了', d: '不到一秒就关了。它做错了吗？没有。只是==太快了==。', async run(s) { s.q.state('p', '已退出', 'red', { mono: false }); await s.q.adv(26); } },
        { t: '规则还没更新完，请求照样转过来', d: '机器多的时候，更新一遍要几秒。这几秒里的请求撞在一扇关着的门上，用户看到 ==502==。', async run(s) { await s.q.msg('r', 'p', 'GET /cart', { tone: 'blue', lost: 0.93 }); s.say('r', '连接被拒绝，502', 'red', { side: -1 }); await s.q.msg('r', 'p', 'GET /pay', { tone: 'blue', lost: 0.93 }); s.say('r', '又一个 502', 'red', { side: -1 }); await s.q.adv(50); } },
        { t: '规则更新完了，不再有错误', d: '每次发布都掉几个请求，量不大，很容易被当成「网络抖动」放过去。', async run(s) { s.say('r', '名单更新完了', 'green', { side: -1 }); await s.q.adv(24); } },
      ];
      if (o.k === 'ok') return [
        { t: '同样是两件事同时开始', d: '但是 Pod 配了 {preStop}：==先等 10 秒，再通知程序退出==。', async run(s) { await go('要停了，先执行 preStop')(s); s.q.state('p', '等待中，照常干活', 'yellow', { mono: false }); await s.q.adv(18); } },
        { t: '这段时间转过来的请求，照样处理', d: '程序还不知道自己要退出，一切正常。', async run(s) { await s.q.msg('r', 'p', 'GET /cart', { tone: 'blue' }); await s.q.msg('p', 'r', '200', { tone: 'green' }); } },
        { t: '规则更新完了，不再有新请求过来', d: '通常几秒就够。10 秒是留了余量。', async run(s) { s.say('r', '名单更新完了', 'green', { side: -1 }); await s.q.adv(34); } },
        { t: '10 秒到，这才通知程序退出', d: '程序把手上的请求处理完，关掉数据库连接，正常退出。==一个请求都没丢==。', async run(s) { await s.q.msg('c', 'p', 'SIGTERM', { tone: 'yellow', dy: 20 }); s.q.state('p', '收尾', 'orange', { mono: false }); await s.q.adv(34); s.q.state('p', '正常退出', 'gray', { mono: false }); await s.q.adv(16); } },
      ];
      return [
        { t: '等待 10 秒的时候，来了一个很慢的请求', d: '导出一份大报表，要 40 秒。', async run(s) { await go('要停了，先执行 preStop')(s); s.q.state('p', '等待中，照常干活', 'yellow', { mono: false }); await s.q.adv(14); await s.q.msg('r', 'p', '导出报表', { tone: 'blue', sub: '要 40 秒' }); } },
        { t: '10 秒到，程序开始收尾', d: '它不再接新的，等这个慢请求完成。注意：==30 秒的宽限时间，从删除那一刻就开始算了==，等待的 10 秒也包括在内。', async run(s) { s.q.state('p', 'SIGTERM，等它做完', 'orange', { mono: false }); await s.q.adv(46); } },
        { t: '第 30 秒，直接强杀', d: '{SIGKILL} 不给任何机会。报表做到一半没了，==用户等了半天，得到一个错误==。', async run(s) { s.q.state('p', 'SIGKILL', 'red'); await s.q.adv(8); await s.q.msg('p', 'r', '连接断开', { tone: 'red', lost: 0.7 }); } },
        { t: '怎么办', d: '宽限时间要大于「等待 + 最慢的请求」。但是调到几分钟也不好，发布会变得很慢。==超过半分钟的活，本来就不该放在请求里==，丢进[消息队列](#mq)，断了还能重来。', async run(s) { s.say('p', '宽限时间 > 10 秒 + 最慢的请求', 'green', { side: -1 }); await s.q.adv(30); } },
      ];
    },
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('ops-release-quest', {
    title: '模拟面试：从手工发版到流水线',
    rounds: [
      { q: '「我们现在发版，是一个同事在自己电脑上打包，再用 scp 拷到 6 台服务器，挨个重启。你先改哪里？」', opts: [
        { t: '「先把打包搬到流水线上：每次提交构建一次，产物带上版本号存起来。部署先写成一个脚本，6 台都用同一个产物。」', s: 2, big: '第一周就见效', r: '先解决最危险的：==没有人说得清线上跑的是哪份代码==。脚本不高级，但是每次做的事都一样，漏不掉第 6 台。' },
        { t: '「全部推倒，上 Kubernetes、服务网格和 GitOps。」', s: 0, big: '三个月还没上线', r: '主管皱眉：「我们只有 6 台机器，4 个后端。」工具学了一堆，发版还是老样子。==先解决问题，再谈平台==。' },
        { t: '「写一份详细的发版文档，要求大家照着做。」', s: 1, big: '第三次有人漏了一步', r: '比没有强。但是文档会过期，人会累，周五晚上最容易漏。==能写成文档的步骤，就能写成脚本==。' },
      ] },
      { q: '「脚本有了。可是重启的时候，用户还是会看到几个报错。」', opts: [
        { t: '「一台一台来：先从负载均衡摘掉，等手上的请求处理完，重启，健康检查通过了再加回来，然后下一台。」', s: 2, big: '0 个报错', r: '这就是手工版的滚动更新。==摘掉、排空、重启、检查、加回来==，以后换成什么平台都是这五步。' },
        { t: '「改到凌晨三点发，那时候没人用。」', s: 1, big: '半夜叫不醒人', r: '报错的人少了，但是出问题时，==最懂代码的人正在睡觉==。而且低峰期看不出性能问题，早上八点才炸。' },
        { t: '「6 台一起重启，快一点，长痛不如短痛。」', s: 0, big: '全站中断 40 秒', r: '从「几个人报错」变成「所有人都打不开」。万一新版起不来，连退路都没有。' },
      ] },
      { q: '「这次要给用户表的一个字段改名。怎么发？」', opts: [
        { t: '「先加新字段，两个都写；抄旧数据；改成读新字段；过几天确认没人用了，再删旧字段。」', s: 2, big: '全程无感', r: '每一步都能退回去。看起来啰嗦，但是大部分都能自动跑，==真正花的时间是等待，不是干活==。' },
        { t: '「挂个维护公告，停机十分钟，一次改完。」', s: 1, big: '计划 10 分钟，实际 50 分钟', r: '小系统这样做没有错，诚实又简单。但是主管会问：「==改完发现不对，还退得回去吗？==」所以停机也要先备份、先演练。' },
        { t: '「部署脚本里第一行执行改名，后面跟着发新代码。」', s: 0, big: "Unknown column 'addr'", r: '改名的一瞬间，还没更新的 5 台全部报错。想退回去？旧代码要的字段已经没了。' },
      ] },
      { q: '「上线十分钟，错误率从 0.1% 涨到 2%，日志里一时看不出原因。」', opts: [
        { t: '「先退回上一版，确认错误率降下来，再拿着日志慢慢查。」', s: 2, big: '第 3 分钟恢复', r: '==先止血，再验伤==。退回去以前，顺手留一台不接流量的坏机器，现场也有了。' },
        { t: '「先别动，再看二十分钟日志，找到原因再决定。」', s: 1, big: '又多错了 2 万次', r: '态度很认真，但是顺序反了。每多查一分钟，就多一分钟用户在受影响。' },
        { t: '「我大概猜到了，改一行，马上再发一版。」', s: 0, big: '错误率涨到 9%', r: '没确认原因就再改一次，等于==在着火的房子里换电线==。现在有两个问题叠在一起了。' },
      ] },
      { q: '「以后怎么能让更少的人碰到这种问题？」', opts: [
        { t: '「先放 5% 的流量，自动比较新旧两组的错误率和延迟，超了就自动撤回，没问题再放大。」', s: 2, big: '只影响 5% 的人', r: '同样的问题，这次影响的人只有原来的二十分之一，而且==不需要有人盯着==。记得让两组同时比，不要拿今天和昨天比。' },
        { t: '「上线后，在群里喊大家都去点一点。」', s: 1, big: '点了首页，没点支付', r: '能发现打不开这种大问题。但是 2% 的错误率，十个人各点两下，==有三分之二的可能一个错都碰不到==。' },
        { t: '「以后每次发版，要部门经理审批签字。」', s: 0, big: '排队三天，照样出错', r: '经理看不出代码里的问题，只会让每次发版攒得更多。DORA 的调查也发现，外部审批==没有让系统更稳定==。' },
      ] },
      { q: '「领导说：出过这么多事，以后一个月只发一次吧。你怎么回？」', opts: [
        { t: '「我建议反过来：每次改得更小、发得更勤，同时把回滚练到几分钟以内。攒得越多，出了问题越难找。」', s: 2, big: '一天三次，都很无聊', r: '==发布应该是一件无聊的事==。带上数据去说服：上个月 12 次改动，出错的那次只改了 30 行，5 分钟就找到了。' },
        { t: '「同意，那每次发版前，我们多测两个星期。」', s: 1, big: '一次 200 个改动', r: '看起来稳妥。结果一出错，200 个改动里挨个找，而且==回滚一次，另外 199 个也跟着退==。' },
        { t: '「不用限制，谁想发就发，出了问题再说。」', s: 0, big: '周五 18:05', r: '快，不等于没有护栏。没有自动测试、没有灰度、没有回滚，发得越勤，错得越勤。' },
      ] },
    ],
    end: '从手工拷贝到灰度发布，每一步都是先解决==当前最疼的问题==，没有一步是为了追新工具。讲自己的项目也按这个顺序：原来多疼，改了什么，现在怎么样。',
  });
})();
