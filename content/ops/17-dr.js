(() => {
  const CS = window.CS, { el, S } = CS;

  CS.chapter({
    id: 'ops-dr', line: 'D', no: 17, freq: 2,
    name: '容灾、备份与混沌工程', short: '容灾与演练', en: 'Backup, DR & Chaos Engineering', kw: '容灾 灾备 备份 恢复 RPO RTO 3-2-1 同城双活 两地三中心 异地多活 单元化 pilot light 温备 冷备 热备 静态稳定 爆炸半径 洗牌分片 混沌工程 Chaos Monkey 演练 压测 误删 勒索软件 延迟从库 按时间点恢复 PITR',
    sum: '机房没了，数据被删了，还能不能活过来。没有练过的，都不算准备好了。',
    lead: '准备了备份，不等于能恢复。准备了第二个机房，不等于能切过去。==只有真的练过一次，才算数==。',
    tldr: [
      '**RPO** 是最多能丢多久的数据，**RTO** 是最多能停多久。先定这两个数，再选方案。',
      '从库、三副本、多机房都==不是备份==。误删会在一秒内同步过去。',
      '**3-2-1**：三份数据，两种介质，一份放在别的地方。再加一份谁都删不掉的。',
      '==没有恢复过的备份，等于没有备份==。',
      '四种容灾方案：备份恢复、最小核心、温备、多活。==越快越贵==。',
      '机房坏了才去扩容，往往来不及。平时就留够余量，叫**静态稳定**。',
      '**洗牌分片**：给每个用户随机发几台机器，一个人出事，几乎不连累别人。',
      '**混沌工程**：小范围、随时能停地主动弄坏，趁大家都醒着，先发现弱点。',
    ],
    body: String.raw`
## 先分清，坏的是什么

| 坏了什么 | 靠什么扛 |
|---|---|
| 一个进程、一台机器 | 多个副本，自动重启、自动摘除 |
| 一个机房 | 副本分散在几个机房，==平时就留够余量== |
| 一个城市 | 另一个城市也有一套，能切过去 |
| 数据被误删、被勒索软件加密 | ==只有备份== |

最后一行和前面三行完全不同。前面是「这里没了，别处还有」，最后是==「每一处的数据都坏了」==。

:::warn 高可用不等于容灾
主从同步、三副本、跨机房复制，防的都是机器坏。有人执行了一条错误的删除，==一秒以内，所有副本都忠实地执行了同样的删除==。
:::

### 先定两个数字

- **RPO**：最多能丢多久的数据。==从出事往回看==
- **RTO**：最多能停多久。==从出事往后看==

这两个数由业务来定。「一点都不丢，一秒都不停」听起来很好，再问一句==「愿意为它多花几倍的钱吗」==，答案往往就变了。

@demo ops-rpo

## 备份：要的不是备份，是恢复

**3-2-1 规则**：至少三份数据（一份正在用的，两份备份），放在两种不同的介质上，其中一份放在别的地方。

现在通常再加一条：有一份==谁都删不掉==。对象存储的「锁定」功能打开以后，到期之前==连最高权限的账号也删不了==。勒索软件往往先删备份，再加密数据，这一条专门防它。

:::case 几种备份，出事那天全都没用上
2017 年 1 月 31 日深夜，GitLab 的一位工程师在修数据库同步，以为自己在从库上，其实在==主库==上执行了删除数据目录。一两秒后发现不对，已经少了约 300 GB。

然后发现：
- 每天的导出==早就一直失败==，因为工具版本和数据库对不上
- 失败会发邮件通知，可是邮件被收件方拒收了，==没有一个人知道==
- 磁盘快照没有给数据库开，因为「觉得别的备份够用了」
- 从库为了修同步，也刚刚清空过

最后靠一份==碰巧在 6 小时前手动做的快照==恢复，约 5000 个项目、5000 条评论、700 个新用户没能找回来。他们把整个过程公开了，每个做运维的人都该读一遍。
:::

@demo ops-backup

## 四种容灾方案，越快越贵

| | 另一个城市里平时有什么 | 丢多少数据 | 多久恢复 |
|---|---|---|---|
| **备份恢复** | 只有备份文件 | 几小时 | 24 小时以内 |
| **最小核心**<br>pilot light | 数据库开着，一直在同步；应用不开 | 几分钟 | 几十分钟 |
| **温备**<br>warm standby | 一套缩小版，随时能用 | 几秒 | 几分钟 |
| **多活**<br>active-active | 完整的一套，平时就在接流量 | 接近零 | 有可能是零 |

右边两列是 AWS 给出的大致范围。

@demo ops-switch

国内面试里常听到的几个词，对应关系是这样的：

- **同城双活**：一个城市两个机房，都接流量。离得近，==来回只要一两毫秒==，数据可以同步写两份
- **两地三中心**：同城两个，外地再放一个备用的。防的是整个城市出事
- **异地多活**：几个城市都接流量。最难，因为==来回要几十毫秒，数据不可能同步写==

:::key 切换的时候，卡住的往往不是技术
- ==谁有权决定切==？半夜找不到这个人
- 切过去会丢几秒的数据，==谁敢拍板==？
- 步骤写在文档里，==而文档系统也在那个机房==
- 切过去以后，怎么切回来？

所以要提前写好：到什么条件就切、谁来切、每一步的命令。然后真的练一遍。
:::

### 坏了再扩容，往往来不及

一个机房断电，你去别的机房开新机器。可是云厂商自己也在全力处理故障，==开机器的接口正是这时候最容易出问题的==，别的公司也在和你抢。

**静态稳定**的意思是：出事的时候什么都不用做，剩下的就能扛住。三个机房各准备总量的一半，合起来 1.5 倍，坏掉一个，剩下两个正好 100%。

@demo ops-az

## 让一次故障，只伤到少数人

除了恢复得快，还可以==让坏消息传得近一点==。这叫控制**爆炸半径**。

- **单元化**：把用户分成几组，每组有自己的一整套服务和数据库。一组坏了，别的组不受影响
- **洗牌分片**：像发牌一样，从所有机器里随机给每个用户挑几台。==两个用户拿到同一手牌的可能性很小==

@demo ops-shuffle

AWS 的域名服务就是这样做的：2048 台虚拟的域名服务器，每个客户分 4 台，一共有 ==7300 亿种组合==。而且任意两个客户，最多重合 2 台。

## 趁大家都醒着，把它弄坏

**混沌工程**不是随便搞破坏，它是一个有四步的实验：

1. 定一个**「正常」的标准**，比如下单成功率 99.9%
2. 写下**假设**：「缓存全挂了，首页仍然打得开」
3. **真的弄坏它**，只在一小部分流量上
4. **对比**实验组和对照组。一样，说明扛得住；不一样，==恭喜，你在白天发现了一个本来会在半夜爆炸的问题==

@demo ops-chaos

:::warn 没有准备好，先不要开始
- 先在测试环境做，再到生产；影响范围从 1% 开始
- ==有一个按钮，几秒内就能全部停下来==
- 先有[监控](#ops-metrics)。看不见结果的实验，只是破坏
:::

Netflix 的 Chaos Monkey 会随机关掉生产环境里的机器，只在工作日的白天动手（默认 9 点到 15 点），这时候大家都在。它的目的是让每个人写代码的时候就知道：==机器随时会没==。

### 从容易的开始练

| 强度 | 怎么做 |
|---|---|
| 桌面推演 | 几个人坐在一起，一个人念故障，其他人说怎么办。==一小时就能发现文档里缺的步骤== |
| 恢复演练 | 从备份里真的恢复一份，核对数据，记下用了多久 |
| 切换演练 | 把流量真的切到另一个机房，待几个小时，再切回来 |
| 混沌实验 | 在生产环境里自动地、持续地做 |

**压测**也是一种演练：一直加压，==直到它坏掉==。要看三件事：[拐点](#backend-journey)在哪里；过了拐点，成功的请求是持平还是塌下去；压力撤掉以后，能不能自己恢复。
`,
    myths: [
      { s: '数据库做了一主两从，而且分在三个机房，所以不用再做备份。', v: false, w: '复制防的是机器坏，备份防的是==人犯错==。一条误删，三个机房都会忠实地执行。' },
      { s: '备份任务每天都显示成功，就说明需要的时候能恢复。', v: false, w: '成功只表示命令没有报错。文件可能不完整、缺了密钥、版本对不上，==或者恢复要三天，而你只能停一小时==。真的恢复一次才知道。' },
      { s: '流量平均分到三个机房，平时每个机房最多用到容量的三分之二，才扛得住坏掉一个。', v: true, w: '坏掉一个以后，剩下两个各自要多扛一半：三分之二 × 1.5 = ==正好 100%==。平时看着浪费，出事时就靠它。' },
      { s: '混沌工程就是在生产环境里随机搞破坏，看看会发生什么。', v: false, w: '它是实验：==先写下假设，控制范围，有对照组，随时能停==。如果明知道会挂，就不用做实验，直接去修。' },
    ],
    qa: [
      { lv: 3, q: 'RPO 和 RTO 是什么？怎么定？', a: '- **RPO**：最多能接受丢多久的数据。每天备份一次，最坏就丢 24 小时\n- **RTO**：从出事到恢复，最多能停多久\n\n由业务来定，按系统分级：订单、支付要求高，内部报表可以停一天。再反推方案：==RPO 决定数据多久复制一次，RTO 决定另一边平时要准备到什么程度==。', f: [
        { q: 'RPO 等于 0，怎么做到？代价是什么？', a: '同步复制：每次提交，都要等另一个机房也写好才返回。代价有两个：\n1. 每次写都多一个来回。同城一两毫秒，==异地几十毫秒，基本不可接受==\n2. 对面断了怎么办？停下来等，就影响可用；不等，就不再是 0。要提前选好\n\n而且它==防不了误删==。' },
        { q: '怎么缩短 RTO？', a: '先看时间花在哪：发现、找人决定、准备机器、恢复数据、验证、切流量。最长的常常是==恢复数据==和==找人决定==。所以：数据提前同步过去，切换条件提前写好，步骤做成一个按钮，再经常练。' },
      ] },
      { lv: 3, q: '有了主从复制，为什么还要备份？', a: '两者防的东西不一样。\n\n- 复制防**机器坏**：主库没了，从库顶上\n- 备份防**数据坏**：误删、程序写错数据、被加密\n\n错误的写入也会被复制过去，==通常不到一秒==。只有备份能回到过去的某一刻。', f: [
        { q: '下午三点有人误删了一张表，怎么恢复？', a: '1. 先停掉还在写这张表的程序，保护好现场和日志\n2. 找一台==新的机器==，恢复今天凌晨的全量备份\n3. 重放 [binlog](#mysql-log)，==停在误删的前一刻==\n4. 核对以后，把这张表导出来，再导回线上\n\n不要直接在线上恢复，否则三点以后别的表的新数据也没了。' },
        { q: '延迟从库有什么用？', a: '故意让一个从库==落后一小时==。误删以后，只要在一小时内发现，马上停住它，那份数据还在，比从备份恢复快得多。但是它只能防「发现得早」的情况，不能代替备份。' },
      ] },
      { lv: 2, q: '备份策略你会怎么设计？', a: '1. 每天一次全量，==日志持续归档==，这样能恢复到任意一刻\n2. 按 3-2-1 放：本地一份，恢复得快；另一个地区一份；再有一份锁定、不可删除的\n3. 写备份的账号==只能写，不能删==\n4. 保留策略：最近 7 天每天的，最近 5 周每周的，最近 12 个月每月的\n5. **每周自动恢复一次**，核对行数和几条关键数据，把耗时记下来\n6. 「多久没有新的备份了」做成告警', f: [
        { q: '为什么告警要写「多久没有新备份」，而不是「备份失败」？', a: '因为==任务可能根本没有运行==：机器没了、定时任务被删了、通知发不出去。没有运行，也就没有「失败」。GitLab 那次，失败通知就一直没有送到。检查结果，比检查过程可靠。' },
        { q: '备份里有用户的隐私数据，怎么办？', a: '加密后再存，密钥==和备份分开放==，而且密钥自己也要有备份。用户要求删除数据时，备份里的可以等它自然过期，但是恢复以后要重新执行一遍删除名单。' },
      ] },
      { lv: 3, q: '同城双活、两地三中心、异地多活，有什么区别？', a: '- **同城双活**：两个机房都接流量。离得近，可以同步复制，能防一个机房坏\n- **两地三中心**：同城两个，加上外地一个备用的。能防城市级的灾难，但外地那个==平时闲着，真用的时候心里没底==\n- **异地多活**：几个城市同时接流量。每个都是热的，切换最放心，也最复杂', f: [
        { q: '异地多活，最难的地方在哪？', a: '==同一条数据，两边同时改==。几十毫秒的距离，不可能每次都等对方确认。\n\n常用办法是按用户划分：每个用户固定在一个城市读写，入口按用户编号分流。这样绝大多数操作都在本地完成，数据再异步传到别处。' },
        { q: '库存、用户名这种全局唯一的数据呢？', a: '没法按用户分。要么仍然放在==一个中心==，其他城市远程访问，慢一点；要么提前分配，比如 1000 件库存先各分 500 件，本地扣，用完再调拨。所以多活通常==只做核心链路==，不是所有功能。' },
        { q: '为什么异地一定慢？能优化吗？', a: '光在光纤里每秒大约走 20 万公里，==相距 1000 公里，来回最少就要 10 毫秒==，再加上绕路和设备，实际更多。这是物理限制，只能减少来回的次数。' },
      ] },
      { lv: 2, q: '什么是静态稳定？为什么机房平时只用六成多？', a: '依赖出了问题，系统==不需要做任何改变就能继续工作==。放到机房上，就是平时就备够坏掉一个以后的容量，而不是坏了再去扩。\n\n三个机房，每个最多用到 66%；两个机房，每个最多 50%。', f: [
        { q: '老板说太浪费了，怎么办？', a: '- 多分几个机房：四个机房只要多备三分之一\n- 出事时关掉不重要的功能，[先保住核心](#resilience)，需要的余量就少了\n- 平时把离线任务放在余量里跑，出事时让出来\n\n再算一笔账：==停一小时的损失，和多出来的机器钱比一比==。' },
      ] },
      { lv: 2, q: '混沌工程怎么落地？从来没做过，从哪里开始？', a: '1. 先把[监控](#ops-metrics)和一键停止做好\n2. 从桌面推演开始，不碰系统也能发现一堆问题\n3. 在测试环境杀掉一个 Pod，看用户有没有感觉\n4. 再到生产，==1% 的流量，工作时间，相关的人都在==\n5. 每发现一个弱点，修好，再做一次来确认\n6. 稳定以后放进流水线，自动定期做', f: [
        { q: '在生产环境做，领导不同意怎么办？', a: '不用一上来就说生产。先在测试环境跑出一个真实的问题给大家看。再说明范围：1% 的流量，成功率掉 5% 就自动停。最后问一句：==这个故障迟早会发生，你希望它在周二下午来，还是在大促的零点来==？' },
      ] },
      { lv: 2, q: '怎么让一次故障只影响一部分用户？', a: '- **分批发布**：先 1%，再一个机房，再全部\n- **单元化**：用户分组，每组独立的服务和数据库\n- **洗牌分片**：每个用户随机分到几台机器\n- **隔离**：核心和非核心用不同的[线程池](#threads)、不同的数据库\n\n共同的思路是==不要让所有人依赖同一个东西==。', f: [
        { q: '洗牌分片为什么比普通分片好？', a: '8 台机器，每个用户用 2 台。\n\n普通分片：固定分成 4 组，一个坏用户==拖垮他那一组，25% 的人受影响==。\n洗牌分片：有 28 种组合，两台都一样的只有 ==1/28==。其他人最多有一台坏掉，换另一台重试就行。前提是客户端会重试。' },
      ] },
    ],
    refs: [
      ['AWS：四种容灾方案', 'https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html'],
      ['AWS：各方案的 RPO、RTO 范围', 'https://docs.aws.amazon.com/wellarchitected/latest/reliability-pillar/rel_planning_for_recovery_disaster_recovery.html'],
      ['AWS：高可用不是容灾', 'https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/high-availability-is-not-disaster-recovery.html'],
      ['Amazon：用可用区实现静态稳定', 'https://aws.amazon.com/builders-library/static-stability-using-availability-zones/'],
      ['Amazon：洗牌分片', 'https://aws.amazon.com/builders-library/workload-isolation-using-shuffle-sharding/'],
      ['GitLab：2017 年数据库事故复盘', 'https://about.gitlab.com/blog/2017/02/10/postmortem-of-database-outage-of-january-31/'],
      ['CISA：备份与 3-2-1 规则（PDF）', 'https://www.cisa.gov/sites/default/files/publications/data_backup_options.pdf'],
      ['Amazon S3：对象锁定', 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html'],
      ['Google SRE：数据完整性', 'https://sre.google/sre-book/data-integrity/'],
      ['PostgreSQL：持续归档与按时间点恢复', 'https://www.postgresql.org/docs/current/continuous-archiving.html'],
      ['混沌工程原则', 'https://principlesofchaos.org/'],
      ['Netflix：Chaos Monkey', 'https://github.com/Netflix/chaosmonkey'],
    ],
  });

  const tm = m => (m < 1 ? Math.max(1, Math.round(m * 60)) + ' 秒' : m < 100 ? +m.toFixed(m < 10 ? 1 : 0) + ' 分钟' : m < 2880 ? +(m / 60).toFixed(1) + ' 小时' : +(m / 1440).toFixed(1) + ' 天');

  /* ---------- 丢多少，停多久 ---------- */
  const K = { gap: 720, arch: 5, lag: 1 / 60, find: 10, ppl: 15, sw: 2, spd: 10 };
  const rec = (ev, pl, gb, mb) => { const copy = gb * 1000 / mb / 60, rep = K.gap / K.spd, drop = ev === 'drop', bak = pl !== 'repl', log = pl === 'log' || pl === 'both'; if (!drop && (pl === 'repl' || pl === 'both')) return { lost: K.lag, parts: [['确认并切到从库', K.sw]] }; if (drop && !bak) return { lost: Infinity, parts: [] }; return { lost: log ? (drop ? 0 : K.arch) : K.gap, parts: [...(drop ? [['过了一会儿才发现', K.find]] : []), ['找人、找备份', K.ppl], ['把备份拷回来', copy], ...(log ? [['重放 12 小时的日志', rep]] : [])] }; };
  CS.demo('ops-rpo', {
    type: 'widget', model: { rec, K }, title: '下午三点出事了：丢多少，停多久', intro: '约定：全量备份每天凌晨 3 点做完；日志每 5 分钟归档一次，重放比产生快 10 倍；从库平时落后 1 秒；误删 10 分钟后才被发现；找人和找备份要 15 分钟。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), cells = el('div.w-grid', { style: { gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', margin: '14px 0 0' } }), svg = S('svg', { viewBox: '0 0 940 190', role: 'img', 'aria-label': '从备份到恢复的时间线' }), stage = el('div.d-stage', { style: { border: '1px solid var(--rule)', borderRadius: '8px', margin: '12px 0' } }, el('div.d-svg', svg)), msg = el('div.w-msg', { 'aria-live': 'polite' }); stage.style.setProperty('--minw', '640px'); const s = new CS.Scene(svg, 940, 190); let nd = [];
      const draw = () => {
        nd.forEach(n => n.remove()); nd = []; const R = rec(v.e, v.p, v.g, v.s), inf = R.lost === Infinity, down = R.parts.reduce((a, p) => a + p[1], 0), X1 = K.gap + Math.max(inf ? 260 : down * 1.12, 200), X = t => 50 + t / X1 * 840, add = n => (nd.push(n), n), bk = v.p !== 'repl', lg = v.p === 'log' || v.p === 'both';
        cells.textContent = ''; const c = (a, b, col) => cells.append(el('div.w-cell', el('span', a), el('b', { style: { color: col } }, b))); c('丢了多久的数据（RPO）', inf ? '全部' : R.lost === 0 ? '一条都没丢' : (v.p === 'log' && v.e === 'power' ? '最多 ' : '') + tm(R.lost), inf || R.lost > 60 ? 'var(--bad)' : 'var(--ok)'); c('停了多久（RTO）', inf ? '救不回来' : tm(down), inf || down > 240 ? 'var(--bad)' : down > 30 ? 'var(--ink)' : 'var(--ok)');
        add(s.line(X(0), 96, X(X1), 96, { tone: 'gray', lw: 2 })); if (bk) { add(s.line(X(0), 72, X(0), 96, { tone: 'green', lw: 3 })); add(s.text(X(0) - 6, 60, '3:00 全量备份', { size: 14, tone: 'green', weight: 700, anchor: 'start' })); } if (lg) { const g = add(s.group(0, 0, { layer: 'mid' })), q = S('g', { class: 't-green' }, g.el); for (let t = 15; t <= K.gap; t += 15) S('line', { x1: X(t), x2: X(t), y1: 88, y2: 96, style: 'stroke:var(--e);stroke-width:1.4' }, q); add(s.text(X(K.gap / 2), 76, '日志一直在归档', { size: 13, tone: 'green' })); } if (v.p === 'repl' || v.p === 'both') add(s.text(X(K.gap / 2), lg ? 58 : 76, '从库一直在同步', { size: 13, tone: 'blue' }));
        const ev = X(K.gap); add(s.line(ev, 40, ev, 120, { tone: 'red', lw: 2.5 })); add(s.text(ev, 26, v.e === 'power' ? '15:00 数据库机器全坏' : '15:00 误删一张表', { size: 15, tone: 'red', weight: 700 }));
        if (!inf && R.lost > 0) { const x0 = Math.min(X(K.gap - R.lost), ev - 4), w = ev - x0; add(s.box(x0 + w / 2, 122, w, 22, { tone: 'red', solid: true, r: 3 })); add(s.text(w > 150 ? x0 + w / 2 : ev - 8, 152, '丢了 ' + tm(R.lost), { size: 15, tone: 'red', weight: 700, anchor: w > 150 ? 'middle' : 'end' })); }
        if (!inf) { let t = K.gap; const T = ['orange', 'yellow', 'orange', 'yellow']; R.parts.forEach((p, i) => { const x0 = X(t), w = Math.max(2, X(t + p[1]) - x0); add(s.box(x0 + w / 2, 122, w, 22, { tone: T[i], r: 2 })); t += p[1]; }); const xe = X(t); add(s.line(xe, 72, xe, 136, { tone: 'green', lw: 3 })); add(s.text(CS.clamp(xe, ev + 40, 860), 60, '恢复', { size: 15, tone: 'green', weight: 700 })); add(s.text(ev + 8, 152, '停了 ' + tm(down), { size: 15, tone: 'orange', weight: 700, anchor: 'start' })); } else add(s.text((ev + 890) / 2, 128, '从库 1 秒后也删了', { size: 15, tone: 'red', weight: 700 }));
        msg.innerHTML = CS.inline(inf ? '主库执行了删除，从库==一秒以后也忠实地执行了同样的删除==。两边都没有了，也没有别的地方可以找。**这就是为什么从库不是备份。**' : (R.parts.length > 1 ? '时间花在：' + R.parts.map(p => p[0] + ' **' + tm(p[1]) + '**').join('，') + '。' : '') + (v.p === 'full' ? '凌晨 3 点以后写入的，==全部没有了==。只要把日志也归档，就能恢复到出事前几分钟。' : v.p === 'log' ? (v.e === 'drop' ? '数据库还活着，日志是完整的，可以==重放到误删的前一刻停下来==。' : '最后几分钟还没归档的日志，跟着机器一起没了。') + (R.parts.find(p => p[0].startsWith('把备份'))[1] > 120 ? '数据太大，==拷回来就要几个小时==。大库要用磁盘快照，或者拆小。' : '') : v.e === 'power' ? '从库只落后一秒，马上顶上。==机器坏，靠从库最快==。' + (v.p === 'repl' ? '再试试「误删一张表」。' : '') : '从库帮不上忙，==最后还是靠备份和日志==。两样都要有：一个管快，一个管回到过去。')); stage.scrollLeft = stage.scrollWidth;
      };
      controls(bar, [{ type: 'seg', key: 'e', label: '出了什么事', value: 'power', choices: [['power', '数据库机器全坏'], ['drop', '误删一张表']] }, { type: 'seg', key: 'p', label: '平时有什么', value: 'full', choices: [['full', '每天全量'], ['log', '全量 + 日志'], ['repl', '只有从库'], ['both', '都有']] }, { type: 'range', key: 'g', label: '数据有多大', min: 100, max: 4000, step: 100, value: 500, fmt: x => (x < 1000 ? x + ' GB' : x / 1000 + ' TB') }, { type: 'range', key: 's', label: '拷贝速度', min: 50, max: 1000, step: 50, value: 200, fmt: x => x + ' MB/s' }], v, draw); root.append(bar, cells, stage, msg); draw(); requestAnimationFrame(() => { stage.scrollLeft = stage.scrollWidth; }); return () => s.destroy();
    },
  });

  /* ---------- 备份能不能用 ---------- */
  CS.demo('ops-backup', { type: 'widget', title: '真出事那天，这份备份能用吗', intro: '六种看起来都「做了备份」的情况。', mount(root) {
    CS.caseQuiz(root, [
      ['每天凌晨 2 点，把数据库导出到 /backup。\n/backup 和数据库在同一块硬盘上。', ['硬盘坏了，数据和备份一起没有', '凌晨 2 点太晚了', '应该先压缩再存'], 0, '这只能防误删，==防不了硬盘坏、机器丢、机房着火==。', '至少一份放到另一个地区，或者另一家云。'],
      ['0 2 * * *  pg_dump shop > /mnt/bak/shop.sql', ['定时任务应该写在流水线里', '应该用更新的导出工具', '失败了没有人知道，而且会先把昨天的好备份清空'], 2, '{>} 会==先把文件清空，再运行命令==。命令一失败，连昨天那份也没有了。', '每天一个文件名，写完再改成正式的名字。「超过 26 小时没有新备份」就告警。'],
      ['备份脚本稳定运行了三年，每天都显示成功。\n从来没有人恢复过。', ['三年没出问题，说明很可靠', '不知道能不能恢复，也不知道要多久', '应该改成每小时一次'], 1, '「成功」只说明命令没有报错。文件可能不完整，==也可能恢复要两天，而业务只能停一小时==。', '每周自动恢复到一台临时机器上，核对行数，记下耗时。'],
      ['备份放在对象存储里。\n应用服务器上的密钥，能写备份，也能删备份。', ['对象存储的速度太慢', '应该把密钥放进配置中心', '应用被攻破后，对方会先删备份，再加密数据'], 2, '勒索软件的第一步，==往往就是找备份、删备份==，这样你只能付钱。', '备份用单独的账号，只能写、不能删，再打开对象锁定。'],
      ['备份全部加密了。\n解密的密钥，存在那台数据库服务器上。', ['服务器没了，密钥也没了，备份再也打不开', '加密会让恢复变慢', '没有问题，很安全'], 0, '==打不开的备份，和没有备份一样==。这种事通常在恢复的那一刻才会发现。', '密钥放在独立的密钥系统里，它自己也要有备份。恢复演练时，从「拿密钥」开始练。'],
      ['数据库有一主两从，跨三个机房，同步复制。\n所以没有另外做备份。', ['三个机房还不够', '误删会马上同步到三个机房', '应该改成异步复制'], 1, '同步复制能保证三份==一模一样==，也包括错误。', '全量备份加上日志归档，能回到出错之前的那一刻。'],
    ], '每一份备份，都问一句：==真出事那天，我能在多久以内用上它？==答不上来，就去恢复一次。', '最大的问题是什么？');
  } });

  /* ---------- 四种容灾方案 ---------- */
  const PLAN = { cold: ['备份恢复', '¥', '几小时', '24 小时以内'], pilot: ['最小核心', '¥¥', '几分钟', '几十分钟'], warm: ['温备', '¥¥¥', '几秒', '几分钟'], live: ['多活', '¥¥¥¥', '接近零', '有可能是零'] };
  CS.demo('ops-switch', {
    title: '甲地整个没了，乙地怎么接上', size: [980, 430], minW: 760, options: [{ key: 'm', label: '方案', choices: Object.entries(PLAN).map(([k, x]) => [k, x[0]]) }],
    setup(s, o) {
      const m = o.m; s.n.u = s.host(490, 46, 'phone', { label: '用户', tone: 'blue', k: 0.9 }); s.panel(30, 100, 400, 300, '甲地'); s.panel(550, 100, 400, 300, '乙地');
      const bx = (x, y, w, t, tone) => s.box(x, y, w, 40, { label: t, tone, size: 14.5 }), gh = (x, y, w, t) => s.box(x, y, w, 40, { label: t, tone: 'gray', size: 13.5, dash: true });
      s.n.la = bx(230, 160, 130, '入口', 'blue'); s.d.aa = [130, 230, 330].map(x => bx(x, 240, 84, '应用', 'green')); s.n.da = bx(230, 330, 150, '数据库', 'orange'); const slot = (x, y, w, t, tone, has, no) => { const b = bx(x, y, w, t, tone); if (!has) { b.set({ o: 0 }); b.gh = gh(x, y, w, no); } return b; };
      s.n.lb = slot(750, 160, 130, '入口', 'blue', m === 'warm' || m === 'live', '还没有'); s.d.ab = [650, 750, 850].map((x, i) => slot(x, 240, 84, '应用', 'green', m === 'live' || (m === 'warm' && i === 1), m === 'cold' ? '还没有' : '没开')); s.n.db = slot(750, 330, 150, m === 'live' ? '数据库' : '从库', 'orange', m !== 'cold', '还没有'); s.n.bk = m === 'cold' ? s.chip(750, 376, '昨晚的备份文件', { tone: 'gray', size: 13.5 }) : null;
      s.line(306, 330, 674, 330, { dash: true, tone: 'gray', lw: 2 }); s.text(490, 314, { cold: '每晚传一份', pilot: '一直在同步', warm: '一直在同步', live: '互相同步' }[m], { size: 13.5, cls: 'mut2' }); s.chip(490, 240, '平时花费 ' + PLAN[m][1], { tone: 'yellow', size: 14 });
      s.up = async list => { for (const n of list) { n.set({ o: 1 }); if (n.gh) n.gh.set({ o: 0 }); if (!s.instant) await n.pop(200); } }; s.hit = async (to, ok, t) => { await s.fly(s.n.u, to, { label: t || (ok ? '下单' : '下单'), tone: ok ? 'green' : 'red', ms: 650, lost: ok ? 0 : 0.7 }); };
    },
    steps: o => { const m = o.m, [nm, , rp, rt] = PLAN[m], die = { t: '甲地整个断了', d: m === 'live' ? '甲地那一半用户马上受影响，==乙地那一半没有任何感觉==。' : '停电、光缆被挖断、火灾。==所有用户都打不开了==。', async run(s) { if (s.n.cf) { s.n.cf.set({ o: 0 }); s.n.db.tone('orange'); } [s.n.la, ...s.d.aa, s.n.da].forEach(n => n.tone('gray')); if (!s.instant) await Promise.all([s.n.la.shake(), s.n.da.shake()]); s.cross(396, 126); await s.hit(s.n.la, false); if (m === 'live') await s.hit(s.n.lb, true); } }, end = d => ({ t: '恢复了', d, async run(s) { await s.hit(s.n.lb, true); s.n.res = s.chip(490, 416, '丢：' + rp + '，停：' + rt, { tone: m === 'cold' ? 'red' : m === 'pilot' ? 'yellow' : 'green', size: 13, w: 210 }); } });
      return m === 'cold' ? [
        { t: '平时：乙地只存着备份文件', d: '最便宜。每天晚上把备份传过去，乙地==一台机器都没有开==。', async run(s) { await s.hit(s.n.la, true); await s.fly(s.n.da, s.n.bk, { label: '备份', tone: 'gray', ms: 800 }); } }, die,
        { t: '从零开始搭', d: '用[代码](#ops-iac)把网络和机器建出来，部署应用。==没有代码的话，这一步可能要好几天==，因为没有人记得全部的配置。', async run(s) { await s.up([s.n.lb, ...s.d.ab]); } },
        { t: '把备份拷回来', d: '数据库越大越慢，这往往是最长的一步。昨晚以后的数据，==全部没有了==。', async run(s) { s.n.bk.tone('orange'); await s.up([s.n.db]); s.n.db.label('数据库'); } }, end('改域名，用户从乙地进来。适合停一天也没关系的内部系统。'),
      ] : m === 'pilot' ? [
        { t: '平时：只开着数据库', d: '最难搬的是数据，所以数据库一直开着、一直同步。应用只是==准备好了，没有启动==。英文叫 pilot light，就是热水器里一直点着的那个小火苗。', async run(s) { await s.hit(s.n.la, true); await s.fly(s.n.da, s.n.db, { label: '同步', tone: 'orange', ms: 700 }); } }, die,
        { t: '把应用开起来', d: '镜像和配置都是现成的，启动、扩容到足够的数量。==它自己接不了请求，一定要先做这一步==。', async run(s) { await s.up([s.n.lb, ...s.d.ab]); } },
        { t: '把从库升成主库', d: '最后几秒没同步过来的，可能会丢。==升之前要确认甲地真的停了==，不然两边都以为自己是主库。', async run(s) { s.n.db.label('主库').tone('green'); if (!s.instant) await s.n.db.pulse(2); } }, end('用户从乙地进来。花的钱主要是一个数据库，适合大多数业务。'),
      ] : m === 'warm' ? [
        { t: '平时：开着一套缩小版', d: '什么都有，只是机器少。==它随时能处理请求==，可以每天发几个真实的请求过去，确认它是好的。', async run(s) { await s.hit(s.n.la, true); await s.fly(s.n.da, s.n.db, { label: '同步', tone: 'orange', ms: 700 }); } }, die,
        { t: '升主库，切流量', d: '从库升成主库，入口改到乙地。==几分钟内就能接上==。', async run(s) { s.n.db.label('主库').tone('green'); if (!s.instant) await s.n.db.pulse(1); await s.hit(s.n.lb, true); } },
        { t: '一边接，一边扩容', d: '刚开始只有平时几分之一的机器。要提前算好：==扩容完成之前，先限流、先关掉不重要的功能==。', async run(s) { await s.up([s.d.ab[0], s.d.ab[2]]); } }, end('和最小核心的区别只有一条：==这一套不用做任何准备，就能先接上==。'),
      ] : [
        { t: '平时：两边都在接流量', d: '一半用户进甲地，一半进乙地。==每一条路每天都在真实地跑==，不用担心「备用的到底能不能用」。', async run(s) { await s.hit(s.n.la, true); await s.hit(s.n.lb, true); await s.fly(s.n.da, s.n.db, { label: '同步', tone: 'orange', ms: 550 }); await s.fly(s.n.db, s.n.da, { label: '同步', tone: 'orange', ms: 550 }); } },
        { t: '真正的代价，也在平时', d: '两边都能写，==同一条数据同时被改，听谁的==？常见的做法是按用户划分：每个用户固定在一个城市写。这会影响到每一个功能怎么设计。', async run(s) { [s.n.da, s.n.db].forEach(n => n.tone('red')); s.n.cf = s.chip(490, 362, '改了同一条？', { tone: 'red', size: 13.5 }); if (!s.instant) await Promise.all([s.n.da.pulse(1), s.n.db.pulse(1)]); } }, die,
        { t: '入口自动把人都带到乙地', d: '健康检查发现甲地没有回应，就不再往那边分。前提是乙地==平时只用了一半的容量==，否则一下子翻倍，也会跟着倒。', async run(s) { await s.hit(s.n.lb, true, '甲地的用户'); s.d.ab.forEach(b => b.tone('yellow')); } }, end('最快，也最贵、最难。通常只有核心的几条业务会这样做。'),
      ]; },
  });

  /* ---------- 坏一个机房 ---------- */
  const azNew = (n, plan, boot) => ({ t: 0, down: null, n, plan, boot, L: 1200, cap: plan ? 1200 / (n - 1) : 1200 / n * 1.15, extra: 0, fail: 0, now: 1 }), DET = 10;
  const azTick = (d, h) => { d.t += h; if (d.down == null) return; const T = d.t - d.down, live = d.n - 1; if (T <= DET) { d.fail += d.L / d.n * h; d.now = 1 - 1 / d.n; return; } const need = Math.max(0, d.L / live - d.cap); d.extra = d.plan ? 0 : need * CS.clamp((T - DET - d.boot * 60) / 60, 0, 1); const lack = Math.max(0, d.L / live - d.cap - d.extra) * live; d.fail += lack * h; d.now = 1 - lack / d.L; };
  CS.demo('ops-az', {
    type: 'sim', model: { azNew, azTick, DET }, title: '一个机房断电，剩下的扛得住吗', size: [980, 400], minW: 740,
    stats: [{ key: 'b', label: '一共买了', tone: 'yellow' }, { key: 'o', label: '现在的成功率', tone: 'green' }, { key: 'f', label: '失败的请求', tone: 'red' }, { key: 't', label: '断电以后', tone: 'blue' }],
    controls: [{ type: 'button', label: '让机房 A 断电', tone: 'red', act: (s, v, api) => { const d = s.d.m; if (d.down != null) return; d.down = d.t; s.d.z[0].name.tone('red').label('机房 A，断电'); api.log('机房 A 没了。健康检查要 10 秒才发现，==这 10 秒里还在往那边送请求==。画面按 30 倍快进。'); } }, { type: 'seg', key: 'n', label: '几个机房', value: 3, reset: true, choices: [[2, '2 个'], [3, '3 个'], [4, '4 个']] }, { type: 'seg', key: 'p', label: '怎么准备', value: 0, reset: true, choices: [[0, '刚好够用，坏了再扩容'], [1, '平时就留够']] }, { type: 'range', key: 'b', label: '新机器要多久才能用', min: 1, max: 15, step: 1, value: 5, fmt: x => x + ' 分钟', reset: true }],
    init(s, v, api) {
      const d = s.d.m = azNew(+v.n, +v.p, +v.b), W = 104, G = 132, x0 = 300 - (d.n - 1) * G / 2, B = 330, H = q => q * 0.19; s.d.end = false; s.d.z = Array.from({ length: d.n }, (_, i) => { const x = x0 + i * G, g = s.group(0, 0, { layer: 'mid' }), a = S('g', { class: 't-green' }, g.el), r = S('g', { class: 't-red' }, g.el), y = S('g', { class: 't-yellow' }, g.el); const f = S('rect', { x: x - W / 2, width: W, style: 'fill:var(--e);opacity:.55' }, a), ov = S('rect', { x: x - W / 2, width: W, style: 'fill:var(--e);opacity:.8' }, r), ex = S('rect', { x: x - W / 2, width: W, style: 'fill:none;stroke:var(--e);stroke-width:2;stroke-dasharray:5 4' }, y), c = S('rect', { x: x - W / 2, width: W, y: B - H(d.cap), height: H(d.cap), style: 'fill:none;stroke:var(--ink2);stroke-width:2' }, g.el); return { f, ov, ex, c, name: s.text(x, B + 20, '机房 ' + 'ABCD'[i], { size: 15, weight: 700 }), v: s.text(x, B + 42, '', { size: 13.5, cls: 'mut2' }) }; });
      s.text(300, 34, '方框是能扛多少，绿色是正在扛多少', { size: 14, cls: 'mut2' }); s.d.p = s.plot(650, 70, 280, 240, { xmax: 20, ymax: 100, yt: [0, 50, 100], xt: [0, 10, 20], yu: '%', yl: '成功率', xl: '断电以后，分钟' }); s.d.p.line('a', 'green', { lw: 3 }); s.d.last = -1;
      s.d.paint = () => { const T = d.down == null ? -1 : d.t - d.down; s.d.z.forEach((z, i) => { const dead = i === 0 && T >= 0, q = T < 0 ? d.L / d.n : T <= DET ? d.L / d.n : dead ? 0 : d.L / (d.n - 1), cp = d.cap + (i ? d.extra : 0), k = Math.min(q, cp), o = Math.max(0, q - cp); z.f.setAttribute('y', B - H(k)); z.f.setAttribute('height', H(dead ? 0 : k)); z.ov.setAttribute('y', B - H(cp) - H(o)); z.ov.setAttribute('height', dead ? 0 : H(o)); z.ex.setAttribute('y', B - H(cp)); z.ex.setAttribute('height', i ? H(d.extra) : 0); z.c.style.opacity = dead ? 0.25 : 1; z.v.label(dead ? (T <= DET ? '还在收到请求' : '已经摘掉') : o > 0 ? '超出 ' + Math.round(o / cp * 100) + '%' : '用了 ' + Math.round(q / cp * 100) + '%').tone(o > 0 ? 'red' : 'gray'); }); }; s.d.paint();
      api.stat('b', +(d.cap * d.n / d.L).toFixed(2) + ' 倍的机器'); api.stat('o', '100%', 'green'); api.stat('f', '0'); api.stat('t', '还没断'); api.log(d.plan ? '每个机房平时只用到 ' + Math.round(100 * (d.n - 1) / d.n) + '%，看着很浪费。现在让机房 A 断电。' : '每个机房只比平时多备了 15%，很省钱。现在让机房 A 断电。');
    },
    tick(s, dt, v, api) {
      const d = s.d.m; if (d.down == null) return; let left = dt * 30; if (d.t - d.down > 1200) left = 0; while (left > 1e-9) { const h = Math.min(0.25, left); left -= h; azTick(d, h); } const T = d.t - d.down; s.d.paint(); if (Math.floor(T / 5) !== s.d.last && T <= 1200) { s.d.last = Math.floor(T / 5); s.d.p.push('a', T / 60, d.now * 100); }
      api.stat('o', +(d.now * 100).toFixed(1) + '%', d.now > 0.999 ? 'green' : d.now > 0.9 ? 'yellow' : 'red'); api.stat('f', Math.round(d.fail).toLocaleString('en-US')); api.stat('t', tm(Math.min(T, 1200) / 60));
      if (T > DET + 2 && !s.d.end && (d.plan || T > DET + d.boot * 60 + 62)) { s.d.end = true; api.log(d.plan ? '只有健康检查那 10 秒受了影响。之后剩下的机房正好扛住，==没有任何人做任何事==。这就是静态稳定。' + (d.n > 2 ? '' : '不过两个机房要买 2 倍的机器，换成 3 个只要 1.5 倍。') : '新机器终于来了，等了 ' + d.boot + ' 分多钟，失败了 **' + Math.round(d.fail).toLocaleString('en-US') + '** 个请求。而且这还是==一切顺利、抢得到机器==的情况。再试试「平时就留够」。'); } else if (T > DET && !s.d.end && !d.plan && s.d.last < 14) api.log('剩下的机房每个都超载了，多出来的请求==被限流挡掉==。扩容已经开始，可是新机器要 ' + d.boot + ' 分钟才能用。');
    },
  });

  /* ---------- 洗牌分片 ---------- */
  const comb = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return Math.round(r); }, pick = (mode, n, k, i) => { if (mode === 'all') return Array.from({ length: n }, (_, j) => j); if (mode === 'shard') { const g = i % Math.floor(n / k); return Array.from({ length: k }, (_, j) => g * k + j); } let x = Math.imul(i + 1, 2654435761) >>> 0; const a = Array.from({ length: n }, (_, j) => j); for (let j = 0; j < k; j++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; const r = j + Math.floor(x / 4294967296 * (n - j)); [a[j], a[r]] = [a[r], a[j]]; } return a.slice(0, k).sort((p, q) => p - q); };
  CS.demo('ops-shuffle', {
    type: 'widget', model: { comb, pick }, title: '一个坏用户，会连累多少人', intro: '每个小方块是一个用户，一共 120 个。点其中一个，他会发来一种能把机器弄垮的请求，分给他的机器全部倒下。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), W = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '7px', margin: '14px 0 12px' } }), U = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(26px, 1fr))', gap: '5px', margin: '0 0 12px' } }), cells = el('div.w-grid', { style: { gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); let bad = 7;
      const btn = Array.from({ length: 120 }, (_, i) => { const b = el('button', { type: 'button', 'aria-label': '用户 ' + (i + 1), style: { height: '26px', padding: 0, border: '1px solid var(--rule)', borderRadius: '5px', cursor: 'pointer' }, onclick: () => { bad = i; draw(); } }); U.append(b); return b; });
      const draw = () => {
        const n = +v.n, k = +v.k, P = btn.map((_, i) => pick(v.m, n, k, i)), D = new Set(P[bad]); let full = 0, part = 0; W.textContent = ''; for (let j = 0; j < n; j++) W.append(el('div', { style: { padding: '6px 11px', borderRadius: '7px', font: '600 14px var(--sans)', border: '1.5px solid ' + (D.has(j) ? 'var(--bad)' : 'var(--ok)'), color: D.has(j) ? 'var(--bad)' : 'var(--ok)', background: 'var(--panel)' } }, '机器 ' + (j + 1) + (D.has(j) ? ' ✕' : ''))); P.forEach((p, i) => { const h = p.filter(x => D.has(x)).length, c = i === bad ? 'var(--ink)' : h === p.length ? 'var(--bad)' : h ? 'color-mix(in srgb, var(--yellow-e, #c90) 55%, var(--panel))' : 'color-mix(in srgb, var(--ok) 28%, var(--panel))'; if (i !== bad) { if (h === p.length) full++; else if (h) part++; } btn[i].style.background = c; btn[i].title = '用户 ' + (i + 1) + '：机器 ' + p.map(x => x + 1).join('、'); });
        const C = v.m === 'all' ? 1 : v.m === 'shard' ? Math.floor(n / k) : comb(n, k); cells.textContent = ''; const c = (a, b, col) => cells.append(el('div.w-cell', el('span', a), el('b', { style: col ? { color: col } : {} }, b))); c('被连累，完全不能用', full + ' 人', full ? 'var(--bad)' : 'var(--ok)'); c('少了几台，重试就好', part + ' 人'); c('一共有几种组合', C.toLocaleString('en-US') + ' 种');
        msg.innerHTML = CS.inline(v.m === 'all' ? '所有人共用全部机器。一个坏请求打垮一台，换到下一台，再打垮一台……==最后全部倒下，一个人害了所有人==。' : v.m === 'shard' ? '固定分成 ' + C + ' 组。坏用户那一组全部倒下，==同组的 ' + full + ' 个人什么也没做，却一起不能用了==。其他组完全不受影响。' : '每个人随机分到 ' + k + ' 台，一共 ' + C.toLocaleString('en-US') + ' 种组合。和坏用户==一模一样的平均只有 1/' + C.toLocaleString('en-US') + '==。黄色的人手里还有别的机器，换一台重试就行。' + (k < 4 || n < 24 ? '把机器和每人的台数调大，看看红色还剩几个。' : ''));
      };
      controls(bar, [{ type: 'seg', key: 'm', label: '怎么分', value: 'all', choices: [['all', '不分'], ['shard', '固定分组'], ['mix', '洗牌分片']] }, { type: 'seg', key: 'n', label: '机器', value: 8, choices: [[8, '8 台'], [12, '12 台'], [24, '24 台']] }, { type: 'seg', key: 'k', label: '每人用', value: 2, choices: [[2, '2 台'], [4, '4 台']] }], v, draw); root.append(bar, W, U, cells, msg); draw();
    },
  });

  /* ---------- 混沌实验 ---------- */
  const EXP = { cache: { n: '缓存全部断开', h: '缓存挂了，首页仍然打得开', fix: '限流，加上过期数据兜底' }, slow: { n: '推荐服务变慢到 3 秒', h: '推荐变慢，不影响首页', fix: '200 毫秒超时，加上默认推荐' }, kill: { n: '杀掉 4 台应用里的 1 台', h: '少一台应用，用户没有感觉', fix: '失败了换一台重试' } }, BASE = 0.999;
  const succ = (x, g, T) => BASE * (T < 0 || g ? 1 : x === 'cache' ? 300 / 1000 : x === 'slow' ? 400 / 3.05 / 1000 : T < 10 ? 0.75 : 1), chNew = (x, g, b, st) => ({ x, g, b, st, t: 0, bad: 0, hurt: 0, off: null, now: BASE });
  const chTick = (d, h) => { d.t += h; const T = d.t - 20, on = T >= 0 && T < 60 && d.off == null; d.now = on ? succ(d.x, d.g, T) : BASE; d.hurt += 1000 * d.b * (BASE - d.now) * h; if (on && d.st) { d.bad = d.now < BASE - 0.05 ? d.bad + h : 0; if (d.bad >= 5 - 1e-9) d.off = d.t; } };
  CS.demo('ops-chaos', {
    type: 'sim', model: { succ, chNew, chTick, EXP }, title: '做一次混沌实验', size: [980, 400], minW: 740,
    stats: [{ key: 'o', label: '实验组的成功率', tone: 'green' }, { key: 'h', label: '受影响的请求', tone: 'red' }, { key: 't', label: '实验进行到', tone: 'blue' }],
    controls: [{ type: 'button', label: '开始实验', tone: 'green', act: (s, v, api) => { if (s.d.go) return; s.d.go = true; api.log('先跑 20 秒，看两组平时是不是一样。然后动手：==' + EXP[v.x].n + '==。'); } }, { type: 'seg', key: 'x', label: '弄坏什么', value: 'cache', reset: true, choices: [['cache', '缓存断开'], ['slow', '下游变慢'], ['kill', '杀掉一台']] }, { type: 'seg', key: 'b', label: '影响多少流量', value: 0.01, reset: true, choices: [[0.01, '1%'], [0.1, '10%'], [1, '100%']] }, { type: 'toggle', key: 'g', label: '已经做了保护', value: false, reset: true }, { type: 'toggle', key: 'st', label: '不对劲就自动停', value: true, reset: true }],
    init(s, v, api) {
      const E = EXP[v.x]; s.d.m = chNew(v.x, !!v.g, +v.b, !!v.st); s.d.go = false; s.d.end = false; s.d.last = -1; s.d.hit = false; s.n.u = s.host(70, 200, 'phone', { label: '每秒 1000 次', tone: 'blue' }); s.n.c = s.box(240, 120, 150, 54, { label: '对照组', sub: +v.b === 1 ? '没有了' : +((1 - v.b) * 100).toFixed(0) + '% 的流量', tone: +v.b === 1 ? 'gray' : 'blue', size: 16, subMono: false }); s.n.e = s.box(240, 280, 150, 54, { label: '实验组', sub: v.b * 100 + '% 的流量', tone: 'green', size: 16, subMono: false }); s.line(104, 190, 160, 132, { tone: 'gray', lw: 2 }); s.line(104, 210, 160, 268, { tone: 'gray', lw: 2 }); s.n.f = s.chip(240, 340, '一切正常', { tone: 'gray', size: 13.5, w: 220 });
      s.d.p = s.plot(420, 66, 520, 270, { xmax: 90, ymax: 100, yt: [0, 50, 100], xt: [0, 20, 40, 60, 80], yu: '%', yl: '成功率', xl: '秒' }); s.d.p.line('c', 'blue', { lw: 5 }); s.d.p.line('e', 'orange', { lw: 3 }); s.text(940, 40, '蓝：对照组　橙：实验组', { size: 13.5, cls: 'mut2', anchor: 'end' }); s.text(160, 30, '假设：' + E.h, { size: 15.5, weight: 700, anchor: 'start', tone: 'purple' }).set({ x: 36 }); s.d.v = s.line(420 + 520 * 20 / 90, 66, 420 + 520 * 20 / 90, 336, { tone: 'red', lw: 1.6, dash: true }); s.d.v.set({ o: 0 });
      api.stat('o', '99.9%', 'green'); api.stat('h', '0'); api.stat('t', '还没开始'); api.log('假设是「' + E.h + '」。你觉得成立吗？按「开始实验」。');
    },
    tick(s, dt, v, api) {
      const d = s.d.m; if (!s.d.go || d.t >= 90) return; let left = Math.min(dt * 5, 90 - d.t); while (left > 1e-9) { const h = Math.min(0.1, left); left -= h; chTick(d, h); } const T = d.t - 20, on = T >= 0 && T < 60 && d.off == null; if (T >= 0 && !s.d.hit) { s.d.hit = true; s.d.v.set({ o: 1 }); s.n.f.label(EXP[d.x].n).tone('red'); } if (!on && T > 0 && !s.d.rec) { s.d.rec = true; s.n.f.label(d.off != null ? '自动停止，已恢复' : '实验结束，已恢复').tone('green'); } s.n.e.tone(d.now < 0.95 ? 'red' : 'green');
      if (Math.floor(d.t * 2) !== s.d.last) { s.d.last = Math.floor(d.t * 2); if (d.b < 1) s.d.p.push('c', d.t, BASE * 100); s.d.p.push('e', d.t, d.now * 100); } const hurt = Math.round(d.hurt), num = x => Math.round(x).toLocaleString('en-US');
      api.stat('o', +(d.now * 100).toFixed(1) + '%', d.now > 0.95 ? 'green' : 'red'); api.stat('h', num(hurt), hurt ? 'red' : 'green'); api.stat('t', Math.round(d.t) + ' 秒');
      if (d.t >= 90 - 1e-6 && !s.d.end) { s.d.end = true; const real = 1000 * (BASE - succ(d.x, false, 1)) * (d.x === 'kill' ? 10 : 1800); api.log(d.g ? '两条线==一直重合，假设成立==。你现在知道它扛得住，而不是「应该扛得住」。' + (d.b < 0.5 ? '下一步可以把范围放大到 ' + (d.b === 0.01 ? '10%' : '100%') + '。' : '') : '**假设不成立**，找到了一个弱点。代价是 **' + num(hurt) + '** 个请求' + (d.b === 1 ? '，==而且没有对照组，一开始根本分不清是不是实验造成的==' : '') + '。' + (d.x === 'kill' ? '健康检查要 10 秒才摘掉它，这期间四分之一的请求会失败。' : '同样的事在半夜真的发生，30 分钟后才恢复的话，会影响 **' + num(real) + '** 个。') + '修法：' + EXP[d.x].fix + '。打开「已经做了保护」，再验证一次。'); }
    },
  });
})();
