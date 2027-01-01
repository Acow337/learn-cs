(() => {
  const CS = window.CS, { el, S } = CS;

  CS.chapter({
    id: 'ops-edge', line: 'D', no: 12, freq: 2,
    name: '接入层：LVS、Keepalived、Nginx 和证书', short: '接入层', en: 'Edge & Load Balancing', kw: 'LVS NAT DR TUN 直接路由 四层 七层 负载均衡 Keepalived VRRP VIP 虚拟 IP 漂移 主备 脑裂 split brain nginx reload 平滑重载 HUP worker 499 502 503 504 proxy_next_upstream max_fails fail_timeout realip X-Forwarded-For 证书 ACME certbot 47 天 HTTP-01 DNS-01 gratuitous ARP',
    sum: '用户的请求先到谁手里，它挂了怎么办，502 到底该怪谁。',
    lead: '所有用户的请求，都要先从这扇门进来。门后的程序可以随便换、随便重启，==门自己却不能关==。这一站看它怎么把流量分下去，坏了一台怎么顶上，改配置怎么不断线。',
    tldr: [
      '门口常常有两层：**四层**只看 IP 和端口，转得快；**七层**看得懂 HTTP，能按路径分流。',
      'LVS 的 DR 模式==只改 MAC 地址==，响应不再经过它，所以一台就能撑很大的流量。',
      '门口那台也会挂。两台共用一个虚拟 IP，心跳停了 ==3 到 4 秒==，备机接手。',
      '两台都活着、心跳却断了，会==同时认为自己是主==，这叫**脑裂**。',
      '{nginx -s reload} 不断线：新连接交给新的 worker，旧的==把手上的活干完再退==。',
      '502 是后端==没接住==，504 是后端==太慢==，503 是==主动拒绝==，499 是==用户等不及先走了==。',
      'Nginx 默认会把失败的请求换一台重试，但是==已经发出去的 POST 不会==。',
      '证书的最长有效期在缩短：2026 年 3 月起 200 天，2029 年 3 月起只有 ==47 天==，必须自动续期。',
    ],
    body: String.raw`
## 门口为什么要有两层

| | 四层（LVS、云上的网络型负载均衡） | 七层（Nginx、Envoy、Ingress） |
|---|---|---|
| 看得懂什么 | 只有 IP 和端口 | 域名、路径、请求头 |
| 什么时候选后端 | ==建立连接时选一次== | 每个请求都能重新选 |
| 能做什么 | 把包转走 | 按路径分流、改请求头、重试、限流、解密 HTTPS |
| 花多少力气 | 很少，改几个字节就转走 | 多，要拆开看懂，再重新发一次 |

:::think 那为什么不只用七层
流量大的时候，一台 Nginx 不够，要好几台。==谁来把流量分给这几台 Nginx？== 让转得最快的四层站在最前面。

小网站一台 Nginx 就够了。在云上，直接买一个负载均衡，不用自己搭。
:::

## 四层怎么转：LVS 的三种模式

LVS 就在 Linux 内核里。用户连的是一个虚拟 IP（VIP），它挑一台真正的服务器，把包转过去。三种模式的区别是：==改了包的哪里==，==响应从哪里走==。

@demo ops-lvs

| 模式 | 改了什么 | 响应怎么走 | 限制 |
|---|---|---|---|
| **NAT** | 目的 IP 和端口 | ==回到 LVS== 再出去 | 进出都过它，容易成为瓶颈 |
| **DR** | 只改目的 MAC | ==直接回给用户== | 必须在同一个二层网络；不能改端口 |
| **TUN** | 外面再包一层 IP | 直接回给用户 | 可以跨机房；每个包多 20 字节，服务器要支持隧道 |

:::deep DR 模式下，服务器为什么要在 lo 上配 VIP
包送到服务器时，目的 IP 还是 VIP。服务器必须==认为这个 IP 是自己的==，才会收下。

可是大家都有 VIP 的话，局域网里有人问「谁是 VIP」，全都会抢着回答，流量就绕过 LVS 了。所以配在 {lo}（回环网卡）上，再设置 {arp_ignore=1} 和 {arp_announce=2}：==自己心里知道，但是不对外说==。
:::

## 门口那台自己挂了：VIP 漂移

让两台机器共用一个虚拟 IP。平时它在 A 上，A 每隔一秒喊一声「我还在」。这套规则叫 **VRRP**，常用的软件是 **Keepalived**。B 听不到了，就把 IP ==接过来==，再对全网喊一声「这个 IP 现在在我这里」。

@demo ops-vrrp

:::key 备机等多久才接手
==3 × 心跳间隔 + 一点偏移==，偏移 =（256 − 优先级）÷ 256 × 心跳间隔。

心跳 1 秒、备机优先级 100：3 + 0.61 = **3.61 秒**。优先级越高，偏移越小，所以有好几台备机时，==最该接手的那台会先动手==。
:::

:::warn 脑裂：两台都觉得自己是主
两台都好好的，只是互相听不见。B 以为 A 死了，于是==两台同时占着 VIP==。

- 只是转发流量：时好时坏，连接莫名其妙断掉
- 上面跑的是==数据库==：两边都在写，数据就分叉了，很难再合起来

常见的办法：心跳走两条不同的线路；接手之前，先确认自己能连上网关；重要的系统用==三台以上投票==，见[分布式](#distributed)。
:::

云上通常不能这样自己宣布 IP，因为虚拟网络会拦住这种广播。要用云厂商的负载均衡，或者它专门提供的「高可用虚拟 IP」。

## 改配置不断线：平滑重载

@demo ops-reload

~~~bash 改完配置，固定两步
nginx -t          # 先检查语法，写错了就停在这里
nginx -s reload   # 让主进程重新读配置，不断开现有的连接
~~~

## 出了 5xx，该怪谁

[HTTP 那一站](#http-basics)用动画讲过这几个状态码。这里==只给你日志==，看能不能猜中。

@demo ops-5xx

:::warn 自动重试会把小故障放大
Nginx 默认在连接失败、超时的时候，==换一台再试==。后端有 3 台，每台都要等 60 秒才超时，用户最多会等 180 秒，一个慢请求还会把 3 台都拖一遍。

给它设上限：{proxy_next_upstream_tries 2}，{proxy_next_upstream_timeout 5s}。更多见[重试与熔断](#resilience)。
:::

## 证书：别再手工换了

证书一过期，浏览器就拦住所有人，而且==一定发生在你忘了它的时候==。行业的做法是让它活得越来越短，逼着大家自动化。

@demo ops-cert

自动续期用的是 **ACME** 协议。证书机构出一道题，让你证明这个域名真的归你管：

| 出什么题 | 怎么证明 | 适合 |
|---|---|---|
| **HTTP-01** | 在网站的固定路径，放一个指定内容的文件 | 普通网站，80 端口必须能从外面访问 |
| **DNS-01** | 加一条指定内容的 TXT 记录 | 泛域名证书；外面访问不到的内网服务 |

工具有 certbot、acme.sh，Kubernetes 里用 cert-manager，Nginx 官方也有了自己的 ACME 模块。

:::tip 光有自动续期还不够
续期脚本也会悄悄失败：权限变了，接口改了，==换了新证书，却忘了让 Nginx 重新加载==。

所以再加一道监控：==从外面真的连上去，看证书还剩几天==。太短了就告警。它不关心中间哪一步坏了，只看用户看到的结果。
:::
`,
    myths: [
      { s: '网关返回 502，说明网关坏了。', v: false, w: '网关好好的，是它==后面==的程序没接住：没启动、崩了，或者把连接关了。去看网关的错误日志，里面写着原因。' },
      { s: 'LVS 用 DR 模式时，响应不会再经过 LVS。', v: true, w: '服务器自己也配了 VIP，直接用它回给用户。请求小、响应大，所以 LVS 的压力小了很多。' },
      { s: '执行 nginx -s reload 的那一刻，正在下载文件的用户会断开。', v: false, w: '旧的 worker 不再接新连接，但会==把手上的请求处理完==才退出。{restart} 才会断。' },
      { s: '主备两台机器都活着，就不会出问题。', v: false, w: '中间的心跳断了，备机会以为主机死了，==两台同时占着 VIP==，这就是脑裂。' },
    ],
    qa: [
      { lv: 3, q: '四层负载均衡和七层负载均衡有什么区别？', a: '**四层**只看 IP 和端口，==建立连接时选一次后端==，之后这条连接的包都送到同一台。不看内容，所以快，也不管里面是什么协议。\n\n**七层**要把请求收下来、看懂 HTTP，再决定发给谁。能按域名和路径分流、改请求头、重试、限流、解密 HTTPS，代价是更费 CPU。\n\n常见的搭配是四层在前，后面接好几台七层。', f: [
        { q: '后端是 gRPC，用四层负载均衡，为什么有的机器很忙，有的很闲？', a: 'gRPC 长期复用一条连接，四层只在建连接时选一次，==之后所有请求都压在同一台上==。要换成按请求分配的七层代理，或者客户端自己分配。详见 [Kubernetes 网络](#ops-k8s-net)。' },
        { q: '经过七层代理以后，应用怎么拿到用户的真实 IP？', a: '代理把它写进 {X-Forwarded-For}。这个头用户自己也能伪造，所以要==从右往左数，跳过自己信任的代理，第一个不认识的才是用户==。\n\nNginx 里用 {set_real_ip_from} 写上信任的地址段，再打开 {real_ip_recursive}，就是这个意思。直接取最左边那个，等于让用户自己填 IP。' },
      ] },
      { lv: 2, q: 'LVS 的 NAT、DR、TUN 三种模式有什么区别？', a: '- **NAT**：改目的 IP 和端口，响应也要回到 LVS 改回来。配置简单，但是==进出都过它==\n- **DR**：只改目的 MAC，响应直接回给用户。最快，用得最多，要求在同一个二层网络\n- **TUN**：外面再包一层 IP，响应也直接回。可以跨机房，多一点开销', f: [
        { q: 'DR 为什么一定要在同一个二层网络里？', a: '因为它只改了 MAC 地址，而 ==MAC 只在局域网里有效==。中间隔一个路由器，路由器会按目的 IP（也就是 VIP）重新找路，包又回到 LVS 去了。' },
        { q: 'DR 为什么不能把 80 转到 8080？', a: '它根本不碰 IP 和端口。就算改了去的那一半，==响应又不经过它，没有机会改回来==，用户会收到一个来自 8080 的回答，对不上。' },
      ] },
      { lv: 3, q: '负载均衡器自己挂了，怎么办？', a: '做成主备，共用一个虚拟 IP。主机每秒发一次心跳，备机==连续三次左右没听到==，就把虚拟 IP 配到自己网卡上，再发免费 ARP 通知整个局域网。用户连的 IP 没变，只是换了一台机器。\n\n默认参数下，备机在最后一次心跳之后 3 到 4 秒接手，用户感觉到的中断==大约 3 秒==。', f: [
        { q: '为什么不把心跳调成 0.1 秒，切换不就更快了吗？', a: '是更快，但是更容易误判。机器卡了半秒，备机就以为它死了，抢过去；它缓过来又抢回来。==VIP 来回跳，比不切换还糟==。同样的取舍，在所有「靠心跳判断死活」的系统里都有。' },
        { q: '机器没死，只是上面的 Nginx 死了，会切换吗？', a: '==默认不会==。心跳是 Keepalived 发的，它不知道 Nginx 的死活。要写一个检查脚本（{vrrp_script}），发现 Nginx 不行了就主动让位。让位时会明说「我不干了」，备机不用等 3 秒，==不到 1 秒就接手==。' },
        { q: '切换以后，用户已经建立的连接会怎样？', a: '经过 Nginx 的会断，新机器不认识这些连接，客户端要重新连。LVS 可以把连接表==提前同步给备机==，所以多数连接能继续。不管哪种，客户端都应该有重连和重试。' },
      ] },
      { lv: 2, q: 'nginx reload 为什么不会断开连接？', a: '1. 主进程收到信号，先检查新配置，不通过就==继续用旧的==\n2. 用新配置启动一批新的 worker，新连接都归它们\n3. 通知旧的 worker 退出：不再接新连接，==手上的请求处理完再走==\n\n监听端口一直是主进程开着的，所以中间没有一刻是没人听的。', f: [
        { q: '旧的 worker 迟迟不退出，怎么办？', a: '多半是有长连接，比如 WebSocket 或者大文件下载。用 {ps} 能看到 {worker process is shutting down}。每重载一次就多留下一批，==内存会慢慢涨==。\n\n设置 {worker_shutdown_timeout}，到时间就强制关闭；客户端要能自动重连。' },
      ] },
      { lv: 3, q: '线上突然出现大量 502，怎么排查？', a: '先看 Nginx 的==错误日志原话==，它比状态码有用得多：\n- {Connection refused}：后端没在听，看进程、端口、最近的发布\n- {prematurely closed connection}：处理到一半断了，看是不是崩溃、被 OOM 杀掉\n- {no live upstreams}：所有后端都被标成坏的了，往前翻，找第一批错误\n\n再看时间点：==和最近一次发布、改配置对得上吗==？对得上就先回滚。', f: [
        { q: '504 和 499 有什么区别？', a: '都是后端慢，看==谁先等不及==。Nginx 先放弃，是 504；用户先放弃，是 499。499 不会发给任何人，只是 Nginx 记在自己日志里。\n\n要小心：两种情况下，==后端可能都已经做完了==，所以写操作必须幂等。' },
        { q: '每天都有零星几个 502，后端日志里什么都没有，为什么？', a: '多半是==空闲连接撞车==：后端觉得连接闲太久，关掉了；Nginx 恰好在同一瞬间把新请求发了过去。让后端的空闲超时==比 Nginx 的更长==，由 Nginx 这边来关。Nginx 默认保留 60 秒。' },
        { q: 'Nginx 怎么知道后端坏了？', a: '开源版是==被动==的：真实的请求失败了，才知道。默认 10 秒内失败 1 次，接下来 10 秒就不发给它。\n\n主动去探活的功能在商业版里。也可以用 HAProxy、Envoy，或者交给 Kubernetes 的就绪探针。' },
      ] },
      { lv: 2, q: 'Nginx 转发失败会自动重试吗？会不会造成重复下单？', a: '会重试。默认在连接出错、超时的时候，换下一台再试一次。\n\n但是 POST 这类请求，==只要已经发给后端了，就不会再试==，因为不知道后端做没做。连都没连上的，可以放心换一台。', f: [
        { q: '既然 Nginx 考虑到了，业务还要做幂等吗？', a: '要。用户会自己再点一次，调用方的代码会重试，消息队列也会重复投递。Nginx 只管它自己这一段。见[支付那道场景题](#case-pay)。' },
      ] },
      { lv: 2, q: '怎么保证 HTTPS 证书不会过期？', a: '两件事一起做：\n1. **自动续期**：用 ACME，==过了有效期的三分之二就换==，不要写死「60 天换一次」\n2. **从外面监控**：真的连一次网站，读出证书还剩几天，太短就告警\n\n只做第一件，脚本坏了你不知道；只做第二件，半夜还得手工换。', f: [
        { q: '为什么行业非要把有效期缩到 47 天？', a: '私钥泄露了、域名转给别人了，旧证书在到期之前一直有效。理论上可以吊销，但是==浏览器查吊销这件事一直做得不可靠==。有效期短，坏证书自己很快就失效。顺便也逼着大家自动化。' },
        { q: '用一张泛域名证书管所有子域名，是不是更省事？', a: '省事，但是==私钥要放到很多机器上，漏了一处，所有子域名都受影响==。更稳的做法是把 HTTPS 集中在网关上终结，私钥只放在一个地方。' },
      ] },
      { lv: 1, q: '网站从小到大，入口这一层是怎么一步步扩的？', a: '1. **一台 Nginx**：够用，但它挂了全挂\n2. **两台主备 + 虚拟 IP**：解决单点，但是备机平时闲着\n3. **一对四层负载均衡 + 多台 Nginx**：Nginx 可以随便加\n4. **多台四层一起干活**：路由器用 ECMP 把同一个 IP 的流量分给它们\n5. **多个机房**：DNS 按地区把用户引到最近的机房，见[容灾](#ops-dr)', f: [
        { q: '直接在 DNS 里配多个 IP，不就能负载均衡了吗？', a: '能分流，==但是反应太慢==。DNS 不知道哪台坏了；就算马上改记录，各地还有缓存，几分钟内仍然有人访问坏的那台。所以它适合分机房，机房里面还是要靠负载均衡器。' },
      ] },
    ],
    refs: [
      ['LVS：三种模式的比较', 'http://www.linuxvirtualserver.org/how.html'],
      ['LVS：直接路由（DR）', 'http://www.linuxvirtualserver.org/VS-DRouting.html'],
      ['Linux 内核文档：arp_ignore 和 arp_announce', 'https://www.kernel.org/doc/html/latest/networking/ip-sysctl.html'],
      ['RFC 9568：VRRP 第 3 版', 'https://www.rfc-editor.org/rfc/rfc9568'],
      ['Keepalived 配置手册', 'https://manpages.debian.org/trixie/keepalived/keepalived.conf.5.en.html'],
      ['ipvsadm 手册：把连接表同步给备机', 'https://manpages.debian.org/trixie/ipvsadm/ipvsadm.8.en.html'],
      ['Google Maglev：路由器用 ECMP 分流给多台四层', 'https://research.google/pubs/maglev-a-fast-and-reliable-software-network-load-balancer/'],
      ['阿里云：高可用虚拟 IP（HaVip）', 'https://www.alibabacloud.com/help/en/vpc/user-guide/highly-available-virtual-ip-address-havip'],
      ['Nginx：控制进程与重载配置', 'https://nginx.org/en/docs/control.html'],
      ['Nginx：转发失败时换下一台', 'https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_next_upstream'],
      ['Nginx：后端组，max_fails 与 keepalive', 'https://nginx.org/en/docs/http/ngx_http_upstream_module.html'],
      ['Nginx：取得真实 IP', 'https://nginx.org/en/docs/http/ngx_http_realip_module.html'],
      ['CA/B 论坛 SC-081v3：缩短证书有效期', 'https://cabforum.org/2025/04/11/ballot-sc081v3-introduce-schedule-of-reducing-validity-and-data-reuse-periods/'],
      ['Let’s Encrypt：改为 45 天的时间表', 'https://letsencrypt.org/2025/12/02/from-90-to-45'],
      ['Let’s Encrypt：几种验证方式', 'https://letsencrypt.org/docs/challenge-types/'],
    ],
  });

  /* ---------- LVS 三种模式 ---------- */
  CS.demo('ops-lvs', {
    title: '同一个包，三种转法', size: [980, 500], minW: 760,
    options: [{ key: 'k', label: '模式', choices: [['nat', 'NAT'], ['dr', 'DR 直接路由'], ['tun', 'TUN 隧道']] }],
    setup(s, o) {
      s.n.u = s.host(84, 130, 'user', { label: '用户', sub: '1.2.3.4', tone: 'blue' }); s.n.lb = s.host(420, 130, 'lb', { label: 'LVS', sub: 'VIP 5.6.7.8', tone: 'purple' }); s.n.r1 = s.host(740, 62, 'server', { label: '服务器 1', sub: '10.0.0.11', tone: 'gray' }); s.n.r2 = s.host(740, 194, 'server', { label: '服务器 2', sub: '10.0.0.12', tone: 'orange' });
      if (o.k !== 'nat') { const t = o.k === 'dr' ? 'lo 上也有 5.6.7.8' : '隧道口也有 5.6.7.8'; s.chip(884, 62, t, { tone: 'gray', size: 13 }); s.n.lo = s.chip(884, 194, t, { tone: 'yellow', size: 13 }); }
      s.link(s.n.u, s.n.lb); s.link(s.n.lb, s.n.r1); s.link(s.n.lb, s.n.r2);
      s.d.t = s.table(40, 304, { title: '同一个包，在每一段路上长什么样', cols: [{ w: 170, t: '走到哪里' }, { w: 240, t: '源 IP' }, { w: 250, t: '目的 IP' }, { w: 240, t: '目的 MAC' }], min: 4, rh: 30 });
    },
    steps: o => {
      const one = { t: '用户只认识一个地址', d: '用户连的是 VIP：5.6.7.8。后面有几台机器，用户完全不知道。', async run(s) { await s.fly(s.n.u, s.n.lb, { label: '请求', tone: 'blue', ms: 800 }); s.d.t.add(['用户 → LVS', '1.2.3.4', '5.6.7.8', 'LVS 的网卡']); } }, direct = { t: '响应直接回给用户', d: '源 IP 本来就是 5.6.7.8，用户看不出区别。请求很小，响应很大，==大的那一半不经过 LVS==，所以一台就能撑很大的流量。', async run(s) { s.path('M704 212 Q 420 322 116 164', { tone: 'green', lw: 2, dash: true }); await s.fly(s.n.r2, s.n.u, { label: '响应', tone: 'green', ms: 1100, via: [[420, 262]] }); s.d.t.add(['服务器 2 → 用户', '5.6.7.8', '1.2.3.4', '路由器']); } };
      return o.k === 'nat' ? [one,
        { t: '挑一台，把目的 IP 改掉', d: '目的 IP 从 5.6.7.8 改成 10.0.0.12，端口也可以一起改。同时==在表里记下这条连接归服务器 2==，后面的包都照办。', async run(s) { await s.fly(s.n.lb, s.n.r2, { label: '改了目的 IP', tone: 'purple', ms: 800 }); s.d.t.add(['LVS → 服务器 2', '1.2.3.4', '10.0.0.12（改了）', '服务器 2 的网卡']); } },
        { t: '响应必须先回到 LVS', d: '用户等的是 5.6.7.8 的回答。==直接收到一个 10.0.0.12，用户的电脑不会认==。所以服务器的网关要指向 LVS。', async run(s) { await s.fly(s.n.r2, s.n.lb, { label: '响应', tone: 'orange', ms: 800 }); s.d.t.add(['服务器 2 → LVS', '10.0.0.12', '1.2.3.4', 'LVS 的网卡']); } },
        { t: '改回来，再发给用户', d: '源 IP 改回 5.6.7.8。==进出两个方向都要经过它==，而响应往往比请求大得多，所以它很容易成为瓶颈。', async run(s) { await s.fly(s.n.lb, s.n.u, { label: '响应', tone: 'orange', ms: 800 }); s.n.lb.tone('red'); s.d.t.add(['LVS → 用户', '5.6.7.8（改回）', '1.2.3.4', '路由器']); } },
      ] : o.k === 'dr' ? [one,
        { t: '挑一台，只改目的 MAC', d: 'IP 一个字都没动，==只是把信封上的门牌换成了服务器 2==。MAC 地址只在局域网里有效，所以它们必须在同一个二层网络里。', async run(s) { await s.fly(s.n.lb, s.n.r2, { label: '只改 MAC', tone: 'purple', ms: 800 }); s.d.t.add(['LVS → 服务器 2', '1.2.3.4', '5.6.7.8（没变）', '服务器 2 的网卡（改了）']); } },
        { t: '服务器 2 认为这个 IP 就是自己的', d: '它的 {lo} 上也配着 5.6.7.8，所以会收下。同时让它==不回答 ARP==，否则局域网里好几台都说「我是 5.6.7.8」，流量就绕过 LVS 了。', async run(s) { if (!s.instant) await s.n.lo.pulse(2); } }, direct,
      ] : [one,
        { t: '原样不动，外面再套一个信封', d: '里面的包一个字不改，外面写上「10.0.0.1 寄给 10.0.0.12」。外层是普通的 IP 包，==所以服务器在别的机房也能送到==。', async run(s) { await s.fly(s.n.lb, s.n.r2, { label: '包了一层', tone: 'purple', ms: 800 }); s.d.t.add(['LVS → 服务器 2', '外 10.0.0.1，内 1.2.3.4', '外 10.0.0.12，内 5.6.7.8', '下一跳路由器']); } },
        { t: '拆开外层，看到里面是给自己的', d: '服务器要支持 IP 隧道，隧道网卡上也配着 5.6.7.8。代价是每个包多 20 字节，==要留意 MTU==，否则大包会被丢掉。', async run(s) { if (!s.instant) await s.n.lo.pulse(2); } }, direct,
      ];
    },
  });

  /* ---------- VRRP：固定步长 0.01 秒，和帧率无关 ---------- */
  const SK = (p, a) => (256 - p) / 256 * a, H = 0.01;
  const vrNew = () => ({ t: 0, link: true, arp: 0, who: 'A', bad: 0, gap: 0, lost: 0, q: 0, ev: [], n: [{ pri: 110, up: true, ngx: true, st: 'M', nx: 0, dl: 0 }, { pri: 100, up: true, ngx: true, st: 'B', nx: 0, dl: 9 }] });
  const vrStep = (d, o) => {
    const t0 = d.t; d.t = +(d.t + H).toFixed(2); const a = o.adv, wait = n => d.t + 3 * a + SK(n.pri, a);
    const hear = (i, p) => { const n = d.n[i]; if (n.st === 'B') { if (p === 0) n.dl = d.t + SK(n.pri, a); else if (!o.pre || p >= n.pri) n.dl = wait(n); } else if (n.st === 'M' && p > n.pri) { n.st = 'B'; n.dl = wait(n); d.arp = 1 - i; d.ev.push(['yield', i]); } else if (n.st === 'M') d.arp = i; };
    const send = (i, p) => { d.ev.push(['adv', i, p]); if (d.link && d.n[1 - i].up && d.n[1 - i].st !== 'F') hear(1 - i, p); };
    d.n.forEach((n, i) => {
      if (!n.up) return; if (o.chk && !n.ngx && n.st !== 'F' && Math.floor(d.t + 1e-9) !== Math.floor(t0 + 1e-9)) { const was = n.st; n.st = 'F'; if (was === 'M') send(i, 0); d.ev.push(['fault', i]); }
      if (n.st === 'F' && (n.ngx || !o.chk)) { n.st = 'B'; n.dl = wait(n); }
      if (n.st === 'M' && d.t >= n.nx - 1e-9) { n.nx = d.t + a; send(i, n.pri); } if (n.st === 'B' && d.t >= n.dl - 1e-9) { n.st = 'M'; n.nx = d.t + a; d.arp = i; d.ev.push(['take', i]); send(i, n.pri); }
    });
    const M = d.n.map(n => n.up && n.st === 'M'), good = i => M[i] && d.n[i].ngx; d.who = M[0] && M[1] ? 'AB' : M[0] ? 'A' : M[1] ? 'B' : ''; const ok = M[0] && M[1] ? good(0) && good(1) : good(d.arp); d.okNow = ok; if (!ok) d.bad += H; else if (d.bad) { d.gap = d.bad; d.bad = 0; d.ev.push(['back']); } return d;
  };
  CS.demo('ops-vrrp', {
    type: 'sim', model: { vrNew, vrStep, SK }, title: '两台机器抢一个 IP', size: [980, 490], minW: 760,
    stats: [{ key: 'w', label: 'VIP 在谁那里', tone: 'yellow' }, { key: 'g', label: '最近一次中断', tone: 'red' }, { key: 'l', label: '一共丢了多少请求', tone: 'orange' }, { key: 'm', label: '备机最多等多久', tone: 'blue' }],
    controls: [{ type: 'range', key: 'adv', label: '心跳间隔', min: 0.2, max: 3, step: 0.2, value: 1, fmt: x => x.toFixed(1) + ' 秒' }, { type: 'toggle', key: 'chk', label: '检查 Nginx 死活', value: false }, { type: 'toggle', key: 'pre', label: '恢复后抢回来', value: true },
      { type: 'button', label: '拔掉 A 的电源', tone: 'red', act: (s, v, api) => { const n = s.d.m.n[0]; if (!n.up) return; n.up = false; n.st = 'X'; api.log('A 断电了。B 还在等它的心跳，==最多等 ' + (3 * v.adv + SK(100, v.adv)).toFixed(2) + ' 秒==。'); } }, { type: 'button', label: '只杀掉 A 的 Nginx', tone: 'red', act: (s, v, api) => { const n = s.d.m.n[0]; if (!n.up || !n.ngx) return; n.ngx = false; api.log(v.chk ? 'Nginx 死了。检查脚本每秒看一次，等它发现。' : 'Nginx 死了，但是机器没死，心跳照常在跳。==B 觉得一切正常，永远不会接手==。打开「检查 Nginx 死活」试试。'); } }, { type: 'button', label: '掐断心跳', tone: 'yellow', act: (s, v, api) => { if (!s.d.m.link) return; s.d.m.link = false; api.log('A 和 B 之间的网断了，两台机器其实都好好的。等几秒看看。'); } },
      { type: 'button', label: '全部恢复', tone: 'green', act: (s, v, api) => { const d = s.d.m, n = d.n[0], a = v.adv; if (n.up && n.ngx && d.link) return; if (!n.up) { n.up = true; n.st = 'B'; n.dl = d.t + 3 * a + SK(n.pri, a); } n.ngx = true; d.link = true; api.log(d.n[1].st === 'M' ? (v.pre ? 'A 回来了。它的优先级更高，等几秒就会把 VIP ==抢回去==。' : 'A 回来了，但是没开抢占，==VIP 就留在 B 上==，少折腾一次。') : '都恢复了。'); } }],
    init(s, v, api) {
      const d = (s.d.m = vrNew()); s.d.acc = 0; s.d.rq = 0; s.d.k = ''; s.d.seg = [[], [], []]; s.d.draw = 0;
      s.n.u = s.host(80, 160, 'user', { label: '用户', tone: 'blue' }); s.n.w = s.host(280, 160, 'switch', { label: '交换机', tone: 'gray' }); s.d.hs = [s.host(560, 76, 'server', { label: 'A', sub: '优先级 110', tone: 'orange' }), s.host(560, 236, 'server', { label: 'B', sub: '优先级 100', tone: 'orange' })]; s.d.vip = [76, 236].map(y => s.chip(700, y, 'VIP 5.6.7.8', { tone: 'yellow', size: 14 })); s.d.ng = [76, 236].map(y => s.chip(840, y, 'Nginx 正常', { tone: 'green', size: 14, w: 104 })); s.line(560, 146, 560, 198, { tone: 'gray', lw: 2, dash: true }); s.instant = true; s.n.x = s.cross(560, 172).set({ o: 0 }); s.instant = false;
      s.line(112, 160, 246, 160, { tone: 'gray', lw: 2 }); s.line(314, 150, 526, 86, { tone: 'gray', lw: 2 }); s.line(314, 170, 526, 230, { tone: 'gray', lw: 2 });
      const dot = (r, t) => { const g = s.group(0, 0, { layer: 'mid' }).tone(t); S('circle', { r, style: 'fill:var(--e)' }, g.el); g.set({ o: 0 }); return { g, u: 9 }; }; s.d.rs = Array.from({ length: 8 }, () => dot(6, 'blue')); s.d.hb = Array.from({ length: 4 }, () => dot(5, 'green'));
      ['A 占着 VIP', 'B 占着 VIP', '用户访问'].forEach((t, i) => { s.text(118, 336 + i * 40, t, { size: 14, anchor: 'end' }); const g = s.group(0, 0, { layer: 'back' }); S('rect', { x: 130, y: 322 + i * 40, width: 810, height: 28, rx: 5, style: 'fill:var(--panel);stroke:var(--rule)' }, g.el); }); s.d.band = s.group(0, 0, { layer: 'mid' }); [['30 秒前', 130], ['20 秒前', 400], ['10 秒前', 670], ['现在', 940]].forEach(([t, x]) => s.text(x, 454, t, { size: 13, cls: 'mut' })); api.log('现在 VIP 在 A 上，绿点是 A 发给 B 的心跳。点下面的按钮，给它制造点麻烦。');
      s.d.paint = v => { const D = s.d, d = D.m; const k = JSON.stringify([d.n.map(n => [n.up, n.ngx, n.st]), d.link]); if (k !== D.k) { D.k = k; d.n.forEach((n, i) => { D.hs[i].tone(n.up ? 'orange' : 'gray'); D.hs[i].sub(!n.up ? '断电了' : n.st === 'M' ? '主，优先级 ' + n.pri : n.st === 'F' ? '主动退出' : '备，优先级 ' + n.pri); D.vip[i].set({ o: n.up && n.st === 'M' ? 1 : 0 }); D.ng[i].label(!n.up ? '' : n.ngx ? 'Nginx 正常' : 'Nginx 死了').tone(!n.up ? 'gray' : n.ngx ? 'green' : 'red').set({ o: n.up ? 1 : 0 }); }); s.n.x.set({ o: d.link ? 0 : 1 }); } api.stat('w', { A: 'A', B: 'B', AB: '两台同时', '': '没有人' }[d.who], d.who === 'AB' || !d.who ? 'red' : 'yellow'); api.stat('g', d.bad > 0.05 ? '正在中断 ' + d.bad.toFixed(1) + ' 秒' : d.gap > 0.05 ? d.gap.toFixed(1) + ' 秒' : '还没有', d.bad > 0.05 ? 'red' : 'green'); api.stat('l', d.lost + ' 个', d.lost ? 'orange' : 'green'); api.stat('m', (3 * v.adv + SK(100, v.adv)).toFixed(2) + ' 秒'); }; s.d.paint(v);
    },
    tick(s, dt, v, api) {
      const D = s.d, d = D.m, Y = [86, 230]; D.acc += Math.min(dt, 0.25);
      while (D.acc >= H) {
        D.acc -= H; vrStep(d, v); [d.n[0].up && d.n[0].st === 'M' ? 'yellow' : '', d.n[1].up && d.n[1].st === 'M' ? 'yellow' : '', d.okNow ? 'green' : 'red'].forEach((c, i) => { const L = D.seg[i], l = L[L.length - 1]; if (l && l[2] === c) l[1] = d.t; else { L.push([d.t, d.t, c]); if (L.length > 60) L.shift(); } });
        D.rq += H; if (D.rq >= 0.2 - 1e-9) { D.rq -= 0.2; d.q++; const both = d.who === 'AB', to = both ? d.q % 2 : d.arp, n = d.n[to], ok = n.up && n.st === 'M' && n.ngx; if (!ok) d.lost++; const r = D.rs.find(r => r.u >= 1); if (r) { r.u = 0; r.to = to; r.ok = ok; r.g.tone('blue'); } }
        for (const [e, i, p] of d.ev) {
          if (e === 'adv') { const h = D.hb.find(h => h.u >= 1); if (h) { h.u = 0; h.i = i; h.cut = !d.link; h.g.tone(p === 0 ? 'red' : 'green'); } }
          if (e === 'take' && i === 1) api.log(!d.link ? '==脑裂了==：B 听不到 A，以为它死了，也把 VIP 配到了自己身上。现在一半用户连到 A，一半连到 B。如果上面是数据库，两边都在写，数据就分叉了。' : d.n[0].st === 'F' ? 'A 主动说「我不干了」，B 只等了 ' + SK(100, v.adv).toFixed(2) + ' 秒就接手，==比等心跳超时快得多==。' : 'B 接手了，中断了 **' + (d.bad || d.gap).toFixed(1) + ' 秒**。它把 VIP 配到自己网卡上，再告诉交换机：以后往我这里送。'); if (e === 'take' && i === 0 && d.link) api.log('A 把 VIP 抢了回来，这次==几乎没有中断==，因为 B 是听到 A 的声音以后才让位的。不过已经连在 B 上的连接还是会断。'); if (e === 'yield' && i === 1 && !d.ev.some(x => x[0] === 'take')) api.log('B 又听到了 A 的心跳，A 的优先级更高，==B 让出了 VIP==。');
        } d.ev.length = 0;
      }
      D.rs.forEach(r => { if (r.u >= 1) { r.g.set({ o: 0 }); return; } r.u += dt / 0.6; const u = Math.min(1, r.u), x = u < 0.4 ? 112 + u / 0.4 * 134 : 314 + (u - 0.4) / 0.6 * 212, y = u < 0.4 ? 160 : 160 + (u - 0.4) / 0.6 * (Y[r.to] - 160); if (!r.ok && u > 0.75) r.g.tone('red'); r.g.set({ x, y, o: r.u >= 1 ? 0 : 1 }); });
      D.hb.forEach(h => { if (h.u >= 1) { h.g.set({ o: 0 }); return; } h.u += dt / 0.3; const u = Math.min(h.cut ? 0.45 : 1, h.u), y = h.i ? 198 - u * 52 : 146 + u * 52; h.g.set({ x: 560, y, o: h.u >= 1 ? 0 : 1 }); });
      D.draw -= dt; if (D.draw <= 0) { D.draw = 0.08; D.band.el.textContent = ''; const X = t => 940 - (d.t - t) * 27; D.seg.forEach((L, i) => L.forEach(([a, b, c]) => { if (!c || b < d.t - 30) return; const x0 = Math.max(130, X(a)), x1 = X(b); if (x1 - x0 < 0.4) return; const g = S('g', { class: 't-' + c }, D.band.el); S('rect', { x: x0, y: 325 + i * 40, width: x1 - x0, height: 22, style: 'fill:var(--e);opacity:.8' }, g); })); }
      D.paint(v);
    },
  });

  /* ---------- 平滑重载 ---------- */
  CS.demo('ops-reload', {
    title: '改了配置，正在下载的人会断吗', size: [980, 430], minW: 740,
    options: [{ key: 'k', label: '怎么生效', choices: [['reload', '平滑重载'], ['restart', '直接重启'], ['long', '有长连接']] }],
    setup(s, o) {
      s.n.u = s.host(72, 220, 'user', { label: '用户', tone: 'blue' }); s.n.ls = s.box(230, 220, 120, 58, { label: '443 端口', sub: '正在听', tone: 'green', size: 16, subMono: false }); s.n.m = s.box(560, 42, 250, 52, { label: '主进程', sub: '读配置，管理 worker', tone: 'purple', size: 16, subMono: false }); s.panel(350, 92, 290, 268, o.k === 'long' ? '一批批旧的 worker' : '旧的 worker'); s.d.o = [0, 1, 2].map(i => s.box(495, 158 + i * 76, 246, 58, { label: o.k === 'long' ? '第 ' + (i + 1) + ' 批' : 'worker ' + (i + 1), sub: o.k === 'long' ? '' : '正在给用户传文件 ' + [40, 65, 20][i] + '%', tone: 'blue', size: 16, subMono: false })); if (o.k === 'long') s.d.o.slice(1).forEach(b => b.set({ o: 0 })); if (o.k === 'long') s.d.o[0].sub('正在工作，旧配置');
      s.panel(664, 92, 290, 268, '新的 worker'); s.d.w = [0, 1, 2].map(i => s.box(809, 158 + i * 76, 246, 58, { label: 'worker ' + (i + 4), sub: '新配置', tone: 'green', size: 16, subMono: false }).set({ o: 0 })); s.n.c = s.chip(560, 394, '断开的连接：0', { tone: 'green', size: 15, w: 190 });
    },
    steps: o => {
      const up = async (s, list) => { for (const b of list) { b.set({ o: 1 }); if (!s.instant) await b.pop(); } };
      return o.k === 'reload' ? [
        { t: '先检查，再动手', d: '主进程收到信号，先检查新配置。==写错了就不换，继续用旧的==。不过它不会告诉你失败了，所以要自己先跑 {nginx -t}。', async run(s) { s.n.m.sub('新配置没有语法错误'); if (!s.instant) await s.n.m.pulse(1); s.check(716, 42); } },
        { t: '用新配置，启动一批新的 worker', d: '这时候新旧两批==同时存在==。端口是主进程打开的，一直有人在听。', async run(s) { await up(s, s.d.w); } },
        { t: '新来的连接，都交给新的', d: '主进程通知旧的 worker：不要再接新客了。', async run(s) { s.d.o.forEach(b => b.tone('gray')); await s.fly(s.n.u, s.n.ls, { label: '新连接', tone: 'blue', ms: 500 }); await s.fly(s.n.ls, s.d.w[0], { label: '新连接', tone: 'green', ms: 900, via: [[380, 384], [660, 384]] }); } },
        { t: '旧的把手上的活干完', d: '正在下载的人继续下载，==什么都感觉不到==。谁先做完，谁先退出。', async run(s) { const P = [40, 65, 20]; await s.tween(1800, t => s.d.o.forEach((b, i) => b.sub('正在给用户传文件 ' + Math.round(P[i] + (100 - P[i]) * t) + '%')), CS.EASE.lin); for (const b of s.d.o) { b.sub('传完了，退出'); if (!s.instant) await b.dim(0.25, 260); else b.set({ o: 0.25 }); } } },
        { t: '重载完成', d: '全程==一条连接都没有断==，端口也没有一刻是没人听的。', async run(s) { if (!s.instant) await s.n.c.pulse(2); } },
      ] : o.k === 'restart' ? [
        { t: '先全部停掉', d: '所有 worker 马上退出，正在传的文件==传到一半就断了==。', async run(s) { s.d.o.forEach((b, i) => { b.tone('red').sub('传到 ' + [40, 65, 20][i] + '%，断了'); }); s.n.m.tone('gray').sub('退出了'); s.n.c.label('断开的连接：3').tone('red'); if (!s.instant) await Promise.all(s.d.o.map(b => b.shake())); s.d.o.forEach(b => b.set({ o: 0.35 })); } },
        { t: '这时候端口没人听', d: '新来的用户直接被拒绝。==停和启之间的这一小段，所有人都进不来==。', async run(s) { s.n.ls.tone('red').sub('没人听'); await s.fly(s.n.u, s.n.ls, { label: '新连接', tone: 'blue', ms: 600 }); await s.fly(s.n.ls, s.n.u, { label: '连接被拒绝', tone: 'red', ms: 600 }); } },
        { t: '重新启动', d: '终于好了。但是如果新配置写错了，==它就起不来了==，整个网站一直是断的。所以改配置永远用重载，不要用重启。', async run(s) { s.n.m.tone('purple').sub('重新启动了'); s.n.ls.tone('green').sub('正在听'); await up(s, s.d.w); } },
      ] : [
        { t: '重载了一次，旧的却走不了', d: '第 1 批手上有一个 WebSocket 聊天连接，用户没有离开，==它就一直不算干完==。', async run(s) { s.d.w[0].set({ o: 1 }).label('最新一批'); if (!s.instant) await s.d.w[0].pop(); s.d.o[0].tone('yellow').sub('还剩 1 个 WebSocket'); } },
        { t: '又重载了两次', d: '每次都留下一批。用 {ps} 能看到一堆 {worker process is shutting down}，==内存就这样慢慢涨上去==。配置改得越勤，攒得越多。', async run(s) { for (const i of [1, 2]) { s.d.o[i].set({ o: 1 }).tone('yellow').sub('还剩 ' + (i + 1) + ' 个 WebSocket'); if (!s.instant) { await s.d.o[i].pop(); await s.wait(250); } } } },
        { t: '给它一个期限', d: '设置 {worker_shutdown_timeout 60s}：最多等 60 秒，到点就强制关闭。', async run(s) { s.n.m.sub('最多等 60 秒'); await s.tween(1500, t => s.d.o.forEach(b => b.sub('还能等 ' + Math.round(60 - 60 * t) + ' 秒')), CS.EASE.lin); s.d.o.forEach(b => b.tone('gray').sub('强制关闭，退出').set({ o: 0.35 })); s.n.c.label('断开的连接：6').tone('yellow'); } },
        { t: '客户端自己重连', d: '断开的 6 个 WebSocket 会重新连上来，到新的 worker 里。==长连接的客户端，一定要写自动重连==，而且要错开时间，别一起涌上来。', async run(s) { await s.fly(s.n.u, s.n.ls, { label: '重连', tone: 'blue', ms: 500 }); await s.fly(s.n.ls, s.d.w[0], { label: '重连', tone: 'green', ms: 900, via: [[380, 384], [660, 384]] }); s.n.c.label('6 个都连回来了').tone('green'); } },
      ];
    },
  });

  /* ---------- 看日志猜病根 ---------- */
  const EC = [
    ['错误日志：connect() failed (111: Connection refused) while connecting to upstream,\n          upstream: "http://10.0.0.21:8080/api/cart"\n访问日志：GET /api/cart   502   耗时 0.001 秒', ['后端程序没在听 8080 端口', '后端太慢，超时了', '防火墙把包丢掉了', 'Nginx 的内存不够了'], 0, '「拒绝」是对方机器的内核回的：==机器在，但是这个端口没有人听==，所以一毫秒就有结果。防火墙丢包的话，会一直等到超时。', '看进程在不在、端口写对没有、是不是刚发布还没启动好。'],
    ['错误日志：upstream timed out (110: Connection timed out) while connecting to upstream,\n          upstream: "http://10.0.0.22:8080/api/cart"\n访问日志：GET /api/cart   504   耗时 5.001 秒', ['后端处理得太慢', '连都没连上：包被丢了，或者那台机器不在了', '端口没人听', '用户的网断了'], 1, '注意最后几个词是 {while connecting}：==握手都没有完成==，还没轮到后端去处理。', '查安全组和防火墙，看那台机器还在不在，连接队列有没有满。'],
    ['错误日志：upstream timed out (110: Connection timed out) while reading response header from upstream,\n          upstream: "http://10.0.0.21:8080/api/report"\n访问日志：GET /api/report   504   耗时 60.000 秒', ['后端接到了请求，但是 60 秒没有回话', '连不上后端', '被 Nginx 限流了', '证书过期了'], 0, '这次是 {while reading response header}：连上了，请求也发过去了，==就是等不到回答==。60.000 这样的整数，就是超时设置本身。', '查慢查询，查它又调用了谁。报表这类本来就慢的，改成异步。'],
    ['错误日志：（什么都没有）\n访问日志：POST /api/pay   499   耗时 3.000 秒\n          POST /api/pay   499   耗时 3.001 秒\n          POST /api/pay   499   耗时 3.000 秒', ['后端返回了 499', '调用的那一方只肯等 3 秒，先走了', 'Nginx 的超时设成了 3 秒', '用户没有登录'], 1, '499 是 Nginx 自己记的，意思是==对方先断开了==。每次都刚好 3 秒，说明是调用方设的超时。如果是 Nginx 等不及，会是 504。', '==先查这几笔到底扣没扣钱==，后端很可能已经做完了。再看它为什么要 3 秒以上。'],
    ['错误日志：no live upstreams while connecting to upstream,\n          upstream: "http://backend/api/cart"\n访问日志：GET /api/cart   502   耗时 0.000 秒', ['所有后端都被 Nginx 标成了「坏的」', '域名解析失败', '后端太慢', '请求的内容太大'], 0, '前面已经失败过，每一台都被关进了「小黑屋」。默认 10 秒内失败 1 次，==就 10 秒不给它发请求==。全都进去了，一台也不剩。', '往前翻日志，找到==第一批==错误，那才是原因。再考虑把 {max_fails} 调大一点。'],
    ['错误日志：upstream prematurely closed connection while reading response header from upstream\n访问日志：GET /api/items   502   耗时 0.001 秒\n补充：每天只有几十次，后端日志里没有任何错误', ['后端程序崩溃了', '后端正好在关闭空闲连接，请求撞了上去', '请求体太大', '数据库连不上'], 1, '后端觉得连接闲太久，关掉了；==Nginx 恰好在同一瞬间把请求发了过去==。后端根本没看到这个请求，所以没有日志。', '让后端的空闲超时比 Nginx 的 60 秒更长，比如 75 秒，由 Nginx 这边来关。'],
    ['错误日志：limiting requests, excess: 20.480 by zone "api", client: 203.0.113.7\n访问日志：GET /api/search   503   耗时 0.000 秒', ['后端没有可用的机器', 'Nginx 自己的限流规则把它挡下了', '后端主动返回了 503', '磁盘满了'], 1, '请求==根本没有发到后端==，耗时是 0 也说明了这一点。限流默认返回 503，建议改成更准确的 429。', '看是真的有人在刷，还是一个办公室共用一个出口 IP，被误伤了。'],
    ['错误日志：client intended to send too large body: 8388731 bytes\n访问日志：POST /upload   413   耗时 0.002 秒', ['后端的磁盘满了', '上传的内容超过了 Nginx 允许的大小', '用户的网太慢', '后端内存不够'], 1, '默认==只允许 1 MB==，这次传了 8 MB。后端也没有收到这个请求，所以后端开发会说「我这里没有日志啊」。', '只在上传的那个路径调大 {client_max_body_size}，不要全局调。更大的文件应该直传对象存储。'],
  ];
  CS.demo('ops-5xx', { type: 'widget', title: '只看日志，猜是谁的错', intro: '八个真实会遇到的场景。先猜，再看解释和下一步该做什么。', mount(root) { CS.caseQuiz(root, EC, '规律是：==先看错误日志的最后几个词，再看耗时==。几毫秒是被拒绝，整数是超时，0 是根本没发出去。', '问题出在哪里？'); } });

  /* ---------- 证书有效期 ---------- */
  const DAY = 864e5, D8 = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / DAY), LIFE = { cab: t => (t < D8(2026, 3, 15) ? 398 : t < D8(2027, 3, 15) ? 200 : t < D8(2029, 3, 15) ? 100 : 47), le: t => (t < D8(2027, 2, 10) ? 90 : t < D8(2028, 2, 16) ? 64 : 45) }, WAY = { smart: l => Math.floor(l * 2 / 3), d60: () => 60, year: () => 365 };
  const certs = (ca, way, t0, t1) => { const L = []; let t = t0; while (t < t1) { const l = LIFE[ca](t), nx = t + WAY[way](l); L.push({ s: t, e: t + l, nx, life: l }); t = nx; } return L; };
  const byYear = (L, y) => { const a = D8(y, 1, 1), b = D8(y + 1, 1, 1); return { n: L.filter(c => c.s >= a && c.s < b).length, down: L.reduce((x, c) => x + Math.max(0, Math.min(b, c.nx) - Math.max(a, c.e)), 0) }; };
  CS.demo('ops-cert', {
    type: 'widget', model: { certs, byYear, D8, LIFE }, title: '证书越来越短，你的续期办法还行吗', intro: '从 2026 年 1 月 1 日换第一张开始算，按当天能签到的最长有效期。红色是证书已经过期、网站打不开的日子。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), svg = S('svg', { viewBox: '0 0 940 176', role: 'img', 'aria-label': '每张证书的有效时间' }), stage = el('div.d-stage', { style: { border: '1px solid var(--rule)', borderRadius: '8px', margin: '12px 0' } }, el('div.d-svg', svg)), tb = el('div.w-grid', { style: { gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); stage.style.setProperty('--minw', '660px'); const s = new CS.Scene(svg, 940, 176), A = D8(2026, 1, 1), B = D8(2031, 1, 1), X = t => 30 + (t - A) / (B - A) * 880; let nd = [];
      for (let y = 2026; y <= 2031; y++) { s.line(X(D8(y, 1, 1)), 60, X(D8(y, 1, 1)), 146, { tone: 'gray', lw: 1.2 }); if (y < 2031) s.text(X(D8(y, 7, 1)), 166, y + ' 年', { size: 14, cls: 'mut' }); }
      const draw = () => {
        nd.forEach(n => n.remove()); nd = []; const L = certs(v.ca, v.way, A, B), cut = v.ca === 'cab' ? [[D8(2026, 3, 15), 200], [D8(2027, 3, 15), 100], [D8(2029, 3, 15), 47]] : [[A, 90], [D8(2027, 2, 10), 64], [D8(2028, 2, 16), 45]]; cut.forEach(([t, l]) => { nd.push(s.line(X(t), 44, X(t), 146, { tone: 'purple', lw: 2, dash: true })); nd.push(s.text(X(t) + 6, 38, '最长 ' + l + ' 天', { size: 13.5, tone: 'purple', anchor: 'start', weight: 600 })); });
        const g = s.group(0, 0, { layer: 'mid' }); nd.push(g); const rc = (a, b, y, h, tone, op) => { a = Math.max(A, a); b = Math.min(B, b); if (b <= a) return; const q = S('g', { class: 't-' + tone }, g.el); S('rect', { x: X(a) + 0.7, y, width: Math.max(1, X(b) - X(a) - 1.4), height: h, rx: 2, style: 'fill:var(--e);opacity:' + op }, q); }; L.forEach((c, i) => { rc(c.s, Math.min(c.e, c.nx), 78, 46, 'green', i % 2 ? 0.62 : 0.9); rc(c.e, c.nx, 78, 46, 'red', 0.95); });
        tb.textContent = ''; let bad = 0; [2026, 2027, 2028, 2029, 2030].forEach(y => { const r = byYear(L, y); bad += r.down; tb.append(el('div.w-cell', el('span', y + ' 年'), el('b', '换 ' + r.n + ' 次'), el('span', { style: { color: r.down ? 'var(--bad)' : 'var(--ok)' } }, r.down ? '断 ' + r.down + ' 天' : '没有断'))); }); const last = byYear(L, 2030);
        msg.innerHTML = CS.inline(v.way === 'smart' ? '==按比例续期，规则怎么变都不怕==。2030 年一张证书要换 ' + last.n + ' 次，' + v.n + ' 张就是一年 **' + last.n * v.n + '** 次，靠人是不可能的。' : v.way === 'year' ? (v.ca === 'cab' ? '以前一张能用一年多，日历上设个提醒就行。现在==一年里大半时间都是过期的==。' : '90 天的证书一年才换一次，早就断了。') : bad ? '脚本里写死了 60 天。证书只剩 ' + LIFE[v.ca](B - 1) + ' 天以后，==每一轮都会断 ' + (60 - LIFE[v.ca](B - 1)) + ' 天==。脚本没有报错，它只是还没到该跑的日子。' : '暂时没有断。');
      };
      controls(bar, [{ type: 'seg', key: 'way', label: '怎么续期', value: 'd60', choices: [['year', '人工，一年一次'], ['d60', '脚本，固定 60 天'], ['smart', '过了三分之二就换']] }, { type: 'seg', key: 'ca', label: '有效期', value: 'cab', choices: [['cab', '行业规定的上限'], ['le', 'Let’s Encrypt']] }, { type: 'range', key: 'n', label: '一共多少张', min: 1, max: 200, step: 1, value: 40, fmt: x => x + ' 张' }], v, draw); root.append(bar, stage, tb, msg); draw(); return () => s.destroy();
    },
  });
})();
