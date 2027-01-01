(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'ops-iac', line: 'D', no: 10, freq: 2,
    name: '基础设施即代码与 GitOps', short: 'IaC 与 GitOps', en: 'Infrastructure as Code & GitOps', kw: 'IaC Terraform OpenTofu HCL plan apply state 状态文件 状态锁 漂移 drift 幂等 idempotent Ansible 声明式 命令式 GitOps Argo CD Flux selfHeal prune 自愈 Helm Kustomize chart overlay moved import prevent_destroy 不可变基础设施 雪花服务器',
    sum: '把服务器和配置也写成代码，放进 Git，让机器自己对照。',
    lead: '线上的环境是谁、在什么时候、点了哪些按钮建起来的？如果没人说得清，那它坏了就再也建不出第二份。这一站把==整个环境变成一份可以审查、可以重放的文本==，再让集群自己盯着这份文本。',
    tldr: [
      '手工点出来的环境叫**雪花服务器**：每一台都独一无二，坏了没法重建。',
      '**声明式**写「要什么」，**命令式**写「怎么做」。声明式跑多少遍，结果都一样。',
      '**幂等**：执行一次和执行一百次，==结果相同==。自动化脚本的基本要求。',
      'Terraform 对照三样东西：代码、状态文件、真实世界。先 {plan} 看清楚，再 {apply} 动手。',
      '{+} 新建，{~} 原地改，{-} 删除，{-/+} ==先删再建==。数据库出现 {-/+}，先停下。',
      '**状态文件**是代码和云资源的对应关系，里面有明文密码：==放远程、加锁、开版本历史，绝不进 Git==。',
      '**GitOps**：Git 里写什么，集群就是什么。由集群里的代理==主动来拉==，不断对照。',
      'Argo CD 默认约 2～3 分钟看一次 Git；==自动改回手工修改、自动删除多余资源，都要另外打开==。',
    ],
    body: String.raw`
## 手工点出来的环境，没有第二份

想象一台服务器，两年里有五个人登录上去改过东西：装过一个库，改过一行内核参数，临时开过一个端口。它跑得好好的，但是==没有人能再造出一台一样的==。这种机器叫**雪花服务器**：每一片都独一无二。

**基础设施即代码**（IaC）的办法是：把机器、网络、数据库、权限都写成文本，放进 Git。改环境就是改文本，于是代码有的好处它都有了：能审查、能回看历史、能重放出一个一样的。

| | 命令式 | 声明式 |
|---|---|---|
| 写的是 | 怎么做：先建网络，再开机器 | 要什么：3 台机器，开 443 端口 |
| 谁来算步骤 | 你 | 工具：对比==现在和想要的==，算出差多少 |
| 再跑一遍 | 可能重复，可能报错 | 没有差别，就什么都不做 |
| 代表 | Shell 脚本 | Terraform、Kubernetes 的 YAML |

**Ansible** 在两者中间：任务按顺序写，但是每个任务大多写的是目标状态，比如「这个目录要存在」。

### 幂等：跑多少遍，结果都一样

自动化一定会重跑：网络断了要重试，新来的机器要补跑，上次跑到一半失败了。如果跑第二遍会出错，这个脚本就==只能用一次==。

@demo ops-idem

## Terraform：先看计划，再动手

流程只有四步：写代码 → {plan} 看它打算做什么 → 让同事审查 → {apply} 执行。

关键在于它同时对照==三样东西==：

- **代码**：你想要什么。
- **状态文件**：它记得自己建过什么，代码里的 {web} 对应云上的哪一台。
- **真实世界**：云上现在到底是什么样。

@demo ops-tf

| 符号 | 意思 | 看到它时 |
|---|---|---|
| {+} | 新建 | 多出来的，是你想要的吗 |
| {~} | 原地修改 | 查一下要不要重启 |
| {-} | 删除 | 停下来，再读一遍 |
| {-/+} | ==先删掉，再新建== | 数据库、磁盘出现它，==千万别点确定== |
| {+/-} | 先建新的，再删旧的 | 比上一个安全，但两个会同时存在一会儿 |

:::warn 一个小改动，为什么要删了重建
有些属性，云厂商==建好以后就不许改==，比如机器用的系统镜像、数据库磁盘加不加密。Terraform 没有别的办法，只能删了重建，并在那一行标上 {forces replacement}。对网站机器无所谓，==对数据库就是灾难==。

保险绳是 {prevent_destroy = true}：计划里只要会删它，就直接报错。但它写在这个资源的代码块里，==如果把整个代码块删掉，保险绳也一起没了==。
:::

### 状态文件：最不起眼，也最要命

- **丢了会怎样**：它以为自己什么都没建过，==打算全部新建一遍==。
- **不能放进 Git**：里面有明文的数据库密码；而且两个人各拿一份旧的，会互相覆盖。
- **放在哪**：远程的对象存储，打开版本历史，误删还能找回来。
- **加锁**：两个人同时 {apply} 会把它写坏。S3 现在可以直接用锁文件（{use_lockfile = true}），以前配 DynamoDB 的办法在 Terraform 里已经标记为过时。
- **拆小**：网络、数据库、应用分成几份，各管各的。一份文件管所有东西，改错一行就可能波及全部，{plan} 也会慢得让人不想看。

:::deep Terraform 和 OpenTofu 是什么关系
2023 年 8 月，HashiCorp 把 Terraform 的许可证从开源的 MPL 换成了 BSL，限制拿它做竞争产品。社区从最后一个开源版本分出了 **OpenTofu**，由 Linux 基金会托管，2025 年 4 月进入 CNCF。

两边的语法和用法绝大部分相同，但已经各自加了新东西，比如 OpenTofu 支持==加密状态文件==。对一般公司来说，继续用 Terraform 也没有问题；选哪个，看团队和法务的意见。
:::

### 配置漂移：有人绕过代码改了线上

半夜救火，有人在控制台手动开了一个端口。代码不知道这件事，这叫**漂移**。三种处理办法：

1. **改回去**：再 {apply} 一次，以代码为准。
2. **认下来**：这个改动是对的，就把代码改成和线上一样。
3. **不管它**：这个值本来就该由别人改（比如自动伸缩的副本数），在 {ignore_changes} 里写明。

怎么及时发现？定时跑一次 {plan -detailed-exitcode}：退出码 0 是一致，==2 是有差别==，1 是出错。

## GitOps：让集群自己来对照 Git

Kubernetes 本来就是[一群不停对账的循环](#ops-k8s)。GitOps 往前再走一步：==Git 仓库是唯一的标准==，集群里跑一个代理，不断拿现状和 Git 对照。

和「流水线构建完，直接推进集群」有什么不同？看钥匙在谁手里：

@demo ops-push-pull

四条原则：**声明式**地写；**有版本、不可改**地存；由代理**自动拉取**；**持续对照**。最流行的两个工具是 Argo CD 和 Flux。

@demo ops-gitops

动手试试：

1. 提交一次改动，看它多久才被发现。再打开「有提交就通知」试一次。
2. 手工把副本数改成 1，它会改回来吗？打开「自动改回来」再试。
3. 从 Git 里删掉 cache，看它会不会真的被删。打开「自动清理」再试。

:::case 半夜手工修好的，几秒后又坏了
线上出故障，值班的人用 {kubectl edit} 把内存上限调大，服务恢复了。几秒后又挂了：自动同步发现和 Git 不一致，==尽职尽责地改了回去==。改了三遍，被改回三遍。

应急时的正确顺序：先在 Argo CD 里==暂停这个应用的自动同步==，再手工改；恢复以后，把改动补进 Git，再打开自动同步。最好的办法是改 Git 本身就足够快，一两分钟能生效，就没有人想绕过它。
:::

:::warn 密码怎么办
Git 里什么都有，==唯独不能有明文的密码==。两种做法：把密文放进 Git，到集群里再解开（Sealed Secrets、SOPS）；或者 Git 里只写「去密码库里取哪一条」（External Secrets）。后一种更好换密码。更多见[供应链安全](#ops-security)。
:::

## Helm 和 Kustomize：同一份配置，几个环境

测试环境 1 个副本，生产环境 10 个，难道把 YAML 复制两份？

| | Helm | Kustomize |
|---|---|---|
| 办法 | ==模板 + 变量==，像填空题 | ==一份基础 + 每个环境的补丁== |
| 像什么 | 软件安装包，有版本号、能分享 | 在原文上贴便利贴 |
| 适合 | 装别人做好的软件，比如数据库、监控 | 自己的服务，几个环境差别不大 |
| 麻烦 | 模板套模板，看不懂最后生成了什么 | 差别一大，补丁比原文还长 |
| 历史 | 自己记录每次安装，能回滚 | 没有，靠 Git |

两个可以一起用：用 Helm 生成，再用 Kustomize 打补丁。不管用哪个，==提交前先看一眼最终生成的 YAML==（{helm template}、{kubectl kustomize}）。
`,
    myths: [
      { s: '把一段资源从 Terraform 代码里删掉，云上的资源会留着，只是不再由它管理。', v: false, w: '下一次 {apply} 会把它==销毁==。只想「不管了但是留着」，要用 {removed} 块，或者先从状态文件里移除。' },
      { s: 'plan 里出现 -/+，表示先删除、再重新创建。', v: true, w: '对没有数据的机器无所谓；对数据库、磁盘，就是==数据没了==。' },
      { s: 'Argo CD 打开自动同步以后，有人手工改了集群，也会自动改回来。', v: false, w: '默认不会。自动同步只在 ==Git 有新提交==时动作。要改回手工的修改，得另外打开 {selfHeal}。' },
      { s: 'Terraform 的状态文件里，可能有明文的密码。', v: true, w: '数据库的初始密码、生成的私钥都会原样写进去。所以它要==当作密码一样保管==，不能提交到 Git。' },
    ],
    qa: [
      { lv: 3, q: '什么是 GitOps？和普通的 CI/CD 有什么区别？', a: 'Git 仓库里写着系统应该是什么样，集群里的代理不断对照，==有差别就让集群向 Git 靠拢==。\n\n和传统做法的区别：\n- **方向**：传统是流水线==推==进集群，GitOps 是集群自己来==拉==\n- **钥匙**：推的方式，流水线里要放集群的高权限凭证；拉的方式，凭证不出集群\n- **漂移**：推完就不管了，有人手工改也不知道；GitOps 一直在对照\n- **历史**：谁在什么时候改了什么，全在 Git 里', f: [
        { q: 'GitOps 怎么回滚？', a: '标准做法是 {git revert}，==用一个新的提交回到旧的内容==，走同样的流程生效，历史也完整。\n\n如果直接在 Argo CD 里点回滚，默认要先关掉自动同步，否则它马上又会把 Git 里的新版本同步上去。' },
        { q: '镜像构建好以后，谁来改 Git 里的版本号？', a: '两种常见做法：流水线构建完，往配置仓库==提交一行版本号==，测试环境自动合并，生产环境提一个合并请求等人批准；或者用镜像更新工具盯着镜像仓库，发现新版本就自动提交。' },
        { q: '应用代码和部署配置，放一个仓库还是两个？', a: '一般分开。放在一起的话，流水线改一次版本号，就会==再次触发构建==，容易绕圈；权限也不好分，能改业务代码的人不一定能改生产配置。小团队放一起也行，但要排除配置目录触发构建。' },
      ] },
      { lv: 3, q: 'Terraform 的状态文件有什么用？丢了怎么办？', a: '它记录==代码里的名字对应云上哪个真实资源==，还有资源之间的依赖。没有它，工具就不知道哪些东西是自己建的。\n\n丢了以后，{plan} 会显示要全部新建。==千万不要 apply==。先从对象存储的历史版本里找回来；实在没有，就用 {import} 把已有资源一个个重新登记。', f: [
        { q: '两个人同时执行 apply 会怎样？', a: '会互相覆盖状态，资源和记录对不上。所以要==加锁==：先拿到锁的人执行，另一个等着。更好的做法是谁都不在自己电脑上 apply，统一由流水线执行，合并请求里先贴出 plan 的结果。' },
        { q: '为什么不能放在 Git 里？', a: '一是==里面有明文密码==；二是 Git 没有锁，两个人各自拿着旧状态执行，后提交的会冲掉先提交的；三是很容易忘记提交，别人拿到的就是过时的。' },
        { q: '改了资源在代码里的名字，为什么要删了重建？', a: '在它眼里，名字就是身份：旧名字没了，要删；新名字没见过，要建。加一个 {moved} 块说明「从哪个名字搬到哪个名字」，它就==只改记录，不动真实资源==。' },
      ] },
      { lv: 3, q: '审查 Terraform 的 plan，你重点看什么？', a: '1. 先看最后一行的数字：几个新建、几个修改、==几个删除==。和预期不符就停下\n2. 找所有的 {-} 和 {-/+}，尤其是数据库、磁盘、域名\n3. 找 {forces replacement}，看是哪个属性引起的\n4. 有没有出现==不是自己改的东西==，那多半是漂移\n5. 安全组和权限：有没有对全网开放、有没有给太大的权限', f: [
        { q: '看到数据库要被 -/+，怎么办？', a: '不要执行。先看是哪个属性触发的，能不能不改。必须改的话，走数据迁移：用快照==新建一个==符合要求的库，追平数据，切换流量，最后再删旧的。平时给数据库都加上 {prevent_destroy} 和云厂商的删除保护。' },
        { q: '从看 plan 到执行，中间线上又变了怎么办？', a: '把计划==保存成文件==，执行时用这个文件。如果状态在这期间变了，它会拒绝执行，要求重新生成计划。' },
      ] },
      { lv: 2, q: '什么是幂等？怎么写出幂等的脚本？', a: '执行一次和执行很多次，==最终结果一样==。\n\n常用办法：\n- 先检查再动手：{mkdir -p}、{id deploy || useradd deploy}\n- 覆盖，不要追加：整个文件重写，而不是 {>>}\n- 写到临时文件，再用 {mv} 一次替换，中途断了也不会留下半个文件\n- 用现成工具的「目标状态」写法，比如 Ansible 的 {state: present}', f: [
        { q: '脚本跑到一半断了，怎么办？', a: '如果是幂等的，==直接再跑一遍==：做过的跳过，没做的接着做。如果不是，就得人工判断断在哪一步，这正是半夜最容易出错的事。' },
        { q: 'HTTP 接口的幂等，是一回事吗？', a: '同一个思想。网络超时后重试，不能扣两次钱。做法是带上==唯一的请求编号==，处理过就直接返回上次的结果，见[支付回调](#case-pay)。' },
      ] },
      { lv: 2, q: '发现线上配置和代码不一致，怎么处理？', a: '先别急着改回去。弄清楚三件事：==谁改的、什么时候、为什么==，看云平台的操作日志。\n\n- 临时救火留下的，而且是对的：把代码补上\n- 误操作：以代码为准，重新 apply\n- 本来就由别的系统在改：写进 {ignore_changes}\n\n再从根上解决：收回大家在控制台上的写权限，只留应急账号；定时检查漂移，发现就通知。', f: [
        { q: '为什么副本数经常被算成漂移？', a: '因为[自动伸缩](#ops-k8s-scale)也在改它。Git 里写着 3，HPA 改成了 8，GitOps 又改回 3，两边打架。正确做法是==用了 HPA，就不要在 Git 里写 replicas==，或者让工具忽略这个字段。' },
      ] },
      { lv: 2, q: 'Helm 和 Kustomize 怎么选？', a: '- 装第三方软件，用 **Helm**：别人已经打包好，填几个变量就行\n- 自己的服务，只是几个环境的副本数、域名不同，用 **Kustomize**：没有模板，原文就是合法的 YAML\n- 要发给很多团队使用，需要版本和参数，用 **Helm**\n\n两个能组合使用，不是二选一。', f: [
        { q: 'Helm 升级失败了会怎样？', a: '默认停在失败的状态，==新旧资源可能混在一起==。加上失败自动回滚的参数，它会退到上一个版本。另外它按「上次的、这次的、线上的」三方对比来更新；Helm 4 起，新安装的默认改用服务器端应用，由 API Server 来合并。' },
      ] },
      { lv: 2, q: 'Terraform 和 Ansible 有什么区别？', a: '**Terraform** 管==有没有==：网络、机器、数据库、域名，擅长创建和销毁，靠状态文件记录。\n\n**Ansible** 管==里面什么样==：登录到机器上装软件、改配置，不需要在机器上装代理，走 SSH，没有状态文件。\n\n常见搭配：Terraform 开机器，Ansible 配置它。用了容器以后，机器里面几乎不用配，Ansible 的活就少了。', f: [
        { q: '什么是不可变基础设施？', a: '机器==建好以后就不再改==。要升级，就用新镜像建一批新的，流量切过去，把旧的删掉。好处是没有漂移，回滚就是换回旧镜像。容器天生就是这种做法。' },
      ] },
      { lv: 1, q: '接手了一堆手工点出来的云资源，怎么纳入代码管理？', a: '不要推倒重来，==一点一点收编==：\n1. 先盘点，按重要程度和改动频率排序\n2. 从风险小的开始，写出代码，用 {import} 登记到状态里\n3. 跑 plan，改代码，直到显示==没有变化==，才算收编成功\n4. 收编一块，就收回这一块的手工修改权限\n\n数据库、核心网络放到最后，而且先加上删除保护。', f: [
        { q: '状态文件怎么拆分比较合理？', a: '按==一起改的放一起，出事互不影响==来拆：按环境拆（测试、生产绝不共用），再按层拆（网络、数据、应用）。改得勤的应用层和几乎不动的网络层分开，日常发布就碰不到网络。' },
      ] },
    ],
    refs: [
      ['OpenTofu 文档：plan 命令', 'https://opentofu.org/docs/cli/commands/plan/'],
      ['OpenTofu 文档：为什么需要状态文件', 'https://opentofu.org/docs/language/state/purpose/'],
      ['OpenTofu 文档：状态里的敏感数据', 'https://opentofu.org/docs/language/state/sensitive-data/'],
      ['OpenTofu 文档：资源的生命周期设置', 'https://opentofu.org/docs/language/resources/behavior/'],
      ['OpenTofu 文档：用 moved 改名', 'https://opentofu.org/docs/language/modules/develop/refactoring/'],
      ['Terraform 文档：S3 后端与锁', 'https://developer.hashicorp.com/terraform/language/backend/s3'],
      ['AWS Provider 源码：数据库的哪些属性会触发重建', 'https://github.com/hashicorp/terraform-provider-aws/blob/main/internal/service/rds/instance.go'],
      ['Linux 基金会：OpenTofu 成立', 'https://www.linuxfoundation.org/press/announcing-opentofu'],
      ['OpenGitOps：四条原则', 'https://opengitops.dev/'],
      ['Argo CD 文档：自动同步、自愈与清理', 'https://argo-cd.readthedocs.io/en/stable/user-guide/auto_sync/'],
      ['Helm 4 概览', 'https://helm.sh/docs/overview/'],
      ['Kubernetes 文档：Kustomize', 'https://kubernetes.io/docs/tasks/manage-kubernetes-objects/kustomization/'],
      ['Ansible 文档：目标状态与幂等', 'https://docs.ansible.com/ansible/latest/playbook_guide/playbooks_intro.html'],
    ],
  });

  /* ---------- 幂等：同一个脚本跑几遍 ---------- */
  const NEW = () => ({ dir: false, lines: 0, user: false });
  const SCR = {
    bad: [['mkdir app', s => (s.dir ? [1, "mkdir: cannot create directory 'app': File exists"] : ((s.dir = true), [0, '建好了']))], ["echo 'PORT=8080' >> app/env", s => (s.dir ? (s.lines++, [0, s.lines > 1 ? '又加了一行，重复了' : '写进去了']) : [1, 'app/env: No such file or directory'])], ['useradd deploy', s => (s.user ? [9, "useradd: user 'deploy' already exists"] : ((s.user = true), [0, '建好了']))]],
    good: [['mkdir -p app', s => (s.dir ? [0, '已经有了，跳过', 1] : ((s.dir = true), [0, '建好了']))], ["grep -qxF 'PORT=8080' app/env || echo 'PORT=8080' >> app/env", s => (s.lines ? [0, '已经有了，跳过', 1] : (s.lines++, [0, '写进去了']))], ['id deploy || useradd deploy', s => (s.user ? [0, '已经有了，跳过', 1] : ((s.user = true), [0, '建好了']))]],
  };
  const runScr = (kind, st, sete, cut) => { const s = Object.assign({}, st), log = []; let stop = false; SCR[kind].forEach(([c, f], i) => { if (stop) { log.push([c, null, '没有执行']); return; } if (cut != null && i >= cut) { log.push([c, null, '断网了，没跑到']); return; } const [code, t, skip] = f(s); log.push([c, code, t, !!skip]); if (code && sete) stop = true; }); return { s, log }; };
  CS.demo('ops-idem', {
    type: 'widget', model: { NEW, runScr }, title: '同一台机器，把脚本再跑一遍', intro: '两种写法做的是同一件事：建目录、写一行配置、建一个用户。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), two = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '14px', margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); let A = NEW(), B = NEW(), la = null, lb = null, n = 0, cut = false;
      const card = (title, st, log, kind) => {
        const box = el('div', { style: { border: '1px solid var(--rule)', borderRadius: '9px', background: 'var(--panel)', padding: '12px 14px' } }, el('b', { style: { fontSize: '15.5px' } }, title));
        (log || SCR[kind].map(([c]) => [c, null, '还没跑'])).forEach(([c, code, t, skip]) => { const col = code == null ? 'var(--ink3)' : code ? 'var(--bad)' : /重复/.test(t) ? 'var(--bad)' : skip ? 'var(--ink2)' : 'var(--ok)'; box.append(el('div', { style: { margin: '9px 0 0', paddingLeft: '10px', borderLeft: '3px solid ' + col } }, el('div', { style: { font: '13px/1.5 var(--mono)', overflowWrap: 'anywhere' } }, c), el('div', { style: { fontSize: '13px', color: col, overflowWrap: 'anywhere' } }, t + (code ? '（退出码 ' + code + '）' : '')))); });
        box.append(el('div', { style: { marginTop: '12px', paddingTop: '10px', borderTop: '1px dashed var(--rule)', fontSize: '13.5px', lineHeight: 1.7 } }, el('div', '目录 app：' + (st.dir ? '有' : '没有')), el('div', '配置文件：', st.lines ? el('span', ...Array.from({ length: st.lines }, (_, i) => el('code', { style: { display: 'inline-block', margin: '0 5px 4px 0', padding: '0 6px', borderRadius: '4px', background: i ? 'color-mix(in srgb, var(--bad) 18%, transparent)' : 'var(--bg3)', font: '12.5px/1.7 var(--mono)' } }, 'PORT=8080'))) : '空的'), el('div', '用户 deploy：' + (st.user ? '有' : '没有')))); return box;
      };
      const draw = () => {
        two.textContent = ''; two.append(card('随手写的脚本', A, la, 'bad'), card('幂等的写法', B, lb, 'good')); const err = la && la.some(x => x[1]), done = s => s.dir && s.lines > 0 && s.user;
        msg.innerHTML = CS.inline((!n ? '两台一样的空机器。先跑一遍，再跑一遍，看看有什么不同。' : cut ? '跑完第一步就断了，两边都停在一半。现在==再跑一遍==，看谁能接着做完。' : n === 1 ? '第一遍，两边的结果完全一样。==区别要到第二遍才看得出来==。' : !done(A) ? '脚本在第一步就报错退出，后面的==永远轮不到执行==。只能登上去手工删掉目录，再来一遍。' : err ? (v.e ? '遇到错误就停，不会越弄越乱。但是它也==没法再用了==。' : '没有 {set -e}，报了错也继续往下走，于是配置文件里==多出重复的行==。跑得越多，错得越多。') : '两边都做完了。') + (n > 1 && done(B) ? ' 幂等的写法呢？已经有的跳过，缺的补上，==跑多少遍都是同一个样子==。' : ''));
      };
      const go = c => { let r = runScr('bad', A, v.e, c); A = r.s; la = r.log; r = runScr('good', B, v.e, c); B = r.s; lb = r.log; n++; cut = c != null; draw(); };
      controls(bar, [{ type: 'button', label: '跑一遍', tone: 'green', act: () => go() }, { type: 'button', label: '跑一遍，中途断网', tone: 'red', act: () => go(1) }, { type: 'button', label: '换两台新机器', act: () => { A = NEW(); B = NEW(); la = lb = null; n = 0; cut = false; draw(); } }, { type: 'toggle', key: 'e', label: '开头写了 set -e', value: true }], v, c => { if (c && c.act) c.act(); else draw(); }); root.append(bar, two, msg); draw();
    },
  });

  /* ---------- Terraform 沙盘：代码、状态、真实世界 ---------- */
  const FORCE = { 'aws_instance.ami': 1, 'aws_db_instance.storage_encrypted': 1 }, clone = x => JSON.parse(JSON.stringify(x));
  const BASE = { 'aws_instance.web': { instance_type: 't3.small', ami: 'ubuntu-24.04' }, 'aws_db_instance.main': { instance_class: 'db.t3.medium', storage_encrypted: false }, 'aws_security_group.web': { ports: '443' } };
  const cfgOf = e => { const c = clone(BASE); if (e.size) c['aws_instance.web'].instance_type = 't3.medium'; if (e.ami) c['aws_instance.web'].ami = 'ubuntu-26.04'; if (e.enc) c['aws_db_instance.main'].storage_encrypted = true; if (e.fw) delete c['aws_security_group.web']; if (e.name) { const w = c['aws_instance.web']; delete c['aws_instance.web']; c['aws_instance.app'] = w; } return c; };
  const planOf = (cfg, state, real, o = {}) => {
    const st = {}, acts = []; Object.keys(state).forEach(k => { if (real[k]) st[k] = clone(real[k]); }); let moved = null;
    if (o.moved && st['aws_instance.web'] && !cfg['aws_instance.web'] && cfg['aws_instance.app']) { st['aws_instance.app'] = st['aws_instance.web']; delete st['aws_instance.web']; moved = ['aws_instance.web', 'aws_instance.app']; }
    [...new Set([...Object.keys(cfg), ...Object.keys(st)])].forEach(k => {
      const a = st[k], b = cfg[k], ty = k.split('.')[0]; if (!a) { acts.push({ op: '+', k, set: b }); return; } if (!b) { acts.push({ op: '-', k, set: a }); return; }
      const ch = Object.keys(b).filter(x => a[x] !== b[x]).map(x => [x, a[x], b[x], !!FORCE[ty + '.' + x]]); if (ch.length) acts.push({ op: ch.some(c => c[3]) ? '-/+' : '~', k, ch, set: b, moved: moved && moved[1] === k ? moved[0] : null }); else if (moved && moved[1] === k) acts.push({ op: 'mv', k, from: moved[0] });
    });
    const n = f => acts.filter(f).length; return { acts, add: n(a => a.op === '+' || a.op === '-/+'), change: n(a => a.op === '~'), destroy: n(a => a.op === '-' || a.op === '-/+'), blocked: !!o.guard && acts.some(a => a.k === 'aws_db_instance.main' && (a.op === '-' || a.op === '-/+')) };
  };
  const qv = x => (typeof x === 'string' ? '"' + x + '"' : String(x));
  CS.demo('ops-tf', {
    type: 'widget', model: { planOf, cfgOf, BASE }, title: '改一下代码，看它打算做什么', intro: '哪个属性会触发重建，和 AWS 插件的源码一致；输出只保留了关键的几行。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), code = el('pre', { style: { margin: 0, font: '12.8px/1.65 var(--mono)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }), out = el('pre', { style: { margin: 0, font: '12.8px/1.65 var(--mono)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }), msg = el('div.w-msg', { 'aria-live': 'polite', style: { marginTop: '12px' } }), wrap = (t, n) => el('div', { style: { border: '1px solid var(--rule)', borderRadius: '9px', background: 'var(--panel)', padding: '10px 14px 12px', minWidth: 0 } }, el('b', { style: { display: 'block', fontSize: '14.5px', marginBottom: '6px' } }, t), n);
      let real = clone(BASE), state = clone(BASE), world = '', done = '';
      const ln = (box, t, c, bold) => box.append(el('span', { style: { display: 'block', color: c || '', fontWeight: bold ? 700 : '', background: c && box === code ? 'color-mix(in srgb, var(--ok) 14%, transparent)' : '' } }, t || ' '));
      const draw = () => {
        const e = v, c = cfgOf(e); code.textContent = ''; Object.keys(BASE).forEach(k0 => { const k = e.name && k0 === 'aws_instance.web' ? 'aws_instance.app' : k0, [ty, nm] = k.split('.'); if (!c[k]) { ln(code, '# 防火墙这一段，删掉了', 'var(--bad)'); return; } ln(code, 'resource "' + ty + '" "' + nm + '" {', k !== k0 ? 'var(--ok)' : ''); Object.keys(c[k]).forEach(x => ln(code, '  ' + x + ' = ' + qv(c[k][x]), c[k][x] !== BASE[k0][x] ? 'var(--ok)' : '')); if (k0 === 'aws_db_instance.main' && e.guard) ln(code, '  lifecycle { prevent_destroy = true }', 'var(--ok)'); ln(code, '}'); }); if (e.name && e.moved) ln(code, 'moved { from = aws_instance.web, to = aws_instance.app }', 'var(--ok)');
        const P = planOf(c, state, real, { moved: e.moved, guard: e.guard }), C = { '+': 'var(--ok)', '-': 'var(--bad)', '~': 'var(--yellow-e)', '-/+': 'var(--bad)' }; out.textContent = '';
        P.acts.forEach(a => {
          const [ty, nm] = a.k.split('.'); if (a.op === 'mv') { ln(out, '# ' + a.from + ' has moved to ' + a.k, '', true); ln(out, ''); return; }
          ln(out, '# ' + a.k + { '+': ' will be created', '-': ' will be destroyed', '~': ' will be updated in-place', '-/+': ' must be replaced' }[a.op], '', true); if (a.op === '-' && !c[a.k]) ln(out, '# (because ' + a.k + ' is not in configuration)'); if (a.moved) ln(out, '# (moved from ' + a.moved + ')'); ln(out, a.op + ' resource "' + ty + '" "' + nm + '" {', C[a.op], true);
          if (a.ch) a.ch.forEach(([x, p, q, f]) => ln(out, '    ~ ' + x + ' = ' + qv(p) + ' -\u2060> ' + qv(q) + (f ? '  # forces replacement' : ''), f ? 'var(--bad)' : 'var(--yellow-e)')); else Object.keys(a.set).forEach(x => ln(out, '    ' + a.op + ' ' + x + ' = ' + qv(a.set[x]), C[a.op])); ln(out, '  }', C[a.op]); ln(out, '');
        });
        const none = !P.add && !P.change && !P.destroy; if (P.blocked) { out.textContent = ''; ln(out, 'Error: Instance cannot be destroyed', 'var(--bad)', true); ln(out, 'Resource aws_db_instance.main has lifecycle.prevent_destroy set, but the plan calls for this resource to be destroyed.', 'var(--bad)'); } else ln(out, none ? 'No changes. Your infrastructure matches the configuration.' : 'Plan: ' + P.add + ' to add, ' + P.change + ' to change, ' + P.destroy + ' to destroy.', none ? 'var(--ok)' : '', true);
        const hit = (op, k) => P.acts.some(a => a.op === op && a.k === k); D.P = P; D.c = c;
        msg.innerHTML = CS.inline(done || (P.blocked ? '保险绳起作用了：计划里要删数据库，==直接报错，一步都不执行==。' : world === 'lost' ? '状态文件丢了，它==以为自己什么都没建过==，打算全部新建。这时候绝对不能执行：应该去找历史版本，或者用 {import} 重新登记。' : hit('-/+', 'aws_db_instance.main') ? '只是打开加密，却是 ==先删掉数据库，再建一个空的==。看到这一行，手离开键盘。' : hit('-', 'aws_instance.web') && hit('+', 'aws_instance.app') ? '只是在代码里改了个名字，它却认为==旧的不要了，新的要新建==。打开「写明是改名」再看。' : P.acts.some(a => a.op === 'mv') && none ? '写了 {moved} 以后，它知道是同一台机器，==只改记录，不碰真机器==。' : hit('-/+', 'aws_instance.web') || hit('-/+', 'aws_instance.app') ? '系统镜像不能在原机器上换，只能重建。网站机器上没有数据，可以接受，但是==中间会停一会儿==：先建后删更好。' : hit('-', 'aws_security_group.web') ? '从代码里删掉，不是「不管了」，而是==真的去云上删掉==。网站的防火墙规则没了，外面就访问不进来了。' : world === 'drift' && hit('~', 'aws_security_group.web') ? '代码没有动，plan 却有变化：说明==有人绕过代码改了线上==。执行就会把 22 端口关掉。先问清楚是谁开的、还要不要。' : none ? '代码、记录、真实世界三者一致。改点什么试试。' : hit('~', 'aws_instance.web') || hit('~', 'aws_instance.app') ? '波浪线表示原地修改，机器还是那一台。不过换大小==要关机再开机==，会中断一两分钟。' : '看清楚每一行，再决定要不要执行。')); done = '';
      };
      const D = {};
      const apply = () => {
        const P = D.P; if (P.blocked) { done = '计划本身就报错了，没有东西可以执行。'; draw(); return; } if (!P.acts.length) { done = '没有变化，什么都不用做。'; draw(); return; }
        if (world === 'lost') { done = '结果很混乱：网站机器==多出一台一模一样的，旧的没人管，还在继续收钱==；数据库重名，创建失败。点「全部还原」吧。'; draw(); return; }
        const db = P.acts.some(a => a.k === 'aws_db_instance.main' && a.op === '-/+'); real = clone(D.c); state = clone(D.c); world = ''; done = db ? '执行完了。数据库是新的、加密的，==也是空的==。去翻备份吧。' : '执行完了。现在再看计划：==没有变化==。这就是声明式的好处，跑多少遍都一样。'; draw();
      };
      controls(bar, [{ type: 'toggle', key: 'size', label: '网站机器换大一号', value: true }, { type: 'toggle', key: 'ami', label: '换新的系统镜像', value: false }, { type: 'toggle', key: 'enc', label: '数据库打开加密', value: false }, { type: 'toggle', key: 'fw', label: '删掉防火墙那段代码', value: false }, { type: 'toggle', key: 'name', label: '把 web 改名叫 app', value: false }, { type: 'toggle', key: 'moved', label: '写明是改名', value: false }, { type: 'toggle', key: 'guard', label: '给数据库加保险绳', value: false }, { type: 'button', label: '有人手工开了 22 端口', act: () => { if (real['aws_security_group.web']) real['aws_security_group.web'].ports = '443, 22'; world = 'drift'; draw(); } }, { type: 'button', label: '状态文件丢了', tone: 'red', act: () => { state = {}; world = 'lost'; draw(); } }, { type: 'button', label: '执行 apply', tone: 'green', act: apply }, { type: 'button', label: '全部还原', act: () => { real = clone(BASE); state = clone(BASE); world = ''; bar.querySelectorAll('input[type=checkbox]').forEach(x => { if (x.checked) x.click(); }); draw(); } }], v, c => { if (c && c.act) c.act(); else draw(); });
      root.append(bar, el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '14px', marginTop: '12px' } }, wrap('代码（绿色是改动过的）', code), wrap('plan 的输出', out)), msg); draw();
    },
  });

  /* ---------- 推还是拉 ---------- */
  CS.demo('ops-push-pull', {
    title: '新版本怎么进集群：钥匙在谁手里', size: [980, 420], minW: 740,
    options: [{ key: 'k', label: '方式', choices: [['push', '流水线推进去'], ['pull', 'GitOps：集群来拉']] }],
    setup(s, o) {
      s.n.dev = s.host(80, 100, 'laptop', { label: '开发者', tone: 'gray' }); s.n.ci = s.box(330, 100, 190, 76, { label: '流水线', sub: '测试、构建', tone: 'blue', size: 17, subMono: false }); s.n.reg = s.box(600, 100, 170, 60, { label: '镜像仓库', sub: 'web:v7', tone: 'gray', size: 16 }); s.panel(560, 190, 400, 210, 'Kubernetes 集群'); s.n.web = s.box(o.k === 'push' ? 676 : 842, 300, 190, 80, { label: 'web', sub: '镜像 v7，3 个副本', tone: 'green', size: 17, subMono: false }); s.n.key = s.chip(330, 158, '集群的管理员钥匙', { tone: 'red', size: 13.5 }).set({ o: 0 }); s.n.k2 = s.chip(664, 372, '钥匙不出集群', { tone: 'green', size: 13.5 }).set({ o: 0 });
      s.n.git = s.box(200, 300, 210, 84, { label: 'Git 仓库', sub: o.k === 'push' ? '应用代码' : '配置：web 用 v7', tone: 'orange', size: 17, subMono: false }); if (o.k === 'pull') s.n.ag = s.box(664, 300, 146, 80, { label: 'Argo CD', sub: '一直在对照', tone: 'purple', size: 17, subMono: false }); s.n.t = s.text(200, 380, '', { size: 14, weight: 700 });
    },
    steps: o => o.k === 'push' ? [
      { t: '提交代码，流水线构建出 v8', d: '到这里，两种方式都一样。', async run(s) { await s.fly(s.n.dev, s.n.ci, { label: '提交', tone: 'blue', ms: 560 }); await s.fly(s.n.ci, s.n.reg, { label: 'web:v8', tone: 'blue', ms: 560 }); s.n.reg.sub('web:v8'); } },
      { t: '流水线用钥匙打开集群，推进去', d: '要做到这一步，流水线里必须存着一把==能改生产集群的钥匙==。', async run(s) { s.n.key.show(200); await s.arrow(s.n.ci, s.n.web, { label: 'kubectl apply', tone: 'red', ms: 800 }); s.n.web.sub('镜像 v8，3 个副本'); if (!s.instant) await s.n.web.pulse(1); } },
      { t: '问题一：钥匙放在最热闹的地方', d: '流水线每天跑着几百个别人写的插件和依赖。其中任何一个有问题，==拿到的就是整个生产环境==。', async run(s) { s.n.h = s.host(80, 188, 'hacker', { label: '坏插件', tone: 'red' }); if (!s.instant) await s.n.h.pop(); await s.fly(s.n.h, s.n.key, { label: '偷钥匙', tone: 'red', ms: 700 }); s.n.ci.tone('red'); } },
      { t: '问题二：推完就不管了', d: '第二天有人手工把副本改成 1。流水线早就结束了，==没有人会发现==，直到流量上来。', async run(s) { s.n.web.tone('red').sub('镜像 v8，1 个副本'); if (!s.instant) await s.n.web.shake(); } },
    ] : [
      { t: '提交代码，流水线构建出 v8', d: '流水线的工作到「镜像推进仓库」就快结束了。', async run(s) { await s.fly(s.n.dev, s.n.ci, { label: '提交', tone: 'blue', ms: 560 }); await s.fly(s.n.ci, s.n.reg, { label: 'web:v8', tone: 'blue', ms: 560 }); s.n.reg.sub('web:v8'); } },
      { t: '最后一步：只改 Git 里的一行字', d: '把配置里的 v7 改成 v8，提交。生产环境可以要求==有人批准==才能合并。流水线==没有碰过集群==。', async run(s) { await s.fly(s.n.ci, s.n.git, { label: 'v7 → v8', tone: 'orange', ms: 700 }); s.n.git.sub('配置：web 用 v8'); if (!s.instant) await s.n.git.pulse(1); } },
      { t: '集群里的代理自己来看', d: '方向反过来了：是==里面的人往外看==。外面不需要能进集群的钥匙，防火墙也不用为它开口子。', async run(s) { await s.arrow(s.n.ag, s.n.git, { label: '有新的吗', tone: 'purple', ms: 700 }); await s.fly(s.n.git, s.n.ag, { label: 'v8', tone: 'orange', ms: 600 }); s.n.k2.show(200); } },
      { t: '对照，不一样，就改成一样', d: '更新成功后它不会走开，会==一直对照下去==。', async run(s) { await s.fly(s.n.ag, s.n.web, { label: '更新', tone: 'purple', ms: 480 }); s.n.web.sub('镜像 v8，3 个副本'); if (!s.instant) await s.n.web.pulse(1); } },
      { t: '要回滚？撤销那次提交', d: '{git revert}，代理看到以后退回 v7。谁在什么时候改了什么、为什么退回，==全在 Git 的历史里==。', async run(s) { s.n.git.sub('配置：web 用 v7'); if (!s.instant) await s.n.git.pulse(1); await s.fly(s.n.git, s.n.ag, { label: 'v7', tone: 'orange', ms: 560 }); await s.fly(s.n.ag, s.n.web, { label: '退回', tone: 'purple', ms: 480 }); s.n.web.sub('镜像 v7，3 个副本'); } },
    ],
  });

  /* ---------- GitOps：对照循环 ---------- */
  const JIT = [22, 51, 8, 37, 59, 15, 44, 30];
  const goNew = () => ({ t: 0, git: { rev: 1, web: 3, cache: 1 }, seen: { rev: 1, web: 3, cache: 1 }, live: { web: 3, cache: 1, debug: 0 }, next: 60, k: 0, synced: 1, last: -99, n: 0, busy: 0, bad: 0, ev: '' });
  const goDiff = d => ({ web: d.seen.web !== d.live.web, miss: d.seen.cache && !d.live.cache, extra: !d.seen.cache && !!d.live.cache });
  const goTick = (d, dt, v) => {
    d.t += dt; d.ev = ''; if (v.hook && d.seen.rev !== d.git.rev && d.next > d.t + 2) d.next = d.t + 2; if (d.t >= d.next) { const nw = d.seen.rev !== d.git.rev; d.seen = Object.assign({}, d.git); d.next = d.t + 120 + JIT[d.k++ % JIT.length]; d.ev = nw ? 'new' : 'same'; if (nw) d.got = 1; }
    const f = goDiff(d), any = f.web || f.miss || f.extra; if (any || d.seen.rev !== d.git.rev) d.bad += dt; else d.bad = 0;
    if (d.busy) { if (d.t >= d.busy) { d.busy = 0; d.live.web = d.seen.web; if (d.seen.cache) d.live.cache = 1; else if (v.prune) d.live.cache = 0; d.synced = d.seen.rev; d.last = d.t; d.n++; d.ev = 'done'; } }
    else if (v.auto && any) { if (!(f.web || f.miss) && !v.prune) d.stuck = true; else if (d.synced !== d.seen.rev) { d.busy = d.t + 3; d.why = 'git'; d.ev = 'sync'; } else if (v.heal && d.t - d.last >= 5) { d.busy = d.t + 3; d.why = 'heal'; d.ev = 'sync'; } } return any;
  };
  CS.demo('ops-gitops', {
    type: 'sim', model: { goNew, goTick, goDiff }, title: '一个不停对照的循环', size: [980, 400], minW: 740,
    stats: [{ key: 's', label: 'Argo CD 认为', tone: 'green' }, { key: 'n', label: '下次去看 Git', tone: 'blue' }, { key: 'b', label: '集群和 Git 不一样，已经', tone: 'red' }, { key: 'c', label: '同步过', tone: 'purple' }],
    controls: [{ type: 'button', label: '提交：web 改成 5 个', tone: 'green', act: (s, v, api) => { const g = s.d.m.git; g.web = g.web === 5 ? 3 : 5; g.rev++; api.log('Git 里改成了 ' + g.web + ' 个。' + (v.hook ? 'Git 马上通知了 Argo CD。' : '但是 Argo CD ==还不知道==，要等它下次来看。')); } }, { type: 'button', label: '提交：删掉或加回 cache', act: (s, v, api) => { const g = s.d.m.git; g.cache = g.cache ? 0 : 1; g.rev++; api.log(g.cache ? 'Git 里又有 cache 了。' : 'Git 里已经没有 cache。' + (v.prune ? '' : '没打开自动清理的话，看看集群里的会怎样。')); } }, { type: 'button', label: '手工：把 web 改成 1 个', tone: 'red', act: (s, v, api) => { s.d.m.live.web = 1; api.log('有人直接在集群里改成了 1 个。Argo CD ==立刻就看到不一致==，因为它一直盯着集群。' + (v.heal ? '几秒后改回来。' : '但是没打开「自动改回来」，它只会==标出来，不动手==。')); } }, { type: 'button', label: '手工：新建一个 debug', act: (s, v, api) => { s.d.m.live.debug = 1; api.log('debug 从来没在 Git 里出现过，不归它管。Argo CD ==默认看不见它==，也不会删。这种东西要靠权限来管住。'); } }, { type: 'toggle', key: 'auto', label: '自动同步', value: true }, { type: 'toggle', key: 'heal', label: '自动改回来 selfHeal', value: false }, { type: 'toggle', key: 'prune', label: '自动清理 prune', value: false }, { type: 'toggle', key: 'hook', label: '有提交就通知', value: false }],
    init(s, v, api) {
      s.d.m = goNew(); s.panel(20, 60, 280, 290, 'Git：应该是什么样'); s.panel(680, 60, 280, 290, '集群：现在是什么样'); s.n.a = s.box(490, 190, 190, 104, { label: 'Argo CD', sub: '对照中', tone: 'green', size: 18, subMono: false }); s.n.rev = s.text(160, 326, '第 1 次提交', { size: 13.5, cls: 'mut' }); s.path('M390 170H306', { tone: 'gray', lw: 2 }); s.path('M590 210H674', { tone: 'gray', lw: 2 }); s.text(347, 154, '定时去看', { size: 13.5, cls: 'mut' }); s.text(632, 194, '一直盯着', { size: 13.5, cls: 'mut' });
      const row = (x, y, n) => s.box(x, y, 244, 58, { label: n, tone: 'blue', size: 17 }); s.d.g = [row(160, 124, 'web'), row(160, 196, 'cache')]; s.d.l = [row(820, 124, 'web'), row(820, 196, 'cache'), row(820, 268, 'debug')]; s.d.key = ''; api.log('现在一致。提交一次改动，或者手工改一下集群，看看会发生什么。时间按 12 倍快进。');
    },
    tick(s, dt, v, api) {
      const d = s.d.m; let any = false, left = dt * 12; while (left > 0) { const h = Math.min(0.5, left); left -= h; any = goTick(d, h, v); if (d.got) { d.got = 0; s.fly(s.d.g[0], s.n.a, { label: '第 ' + d.seen.rev + ' 次提交', tone: 'orange', ms: 500 }); if (!v.auto) api.log('它看到了新的提交，标成「不一致」。没开自动同步，==等人点一下==才会更新。'); } if (d.ev === 'done') { s.fly(s.n.a, s.d.l[0], { label: '同步', tone: 'purple', ms: 420 }); const f = goDiff(d); api.log(d.why === 'heal' ? '==改回来了==，前后不到十秒。手工改的人会很困惑：明明改成功了，怎么又变回去了？' : f.extra ? 'web 更新了，但是 cache 还在：==默认不会替你删东西==，怕误删。它会一直标着「不一致」。' : '同步完成，集群和 Git 又一样了。'); } }
      const f = goDiff(d), key = JSON.stringify([d.git, d.live, f, !!d.busy, any]); if (key !== s.d.key) { s.d.key = key; s.d.g[0].label('web × ' + d.git.web); s.d.g[1].label(d.git.cache ? 'cache × 1' : 'cache 已删除').tone(d.git.cache ? 'blue' : 'gray').set({ o: d.git.cache ? 1 : 0.35 }); s.n.rev.label('第 ' + d.git.rev + ' 次提交'); s.d.l[0].label('web × ' + d.live.web).tone(f.web ? 'red' : 'green'); s.d.l[1].label(d.live.cache ? (f.extra ? 'cache × 1，多出来的' : 'cache × 1') : '没有 cache').tone(f.extra || f.miss ? 'red' : d.live.cache ? 'green' : 'gray').set({ o: d.live.cache || f.miss ? 1 : 0.35 }); s.d.l[2].label(d.live.debug ? 'debug，没人管' : '').tone('gray').set({ o: d.live.debug ? 1 : 0 }); s.n.a.tone(d.busy ? 'purple' : any ? 'yellow' : 'green').sub(d.busy ? '正在同步' : any ? '不一致' : '一致'); if (any && !d.busy && v.auto && f.extra && !f.web && !f.miss && !v.prune && d.synced !== d.seen.rev) { d.synced = d.seen.rev; api.log('Git 里没有 cache 了，集群里还有。==默认不会替你删东西==，怕误删。它会一直标着「不一致」，等你手工确认，或者打开自动清理。'); } }
      api.stat('s', d.busy ? '正在同步' : any ? 'OutOfSync' : 'Synced', d.busy ? 'purple' : any ? 'red' : 'green'); api.stat('n', Math.max(0, Math.ceil(d.next - d.t)) + ' 秒后'); api.stat('b', d.bad > 0 ? (d.bad < 60 ? Math.round(d.bad) + ' 秒' : Math.floor(d.bad / 60) + ' 分 ' + Math.round(d.bad % 60) + ' 秒') : '没有', d.bad > 0 ? 'red' : 'green'); api.stat('c', d.n + ' 次');
    },
  });
})();
