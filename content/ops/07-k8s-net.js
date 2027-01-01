(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'ops-k8s-net', line: 'D', no: 7, freq: 3,
    name: 'K8s 网络：一个并不存在的地址', short: 'K8s 网络', en: 'Kubernetes Networking', kw: 'Service ClusterIP NodePort LoadBalancer Headless kube-proxy iptables nftables IPVS eBPF Cilium Calico Flannel CNI VXLAN overlay MTU CoreDNS ndots 5 秒延迟 conntrack Ingress Gateway API HTTPRoute NetworkPolicy externalTrafficPolicy 源地址 SNAT DNAT gRPC 负载均衡 EndpointSlice targetPort port-forward',
    sum: 'Service 的地址不在任何一块网卡上，它只是每台机器内核里的几条规则。',
    lead: 'Pod 随时会被换掉，IP 也跟着变。所以要给它们一个不变的地址，这就是 Service。奇怪的是，==这个地址不属于任何机器、任何网卡==，它只是一条「看到就改写」的规则。',
    tldr: [
      '每个 Pod 有自己的 IP，==任意两个 Pod 之间不用地址转换就能互通==，由网络插件（CNI）实现。',
      '**Service** 的 IP 是虚拟的：包一出发，内核就把目的地址换成某个 Pod 的地址。',
      'kube-proxy ==不转发流量==，它只负责把规则写进内核。',
      'iptables 模式按概率选后端：1/n、1/(n-1)……最后一条必中，==合起来正好平均==。',
      'Service 按**连接**分配。gRPC 这种长连接会一直粘在同一个 Pod 上。',
      '集群里的短名字要补后缀，默认 {ndots:5}，访问外部域名会==多查好几次 DNS==。',
      '从外面进来，默认会换掉源地址；想看到真实用户 IP，用 {externalTrafficPolicy: Local}。',
      '默认谁都能访问谁。**NetworkPolicy** 要网络插件支持才生效，==不支持也不报错==。',
    ],
    body: String.raw`
## 每个 Pod 都有自己的地址

Kubernetes 对网络只提了几条要求，怎么实现它不管：

- 每个 Pod 有自己的 IP，同一个 Pod 里的容器共用它。
- 任意两个 Pod 可以==直接用对方的 IP 通信，中间不做地址转换==。
- 机器上的 kubelet 这类程序，能访问本机上所有的 Pod。

负责实现的叫 **CNI 插件**。同一台机器上好办，和[容器的网桥](#ops-container)一样。难的是跨机器：公司的路由器根本不认识 {10.244.x.x} 这些地址。有两种思路：

| 思路 | 怎么做 | 好处 | 代价 |
|---|---|---|---|
| **套信封**（VXLAN） | 把整个包装进一个普通的 UDP 包，寄给对方机器 | 对底层网络没有要求 | 每个包多 50 字节，要拆装 |
| **教会路由器**（BGP、云厂商路由） | 告诉路由器：这一段地址在那台机器上 | 没有额外开销 | 底层网络要配合 |

:::warn 小请求都正常，大响应就卡住
套信封多出 50 字节。网卡一次最多发 1500，Pod 里就只能用 1450。如果 Pod 的 MTU 没有调小，==小包能过，大包被悄悄丢掉==。表现非常迷惑：ping 得通，curl 首页也行，一下载大文件就停住。
:::

## Service：一个不存在的地址

Pod 换来换去，前端总不能天天改配置。**Service** 给一组 Pod 一个固定的名字和 IP。先看包在路上怎么变：

@demo ops-svc-path

四种类型，一层套一层：

| 类型 | 从哪能访问 | 做了什么 |
|---|---|---|
| **ClusterIP** | 集群里面 | 一个虚拟 IP |
| **NodePort** | 任何一台机器的 IP 加端口 | 在上面的基础上，每台机器开一个 30000 到 32767 之间的端口 |
| **LoadBalancer** | 公网或内网 | 再请云厂商创建一个负载均衡，指到这些端口 |
| **Headless**（{clusterIP: None}） | 集群里面 | 不要虚拟 IP，==DNS 直接返回所有 Pod 的 IP== |

Headless 用在客户端想自己挑的场合：数据库要区分主和从，gRPC 要自己做负载均衡。

:::key Service 怎么知道后面有哪些 Pod
靠标签。Service 写着 {selector: app=web}，控制器就把所有带这个标签、==并且已经就绪==的 Pod 的 IP 放进 **EndpointSlice**，各台机器照着更新规则。所以访问不通，第一件事是看 {kubectl get endpointslices}：==里面是空的，就说明标签对不上，或者没有一个就绪==。
:::

## 规则怎么做到平均分

iptables 是一条一条往下比的，每条只能说「有多大概率选我」。三个后端，概率应该怎么写？

@demo ops-iptables

| 模式 | 怎么找到规则 | 现状 |
|---|---|---|
| **iptables** | 一条条往下比 | 默认 |
| **nftables** | 查表，一次就中 | 1.33 起稳定，要求内核 5.13 以上，==大集群推荐== |
| **IPVS** | 哈希表 | 1.35 起宣布弃用 |
| **eBPF**（Cilium 等） | 不经过 iptables，在更早的位置直接改 | 由网络插件替代 kube-proxy |

:::warn gRPC 流量全打到一个 Pod 上
规则只在==建立连接==的时候起作用，之后这条连接的每个包都去同一个地方。普通 HTTP/1.1 连接多，看不出问题；**gRPC 用的是 HTTP/2，一条连接跑所有请求**，于是十个 Pod，只有一个在忙。新扩容的 Pod 也分不到流量。

三种解法：客户端用 Headless Service 拿到所有 IP，自己轮流发；中间放一个懂 HTTP/2 的代理（Envoy、服务网格）；或者定期断开重连，==让连接有机会重新分配==。
:::

## 名字是怎么变成地址的

集群里有一个 CoreDNS。你写 {web}，解析器会照着 Pod 里的 {/etc/resolv.conf} 去补全：

~~~bash
search default.svc.cluster.local svc.cluster.local cluster.local
nameserver 10.96.0.10
options ndots:5
~~~

{ndots:5} 的意思是：==名字里的点少于 5 个，就先当成短名字，挨个加后缀去试==。{web} 一次就中；可是 {api.example.com} 只有两个点，也被当成了短名字：

@demo ops-ndots

:::case 偶尔有一个请求，正好慢 5 秒
解析器会用同一个端口同时发出 IPv4 和 IPv6 两个查询。两个 UDP 包几乎同时经过 Service 的地址转换，内核在登记连接时可能==撞在一起，丢掉其中一个==。解析器等不到回答，默认超时正好是 **5 秒**，然后重试成功。

看到「正好 5 秒」，就该想到 DNS。常见的解决办法是在每台机器上放一个 DNS 缓存（NodeLocal DNSCache），==查询不再经过地址转换，往上游也改用 TCP==。
:::

## 从外面进来

每个服务都开一个云负载均衡，又贵又乱。通常只开一个入口，后面按域名和路径分给不同的 Service：

- **Ingress**：老的写法。功能有限，各家靠注解扩展，换一家就要重写。官方说明它==已经冻结，不再加新功能==。
- **Gateway API**：新的写法，官方推荐。把角色分开：平台团队管 {Gateway}（在哪个端口监听、用哪张证书），业务团队管 {HTTPRoute}（哪个路径去哪个服务），按权重分流也是标准功能。

:::case 用了很多年的 ingress-nginx 退役了
社区维护的 **ingress-nginx** 在 2025 年 11 月宣布退役，2026 年 3 月之后不再有任何修复，==包括安全漏洞==。已经装好的不会停，但是应该尽快迁走。注意别弄混：退役的是社区这个项目，Ingress 这个 API 还在，F5 公司自己的 NGINX 控制器也还在。
:::

| {externalTrafficPolicy} | 转给谁 | 源地址 | 问题 |
|---|---|---|---|
| **Cluster**（默认） | 所有机器上的 Pod | ==被换成机器的 IP== | 看不到真实用户，可能多走一跳 |
| **Local** | 只转给本机的 Pod | 保留 | 各台机器 Pod 数不同时，==分得不均匀== |

## 谁可以访问谁

默认情况下，==整个集群里任何 Pod 都能访问任何 Pod==，测试环境的 Pod 也能连生产的数据库。**NetworkPolicy** 用来收紧。它的规则很特别：一个 Pod 只要被任何一条策略选中，就变成==默认拒绝，只放行写了的==；几条策略加在一起，是并集。

~~~yaml 只允许 api 访问数据库
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: db-only-api, namespace: prod }
spec:
  podSelector: { matchLabels: { app: db } }
  policyTypes: [Ingress]
  ingress:
    - from: [{ podSelector: { matchLabels: { app: api } } }]
      ports: [{ port: 5432 }]
~~~

:::warn 写了不等于生效
它由网络插件来执行。插件不支持的话，==对象能创建成功，也不报错，就是一点用没有==。写完一定要实际测一次。另一个坑：限制出方向时忘了放行 DNS 的 53 端口，结果什么都连不上，报错却是「找不到主机」。
:::

## 不通的时候，一段一段试

从里往外，每一步只多加一层：

1. 在 Pod 里访问自己：{curl localhost:8080}，程序起来了吗？
2. 从另一个 Pod 访问它的 IP：监听的是 0.0.0.0 吗？有没有策略拦着？
3. 访问 Service 的 IP：EndpointSlice 里有东西吗？端口对吗？
4. 访问 Service 的名字：DNS 正常吗？命名空间写对了吗？
5. 从外面访问：Ingress 的规则、证书、云防火墙。

**拒绝**和**超时**是两种完全不同的线索：==拒绝说明到了，但那里没有人；超时说明半路丢了==。

@demo ops-net-cases
`,
    myths: [
      { s: 'kube-proxy 是一个代理，访问 Service 的流量都要经过它。', v: false, w: '名字骗人。它只负责==把规则写进内核==，流量由内核直接处理。所以 kube-proxy 重启时，已有的规则照样工作，只是新的变化暂时不会更新。' },
      { s: 'Service 的 ClusterIP 一般 ping 不通，是正常的。', v: true, w: '在默认的 iptables 模式下，规则只匹配==指定的协议和端口==。ping 用的是 ICMP，没有规则接住它。要用 {curl} 或 {nc} 测端口。' },
      { s: '创建了 NetworkPolicy，访问限制就一定生效。', v: false, w: '要看网络插件支不支持。不支持时对象照样创建成功，==没有任何提示==。' },
      { s: '用 externalTrafficPolicy: Local 可以看到用户的真实 IP，代价是流量可能分得不均匀。', v: true, w: '它只转给本机的 Pod，不需要换源地址。但是负载均衡按机器来分，==一台上有 1 个 Pod、另一台有 3 个，那 1 个要扛一半的流量==。' },
    ],
    qa: [
      { lv: 3, q: 'Service 的原理是什么？ClusterIP 在哪块网卡上？', a: 'ClusterIP ==不在任何网卡上==（IPVS 模式除外），只是一条规则的匹配条件。\n\n1. 控制器根据标签找出就绪的 Pod，写进 EndpointSlice\n2. 每台机器上的 kube-proxy 监听到变化，把规则写进内核\n3. Pod 发出目的地址是 ClusterIP 的包，在==本机的内核里==就被改成某个 Pod 的地址\n4. 回来的包，按连接记录再改回来，所以调用方毫无感觉', f: [
        { q: 'Pod 挂了，规则更新之前的请求怎么办？', a: '会失败。从 Pod 变成未就绪，到所有机器都更新规则，有一小段时间。所以调用方==一定要有超时和重试==；主动下线的 Pod，要在 [preStop 里先等几秒](#ops-release)，等规则都更新完再退出。' },
        { q: 'Service 没有任何可用的 Pod 时，访问它会怎样？', a: 'iptables 和 nftables 模式会直接==拒绝连接==，而不是超时。所以看到 connection refused，除了怀疑程序没监听，还要看 EndpointSlice 是不是空的。' },
      ] },
      { lv: 3, q: '一个请求从用户的浏览器到 Pod，经过了哪些地方？', a: '1. DNS 解析，得到云负载均衡的 IP\n2. 云负载均衡（四层），转给某台机器的 NodePort，或者直接转给 Pod\n3. 到达 Ingress 控制器（或者 Gateway），它自己也是一组 Pod：解开 TLS，按域名和路径选出 Service\n4. 它一般==直接从 EndpointSlice 里取 Pod 的 IP== 发过去，不再经过 ClusterIP\n5. 跨机器时，经过 VXLAN 或者路由到达目标机器\n6. 通过虚拟网线进入 Pod', f: [
        { q: 'Ingress 控制器为什么要绕过 ClusterIP？', a: '因为它是七层代理，自己就要做负载均衡：按请求分配、会话保持、失败重试、慢启动。经过 ClusterIP 就只剩「按连接随机」了。' },
        { q: '怎么拿到用户的真实 IP？', a: '七层代理会把它写进 {X-Forwarded-For}，后端读这个头，==但只能信任自己的代理加上去的那一段==，用户可以伪造。四层没有这个头：可以用 {externalTrafficPolicy: Local} 保留源地址，或者用 PROXY 协议传递。' },
      ] },
      { lv: 3, q: 'Pod 之间是怎么通信的？', a: '**同一台机器**：都通过虚拟网线连到宿主机，由网桥或者路由直接转发。\n\n**不同机器**：由 CNI 插件解决。\n- **Overlay**（Flannel 的 VXLAN）：把包套进 UDP 里寄到对方机器，再拆开。哪里都能用，每个包多 50 字节\n- **路由**（Calico 的 BGP、云厂商的 VPC）：让网络认识 Pod 的地址，不用套信封，性能更好\n\n两种方式里，==对方看到的都是真实的 Pod IP==。', f: [
        { q: 'CNI 插件到底做了哪些事？', a: '两件：创建 Pod 时，配好网卡、分配 IP、设好路由；平时，保证各台机器知道每一段 Pod 地址在哪。前一件由容器运行时调用，后一件由每台机器上的常驻程序完成。很多插件还顺带执行 NetworkPolicy。' },
        { q: '怎么判断是 MTU 的问题？', a: '特征是==小的通，大的卡==。用 {ping -M do -s 1422} 发不许分片的大包，逐步调小，看从哪个长度开始能通。1422 加上 28 字节的头正好是 1450。' },
      ] },
      { lv: 2, q: '集群里访问外部接口，DNS 查询特别多，还偶尔慢 5 秒，为什么？', a: '**查询多**：{ndots:5} 让 {api.example.com} 先依次加上三个后缀去试，失败了才查它本身；每次又分 IPv4 和 IPv6 两个，一共 8 个查询，==只有最后 2 个有用==。\n\n**慢 5 秒**：两个 UDP 查询同时经过地址转换，可能丢一个，要等默认的 5 秒超时。\n\n解决：部署 NodeLocal DNSCache；外部域名末尾加一个点；给这个 Pod 把 {ndots} 调成 1 或 2；应用里复用连接，少解析。', f: [
        { q: '把 ndots 改成 1，会影响什么？', a: '带点的名字会先当成完整域名去查。{web} 没有点，不受影响；{web.prod} 有一个点，会先去查外面的 {web.prod.}，没有再加后缀，==多一次失败的查询，但还是能找到==。用完整的 {web.prod.svc.cluster.local.} 就没有歧义。' },
        { q: '为什么默认要设成 5 这么大？', a: '为了让集群里各种长度的名字都能先试后缀，包括像 {_http._tcp.web.prod.svc} 这种带四个点的。这是==照顾内部的写法，牺牲了外部域名的效率==。' },
      ] },
      { lv: 2, q: '用了 gRPC 以后，为什么只有一个 Pod 很忙？', a: 'Service 是四层的，==只在建立连接时选一次==。gRPC 基于 HTTP/2，一条连接上跑所有的请求，所以全去了一个 Pod。\n\n解决：\n- 客户端负载均衡：配合 Headless Service，拿到全部 IP，每个建一条连接轮流用\n- 七层代理：Envoy、服务网格，按请求来分\n- 服务端设置连接的最长寿命（{MaxConnectionAge}），定期让客户端重连', f: [
        { q: '数据库连接池也有这个问题吗？', a: '有。连接池里的连接建好就一直用，扩容出来的新副本==很久都分不到流量==。所以连接池一般都要设最长存活时间，并且加一点随机，避免同时重连。' },
      ] },
      { lv: 2, q: 'Ingress 和 Service 有什么区别？Gateway API 又是什么？', a: 'Service 是**四层**：只认 IP 和端口。Ingress 是**七层**：能按域名、路径分流，能处理证书，但它只是一份规则，==要有控制器来执行==。\n\nGateway API 是 Ingress 的接班人：\n- 把平台团队和业务团队的职责分成不同的对象\n- 权重分流、按请求头匹配这些变成标准字段，不再靠各家的注解\n- 不止 HTTP，也支持 gRPC、TCP、TLS', f: [
        { q: '只创建一个 Ingress 对象，会发生什么？', a: '什么都不会发生。集群里==必须先装一个 Ingress 控制器==。这是和 Deployment 不同的地方：Kubernetes 自带后者的控制器，不带前者的。' },
      ] },
      { lv: 1, q: 'iptables 模式有什么问题？nftables 和 eBPF 好在哪？', a: '规则是线性的：Service 越多，新建连接时要比对的越多。更新也越来越慢：==哪怕只变了一个 Service，要提交给内核的内容也随总数一起涨==，集群大了，只好攒一会儿再更新一次。\n\n- **nftables**：用查找表，匹配和更新的时间==基本不随数量增长==，已经稳定，要求内核 5.13 以上\n- **eBPF**：在更早的位置处理，有的连地址转换都在发起连接的那一刻完成，还能带来更好的可观测性\n\n原来推荐大集群用的 IPVS 已经宣布弃用。', f: [
        { q: '后端 Pod 有 3 个，iptables 的概率分别是多少？', a: '第一条 1/3，第二条 1/2，第三条必中。算一下：第二个是 2/3 × 1/2 = 1/3，第三个是 2/3 × 1/2 × 1 = 1/3。==如果三条都写 1/3，后面的会越来越少，还有一部分谁都没选上==。' },
      ] },
      { lv: 1, q: '怎么限制只有 api 能访问数据库？', a: '写一条 NetworkPolicy：选中数据库的 Pod，方向是 Ingress，来源只写带 {app=api} 标签的 Pod，端口 5432。数据库一旦被选中，==没写进去的来源就全部拒绝==。\n\n前提是网络插件支持。更严格的做法是先在整个命名空间放一条「全部拒绝」，再一条条放行。', f: [
        { q: 'from 里写两个条件，是「并且」还是「或者」？', a: '看写法。{podSelector} 和 {namespaceSelector} 写在==同一个列表项里是「并且」，分成两项是「或者」==。只差一个短横线，意思完全不同，非常容易把口子开大。' },
      ] },
    ],
    refs: [
      ['Kubernetes 文档：Service', 'https://kubernetes.io/docs/concepts/services-networking/service/'],
      ['Kubernetes 文档：虚拟 IP 与 kube-proxy 的几种模式', 'https://kubernetes.io/docs/reference/networking/virtual-ips/'],
      ['Kubernetes 源码：iptables 模式的概率计算', 'https://github.com/kubernetes/kubernetes/blob/master/pkg/proxy/iptables/proxier.go'],
      ['Kubernetes 文档：Service 和 Pod 的 DNS', 'https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/'],
      ['Kubernetes 文档：NodeLocal DNSCache', 'https://kubernetes.io/docs/tasks/administer-cluster/nodelocaldns/'],
      ['resolv.conf(5)：ndots、timeout 的默认值', 'https://man7.org/linux/man-pages/man5/resolv.conf.5.html'],
      ['Kubernetes 文档：源地址与 externalTrafficPolicy', 'https://kubernetes.io/docs/tutorials/services/source-ip/'],
      ['Kubernetes 文档：Gateway API', 'https://kubernetes.io/docs/concepts/services-networking/gateway/'],
      ['Kubernetes 博客：ingress-nginx 退役', 'https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/'],
      ['Kubernetes 文档：NetworkPolicy', 'https://kubernetes.io/docs/concepts/services-networking/network-policies/'],
      ['RFC 7348：VXLAN', 'https://www.rfc-editor.org/rfc/rfc7348'],
    ],
  });

  /* ---------- 一个包的路 ---------- */
  CS.demo('ops-svc-path', {
    title: '访问 Service，地址是在哪里被换掉的', size: [980, 500], minW: 760,
    options: [{ key: 'k', label: '情况', choices: [['near', '目标在本机'], ['far', '目标在另一台'], ['out', '外面进来（默认）'], ['local', '外面进来（Local）']] }],
    intro: 'Service 叫 web，地址 10.96.0.20，后面有两个 Pod，各在一台机器上。',
    setup(s, o) {
      const ext = o.k === 'out' || o.k === 'local'; s.panel(20, 18, 424, 256, '机器 1　10.0.0.1'); s.panel(536, 18, 424, 256, '机器 2　10.0.0.2');
      s.n.a = s.host(100, 82, 'gear', { label: ext ? '别的 Pod' : 'api', tone: ext ? 'gray' : 'blue' }); if (ext) s.n.a.set({ o: 0.35 }); else s.text(100, 138, '10.244.1.5', { size: 13.5, mono: true }); s.n.b = s.host(100, 188, 'server', { label: 'web', tone: 'orange' }); s.text(100, 244, '10.244.1.8', { size: 13.5, mono: true }); s.n.k = s.box(268, 134, 140, 58, { label: '内核里的规则', sub: 'kube-proxy 写的', tone: 'gray', size: 15, subMono: false }); s.n.e1 = s.box(400, 134, 64, 46, { label: 'eth0', tone: 'gray', size: 14, mono: true }); s.n.e2 = s.box(580, 134, 64, 46, { label: 'eth0', tone: 'gray', size: 14, mono: true }); s.n.k2 = s.box(716, 134, 128, 58, { label: '内核', tone: 'gray', size: 15 }); s.n.c = s.host(876, 122, 'server', { label: 'web', tone: 'orange' }); s.text(876, 178, '10.244.2.6', { size: 13.5, mono: true });
      s.link(s.n.a, s.n.k); s.link(s.n.b, s.n.k); s.link(s.n.k, s.n.e1); s.link(s.n.e1, s.n.e2); s.link(s.n.e2, s.n.k2); s.link(s.n.k2, s.n.c); if (ext) { s.n.u = s.host(490, 212, 'user', { label: '用户', tone: 'blue' }); s.link(s.n.u, s.n.e1); }
      s.d.t = s.table(20, 292, { title: '包头上的地址', cols: [{ w: 190, t: '走到哪', mono: false }, { w: 232, t: '源地址' }, { w: 232, t: '目的地址' }, { w: 286, t: '发生了什么', mono: false }], min: 4, rh: 34, size: 14.5 }); s.row = (a, b, c, d, t) => s.d.t.add([a, b, c, d], { tone: t }); s.go = async (L, l, t) => { for (let i = 1; i < L.length; i++) await s.fly(L[i - 1], L[i], { label: l, tone: t || 'blue', ms: 480 }); };
    },
    steps: o => {
      const A = '10.244.1.5:41000', V = '10.96.0.20:80', B = '10.244.1.8:8080', C = '10.244.2.6:8080', U = '203.0.113.5:52000';
      const ask = { t: 'api 问 DNS：web 是谁？', d: '得到 {10.96.0.20}。api 就老老实实往这个地址发包，==它不知道这个地址根本不存在==。', async run(s) { await s.go([s.n.a, s.n.k], '去 10.96.0.20'); s.row('刚离开 api', A, V, '目的是 Service 的地址', 'blue'); } };
      if (o.k === 'near') return [ask,
        { t: '还没出这台机器，目的地址就被换了', d: '内核里有一条规则：看到去 {10.96.0.20:80} 的，==随机挑一个 Pod，把目的地址换成它的==。这次选中了本机的。', async run(s) { s.n.k.tone('yellow'); if (!s.instant) await s.n.k.pulse(1); s.row('过了规则', A, B, 'DNAT：目的地址换了', 'yellow'); await s.go([s.n.k, s.n.b], '请求', 'yellow'); } },
        { t: '回来的时候，再换回去', d: 'web 直接回给 api，源地址是它自己的。api 等的是 {10.96.0.20} 的回复，==所以内核要按连接记录把源地址改回去==，不然 api 不认。', async run(s) { await s.go([s.n.b, s.n.k], '回复', 'orange'); s.row('web 发出', B, A, '源地址是它自己的', 'orange'); await s.go([s.n.k, s.n.a], '回复', 'green'); s.row('api 收到', V, A, '源地址换回来了', 'green'); } },
        { t: '从头到尾，没有经过任何「代理」', d: 'kube-proxy 只是事先把规则写进去。它重启的时候，==这条路照样通==。', async run(s) { s.n.k.tone('green'); } }];
      if (o.k === 'far') return [ask,
        { t: '同样先换目的地址，这次选中了另一台', d: '规则在==发送方的机器上==就执行了，不是到了某个「Service 服务器」才执行。', async run(s) { s.n.k.tone('yellow'); if (!s.instant) await s.n.k.pulse(1); s.row('过了规则', A, C, 'DNAT：选中了机器 2 上的', 'yellow'); } },
        { t: '路由器不认识 10.244，套一个信封', d: '把整个包塞进一个 UDP 包，外面写上两台机器的地址。==路由器只看信封==，照常送达。这就是 VXLAN。', async run(s) { await s.go([s.n.k, s.n.e1], '原来的包', 'yellow'); await s.fly(s.n.e1, s.n.e2, { label: '信封［原来的包］', tone: 'purple', ms: 1000 }); s.row('在两台机器之间', '外 10.0.0.1', '外 10.0.0.2', '里面是原来的包，多 50 字节', 'purple'); } },
        { t: '拆开信封，送到 Pod', d: 'web 看到的源地址是 {10.244.1.5}，==就是 api 真正的 IP==，中间没有被换过。回去走同样的路，最后在机器 1 把源地址换回 Service 的。', async run(s) { await s.go([s.n.e2, s.n.k2, s.n.c], '原来的包', 'green'); s.row('web 收到', A, C, '看得到真实来源', 'green'); } }];
      if (o.k === 'out') return [
        { t: '用户访问任意一台机器的 30080', d: '云负载均衡随便挑一台机器就行，==每台机器上都有同样的规则==。', async run(s) { await s.go([s.n.u, s.n.e1, s.n.k], '请求'); s.row('到达机器 1', U, '10.0.0.1:30080', 'NodePort', 'blue'); } },
        { t: '选中了机器 2 上的，两个地址都要换', d: '目的地址换成 Pod 的。源地址也得换成机器 1 的，==否则 Pod 会直接回给用户==，用户一看，不是自己找的那个地址，就丢掉了。', async run(s) { s.n.k.tone('yellow'); if (!s.instant) await s.n.k.pulse(1); s.row('过了规则', '10.0.0.1:33012', C, '源和目的都换了', 'yellow'); await s.go([s.n.k, s.n.e1, s.n.e2, s.n.k2, s.n.c], '请求', 'yellow'); } },
        { t: 'web 看不到真实的用户', d: '日志里的来源全是机器的 IP。按 IP 限流、识别地区，==全都会失灵==。而且多走了一跳。', async run(s) { s.row('web 看到的来源', '10.0.0.1:33012', C, '真实用户 IP 丢了', 'red'); if (!s.instant) await s.n.c.shake(); } },
        { t: '回复要原路返回', d: '先回到机器 1，换回两个地址，再给用户。', async run(s) { await s.go([s.n.c, s.n.k2, s.n.e2, s.n.e1, s.n.k, s.n.e1, s.n.u], '回复', 'orange'); s.row('用户收到', '10.0.0.1:30080', U, '两个地址都换回来', 'green'); } }];
      return [
        { t: '只会来到有 Pod 的机器', d: '设成 {Local} 以后，没有 Pod 的机器对健康检查会回答「不健康」，==负载均衡就不往那里发==。', async run(s) { await s.go([s.n.u, s.n.e1, s.n.k], '请求'); s.row('到达机器 1', U, '10.0.0.1:30080', 'NodePort', 'blue'); } },
        { t: '只在本机的 Pod 里选，源地址不动', d: '不跨机器，回复肯定还从这台机器出去，==所以不需要换源地址==。', async run(s) { s.n.k.tone('yellow'); if (!s.instant) await s.n.k.pulse(1); s.row('过了规则', U, B, '只换了目的地址', 'yellow'); await s.go([s.n.k, s.n.b], '请求', 'yellow'); } },
        { t: 'web 看到了真实的用户 IP', d: '还省了一跳。', async run(s) { s.row('web 看到的来源', U, B, '真实的用户 IP', 'green'); if (!s.instant) await s.n.b.pulse(1); await s.go([s.n.b, s.n.k, s.n.e1, s.n.u], '回复', 'orange'); } },
        { t: '代价：可能分得不均匀', d: '假如机器 1 上有 1 个 Pod，机器 2 上有 3 个。负载均衡==按机器平分==，机器 1 那一个要扛 50%，机器 2 的每个只有约 17%。用拓扑分散让 Pod 铺匀一些。', async run(s) { s.row('按机器平分', '机器 1：1 个 Pod', '机器 2：3 个 Pod', '50%，对每个约 17%', 'red'); } }];
    },
  });

  /* ---------- 概率 ---------- */
  const odds = (n, same) => { const o = []; let left = 1; for (let i = 0; i < n; i++) { const p = same ? 1 / n : 1 / (n - i); o.push(left * p); left *= 1 - p; } return { o, miss: Math.max(0, left < 1e-12 ? 0 : left) }; };
  CS.demo('ops-iptables', {
    type: 'sim', model: odds, title: '一条条往下抽签，怎么才公平', size: [980, 430], minW: 720,
    stats: [{ key: 'n', label: '发了多少个连接' }, { key: 'hi', label: '最忙的分到', tone: 'red' }, { key: 'lo', label: '最闲的分到', tone: 'blue' }, { key: 'miss', label: '谁都没选上', tone: 'purple' }],
    controls: [{ type: 'range', key: 'k', label: '后端有几个', min: 1, max: 6, value: 3, fmt: x => x + ' 个', reset: true }, { type: 'seg', key: 'm', label: '每条规则的概率', value: 'ok', reset: true, choices: [['ok', '1/n、1/(n-1)……'], ['same', '都写 1/n']] }, { type: 'button', label: '一次发 1000 个', act: (s, v) => { for (let i = 0; i < 1000; i++) s.one(true); } }],
    init(s, v, api) {
      const n = v.k, D = s.d = { c: Array(n).fill(0), miss: 0, all: 0, acc: 0 }, same = v.m === 'same', Y = i => 66 + i * 58; s.text(220, 26, '规则：从上往下，一条条比', { size: 14.5, cls: 'mut' }); s.text(640, 26, '分到了多少', { size: 14.5, cls: 'mut', anchor: 'start' });
      s.path('M60 40V' + (Y(n - 1) + (same ? 58 : 8)), { tone: 'gray', dash: true, lw: 2 }); D.r = []; D.p = []; D.b = []; D.v = []; for (let i = 0; i < n; i++) { const q = same ? n : n - i; D.r.push(s.box(220, Y(i), 240, 40, { label: '第 ' + (i + 1) + ' 条：' + (q === 1 ? '必中' : '1/' + q + ' 的概率'), tone: 'gray', size: 15.5 })); D.p.push(s.box(530, Y(i), 116, 40, { label: 'Pod ' + 'ABCDEF'[i], tone: 'orange', size: 15.5 })); s.link(D.r[i], D.p[i]); s.box(765, Y(i), 250, 22, { label: '', tone: 'gray', r: 4 }).set({ o: 0.25 }); D.b.push(CS.S('rect', { x: 640, y: Y(i) - 11, width: 0, height: 22, rx: 4, style: 'fill:var(--e)' }, CS.S('g', { class: 't-orange' }, s.back || s.svg))); D.v.push(s.text(900, Y(i), '', { size: 15, weight: 700, anchor: 'start' })); } if (same) D.mx = s.text(220, Y(n) + 4, '到了底，谁都没选上', { size: 14.5, tone: 'red', weight: 700 });
      s.one = quick => { let i = 0; while (i < n && Math.random() >= (same ? 1 / n : 1 / (n - i))) i++; D.all++; const add = () => { if (i < n) D.c[i]++; else D.miss++; D.done = (D.done || 0) + 1; }; if (quick || s.instant) return add(); const pts = 'M60 40V' + Y(Math.min(i, n)), k = s.chip(60, 40, '', { tone: 'blue', w: 16, size: 10 }); (async () => { await k.to({ y: Y(i) }, 200 + i * 170, CS.EASE.lin); if (i < n) { await k.to({ x: 530 }, 420); } add(); k.remove(); })(); void pts; };
      const T = odds(n, same); api.log(same ? (n < 2 ? '只有一个后端，怎么写都一样。把后端调多一些。' : '每条都写 1/' + n + '：第二条只能抽到==第一条剩下的==，所以越往后越少。理论上是 ' + T.o.map(x => Math.round(x * 100) + '%').join('、') + '，还有 **' + Math.round(T.miss * 100) + '%** 一直掉到底。') : n < 2 ? '只有一个后端，必中。' : '第 1 条抽走 1/' + n + '，剩下的 ' + (n - 1) + ' 个后端再平分==剩下的那部分==，所以第 2 条要写 1/' + (n - 1) + '。最后一条必中，==每个都正好是 ' + (100 / n).toFixed(n === 3 || n === 6 ? 1 : 0) + '%==。');
    },
    tick(s, dt, v, api) {
      const D = s.d; D.acc += dt * 3; while (D.acc >= 1) { D.acc--; s.one(); } const N = D.done || 0, P = D.c.map(x => (N ? x / N : 0)); D.b.forEach((b, i) => b.setAttribute('width', (250 * Math.min(1, P[i])).toFixed(1))); D.v.forEach((t, i) => t.label(N ? Math.round(P[i] * 100) + '%' : ''));
      api.stat('n', D.all); api.stat('hi', N ? Math.round(Math.max(...P) * 100) + '%' : '–'); api.stat('lo', N ? Math.round(Math.min(...P) * 100) + '%' : '–'); api.stat('miss', N ? Math.round(D.miss / N * 100) + '%' : '–');
    },
  });

  /* ---------- ndots ---------- */
  const SVC = ['web.default', 'web.prod', 'db.prod', 'kubernetes.default', 'kube-dns.kube-system'], nameList = (name, ns, nd) => { if (name.endsWith('.')) return [name]; const S = [ns + '.svc.cluster.local', 'svc.cluster.local', 'cluster.local'].map(x => name + '.' + x + '.'), abs = name + '.'; return (name.split('.').length - 1 >= nd ? [abs, ...S] : [...S, abs]); };
  const has = f => { const x = f.replace(/\.$/, ''), m = /^([a-z0-9-]+\.[a-z0-9-]+)\.svc\.cluster\.local$/.exec(x); if (m) return SVC.includes(m[1]); return !/cluster\.local$/.test(x) && !/\.svc$/.test(x) && /^([a-z0-9-]+\.)+(com|net|org|io|cn|dev)$/.test(x); };
  CS.demo('ops-ndots', {
    type: 'widget', model: { nameList, has }, title: '一个名字，要问几次 DNS', intro: '集群里有这些 Service：web 和 kubernetes 在 default，web 和 db 在 prod。以常见域名结尾的，都当作外面存在的域名。',
    mount(root, { controls }) {
      const v = {}, inp = el('input', { value: 'api.example.com', spellcheck: false }), chips = el('div.w-chips', { style: { margin: '10px 0' } }), bar = el('div.d-panel'), list = el('div', { style: { display: 'grid', gap: '6px', margin: '12px 0' } }), grid = el('div.w-grid', { style: { margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); let run = 0;
      const draw = async () => {
        const me = ++run, name = inp.value.trim().toLowerCase(), good = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*\.?$/.test(name); [...chips.children].forEach(b => b.setAttribute('aria-pressed', b.dataset.n === name)); list.textContent = ''; grid.textContent = ''; if (!good) { msg.innerHTML = CS.inline('写一个名字，比如 {web.prod}，只能有字母、数字、点和短横线。'); return; }
        const Q = nameList(name, v.ns, +v.nd), hit = Q.findIndex(has), used = hit < 0 ? Q : Q.slice(0, hit + 1), dots = name.replace(/\.$/, '').split('.').length - 1;
        [['一共发出的查询', used.length * 2 + ' 个'], ['其中白问的', (hit < 0 ? used.length : hit) * 2 + ' 个'], ['名字里的点', name.endsWith('.') ? '末尾有点' : dots + ' 个']].forEach(([a, b]) => grid.append(el('div.w-cell', el('span', a), el('b', b))));
        const rows = used.map((q, i) => { const y = i === hit, n = el('div.t-' + (y ? 'green' : 'red'), { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', padding: '9px 12px', borderRadius: '7px', border: '1.5px solid var(--e)', background: 'var(--f)', color: 'var(--x)', opacity: CS.reduced() ? 1 : 0.12, transition: 'opacity .25s' } }, el('code', { style: { font: '600 14px var(--mono)', background: 'none', padding: 0, color: 'inherit', overflowWrap: 'anywhere' } }, (i + 1) + '. ' + q), el('span', { style: { fontSize: '13.5px' } }, y ? '找到了（IPv4、IPv6 各问一次）' : '没有这个名字')); list.append(n); return n; });
        msg.innerHTML = CS.inline(hit < 0 ? '全部问完也没有找到，程序会报「找不到主机」。' + (/^(db)$/.test(name) ? '{db} 在 prod 命名空间，==跨命名空间要写 {db.prod}==。' : '') : name.endsWith('.') ? '末尾加一个点，表示「这已经是完整的名字」，==一次就中，不再加后缀==。访问外部接口时很有用。' : hit === 0 ? (dots >= +v.nd ? '点的个数够了，先当成完整的名字去问，==一次就中==。' : '短名字加上第一个后缀就中了，这正是 {ndots:5} 想要的效果。') : used.length === 4 ? '明明是外面的域名，却先问了三次集群里有没有，==' + hit * 2 + ' 个查询白发了==。每个请求都这样，CoreDNS 很快就成了瓶颈。' : '试到第 ' + (hit + 1) + ' 个才中。' + (has(Q[hit]) && dots >= +v.nd ? '先当成外面的域名问了一次，没有，再加后缀。' : ''));
        for (const n of rows) { if (me !== run) return; n.style.opacity = 1; await new Promise(r => setTimeout(r, CS.reduced() ? 0 : 190)); }
      };
      ['web', 'web.prod', 'db', 'web.prod.svc.cluster.local', 'api.example.com', 'api.example.com.'].forEach(n => chips.append(el('button', { 'data-n': n, onclick: () => { inp.value = n; draw(); } }, n))); inp.addEventListener('input', draw);
      controls(bar, [{ type: 'seg', key: 'nd', label: 'ndots', value: '5', choices: [['5', '5（默认）'], ['2', '2'], ['1', '1']] }, { type: 'seg', key: 'ns', label: '我在哪个命名空间', value: 'default', choices: [['default', 'default'], ['prod', 'prod']] }], v, draw); root.append(el('div.w-row', el('label.w-in', { style: { flex: '1 1 260px' } }, '要访问的名字（可以改）', inp)), chips, bar, grid, list, msg); draw(); return () => { run = -1; };
    },
  });

  /* ---------- 猜病根 ---------- */
  CS.demo('ops-net-cases', {
    type: 'widget', title: '不通的八种样子', intro: '八个场景。注意分清楚：是找不到、被拒绝，还是一直没有回音。',
    mount(root) {
      CS.caseQuiz(root, [
        ['# 在 default 命名空间的 Pod 里\n$ curl http://db:5432\ncurl: (6) Could not resolve host: db\n\n$ kubectl get svc -A | grep db\nprod   db   ClusterIP   10.96.0.31   5432/TCP', ['CoreDNS 挂了', '名字少写了命名空间', '数据库没有启动', '被 NetworkPolicy 拦住了'], 1, '短名字只会在==自己的命名空间==里找。{db} 在 prod，要写 {db.prod}。', '改成 {db.prod} 或者完整的 {db.prod.svc.cluster.local}。'],
        ['$ curl http://web\ncurl: (7) Failed to connect to web port 80: Connection refused\n\n$ kubectl get endpointslices -l kubernetes.io/service-name=web\nNAME        ADDRESSTYPE   PORTS     ENDPOINTS\nweb-9xk2f   IPv4          <unset>   <unset>', ['Service 后面一个 Pod 都没有', '防火墙拦住了', '端口写错了', 'DNS 解析错了'], 0, 'EndpointSlice 是空的。要么 ==selector 和 Pod 的标签对不上==，要么 Pod 都没有就绪。没有后端时，规则会直接拒绝连接。', '{kubectl get pods --show-labels} 和 Service 的 selector 逐字对一遍，再看有没有就绪。'],
        ['$ curl http://10.244.1.8:8080      # Pod 的 IP\ncurl: (7) Connection refused\n\n$ kubectl port-forward pod/web 8080:8080   # 然后在本机 curl localhost:8080\nHello!', ['镜像有问题', '程序只监听了 127.0.0.1', '网络插件坏了', 'Service 没有配置'], 1, '{port-forward} 是进到 Pod 里面去连 localhost，所以能通。从外面连却被拒绝，说明程序==只听 127.0.0.1，别人连不上==。很多开发框架默认就是这样。', '让程序监听 {0.0.0.0}。'],
        ['$ curl -m 10 http://db.prod:5432\ncurl: (28) Connection timed out\n\n# 在数据库的 Pod 里自己连自己，正常\n# EndpointSlice 里有地址，端口也对', ['数据库太慢了', '被 NetworkPolicy 之类的规则丢掉了', '标签写错了', 'DNS 太慢'], 1, '是==超时，不是拒绝==：包在半路被丢了，没有人回话。策略拦截通常就是悄悄丢掉。', '{kubectl get networkpolicy -n prod}，看有没有放行来源；再看云防火墙。'],
        ['$ ping 10.96.0.20                 # Service 的 IP\n100% packet loss\n\n$ curl http://10.96.0.20\nHello!', ['Service 快要坏了', '机器防火墙拦了 ICMP，要放行', '完全正常', '网络插件要升级'], 2, 'ClusterIP 只是一条「目的端口是 80 就改写」的规则，==ping 没有端口，没有规则接住它==。能 curl 通就是好的。', '测 Service 用 {curl} 或者 {nc -zv}，不要用 ping。'],
        ['$ curl http://files.prod/small.txt      # 1 KB\nok\n$ curl http://files.prod/big.zip        # 200 MB\n（连上了，然后一直没有数据）\n\n# 只有两个 Pod 在不同机器上时才会出现', ['磁盘读得太慢', 'Pod 的 MTU 比实际能过的大', '内存不够', '文件损坏了'], 1, '小的通、大的卡，又只在跨机器时出现，==典型的 MTU 问题==：套了 VXLAN 信封以后超过 1500，大包被丢。', '{ping -M do -s 1422} 逐步试；把网络插件的 MTU 设成 1450，或者更小。'],
        ['# 10 个副本的 gRPC 服务\n$ kubectl top pods\nrec-a   1980m\nrec-b      3m\nrec-c      2m\n...（其余都一样闲）', ['调度不均匀', '其他副本没有就绪', '一条长连接一直粘在同一个 Pod 上', 'kube-proxy 坏了'], 2, 'Service ==只在建立连接时分配一次==。gRPC 用一条 HTTP/2 连接跑所有请求，全去了 rec-a。', '用 Headless Service 加客户端负载均衡，或者放一个七层代理。'],
        ['接口延迟：P50 12 毫秒，P99 5012 毫秒\n慢的请求几乎都落在 5000 到 5050 毫秒之间，\n下游服务自己的日志显示只处理了 10 毫秒', ['数据库有慢查询', '垃圾回收停顿', 'DNS 查询丢了一个包，等到超时重试', 'CPU 被限流'], 2, '慢得==这么整齐==，一定是撞上了某个固定的超时。解析器默认的超时就是 5 秒。', '部署 NodeLocal DNSCache；减少无用的查询；在应用里复用连接。'],
      ], '三个字诀：==找不到看名字，被拒绝看后端，没回音看拦截==。', '是哪里不通？');
    },
  });
})();
