(() => {
  const CS = window.CS, { el, md, rnd } = CS;

  CS.chapter({
    id: 'case-pay', line: 'S', no: 5, freq: 3,
    name: '支付：钱付了，订单还是待付款', short: '支付与对账', en: 'Payments', kw: '支付回调 异步通知 掉单 幂等 对账 状态机 重复支付 退款 主动查询 验签 复式记账 流水',
    ask: '「用户说钱付了，页面还是待付款。支付这一块，你怎么保证不出错？」',
    uses: ['dtx', 'resilience', 'auth-api', 'mysql-tx', 'https-tls'],
    sum: '通知丢了、重复了、伪造了、超时了，每一种都动手试一遍。',
    lead: '钱在支付平台手里，我们这边只是记账。所以支付题的核心只有一句：==两边的账，怎么保证最后一定对得上==。',
    tldr: [
      '以平台的结果为准。用户手机上跳转到「支付成功」页，==不能当作付款证据==。',
      '**被动等通知，主动去查询**，两条腿走路。通知会丢、会晚、会重复。',
      '收到通知先过三关：==验签名、对金额、只从待付款改==。',
      '先把通知存下来并马上回应，发货这些慢事放到后面做。微信要求 5 秒内回应。',
      '调用超时等于==「不知道」==，不等于失败。带着原来的单号去查，不要换新单号重付。',
      '改状态都写成带条件的更新，影响 0 行就说明已经处理过。',
      '退款也要有自己的单号，重试时单号不变；退款总额不能超过付款金额。',
      '==每天对一次账==，这是发现漏单、错单的最后一道网。',
    ],
    body: String.raw`
## 先想清楚：谁说了算？

一次支付牵涉三方：用户、我们、支付平台。钱从用户的账户到了支付平台，==我们从头到尾没见过钱==，只收到一句「1001 号单付了」。

所以规矩有两条：

- **平台的结果才算数**。用户手机跳回「支付成功」页，只说明页面跳了，不能证明付了钱。
- **以我们的订单号为线索**。同一笔支付，不管问多少次、通知多少次，都用同一个单号。

## 一笔支付的一生，和它的三种意外

先看顺利的，再逐个切换意外情况：

@demo case-payflow

### 超时最难：结果是「不知道」

调用支付接口有三种结果：成功、失败、==不知道==。超时就是不知道：请求可能没到，也可能钱已经扣了、只是回应丢了。

> 不知道 → 用**原来的单号**去查 → 还是没有结果，再用**原来的单号**重试

只要单号不变，平台就认得出是同一笔，不会扣第二次。一换新单号，就可能多扣一次钱。更多做法见[幂等](#dtx)。

## 收到通知，先过三关

通知的地址是公开的，谁都可以往里发请求。把关卡一个个关掉，看看会亏多少：

@demo case-callback

~~~java 处理通知的骨架
verifySignature(request);                       // 1 签名不对，直接拒绝
Order o = orderDao.get(notice.orderNo);
if (o.amount != notice.amount) alertAndStop();  // 2 金额不对，报警
int n = jdbc.update("UPDATE orders SET status='已付款' "
      + "WHERE id=? AND status='待付款'", o.id); // 3 只有一次能成功
if (n == 1) outbox.add("发货", o.id);           // 和上一句在同一个事务里
return SUCCESS;                                 // 重复的通知也要回应成功
~~~

:::warn 两个容易漏掉的细节
- **重复的通知也要回「成功」**。回了失败，平台会以为你没收到，一直重发。
- **不要在通知里直接发货**。发货慢，超过 5 秒没回应，平台又会再通知一次。先记下来，再慢慢做，写法见[本地消息表](#dtx)。
:::

## 状态机：哪些箭头允许走

订单有好几种状态，事件又会乱序到达。把允许的箭头画清楚，==其余的一律拒绝==。点下面的事件试试，看看哪些会被挡住：

@demo case-fsm

## 通知一直没来，怎么办？

平台会重发通知，但==越往后间隔越长==。微信支付最多重发 15 次，前后跨 24 小时。如果我们的服务正好挂了，只靠通知会等很久：

@demo case-blind

所以要自己主动去查：

- 用户停在付款页时，隔几秒查一次。
- 后台每分钟扫一遍「下单超过一两分钟、还是待付款」的订单，挨个去问平台。
- 查到已付款，走==和通知完全相同的那段代码==，同样过那三关。

微信支付的文档也写明了：==不能只依赖通知，要结合查询接口使用==。

## 对账：最后一道网

程序会有错，人也会手滑。所以每天把平台的账单下载下来，和我们自己的记录==逐笔比对==。来当一次对账员：

@demo case-recon

### 几百万笔怎么对？

- 两边都按单号排好序，然后像拉链一样从头对到尾，==每边只读一遍==，内存里只留当前这一行。
- 先比总笔数和总金额。相等就只抽查，不等再逐笔找。
- 微信的账单在每天上午 10 点以后生成前一天的。跨过零点的付款，两边可能记在不同的日子，所以==单边账先挂起，第二天再对一次==。

:::deep 真正的账是怎么记的
正经的账务系统不会只存一个「余额」。每一笔钱的移动都写==两条流水==：从哪里减、往哪里加，两条加起来等于零。这叫复式记账。余额是流水加出来的，流水==只增不改==，记错了就再补一条反向的。这样任何时候都能查清楚每一分钱的来历。
:::

## 退款：反过来再走一遍

- 每次退款有自己的**退款单号**，重试时不变，平台就不会退两次。
- 部分退款要防止退多，把上限写进条件里：

~~~sql 退款总额不能超过付款金额
UPDATE orders SET refunded = refunded + 30
 WHERE id = 1001 AND refunded + 30 <= paid;
~~~

- 退款也有「处理中」。平台受理了不等于到账，==同样要等通知、主动查、每天对账==。

## 模拟面试

@demo case-pay-quest

:::say 两分钟版本
「支付的结果以平台为准，我们要做的是保证两边最后一致。
正常情况靠通知：收到以后先验签，再核对金额，然后用带条件的更新，只有待付款才能改成已付款，==影响 0 行就说明处理过了==。发货放进消息，不在通知里做。
通知可能丢，所以后台每分钟主动去查还没付款的订单，查到了走同一段逻辑。
调用超时当成「不知道」，用原单号去查，不换单号重付。
最后每天对账，把漏单补上、把多付的退掉。==通知求快，查询求准，对账兜底。==」
:::
`,
    myths: [
      { s: '调支付接口超时了，说明没有扣钱，可以换个订单号再付一次。', v: false, w: '超时是「不知道」。请求可能已经处理完，只是回应没回来。换新单号，平台会当成另一笔再扣一次。应该先用原单号去查。' },
      { s: '用户的手机跳转到了支付成功页，就可以把订单改成已付款。', v: false, w: '这个跳转发生在用户的手机上，谁都能手动打开那个网址；用户付完直接关掉页面，也不会跳转。只能以平台的通知或查询结果为准。' },
      { s: '通知里的签名验过了，就可以放心发货。', v: false, w: '签名只证明这条通知确实来自平台。还要核对金额，并且确认订单仍然是待付款，否则付一分钱、重复通知都会造成损失。' },
      { s: '已经有了通知和主动查询，仍然要每天对账。', v: true, w: '前两者都是程序在自己检查自己。代码写错、有人手动改了数据、平台那边出错，只有把两本账放在一起比，才能发现。' },
    ],
    qa: [
      { lv: 3, q: '用户付了款，订单却还是待付款，怎么处理？', a: '这叫掉单，原因通常是通知丢了、我们处理失败了，或者我们的服务当时不可用。三层解决：\n\n1. **快**：用户停在付款页时，每隔几秒主动查一次平台\n2. **准**：后台任务每分钟扫描下单后迟迟没付款的订单，逐个查询\n3. **稳**：每天对账，把还是漏掉的补上\n\n三条路最后都走==同一段处理代码==，用带条件的更新保证只生效一次。', f: [
        { q: '主动查询会不会把平台的接口打爆？', a: '要控制节奏：间隔逐步拉长，比如 5 秒、10 秒、30 秒、1 分钟、5 分钟；只查最近一段时间的订单；再加上总的限速。平台都有频率限制。' },
        { q: '通知和主动查询同时到了，会不会处理两遍？', a: '不会。两边都执行「待付款才改成已付款」，数据库保证只有一个影响 1 行，另一个影响 0 行就直接结束。' },
      ] },
      { lv: 3, q: '怎么保证支付通知的幂等？', a: '核心是==把判断和修改放在一条语句里==：\n\n{UPDATE orders SET status=\'已付款\' WHERE id=? AND status=\'待付款\'}\n\n影响 1 行才往下做；影响 0 行就直接回应成功。另外给支付流水号建唯一索引，再挡一层。', f: [
        { q: '如果改完状态，还没发货就宕机了呢？', a: '把「改状态」和「记一条要发货的消息」==放在同一个数据库事务里==，要么都成功，要么都没有。之后由另一个程序读这张表去发货，发失败了可以反复重试。这就是[本地消息表](#dtx)。' },
        { q: '重复的通知，该回应成功还是失败？', a: '回应成功。平台只关心你有没有收到。回应失败，它会继续重发，白白增加压力。' },
        { q: '用 Redis 记录「处理过的通知」行不行？', a: '只能当加速用。先写了 Redis，后面的数据库操作失败了，这条通知就会被当成处理过；Redis 数据也可能丢。涉及钱，==以数据库的条件更新和唯一索引为准==。' },
      ] },
      { lv: 3, q: '调用支付或退款接口超时，怎么办？', a: '把它当成「处理中」，不能当失败：\n\n1. 调用==之前==，先把单号和「处理中」状态写进数据库\n2. 超时后用原单号查询\n3. 查到成功或失败，更新状态；查不到，用==原单号==重试\n4. 一直没有结果，就停下来报警，交给人处理', f: [
        { q: '为什么要在调用之前先记一笔？', a: '如果先调用再记录，调用成功后机器宕机，就==没有任何痕迹==证明这笔钱付过。先记录，重启以后就能根据「处理中」的记录继续去查。' },
        { q: '能不能把调用支付接口放在数据库事务里？', a: '不能。远程调用可能要几秒，事务会一直占着连接和行锁，流量一上来连接池就空了。而且远程的操作没法跟着数据库一起回滚。应该拆成两个短事务，中间夹着远程调用。' },
      ] },
      { lv: 2, q: '对账怎么做？几百万笔怎么对得快？', a: '下载平台前一天的账单，和自己的支付流水按单号比：\n\n- **平台有，我们没有**：漏单，核实后补上\n- **我们有，平台没有**：先挂起，第二天再对；还没有就查原因\n- **金额不同**：停下来人工查\n\n数据量大时，两边先按单号排序，再顺序往下比，每边只扫一遍；也可以按单号取余分成很多份并行。', f: [
        { q: '为什么「我们有，平台没有」要先挂起？', a: '最常见的原因是==跨天==：用户 23:59:59 付款，平台记在第二天。第二天账单一到就平了。连续两天都对不上，才是真问题。' },
        { q: '对账发现问题，可以让程序自动改吗？', a: '规则明确、金额小的可以，比如漏单自动补记。其余的由人确认，并且==留下记录==：谁、什么时候、为什么改。改的方式是补一条流水，不直接改余额。' },
      ] },
      { lv: 2, q: '怎么防止退款退多了？', a: '- 每次退款生成唯一的退款单号，重试时不变\n- 用条件更新控制总额：{refunded + 本次 <= paid}\n- 先在我们这边占住额度，再去调平台；平台明确失败了，再把额度加回来', f: [
        { q: '退款接口返回成功，是不是钱就到了？', a: '通常只是==受理成功==。真正到账要等退款通知或主动查询的结果，银行卡可能要好几天。页面上应该显示「退款处理中」。' },
      ] },
      { lv: 2, q: '同一笔订单，用户在两台手机上各付了一次，怎么办？', a: '第一笔把订单改成已付款；第二笔到达时，条件更新影响 0 行，但它的==平台流水号不一样==，说明不是重复通知，而是真的多付了一笔。应该把它记下来，然后自动原路退回。\n\n预防办法：同一个订单只创建一个支付单，两台手机打开的是同一笔。', f: [
        { q: '那怎么区分「重复通知」和「重复付款」？', a: '看平台的交易流水号。流水号相同，是同一笔的重复通知，忽略；流水号不同，是另一笔钱，必须退。所以要把每个流水号都存下来，并建唯一索引。' },
      ] },
    ],
    refs: [
      ['微信支付：支付成功通知', 'https://pay.weixin.qq.com/doc/v3/merchant/4012791861'],
      ['微信支付：查询订单', 'https://pay.weixin.qq.com/doc/v3/merchant/4012791858'],
      ['微信支付：申请交易账单', 'https://pay.weixin.qq.com/doc/v3/merchant/4012791907'],
      ['支付宝（Antom）：异步通知', 'https://docs.antom.com/ac/website_hk/asyncnotif'],
      ['Stripe：带单号的重试（幂等请求）', 'https://docs.stripe.com/api/idempotent_requests'],
      ['Stripe 博客：设计可以放心重试的接口', 'https://stripe.com/blog/idempotency'],
    ],
  });

  /* ---------- 一笔支付的一生 ---------- */
  CS.demo('case-payflow', {
    title: '一笔支付的一生', size: [980, 456], minW: 680,
    options: [{ key: 'm', label: '情况', choices: [['ok', '一切顺利'], ['lost', '通知丢了'], ['dup', '通知来了两次'], ['to', '扣款超时']] }],
    intro: '三条竖线分别是用户、我们、支付平台。中间那条线上写着我们记的状态，右边写着平台的状态。==两边最后要一样。==',
    setup(s, o) {
      s.q = s.seq([{ id: 'u', x: 110, label: '用户', icon: 'phone', tone: 'blue', side: 1 }, { id: 's', x: 380, label: '我们', icon: 'server', tone: 'orange', side: 1 }, { id: 'p', x: 840, label: '支付平台', icon: 'shield', tone: 'green', side: 1 }], { slope: 20, gap: 12 });
      s.st = async (id, str, tone) => { const c = s.q.state(id, str, tone); await s.q.adv(28); return c; };
      s.q.state('s', o.m === 'to' ? '扣款 1001 处理中' : '待付款', 'yellow'); s.q.state('p', '还没收到钱', 'gray'); s.q.y += 32; ['s', 'p'].forEach(k => s.q.L[k].cur.bar.setAttribute('height', 32));
      s.pay = async () => { await s.q.msg('u', 'p', '付款 100 元', { tone: 'blue' }); await s.st('p', '已收 100 元', 'green'); };
    },
    steps: o => ({
      ok: [
        { t: '先创建支付单，再让用户付款', d: '我们用订单号 1001 向平台创建一笔支付。以后不管问多少次，都用这个号。', async run(s) { await s.q.msg('s', 'p', '创建支付单 1001', { tone: 'orange' }); await s.pay(); } },
        { t: '平台主动通知我们', d: '通知是平台的服务器直接发给我们的服务器，==不经过用户的手机==。', async run(s) { await s.q.msg('p', 's', '通知：1001 已付款', { tone: 'green' }); await s.st('s', '已付款', 'green'); await s.q.msg('s', 'p', '收到', { dash: true }); } },
        { t: '用户来查，看到已付款', d: '页面显示什么，以我们数据库里的状态为准，而不是以手机跳到了哪个页面为准。', async run(s) { await s.q.msg('u', 's', '1001 付好了吗', { tone: 'blue' }); await s.q.msg('s', 'u', '已付款', { tone: 'orange' }); } },
      ],
      lost: [
        { t: '用户付了款', d: '平台已经收到了钱，状态是已收款。', async run(s) { await s.pay(); } },
        { t: '通知在路上丢了', d: '也可能是我们正在重启、处理时报错。==平台有钱，我们却不知道==，两边不一致了。', async run(s) { await s.q.msg('p', 's', '通知：1001 已付款', { tone: 'red', lost: true }); } },
        { t: '用户很着急：怎么还是待付款？', d: '这时候如果只会等，就要等平台下一次重发，可能是几分钟，也可能是几小时。', async run(s) { await s.q.msg('u', 's', '1001 付好了吗', { tone: 'blue' }); await s.q.msg('s', 'u', '待付款', { tone: 'red' }); } },
        { t: '我们主动去问一句', d: '拿着订单号去查。查到已付款，就走==和通知一样的处理==。', async run(s) { await s.q.msg('s', 'p', '查 1001', { tone: 'orange' }); await s.q.msg('p', 's', '已付款', { tone: 'green', dash: true }); await s.st('s', '已付款', 'green'); await s.q.msg('s', 'u', '已付款', { tone: 'orange' }); } },
      ],
      dup: [
        { t: '用户付款，通知到了，发货', d: '一切正常，状态从待付款改成了已付款。', async run(s) { await s.pay(); await s.q.msg('p', 's', '通知：1001 已付款', { tone: 'green' }); await s.st('s', '已付款，发货', 'green'); } },
        { t: '可是「收到」这句话丢了', d: '平台没听到回应，只能认为我们没收到。', async run(s) { await s.q.msg('s', 'p', '收到', { tone: 'red', lost: true }); } },
        { t: '于是同一条通知又来了一次', d: '带条件的更新影响 0 行：已经不是待付款了。==不能再发一次货。==', async run(s) { await s.q.msg('p', 's', '通知：1001 已付款', { tone: 'green' }); await s.st('s', '影响 0 行，跳过', 'gray'); } },
        { t: '仍然要回应「收到」', d: '如果回应失败，平台会一遍又一遍地重发。', async run(s) { await s.q.msg('s', 'p', '收到', { tone: 'orange' }); } },
      ],
      to: [
        { t: '我们请求扣款，回应却没回来', d: '平台其实已经扣了 100 元，只是回应丢了。我们等到超时，==什么都不知道==。', async run(s) { await s.q.msg('s', 'p', '扣款 1001', { tone: 'orange' }); await s.st('p', '已扣 100 元', 'green'); await s.q.msg('p', 's', '成功', { tone: 'red', lost: true }); await s.q.adv(14); } },
        { t: '先用原来的单号去查', d: '平台回答：1001 已经扣过了。我们把状态改成成功，事情结束。', async run(s) { await s.q.msg('s', 'p', '查 1001', { tone: 'orange' }); await s.q.msg('p', 's', '已扣款', { tone: 'green', dash: true }); await s.st('s', '1001 扣款成功', 'green'); } },
        { t: '用原单号再扣一次，也不会出事', d: '平台认得 1001，==直接返回上次的结果==，不会再扣。这就是固定单号的作用。', async run(s) { await s.q.msg('s', 'p', '扣款 1001，再来一次', { tone: 'orange' }); await s.q.msg('p', 's', '这单扣过了', { tone: 'green', dash: true }); } },
        { t: '如果当时换了个新单号呢？', d: '平台没见过 1002，当成另一笔，又扣了 100 元。==用户被扣了两次。==', async run(s) { await s.q.msg('s', 'p', '扣款 1002', { tone: 'red' }); const c = await s.st('p', '一共扣了 200 元', 'red'); if (!s.instant) await c.shake(); } },
      ],
    }[o.m]),
  });

  /* ---------- 三道关 ---------- */
  const NT = {
    ok: { t: '正常的通知', c: 'green', m: '每一关都通过：待付款改成已付款，发一次货。' },
    dup: { t: '同一条又来一次', c: 'yellow', stop: 'st', good: '订单已经是已付款，影响 0 行，跳过。照样回应「收到」。', bad: '没有检查状态，==同一单又发了一次货==。', lose: 100 },
    fake: { t: '伪造的通知', c: 'red', stop: 'sg', good: '签名对不上，直接拒绝。没有平台的私钥，就伪造不出签名。', bad: '没有验签名，==别人随手发个请求，就白拿一件货==。', lose: 100 },
    cheap: { t: '真通知，只付了 1 分', c: 'purple', stop: 'am', good: '应付 100 元，实付 0.01 元，对不上，报警。', bad: '签名是真的，可是没有核对金额，==1 分钱买走了 100 元的货==。', lose: 99.99, got: 0.01 },
    late: { t: '订单取消后才到', c: 'orange', stop: 'st', good: '订单已取消，影响 0 行。但钱是真的收了，所以==登记下来，原路退款==。', bad: '已取消的订单被改回已付款，又发了一件。钱是收到了，可它的库存早就还回去、卖给了别人，==这一件是超卖的==。', back: 1 },
  };
  CS.demo('case-callback', {
    type: 'sim', title: '三道关，关掉一道试试', size: [980, 320], minW: 700,
    intro: '每件货卖 100 元。先点几种通知看看它们停在哪一关，再把某一关关掉，重新发一次。',
    stats: [{ key: 'n', label: '收到通知' }, { key: 'g', label: '发货', tone: 'blue' }, { key: 'r', label: '安排退款', tone: 'orange' }, { key: 'x', label: '一共亏了', tone: 'red' }],
    controls: [{ type: 'toggle', key: 'sg', label: '验签名', value: true }, { type: 'toggle', key: 'am', label: '对金额', value: true }, { type: 'toggle', key: 'st', label: '只从待付款改', value: true },
      ...Object.entries(NT).map(([k, x]) => ({ type: 'button', label: x.t, tone: k === 'ok' ? 'blue' : null, act: (s, v, api) => s.go(k, v, api) }))],
    init(s, v, api) {
      const d = (s.d = { n: 0, g: 0, r: 0, x: 0, P: [] }), X = { sg: 300, am: 480, st: 660 }; api.log('点下面的按钮，发一条通知进来。');
      s.host(80, 140, 'mail', { label: '收到通知', tone: 'gray' }); s.line(130, 140, 840, 140, { tone: 'gray', lw: 2, dash: true });
      const SUB = { sg: '是平台发的吗', am: '付够了吗', st: '还是待付款吗' }; s.gate = {}; [['sg', '验签名'], ['am', '对金额'], ['st', '改状态']].forEach(([k, a]) => { s.gate[k] = s.box(X[k], 140, 136, 92, { label: a, sub: SUB[k], tone: 'green', size: 16, layer: 'front' }); });
      s.host(890, 140, 'box', { label: '发货', tone: 'blue' }); s.mark = x => { for (const k in s.gate) s.gate[k].tone(x[k] ? 'green' : 'gray').sub(x[k] ? SUB[k] : '关掉了'); }; s.mark(v);
      s.go = (k, v, api) => { const c = NT[k], n = s.box(110, 140, 150, 36, { label: c.t, tone: c.c, size: 13.5, layer: 'back' }); d.n++; api.stat('n', d.n); const hit = c.stop && v[c.stop]; d.P.push({ k, c, n, v: 330, end: hit ? X[c.stop] - 100 : 1080, hit, t: 0 }); };
    },
    change(key, s, v) { s.mark(v); },
    tick(s, dt, v, api) {
      const d = s.d;
      for (let i = d.P.length - 1; i >= 0; i--) {
        const p = d.P[i];
        if (!p.fin) { const x = Math.min(p.end, p.n.x + p.v * dt); p.n.set({ x }); if (x >= p.end || x > 850) { p.fin = 1; p.t = 0; const c = p.c; if (p.hit) { p.n.tone('red'); api.log('**' + c.t + '**：' + c.good); if (c.back) d.r++; } else { d.g++; d.x += c.lose || 0; api.log('**' + c.t + '**：' + (c.bad || c.m)); } api.stat('g', d.g + ' 次'); api.stat('r', d.r + ' 笔'); api.stat('x', d.x ? d.x.toFixed(2) + ' 元' : '0 元', d.x ? 'red' : 'green'); } }
        else { p.t += dt; if (p.hit) { if (p.t > 0.35) p.n.set({ y: p.n.y + dt * 260, o: 1 - (p.t - 0.35) * 1.6 }); } else p.n.set({ x: p.n.x + dt * 150, o: 1 - p.t * 3 }); if (p.n.o <= 0) { p.n.remove(); d.P.splice(i, 1); } }
      }
    },
  });
  /* ---------- 订单状态机 ---------- */
  const ST = { w: ['待付款', 120, 170, 'yellow'], p: ['已付款', 400, 170, 'green'], c: ['已取消', 120, 340, 'gray'], s: ['已发货', 680, 170, 'blue'], r: ['退款中', 400, 340, 'orange'], b: ['已退款', 680, 340, 'purple'] };
  const EV = [['pay', '付款成功的通知', 'w', 'p'], ['cancel', '用户点了取消', 'w', 'c'], ['time', '30 分钟到了', 'w', 'c'], ['ship', '仓库发货', 'p', 's'], ['ask', '用户申请退款', 'p', 'r'], ['done', '退款成功的通知', 'r', 'b'], ['fail', '退款失败的通知', 'r', 'p']];
  const NO = { 'pay,c': '订单取消了钱才到：==不能改回已付款==，要登记下来并退款。', 'pay,p': '重复的通知，忽略，照样回应成功。', 'pay,s': '重复的通知来得更晚，忽略。', 'pay,r': '重复的通知，忽略，退款照常进行。', 'pay,b': '很久以前的通知又来了。如果没有这个条件，==退过款的订单会变回已付款==。', 'cancel,p': '已经付了款，不能直接取消，要走退款。', 'cancel,s': '已经发货，不能取消。', 'cancel,c': '已经取消过了。连点两次，==库存也只会还一次==。', 'cancel,r': '已经在退款了，不用再取消。', 'cancel,b': '钱已经退了，没有什么可取消的。', 'time,c': '用户自己先取消了，超时任务什么都不做。', 'time,r': '早就付过款了，和超时没有关系。', 'time,b': '早就付过款了，和超时没有关系。', 'time,p': '超时任务来晚了一步，用户已经付款，什么都不做。', 'time,s': '早就付款发货了，什么都不做。', 'ship,w': '还没付款，不能发货。', 'ship,s': '已经发过了，==不会再发第二件==。', 'ship,c': '订单取消了，不能发货。', 'ship,r': '正在退款，先别发货。', 'ship,b': '已经退款了，不能发货。', 'ask,w': '还没付款，没有钱可退。', 'ask,r': '已经在退了。用户连点两次，也==只会退一次==。', 'ask,b': '已经退过了。', 'ask,c': '订单已经取消，没有钱可退。', 'ask,s': '货已经寄出，要走「退货退款」。那是另一条流程，这张图没有画。', 'done,b': '重复的通知，忽略。', 'fail,b': '先说成功，又说失败：状态不变，==记下来，由人去平台核对==。' };
  CS.demo('case-fsm', {
    type: 'sim', title: '订单状态机：没画的箭头一律不许走', size: [800, 420], play: false,
    stats: [{ key: 'ok', label: '改成功', tone: 'green' }, { key: 'no', label: '被挡住', tone: 'red' }],
    controls: [...EV.map(([k, t]) => ({ type: 'button', label: t, act: (s, v, api) => s.fire(k, api) }))],
    init(s, v, api) {
      const d = (s.d = { at: 'w', ok: 0, no: 0 }); s.n.sql = s.text(400, 54, "UPDATE orders SET status = … WHERE id = 1001 AND status = …", { size: 14.5, mono: true, cls: 'mut' }); s.n.res = s.text(400, 84, '点下面的事件试试', { size: 16, weight: 700 });
      const B = {}; for (const k in ST) { const [t, x, y] = ST[k]; B[k] = s.box(x, y, 128, 56, { label: t, tone: 'gray', size: 16 }); }
      const A = { 'w,p': [190, 170, 330, 170], 'w,c': [120, 204, 120, 306], 'p,s': [470, 170, 610, 170], 'p,r': [380, 204, 380, 306], 'r,p': [424, 306, 424, 204], 'r,b': [470, 340, 610, 340] }; s.A = {}; for (const k in A) { const [x1, y1, x2, y2] = A[k]; s.A[k] = s.group(0, 0); const L = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / L, uy = (y2 - y1) / L; CS.S('path', { d: 'M' + x1 + ' ' + y1 + 'L' + x2 + ' ' + y2 + 'M' + (x2 - ux * 10 - uy * 6) + ' ' + (y2 - uy * 10 + ux * 6) + 'L' + x2 + ' ' + y2 + 'L' + (x2 - ux * 10 + uy * 6) + ' ' + (y2 - uy * 10 - ux * 6), class: 'ln' }, s.A[k].el); s.A[k].tone('gray'); }
      [['付款成功', 260, 154], ['取消或超时', 172, 260], ['发货', 540, 154], ['申请', 352, 260], ['失败', 452, 260], ['成功', 540, 324]].forEach(([t, x, y]) => s.text(x, y, t, { size: 13, cls: 'mut' }));
      const paint = () => { for (const k in ST) B[k].tone(k === d.at ? ST[k][3] : 'gray').set({ o: k === d.at ? 1 : 0.55 }); }; paint();
      s.fire = (k, api) => {
        const e = EV.find(x => x[0] === k), good = e[2] === d.at; for (const a in s.A) s.A[a].tone('gray');
        s.n.sql.label("UPDATE orders SET status = '" + ST[e[3]][0] + "' WHERE id = 1001 AND status = '" + ST[e[2]][0] + "'");
        if (good) { s.A[e[2] + ',' + e[3]].tone('green'); d.at = e[3]; d.ok++; s.n.res.label('影响 1 行').tone('green'); api.log('**' + e[1] + '**：' + ST[e[2]][0] + ' → ' + ST[e[3]][0] + '。' + (e[3] === 'r' ? '钱还没到用户手里，要等平台的结果。' : e[3] === 'b' ? '走完了。点「回到开头」再试别的顺序。' : k === 'fail' ? '回到已付款，可以再申请一次。' : '')); if (!s.instant) B[d.at].pop(); }
        else { d.no++; s.n.res.label('影响 0 行，状态没变').tone('red'); api.log('**' + e[1] + '**，可是现在是「' + ST[d.at][0] + '」：' + (NO[k + ',' + d.at] || '现在没有正在进行的退款。状态不变，==记下来报警==。')); if (!s.instant) B[d.at].shake(); }
        paint(); api.stat('ok', d.ok + ' 次'); api.stat('no', d.no + ' 次');
      };
      api.stat('ok', '0 次'); api.stat('no', '0 次');
    },
    tick() {},
  });

  /* ---------- 只等通知要等多久 ---------- */
  CS.demo('case-blind', {
    type: 'widget', title: '服务挂了一会儿，多久以后才知道用户付了款', intro: '用户付款的那一刻，我们的服务刚好挂了。竖线是微信支付每次重发通知的时间，拖动滑块试试。',
    mount(root, { controls, f }) {
      const GAP = [15, 15, 30, 180, 600, 1200, 1800, 1800, 1800, 3600, 10800, 10800, 10800, 21600, 21600], AT = [0]; GAP.forEach(g => AT.push(AT[AT.length - 1] + g));
      const box = el('div', { class: 'w-row' }), wrap = el('div', { style: { overflowX: 'auto' } }), svg = CS.S('svg', { viewBox: '0 0 900 210', style: 'width:100%;min-width:640px;display:block' }), out = el('div', { class: 'd-stats' }), msg = el('div.w-out', { style: { marginTop: '14px' } });
      const T = s => s < 60 ? Math.round(s) + ' 秒' : s < 3600 ? Math.round(s / 60) + ' 分钟' : (s / 3600).toFixed(s % 3600 < 60 ? 0 : 1) + ' 小时', X = s => 40 + Math.log10(1 + s / 10) / Math.log10(1 + 100000 / 10) * 820, V = { d: 5 };
      const secs = v => Math.round(60 * Math.pow(1.095, v)), draw = () => {
        svg.replaceChildren(); const down = secs(V.d), next = AT.find(t => t >= down), S = (t, a, txt, tone) => { const n = CS.S(t, a, svg); if (txt != null) n.textContent = txt; return n; }, tx = (x, y, s, a = {}) => S('text', { x, y, 'text-anchor': 'middle', 'font-size': 13.5, fill: 'var(--ink2)', ...a }, s);
        S('rect', { x: 40, y: 46, width: X(down) - 40, height: 96, fill: 'var(--red-e)', opacity: 0.13 }); tx(Math.max(90, (40 + X(down)) / 2), 38, '服务挂了 ' + T(down), { fill: 'var(--red-x)', 'font-weight': 700 });
        S('line', { x1: 40, x2: 860, y1: 142, y2: 142, stroke: 'var(--ink3)', 'stroke-width': 1.5 }); [[0, '付款'], [60, '1 分钟'], [600, '10 分钟'], [3600, '1 小时'], [21600, '6 小时'], [86400, '1 天']].forEach(([s, t]) => { S('line', { x1: X(s), x2: X(s), y1: 142, y2: 149, stroke: 'var(--ink3)' }); tx(X(s), 167, t); });
        AT.forEach(t => { const miss = t < down, hit = t === next, c = miss ? 'var(--red-e)' : hit ? 'var(--green-e)' : 'var(--ink3)'; S('line', { x1: X(t), x2: X(t), y1: hit ? 56 : 78, y2: 142, stroke: c, 'stroke-width': hit ? 5 : 3, opacity: miss || hit ? 1 : 0.45 }); if (miss) S('path', { d: 'M' + (X(t) - 5) + ' 64l10 10m0-10l-10 10', stroke: c, 'stroke-width': 2.4, fill: 'none' }); });
        const q = down + 60; S('path', { d: 'M' + X(q) + ' 146l-7 13h14z', fill: 'var(--blue-e)', transform: 'translate(0 26)' }); tx(Math.min(790, X(q)), 203, '恢复后 1 分钟内主动查到', { fill: 'var(--blue-x)', 'font-weight': 700 });
        const cell = (l, v, t) => el('div', { class: 'd-stat' + (t ? ' t-' + t : '') }, el('b', null, v), el('span', null, l)); out.replaceChildren(cell('错过的通知', AT.filter(t => t < down).length + ' 次', 'red'), cell('只等通知', next == null ? '再也不会来了' : T(next) + '后知道', next == null || next - down > 1800 ? 'red' : 'yellow'), cell('加上主动查', T(q) + '后知道', 'blue'));
        wrap.scrollLeft = (X(down) + 60) / 900 * svg.getBoundingClientRect().width - wrap.clientWidth / 2;
        msg.innerHTML = md(next == null ? '服务挂了一天多，15 次重发全部错过。==只等通知，这笔钱就永远对不上了==，只能靠查询和对账。' : next - down > 1800 ? '服务早就恢复了，用户却还要再等 **' + T(next - down) + '**，因为重发的间隔越来越长。' : '这次运气不错，恢复后再过 ' + T(next - down) + '就等到了下一次通知。把时间拖长一点看看。');
      };
      controls(box, [{ type: 'range', key: 'd', label: '服务挂了多久', min: 0, max: 81, value: 30, fmt: v => T(secs(v)) }], V, draw); V.d = 30; wrap.append(svg); root.append(box, wrap, out, msg); draw(); requestAnimationFrame(draw);
    },
  });

  /* ---------- 对账 ---------- */
  const RB = [['1001', '100.00', '已付款 100.00'], ['1002', '35.00', '已付款 35.00'], ['1003', '88.00', '待付款 88.00', 'fix', '平台收了钱，我们没记。这是==漏单==，核实后补记成已付款，接着发货。'], ['1004', '没有', '已付款 60.00', 'hold', '我们有，平台没有。可能是半夜付款，平台记到了第二天。==先挂起，明天再对一次==，还没有就要查原因。'], ['1005', '20.00', '已付款 20.00'], ['1006', '0.01', '已付款 199.00', 'man', '金额差这么多，不是改个数字就能了事的：==很可能有漏洞正在被人利用==。先停下来查清楚。'], ['1007', '45.00，两笔', '已付款 45.00', 'back', '用户付了两次，两笔的平台流水号不同。留下一笔，==另一笔原路退回==。'], ['1008', '120.00', '已取消 120.00', 'back', '订单已经取消，钱却付了。货没有给出去，==应该退款==。'], ['1009', '66.00', '已付款 66.00']];
  const RA = [['fix', '补记成已付款'], ['back', '退款'], ['hold', '先挂起，明天再对'], ['man', '停下来，人工查']];
  CS.demo('case-recon', {
    type: 'widget', title: '当一次对账员', intro: '左边是平台昨天的账单，右边是我们自己的记录。对得上的自动打勾，==对不上的由你决定怎么处理==。',
    mount(root) {
      const tb = el('table', { style: 'width:100%' }), body = el('tbody'), msg = el('div.w-out', { style: { marginTop: '14px' } }), act = el('div.w-row', { style: { margin: '14px 0 0', minHeight: '40px' } }); let i = 0, right = 0, asked = 0, tm = 0, dead = false;
      tb.append(el('thead', null, el('tr', null, ...['订单号', '平台收到', '我们的记录', '结果'].map(x => el('th', null, x)))), body);
      const rows = RB.map(r => { const tr = el('tr', null, el('td', null, el('code', null, r[0])), el('td', null, r[1]), el('td', null, r[2]), el('td', null, '')); body.append(tr); return tr; });
      const go = () => { if (dead) return; rows.forEach((r, k) => (r.style.background = k === i ? 'var(--bg2)' : '')); act.replaceChildren(); if (i >= RB.length) { msg.innerHTML = md('**对完了。** 9 笔里有 5 笔对不上，你答对了 ' + right + ' 笔。真实的对账程序也是这样：绝大多数自动通过，==只把例外交给人==。'); act.append(el('button', { class: 'c-btn', type: 'button', onclick: reset }, '再对一遍')); return; } const r = RB[i], cell = rows[i].lastChild; if (!r[3]) { msg.innerHTML = md('正在核对 **' + r[0] + '**……'); cell.innerHTML = '<b style="color:var(--green-x)">一致</b>'; i++; tm = setTimeout(go, CS.reduced ? 0 : 420); return; }
        cell.innerHTML = '<b style="color:var(--red-x)">对不上</b>'; msg.innerHTML = md('**' + r[0] + '** 对不上：平台' + (r[1] === '没有' ? '没有这一笔' : '收到 ' + r[1]) + '，我们记的是「' + r[2] + '」。怎么处理？'); let first = true;
        RA.forEach(([k, t]) => act.append(el('button', { class: 'c-btn', type: 'button', onclick: e => { if (k === r[3]) { if (first) right++; cell.innerHTML = '<b style="color:var(--' + (first ? 'green' : 'yellow') + '-x)">' + t + '</b>'; msg.innerHTML = md('**对。** ' + r[4]); act.replaceChildren(el('button', { class: 'c-btn t-blue', type: 'button', onclick: () => { i++; go(); } }, i + 1 < RB.length ? '接着对' : '看结果')); act.firstChild.focus({ preventScroll: true }); } else { first = false; e.currentTarget.disabled = true; msg.innerHTML = md('再想想。' + ({ fix: r[0] === '1004' ? '我们已经记成已付款了，没什么可补的。' : '补记之后，账面仍然不对。', back: r[0] === '1003' ? '用户正常付款，等着收货，不该退。' : r[0] === '1004' ? '平台那里根本没有这笔钱，退什么呢？' : '先弄清楚为什么会这样，再动钱。', hold: '明天的账单不会改变这一笔，等下去没有用。', man: '这种情况原因清楚、处理办法固定，不需要每次都叫人。' })[k]); } } }, t))); };
      const reset = () => { clearTimeout(tm); i = right = 0; rows.forEach(r => (r.lastChild.innerHTML = '')); go(); };
      root.append(el('div', { class: 'tb' }, tb), msg, act); msg.innerHTML = md('9 笔订单，准备好了就开始。'); act.append(el('button', { class: 'c-btn t-blue', type: 'button', onclick: reset }, '开始对账'));
      return () => { dead = true; clearTimeout(tm); };
    },
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-pay-quest', {
    title: '钱的事，一分也不能错',
    rounds: [
      { q: '「用户付完款，页面一直显示待付款。你怎么设计，让这种情况尽快恢复？」', opts: [
        { t: '通知照常接收；同时后台每分钟主动去查还没付款的订单，查到就走同一段处理代码。', s: 2, big: '最多晚 1 分钟', r: '==一条路等，一条路问==，通知丢了也能很快补上。' },
        { t: '等平台重发通知，平台会重试很多次的。', s: 1, big: '有人等了 3 个小时', r: '最终多半能恢复，但后面的重发间隔很长，客服电话已经被打爆了。' },
        { t: '用户的手机跳到支付成功页时，由手机告诉我们付款成功。', s: 0, big: '当天丢了 200 单的货', r: '有人发现直接打开那个网址就能把订单变成已付款，一分钱不用花。' },
      ] },
      { q: '「调用扣款接口，5 秒没有回应，超时了。接下来怎么做？」', opts: [
        { t: '标成处理中，用原单号去查；查不到，再用原单号重试。', s: 2, big: '没有多扣一分钱', r: '把超时当成「不知道」。==单号不变，重试多少次都安全。==' },
        { t: '当作失败，提示用户重新支付，生成新的单号。', s: 0, big: '37 人被扣了两次', r: '第一次其实扣成功了，只是回应慢了。新单号在平台看来是另一笔。' },
        { t: '一直等，把超时改成 60 秒。', s: 1, big: '线程全部卡在等待', r: '等得再久，也总有等不到的时候，而且会把自己的服务拖垮。' },
      ] },
      { q: '「同一条付款成功的通知，来了三次。」', opts: [
        { t: '更新时带上条件：待付款才改成已付款；影响 0 行就跳过；三次都回应成功。', s: 2, big: '发了 1 次货', r: '判断和修改在同一条语句里，==没有空隙==。回应成功，平台就不再发了。' },
        { t: '先查订单状态，已付款就跳过，否则改状态并发货。', s: 1, big: '偶尔发了 2 次货', r: '两条通知同时到，都查到了待付款。平时没事，一忙就出错。' },
        { t: '第二次开始返回失败，告诉平台不要再发了。', s: 0, big: '通知一共来了 16 次', r: '平台把失败理解成「没收到」，于是继续重发，直到次数用完。' },
      ] },
      { q: '「收到通知后要发货、发短信、加积分，一共要花 8 秒。」', opts: [
        { t: '只改状态，并在同一个事务里记一条待办；马上回应，剩下的由后台慢慢做。', s: 2, big: '20 毫秒就回应', r: '==改状态和记待办要么都成功，要么都没有==，后面失败了可以重试。' },
        { t: '开一个线程去做，然后马上回应。', s: 1, big: '重启一次，漏发 60 单', r: '回应是快了，但线程里的活只在内存里，机器一重启就没了，也没人知道。' },
        { t: '按顺序做完，再回应平台。', s: 0, big: '平台以为我们没收到', r: '超过了 5 秒，平台判定失败，又发了一遍通知。' },
      ] },
      { q: '「你怎么知道，有没有漏掉的？」', opts: [
        { t: '每天下载平台账单，按单号和自己的流水逐笔对；漏的补，多的退，说不清的停下来查。', s: 2, big: '昨天找出 3 笔', r: '前面都是程序自己查自己，==只有对账是拿外面的账来验==。' },
        { t: '盯着监控，看支付成功率有没有下降。', s: 1, big: '看不见小数点后的错', r: '能发现大面积故障，但几百万单里漏了三单，曲线上什么也看不出来。' },
        { t: '有用户投诉了，再去查。', s: 0, big: '少收了钱，没人会投诉', r: '多扣了用户的钱会有人找你，少收了可没有人会告诉你。' },
      ] },
    ],
    end: '通知求快，查询求准，对账兜底。',
  });
})();
