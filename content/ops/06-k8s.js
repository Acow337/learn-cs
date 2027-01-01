(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'ops-k8s', line: 'D', no: 6, freq: 3,
    name: 'Kubernetes：一群不停对账的循环', short: 'K8s 架构', en: 'Kubernetes Architecture', kw: 'Kubernetes K8s Pod Deployment ReplicaSet StatefulSet DaemonSet Job CronJob etcd API server 调度器 scheduler kubelet 控制器 controller 声明式 对账 reconcile 期望状态 污点 taint 容忍 亲和性 Pending CrashLoopBackOff ImagePullBackOff OOMKilled 节点 NotReady kubectl describe 准入 admission pause sidecar',
    sum: '你只说想要什么，一群循环不停地把现实掰成那个样子。',
    lead: '你不会告诉 Kubernetes「在 3 号机器上启动一个容器」，你只会说「我要 6 个」。剩下的事，由一群==永远在对账的循环==去做：想要 6 个，现在 5 个，那就补 1 个。',
    tldr: [
      '你写的是==想要的样子==，不是要执行的步骤。控制器不停比较「想要」和「现在」，有差别就动手。',
      '控制面四件套：**API server**（唯一入口）、**etcd**（唯一的存储）、**调度器**、**控制器**。',
      '组件之间==从不直接说话==，都只和 API server 打交道：谁关心什么，就监听什么。',
      'Deployment 管 ReplicaSet，ReplicaSet 管 Pod。滚动更新就是两个 ReplicaSet 一个减、一个加。',
      '调度分两步：先**过滤**，再**打分**。看的是 ==requests 之和，不是实际用量==。',
      '机器断电：约 50 秒后才被标记失联，==再过 5 分钟才把 Pod 换到别处==。',
      '控制面全挂了，正在跑的 Pod 照样跑，只是没人补、没人调度、改不了配置。',
      '排障三步：{get} 看状态，{describe} 看事件，{logs --previous} 看上一次是怎么死的。',
    ],
    body: String.raw`
## 你说想要什么，它负责做到

写脚本的思路是一条条命令：启动一个，再启动一个，检查一下。中间哪一步断了，就不知道该从哪里接着来。

Kubernetes 换了个思路：你交一张「想要的样子」，控制器一遍遍地做同一件事：

~~~go 每个控制器，骨架都是这样
for {
    want := 从 API server 读想要的样子()
    have := 从 API server 读现在的样子()
    if want != have {
        往想要的方向走一步()   // 走一步就好，下一轮会再比
    }
}
~~~

==它不需要记住自己做到哪了，也不怕漏掉通知==，因为每次都是重新比一遍。下面这个就是在对账，动手破坏它试试：

@demo ops-reconcile

做几个实验：

1. **删一个 Pod**：记录里少了一个，马上补上。
2. **弄崩一个容器**：Pod 还在，只是容器死了，由那台机器上的 kubelet ==就地重启==，不用惊动控制面。
3. **拔掉一台机器的电源**：看看小字和颜色有多久对不上。
4. **先关掉控制面，再重复上面三件事**。

:::key 自愈有两层
**容器死了**，本机的 kubelet 就能处理，几秒钟的事。**机器死了**，要靠控制面发现、等待、再到别处重建，==默认要将近 6 分钟==。面试里说「K8s 会自动恢复」，一定要能说清是哪一层。
:::

## 从 kubectl apply 到容器跑起来

这是最高频的一道题。注意看：==从头到尾，没有谁给谁下过命令==，每个组件都是自己发现有活儿要干。

@demo ops-apply

| 组件 | 在哪 | 干什么 |
|---|---|---|
| **API server** | 控制面 | 唯一的入口，检查身份、权限和内容，读写 etcd |
| **etcd** | 控制面 | 唯一保存状态的地方，用 [Raft](#distributed) 保证多副本一致 |
| **调度器** | 控制面 | 给还没有安排机器的 Pod 挑一台机器 |
| **控制器管理器** | 控制面 | 一个进程里跑着几十个控制器：Deployment、节点、任务…… |
| **kubelet** | 每台机器 | 盯着分给自己的 Pod，启动、探活、上报状态 |
| **kube-proxy** | 每台机器 | 把 [Service 的地址](#ops-k8s-net)翻译成转发规则 |
| **容器运行时** | 每台机器 | [containerd 这类](#ops-container)，真正启动容器 |

:::deep 准入控制：为什么 Pod 里会多出你没写的东西
通过了认证和鉴权，还有一道**准入**，分两拨：先是可以==修改==内容的，比如自动加一个边车容器、补上默认的资源配置；再是只能==检查==的，比如「不许用 latest 标签」「不许用特权容器」。公司的规范，大多就是在这里自动执行的。
:::

## 放到哪台机器：先过滤，再打分

调度器给每个 Pod 做一次选择题。先把==不行的划掉==，再给剩下的打分，分最高的中选。

@demo ops-sched

:::warn 调度器看不见「忙不忙」
它只看每台机器上所有 Pod 的 **requests 加起来是多少**，==不看实际用了多少==。所以会出现两种怪事：机器几乎闲着，却报 {Insufficient cpu}；或者机器已经忙不过来，新的 Pod 还在往上放。根源都是 requests 填得和实际差太远。
:::

想影响它的选择，有这几种办法：

| 办法 | 意思 | 例子 |
|---|---|---|
| **节点亲和** | 我想去有某个标签的机器 | 需要 SSD 的数据库 |
| **污点与容忍** | 机器说：没有许可的别来 | 贵重的 GPU 机器 |
| **Pod 反亲和** | 我不想和某类 Pod 在一起 | 两个副本不要放在同一台 |
| **拓扑分散** | 尽量均匀地分到各个机房 | 防止一个机房停电全没了 |

亲和是「我想去」，污点是「你别来」。==要让 GPU 机器只跑 GPU 任务，两个都要写==：污点挡住别人，亲和保证自己去。

## 该用哪一种

| 种类 | 特点 | 适合 |
|---|---|---|
| **Deployment** | 每个 Pod 都一样，随便换 | 无状态的服务 |
| **StatefulSet** | 有固定的名字和自己的硬盘，按顺序启停 | 数据库、消息队列 |
| **DaemonSet** | 每台机器一个 | 收集日志、监控代理、网络插件 |
| **Job** | 跑完就结束，失败了重试 | 数据迁移、批处理 |
| **CronJob** | 按时间创建 Job | 每晚的报表 |

:::think 为什么最小的单位是 Pod，而不是容器
有些程序就是要贴在一起：业务容器旁边要有一个收日志的、一个代理流量的。放进同一个 Pod，它们==一起调度到同一台机器，共用一个 IP，用 localhost 互相访问，还能共享目录==。实现上，每个 Pod 里先起一个什么都不干的 **pause** 容器，由它占住网络命名空间，别的容器都加入进来；业务容器怎么重启，IP 都不变。
:::

:::case 机器失联，StatefulSet 的 Pod 却一直没有在别处重建
这是故意的。控制面联系不上那台机器，==不知道上面的数据库到底死了没有==。万一只是网络断了，再起一个同名的，两个进程就会同时写一份数据。所以 StatefulSet 宁可停着，也不冒这个险：要等机器恢复、把节点删掉，或者人工确认机器真的关机了，再强制删除。
:::

## 出问题的时候，先看哪里

~~~bash
kubectl get pods -o wide              # 1. 状态是什么，在哪台机器上，重启了几次
kubectl describe pod web-7d4f-x2k     # 2. 拉到最下面看 Events，八成的答案在这里
kubectl logs web-7d4f-x2k --previous  # 3. 重启过的，要看上一次的日志
kubectl get events --sort-by=.lastTimestamp
~~~

来做几道真实的题，先看输出，猜病根：

@demo ops-pod-cases

:::tip 按状态找方向
**Pending**：还没安排上机器，或者硬盘没准备好。**ImagePull 开头**：和仓库有关。**CrashLoop**：程序自己起来就退了，看日志。**Running 但是 0/1**：进程活着，就绪检查没过。**Terminating 很久**：机器失联，或者有 finalizer 没处理完。
:::
`,
    myths: [
      { s: '调度器会优先把 Pod 放到当前 CPU 使用率最低的机器上。', v: false, w: '它只看 ==requests 的总和==，看不见实际用量。使用率 90% 的机器，只要 requests 没订满，一样会被选中。' },
      { s: '控制面全部宕机，正在运行的服务会立刻中断。', v: false, w: '不会。容器由各台机器上的 kubelet 管着，转发规则也早就写好了，==照常服务==。但是不能发布、不能扩容，机器坏了也没人补。' },
      { s: 'kubectl apply 显示 configured，说明新版本已经跑起来了。', v: false, w: '只说明==写进了 etcd==。镜像拉不下来、启动就崩，它都不知道。流水线里要接着跑 {kubectl rollout status}，等它真正完成。' },
      { s: '同一个 Pod 里的两个容器，可以用 localhost 互相访问。', v: true, w: '它们共用一个网络命名空间，IP 和端口都是一份。也因此==两个容器不能监听同一个端口==。' },
    ],
    qa: [
      { lv: 3, q: '从敲下 kubectl apply 到 Pod 跑起来，中间发生了什么？', a: '1. kubectl 把 YAML 发给 **API server**\n2. API server 依次做认证、鉴权、准入，通过后写进 **etcd**，返回成功\n3. **Deployment 控制器**监听到新的 Deployment，创建 ReplicaSet\n4. **ReplicaSet 控制器**发现一个 Pod 都没有，创建出相应数量的 Pod 记录\n5. **调度器**发现有 Pod 还没分配机器，过滤、打分，把机器名写上去\n6. 那台机器的 **kubelet** 发现有自己的 Pod，拉镜像、配网络、启动容器\n7. 就绪检查通过后，Pod 的 IP 被加入 EndpointSlice，开始接流量\n\n==每一步都是监听加对账，没有人直接命令别人==。', f: [
        { q: '为什么不让调度器直接通知 kubelet 启动？', a: '那样两边就绑死了：调度器要知道每台机器怎么联系，对方暂时不在线还得自己重试。现在它只要写一条记录，kubelet 什么时候恢复，什么时候自己来看。==任何一个组件重启，都不会丢任务==。' },
        { q: '监听断了，中间错过几个事件怎么办？', a: '不怕。重新连上时先把全部对象列一遍，再从那个版本接着监听。控制器比较的是==现在的状态==，不是事件本身，所以漏掉的变化，下一轮对账照样能看到。这叫水平触发，和只认事件的边沿触发相对。' },
      ] },
      { lv: 3, q: 'Kubernetes 有哪些组件，各自干什么？', a: '**控制面**：\n- API server：唯一入口，负责认证、鉴权、准入，只有它读写 etcd\n- etcd：保存所有状态\n- 调度器：给 Pod 挑机器\n- 控制器管理器：各种对账的循环\n\n**每台机器**：\n- kubelet：管这台机器上的 Pod\n- kube-proxy：实现 Service 的转发\n- 容器运行时：真正启动容器', f: [
        { q: '为什么只有 API server 能访问 etcd？', a: '所有的检查都集中在一处：身份、权限、格式、审计。如果谁都能直接写 etcd，==这些检查就形同虚设==。还有个好处：监听的压力由 API server 的缓存来扛，etcd 不用面对成千上万个客户端。' },
        { q: 'etcd 挂了会怎样？', a: '写不进去，也就不能发布、不能调度，等同于控制面停摆。已经在跑的 Pod 不受影响。etcd 用多数派投票，3 个节点能坏 1 个，5 个能坏 2 个，==所以要用奇数个==，而且要定期备份：它丢了，整个集群的配置就没了。' },
      ] },
      { lv: 3, q: 'Pod 一直是 Pending 或者 CrashLoopBackOff，怎么排查？', a: '先 {kubectl describe pod}，看最下面的事件。\n\n**Pending**，还没分到机器：\n- {Insufficient cpu / memory}：requests 订满了，加机器或者调小\n- {untolerated taint}、{node affinity}：没有机器符合条件\n- {unbound PersistentVolumeClaims}：硬盘没准备好\n\n**CrashLoopBackOff**，启动了又退出：\n- 看 {kubectl logs --previous}\n- 看退出码：1 多半是配置或代码问题，137 是被杀，127 是找不到命令', f: [
        { q: 'CrashLoopBackOff 是一种错误吗？', a: '不是错误本身，是==kubelet 在歇着==。容器反复崩溃，重启的间隔会越拉越长：10 秒、20 秒、40 秒……最多 5 分钟。正常跑满 10 分钟，计时才清零。真正的原因在上一次的日志里。' },
        { q: '日志是空的，容器一启动就退出，怎么查？', a: '多半是命令本身没跑起来：看退出码是不是 126、127；或者架构不对，报 {exec format error}。可以用 {kubectl debug} 复制一个 Pod，把启动命令换成 {sleep}，再进去手工执行一遍。' },
      ] },
      { lv: 2, q: '一台机器突然断电，上面的服务多久能恢复？怎么更快？', a: '默认将近 6 分钟：kubelet 每 10 秒续一次租约，==50 秒没消息，节点被标记为 Unknown；再等 5 分钟==，才在别处重建 Pod。\n\n不过流量恢复得更早：节点一失联，上面的 Pod 就被标为未就绪，从 Service 里摘掉，所以真正受影响的是那前 50 秒左右。\n\n想更快：\n- 给 Pod 设置更短的 {tolerationSeconds}\n- 更重要的是==平时就多跑几个副本，分散在不同机器上==', f: [
        { q: '为什么默认要等 5 分钟这么久？', a: '怕误判。网络抖动、机器短暂卡顿都很常见，如果一失联就全部重建，几十台机器同时抖一下，就会引发一场大规模的迁移，==把剩下的机器也压垮==。等一等再动手，稳当得多。' },
        { q: '挪走的 Pod，数据怎么办？', a: '本地磁盘上的数据就丢了，所以要保留的数据要放在独立的云盘上。云盘还得先从旧机器上卸下来，才能挂到新机器；旧机器没有确认关机时，卸载也要==再等几分钟==。这也是有状态服务恢复更慢的原因。' },
      ] },
      { lv: 2, q: '声明式和命令式有什么区别？', a: '命令式说的是**步骤**：启动 3 个容器。声明式说的是**结果**：应该有 3 个。\n\n声明式的好处：\n- **可以重复执行**：跑十遍，还是 3 个\n- **能自己纠偏**：少了会补，多了会删\n- **能放进 Git**：文件就是现状，谁改的、为什么改，都有记录\n\n这也是 [GitOps](#ops-iac) 的基础。', f: [
        { q: '有人直接用 kubectl edit 改了线上，和文件不一致了怎么办？', a: '这叫漂移。下次 {apply} 时，文件里写了的字段会被改回来；==文件里没写的字段，改动会留下==。想杜绝，就用 GitOps 工具不停地比对，发现不同就改回去或者报警。' },
      ] },
      { lv: 2, q: 'Deployment 和 StatefulSet 有什么区别？数据库该不该放进 K8s？', a: '| | Deployment | StatefulSet |\n|---|---|---|\n| 名字 | 随机后缀 | 固定：db-0、db-1 |\n| 硬盘 | 通常没有自己的 | 每个副本一块，重建后还是它 |\n| 启停顺序 | 不分先后 | 默认按编号一个个来 |\n| 机器失联时 | 在别处重建 | ==默认不重建，怕出现两个一样的== |\n\n数据库能放，但要有成熟的 Operator 来管主从切换、备份和升级。没有专门的人，用云厂商托管的更省心。', f: [
        { q: 'Operator 是什么？', a: '一个懂得某种软件怎么运维的控制器。它定义一种新的资源，比如 {PostgresCluster}，你说要 3 个副本、每天备份，它就负责建主从、做切换、跑备份。==本质上还是那个对账循环，只是对的账更专业==。' },
      ] },
      { lv: 1, q: '两个人同时改同一个对象，会不会互相覆盖？', a: '不会悄悄覆盖。每个对象都有一个 {resourceVersion}，提交更新时要带上读到的版本；==已经被别人改过，API server 就返回 409==，你重新读一遍再改。这就是[乐观锁](#mysql-tx)，适合冲突少的场景，不需要锁住对象。', f: [
        { q: '调度器和控制器都有多个副本，会不会重复干活？', a: '它们用租约选出一个主，只有主在干活，其余的待命；主没有按时续约，别的就接上。就算有短暂的重叠，也有上面的版本检查兜底。API server 不一样，它没有状态，==几个副本同时工作==。' },
      ] },
      { lv: 1, q: '为什么最小的调度单位是 Pod，而不是容器？', a: '因为有的程序必须待在一起：业务容器加上日志收集、流量代理。Pod 保证它们==在同一台机器上，共用网络，可以共享目录，一起生一起死==。如果以容器为单位，调度器就要处理一堆「这两个必须在一起」的关系，放到一半发现资源不够，还得全部退回。', f: [
        { q: '边车容器和普通容器有什么不同？', a: '现在边车写在 {initContainers} 里，并设置 {restartPolicy: Always}：它会==在业务容器之前启动、在它之后退出==。以前写成普通容器，会遇到代理还没起来业务就开始发请求，或者 Job 做完了边车不退出、任务永远不结束的问题。' },
      ] },
    ],
    refs: [
      ['Kubernetes 文档：组件', 'https://kubernetes.io/docs/concepts/overview/components/'],
      ['Kubernetes 文档：控制器与对账循环', 'https://kubernetes.io/docs/concepts/architecture/controller/'],
      ['Kubernetes 文档：API 访问控制的三道关', 'https://kubernetes.io/docs/concepts/security/controlling-access/'],
      ['Kubernetes 文档：节点、心跳与驱逐', 'https://kubernetes.io/docs/concepts/architecture/nodes/'],
      ['Kubernetes 文档：调度器', 'https://kubernetes.io/docs/concepts/scheduling-eviction/kube-scheduler/'],
      ['Kubernetes 文档：污点与容忍', 'https://kubernetes.io/docs/concepts/scheduling-eviction/taint-and-toleration/'],
      ['Kubernetes 源码：LeastAllocated 打分', 'https://github.com/kubernetes/kubernetes/blob/master/pkg/scheduler/framework/plugins/noderesources/least_allocated.go'],
      ['Kubernetes 文档：Pod 的生命周期', 'https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/'],
      ['Kubernetes 文档：强制删除 StatefulSet 的 Pod', 'https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/'],
      ['Kubernetes 文档：运行 etcd', 'https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/'],
    ],
  });

  /* ---------- 对账 ---------- */
  CS.demo('ops-reconcile', {
    type: 'sim', title: '说好 6 个，就一直凑够 6 个', size: [980, 392], minW: 720,
    stats: [{ key: 'w', label: '想要' }, { key: 'r', label: '记录里有', tone: 'purple' }, { key: 'g', label: '真正在干活', tone: 'green' }, { key: 't', label: '断电多久了', tone: 'red' }],
    controls: [{ type: 'range', key: 'n', label: '想要几个', min: 1, max: 12, value: 6, fmt: x => x + ' 个' }, { type: 'seg', key: 'tol', label: '失联后再等', value: '300', choices: [['30', '30 秒'], ['300', '5 分钟（默认）']] }, { type: 'toggle', key: 'cp', label: '控制面在工作', value: true },
      { type: 'button', label: '删一个 Pod', act: (s, v, api) => { if (!v.cp) return api.log('{kubectl delete} 报错：==连不上 API server==。控制面不在，什么命令都下不了。'); const p = s.d.pods.find(p => !p.del && p.st === 'run' && s.d.nodes[p.node].up); if (!p) return; p.del = true; p.t = 0; s.d.dirty = 1; api.log('记录里少了一个。控制器发现「想要」和「现在」不一样，==马上补一个新的==，名字和 IP 都是新的。'); } },
      { type: 'button', label: '弄崩一个容器', act: (s, v, api) => { const p = s.d.pods.find(p => !p.del && p.st === 'run' && s.d.nodes[p.node].up); if (!p) return; p.st = 'crash'; p.t = 0; p.re++; api.log('Pod 没有变，==还是那个名字，还在那台机器==。kubelet 发现容器退出了，就地重启它。' + (v.cp ? '控制面几乎没参与。' : '控制面不在，也照样能重启。')); } },
      { type: 'button', label: '拔掉一台机器的电源', tone: 'red', act: (s, v, api) => { const up = s.d.nodes.filter(n => n.up); if (up.length < 2) return api.log('只剩一台了，先把别的插回去。'); const c = up.map(n => [s.d.pods.filter(p => p.node === n.i && !p.del).length, n]).sort((a, b) => b[0] - a[0])[0][1]; c.up = false; c.t = 0; s.d.dirty = 1; api.log(v.cp ? '机器断电了。注意小字：==控制面还以为它们好好的==，因为它只能靠「很久没收到消息」来判断。' : '机器断电了，可是控制面也不在，==没有人会发现，也没有人来补==。'); } },
      { type: 'button', label: '全部插回去', tone: 'green', act: (s, v, api) => { if (s.d.nodes.every(n => n.up)) return; s.d.nodes.forEach(n => { if (!n.up) { n.up = true; n.un = false; s.d.pods.forEach(p => { if (p.node === n.i && !p.del) { p.st = 'start'; p.t = 0; } if (p.node === n.i && p.del) p.t = 20; }); } }); s.d.dirty = 1; api.log('机器回来了，kubelet 重新上报。==该删的删掉，还算数的重新启动==，不需要人去清理。'); } }],
    init(s, v, api) {
      api.log('现在是 6 个。删一个、弄崩一个，或者拔掉一台机器的电源，看看各由谁来补。');
      s.d = { pods: [], nodes: [], id: 0, acc: 0, dirty: 1 };
      s.n.cp = s.box(490, 40, 460, 44, { label: '', tone: 'purple', size: 16 }); for (let i = 0; i < 4; i++) { const x = 20 + i * 238, p = s.panel(x, 88, 226, 236, ''); s.d.nodes.push({ i, up: true, un: false, t: 0, p, x, h: s.text(x + 14, 112, '机器 ' + (i + 1), { size: 14.5, weight: 700, anchor: 'start' }), m: s.text(x + 212, 112, 'Ready', { size: 13, mono: true, anchor: 'end' }) }); }
      s.n.pend = s.text(490, 362, '', { size: 15, weight: 700 }); for (let i = 0; i < 6; i++) this.add(s, true);
    },
    pick(s) { const c = s.d.nodes.filter(n => !n.un).map(n => [s.d.pods.filter(p => p.node === n.i).length, n.i]).filter(a => a[0] < 6).sort((a, b) => a[0] - b[0] || a[1] - b[1]); return c.length ? c[0][1] : -1; },
    add(s, on) { const p = { id: ++s.d.id, node: this.pick(s), st: on ? 'run' : 'start', t: 0, re: 0, del: false }; s.d.pods.push(p); s.d.dirty = 1; return p; },
    change(k, s, v, api) { if (k === 'cp') api.log(v.cp ? '控制面回来了：重新读一遍全部状态，==差多少补多少，不需要知道中间发生过什么==。' : '控制面停了。看，正在跑的一个都没受影响。现在再试试那几个按钮。'); if (k === 'n') s.d.dirty = 1; if (k === 'tol') api.log('Pod 上的 {tolerationSeconds} 决定失联之后还要等多久。调短了恢复快，==但是网络抖一下就可能引起大搬家==。'); },
    tick(s, dt, v, api) {
      const d = s.d, x = dt * 20; d.acc += x;
      d.nodes.forEach(n => { if (n.up) return; n.t += x; if (v.cp && !n.un && n.t >= 50) { n.un = true; d.dirty = 1; api.log('**50 秒**没有收到心跳，标记为 Unknown，这些 Pod 变成未就绪，==不再给它们流量==。但是记录里还算数，所以不会补新的。'); } if (v.cp && n.un && n.t >= 50 + +v.tol && d.pods.some(p => p.node === n.i && !p.del)) { d.pods.forEach(p => { if (p.node === n.i) { p.del = true; p.t = 0; } }); d.dirty = 1; api.log('等够了，把它们标记为删除。这一刻记录里才真的少了，==控制器立刻在别处补齐==。旧的停在 Terminating，因为没有人能确认它们真的死了。'); } });
      d.pods.forEach(p => { p.t += x; const up = p.node >= 0 && d.nodes[p.node].up; if (p.node < 0 && v.cp && !p.del) { const k = this.pick(s); if (k >= 0) { p.node = k; p.t = 0; d.dirty = 1; } } else if (up && p.st === 'start' && p.t > 14) { p.st = 'run'; d.dirty = 1; } else if (up && p.st === 'crash' && p.t > 10) { p.st = 'start'; p.t = 6; d.dirty = 1; } });
      const gone = d.pods.filter(p => p.del && (p.node < 0 || (d.nodes[p.node].up && p.t > 12))); if (gone.length) { gone.forEach(p => { if (p.b) p.b.remove(); }); d.pods = d.pods.filter(p => !gone.includes(p)); d.dirty = 1; }
      const act = d.pods.filter(p => !p.del); if (d.acc > 4) { d.acc = 0; if (v.cp) { if (act.length < v.n) for (let i = act.length; i < v.n; i++) this.add(s); else if (act.length > v.n) act.slice().sort((a, b) => (a.node < 0 ? 0 : 1) - (b.node < 0 ? 0 : 1) || (a.st === 'run' ? 1 : 0) - (b.st === 'run' ? 1 : 0) || b.id - a.id).slice(0, act.length - v.n).forEach(p => { p.del = true; p.t = 0; d.dirty = 1; }); } }
      const rec = d.pods.filter(p => !p.del).length, real = d.pods.filter(p => !p.del && p.st === 'run' && p.node >= 0 && d.nodes[p.node].up).length, dead = Math.max(0, ...d.nodes.filter(n => !n.up).map(n => n.t)), m = v.cp ? (rec === v.n ? '控制器：想要 ' + v.n + '，记录里有 ' + rec + '，不用动' : '控制器：想要 ' + v.n + '，记录里有 ' + rec + '，' + (rec < v.n ? '补 ' + (v.n - rec) + ' 个' : '删 ' + (rec - v.n) + ' 个')) : '控制面停了，没有人在对账'; if (m !== d.m) { d.m = m; s.n.cp.label(m).tone(v.cp ? 'purple' : 'gray'); }
      api.stat('w', v.n); api.stat('r', rec); api.stat('g', real, real < v.n ? 'red' : 'green'); api.stat('t', dead ? Math.floor(dead / 60) + ' 分 ' + Math.floor(dead % 60) + ' 秒' : '–'); this.draw(s, v);
    },
    draw(s, v) {
      const d = s.d, slot = {}; d.nodes.forEach(n => { const t = n.un ? 'NotReady' : 'Ready'; if (n.o !== t + n.up) { n.o = t + n.up; n.m.label(t).tone(n.un ? 'red' : 'green'); n.h.label('机器 ' + (n.i + 1) + (n.up ? '' : '：断电')).tone(n.up ? '' : 'red'); } });
      d.pods.forEach(p => { if (p.node < 0) { if (p.b) { p.b.remove(); p.b = null; } return; } const n = d.nodes[p.node], k = slot[p.node] = (slot[p.node] || 0) + 1, X = n.x + 60 + ((k - 1) % 2) * 106, Y = 154 + Math.floor((k - 1) / 2) * 60, tone = !n.up ? 'red' : p.del ? 'gray' : p.st === 'run' ? 'green' : p.st === 'crash' ? 'red' : 'yellow', sub = p.del ? 'Terminating' : n.un ? 'NotReady' : p.st === 'start' ? '启动中' : p.st === 'crash' ? '崩溃' : 'Running' + (p.re ? ' ↻' + p.re : ''); if (!p.b) { p.b = s.box(X, Y, 98, 50, { label: 'web-' + p.id, sub, tone, size: 14, subSize: 12, r: 6 }); if (!s.instant) p.b.pop(240); p.o = tone + sub; } const e = Math.min(1, 0.25); p.b.set({ x: p.b.x + (X - p.b.x) * e, y: p.b.y + (Y - p.b.y) * e }); if (p.o !== tone + sub) { p.o = tone + sub; p.b.tone(tone).sub(sub); } });
      const w = d.pods.filter(p => p.node < 0 && !p.del).length, t = w ? 'Pending：' + w + ' 个，没有机器放得下' : '颜色是真实情况，小字是控制面的记录。画面里 1 秒是 20 秒'; if (t !== d.pt) { d.pt = t; s.n.pend.label(t).tone(w ? 'red' : ''); }
    },
  });

  /* ---------- apply ---------- */
  CS.demo('ops-apply', {
    title: '一张 YAML 变成三个在跑的容器', size: [980, 500], minW: 760,
    options: [{ key: 'k', label: '情况', choices: [['ok', '一切顺利'], ['deny', '被拦下来']] }],
    setup(s, o) {
      s.n.u = s.host(66, 84, 'laptop', { label: 'kubectl' }); s.n.api = s.box(320, 84, 176, 72, { label: 'API server', sub: '唯一的入口', tone: 'purple', size: 17, subMono: false }); s.n.db = s.host(320, 208, 'db', { label: 'etcd', tone: 'purple' }); s.link(s.n.u, s.n.api); s.link(s.n.api, s.n.db); s.d.g = ['认证', '鉴权', '准入'].map((t, i) => s.chip(152 + i * 0, 128 + i * 28, t, { tone: 'gray', size: 13.5, w: 66 }));
      s.panel(520, 18, 440, 150, '控制面里的循环：都在监听 API server'); s.n.dc = s.box(632, 74, 200, 40, { label: 'Deployment 控制器', size: 14.5 }); s.n.rc = s.box(848, 74, 200, 40, { label: 'ReplicaSet 控制器', size: 14.5 }); s.n.sc = s.box(632, 128, 200, 40, { label: '调度器', size: 14.5 }); s.n.ec = s.box(848, 128, 200, 40, { label: 'EndpointSlice 控制器', size: 14.5 }); s.path('M410 84H516', { tone: 'gray', lw: 2 });
      s.d.nd = [0, 1, 2].map(i => { s.panel(520 + i * 149, 188, 142, 130, '机器 ' + (i + 1)); return s.box(591 + i * 149, 232, 112, 30, { label: 'kubelet', size: 14, tone: 'gray' }); }); s.path('M390 122C450 170 470 210 516 232', { tone: 'gray', lw: 2 });
      s.d.t = s.table(20, 338, { title: 'etcd 里的记录', cols: [{ w: 250, t: '对象' }, { w: 330, t: '想要的样子', mono: false }, { w: 360, t: '现在', mono: false }], min: 3, rh: 33, size: 14.5 }); s.say = (a, b, t) => s.fly(a, b, { label: t, tone: 'blue', ms: 640 });
    },
    steps: o => {
      const put = (s, k, t) => { s.d.g[k].tone(t); };
      if (o.k === 'deny') return [
        { t: '第一关：你是谁', d: '证书、令牌、公司的登录系统，都可以用来证明身份。认不出来，返回 **401**。', async run(s) { await s.say(s.n.u, s.n.api, '令牌已过期'); put(s, 0, 'red'); await s.fly(s.n.api, s.n.u, { label: '401', tone: 'red', ms: 600 }); } },
        { t: '第二关：你能不能做这件事', d: '知道你是谁了，再查 [RBAC 规则](#ops-security)：这个人能不能在==这个命名空间==里==创建==**这种资源**？不行，返回 **403**。', async run(s) { put(s, 0, 'green'); await s.say(s.n.u, s.n.api, '在 prod 建 Deployment'); put(s, 1, 'red'); await s.fly(s.n.api, s.n.u, { label: '403：只能读', tone: 'red', ms: 600 }); } },
        { t: '第三关：内容合不合规矩', d: '先给能改内容的看，补上默认值；再给只检查的看。公司规定==不许用 latest 标签==，这里就拦下来了。', async run(s) { put(s, 1, 'green'); await s.say(s.n.u, s.n.api, 'image: app:latest'); put(s, 2, 'red'); await s.fly(s.n.api, s.n.u, { label: '拒绝：要写摘要', tone: 'red', ms: 700 }); } },
        { t: '三关没过，etcd 里什么都没有', d: '==要么完整通过，要么完全没发生==，不会留下一半。这也是集中从一个入口进的好处：规矩只要写在一处。', async run(s) { if (!s.instant) await s.n.db.pulse(1); } }];
      return [
        { t: 'kubectl 发来「想要的样子」', d: '它就是一个 HTTP 请求。API server 依次问三件事：==你是谁，你能不能做，内容合不合规矩==。', async run(s) { await s.say(s.n.u, s.n.api, 'Deployment：要 3 个'); for (const c of s.d.g) { c.tone('green'); if (!s.instant) await c.pulse(1); } } },
        { t: '写进 etcd，然后就返回了', d: '你看到 {deployment.apps/web configured}，==这时候一个容器都没有==。只是多了一条记录。', async run(s) { await s.say(s.n.api, s.n.db, '保存'); s.d.r1 = s.d.t.add(['Deployment web', '3 个，镜像 app@sha256:3f9c…', '0 个'], { tone: 'yellow' }); await s.fly(s.n.api, s.n.u, { label: 'configured', tone: 'green', ms: 600 }); } },
        { t: 'Deployment 控制器：有新的，该建 ReplicaSet 了', d: '它一直在监听 Deployment。每个版本对应一个 ReplicaSet，==回滚就是把旧的那个重新调大==。', async run(s) { await s.say(s.n.api, s.n.dc, '有变化'); s.n.dc.tone('blue'); await s.say(s.n.dc, s.n.api, '建一个 ReplicaSet'); s.n.dc.tone(''); s.d.r2 = s.d.t.add(['ReplicaSet web-7d4f', '3 个 Pod', '0 个'], { tone: 'yellow' }); } },
        { t: 'ReplicaSet 控制器：要 3 个，现在 0 个', d: '于是创建 3 条 Pod 记录。注意，==它们还没有分配到机器==，也没有任何容器。', async run(s) { await s.say(s.n.api, s.n.rc, '有变化'); s.n.rc.tone('blue'); await s.say(s.n.rc, s.n.api, '建 3 个 Pod'); s.n.rc.tone(''); s.d.r3 = s.d.t.add(['Pod ×3', '在跑', 'Pending，没有分配机器'], { tone: 'yellow' }); s.d.r2.put(2, '有 3 个，0 个就绪'); } },
        { t: '调度器：这 3 个还没有着落', d: '它专门找没有分配机器的 Pod，过滤、打分，然后==只是在记录上写一个机器名==。它不会去启动任何东西。', async run(s) { await s.say(s.n.api, s.n.sc, '有新 Pod'); s.n.sc.tone('blue'); await s.say(s.n.sc, s.n.api, '分别去机器 1、2、3'); s.n.sc.tone(''); s.d.r3.put(2, '分别分配到机器 1、2、3'); } },
        { t: 'kubelet：有一个写着我的名字', d: '每台机器的 kubelet 只关心分给自己的 Pod。拉镜像、配网络、启动容器，再把状态报回去。', async run(s) { await Promise.all(s.d.nd.map((n, i) => s.fly(s.n.api, n, { label: i === 1 ? '有你的' : '', tone: 'blue', ms: 720 }))); s.d.pc = s.d.nd.map((n, i) => s.box(591 + i * 149, 284, 112, 40, { label: 'web-' + 'abc'[i], tone: 'yellow', size: 14.5 })); s.d.nd.forEach(n => n.tone('blue')); if (!s.instant) await Promise.all(s.d.pc.map(p => p.pop())); s.d.r3.put(2, '在跑，还没就绪'); } },
        { t: '就绪了，才开始接流量', d: '就绪检查通过，EndpointSlice 控制器把 3 个 IP 写进去，每台机器的 kube-proxy 看到后更新转发规则。==到这里用户才真正访问得到==。', async run(s) { s.d.pc.forEach(p => p.tone('green')); await s.say(s.d.nd[1], s.n.api, '就绪了'); await s.say(s.n.api, s.n.ec, '有变化'); s.n.ec.tone('blue'); await s.say(s.n.ec, s.n.api, '3 个 IP'); s.n.ec.tone(''); s.d.nd.forEach(n => n.tone('')); s.d.r3.put(2, '3 个都就绪，IP 已加入 Service'); s.d.r2.put(2, '3 个都就绪'); s.d.r1.put(2, '3 个都就绪'); [s.d.r1, s.d.r2, s.d.r3].forEach(r => r.tone('green')); } }];
    },
  });

  /* ---------- 调度 ---------- */
  const NODES = [['机器 1', 8, 32, 6.5, 20, 'hdd', 0, 12], ['机器 2', 8, 32, 3, 12, 'ssd', 0, 88], ['机器 3', 16, 64, 7, 40, 'ssd', 0, 35], ['机器 4', 32, 128, 2, 10, 'ssd', 1, 5], ['机器 5', 8, 32, 2, 29, 'hdd', 0, 20]].map(([n, c, m, uc, um, disk, gpu, use]) => ({ n, c, m, uc, um, disk, gpu, use }));
  const sched = (cpu, mem, ssd, tol, most) => {
    const R = NODES.map(n => { const why = []; if (n.gpu && !tol) why.push('node(s) had untolerated taint(s)'); else if (ssd && n.disk !== 'ssd') why.push("node(s) didn't match Pod's node affinity/selector"); else { if (n.uc + cpu > n.c) why.push('Insufficient cpu'); if (n.um + mem > n.m) why.push('Insufficient memory'); } const f = (u, c) => Math.floor((most ? u : c - u) * 100 / c); return { n, why, score: why.length ? -1 : Math.floor((f(n.uc + cpu, n.c) + f(n.um + mem, n.m)) / 2) }; }), best = Math.max(...R.map(r => r.score)), cnt = {}; R.forEach(r => r.why.forEach(w => { cnt[w] = (cnt[w] || 0) + 1; }));
    return { R, win: best < 0 ? -1 : R.findIndex(r => r.score === best), msg: best < 0 ? '0/5 nodes are available: ' + Object.keys(cnt).map(k => cnt[k] + ' ' + k).sort().join(', ') + '.' : '' };
  };
  CS.demo('ops-sched', {
    type: 'widget', model: sched, title: '你来当调度器：先划掉，再打分',
    intro: '每条横条：灰色是已经被订走的，黄色是这个 Pod 要订的。只演示资源这一项打分；真实的调度器还会看分散程度、镜像是否已在本机等。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), list = el('div', { style: { display: 'grid', gap: '8px', margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }), zh = { 'node(s) had untolerated taint(s)': '有 GPU 污点，没有许可', "node(s) didn't match Pod's node affinity/selector": '没有 SSD', 'Insufficient cpu': 'CPU 订满了', 'Insufficient memory': '内存订满了' };
      const meter = (t, u, a, c, un) => { const over = u + a > c; return el('div', { style: { flex: '1 1 150px', minWidth: '140px' } }, el('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: 'var(--ink2)', marginBottom: '3px' } }, el('span', t), el('span', { style: { fontFamily: 'var(--mono)', color: over ? 'var(--bad)' : '' } }, (u + a) + ' / ' + c + un)), el('div', { style: { display: 'flex', height: '14px', borderRadius: '4px', overflow: 'hidden', background: 'var(--bg3)' } }, el('i', { style: { width: Math.min(100, u / c * 100) + '%', background: 'var(--ink3)' } }), el('i.t-' + (over ? 'red' : 'yellow'), { style: { width: Math.min(100 - Math.min(100, u / c * 100), a / c * 100) + '%', background: 'var(--e)' } }))); };
      const draw = () => {
        const D = sched(v.c, v.m, v.ssd, v.tol, v.p === 'most'); list.textContent = '';
        D.R.forEach((r, i) => { const w = i === D.win, bad = r.why.length; list.append(el('div' + (w ? '.t-green' : ''), { style: { display: 'flex', flexWrap: 'wrap', gap: '6px 14px', alignItems: 'center', padding: '10px 12px', borderRadius: '8px', border: '1.5px solid ' + (w ? 'var(--e)' : 'var(--rule)'), background: w ? 'var(--f)' : 'var(--panel)', opacity: bad ? 0.62 : 1 } }, el('div', { style: { flex: '0 0 118px' } }, el('b', r.n.n), el('div', { style: { fontSize: '13px', color: 'var(--ink2)' } }, (r.n.disk === 'ssd' ? 'SSD' : '机械盘') + (r.n.gpu ? '，GPU' : ''))), meter('CPU', r.n.uc, v.c, r.n.c, ' 核'), meter('内存', r.n.um, v.m, r.n.m, ' GB'), el('div', { style: { flex: '0 0 96px', fontSize: '13px', color: 'var(--ink2)' } }, '实际 CPU ' + r.n.use + '%'), el('div', { style: { flex: '1 1 130px', textAlign: 'right', fontWeight: 700, color: bad ? 'var(--bad)' : w ? 'var(--x)' : 'var(--ink)' } }, bad ? '✕ ' + r.why.map(x => zh[x]).join('，') : r.score + ' 分' + (w ? '，选它' : '')))); });
        const W = D.R[D.win]; msg.innerHTML = CS.inline(D.win < 0 ? 'Pod 停在 **Pending**，事件里写着：{' + D.msg + '} ==这行字就是每台机器被划掉的原因==，排障时先找它。' : '选中' + W.n.n + '，' + W.score + ' 分。' + (W.n.use > 80 ? '可是它的 CPU 实际已经用到 ' + W.n.use + '% 了！==调度器不知道，它只看订了多少==。' : v.p === 'most' ? '「装满」策略喜欢已经订得多的机器，这样能空出整台机器来关掉，==省钱==，在离线任务里常用。' : '「分散」是默认策略，喜欢剩得多的机器，==给突发流量留出余地==。') + (v.tol && !W.n.gpu ? '有了许可，不代表一定会去 GPU 机器。' : v.tol && W.n.gpu ? '有了许可，普通的 Pod 也占了 GPU 机器，==所以许可不要随便发==。' : ''));
      };
      controls(bar, [{ type: 'range', key: 'c', label: '这个 Pod 要订 CPU', min: 0.5, max: 12, step: 0.5, value: 2, fmt: x => x + ' 核' }, { type: 'range', key: 'm', label: '要订内存', min: 1, max: 32, value: 4, fmt: x => x + ' GB' }, { type: 'toggle', key: 'ssd', label: '必须有 SSD', value: false }, { type: 'toggle', key: 'tol', label: '有 GPU 机器的许可', value: false }, { type: 'seg', key: 'p', label: '打分偏好', value: 'least', choices: [['least', '分散（默认）'], ['most', '装满']] }], v, draw); root.append(bar, list, msg); draw();
    },
  });

  /* ---------- 猜病根 ---------- */
  const PC = [
    ['web-7d4f-x2k   0/1   Pending             0             6m\n\nEvents:\n  0/3 nodes are available: 3 Insufficient cpu.', ['三台机器的 CPU 都跑满了', '三台机器的 CPU 都被订满了', '程序启动太慢', '镜像还在下载'], 1, '调度器只看 requests 的总和。去看监控，==很可能三台机器都闲着==，只是大家的 requests 填得太大。', '{kubectl describe node} 看 Allocated resources；把虚高的 requests 调下来，或者加机器。'],
    ['web-7d4f-x2k   0/1   ImagePullBackOff    0             2m\n\nEvents:\n  Failed to pull image "registry.example.com/web:v43": manifest unknown', ['仓库的密码错了', '机器的硬盘满了', '仓库里没有这个标签', '镜像的架构不对'], 2, '{manifest unknown} 是仓库说：==登录没问题，但没有这个东西==。多半是标签拼错了，或者流水线还没推上去就开始部署。密码错会写 {unauthorized}。', '核对标签；让流水线先确认推送成功，再用摘要去部署。'],
    ['web-7d4f-x2k   0/1   CrashLoopBackOff    7 (2m ago)    14m\n\n$ kubectl logs web-7d4f-x2k --previous\nError: environment variable DB_HOST is not set', ['程序一启动就自己退出了', '机器的内存不够', '存活检查太严格', '网络不通'], 0, '日志已经说清楚了：==少配了一个环境变量==，程序检查完就退出了。BackOff 只表示现在正歇着，等下一次重启。', '补上配置。注意要加 {--previous}：不加的话，看到的是刚启动、还没来得及写日志的那个。'],
    ['web-7d4f-x2k   0/1   CrashLoopBackOff    5 (30s ago)   9m\n\n$ kubectl describe pod web-7d4f-x2k\n    Last State:   Terminated\n      Reason:     OOMKilled\n      Exit Code:  137\n    Limits:       memory: 512Mi', ['整台机器的内存用光了', '超过了自己的 512 MB 上限', '有人执行了 kubectl delete', '存活检查没通过'], 1, '{OOMKilled} 加上 137：==它自己超过了上限，被内核杀掉==。整台机器还有多少内存都没关系。', '先看是真的需要这么多，还是在泄漏；Java 要记得堆外内存也算在里面。'],
    ['web-7d4f-x2k   0/1   Running             0             5m\n\nEvents:\n  Readiness probe failed: HTTP probe failed with statuscode: 503', ['Kubernetes 会不断重启它', '进程在跑，但是不会给它流量', '进程已经死了', 'Service 配错了端口'], 1, '就绪检查没过，==只是不给流量，不会重启==。0/1 的意思是：1 个容器，0 个就绪。', '看程序为什么返回 503：缓存没加载完，还是连不上依赖？启动慢的，要用 startupProbe。'],
    ['web-7d4f-x2k   1/1   Running             42 (80s ago)  3h\n\nEvents:\n  Liveness probe failed: Get "http://10.244.1.7:8080/health": context deadline exceeded\n  Container web failed liveness probe, will be restarted', ['存活检查超时，被反复重启', '内存泄漏', '机器坏了', '镜像更新了'], 0, '3 个小时重启了 42 次。检查默认==1 秒没回应就算失败，连续 3 次就重启==。如果 /health 里还去查数据库，数据库一慢，所有副本会一起被重启，雪上加霜。', '存活检查只看进程自己有没有卡死，不要查依赖；适当放宽超时。'],
    ['web-7d4f-x2k   0/1   CreateContainerConfigError   0    1m\n\nEvents:\n  Error: configmap "web-config" not found', ['镜像里少了文件', '权限不够', '引用的 ConfigMap 在这个命名空间里不存在', 'etcd 出了问题'], 2, 'Pod 只能引用==同一个命名空间==里的 ConfigMap 和 Secret。常见的是换了环境忘了建，或者建到了 default 里。', '{kubectl get configmap -n 命名空间} 看一眼；配置和 Deployment 放在一起发布。'],
    ['web-7d4f-x2k   0/1   Evicted             0             26m\n\nStatus:   Failed\nReason:   Evicted\nMessage:  The node was low on resource: ephemeral-storage.', ['机器的硬盘快满了，把它赶走了', '超过了内存上限', '节点失联了', '被别人删掉了'], 0, '机器的硬盘紧张时，kubelet 会==主动赶走一些 Pod== 来自保，先赶用得超过 requests 的。最常见的元凶是往容器里狂写日志。', '日志写到标准输出，由机器统一轮转；给 {ephemeral-storage} 设上限。被驱逐的 Pod 不会原地重启，会在别处新建。'],
    ['db-0           1/1   Terminating         0             2d\n\n$ kubectl get nodes\nnode-2   NotReady   <none>   90d   v1.38.0', ['程序不肯退出', 'node-2 失联，没有人能确认它真的停了', '硬盘卸载不掉', '有人在反复删除'], 1, '删除要由那台机器上的 kubelet 来确认。机器失联了，==控制面不敢当它已经死了==，尤其是有状态的服务。', '先确认机器真的关机了，再删掉节点或者强制删除 Pod。没确认就强删，可能出现两个 db-0 同时写数据。'],
  ];
  /* 看输出猜病根：后面几章也用它。每题 [输出, 选项, 正确下标, 解释, 下一步] */
  CS.caseQuiz = (root, L, end, ask) => {
    let i = 0, ok = 0; const head = el('p', { style: { margin: '0 0 10px', fontSize: '14.5px', color: 'var(--ink2)' } }), code = el('pre', { style: { margin: '0 0 12px', padding: '12px 14px', background: 'var(--bg2)', border: '1px solid var(--rule)', borderRadius: '8px', font: '14px/1.7 var(--mono)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }), btns = el('div', { style: { display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fit,minmax(230px,1fr))', margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); root.append(head, code, btns, msg);
    const show = () => {
      btns.textContent = ''; if (i >= L.length) { head.textContent = '做完了'; code.textContent = '答对 ' + ok + ' / ' + L.length; btns.append(el('button.c-btn', { onclick: () => { i = ok = 0; show(); } }, '再来一遍')); msg.innerHTML = CS.inline(end); return; }
      const [c, O, right, why, next] = L[i]; let done = false; head.textContent = '第 ' + (i + 1) + ' 题，共 ' + L.length + ' 题'; code.textContent = ''; code.append(typeof c === 'function' ? c() : c); msg.innerHTML = CS.inline(ask || '是哪里出了问题？');
      O.forEach((t, k) => btns.append(el('button.c-btn', { style: { textAlign: 'left', justifyContent: 'flex-start', height: 'auto', whiteSpace: 'normal', padding: '9px 14px', lineHeight: 1.45 }, onclick: () => { if (done) return; done = true; ok += k === right; [...btns.children].forEach((b, j) => b.classList.add('t-' + (j === right ? 'green' : j === k ? 'red' : 'gray'))); msg.innerHTML = CS.inline((k === right ? '✅ ' : '❌ ') + why) + '<br>' + CS.inline('**下一步**：' + next); btns.append(el('button.c-btn.t-blue', { style: { padding: '9px 14px' }, onclick: () => { i++; show(); } }, i + 1 < L.length ? '下一题' : '看结果')); } }, t)));
    };
    show();
  };
  CS.demo('ops-pod-cases', {
    type: 'widget', title: '看输出，猜病根', intro: '九个最常见的场景。先猜，再看解释和下一步该做什么。',
    mount(root) { CS.caseQuiz(root, PC, '你会发现，==答案几乎都写在事件和上一次的日志里==。先看 describe，再动手改。'); },
  });
})();
