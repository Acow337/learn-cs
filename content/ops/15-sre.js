(() => {
  const CS = window.CS, { el, S } = CS;

  CS.chapter({
    id: 'ops-sre', line: 'D', no: 15, freq: 3,
    name: 'SLO 与应急：半夜被叫醒以后', short: 'SLO 与应急', en: 'SRE, SLO & Incident Response', kw: 'SRE SLI SLO SLA 错误预算 error budget 可用性 几个九 燃烧率 burn rate 多窗口 应急 故障处理 on-call 值班 MTTD MTTR 止血 回滚 复盘 postmortem 无责 事故指挥 IC 琐事 toil 自动化',
    sum: '定多高的目标，坏了多少算严重，半夜被叫醒以后先做什么。',
    lead: '系统一定会坏。成熟的团队不是不出故障，而是==事先说好能坏多少，坏了能很快恢复，同样的错不犯第二次==。',
    tldr: [
      '**SLI** 是量出来的数，**SLO** 是自己定的目标，**SLA** 是写进合同、做不到要赔钱的。',
      '不追求 100%。剩下的那 0.1% 叫==错误预算==，是可以花的。',
      '99.9% 一个月能坏 **43 分钟**，99.99% 只有 **4 分钟**，人根本来不及动手。',
      '必需的下游越多，上限越低：10 个 99.9% 连乘，只剩 99%。',
      '告警看==预算烧得多快==：烧得快马上打电话，烧得慢开工单。',
      '半夜出事，==先止血，再找原因==。刚发布过，就先回滚。',
      '人一多就要分工：一个指挥，一个动手，一个对外说明。',
      '复盘==不怪人==，要问的是：为什么系统允许这个错误发生？',
    ],
    body: String.raw`
## 先说好，能坏多少

| | 是什么 | 例子 |
|---|---|---|
| **SLI** 指标 | 量出来的数 | 过去 30 天，99.95% 的下单在 1 秒内成功 |
| **SLO** 目标 | 自己定的线 | 要达到 99.9% |
| **SLA** 合同 | 对客户的承诺，==做不到要赔== | 低于 99.5% 退 10% 的钱 |

SLI 最好写成一个比例：==好的请求 ÷ 全部请求==。用户输错密码的 4xx 不算坏，超过 1 秒才返回的 200 要算坏。

SLO 一定要比 SLA 严一点，==自己先发现，别等客户来索赔==。

### 为什么不定 100%

1. 做不到，而且每多一个 9，成本往往是==成倍地涨==
2. 用户感觉不到。手机信号、家里的宽带，本来就没有那么稳
3. 从此==什么都不敢改了==，因为每次改动都有风险

所以反过来看：99.9% 的意思是，==允许坏掉 0.1%==。这 0.1% 就是**错误预算**。

@demo ops-nines

## 错误预算：让「要快」和「要稳」不再吵架

开发想多上线，运维想少出事，两边天然对立。有了预算，就变成一条==大家事先同意的规则==：

- **预算还有剩**：放心发布，可以试新东西
- **快用完了**：放慢，先补测试、补监控
- **用完了**：==停止发布新功能==，只放行严重问题和安全修复，直到回到目标以内

Google 公开的那份政策还规定：==单次事故用掉四周预算的 20% 以上，必须写复盘==。

:::why 这为什么有用
不用再争论「这次上线危不危险」。预算是数字，规则是提前写好的。而且它==奖励了稳定的团队==：越稳，剩得越多，就能发得越快。
:::

## 按烧得多快来告警

[上上站](#ops-metrics)讲过，固定的阈值总是顾此失彼。换个问法：==照现在这个速度，预算多久会烧完==？

> 燃烧率 = 现在的失败率 ÷ 允许的失败率

燃烧率是 1，刚好 30 天烧完；是 14.4，==两天就没了==。Google 推荐这样三档：

| 做什么 | 长窗口 | 短窗口 | 燃烧率 | 已经烧掉 |
|---|---|---|---|---|
| 打电话 | 1 小时 | 5 分钟 | 14.4 | 2% |
| 打电话 | 6 小时 | 30 分钟 | 6 | 5% |
| 开工单 | 3 天 | 6 小时 | 1 | 10% |

@demo ops-burn

:::deep 为什么要两个窗口
- **长窗口**保证==问题够大==，一闪而过的不算
- **短窗口**保证==现在还在发生==。没有它，故障早就好了，告警还会再响一个小时

短窗口一般取长窗口的 1/12。
:::

:::warn 流量很少的服务不适用
一小时只有 10 个请求，失败一个，失败率就是 10%，马上触发。这种服务可以定时发一些==模拟请求==，或者把几个小服务合起来算。
:::

## 半夜被叫醒以后

> 接住 → 看影响 → **止血** → 通报 → 查原因 → 收尾

顺序里最重要的是第三步。飞机出故障，飞行员的第一件事是==把飞机飞稳==，而不是研究哪里坏了。

| 止血的手段 | 什么时候用 |
|---|---|
| [回滚](#ops-release) | 刚发布过，或者刚改过配置 |
| 关掉功能开关 | 只有某个新功能有问题 |
| 切走流量 | 一个机房或一批机器有问题 |
| 扩容 | 流量真的变多了，而且==瓶颈是可以加的== |
| 限流、降级 | 扛不住了，先保住下单这种最重要的 |
| 重启 | 内存泄漏、死锁。==先留下现场再重启== |

@demo ops-timeline

### 人多了，就要分工

一个人处理不了的时候，马上分出三个角色：

- **指挥**：只做决定、分任务，==自己不动手==
- **操作**：唯一可以改线上系统的人，避免几个人同时改、互相打架
- **通报**：定时告诉其他人现状，让前两位不被打扰

什么时候算「事故」？Google 的标准是==满足一条就算==：需要叫第二个团队；客户已经看得见；集中查了一小时还没解决。早一点宣布，比晚了强。

@demo ops-incident-quest

## 复盘：不怪人

==你没法修好人，但是可以修好系统==。如果结论是「某某粗心」，下次换一个人，还会再错。

一份复盘要写：影响了多少人、多久、时间线、原因、==哪些地方是靠运气==、改进项。每个改进项都要有负责人和日期，否则等于没写。

@demo ops-blame

## 琐事，和值班的人

**琐事**（toil）是指：手工的、重复的、可以自动化的、==做完不留下任何长期好处==、而且业务越大越多的活。比如手动扩容、手动加账号。

Google 的规定是，琐事==不能超过工作时间的一半==。它会自己长大，不管的话很快就占满。

@demo ops-toil

:::tip 值班也要有上限
- 每 12 小时最多 2 次事故。处理一次，加上写复盘和修复，平均要花 6 个小时
- 有主班和副班，至少 8 个人轮，==每人一个月只值一周==，要么主班，要么副班
- 响了却不用做任何事的告警，==当周就改掉==
:::
`,
    myths: [
      { s: '可用性目标当然是定得越高越好。', v: false, w: '越高越贵，而且会让人不敢发布。应该==刚好让用户满意==。超出很多，说明太保守，可以发得更快一些。' },
      { s: '一个服务有 10 个必需的下游，每个都是 99.9%，那它自己最多也只能做到 99% 左右。', v: true, w: '0.999 的 10 次方约等于 0.990。想要更高，就得让一部分下游==变成可以没有的==：缓存、降级、默认值。' },
      { s: '处理故障的第一步，是找到根本原因。', v: false, w: '第一步是==让用户恢复==。原因可以天亮再查，只要先把日志、内存快照留下来。' },
      { s: '99.99% 的目标，30 天里只能坏 4 分多钟。', v: true, w: '30 天有 43200 分钟，万分之一是 4.32 分钟。==人被叫醒、打开电脑就不止这么久==，所以必须靠自动切换。' },
    ],
    qa: [
      { lv: 3, q: 'SLI、SLO、SLA 分别是什么？', a: '- **SLI**：实际量出来的数，比如「99.95% 的请求在 1 秒内成功」\n- **SLO**：我们自己定的目标，比如 99.9%\n- **SLA**：和客户签的合同，没达到要赔偿\n\n一句话区分：==没做到会怎样==？没有明确后果的，就是 SLO；要赔钱的，才是 SLA。', f: [
        { q: 'SLO 该定多少？', a: '1. 先量现在是多少\n2. 问用户能接受多少，==从体验出发==，不是从技术出发\n3. 看下游的上限，不能比它们连乘起来还高\n4. 先定松一点，跑一两个月再调\n\n不同接口可以不一样：下单 99.95%，推荐 99% 就够了。' },
        { q: '为什么要看 30 天滚动，而不是自然月？', a: '自然月每到 1 号就清零，==31 号出的大事故，第二天就当没发生过==。滚动窗口更接近用户的感受。缺点是和财务、合同的月份对不上，所以 SLA 常常还是按自然月。' },
      ] },
      { lv: 3, q: '什么是错误预算？用完了会怎样？', a: '目标是 99.9%，剩下的 0.1% 就是预算：100 万次请求里，可以失败 1000 次。\n\n发布、实验、机器故障都从里面扣。用完了就==停止发布新功能==，把人力转去做稳定性，直到恢复。它把「要快还是要稳」的争论，变成了一条事先约好的规则。', f: [
        { q: '预算用完了，业务方坚持要上线，怎么办？', a: '规则里要提前写好例外由谁批准，比如部门负责人，并且==签字的人要承担后果==。另外安全修复和严重问题本来就不受限制。最怕的是每次都破例，那等于没有规则。' },
        { q: '预算每个月都剩很多，说明什么？', a: '说明太保守了。可以==发布得更频繁==、多做一些实验，或者降低成本。也可能是 SLO 定得太松，用户其实已经不满意了，要对照投诉量看一看。' },
      ] },
      { lv: 3, q: '线上出故障了，你怎么处理？', a: '1. **接住**：先回应告警，让别人知道有人在处理\n2. **看影响**：多少用户、哪些功能，还在扩大吗\n3. **止血**：==最近改过什么==？有发布就回滚，有开关就关掉。不行再切流量、限流、降级\n4. **通报**：每隔十几分钟说一次现状，说清楚下次什么时候更新\n5. **确认恢复**：看指标回到正常，积压也处理完\n6. **复盘**：第二天写时间线、原因、改进项\n\n==全程记录时间==，复盘的时候才说得清。', f: [
        { q: '一定要先回滚吗？还没确定是不是这次发布引起的。', a: '时间对得上，就先回滚。==回滚的代价很小，判断错了也只是损失几分钟==。例外是数据库结构已经改了、旧版本不认识新数据，这时候优先关功能开关。' },
        { q: '重启能解决，要不要直接重启？', a: '用户正在受影响，就可以。但是==先花几十秒留下现场==：线程栈、内存快照、连接状态。或者只摘掉一台不重启，留着查，其余的重启。否则过两天还会再来一次。' },
        { q: '查了半小时还没有头绪，怎么办？', a: '- ==叫人==，不丢脸。半小时到一小时没进展就该升级\n- 换个思路：不找原因，先找能绕过去的办法\n- 把怀疑过的、已经排除的写下来，新来的人不用重走一遍' },
      ] },
      { lv: 3, q: '讲一次你处理过的线上故障。', a: '按时间线讲，四分钟以内：\n\n1. **背景**：什么服务，多大流量，一句话\n2. **现象和影响**：几点，什么指标，==影响了多少人==，要有数字\n3. **怎么定位**：先怀疑什么，用什么证据排除，怎么找到的\n4. **怎么止血**：做了什么，几分钟恢复\n5. **后来改了什么**：加了哪个告警、哪个测试、哪个限制，==同样的事不会再发生==\n\n面试官最想听的是第 3 步和第 5 步。', f: [
        { q: '我没有处理过大故障，怎么说？', a: '说小的也可以，关键是==过程完整==：课程项目里连接池用光了、磁盘满了，都行。也可以讲压测时主动发现的问题。千万不要编，追问两句就会露馅。' },
        { q: '如果是你自己写的代码引起的呢？', a: '直接说，这不丢分。重点讲==为什么测试、评审、灰度都没有拦住==，以及你推动加上了什么检查。会反思流程，比「从没犯过错」更可信。' },
      ] },
      { lv: 2, q: '什么是燃烧率告警？为什么比固定阈值好？', a: '燃烧率 = 现在的失败率 ÷ 允许的失败率。14.4 表示照这样下去，==30 天的预算两天就烧完==。\n\n固定阈值的问题：设 1%，那么 0.5% 坏一整天不会响，可是预算已经烧掉一大截；抖动几十秒却会响。燃烧率==按损失的大小==来决定要不要叫人，坏得越厉害，响得越快。', f: [
        { q: '为什么要同时看长短两个窗口？', a: '长窗口确认==损失已经够大==，过滤抖动；短窗口确认==现在还在坏==，恢复以后几分钟内告警就停，不会让人白起来一趟。' },
        { q: '全部请求都失败的话，多久会响？', a: '目标 99.9% 时，1 小时窗口的平均值要超过 1.44%。全挂的话，==大约 52 秒==就到了。再加上采集和计算的间隔，一般一两分钟内。' },
      ] },
      { lv: 2, q: '要做到 99.99%，需要哪些条件？', a: '30 天只能坏 4.32 分钟，所以==不能靠人==：\n\n1. **没有单点**：每一层至少两份，分在不同机房\n2. **自动切换**：健康检查发现坏了，几十秒内切走\n3. **发布不影响用户**：灰度、自动回滚\n4. **下游能缺席**：超时、降级、缓存兜底\n5. **经常演练**：没有切换过的备份，关键时刻多半切不过去', f: [
        { q: '两份各 99% 的备份，能得到多少？', a: '如果完全独立，1 − 0.01 × 0.01 = ==99.99%==。但是现实里它们往往==一起坏==：同一个版本的 bug、同一份配置、同一个机房断电。所以要特别留意「共同的东西」。' },
      ] },
      { lv: 2, q: '怎么写一份好的复盘？', a: '1. **影响**：几点到几点，多少用户，多少订单，用掉多少预算\n2. **时间线**：精确到分钟，包括走过的弯路\n3. **原因**：连续追问为什么，直到找到==能改的流程或系统==，不停在「人写错了」\n4. **运气**：哪些地方只是运气好，下次未必\n5. **改进项**：每条都有负责人、日期，而且==能检查有没有做==\n\n语气上不点名批评。', f: [
        { q: '根本原因就是有人敲错了命令，怎么办？', a: '继续问：为什么一个人能直接在生产上敲？为什么没有二次确认？为什么敲错以后影响了全部，而不是一台？==换任何一个人都可能敲错==，要改的是这些。' },
      ] },
      { lv: 1, q: 'SRE 和传统运维有什么不同？', a: 'SRE 是==用写软件的办法来做运维==：\n- 用 SLO 和错误预算说话，不凭感觉\n- 重复的活写成程序，手工操作不超过一半时间\n- 值班次数有上限，超了就把压力还给开发团队\n\n和 DevOps 的关系见[第一站](#ops-devops)：DevOps 是理念，SRE 是其中一种具体做法。', f: [
        { q: '怎么判断一件事该不该自动化？', a: '算账：每次多久 × 每年多少次，和写自动化的时间比。但是==有三种要优先==：半夜会叫醒人的、手一抖后果很严重的、只有一个人会做的。即使算下来不划算也值得。' },
      ] },
    ],
    refs: [
      ['Google SRE 工作手册：按 SLO 告警', 'https://sre.google/workbook/alerting-on-slos/'],
      ['Google SRE 工作手册：落地 SLO', 'https://sre.google/workbook/implementing-slos/'],
      ['Google SRE 工作手册：错误预算政策', 'https://sre.google/workbook/error-budget-policy/'],
      ['Google SRE：SLI、SLO、SLA', 'https://sre.google/sre-book/service-level-objectives/'],
      ['Google SRE：拥抱风险', 'https://sre.google/sre-book/embracing-risk/'],
      ['Google SRE：可用性对照表', 'https://sre.google/sre-book/availability-table/'],
      ['Google SRE：管理事故', 'https://sre.google/sre-book/managing-incidents/'],
      ['Google SRE 工作手册：应急响应', 'https://sre.google/workbook/incident-response/'],
      ['Google SRE：有效地排查问题', 'https://sre.google/sre-book/effective-troubleshooting/'],
      ['Google SRE：复盘文化', 'https://sre.google/sre-book/postmortem-culture/'],
      ['Google SRE：消灭琐事', 'https://sre.google/sre-book/eliminating-toil/'],
      ['Google SRE：值班', 'https://sre.google/sre-book/being-on-call/'],
    ],
  });

  const tm = m => (m < 1 ? Math.round(m * 60) + ' 秒' : m < 100 ? +m.toFixed(m < 10 ? 1 : 0) + ' 分钟' : m < 2880 ? +(m / 60).toFixed(1) + ' 小时' : +(m / 1440).toFixed(1) + ' 天');

  /* ---------- 几个九 ---------- */
  CS.demo('ops-nines', {
    type: 'widget', title: '这个目标，到底能坏多久', intro: '黄色的一格一格，是一次次事故用掉的时间。假设事故期间全部请求都失败。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), tb = el('div.w-grid', { style: { gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', margin: '14px 0 12px' } }), cap = el('div', { style: { display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '4px 14px', fontSize: '14px', color: 'var(--ink2)', margin: '0 0 6px' } }), tr = el('div', { style: { display: 'flex', height: '40px', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--rule)', background: 'var(--bg3)', margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' });
      const draw = () => {
        const days = v.w, B = days * 1440 * (1 - v.t / 100), up = Math.pow(0.999, v.n) * 100, k = B / v.r, c = (a, b, col) => el('div.w-cell', el('span', a), el('b', { style: col ? { color: col } : {} }, b)); tb.textContent = ''; tb.append(c((days === 30 ? '30 天' : '一年') + '里能坏', tm(B)), c('够出几次事故', k < 1 ? '一次都不够' : Math.floor(k) + ' 次', k < 1 ? 'var(--bad)' : ''), c('下游决定的上限', +up.toFixed(3) + '%', up < v.t ? 'var(--bad)' : 'var(--ok)'));
        tr.textContent = ''; cap.textContent = ''; cap.append(el('span', '预算：' + tm(B)), el('span', '一次事故：' + tm(v.r))); if (k < 1) tr.append(el('div', { style: { flex: '0 0 ' + k * 100 + '%', background: 'color-mix(in srgb, var(--yellow-e, #c90) 60%, var(--panel))' } }), el('div', { style: { flex: 1, display: 'grid', placeItems: 'center', background: 'color-mix(in srgb, var(--bad) 45%, var(--panel))', font: '600 14px var(--sans)' } }, '超出 ' + tm(v.r - B))); else { const n = Math.min(Math.floor(k), 60); for (let i = 0; i < n; i++) tr.append(el('div', { style: { flex: '0 0 ' + v.r / B * 100 + '%', background: 'color-mix(in srgb, var(--yellow-e, #c90) 60%, var(--panel))', borderRight: '1.5px solid var(--panel)' } })); }
        msg.innerHTML = CS.inline(up < v.t ? '你答应了 ' + v.t + '%，可是有 ' + v.n + ' 个必需的下游，各 99.9%，连乘起来只有 **' + +up.toFixed(2) + '%**。==再努力也做不到==，除非让一部分下游坏了也没关系：缓存、降级、默认值。' : k < 1 ? '一次事故要 ' + tm(v.r) + '，预算只有 ' + tm(B) + '。人被叫醒、开电脑、看懂告警就要十几分钟，所以这个目标==不能靠人，必须自动切换==。' : k < 3 ? '只够 ' + Math.floor(k) + ' 次。==把恢复时间缩短一半，等于多了一倍的机会==，这往往比「少出故障」更容易做到。' : '够 ' + Math.floor(k) + ' 次，比较宽裕。如果每个月都用不完，说明==可以发布得更快一些==。');
      };
      controls(bar, [{ type: 'seg', key: 't', label: '目标', value: 99.9, choices: [[99, '99%'], [99.9, '99.9%'], [99.95, '99.95%'], [99.99, '99.99%'], [99.999, '99.999%']] }, { type: 'seg', key: 'w', label: '算多长', value: 30, choices: [[30, '30 天'], [365, '一年']] }, { type: 'range', key: 'r', label: '一次事故多久恢复', min: 1, max: 120, step: 1, value: 30, fmt: x => x + ' 分钟' }, { type: 'range', key: 'n', label: '必需的下游（各 99.9%）', min: 0, max: 20, step: 1, value: 0, fmt: x => x + ' 个' }], v, draw); root.append(bar, tb, cap, tr, msg); draw();
    },
  });

  /* ---------- 燃烧率 ---------- */
  const TIER = [{ n: '打电话（1 小时 / 5 分钟）', L: 60, S: 5, b: 14.4 }, { n: '打电话（6 小时 / 30 分钟）', L: 360, S: 30, b: 6 }, { n: '开工单（3 天 / 6 小时）', L: 4320, S: 360, b: 1 }], LIM = 0.001, BUD = 43200 * LIM;
  const over = (t, d, W) => Math.max(0, Math.min(t, d) - Math.max(0, t - W)), rateAt = (r, d, W, t) => r * over(t, d, W) / W / LIM, fireAt = (r, d, T) => { const need = W => T.b * LIM * W / r, a = Math.max(need(T.L), need(T.S)); if (a > Math.min(d, T.L) || need(T.S) > Math.min(d, T.S)) return null; return { on: a, off: d + T.S - need(T.S), used: r * a / BUD }; }, naive = (r, d) => (r > 0.01 && d > 10 ? { on: 10, off: d, used: r * 10 / BUD } : null);
  CS.demo('ops-burn', {
    type: 'widget', model: { TIER, rateAt, fireAt, naive }, title: '出事以后，哪一条规则先响', intro: '目标 99.9%，按 30 天算，流量不变。灰色背景是正在出错的时间，红色背景是告警在响。纵轴是对数刻度。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), svg = S('svg', { viewBox: '0 0 940 300', role: 'img', 'aria-label': '燃烧率随时间的变化' }), stage = el('div.d-stage', { style: { border: '1px solid var(--rule)', borderRadius: '8px', margin: '12px 0' } }, el('div.d-svg', svg)), list = el('div', { style: { display: 'grid', gap: '6px', margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); stage.style.setProperty('--minw', '690px'); const s = new CS.Scene(svg, 940, 300), Y = b => 252 - (Math.log10(CS.clamp(b, 0.3, 1000)) + 0.523) / 3.523 * 222; let nd = [];
      [1, 10, 100, 1000].forEach(b => { s.line(60, Y(b), 910, Y(b), { tone: 'gray', lw: 0.6, dash: true }); s.text(52, Y(b) + 4, b + ' 倍', { size: 12.5, anchor: 'end', cls: 'mut' }); });
      const draw = () => {
        nd.forEach(n => n.remove()); nd = []; const T = TIER[v.k], r = v.r, d = v.d, f = fireAt(r, d, T), X1 = Math.max(d * 1.35, d + T.S * 1.5, f ? f.off * 1.12 : 0), X = t => 60 + t / X1 * 850, bk = s.group(0, 0, { layer: 'back' }), g = s.group(0, 0, { layer: 'mid' }); nd.push(bk, g); S('rect', { x: X(0), y: 30, width: Math.max(2, X(d) - X(0)), height: 222, style: 'fill:var(--bg3)' }, bk.el); if (f) { const q = S('g', { class: 't-red' }, bk.el); S('rect', { x: X(f.on), y: 30, width: Math.max(3, X(f.off) - X(f.on)), height: 222, style: 'fill:var(--f);opacity:.8' }, q); }
        const ln = (W, tone, w) => { const P = []; for (let i = 0; i <= 420; i++) { const t = X1 * i / 420, b = rateAt(r, d, W, t); P.push((i ? 'L' : 'M') + X(t).toFixed(1) + ' ' + Y(b).toFixed(1)); } const q = S('g', { class: 't-' + tone }, g.el); S('path', { d: P.join(''), style: 'fill:none;stroke:var(--e);stroke-width:' + w }, q); }; ln(T.S, 'orange', 2.2); ln(T.L, 'blue', 2.8);
        nd.push(s.line(60, Y(T.b), 910, Y(T.b), { tone: 'red', lw: 2, dash: true }), s.text(906, Y(T.b) - 9, '超过 ' + T.b + ' 倍才响', { size: 13, tone: 'red', anchor: 'end', weight: 700, cls: 'halo' }), s.text(70, 20, '蓝线：过去 ' + tm(T.L).replace('60 分钟', '1 小时'), { size: 13.5, tone: 'blue', anchor: 'start', weight: 700 }), s.text(240, 20, '橙线：过去 ' + tm(T.S), { size: 13.5, tone: 'orange', anchor: 'start', weight: 700 }), s.text(60, 274, '开始出错', { size: 13, cls: 'mut', anchor: 'start' })); if (X(d) > 190) nd.push(s.text(X(d), 274, tm(d).replace('60 分钟', '1 小时') + '后恢复', { size: 13, cls: 'mut' })); if (f) nd.push(s.text(CS.clamp(X(f.on), 100, 860), 292, '▲ ' + tm(f.on) + '后响', { size: 13, tone: 'red', weight: 700 }));
        const row = (n, f, sel) => el('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) clamp(94px, 27%, 240px) clamp(82px, 24%, 240px)', gap: '10px', padding: '8px 12px', borderRadius: '8px', fontSize: '14.5px', alignItems: 'center', border: '1px solid ' + (sel ? 'var(--ink)' : 'var(--rule)'), background: 'var(--panel)' } }, el('span', n), el('b', { style: { color: f ? 'var(--bad)' : 'var(--ink3)' } }, f ? tm(f.on) + '后响' : '不响'), el('span', { style: { color: 'var(--ink2)' } }, f ? '已烧掉 ' + +(f.used * 100).toFixed(1) + '%' : '—')); list.textContent = ''; TIER.forEach((t, i) => list.append(row(t.n, fireAt(r, d, t), i === v.k))); const nv = naive(r, d); list.append(row('老办法：失败率超过 1%，持续 10 分钟', nv));
        const F = TIER.map(t => fireAt(r, d, t)), all = r * d / BUD * 100, page = F[0] || F[1], pc = +all.toFixed(all < 10 ? 1 : 0) + '%'; msg.innerHTML = CS.inline('这次一共烧掉一个月预算的 **' + pc + '**' + (all > 100 ? '，==已经超标了==' : '') + '。' + (!page && !F[2] ? '损失很小，==所以谁也没有被吵醒，这是对的==。' + (nv ? '老办法却会响。' : '') : !page ? '烧得慢，不用半夜起来，==第二天开工单处理就好==。' + (nv ? '' : '老办法永远不会响，会一直漏下去。') : (F[0] ? (F[0].on < 15 ? '烧得很快，' + tm(F[0].on) + '就叫人了。' : '烧得不算慢，' + tm(F[0].on) + '后叫人。') : '不算很急，但是也不能等到明天。') + (!nv ? (r > 0.01 ? '老办法要等满 10 分钟，==这时候故障已经结束了，它一声不吭==。' : '老办法完全不会响：失败率没到 1%，==可是预算在哗哗地流==。') : F[0] && F[0].on < 10 ? '老办法要多等 ' + tm(10 - F[0].on) + '。' : '老办法这次反而更早，10 分钟就响；代价是很多==无关紧要的小问题它也会响==。')));
      };
      controls(bar, [{ type: 'seg', key: 'r', label: '多少请求失败', value: 1, choices: [[1, '全部'], [0.1, '10%'], [0.02, '2%'], [0.008, '0.8%'], [0.0015, '0.15%']] }, { type: 'seg', key: 'd', label: '持续多久', value: 10, choices: [[0.5, '30 秒'], [10, '10 分钟'], [60, '1 小时'], [480, '8 小时'], [5760, '4 天']] }, { type: 'seg', key: 'k', label: '图上看哪一档', value: 0, choices: [[0, '1 小时'], [1, '6 小时'], [2, '3 天']] }], v, draw); root.append(bar, stage, list, msg); draw(); return () => s.destroy();
    },
  });

  /* ---------- 时间线 ---------- */
  CS.demo('ops-timeline', {
    title: '同一次故障，两种处理方式', size: [980, 410], minW: 740, intro: '3 点整发布了一个新版本，里面有 bug，30% 的下单会失败。纵轴是失败率，横轴是时间。',
    options: [{ key: 'm', label: '怎么处理', choices: [['good', '先止血'], ['bad', '先找原因']] }],
    setup(s, o) {
      const X = s.d.X = t => 70 + t / 80 * 860, Y = s.d.Y = p => 250 - p / 30 * 130; s.d.t = 0; s.line(70, 250, 940, 250, { tone: 'gray', lw: 1.6 }); [0, 10, 20, 30, 40, 50, 60, 70, 80].forEach(m => { s.line(X(m), 250, X(m), 256, { tone: 'gray', lw: 1.4 }); s.text(X(m), 272, (m < 60 ? '3:' + String(m).padStart(2, '0') : '4:' + String(m - 60).padStart(2, '0')), { size: 13, cls: 'mut' }); }); [0, 30].forEach(p => s.text(60, Y(p) + 4, p + '%', { size: 13, anchor: 'end', cls: 'mut' }));
      s.d.seg = async (t2, p1, p2, tone, ms) => { const t1 = s.d.t, x1 = X(t1), x2 = X(t2), y1 = Y(p1), y2 = Y(p2), n = s.path('M' + x1 + ' ' + y1, { tone, lw: 3.5 }), q = n.el.querySelector('path') || n.el; await s.tween(ms || 500, k => q.setAttribute('d', 'M' + x1 + ' ' + y1 + 'L' + (x1 + (x2 - x1) * k) + ' ' + (y1 + (y2 - y1) * k)), CS.EASE.lin); s.d.t = t2; };
      s.d.mark = (t, y, str, tone, a) => { s.line(X(t), y + 10, X(t), 250, { tone, lw: 1.4, dash: true }); return s.text(X(t) + (a === 'end' ? 4 : a === 'start' ? -4 : 0), y, str, { size: 14.5, weight: 700, tone, anchor: a || 'middle', cls: 'halo' }); };
      s.d.span = (a, b, y, str, tone) => { s.line(X(a), y, X(b), y, { tone, lw: 9 }); return s.text((X(a) + X(b)) / 2, y + 22, str, { size: 14, weight: 700, tone }); };
    },
    steps: o => {
      const head = [
        { t: '3:00 发布，3:02 开始出错', d: '新版本上线两分钟后，下单开始失败。这时候==还没有人知道==。', async run(s) { s.d.mark(0, 60, '发布', 'blue', 'start'); await s.d.seg(2, 0, 0, 'green', 260); await s.d.seg(4, 0, 30, 'red', 420); } },
        { t: '3:06 告警响了', d: '从出错到发现，用了 4 分钟。这一段叫 **MTTD**（平均发现时间），靠监控来缩短。', async run(s) { await s.d.seg(6, 30, 30, 'red', 300); s.d.mark(6, 88, '告警', 'red', 'middle'); s.d.span(2, 6, 304, '发现 4 分', 'red'); } },
        { t: '3:10 有人接住', d: '醒来，点「我来处理」，打开电脑。这一段叫 **MTTA**（平均响应时间），靠值班制度来缩短。', async run(s) { await s.d.seg(10, 30, 30, 'red', 420); s.d.mark(10, 60, '接手', 'yellow', 'start'); s.d.span(6, 10, 340, '响应 4 分', 'yellow'); } }];
      if (o.m === 'good') return [...head,
        { t: '3:14 看一眼：刚发布过，回滚', d: '==不需要知道 bug 在哪==，时间对得上就够了。', async run(s) { await s.d.seg(14, 30, 30, 'red', 420); s.d.mark(14, 88, '回滚', 'purple', 'start'); } },
        { t: '3:18 恢复', d: '从出错到恢复 16 分钟。按 30% 的失败率算，相当于全挂 4.8 分钟，==用掉 99.9% 目标一个月预算的 11%==。', async run(s) { await s.d.seg(16, 30, 30, 'red', 240); await s.d.seg(18, 30, 0, 'green', 420); s.d.mark(18, 60, '恢复', 'green', 'start'); s.d.span(10, 18, 304, '判断和回滚 8 分', 'purple'); s.d.span(2, 18, 376, '用户受影响 16 分钟', 'red'); } },
        { t: '第二天上午，再找原因', d: '人清醒，有日志，不用赶时间。修好以后，补上能提前发现它的测试。', async run(s) { await s.d.seg(80, 0, 0, 'green', 900); s.chip(620, 130, '天亮以后再查，也不迟', { tone: 'green', size: 16, w: 250 }); } }];
      return [...head,
        { t: '3:10 开始翻日志、看代码', d: '「我一定要知道是怎么回事。」一个人登录机器，一行一行地看。==用户还在下单失败==。', async run(s) { await s.d.seg(44, 30, 30, 'red', 1100); s.d.mark(44, 88, '找到可疑的代码', 'gray', 'middle'); s.d.span(10, 44, 304, '找原因 34 分', 'gray'); } },
        { t: '3:44 改代码，重新构建', d: '半夜改的代码，没有人评审，测试也跳过了。==很容易再引入一个新的 bug==。', async run(s) { await s.d.seg(66, 30, 30, 'red', 800); s.d.mark(66, 60, '发布修复', 'blue', 'middle'); s.d.span(44, 66, 304, '改和构建 22 分', 'blue'); } },
        { t: '4:10 恢复', d: '一共 68 分钟，是先回滚的四倍多，==用掉将近一半的月预算==。而那个原因，第二天上午 20 分钟就能查清楚。', async run(s) { await s.d.seg(68, 30, 30, 'red', 200); await s.d.seg(70, 30, 0, 'green', 420); s.d.mark(70, 88, '恢复', 'green', 'start'); s.d.span(2, 70, 376, '用户受影响 68 分钟', 'red'); await s.d.seg(80, 0, 0, 'green', 260); } }];
    },
  });

  /* ---------- 模拟应急 ---------- */
  CS.quest('ops-incident-quest', { title: '凌晨 3:06，手机响了：下单失败率 30%', rounds: [
    { q: '第一件事做什么？', opts: [
      { t: '点「我来处理」，再看影响了多少人、还在不在扩大', s: 2, big: true, r: '让别人知道有人接了，避免三个人同时起来，或者都以为别人在处理。影响范围决定了接下来要不要叫更多人。' },
      { t: '马上登录服务器翻日志', s: 1, r: '还不知道是哪个服务、影响多大，容易一头扎进错误的地方。' },
      { t: '再等五分钟，说不定自己会好', s: 0, r: '30% 的下单在失败。每等一分钟都是钱。这种程度的告警不会是抖动。' }] },
    { q: '看板显示失败率从 3:02 开始上升，而 3:00 有一次发布。接下来？', opts: [
      { t: '先读一遍这次改了哪些代码', s: 1, r: '有帮助，但是用户还在失败。可以一边回滚，一边让别人看。' },
      { t: '先回滚', s: 2, big: true, r: '时间对得上就够了。猜错的代价只是几分钟，猜对了马上止血。' },
      { t: '打电话叫醒写代码的人，等他确认', s: 0, r: '把止血的时间花在等人上。回滚是值班的人就能决定的事。' }] },
    { q: '点了回滚，系统提示：「这次发布包含数据库改动」。', opts: [
      { t: '不管它，强行回滚', s: 0, r: '如果删过列、改过格式，旧版本读到新数据会全部报错，从 30% 变成 100%。' },
      { t: '放弃回滚，现在就写修复代码', s: 0, r: '半夜赶出来的代码，没人评审，是最危险的一种。' },
      { t: '看一眼改了什么。只是加了一列就继续回滚，否则改为关掉这个功能的开关', s: 2, big: true, r: '只加不删的改动，旧版本不认识也没关系。这就是为什么数据库改动要拆成几步，先加后删。' }] },
    { q: '失败率降到 8%，停住了。看起来还牵涉支付和库存两个团队。', opts: [
      { t: '宣布成事故，叫上两个团队，定下谁指挥、谁操作、谁通报', s: 2, big: true, r: '需要第二个团队，就该升级了。只让一个人改线上，避免互相打架。' },
      { t: '在群里问：谁知道怎么回事？', s: 1, r: '叫了人，但是没有分工。很快会有五个人同时在改，谁也不知道别人做了什么。' },
      { t: '自己接着查，应该快了', s: 0, r: '一个人硬扛是最常见的错误。早点叫人，不丢脸。' }] },
    { q: '老板在群里问：「到底什么时候能好？」', opts: [
      { t: '「马上就好，再给我两分钟。」', s: 0, r: '两分钟后没好，就再也没有人相信你了。' },
      { t: '「3:02 起部分下单失败，已降到 8%，正在排查库存。3:40 再更新一次。」', s: 2, big: true, r: '现状、在做什么、下次几点说。对方不需要准确的时间，需要的是知道有人在管。' },
      { t: '先不回，专心处理', s: 1, r: '可以理解，但是他会每分钟问一次。所以才要有专门负责通报的人。' }] },
    { q: '找到了：库存服务的连接池被占满，重启后失败率回到 0.1%。', opts: [
      { t: '观察十几分钟，确认积压的消息都处理完，把时间线记下来，再宣布结束', s: 2, big: true, r: '很多故障会反弹，积压处理时又压垮一次。时间线现在不记，明天就忘了。' },
      { t: '好了，睡觉', s: 0, r: '连接为什么会占满还不知道，很可能一小时后再来一次。至少要多看一会儿。' },
      { t: '趁热打铁，今晚就把根本原因找出来修好', s: 1, r: '人很累，容易再弄出一个故障。已经稳住了，天亮再说。' }] },
    { q: '第二天复盘，发现是一位同事忘了给新代码设置超时。改进项该怎么写？', opts: [
      { t: '「加强责任心，以后写代码要仔细」', s: 0, r: '没有办法检查做没做到，也挡不住下一个人。' },
      { t: '「该同事本季度绩效扣分」', s: 0, r: '下次出事，就没有人敢说实话了，你连原因都查不到。' },
      { t: '「公共的请求库默认带上 1 秒超时，不设置就无法通过检查。负责人和截止日期写明」', s: 2, big: true, r: '改的是系统，换任何人来写都不会再犯，而且能检查有没有做完。' }] },
  ], end: '记住顺序：接住、看影响、止血、通报、收尾，最后才是原因。面试时按这个顺序讲，就不会乱。' });

  /* ---------- 不怪人 ---------- */
  CS.demo('ops-blame', { type: 'widget', title: '这句话，该怎么改', intro: '复盘里常见的四句话。选一个最有用的写法。', mount(root) {
    CS.caseQuiz(root, [
      ['「某同事在生产库上执行了没有 WHERE 的 UPDATE。」', ['「已提醒该同事注意」', '「生产库的写操作不需要审批，也没有影响行数的上限」', '「以后禁止任何人连接生产库」'], 1, '换任何一个人，累的时候都可能漏掉。要改的是==为什么这一条命令能直接执行==。', '改成走审批平台，超过 1000 行自动拦下。全面禁止会让正常排查也做不了，大家就会想办法绕过去。'],
      ['「测试不充分，没有发现这个问题。」', ['「上线前要更充分地测试」', '「测试环境只有 100 条数据，所以慢查询测不出来」', '「这类问题无法避免」'], 1, '「不充分」等于什么也没说。==要写出具体缺了什么==，才知道补什么。', '给测试库灌入和生产同样多的数据，并在流水线里加一步慢查询检查。'],
      ['「值班的人过了 25 分钟才发现。」', ['「值班的人反应太慢」', '「增加值班人数」', '「告警发到了一个有 300 条未读的群里」'], 2, '问题不在人，在于==重要的告警被淹没了==。', '严重的直接打电话，其余的不进这个群。再把每天都响却没人处理的告警删掉。'],
      ['「幸好当时是凌晨，影响不大。」', ['「总体影响可控」', '「靠的是运气。如果在中午，会影响 20 倍的用户」', '「凌晨发布是正确的决定」'], 1, '这句话最值得写出来。==靠运气躲过去的，下次未必躲得过==。', '按最坏的情况重新估算影响，决定改进的优先级。'],
    ], '好的写法都有一个共同点：==主语是系统和流程，不是某个人==，而且读完就知道该改什么。', '哪一个写法最能防止下一次？');
  } });

  /* ---------- 该不该自动化 ---------- */
  CS.demo('ops-toil', {
    type: 'widget', title: '这件事，值得花时间自动化吗', intro: '一周按 40 小时、一天按 8 小时算。自动化以后，每个月还要花 1 小时维护它。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), svg = S('svg', { viewBox: '0 0 940 280', role: 'img', 'aria-label': '两种做法累计花的时间' }), stage = el('div.d-stage', { style: { border: '1px solid var(--rule)', borderRadius: '8px', margin: '12px 0' } }, el('div.d-svg', svg)), msg = el('div.w-msg', { 'aria-live': 'polite' }); stage.style.setProperty('--minw', '660px'); const s = new CS.Scene(svg, 940, 280); let nd = []; s.line(64, 236, 910, 236, { tone: 'gray', lw: 1.5 }); [0, 13, 26, 39, 52].forEach((w, i) => s.text(64 + w / 52 * 846, 258, ['现在', '3 个月', '半年', '9 个月', '一年'][i], { size: 13, cls: 'mut', anchor: i === 4 ? 'end' : i ? 'middle' : 'start' }));
      const draw = () => {
        nd.forEach(n => n.remove()); nd = []; const man = v.m * v.f / 60, A = v.a * 8, keep = 12 / 52, yr = man * 52, top = Math.max(yr, A + 12, 1) * 1.08, X = w => 64 + w / 52 * 846, Y = h => 236 - h / top * 200, be = man > keep ? A / (man - keep) : Infinity; nd.push(s.path('M' + X(0) + ' ' + Y(0) + 'L' + X(52) + ' ' + Y(yr), { tone: 'red', lw: 3 }), s.path('M' + X(0) + ' ' + Y(A) + 'L' + X(52) + ' ' + Y(A + 12), { tone: 'green', lw: 3 })); const up = yr > A + 12; nd.push(up ? s.text(X(43), Y(man * 43) - 16, '一直手动做：一年 ' + Math.round(yr) + ' 小时', { size: 14, tone: 'red', weight: 700, anchor: 'end', cls: 'halo' }) : s.text(904, Y(yr) > 196 ? Y(yr) - 12 : Math.min(224, Y(man * 41) + 20), '一直手动做：一年 ' + Math.round(yr) + ' 小时', { size: 14, tone: 'red', weight: 700, anchor: 'end', cls: 'halo' }), s.text(904, Y(A + 12) - 12, '做成自动的：一年 ' + Math.round(A + 12) + ' 小时', { size: 14, tone: 'green', weight: 700, anchor: 'end', cls: 'halo' })); if (be < 52) { nd.push(s.line(X(be), Y(man * be), X(be), 236, { tone: 'yellow', lw: 1.6, dash: true }), s.text(70, 28, '第 ' + Math.max(1, Math.ceil(be)) + ' 周回本', { size: 16, tone: 'yellow', weight: 700, anchor: 'start' })); }
        const pc = man / 40 * 100; msg.innerHTML = CS.inline('每周 ' + (man < 1 ? Math.round(man * 60) + ' 分钟' : +man.toFixed(1) + ' 小时') + '，占一个人 **' + (pc < 1 ? '不到 1' : Math.round(pc)) + '%** 的时间' + (pc > 50 ? '，==已经超过一半的红线==' : '') + '。' + (be < 8 ? '不到两个月就回本，==应该马上做==。' : be < 52 ? '一年内能回本，值得排进计划。' : '光算时间，一年内回不了本。但是如果它==会在半夜叫醒人、手一抖就出大事、或者只有一个人会做==，仍然应该做。先写一份清楚的操作步骤，也是进步。'));
      };
      controls(bar, [{ type: 'range', key: 'm', label: '每次花多久', min: 1, max: 60, step: 1, value: 10, fmt: x => x + ' 分钟' }, { type: 'range', key: 'f', label: '每周几次', min: 1, max: 100, step: 1, value: 20, fmt: x => x + ' 次' }, { type: 'range', key: 'a', label: '做自动化要', min: 0.5, max: 20, step: 0.5, value: 4, fmt: x => x + ' 天' }], v, draw); root.append(bar, stage, msg); draw(); return () => s.destroy();
    },
  });
})();
