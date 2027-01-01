(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'ops-k8s-scale', line: 'D', no: 8, freq: 3,
    name: '资源与伸缩：订多少，用多少', short: '资源与伸缩', en: 'Resources & Autoscaling', kw: 'requests limits QoS Guaranteed Burstable BestEffort OOMKilled Evicted oom_score_adj 驱逐 HPA 水平伸缩 VPA 垂直伸缩 KEDA Cluster Autoscaler Karpenter 稳定窗口 抖动 冷启动 预热 占位 Pod PDB PodDisruptionBudget kubectl drain cordon 节点维护 降本 利用率 CPU limit 限流 优先级 抢占',
    sum: 'requests 是订座，limits 是天花板，自动伸缩永远慢半拍。',
    lead: '去餐厅订了 4 个人的位子，只来 2 个，剩下的座位别人也不能坐。集群里最大的浪费就是这么来的。这一站讲清楚：==座位该订多少，坐不下了先请谁走，人突然变多怎么办==。',
    tldr: [
      '**requests** 是订座：调度看它，抢 CPU 时也按它分。**limits** 是天花板。',
      'CPU 超了只会==变慢==，内存超了会==被杀==。所以内存必须设上限，CPU 的上限可以不设。',
      '只写 limits、不写 requests，==requests 就等于 limits==。',
      'QoS 三个等级：Guaranteed 最安全，BestEffort 什么都没写，==最容易被牺牲==。',
      '**OOMKilled** 是内核杀容器，原地重启；**Evicted** 是 kubelet 请走整个 Pod，在别处重建。',
      'HPA：==想要的副本数 = 现在的副本数 × 现在的使用率 ÷ 目标使用率==，向上取整，15 秒算一次。',
      '缩容默认看过去 5 分钟里的最大值，所以==涨得快、降得慢==。',
      '机器维护用 {drain}，配上 **PDB** 保证同时离开的不会太多。PDB 管不了突然断电。',
    ],
    body: String.raw`
## requests 是订座，limits 是天花板

~~~yaml
resources:
  requests: { cpu: 500m, memory: 512Mi }   # 订座：调度时按这个留位置
  limits:   { memory: 512Mi }              # 天花板：超过就动手
~~~

| | requests | limits |
|---|---|---|
| 谁在用 | 调度器、kubelet | 内核 |
| CPU | 大家都抢的时候，==按它的比例分== | 每 100 毫秒的[配额](#ops-container)，用完就冻住 |
| 内存 | 决定驱逐和被杀的先后 | 超过就杀 |
| 不写会怎样 | 没有保底，最容易被牺牲 | 没有上限，可能拖垮整台机器 |

CPU 和内存的性格完全不同。==CPU 是可以压缩的==：不够就慢一点，不会死人。==内存不能压缩==：给出去就收不回来，不够只能杀掉谁。

:::warn 单位写错，后果很离谱
{500m} 的 m 是千分之一，用在 CPU 上是半个核。用在内存上，{memory: 400m} 的意思是 ==0.4 个字节==。内存要写 {Mi}、{Gi}（按 1024 算）或者 {M}、{G}（按 1000 算）。
:::

:::think 到底要不要给 CPU 设上限？
**不设的理由**：机器闲着的时候，让它多用一点，谁也没损失；真抢起来，每个人都有 requests 保底。设了反而会[莫名其妙地被限流](#ops-container)。

**设的理由**：性能稳定可预期，不会今天快明天慢；多个团队共用、按用量收费；压测结果才有意义。

常见的做法：==在线服务只设 CPU 的 requests，不设 limits；内存两个都设，而且设成一样==。
:::

## 内存不够的时候，先牺牲谁

根据怎么写 requests 和 limits，每个 Pod 自动落进三个等级之一：

- **Guaranteed**：每个容器的 CPU 和内存都写了，并且 ==requests 等于 limits==。
- **Burstable**：写了一些，但不满足上面的条件。
- **BestEffort**：==什么都没写==。

@demo ops-qos

| | OOMKilled | Evicted |
|---|---|---|
| 谁动的手 | 内核 | kubelet |
| 什么时候 | 超过自己的上限；或者整台机器一下子没内存了 | 机器的可用内存低于 100 MB（默认），或者磁盘快满 |
| 对象 | 一个容器里的进程 | 整个 Pod |
| 之后 | ==在原地重启== | Pod 作废，==在别的机器新建一个== |
| 有没有告别 | 没有，立刻死 | 默认的硬性阈值也没有宽限时间 |

## 自动伸缩：HPA 是怎么算的

> 想要的副本数 = ⌈ 现在的副本数 × 现在的使用率 ÷ 目标使用率 ⌉

4 个副本，平均用了 90%，目标是 60%：4 × 90 ÷ 60 = 6 个。几条容易被追问的细节：

- 每 ==15 秒==算一次。结果在 ±10% 以内，就当没变。
- 这里的「使用率」是==实际用量除以 requests==，不是除以机器的核数。没写 requests，就算不出来。
- **扩容**：默认立刻执行，每 15 秒最多翻一倍，或者加 4 个，取大的那个。
- **缩容**：默认取过去 ==5 分钟==里算出来的最大值，防止一抖一抖的。

@demo ops-hpa

动手试试：

1. 启动时间从 20 秒调到 120 秒，看丢了多少请求。
2. 目标使用率从 60% 调到 90%，机器省了，代价是什么？
3. 选「一直抖」，再把「缩容等 5 分钟」关掉。

:::key 目标使用率其实是在买时间
目标定 60%，就是平时留着 40% 的空位。流量涨起来，==新副本启动好之前，全靠这些空位顶着==。启动越慢，空位就要留得越多。所以想省机器，先把启动速度提上去。
:::

:::tip 只看 CPU，常常看错
消费消息的程序，CPU 很低但是队列越堆越长；等数据库的程序，CPU 也不高，请求却在排队。这时应该按==队列长度、正在处理的请求数==来伸缩。**KEDA** 就是专门做这件事的，还能在没有任务时缩到 0。
:::

## 扩容为什么总是慢半拍

从流量涨起来，到新副本真正开始干活，中间要过很多关。每一关都是时间：

@demo ops-scale-chain

- **Cluster Autoscaler**：发现有 Pod 因为没位置而 Pending，就去加机器；一台机器的 requests 低于一半、上面的 Pod 又能搬走，持续 10 分钟，就把它关掉。
- **Karpenter**：不分机器组，直接按 Pod 的需要挑合适的机型，通常更快也更省。
- **VPA**：调整的不是数量，是每个 Pod 的 requests。现在的 Kubernetes 已经支持==不重启就修改== CPU 和内存。

:::case 活动八点开始，八点零一分全挂了
自动伸缩对付得了慢慢涨，对付不了==一秒钟涨十倍==：等它发现、加机器、拉镜像、启动完，已经是好几分钟以后。能提前知道的，就用定时任务提前扩好；不能提前知道的，靠[限流和降级](#resilience)先顶住。==自动伸缩是用来省钱的，不是用来救命的。==
:::

## 机器要维护：一次只请走一个

机器总要升级内核、换配置。流程是：先 {cordon}，标记这台机器不再接新的 Pod；再 {drain}，把上面的 Pod 一个个请走。如果同一个服务的几个副本恰好都在这台上呢？

@demo ops-drain

~~~yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata: { name: web }
spec:
  maxUnavailable: 1          # 同时最多少一个
  selector: { matchLabels: { app: web } }
~~~

:::warn PDB 只管「自愿」的中断
{drain}、节点缩容这些==主动的、可以商量的==，才会来问它。突然断电、内核崩溃、内存超限，谁也拦不住。要防这些，靠的是多副本加上分散到不同机器、不同机房。
:::
`,
    myths: [
      { s: '一个 Pod 能不能放到某台机器上，要看它的 limits。', v: false, w: '看的是 ==requests==。所有 Pod 的 limits 加起来可以远远超过机器的总量，这叫超卖。' },
      { s: 'CPU 用量超过 limits，容器会被杀掉。', v: false, w: '只会==被限流==，变慢而已。内存超过 limits 才会被杀。' },
      { s: '只写了 limits，没有写 requests，那么 requests 会自动等于 limits。', v: true, w: '所以==给 CPU 写了很大的 limits 却忘了 requests==，会一下子订走很多座位，导致别的 Pod 放不下。' },
      { s: '配置了 PodDisruptionBudget，机器宕机时也能保证有足够的副本。', v: false, w: 'PDB 只在==主动驱逐==时起作用。宕机是突然发生的，没有人去问它。' },
    ],
    qa: [
      { lv: 3, q: 'requests 和 limits 有什么区别？怎么设？', a: '**requests** 是保底：调度时按它找位置，CPU 紧张时按它的比例分。**limits** 是上限：CPU 超了限流，内存超了被杀。\n\n怎么设：\n- 先不设上限跑一段时间，看监控里的实际用量\n- CPU 的 requests 取平时高峰的水平，在线服务一般不设 limits\n- 内存的 requests 和 limits ==设成一样==，取历史最高值再留两三成余量', f: [
        { q: '为什么内存建议两个设成一样？', a: '如果 limits 比 requests 大，多出来的部分是「借」的。机器上大家都来借，内存就不够了，==被牺牲的可能是没有做错事的那个==。设成一样，用多少订多少，不会互相连累。' },
        { q: 'requests 设得太大或者太小，分别会怎样？', a: '太大：座位占着不用，机器看起来满了，实际很空，==浪费钱==。太小：调度器以为放得下，往一台机器上塞了太多，一忙起来互相抢，还最先被驱逐。' },
      ] },
      { lv: 3, q: 'HPA 是怎么工作的？', a: '每 15 秒，读一次所有副本的指标，按公式算：现在的副本数 × 现在的值 ÷ 目标值，向上取整。变化在 10% 以内不动。\n\n扩容马上执行，缩容取==过去 5 分钟的最大值==，避免反复。\n\n前提是装了 metrics-server，并且 Pod ==写了 requests==，否则算不出使用率。', f: [
        { q: '有几个新副本还没启动好，怎么算？', a: '准备扩容时，没就绪的先==当作使用率是 0== 算进去。这样就不会因为它们还没分担流量，又继续多扩一批。' },
        { q: '副本数来回抖动，怎么处理？', a: '先看原因。流量本身在抖：加大缩容的稳定窗口，或者限制每分钟最多缩多少。指标选得不好：CPU 和副本数不成比例，==换成更稳的指标==，比如每个副本每秒处理的请求数。启动时 CPU 特别高：用 startupProbe，让它启动完再算。' },
        { q: '同时配了 CPU 和请求数两个指标，听谁的？', a: '每个指标各算一个结果，==取最大的==。宁可多，不可少。' },
      ] },
      { lv: 3, q: 'OOMKilled 和 Evicted 有什么区别？', a: '**OOMKilled**：内核动手。容器超过了自己的内存上限，或者整台机器突然耗尽内存。容器==在原地重启==，退出码 137。\n\n**Evicted**：kubelet 动手。它定时检查，发现机器的内存或磁盘快不够了，主动请走一些 Pod 自保。Pod 状态变成 Failed，==由控制器在别处新建==。', f: [
        { q: '驱逐的时候，先选谁？', a: '先看用量有没有==超过自己的 requests==，超了的排前面；再看优先级，低的先走；再看超出多少。\n\n注意，==kubelet 并不直接看 QoS 等级==。BestEffort 的 requests 是 0，用一点就算超，所以往往排在前面；可要是别人超得更多，先走的就是别人。老老实实按 requests 用的，基本轮不到。' },
        { q: '为什么有时候不是驱逐，而是直接被内核杀？', a: 'kubelet 是==隔一段时间看一次==。内存涨得慢，它来得及处理；几秒钟就吃光的，还没轮到它检查，内核已经动手了。内核按 {oom_score} 选分数最高的：Guaranteed 减 997 分，几乎不会选到；BestEffort 加 1000 分；Burstable 订得越多加得越少。算下来，==还是谁超出 requests 最多就选谁==。' },
      ] },
      { lv: 2, q: '流量突然涨了十倍，自动伸缩跟不上怎么办？', a: '先承认：它==本来就跟不上==。从发现到新副本可用，快则几十秒，慢则好几分钟。\n\n分三层应对：\n1. **先扛住**：入口限流，不重要的功能降级，保护数据库\n2. **缩短链路**：镜像瘦身并预先拉到机器上、优化启动速度、用低优先级的占位 Pod 预留机器\n3. **提前准备**：能预知的活动，定时提前扩容', f: [
        { q: '占位 Pod 是什么？', a: '起一批什么都不干、==优先级是负数==的 Pod，占住一些位置。真正的业务来了没地方放，调度器就把它们赶走，立刻腾出位置；它们变成 Pending，又触发加机器。==等于让机器提前准备好==，代价是平时多付一点钱。' },
      ] },
      { lv: 2, q: '集群的 CPU 利用率只有 20%，怎么降低成本？', a: '1. **先调 requests**：收集实际用量，把虚高的降下来。这一步见效最快，==机器数量由 requests 决定，不由用量决定==\n2. **在线和离线混在一起**：白天跑业务，晚上跑批处理，用优先级区分\n3. **自动伸缩**：副本跟着流量走，机器跟着副本走\n4. **换机型**：能被打断的任务，用便宜的竞价实例；看 CPU 和内存的配比是否合适', f: [
        { q: '降 requests 有什么风险？', a: '机器上塞得更满，高峰时会抢 CPU，延迟变差。所以要按==高峰的用量==来定，不能按平均值；分批调整，盯着 P99；内存不要抠得太紧，CPU 只是变慢，内存会死人。' },
      ] },
      { lv: 2, q: '执行 kubectl drain，一直卡住不结束，可能是什么原因？', a: '最常见的是 **PDB 不允许**：比如 3 个副本却写了 {minAvailable: 3}，一个都不能少，==永远驱逐不了==。单副本配上 {minAvailable: 1} 也一样。\n\n其他原因：新的 Pod 在别处起不来，凑不够数；Pod 退出太慢，宽限时间设得很长；有不受控制器管理的 Pod，或者用了 emptyDir，需要加参数确认。', f: [
        { q: '驱逐和直接删除 Pod，有什么区别？', a: '驱逐走的是专门的接口，==会检查 PDB==，不允许就返回 429，过一会儿再试。直接删除不检查。所以维护机器一定要用 {drain}，不要自己写循环去删。' },
      ] },
      { lv: 1, q: 'HPA 和 VPA 能一起用吗？', a: '==不能都盯着同一个指标==。CPU 高了，HPA 想加副本，VPA 想加大 requests；requests 一变，使用率就变了，HPA 又跟着变，两个互相打架。\n\n可以分工：HPA 看 CPU 或者请求数，VPA 只管内存。或者只用 VPA 的建议模式，人来决定改不改。', f: [
        { q: 'VPA 调整的时候会重启 Pod 吗？', a: '以前必须删掉重建。Kubernetes 1.35 起，原地调整资源已经稳定：CPU 可以直接改，内存也可以，但是==程序自己不一定会用==，比如 Java 的堆大小在启动时就定了，还是要重启才生效。' },
      ] },
      { lv: 1, q: '为什么扩容之后，延迟没有降下来？', a: '可能的原因：\n- 瓶颈不在这一层，在数据库或者下游，==加再多副本只是给它更大的压力==\n- 新副本还在预热：JIT 没编译完、缓存是空的\n- 长连接粘在老的 Pod 上，新的[分不到流量](#ops-k8s-net)\n- 每个副本都有自己的连接池，副本一多，把数据库的连接数占满了', f: [
        { q: '怎么判断瓶颈在哪？', a: '看每一层「正在处理」和「正在排队」的数量，==队伍最长的那一层就是瓶颈==。也可以看链路追踪，一个请求的时间花在哪一段。参考[排查变慢的接口](#case-slow)。' },
      ] },
    ],
    refs: [
      ['Kubernetes 文档：资源的 requests 与 limits', 'https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/'],
      ['Kubernetes 文档：QoS 等级', 'https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/'],
      ['Kubernetes 文档：节点压力驱逐', 'https://kubernetes.io/docs/concepts/scheduling-eviction/node-pressure-eviction/'],
      ['Kubernetes 文档：HPA 的算法细节', 'https://kubernetes.io/docs/concepts/workloads/autoscaling/horizontal-pod-autoscale/'],
      ['Kubernetes 源码：HPA 副本数的计算', 'https://github.com/kubernetes/kubernetes/blob/master/pkg/controller/podautoscaler/replica_calculator.go'],
      ['Kubernetes 源码：oom_score_adj 的计算', 'https://github.com/kubernetes/kubernetes/blob/master/pkg/kubelet/qos/policy.go'],
      ['Cluster Autoscaler 常见问题', 'https://github.com/kubernetes/autoscaler/blob/master/cluster-autoscaler/FAQ.md'],
      ['VPA 的已知限制', 'https://github.com/kubernetes/autoscaler/blob/master/vertical-pod-autoscaler/docs/known-limitations.md'],
      ['Kubernetes 文档：用占位 Pod 预留机器', 'https://kubernetes.io/docs/tasks/administer-cluster/node-overprovisioning/'],
      ['Kubernetes 文档：中断与 PDB', 'https://kubernetes.io/docs/concepts/workloads/pods/disruptions/'],
      ['Kubernetes 文档：驱逐接口与 429', 'https://kubernetes.io/docs/concepts/scheduling-eviction/api-eviction/'],
    ],
  });

  /* ---------- 先牺牲谁 ---------- */
  const PODS = [['支付', 'Guaranteed', 2, 2], ['网站', 'Burstable', 1.5, 4], ['报表', 'Burstable', 0.5, 0], ['临时脚本', 'BestEffort', 0, 0]], CAP = 8;
  const rank = (use, fast) => {
    const L = PODS.map(([n, q, req, lim], i) => { const u = use[i], adj = q === 'Guaranteed' ? -997 : q === 'BestEffort' ? 1000 : Math.min(999, Math.max(3, 1000 - Math.floor(1000 * req / CAP))); return { i, n, q, req, lim, u, adj, score: Math.round(1000 * u / CAP + adj), self: lim > 0 && u > lim }; });
    const own = L.filter(p => p.self), sum = L.reduce((a, p) => a + Math.min(p.u, p.lim || 99), 0), avail = CAP - sum, order = fast ? L.slice().sort((a, b) => b.score - a.score || b.u - a.u) : L.slice().sort((a, b) => (b.u > b.req) - (a.u > a.req) || (b.u - b.req) - (a.u - a.req));
    return { L, own, sum, avail, press: avail < 0.1, order, victim: avail < 0.1 ? order[0] : null };
  };
  CS.demo('ops-qos', {
    type: 'widget', model: rank, title: '一台 8 GB 的机器，内存快用光了', intro: '四个 Pod 优先级相同。拖动各自的实际用量，看谁会先出事。为了简单，机器的 8 GB 全算给 Pod。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), strip = el('div', { style: { display: 'flex', height: '46px', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--rule)', background: 'var(--bg3)', marginBottom: '12px' } }), tb = el('div', { style: { overflowX: 'auto', margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }), T = ['blue', 'green', 'orange', 'purple'];
      const td = (t, o) => el('td', { style: Object.assign({ padding: '8px 10px', borderTop: '1px solid var(--rule)', whiteSpace: 'nowrap', fontSize: '14.5px' }, o) }, t);
      const draw = () => {
        const R = rank([v.a, v.b, v.c, v.d], v.m === 'fast'), D = R.victim; strip.textContent = ''; R.L.forEach((p, i) => strip.append(el('div.t-' + T[i], { style: { width: Math.min(100, Math.min(p.u, p.lim || 99) / CAP * 100) + '%', background: 'var(--e)', opacity: 0.85, color: '#fff', font: '600 13px var(--sans)', display: 'grid', placeItems: 'center', overflow: 'hidden', whiteSpace: 'nowrap', borderRight: '1px solid var(--bg)', transition: 'width .2s' } }, p.u >= 1 ? p.n : '')));
        const t = el('table', { style: { width: '100%', borderCollapse: 'collapse', minWidth: '620px' } }, el('tr', ['Pod', '等级', 'requests', 'limits', '实际用量', v.m === 'fast' ? '内核给的分' : '超出 requests', '结局'].map(h => el('th', { style: { textAlign: 'left', padding: '6px 10px', fontSize: '13px', color: 'var(--ink2)', whiteSpace: 'nowrap' } }, h)))); R.L.forEach((p, i) => { const bad = p.self || (D && D.i === i), x = p.self ? '超过自己的上限，OOMKilled' : D && D.i === i ? (v.m === 'fast' ? '被内核杀掉，原地重启' : '被驱逐，去别处重建') : R.press ? '活下来了' : '正常'; t.append(el('tr', { style: { background: bad ? 'color-mix(in srgb, var(--bad) 13%, transparent)' : '' } }, td(el('b.t-' + T[i], { style: { color: 'var(--e)' } }, p.n)), td(p.q), td(p.req ? p.req + ' GB' : '没写'), td(p.lim ? p.lim + ' GB' : '没写'), td(p.u + ' GB'), td(v.m === 'fast' ? String(p.score) : p.u > p.req ? '超 ' + +(p.u - p.req).toFixed(1) + ' GB' : '没超'), td(x, { color: bad ? 'var(--bad)' : '', fontWeight: bad ? 700 : 400 }))); }); tb.textContent = ''; tb.append(t);
        msg.innerHTML = CS.inline((R.own.length ? '**' + R.own.map(p => p.n).join('、') + '** 超过了自己的上限，==马上被杀，和机器还剩多少内存无关==。' : '') + (!R.press ? '机器还剩 ' + R.avail.toFixed(1) + ' GB，其他人相安无事。把用量往上拖，拖到机器装不下。' : v.m === 'fast' ? '内存一下子没了，kubelet 来不及检查，内核直接动手，==谁分数高杀谁==。这次是「' + D.n + '」，' + D.score + ' 分。分数由占用的内存和 requests 算出来，==其实就是看谁超出 requests 最多==，所以和「慢慢涨」选中的是同一个，只是下场不同。支付减了 997 分，几乎轮不到它。' : 'kubelet 发现可用内存低于 100 MB，开始请人走。先看谁==用得比订的多==，再看超出多少。这次是「' + D.n + '」' + (D.q === 'BestEffort' ? '。' : '，不是什么都没写的「临时脚本」：==kubelet 不看等级，只看超出多少==。')));
      };
      controls(bar, [{ type: 'range', key: 'a', label: '支付', min: 0.5, max: 3, step: 0.5, value: 1.5, fmt: x => x + ' GB' }, { type: 'range', key: 'b', label: '网站', min: 0.5, max: 5, step: 0.5, value: 1.5, fmt: x => x + ' GB' }, { type: 'range', key: 'c', label: '报表', min: 0.5, max: 5, step: 0.5, value: 3, fmt: x => x + ' GB' }, { type: 'range', key: 'd', label: '临时脚本', min: 0.5, max: 5, step: 0.5, value: 2, fmt: x => x + ' GB' }, { type: 'seg', key: 'm', label: '内存是怎么涨的', value: 'slow', choices: [['slow', '慢慢涨'], ['fast', '几秒钟吃光']] }], v, draw); root.append(strip, bar, tb, msg); draw();
    },
  });

  /* ---------- HPA：照着源码的算法，一秒一步 ---------- */
  const LOAD = { spike: t => (t < 60 ? 2 : t < 480 ? 8 : 2), wave: t => 5 - 3 * Math.cos(Math.max(0, t - 30) / 420 * Math.PI), jit: t => (Math.floor(t / 75) % 2 ? 6 : 2.5) };
  const hpa = (target, boot, stab, pat) => {
    const L = LOAD[pat], out = [], pods = []; let cost = 0, all = 0, drop = 0, acts = 0, max = 0; for (let i = 0; i < Math.max(2, Math.ceil(L(0) / target - 1e-9)); i++) pods.push(-1); const recs = [];
    for (let t = 0; t <= 900; t++) {
      const l = L(t), rd = pods.filter(p => p <= t).length, used = Math.min(l, rd); all += l; drop += Math.max(0, l - rd); cost += pods.length;
      if (t && t % 15 === 0) {
        const cur = pods.length, un = cur - rd, ratio = used / rd / target; let want = cur; if (ratio > 1 && un) { const r2 = used / cur / target, n = Math.ceil(r2 * cur - 1e-9); if (Math.abs(r2 - 1) > 0.1 && r2 > 1 && n >= cur) want = n; } else if (Math.abs(ratio - 1) > 0.1) want = Math.ceil(ratio * rd - 1e-9);
        recs.push([t, want]); if (stab && want < cur) want = Math.min(cur, Math.max(...recs.filter(r => r[0] > t - 300).map(r => r[1]))); if (want > cur) want = Math.min(want, Math.max(cur + 4, cur * 2)); want = Math.max(2, Math.min(20, want));
        if (want !== cur) { acts++; if (want > cur) for (let i = cur; i < want; i++) pods.push(t + boot); else { pods.sort((a, b) => a - b); pods.length = want; } } max = Math.max(max, want);
      }
      out.push([t, l, pods.filter(p => p <= t).length, pods.length, used / Math.max(1, rd)]);
    }
    return { out, drop: drop / all, cost: cost / 60, acts, max };
  };
  CS.demo('ops-hpa', {
    type: 'sim', model: hpa, title: '流量涨了，副本要多久才跟得上', size: [980, 400], minW: 740,
    stats: [{ key: 'p', label: '在干活的 / 全部副本', tone: 'green' }, { key: 'u', label: '平均使用率', tone: 'blue' }, { key: 'd', label: '到现在丢掉的请求', tone: 'red' }, { key: 'c', label: '跑完 15 分钟要付', tone: 'purple' }],
    controls: [{ type: 'range', key: 't', label: '目标使用率', min: 40, max: 90, step: 10, value: 60, fmt: x => x + '%', reset: true }, { type: 'range', key: 'b', label: '新副本多久能用', min: 10, max: 180, step: 10, value: 60, fmt: x => x + ' 秒', reset: true }, { type: 'seg', key: 'p', label: '流量', value: 'spike', reset: true, choices: [['spike', '突然涨 4 倍'], ['wave', '慢慢涨落'], ['jit', '一直抖']] }, { type: 'toggle', key: 's', label: '缩容等 5 分钟', value: true, reset: true }],
    init(s, v, api) {
      const R = s.d.R = hpa(v.t / 100, v.b, v.s, v.p); s.d.t = 0; s.d.k = 0; s.d.lost = 0; s.d.sum = 0; s.d.pl = s.plot(62, 40, 880, 226, { x0: 0, xmax: 15, ymax: 20, yt: [0, 5, 10, 15, 20], xt: [0, 3, 6, 9, 12, 15], xl: '分钟', yl: '个副本' }); s.d.pl.line('all', 'gray'); s.d.pl.line('rd', 'green'); s.d.pl.line('l', 'blue');
      s.text(560, 24, '蓝：流量（等于几个副本跑满）', { size: 13.5, tone: 'blue', anchor: 'end' }); s.text(740, 24, '绿：能干活的副本', { size: 13.5, tone: 'green', anchor: 'end' }); s.text(940, 24, '灰：包括还在启动的', { size: 13.5, cls: 'mut', anchor: 'end' }); s.d.bx = Array.from({ length: 20 }, (_, i) => s.box(40 + i * 47.3, 350, 40, 34, { label: '', tone: 'gray', r: 5 }).set({ o: 0.12 }));
      const pc = Math.round(R.drop * 1000) / 10; api.log(v.p === 'jit' ? (v.s ? '流量每 75 秒变一次。缩容要看过去 5 分钟的最大值，所以==一直保持在高位==，一共只调整了 **' + R.acts + '** 次。' : '关掉以后，流量一降就缩，刚缩完又涨回来。一共调整了 **' + R.acts + '** 次，丢了 **' + pc + '%** 的请求：==每次涨回来，都要重新等启动==。') : v.p === 'wave' ? '慢慢涨的时候，自动伸缩正好合适，丢了 **' + pc + '%**。' + (v.t > 75 ? '目标定得太高，几乎没有空位，==稍微一涨就来不及==。' : '') : '流量在第 1 分钟突然涨到 4 倍。每个副本最多跑到 100%，所以 HPA ==一次最多只能放大到 ' + (100 / v.t).toFixed(1) + ' 倍==，要好几轮才到位；每一轮还要等 ' + v.b + ' 秒启动。整个过程丢了 **' + pc + '%** 的请求。');
    },
    tick(s, dt, v, api) {
      const d = s.d; if (d.k > 900) return; d.t += dt * 36; const O = d.R.out; while (d.k <= 900 && d.k <= d.t) { const [t, l, r, a] = O[d.k]; d.lost += Math.max(0, l - r); d.sum += l; if (t % 3 === 0) { d.pl.push('all', t / 60, a); d.pl.push('rd', t / 60, r); d.pl.push('l', t / 60, l); } d.k++; }
      const [, l, r, a, u] = O[Math.min(900, d.k - 1 < 0 ? 0 : d.k - 1)]; d.bx.forEach((b, i) => { const k = i < r ? (l > r ? 'red' : 'green') : i < a ? 'yellow' : 'gray'; if (b.kk !== k) { b.kk = k; b.tone(k).set({ o: k === 'gray' ? 0.12 : 1 }); } }); api.stat('p', r + ' / ' + a, l > r ? 'red' : 'green'); api.stat('u', Math.round(u * 100) + '%', u > 0.99 ? 'red' : 'blue'); api.stat('d', d.sum ? (d.lost / d.sum * 100).toFixed(1) + '%' : '0%'); api.stat('c', Math.round(d.R.cost) + ' 副本·分钟');
    },
  });

  /* ---------- 扩容的时间都去哪了 ---------- */
  CS.demo('ops-scale-chain', {
    type: 'widget', title: '从流量上涨到新副本干活，时间花在哪', intro: '每一段的长短是一个常见水平的示例，换成你们自己的数字再看一遍，很有启发。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), list = el('div', { style: { display: 'grid', gap: '7px', margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite', style: { marginTop: '12px' } }), big = el('div', { style: { font: '700 30px var(--num)', margin: '2px 0 12px' } });
      const draw = () => {
        const S = [['HPA 发现使用率高了', 25, 'blue', '指标要先采集，再等下一次 15 秒的计算']]; if (!v.hold) S.push(['没有空位，去开新机器', 10, 'purple', 'Cluster Autoscaler 每 10 秒检查一次'], ['云主机启动', 60, 'purple', '开机、装好组件、加入集群'], ['节点就绪', 20, 'purple', '网络插件和各种代理先跑起来']); else S.push(['赶走占位 Pod', 5, 'green', '优先级更高的 Pod 直接抢占']);
        S.push(['拉镜像', v.pre ? 2 : v.slim ? 9 : 52, v.pre || v.slim ? 'green' : 'orange', v.pre ? '机器上已经有了，几乎不用等' : v.slim ? '约 110 MB，按 100 Mbps 算' : '约 650 MB，按 100 Mbps 算'], ['程序启动', v.fast ? 6 : 35, v.fast ? 'green' : 'orange', v.fast ? '去掉启动时的大量加载，或者提前编译' : '加载类、连数据库、预热缓存'], ['就绪检查通过', 8, 'blue', '每 5 秒查一次，还要等转发规则更新']);
        const sum = S.reduce((a, x) => a + x[1], 0); let at = 0; list.textContent = ''; S.forEach(([t, n, c, why]) => { list.append(el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '4px 14px', alignItems: 'center' } }, el('div', { style: { fontSize: '14.5px', lineHeight: 1.35 } }, el('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '8px' } }, el('span', t), el('b', { style: { whiteSpace: 'nowrap', fontFamily: 'var(--num)' } }, n + ' 秒')), el('div', { style: { fontSize: '12.5px', color: 'var(--ink3)' } }, why)), el('div', { style: { position: 'relative', height: '28px', background: 'var(--bg3)', borderRadius: '5px', overflow: 'hidden' } }, el('div.t-' + c, { style: { position: 'absolute', left: at / 210 * 100 + '%', width: Math.max(1.5, n / 210 * 100) + '%', top: 0, bottom: 0, background: 'var(--e)', opacity: 0.85, borderRadius: '4px', transition: 'left .3s, width .3s' } })))); at += n; });
        big.textContent = '一共 ' + (sum >= 60 ? Math.floor(sum / 60) + ' 分 ' : '') + sum % 60 + ' 秒'; msg.innerHTML = CS.inline(v.hold && (v.pre || v.slim) && v.fast ? '压到了不到一分钟。但还是要记住：==这段时间里，全靠已有的副本硬扛==，所以限流和空位都不能少。' : !v.hold ? '最长的一段是==开机器==。用占位 Pod 提前占好，业务来了就把它们挤走。' : !v.pre && !v.slim ? '机器有了，现在卡在==拉镜像==。把镜像减下来，或者提前拉到每台机器上。' : '剩下的大头是==程序自己的启动时间==，这只能靠改代码。');
      };
      controls(bar, [{ type: 'toggle', key: 'hold', label: '用占位 Pod 预留机器', value: false }, { type: 'toggle', key: 'slim', label: '镜像瘦身', value: false }, { type: 'toggle', key: 'pre', label: '提前拉好镜像', value: false }, { type: 'toggle', key: 'fast', label: '优化启动速度', value: false }], v, draw); root.append(big, list, bar, msg); draw();
    },
  });

  /* ---------- 排空机器 ---------- */
  CS.demo('ops-drain', {
    title: '给机器 1 升级内核，上面有两个 web', size: [980, 400], minW: 720,
    options: [{ key: 'k', label: '怎么配的', choices: [['no', '没有 PDB'], ['ok', '最多少一个'], ['bad', '一个都不许少']] }],
    setup(s, o) {
      s.d.nd = [0, 1, 2].map(i => { s.panel(20 + i * 318, 70, 304, 200, '机器 ' + (i + 1)); return s.text(312 + i * 318, 94, '', { size: 13.5, weight: 700, anchor: 'end' }); }); s.pod = (n, x, i) => s.box(20 + i * 318 + 82 + x * 140, 176, 124, 74, { label: n, sub: '接流量', tone: 'green', size: 16, subMono: false }); s.d.p = [s.pod('web-1', 0, 0), s.pod('web-2', 1, 0), s.pod('web-3', 0, 1)]; s.n.c = s.text(20, 36, '$ kubectl drain 机器1', { size: 16, mono: true, weight: 700, anchor: 'start' }); s.n.r = s.text(960, 36, '能接流量的：3 个', { size: 16, weight: 700, anchor: 'end', tone: 'green' }); s.n.pdb = s.box(490, 330, 520, 52, { label: o.k === 'no' ? '没有 PDB，没有人把关' : o.k === 'ok' ? 'PDB：同时最多少 1 个' : 'PDB：minAvailable 3，一共就 3 个副本', tone: o.k === 'no' ? 'gray' : 'purple', size: 16 });
      s.cnt = (n, t) => s.n.r.label('能接流量的：' + n + ' 个').tone(t); s.cordon = () => { s.d.nd[0].label('不再接新的').tone('yellow'); }; s.ask = async (i, ok) => { await s.fly(s.d.p[i], s.n.pdb, { label: '能走吗', tone: 'yellow', ms: 520 }); await s.fly(s.n.pdb, s.d.p[i], { label: ok ? '可以' : '429：现在不行', tone: ok ? 'green' : 'red', ms: 560 }); }; s.gone = i => { s.d.p[i].tone('gray').sub('退出中'); };
    },
    steps: o => {
      const cor = { t: '第一步：标记不再接新的', d: '这叫 **cordon**。已经在上面的 Pod 不受影响，只是调度器不会再往这里放。', async run(s) { s.cordon(); if (!s.instant) await s.wait(300); } };
      if (o.k === 'no') return [cor,
        { t: '两个一起被请走', d: '没有 PDB，{drain} 就把这台上的全部同时赶走。它不知道 web-1 和 web-2 是==同一个服务的==。', async run(s) { s.gone(0); s.gone(1); if (!s.instant) await Promise.all([s.d.p[0].shake(), s.d.p[1].shake()]); s.cnt(1, 'red'); } },
        { t: '剩下一个，扛三份流量', d: '新的副本还在启动，这几十秒里 web-3 一个人顶着，==超时、报错，甚至也被压垮==。', async run(s) { s.d.p[2].tone('red').sub('过载'); if (!s.instant) await s.d.p[2].shake(); s.d.a = s.pod('web-4', 1, 1); s.d.a.tone('yellow').sub('启动中'); s.d.b = s.pod('web-5', 0, 2); s.d.b.tone('yellow').sub('启动中'); if (!s.instant) await Promise.all([s.d.a.pop(), s.d.b.pop()]); } },
        { t: '过了一会儿才恢复', d: '一次普通的机器维护，变成了一次线上事故。', async run(s) { s.d.a.tone('green').sub('接流量'); s.d.b.tone('green').sub('接流量'); s.d.p[2].tone('green').sub('接流量'); s.d.p[0].remove(); s.d.p[1].remove(); s.d.nd[0].label('已清空，可以升级').tone('green'); s.cnt(3, 'green'); } }];
      if (o.k === 'ok') return [cor,
        { t: '先请走第一个', d: '{drain} 通过驱逐接口来问：web-1 能走吗？现在 3 个都好好的，少 1 个还在允许范围内，==可以==。', async run(s) { await s.ask(0, true); s.gone(0); s.cnt(2, 'yellow'); } },
        { t: '再请第二个：现在不行', d: '已经少了一个，再走就少两个了。接口返回 **429**，{drain} 不会放弃，==过几秒再来问==。', async run(s) { await s.ask(1, false); if (!s.instant) await s.d.p[1].pulse(1); } },
        { t: '新的在别处就绪了', d: '控制器早就在补了。web-4 通过就绪检查，又回到 3 个。', async run(s) { s.d.p[0].remove(); s.d.a = s.pod('web-4', 0, 2); s.d.a.tone('yellow').sub('启动中'); if (!s.instant) await s.d.a.pop(); s.d.a.tone('green').sub('接流量'); s.cnt(3, 'green'); } },
        { t: '这回可以了', d: '从头到尾，能接流量的==没有少于 2 个==。慢一点，但是用户毫无感觉。', async run(s) { await s.ask(1, true); s.gone(1); s.cnt(2, 'yellow'); await s.wait(300); s.d.p[1].remove(); s.d.b = s.pod('web-5', 1, 1); s.d.b.tone('green'); if (!s.instant) await s.d.b.pop(); s.cnt(3, 'green'); s.d.nd[0].label('已清空，可以升级').tone('green'); } }];
      return [cor,
        { t: '一个都不许少，那就一个都走不了', d: '3 个副本，至少要 3 个可用。每次来问，答案都是 429，==永远等不到能走的时候==。', async run(s) { await s.ask(0, false); await s.ask(1, false); } },
        { t: 'drain 就一直卡在那里', d: '机器升级不了，自动缩容也关不掉它。更麻烦的是，==集群升级会被一个没人记得的 PDB 拦住整晚==。', async run(s) { s.d.nd[0].label('卡住了').tone('red'); if (!s.instant) await s.n.pdb.shake(); s.n.pdb.tone('red'); } },
        { t: '改成 maxUnavailable: 1', d: '写「最多少几个」比写「至少留几个」更安全：副本数怎么变都不会卡死。只有 1 个副本的服务，==先加到 2 个，再谈高可用==。', async run(s) { s.n.pdb.tone('green').label('PDB：同时最多少 1 个'); s.d.nd[0].label('不再接新的').tone('yellow'); if (!s.instant) await s.n.pdb.pulse(1); } }];
    },
  });
})();
