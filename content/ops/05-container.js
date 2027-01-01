(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'ops-container', line: 'D', no: 5, freq: 3,
    name: '容器原理：亲手造一个容器', short: '容器原理', en: 'Container Internals', kw: '容器 namespace 命名空间 cgroup pivot_root chroot capabilities seccomp veth 网桥 docker0 NAT MASQUERADE DNAT containerd runc shim CRI docker stop 1 号进程 PID 1 SIGTERM SIGKILL exec tini 退出码 137 143 CPU 限流 throttled 特权容器 docker.sock 容器逃逸 rootless gVisor Kata 虚拟机',
    sum: '容器不是小虚拟机，是一个被换了眼镜、又被限了量的普通进程。',
    lead: '内核里没有「容器」这个东西。所谓容器，就是一个普通进程，==换了一副眼镜，让它只看得见自己那一小片；又拴了一根绳子，让它用不了太多==。眼镜叫命名空间，绳子叫 cgroup。',
    tldr: [
      '容器 = 普通进程 + **命名空间**（看得见什么）+ **cgroup**（能用多少）+ 自己的一份文件。',
      '和虚拟机最大的区别：==容器共用宿主机的内核==，所以启动快、隔离弱。',
      '{docker run} 是一串接力：dockerd → containerd → shim → runc，最后由 runc 调用内核。',
      'CPU 限额是==每 100 毫秒发一次配额==。线程多的程序，平均使用率很低也会被冻住。',
      '出外网靠 **SNAT**，外面进来靠 **DNAT**，同一台机器上的容器经过网桥直接互通。',
      '容器里的 1 号进程很特殊：==没有注册过的信号，内核直接忽略==。{docker stop} 要等 10 秒，多半是这个原因。',
      '退出码 137 = 128 + 9，被强杀；143 = 128 + 15，被正常通知后退出。',
      '默认情况下，容器里的 root ==就是宿主机的 root==，只是少了一些特权。',
    ],
    body: String.raw`
## 一个普通进程，是怎么变成容器的

一步一步来。每加一样，它能看到的世界就小一圈：

@demo ops-make

内核提供了 8 种命名空间，每种隔开一样东西：

| 命名空间 | 隔开什么 | 效果 |
|---|---|---|
| **Mount** | 挂载点 | 有自己的一套目录 |
| **PID** | 进程号 | 只看得见自己人，第一个进程是 1 号 |
| **Network** | 网卡、路由、端口、防火墙规则 | 每个容器都能监听 80 端口 |
| **UTS** | 主机名 | 有自己的名字 |
| **IPC** | System V 信号量、共享内存、消息队列 | 不会串门 |
| **User** | 用户编号 | 里面是 root，外面只是普通用户 |
| **Cgroup** | cgroup 的根 | 看不到自己在哪一组 |
| **Time** | 开机时间这类时钟 | 搬到别的机器后时间不跳变 |

{docker exec} 并没有「进入」什么地方，它是新起一个进程，再把它==加入==同样的几个命名空间。

:::warn 有些东西没有隔开
{/proc/meminfo} 和 {/proc/cpuinfo} 显示的仍然是==整台宿主机==，所以在容器里敲 {free}，看到的是 128 GB，不是给你的 512 MB。老程序按这个数去开内存和线程，就会出事。系统时间、内核参数、内核版本，也都是大家共用的。
:::

## 容器和虚拟机

| | 虚拟机 | 容器 |
|---|---|---|
| 内核 | 每台有自己的一个 | ==共用宿主机的那一个== |
| 启动 | 要启动一整个操作系统 | 就是启动一个进程 |
| 隔离靠什么 | CPU 的虚拟化功能 | 内核里的命名空间 |
| 隔离有多强 | 强，不同客户可以放在一台机器上 | 弱一些，内核有漏洞就可能逃出来 |
| 能换内核吗 | 能，Linux 上跑 Windows 也行 | 不能，Linux 容器只能用 Linux 内核 |

在 Mac 和 Windows 上能跑 Linux 容器，是因为 Docker Desktop 悄悄开了一台 Linux 虚拟机。

:::deep 要跑别人的代码，两边的好处都想要
云厂商要在一台机器上跑不同客户的容器，只靠命名空间不放心。于是有了折中方案：**Kata Containers** 让容器跑在一台极轻的虚拟机里，有自己的内核；**Firecracker** 就是专门用来快速开这种小虚拟机的；**gVisor** 换了个思路，用普通程序写了一个「假内核」，容器的系统调用由它接住、自己处理，==不会原样转给真内核==。代价是性能损失一些。
:::

## 敲下 docker run 以后，是一串接力

| 谁 | 干什么 |
|---|---|
| {docker} 命令 | 把你的命令变成一次 API 请求 |
| **dockerd** | 构建镜像、管网络和数据卷 |
| **containerd** | 管容器的一生：拉镜像、解开、启动、停止 |
| **shim** | 每个容器旁边守着一个，接住它的输出，记下它的退出码 |
| **runc** | 真正去调用内核，把命名空间和 cgroup 设好，启动进程，==然后自己退出== |

为什么要有 shim？有它守着，containerd 升级、重启的时候，==容器不会跟着停==。

:::case Kubernetes「不支持 Docker」了，我的镜像还能用吗
能用。Kubernetes 从 1.24 起去掉的只是和 dockerd 对接的那段代码，因为它本来就只需要 containerd，中间多绕一层没有好处。kubelet 通过一套标准接口（CRI）直接找 containerd 或 CRI-O。镜像格式是公开标准，==用 Docker 打出来的镜像，谁都能跑==。
:::

## 限了 2 个核，为什么平均才用 40% 就变慢

先看一个反直觉的事：限额 2 核，并不是「最多同时用 2 个核」。它的意思是==每 100 毫秒，最多用掉 200 毫秒的 CPU 时间==。8 个线程一起上，25 毫秒就花光了，剩下的 75 毫秒全体罚站。

@demo ops-throttle

怎么确认是不是被限了？看容器自己的统计：

~~~bash
cat /sys/fs/cgroup/cpu.stat
nr_periods 36000          # 一共过了多少个周期
nr_throttled 9200         # 其中有多少个周期被冻住过
throttled_usec 512000000  # 加起来冻了多久
~~~

{nr_throttled} 除以 {nr_periods} 就是被限制的比例。==CPU 使用率图上看不出来，一定要单独画这条线==。

三种解决办法：

1. **提高限额**，或者干脆[不设上限，只设保底](#ops-k8s-scale)。
2. **让线程数和限额一致**。Go 从 1.25 起会自己按 cgroup 的限额设定并行数。Java 要看版本：在用 cgroup v2 的新系统上，==8u372、11.0.16、15 及以后才认得==。更老的版本会照着宿主机的 32 核去开线程。
3. 突发很短的，用 {cpu.max.burst} 允许把上个周期省下的配额攒一点。

内存就没有「等下一个周期」这回事了：超过 {memory.max}，内核先尝试回收，回收不了就[直接杀进程](#os-alloc)，退出码 137。

## 容器的网络：一根虚拟网线，一座虚拟网桥

容器有自己的网络命名空间，一开始里面什么都没有。Docker 用一对 **veth**（一根虚拟网线的两头）把它接到宿主机的网桥 {docker0} 上。看三种情况里，数据包的地址怎么变：

@demo ops-bridge

| 模式 | 是什么 | 什么时候用 |
|---|---|---|
| **bridge** | 默认，上面演示的就是 | 大多数情况 |
| **host** | 直接用宿主机的网络，不隔离 | 对网络性能要求极高，或者要监听大量端口 |
| **none** | 什么都没有 | 完全不需要网络的计算任务 |
| **container:X** | 和另一个容器共用网络 | Kubernetes 的 Pod 就是这么做的 |

:::tip 用名字互相访问，要自己建网络
默认的 {docker0} 上，容器之间只能用 IP。{docker network create} 建一个自己的网络，就自带 DNS，==可以直接用容器名访问==，隔离也更好。
:::

:::warn 防火墙没放行，端口却对全世界开着
{docker run -p 8080:80} 默认绑在==所有网卡==上。而且它的规则写在 {nat} 表里，包在到达 {ufw} 检查之前就被转走了，==ufw 里没放行也照样能访问==。只想本机用，就写 {-p 127.0.0.1:8080:80}。自己搭的 Redis 和数据库，经常就是这样不知不觉暴露出去的。
:::

## 为什么 docker stop 总要等 10 秒

{docker stop} 先给容器里的 1 号进程发 {SIGTERM}，等 10 秒，还不退就发 {SIGKILL}。每次都等满 10 秒，说明 1 号进程==根本没理会==第一个信号：

@demo ops-pid1

原因是内核对 1 号进程有特殊保护：==它没有注册处理函数的信号，一律忽略==，免得整个命名空间被误杀。普通进程收到 {SIGTERM}，什么都不写也会退出；一样的程序放进容器当了 1 号，就变得「不听话」了。

| 退出码 | 意思 |
|---|---|
| 0 | 正常结束 |
| 125 | Docker 自己出错，容器没起来 |
| 126 / 127 | 命令没有执行权限 / 找不到命令 |
| 137 | 128 + 9，被 {SIGKILL} 杀掉：==超时没退出，或者内存超限== |
| 139 | 128 + 11，段错误 |
| 143 | 128 + 15，收到 {SIGTERM} 后退出 |

## 容器里的 root，就是真的 root

默认情况下，容器里的 0 号用户和宿主机的 0 号用户==是同一个==。它没有闯祸，是因为身上被拿走了大部分特权：

- **capabilities**：root 的权力被拆成几十份，Docker 默认只给 14 份，不能改网络配置、不能挂载磁盘、不能加载内核模块。
- **seccomp**：三百多个系统调用里，默认挡掉 44 个左右的危险调用。

所以有两件事等于把钥匙交出去：

- {--privileged}：上面的限制几乎全部取消。
- 把 {/var/run/docker.sock} 挂进容器：里面的程序可以让 dockerd 再起一个特权容器，==等于拿到了宿主机的 root==。

稳妥的做法：镜像里指定普通用户；只读的根目录；{--cap-drop=ALL} 再按需加回来；{--security-opt no-new-privileges}。更进一步是打开**用户命名空间**，让里面的 root 对应外面一个什么权限都没有的普通用户。
`,
    myths: [
      { s: '容器就是一种更轻的虚拟机，里面有一个精简的 Linux 内核。', v: false, w: '容器里==没有内核==。镜像里只有文件，系统调用直接进宿主机的内核。所以在容器里敲 {uname -r}，看到的是宿主机的内核版本。' },
      { s: '给容器限制 2 个核，它在任何时刻都不会同时占用超过 2 个核。', v: false, w: '限的是每 100 毫秒的 CPU 时间总量。它可以==同时用 16 个核跑 12.5 毫秒==，然后被冻住 87.5 毫秒。' },
      { s: 'Docker 默认配置下，容器里的 root 和宿主机的 root 是同一个用户。', v: true, w: '没有打开用户命名空间时，都是 0 号用户，只是特权少了一些。一旦通过漏洞逃出来，或者挂载了宿主机的目录，==它就是 root 在操作==。' },
      { s: '容器退出码是 137，说明一定是内存超限了。', v: false, w: '137 只表示被 {SIGKILL} 杀掉。{docker stop} 等 10 秒没退出，也是 137。要看状态里的 {OOMKilled} 是不是 true，或者查内核日志。' },
    ],
    qa: [
      { lv: 3, q: '容器和虚拟机有什么区别？', a: '根本区别是==内核==：虚拟机每台有自己的内核，靠 CPU 的虚拟化功能隔开；容器共用宿主机的内核，靠命名空间和 cgroup 隔开。\n\n由此推出其他差别：\n- 启动：虚拟机要启动系统，容器只是起一个进程\n- 开销：容器几乎没有额外开销，一台机器能放更多\n- 安全：容器隔离较弱，内核漏洞可能影响所有容器\n- 灵活：虚拟机能跑不同的操作系统，容器不行', f: [
        { q: '那我在 Mac 上为什么能跑 Linux 容器？', a: 'Docker Desktop 在后台开了一台 Linux 虚拟机，容器跑在那台虚拟机里。所以 Mac 上挂载目录会慢，因为文件要==跨过虚拟机的边界==。' },
        { q: '要运行不信任的代码，用容器够安全吗？', a: '默认配置不够。至少要：非 root、去掉所有特权、只读文件系统、禁止提权、限制网络。真正多租户的场景，用 gVisor 或者 Kata、Firecracker 这类带独立内核的方案。' },
      ] },
      { lv: 3, q: '容器的底层原理是什么？', a: '一个普通进程，加三样东西：\n\n1. **命名空间**：决定看得见什么。进程号、网络、挂载点、主机名、用户等 8 种\n2. **cgroup**：决定能用多少。CPU、内存、磁盘带宽、进程数\n3. **文件系统**：镜像的各层用 overlayfs 叠起来，再用 {pivot_root} 换成它的根目录\n\n安全上再加两道：capabilities 拆分 root 的权力，seccomp 限制系统调用。', f: [
        { q: 'docker exec 是怎么进到容器里的？', a: '它没有进去，是==新起了一个进程==，用 {setns} 加入目标容器的那几个命名空间，看到的世界就和里面的进程一样了。用 {nsenter} 可以手工做同样的事，而且可以只加入网络那一个，这样就能用宿主机上的 tcpdump 抓容器的包。' },
        { q: 'chroot 和 pivot_root 有什么区别？', a: '{chroot} 只改了这个进程看路径的起点，旧的根还在挂载树上，有特权的进程有办法跳出去。{pivot_root} 是在新的挂载命名空间里==把整个根换掉，再把旧的卸载==，从里面就没有路能回去了。' },
        { q: '容器里敲 free，为什么看到的是整台机器的内存？', a: '{free} 读的是 {/proc/meminfo}，这个文件没有被命名空间隔开。要看自己的限额，读 {/sys/fs/cgroup/memory.max}。有的平台用 lxcfs 挂一个假的 {/proc/meminfo} 进去，让老程序也能看到正确的数。' },
      ] },
      { lv: 3, q: '容器的 CPU 平均使用率只有 40%，接口却时不时变慢，可能是什么原因？', a: '很可能是==被 CPU 限额冻住了==。限额按 100 毫秒一个周期结算，线程多的程序会在前十几毫秒把配额用完，剩下的时间全体停下。监控图是一分钟平均，看起来就很空闲。\n\n确认：看 {cpu.stat} 里的 {nr_throttled}。\n\n解决：提高或去掉上限；让线程数和限额匹配；把集中的计算打散。', f: [
        { q: '为什么垃圾回收特别容易触发它？', a: '回收时会同时启动很多个线程，数量按看到的核数来定。如果它以为有 32 个核，就开十几个线程一起跑，==瞬间把配额吃光==，本来几毫秒的停顿变成上百毫秒。所以要用认得容器限额的版本，或者手工指定线程数。' },
        { q: '去掉 CPU 上限，会不会把别人挤死？', a: '不会饿死。CPU 是可以压缩的资源，别的容器有自己的保底份额，大家都抢的时候内核==按份额分==。没人抢的时候多用一点，不浪费。内存就不一样了，必须设上限。' },
      ] },
      { lv: 2, q: 'docker stop 为什么要等 10 秒才停？怎么改？', a: '因为 1 号进程没有处理 {SIGTERM}，等满 10 秒才被强杀。常见两种原因：\n\n1. 启动脚本最后一行没写 {exec}，==1 号是 shell，它不会把信号转给程序==\n2. 程序自己是 1 号，但没有注册处理函数，内核直接忽略了\n\n改法：脚本里用 {exec 程序}；{CMD} 写成 JSON 数组的形式；程序里处理 {SIGTERM}，停止接新请求、做完手上的、再退出。', f: [
        { q: '加一个 tini 当 1 号进程，解决了什么？', a: '两件事：把信号转发给真正的程序，而程序不是 1 号，默认动作恢复生效；收养并回收[僵尸进程](#os-process)。但它==不会让退出变优雅==，手上的请求照样会断，该写的处理函数还是要写。' },
        { q: 'Kubernetes 里也是 10 秒吗？', a: '默认 30 秒，由 {terminationGracePeriodSeconds} 决定，而且先执行 preStop，时间算在一起。还有一个坑：==摘流量和发信号是同时进行的==，所以要在 preStop 里先等几秒，见[发布与回滚](#ops-release)。' },
      ] },
      { lv: 2, q: '容器怎么访问外网？外面又怎么访问容器？', a: '**出去**：容器的默认网关是网桥，包到了宿主机，在出口做源地址转换（MASQUERADE），换成宿主机的 IP；回来的包按连接记录换回去。\n\n**进来**：{-p 8080:80} 加了一条目的地址转换（DNAT）规则，访问宿主机 8080 的包，目的地址改成容器的 IP 和 80 端口。\n\n**互访**：同一个网桥上的容器直接按 MAC 地址转发，不改地址。', f: [
        { q: '容器里访问 localhost，能连上宿主机的服务吗？', a: '不能。容器有自己的网络命名空间，localhost 是==它自己==。可以访问网桥的地址，或者用 {host.docker.internal}（Linux 上要加 {--add-host=host.docker.internal:host-gateway}）。宿主机上的服务也不能只监听 127.0.0.1。' },
        { q: '用 host 网络有什么好处和坏处？', a: '省掉了网桥和地址转换，延迟低一点。坏处是端口会冲突，一台机器只能起一个；也没有隔离，==容器能看到宿主机的所有网卡==。' },
      ] },
      { lv: 2, q: '把 docker.sock 挂进容器，有什么风险？', a: '谁能访问它，谁就能指挥 dockerd，而 dockerd 是 root。容器里的程序可以让它==再起一个特权容器，把宿主机的根目录挂进去==，于是想改什么改什么。等于直接给了宿主机的 root。\n\n很多流水线为了在容器里构建镜像会这么做，更好的选择是不需要守护进程的构建工具，例如 rootless 模式的 BuildKit、Buildah。', f: [
        { q: '那 --privileged 呢？', a: '也差不多：特权全开，能直接访问宿主机的设备，把磁盘挂载进来就能改。它只该用在你完全信任的系统组件上。需要某一项能力时，用 {--cap-add} 单独加那一项。' },
      ] },
      { lv: 1, q: 'Docker、containerd、runc 是什么关系？', a: '从上往下三层：Docker 面向人，提供命令行、构建、网络；containerd 面向平台，管镜像和容器的生命周期；runc 最底层，按照 OCI 标准的一份配置，==调用内核把容器建出来就退出==。\n\nKubernetes 不需要最上面那层，直接通过 CRI 用 containerd。', f: [
        { q: 'dockerd 重启，正在跑的容器会停吗？', a: '默认会：dockerd 正常退出时会把容器一起停掉。打开 {live-restore} 之后就不会了。底层能做到这一点，靠的是 shim：容器的父进程是它，不是 dockerd。' },
      ] },
    ],
    refs: [
      ['namespaces(7)：八种命名空间', 'https://man7.org/linux/man-pages/man7/namespaces.7.html'],
      ['pid_namespaces(7)：1 号进程与信号', 'https://man7.org/linux/man-pages/man7/pid_namespaces.7.html'],
      ['内核文档：cgroup v2（cpu.max、memory.max）', 'https://docs.kernel.org/admin-guide/cgroup-v2.html'],
      ['内核文档：CPU 带宽控制', 'https://docs.kernel.org/scheduler/sched-bwc.html'],
      ['Docker 文档：docker stop', 'https://docs.docker.com/reference/cli/docker/container/stop/'],
      ['Docker 文档：端口发布与安全提醒', 'https://docs.docker.com/engine/network/port-publishing/'],
      ['Docker 文档：防火墙与 ufw', 'https://docs.docker.com/engine/network/packet-filtering-firewalls/'],
      ['Docker 文档：seccomp 默认配置', 'https://docs.docker.com/engine/security/seccomp/'],
      ['Go 1.25 发布说明：认得容器的 CPU 限额', 'https://go.dev/doc/go1.25'],
      ['Kubernetes 文档：cgroup v2 与 Java 的版本要求', 'https://kubernetes.io/docs/concepts/architecture/cgroups/'],
      ['Kubernetes 文档：容器运行时与 dockershim', 'https://kubernetes.io/docs/setup/production-environment/container-runtimes/'],
    ],
  });

  /* ---------- 造一个容器 ---------- */
  CS.demo('ops-make', {
    title: '一个普通进程，一步步变成容器', size: [980, 470], minW: 740,
    intro: '左边的表：同一台机器，宿主机看到什么，这个进程看到什么。最后一列变绿，就是隔开了。',
    setup(s) {
      s.n.cmd = s.text(30, 34, '$ ./server', { size: 16.5, mono: true, weight: 700, anchor: 'start' }); const t = s.table(24, 82, { title: '看到的世界', cols: [{ w: 108, t: '看什么', mono: false }, { w: 178, t: '宿主机', mono: false }, { w: 252, t: '这个进程', mono: false }], min: 6, rh: 44, size: 15 }); s.d.r = [['文件', '整个硬盘'], ['进程', '312 个'], ['主机名', 'host-7'], ['网卡', 'eth0 10.0.0.7'], ['能用多少', '32 核，128 GB'], ['root 能做', '所有事情']].map(([a, b]) => t.add([a, b, b])); s.iso = (i, v) => { s.d.r[i].put(2, v); s.d.r[i].tone('green'); };
      s.panel(596, 56, 364, 304, '宿主机'); s.host(654, 128, 'gear', { label: 'sshd' }); s.host(654, 236, 'db', { label: '数据库' }); s.n.wall = s.box(826, 196, 236, 236, { label: '', tone: 'gray', dash: true, r: 14 }).set({ o: 0.25 }); s.n.p = s.host(826, 128, 'gear', { label: '我们的程序', tone: 'blue', k: 1.15 }); s.n.pid = s.text(826, 190, 'PID 48213', { size: 14, mono: true }); s.box(778, 396, 364, 44, { label: '同一个 Linux 内核', tone: 'purple', size: 16 }); s.d.k = 0; s.tag = async t => { const i = s.d.k++, c = s.chip(772 + (i % 2) * 108, 213 + Math.floor(i / 2) * 28, t, { tone: 'green', size: 13.5, w: 100 }); if (!s.instant) await c.pop(); s.n.wall.set({ o: Math.min(1, 0.3 + s.d.k * 0.12) }); }; s.cmd = x => s.n.cmd.label('$ ' + x);
    },
    steps: [
      { t: '起点：一个再普通不过的进程', d: '它看得见整个硬盘、所有的进程，想用多少 CPU 就用多少。现在它和宿主机==看到的完全一样==。', async run(s) { if (!s.instant) await s.n.p.pulse(1); } },
      { t: '换掉根目录', d: '先进入新的挂载命名空间，再用 {pivot_root} 把根目录换成镜像解开的那个文件夹，旧的卸载掉。从此它眼里的 {/} 就是镜像里的内容，==外面的文件对它来说不存在==。', async run(s) { s.cmd('unshare --mount … pivot_root . old && umount -l old'); await s.tag('Mount'); s.iso(0, '只有镜像里的文件'); } },
      { t: '看不见别的进程', d: '新的 PID 命名空间，第一个进程编号是 1。在宿主机上它仍然是 48213，==同一个进程，两个编号==。', async run(s) { s.cmd('unshare --pid --fork --mount-proc'); await s.tag('PID'); s.iso(1, '只有 1 个，编号是 1'); s.n.pid.label('外面 48213，里面 1'); } },
      { t: '有自己的名字', d: 'UTS 管主机名，IPC 管共享内存和信号量。', async run(s) { s.cmd('unshare --uts --ipc … hostname web-1'); await s.tag('UTS'); await s.tag('IPC'); s.iso(2, 'web-1'); } },
      { t: '有自己的网卡和端口', d: '新的网络命名空间里一开始只有一个没启用的 {lo}。用一对虚拟网线接到网桥上，再配一个地址。==每个容器都能用 80 端口，互不冲突==。', async run(s) { s.cmd('ip link add veth0 type veth peer name eth0 netns 48213'); await s.tag('Network'); s.iso(3, 'eth0 172.17.0.2'); } },
      { t: '限制能用多少', d: '到这里都是「看不见」，这一步才是「不许多用」。把进程号写进一个 cgroup，再写上限：每 100 毫秒最多用 100 毫秒 CPU，内存最多 512 MB。', async run(s) { s.cmd('echo "100000 100000" > cpu.max; echo 512M > memory.max'); await s.tag('cgroup'); s.iso(4, '1 核，512 MB'); } },
      { t: '收走 root 的特权', d: '它可能是以 root 身份运行的。只留 14 种必要的特权，再挡掉一批危险的系统调用：==不能挂载磁盘，不能改网络，不能加载内核模块==。', async run(s) { s.cmd('drop capabilities + seccomp'); await s.tag('seccomp'); s.iso(5, '只剩 14 种特权'); } },
      { t: '合起来，就叫「容器」', d: '内核里从头到尾没有「容器」这个对象。在宿主机上 {ps} 一看，它还是那个 48213 号进程，==杀掉它，容器就没了==。系统调用照样直接进同一个内核。', async run(s) { s.cmd('docker run --cpus=1 -m 512m myapp   # 上面这些，一条命令做完'); s.n.wall.tone('green').set({ o: 1 }); if (!s.instant) await s.n.p.pulse(2); } },
    ],
  });

  /* ---------- CPU 限额 ---------- */
  const thr = (L, T, W) => { const Q = L * 100, cap = Math.min(Q, T * 100), seg = []; let left = W, p = 0; while (left > 1e-9 && p < 400) { const use = Math.min(left, cap), run = use / T; left -= use; seg.push({ p, run, stop: left > 1e-9 && run < 100 - 1e-9 }); p++; } const z = seg[seg.length - 1]; return { seg, done: z.p * 100 + z.run, free: W / T, avg: W / (L * 1000), freeze: seg.some(x => x.stop) ? 100 - Q / T : 0, hit: seg.filter(x => x.stop).length }; };
  CS.demo('ops-throttle', {
    type: 'widget', model: thr, title: '每 100 毫秒发一次配额，花光就罚站',
    intro: '每秒来一个要做计算的请求，活儿平均分给所有线程。宿主机有 32 个核，没有别人来抢。绿色在跑，红色是整个容器被冻住。',
    mount(root, { controls }) {
      const LL = [0.5, 1, 2, 4, 8], TT = [1, 2, 4, 8, 16], WW = [100, 200, 400, 800, 1600], v = {}, S = CS.S, W = 940, X0 = 82, px = (W - X0 - 12) / 1000, svg = S('svg', { role: 'img', 'aria-label': '每个线程的运行时间线' }), stage = el('div.d-stage', { style: { border: '1px solid var(--rule)', borderRadius: '8px' } }, el('div.d-svg', svg)), bar = el('div.d-panel'), grid = el('div.w-grid', { style: { margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }), ms = x => Math.round(x) + ' 毫秒'; stage.style.setProperty('--minw', '660px');
      const draw = () => {
        const L = LL[v.l], T = TT[v.t], C = WW[v.w], R = thr(L, T, C), H = 246, top = 24, lh = 176 / T; svg.textContent = ''; svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H); const txt = (x, y, t, o) => { const e = S('text', Object.assign({ x, y, 'font-size': 13 }, o), svg); e.textContent = t; };
        for (let p = 0; p <= 10; p++) { S('path', { d: 'M' + (X0 + p * 100 * px) + ' ' + (top - 6) + 'V' + (top + 184), stroke: 'var(--rule)', 'stroke-width': 1.2 }, svg); txt(X0 + p * 100 * px, H - 14, p * 100 + (p === 10 ? ' 毫秒' : ''), { 'text-anchor': p === 10 ? 'end' : 'middle', class: 'mut' }); } txt(8, top + 92, T + ' 个线程', { class: 'mut' });
        R.seg.filter(x => x.p < 10).forEach(x => { const a = X0 + x.p * 100 * px, g = S('g', { class: 't-green' }, svg); for (let i = 0; i < T; i++) S('rect', { x: a, y: top + i * lh + 1, width: Math.max(1.5, x.run * px), height: Math.max(3, lh - 2.5), rx: Math.min(4, lh / 4), style: 'fill:var(--e);opacity:.85' }, g); if (x.stop) { const r = S('g', { class: 't-red' }, svg), w = (100 - x.run) * px; S('rect', { x: a + x.run * px, y: top, width: w - 1, height: 176, style: 'fill:var(--f);opacity:.9' }, r); if (w > 44) { const e = S('text', { x: a + x.run * px + w / 2, y: top + 93, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700 }, r); e.textContent = '冻住'; } } });
        if (R.done <= 1000) { const x = X0 + R.done * px; S('path', { d: 'M' + x + ' ' + (top - 12) + 'V' + (top + 190), stroke: 'var(--ink)', 'stroke-width': 2.5 }, svg); txt(Math.min(x + 6, W - 60), top - 6, '做完', { 'font-weight': 700 }); }
        const over = C > L * 1000; grid.textContent = ''; [['这个请求用了', over ? '一秒做不完' : ms(R.done)], ['不限额的话', ms(R.free)], ['平均 CPU 使用率', over ? '100%' : Math.round(R.avg * 100) + '%'], ['每个周期冻住多久', R.freeze ? ms(R.freeze) : '没有冻住']].forEach(([a, b]) => grid.append(el('div.w-cell', el('span', a), el('b', { style: { color: a[0] === '每' && R.freeze ? 'var(--bad)' : '' } }, b))));
        msg.innerHTML = CS.inline(over ? '一秒最多只有 ' + L * 1000 + ' 毫秒的 CPU 时间，这个请求要 ' + C + ' 毫秒，==活儿越积越多==。这是真的不够用，要加限额。' : R.freeze ? '监控上看，平均只用了 **' + Math.round(R.avg * 100) + '%**，' + (R.avg < 0.6 ? '好像很空闲' : '不算低') + '。可是 ' + T + ' 个线程一起跑，' + ms(L * 100 / T) + '就把一个周期的配额花光，接下来 ' + ms(R.freeze) + '==整个容器都停着==，健康检查和别的请求也一起等。' : T <= L ? '线程数没有超过限额，配额怎么也花不完，==从来不会被冻住==。' + (R.free > 150 ? '这个请求自己慢一些，但不会连累别人。' : '') : '活儿很少，在配额用完之前就做完了，没有被冻住。');
      };
      controls(bar, [{ type: 'range', key: 'l', label: '限额', min: 0, max: 4, value: 2, fmt: x => LL[x] + ' 核' }, { type: 'range', key: 't', label: '一起跑的线程', min: 0, max: 4, value: 3, fmt: x => TT[x] + ' 个' }, { type: 'range', key: 'w', label: '一个请求要多少 CPU', min: 0, max: 4, value: 3, fmt: x => WW[x] + ' 毫秒' }], v, draw); root.append(stage, bar, grid, msg); draw();
    },
  });

  /* ---------- 网桥 ---------- */
  CS.demo('ops-bridge', {
    title: '一个包，进出容器时地址怎么变', size: [980, 496], minW: 740,
    options: [{ key: 'k', label: '方向', choices: [['out', '容器访问外网'], ['in', '外面访问容器'], ['peer', '两个容器互访']] }],
    setup(s, o) {
      s.panel(20, 20, 640, 262, '宿主机'); s.panel(40, 56, 170, 210, '容器 A', { tone: 'blue' }); s.n.a = s.host(125, 122, 'gear', { label: o.k === 'in' ? 'nginx :80' : '程序', tone: 'blue' }); s.text(125, 204, '172.17.0.2', { size: 14.5, mono: true, weight: 600 }); s.n.br = s.box(330, 150, 150, 62, { label: 'docker0 网桥', sub: '172.17.0.1', tone: 'green', size: 15 }); s.n.nat = s.box(500, 96, 130, 50, { label: 'nat 规则', tone: 'gray', size: 15 }); s.n.eth = s.box(596, 196, 104, 58, { label: 'eth0', sub: '10.0.0.7', tone: 'gray', size: 15 });
      if (o.k === 'peer') { s.panel(440, 56, 170, 210, '容器 B', { tone: 'orange' }); s.n.nat.remove(); s.n.eth.remove(); s.n.b = s.host(525, 122, 'db', { label: 'redis :6379', tone: 'orange' }); s.text(525, 204, '172.17.0.3', { size: 14.5, mono: true, weight: 600 }); s.link([406, 150], [440, 150], { label: '' }); } else { s.link(s.n.br, s.n.nat); s.link(s.n.nat, s.n.eth); s.n.w = s.host(860, 130, o.k === 'out' ? 'cloud' : 'user', { label: o.k === 'out' ? '网站' : '用户', tone: 'orange', k: 1.2 }); s.text(860, 198, o.k === 'out' ? '203.0.113.10:443' : '198.51.100.20', { size: 14.5, mono: true, weight: 600 }); s.link([648, 190], [822, 146]); }
      s.link([210, 150], [255, 150]); s.d.tb = s.table(20, 322, { title: '包头上的地址', cols: [{ w: 250, t: '走到哪', mono: false }, { w: 220, t: '源地址' }, { w: 220, t: '目的地址' }, { w: 250, t: '发生了什么', mono: false }], min: 3, rh: 33, size: 14.5 });
      s.row = (a, b, c, d, t) => { if (s.d.tb.rows.length > 2) { const r = s.d.tb.rows.map(x => x.vals || null); s.d.tb.clear(); (s.d.keep || []).slice(-2).forEach(x => s.d.tb.add(x[0], { tone: x[1] })); } const v = [a, b, c, d]; (s.d.keep = s.d.keep || []).push([v, t]); s.d.tb.add(v, { tone: t }); };
    },
    steps: o => {
      const A = '172.17.0.2', H = '10.0.0.7'; const go = (s, a, b, l, t, ms) => s.fly(a, b, { label: l, tone: t || 'blue', ms: ms || 560 });
      if (o.k === 'out') return [
        { t: '目的地址不在本网段，交给网关', d: '容器里的路由表写着：默认走 {172.17.0.1}，也就是网桥。包穿过虚拟网线，到了宿主机这一侧。', async run(s) { await go(s, s.n.a, s.n.br, '请求'); s.row('离开容器', A + ':40000', '203.0.113.10:443', '原样', 'blue'); } },
        { t: '出门之前，换掉源地址', d: '{172.17.0.2} 是私有地址，外面不认识，就算发出去也收不到回信。宿主机在出口做 **MASQUERADE**：==源地址换成自己的 10.0.0.7==，并且记下这条连接。', async run(s) { await go(s, s.n.br, s.n.nat, '请求'); s.n.nat.tone('yellow').label('MASQUERADE'); if (!s.instant) await s.n.nat.pulse(1); await go(s, s.n.nat, s.n.eth, '请求', 'yellow'); s.row('离开宿主机', H + ':40000', '203.0.113.10:443', '源地址换了', 'yellow'); await go(s, s.n.eth, s.n.w, '请求', 'yellow', 800); } },
        { t: '回来的包，按记录换回去', d: '网站以为自己在和 {10.0.0.7} 说话。回包到了宿主机，查连接记录，==把目的地址换回容器的地址==，再送进网桥。容器什么都不知道。', async run(s) { await go(s, s.n.w, s.n.eth, '回复', 'orange', 800); s.row('回到宿主机', '203.0.113.10:443', H + ':40000', '查连接记录', 'orange'); await go(s, s.n.eth, s.n.br, '回复', 'orange'); await go(s, s.n.br, s.n.a, '回复', 'orange'); s.row('回到容器', '203.0.113.10:443', A + ':40000', '目的地址换回来', 'green'); } }];
      if (o.k === 'in') return [
        { t: 'docker run -p 8080:80 做了什么', d: '在宿主机的 {nat} 表里加了一条规则：==目的端口是 8080 的包，目的地址改成 172.17.0.2:80==。', async run(s) { s.n.nat.tone('yellow').label('DNAT'); if (!s.instant) await s.n.nat.pulse(1); } },
        { t: '用户访问宿主机的 8080', d: '包到达宿主机时，目的地址还是 {10.0.0.7:8080}。', async run(s) { await go(s, s.n.w, s.n.eth, '请求', 'orange', 800); s.row('到达宿主机', '198.51.100.20:51000', H + ':8080', '原样', 'orange'); } },
        { t: '还没进防火墙，就被改了目的地', d: '**DNAT** 发生得很早，改完以后这个包就不是「给宿主机的」，而是「路过的」。ufw 检查的是给宿主机的包，==所以根本没看到它==。', async run(s) { await go(s, s.n.eth, s.n.nat, '请求', 'yellow'); s.row('改过目的地址', '198.51.100.20:51000', A + ':80', 'DNAT', 'yellow'); await go(s, s.n.nat, s.n.br, '请求', 'yellow'); await go(s, s.n.br, s.n.a, '请求', 'yellow'); } },
        { t: '回复时，再换回来', d: '容器回的包源地址是 {172.17.0.2:80}，经过宿主机时被换回 {10.0.0.7:8080}。用户看到的始终是同一个地址，连接才对得上。', async run(s) { await go(s, s.n.a, s.n.br, '回复', 'blue'); await go(s, s.n.br, s.n.eth, '回复', 'blue'); s.row('离开宿主机', H + ':8080', '198.51.100.20:51000', '源地址换回来', 'green'); await go(s, s.n.eth, s.n.w, '回复', 'green', 800); } }];
      return [
        { t: 'A 要连 172.17.0.3', d: '目的地址在==同一个网段==，不用找网关，直接用 ARP 问：谁是 {172.17.0.3}？', async run(s) { await go(s, s.n.a, s.n.br, 'ARP：谁是 .3', 'yellow', 700); await go(s, s.n.br, s.n.b, 'ARP：谁是 .3', 'yellow', 700); s.row('问路', 'A 的 MAC', '广播', '网桥发给所有人', 'yellow'); await go(s, s.n.b, s.n.br, '是我', 'orange'); await go(s, s.n.br, s.n.a, '是我', 'orange'); } },
        { t: '网桥就是一台虚拟的交换机', d: '它记得每个 MAC 地址接在哪根网线上，==直接转过去，地址一个都不改==。没有 NAT，对方看到的就是 A 的真实地址。', async run(s) { await go(s, s.n.a, s.n.br, 'GET key', 'blue'); await go(s, s.n.br, s.n.b, 'GET key', 'blue'); s.row('A 到 B', A + ':41000', '172.17.0.3:6379', '原样，不改地址', 'blue'); await go(s, s.n.b, s.n.br, 'value', 'orange'); await go(s, s.n.br, s.n.a, 'value', 'orange'); s.row('B 到 A', '172.17.0.3:6379', A + ':41000', '原样，不改地址', 'orange'); } },
        { t: '可是容器重启，地址就变了', d: '写死 IP 迟早要出事。自己建一个网络，Docker 会提供 DNS，直接用 {redis} 这个名字访问。Kubernetes 里则是用 [Service](#ops-k8s-net)。', async run(s) { s.row('更好的写法', '用名字', 'redis:6379', '自建网络自带 DNS', 'green'); if (!s.instant) await s.n.b.pulse(1); } }];
    },
  });

  /* ---------- 1 号进程 ---------- */
  CS.demo('ops-pid1', {
    title: '同样是 docker stop，四种下场', size: [980, 420], minW: 720,
    options: [{ key: 'k', label: '1 号进程是谁', choices: [['sh', '启动脚本'], ['none', '程序，没处理信号'], ['ok', '程序，处理了信号'], ['tini', '加一个 tini']] }],
    setup(s, o) {
      s.n.d = s.host(76, 130, 'user', { label: 'docker stop', k: 1.15 }); s.panel(190, 24, 480, 270, '容器'); const two = o.k === 'sh' || o.k === 'tini'; s.n.p1 = s.box(two ? 300 : 430, 130, 178, 72, { label: o.k === 'sh' ? 'start.sh' : o.k === 'tini' ? 'tini' : 'node', sub: 'PID 1', tone: 'purple', size: 17 }); if (two) { s.n.p7 = s.box(556, 130, 178, 72, { label: 'node', sub: 'PID 7', tone: 'blue', size: 17 }); s.link(s.n.p1, s.n.p7); } s.n.app = two ? s.n.p7 : s.n.p1; s.d.q = [0, 1, 2].map(i => s.chip(350 + i * 82, 240, '请求 ' + (i + 1), { tone: 'orange', size: 14, w: 74 })); s.text(300, 245, '正在处理', { size: 13.5, cls: 'mut', anchor: 'end' });
      s.panel(700, 24, 260, 270, '过了多久'); s.n.t = s.text(830, 138, '0 秒', { size: 40, weight: 700 }); s.n.why = s.text(830, 190, '', { size: 15, weight: 600 }); s.n.res = s.text(490, 344, '', { size: 21, weight: 700 }); s.n.res2 = s.text(490, 382, '', { size: 15.5, cls: 'mut' }); s.count = async (to, t) => { for (let i = 1; i <= to; i++) { s.n.t.label(i + ' 秒'); await s.wait(170); } s.n.why.label(t); };
    },
    steps: o => {
      const term = s => s.fly(s.n.d, s.n.p1, { label: 'SIGTERM', tone: 'yellow', ms: 800 }), kill = async s => { await s.fly(s.n.d, s.n.p1, { label: 'SIGKILL', tone: 'red', ms: 600 }); s.n.p1.tone('red'); if (s.n.p7) s.n.p7.tone('red'); s.d.q.forEach(c => c.tone('red')); s.n.res.label('退出码 137，三个请求全断了').tone('red'); s.n.res2.label('128 + 9：被强制杀掉'); if (!s.instant) await s.n.app.shake(); };
      const wait = { t: '等满 10 秒', d: 'Docker 以为它在收尾，耐心地等着。其实==什么都没有发生==：新请求照样进来，正在处理的照样在处理。', async run(s) { await s.count(10, '还是没反应'); s.n.why.tone('red'); } }, end = { t: '强制杀掉', d: '1 号进程一死，内核把这个命名空间里==所有进程一起杀掉==。正在处理的请求没有机会收尾，用户看到连接被断开。', run: kill };
      if (o.k === 'sh') return [
        { t: '启动脚本成了 1 号', d: '镜像里写的是 {CMD ["./start.sh"]}，脚本最后一行是 {node server.js}。于是 shell 当了 1 号，==真正的程序只是它的子进程==。', async run(s) { if (!s.instant) await s.n.p1.pulse(1); } },
        { t: '信号发给了 shell', d: 'shell 没有注册 {SIGTERM} 的处理函数，又是 1 号进程，==内核直接忽略==。它也不会帮忙转给 node，node 完全不知道要停了。', async run(s) { await term(s); s.n.why.label('没有人理会'); } }, wait, end,
        { t: '只要加四个字母', d: '脚本最后一行改成 {exec node server.js}：==shell 把自己变成 node==，进程号不变，node 就是 1 号了。切到「处理了信号」看看。', async run() {} }];
      if (o.k === 'none') return [
        { t: '程序自己就是 1 号', d: '用了 {CMD ["node", "server.js"]}，没有 shell 挡在前面。可是代码里==没有处理 SIGTERM==。', async run(s) { if (!s.instant) await s.n.p1.pulse(1); } },
        { t: '在自己电脑上会退，在容器里不会', d: '普通进程收到 {SIGTERM}，什么都不写，默认动作就是退出。可是 1 号进程受内核保护，==没有注册过的信号直接丢掉==。', async run(s) { await term(s); s.n.why.label('内核忽略了它'); } }, wait, end];
      if (o.k === 'ok') return [
        { t: '程序是 1 号，也注册了处理函数', d: '代码里写了收到 {SIGTERM} 该做什么：不再接新的请求，做完手上的，关掉数据库连接，退出。', async run(s) { if (!s.instant) await s.n.p1.pulse(1); } },
        { t: '收到信号，开始收尾', d: '==先停止接新请求==，已经在处理的三个继续做完。', async run(s) { await term(s); s.n.p1.tone('yellow').label('node：收尾中'); for (let i = 0; i < 3; i++) { await s.wait(300); s.d.q[i].tone('green'); } s.n.t.label('1 秒'); s.n.why.label('请求都做完了'); } },
        { t: '自己退出', d: '全程不到 2 秒，==没有一个请求被打断==。发布几十台机器的时候，每台省下 8 秒也很可观。', async run(s) { s.n.p1.tone('green').label('node：已退出'); s.n.t.label('2 秒'); s.n.res.label('退出码 0，一个请求都没断').tone('green'); s.n.res2.label('这就叫优雅退出'); } }];
      return [
        { t: '让一个极小的程序来当 1 号', d: '{docker run --init} 会在前面放一个 **tini**。它只做两件事：转发信号，回收僵尸进程。', async run(s) { if (!s.instant) await s.n.p1.pulse(1); } },
        { t: 'tini 把信号转给 node', d: 'node 现在是 7 号，不受特殊保护，==默认动作恢复生效==：立刻退出。', async run(s) { await term(s); await s.fly(s.n.p1, s.n.p7, { label: 'SIGTERM', tone: 'yellow', ms: 600 }); s.n.p7.tone('gray').label('node：已退出'); s.n.t.label('1 秒'); s.n.why.label('马上就停了'); } },
        { t: '快是快了，但是不优雅', d: '退出得干脆，手上的三个请求也一起断了。所以 tini 解决的是「停不下来」，==想做到不断请求，程序里的处理函数还是得写==。', async run(s) { s.d.q.forEach(c => c.tone('red')); s.n.res.label('退出码 143，请求还是断了').tone('yellow'); s.n.res2.label('128 + 15：收到 SIGTERM 后退出'); } }];
    },
  });
})();
