(() => {
  const CS = window.CS, { el, md } = CS;

  CS.chapter({
    id: 'case-im', line: 'S', no: 13, freq: 2,
    name: '聊天消息：不丢、不重、不乱', short: '聊天消息', en: 'Instant Messaging', kw: 'IM 即时通讯 微信 单聊 群聊 ACK 确认 重发 去重 序号 seq 空洞 补拉 离线消息 同步 已读 未读 多端 撤回 写扩散 读扩散 推送',
    ask: '「做一个聊天软件：消息不能丢，不能重复，顺序不能乱。你怎么设计？」',
    uses: ['realtime', 'tcp-reliable', 'distributed', 'mq', 'case-feed'],
    sum: '把一条消息在路上弄丢，看它怎么找回来；群里几百个人的已读，只存几百个数字。',
    lead: 'TCP 不是已经保证不丢、不乱了吗？为什么聊天软件还要自己做一遍？因为 TCP 只管一条连接，而==手机会断线，程序会被关掉，服务器会重启==。',
    tldr: [
      '两段路，两次确认：**服务器存好了**告诉发送方，**对方收到了**告诉服务器。',
      '==先存再推==。只要存下来了，后面任何一步失败都能补。',
      '没等到确认就重发，所以一定会重复；用**客户端生成的编号**去重。',
      '顺序由服务器定：每个会话一个**递增的序号**，不要用时间，手机的时钟不准。',
      '序号连续，就能一眼看出==少了哪一条==，马上去补。',
      '推送只是提醒，**拉取才是保证**：重新连上就说「我有到 57，后面的给我」。',
      '小群每人存一份，大群只存一份，每个人记住自己==读到第几条==。',
      '已读和未读，都由「读到第几条」这一个数字算出来。',
    ],
    body: String.raw`
## 为什么 TCP 不够？

[TCP](#tcp-reliable) 的确认，只说明==数据到了对方机器的内核里==。接下来还可能：

- 程序还没来得及读，就被系统关掉了。
- 服务器收到了，还没存进数据库，就重启了。
- 手机换了网络，旧的连接作废，路上的数据全没了。

所以应用自己要再确认一次，而且确认的含义不同：==「我已经存好了」==。

## 不丢、不重：两次确认

消息怎么找到对方在哪台服务器上，见[长连接网关](#realtime)。这里只看一条消息会遇到哪些意外：

@demo case-ack

三条规则就够了：

1. 服务器==存好以后==才回复确认。
2. 发送方没等到确认，就用==同一个编号==重发；几次都失败，显示红色感叹号，让用户自己决定。
3. 服务器用编号去重：见过的，不再存，但照样回复确认。

## 不乱：由服务器来编号

为什么不用时间排序？手机的时钟可能差几分钟；就算用服务器的时间，多台服务器之间也有误差，同一毫秒还可能有两条。

所以服务器给==每个会话==准备一个计数器，来一条就加一。它还有一个更大的用处：

@demo case-gap

推送可能丢，也可能乱序。接收方只要盯着序号：

- 下一条正好是 58：显示。
- 来了 60：先放一边，==去把 58、59 要回来==，再一起显示。
- 最后一条丢了，后面没有新消息，怎么发现？心跳里顺便带上最新的序号。

:::deep 微信是怎么做的
微信给==每个用户==一个独立的 64 位递增序号，而不是每个会话一个。手机只要记住一个数字，就能同步所有会话：「我同步到 X，比 X 大的都给我」。
它只保证越来越大，==不保证连续==，所以不能靠缺号来发现丢失，而是每次都从 X 之后拉取。
好处是发号很快：每次向硬盘申请一大段，步长是一万，写硬盘的次数从每秒约一千万降到约一千。
:::

## 对方不在线

- 消息已经存好了，不着急。同时通过手机系统发一个通知，提醒他来看。
- 系统通知==不保证送到==，也不要把它当成消息本身，它只是「有新消息」。
- 对方打开后，带着自己最后的序号来拉取。一次拉太多就分页，先拉最近的。

## 单聊和群聊，怎么存？

| | 每人存一份 | 只存一份 |
|---|---|---|
| 发一条 | 群里几个人就写几份 | ==写一次== |
| 打开时 | ==读自己的收件箱就行== | 每个群都要查一下有没有新的 |
| 适合 | 单聊、几百人以内的群 | 几千、几万人的大群 |

这和[信息流](#case-feed)的推与拉是同一个选择。大群发一条，在线的可能有一万人：按「他们连在哪台机器上」分组，==每台机器只发一份==，再由它转给本机上的连接。

## 已读和未读：只存一个数字

@demo case-read

- 未读数 = 最新的序号 − 读到第几条。
- 某条消息有几个人读过 = 读到的位置不小于它的人数。
- 手机和电脑同时登录时，这个数字==按人存，不按设备存==。在电脑上读了，手机上的红点也跟着消失。

:::tip 撤回一条消息
撤回本身也是一条消息：「请把第 58 条换成『已撤回』」。它有自己的序号，照样走不丢不重的流程。对方不在线也没关系，==上线同步时会按顺序收到它==。
:::

## 模拟面试

@demo case-im-quest

:::say 两分钟版本
「可靠性靠两次确认。发送方带着自己生成的唯一编号，服务器存好、分配好序号后才回确认；没收到就用同一个编号重发，服务器按编号去重。
再把消息推给接收方，对方也要确认。推送失败没有关系，因为==消息已经存好了，对方上线后按序号来拉==。
顺序由服务器决定，每个会话一个递增的序号。客户端发现跳号就去补，心跳里带上最新序号，防止最后一条丢了没人知道。
小群每人写一份，大群只存一份。已读只存每个人读到第几条，未读数用减法算。」
:::
`,
    myths: [
      { s: '用了 TCP 长连接，应用就不需要自己做确认和重发。', v: false, w: 'TCP 的确认只说明数据到了对方的内核。程序崩溃、连接断开、服务器重启，都会让消息消失。应用要在「存好了」之后再确认一次。' },
      { s: '用消息的发送时间排序，就能保证两个人看到的顺序一样。', v: false, w: '两部手机的时钟可能差几分钟。要由服务器给每个会话分配递增的序号，大家都按同一个序号排。' },
      { s: '重发消息时，应该生成一个新的编号。', v: false, w: '编号变了，服务器就认不出这是同一条，会存两份，对方就看到两条一样的。重发要用原来的编号。' },
      { s: '五百人的群里，要知道每条消息谁读过，只需要存五百个数字。', v: true, w: '每个人只存「读到第几条」。某一条谁读过，和这个数字比一下大小就知道，不需要给每条消息都记五百个标记。' },
    ],
    qa: [
      { lv: 3, q: '怎么保证聊天消息不丢、不重复？', a: '- **不丢**：服务器存好才确认；没收到确认就重发；接收方上线后按序号补拉\n- **不重**：客户端给每条消息生成唯一编号，服务器按编号去重，接收方按序号再去重一次\n\n一句话：==至少送到一次，加上去重==。', f: [
        { q: 'TCP 已经是可靠的了，为什么还要应用层的确认？', a: 'TCP 保证的是一条连接上的字节，确认的意思是「到了对方内核」。应用要的是「==存进数据库了==」。中间程序崩溃，或者换了网络、连接重建，TCP 都帮不上忙。' },
        { q: '服务器存好了，还没来得及推送就崩溃了，怎么办？', a: '不会丢。接收方下一次心跳时，发现最新序号比自己大，就会来拉取。所以推送只是为了==更快==，拉取才是保证。' },
      ] },
      { lv: 3, q: '怎么保证消息的顺序？', a: '1. 服务器给每个会话分配递增的序号，按序号显示\n2. 同一个会话的消息，交给同一个队列分区处理，避免两台机器同时发号\n3. 发送方自己也按顺序发：前一条还没确认，后一条先等一等，或者带上本地的先后编号', f: [
        { q: '为什么不用一个全局的序号？', a: '所有人都抢同一个计数器，会成为瓶颈，而且没有必要：==你和我聊天的顺序，和别人没有关系==。按会话或者按用户分开，天然可以分散到很多机器上。' },
        { q: '发号的机器重启，序号会不会变小或者重复？', a: '做法是一次申请一段，先把上限写进硬盘，再在内存里慢慢发。重启后==从上限之后开始==，中间会跳过一些号，但绝不会变小。客户端发现跳号会去问一次，服务器回答「那几个号没有消息」就行。' },
      ] },
      { lv: 2, q: '群聊的消息怎么存、怎么推？', a: '**小群**：每个成员的收件箱各写一份，打开时读得快。\n\n**大群**：只存一份，每人记住读到第几条，打开时去群里拉。\n\n**推送**：查出在线的成员分别连在哪些机器上，每台机器只发一份，由它再分发。', f: [
        { q: '几万人的群里大家都在说话，怎么办？', a: '人眼看不过来，也没必要全推。可以==合并==：每 0.5 秒推一批；或者只推「有新消息」，正在看这个群的人才去拉内容。超过一定速度就限制发言频率。' },
      ] },
      { lv: 2, q: '已读、未读怎么实现？', a: '每个人在每个会话里，只存一个「读到第几条」。\n\n- 未读数：最新序号减去它\n- 某条消息的已读人数：数一数有几个人的位置不小于它\n- 多台设备：按人存，更新后通知他的其他设备', f: [
        { q: '微博那样的总未读数，有几百个会话，每次都要加几百次吗？', a: '在客户端算最简单：==手机上本来就有每个会话的未读数，加起来就是总数==。服务器只在发系统通知时需要一个大概的数字，可以单独存一个计数，打开应用时再校准。' },
      ] },
      { lv: 2, q: '用户换了一部新手机，怎么同步聊天记录？', a: '新手机的序号是 0。先拉取会话列表和每个会话的最后几条，马上能用；往上翻的时候，再按序号一页一页地拉更早的。\n\n如果服务器不长期保存聊天记录，就只能从旧手机迁移过来。这取决于产品对隐私的选择。' },
      { lv: 1, q: '消息发出去之后，界面上应该显示什么状态？', a: '- **发送中**：还没收到服务器的确认\n- **已发送**：服务器存好了\n- **已送达**：对方的设备确认了\n- **已读**：对方的「读到第几条」超过了它\n- **失败**：重试几次都没有回应，显示红色感叹号\n\n==每个状态都对应一次真实的确认==，不能靠猜。' },
    ],
    refs: [
      ['微信序列号生成器：架构设计及演变', 'https://www.infoq.cn/article/wechat-serial-number-generator-architecture'],
      ['微信朋友圈技术之道：为什么选择写扩散', 'https://www.woshipm.com/pd/249869.html'],
      ['RFC 793 第 2.6 节：TCP 的确认不代表用户已收到', 'https://www.rfc-editor.org/rfc/rfc793.html'],
      ['Apple：系统通知不保证送达', 'https://developer.apple.com/documentation/usernotifications'],
    ],
  });

  /* ---------- 两次确认 ---------- */
  CS.demo('case-ack', {
    title: '一条「在吗」的四种命运', size: [980, 480], minW: 680,
    options: [{ key: 'm', label: '发生了什么', choices: [['ok', '一切正常'], ['lost', '消息丢了'], ['ack', '确认丢了'], ['off', '对方没网']] }],
    intro: '小蓝给小橙发「在吗」。c-71 是小蓝的手机生成的编号，58 是服务器给这个会话排的序号。',
    setup(s, o) {
      s.q = s.seq([{ id: 'a', x: 130, label: '小蓝的手机', icon: 'phone', tone: 'blue', side: 1 }, { id: 's', x: 380, label: '服务器', icon: 'server', tone: 'purple', side: 1 }, { id: 'b', x: 820, label: '小橙的手机', icon: 'phone', tone: 'orange', side: 1 }], { slope: 20, gap: 13 }); s.st = async (id, str, tone) => { const c = s.q.state(id, str, tone); await s.q.adv(28); return c; };
      if (o.m === 'off') { s.q.state('b', '在电梯里，没网', 'gray'); s.q.y += 30; s.q.L.b.cur.bar.setAttribute('height', 30); }
    },
    steps: o => {
      const send = async s => { await s.q.msg('a', 's', '在吗（编号 c-71）', { tone: 'blue' }); }, saved = async s => { await s.st('s', '存好，序号 58', 'purple'); await s.q.msg('s', 'a', '存好了，58', { tone: 'purple' }); await s.st('a', '已发送', 'green'); };
      return {
        ok: [
          { t: '带着自己的编号发出去', d: '编号在手机上生成，不需要问服务器。此刻界面上显示「发送中」。', async run(s) { await s.st('a', '发送中', 'gray'); await send(s); } },
          { t: '服务器先存好，再确认', d: '==「存好了」才是真正的承诺==。从这一刻起，消息不会再丢，小蓝可以放心关掉手机。', run: saved },
          { t: '推给小橙，小橙也要确认', d: '第二段路，第二次确认。收到以后，服务器才停止尝试推送。', async run(s) { await s.q.msg('s', 'b', '58：在吗', { tone: 'orange' }); await s.st('b', '显示「在吗」', 'orange'); await s.q.msg('b', 's', '收到 58', { tone: 'orange', dash: true }); await s.st('s', '对方已收到', 'green'); } },
        ],
        lost: [
          { t: '消息在路上丢了', d: '小蓝还在等确认，==界面仍然是「发送中」，没有骗人==。', async run(s) { await s.st('a', '发送中', 'gray'); await s.q.adv(8); await s.q.msg('a', 's', '在吗（编号 c-71）', { tone: 'blue', lost: 0.7 }); } },
          { t: '等了 5 秒没有回音，再发一次', d: '用的还是==同一个编号 c-71==。这一次到了。', async run(s) { await s.st('a', '没等到确认', 'yellow'); await s.q.adv(8); await send(s); await saved(s); } },
          { t: '如果点了发送，就直接显示「已发送」呢？', d: '消息丢了，没有任何人知道。小蓝以为对方不理他，小橙什么都没看到。==很多友情就是这样结束的。==', async run(s) { s.q.divider('换一种做法：不等确认'); await s.q.adv(8); await s.q.msg('a', 's', '在吗', { tone: 'red', lost: 0.7 }); await s.st('a', '已发送（其实没有）', 'red'); await s.st('b', '什么都没收到', 'red'); } },
        ],
        ack: [
          { t: '存好了，但是确认丢了', d: '服务器已经有这条消息了，可是小蓝不知道。', async run(s) { await send(s); await s.st('s', '存好，序号 58', 'purple'); await s.q.msg('s', 'a', '存好了，58', { tone: 'purple', lost: 0.5 }); } },
          { t: '小蓝重发，服务器认出了编号', d: 'c-71 已经存过，==不再存第二份，但照样回复确认==。如果不回复，小蓝会一直重发下去。', async run(s) { await s.st('a', '没等到确认', 'yellow'); await s.q.adv(8); await send(s); await s.st('s', '见过 c-71，不再存', 'yellow'); await s.q.msg('s', 'a', '存好了，58', { tone: 'purple' }); await s.st('a', '已发送', 'green'); } },
          { t: '如果重发时没有带编号呢？', d: '服务器以为是一条新消息。小橙看到了==两条一模一样的「在吗」==。', async run(s) { s.q.divider('换一种做法：不带编号'); await s.q.adv(8); await s.q.msg('a', 's', '在吗', { tone: 'red' }); await s.st('s', '又存了一条，序号 59', 'red'); await s.q.msg('s', 'b', '59：在吗', { tone: 'red' }); await s.st('b', '在吗，在吗', 'red'); } },
        ],
        off: [
          { t: '对方没网，不影响小蓝', d: '服务器存好就确认了。==发送方不需要等接收方在线==。', async run(s) { await send(s); await saved(s); } },
          { t: '推送失败，改用系统通知提醒', d: '通知只是说「你有新消息」。它不保证送到，所以不能把消息的可靠性寄托在它身上。', async run(s) { await s.q.msg('s', 'b', '58：在吗', { tone: 'orange', lost: 0.6 }); await s.st('s', '留着，等他来取', 'yellow'); } },
          { t: '出了电梯，主动来拉', d: '手机告诉服务器自己有到哪一条。==不管错过了 1 条还是 100 条，一次就补齐==，顺序也是对的。', async run(s) { await s.st('b', '连上了', 'orange'); await s.q.msg('b', 's', '我有到 57', { tone: 'orange' }); await s.q.msg('s', 'b', '58、59、60', { tone: 'green' }); await s.st('b', '全部补齐', 'green'); } },
        ],
      }[o.m];
    },
  });

  /* ---------- 序号与补拉 ---------- */
  CS.demo('case-gap', {
    type: 'sim', title: '少了一条，你能发现吗', size: [980, 300], minW: 660, auto: true, intro: '上面是服务器存的消息，下面是手机上显示的。推送有时会丢，有时会晚到。==先关着「检查序号」看一会儿，再打开它==。',
    stats: [{ key: 'm', label: '用户不知道自己漏了', tone: 'red' }, { key: 'o', label: '显示时顺序错了', tone: 'red' }, { key: 'p', label: '去补拉了几次', tone: 'purple' }, { key: 'n', label: '手机显示 / 服务器存了', tone: 'blue' }],
    controls: [{ type: 'toggle', key: 'chk', label: '检查序号', value: false, reset: true }, { type: 'range', key: 'l', label: '推送丢失', min: 0, max: 40, step: 5, value: 15, fmt: v => v + '%' }, { type: 'button', label: '进电梯 4 秒', act: (s, v, api) => { const d = s.d; if (d.off > 0) return; d.off = 4; s.n.net.label('没有网络').tone('red'); api.log('没网的 4 秒里，推送全都丢了。' + (v.chk ? '等会儿连上，手机会说「我有到 ' + (d.next - 1) + '」，把后面的一次要回来。' : '等会儿连上，手机==完全不知道错过了什么==。')); } }],
    init(s, v, api) {
      const d = (s.d = { N: 0, t: 0.4, F: [], show: [], hold: new Set(), next: 1, off: 0, pull: 0, req: null, hb: 0, dirty: true, bad: 0, shown: new Set() }); s.text(30, 28, '服务器存的消息', { size: 14, weight: 650, anchor: 'start' }); s.text(30, 188, '手机上显示的', { size: 14, weight: 650, anchor: 'start' }); s.n.net = s.chip(900, 28, '网络正常', { tone: 'green', size: 13.5, w: 110 }); s.n.cap = s.text(490, 280, '', { size: 15.5, weight: 650 });
      s.X = i => 56 + i * 66.5; const mk = y => Array.from({ length: 14 }, (_, i) => { const b = s.box(s.X(i), y, 58, 40, { label: '', tone: 'gray', size: 15, mono: true }); b.set({ o: 0 }); return b; }); s.U = mk(66); s.L = mk(226); s.g = s.group(0, 0, { layer: 'front' });
      s.recv = (q, api) => { if (d.shown.has(q)) return; const put = x => { if (d.show.length && x < d.show[d.show.length - 1]) d.bad++; d.show.push(x); d.shown.add(x); }; if (!v.chk) put(q); else { d.hold.add(q); while (d.hold.has(d.next)) { d.hold.delete(d.next); put(d.next++); } } d.dirty = true; };
    },
    tick(s, dt, v, api) {
      const d = s.d; if (d.off > 0) { d.off -= dt; if (d.off <= 0) { s.n.net.label('网络正常').tone('green'); d.hb = 0; } }
      if ((d.t -= dt) <= 0) { d.t = 0.75; d.N++; d.dirty = true; const lost = d.off > 0 || Math.random() * 100 < v.l, late = !lost && Math.random() < 0.14; d.F.push({ q: d.N, t: 0, dur: late ? 2.1 : 0.7, lost, c: null }); }
      if (v.chk && d.off <= 0) { d.hb -= dt; let need = null; if (d.hold.size) need = Math.max(...d.hold); else if (d.hb <= 0) { d.hb = 2.4; if (d.N - d.F.filter(f => f.q >= d.next).length >= d.next) need = d.N; } if (need !== null && !d.req) { const m = []; for (let i = d.next; i <= need; i++) if (!d.hold.has(i) && !d.F.some(f => f.q === i && !f.lost && f.dur < 1)) m.push(i); if (m.length) { d.req = { m, t: 0 }; d.pull++; api.log('手机有到 **' + (d.next - 1) + '**，发现少了 **' + (m.length > 4 ? m[0] + ' 到 ' + m[m.length - 1] : m.join('、')) + '**，马上去要。'); } } }
      if (d.req) { d.req.t += dt; if (d.req.t > 0.9) { d.req.m.forEach(q => s.recv(q, api)); d.req = null; d.dirty = true; } }
      const base = Math.max(1, d.N - 13); s.g.el.replaceChildren(); d.F = d.F.filter(f => { f.t += dt / f.dur; const x = s.X(f.q - base), end = f.lost ? 0.5 : 1; if (f.t >= end) { if (!f.lost) s.recv(f.q, api); return false; } if (f.q >= base) CS.S('circle', { cx: x, cy: 92 + f.t * 108, r: 7, style: 'fill:var(--' + (f.lost ? 'red' : f.dur > 1 ? 'yellow' : 'blue') + '-e)' }, s.g.el); return true; });
      if (d.req) { const y = d.req.t < 0.45 ? 200 - d.req.t / 0.45 * 108 : 92 + (d.req.t - 0.45) / 0.45 * 108; d.req.m.slice(-14).forEach((q, i) => { if (q >= base) CS.S('circle', { cx: s.X(q - base), cy: y, r: 7, style: 'fill:var(--purple-e)' }, s.g.el); }); }
      if (d.dirty) { d.dirty = false; const last = d.show.slice(-14), off = v.chk ? 0 : Math.max(0, d.show.length - 14); for (let i = 0; i < 14; i++) { const q = base + i, u = s.U[i], l = s.L[i]; u.set({ o: q <= d.N ? 1 : 0 }); if (q <= d.N) u.label(String(q)).tone('purple'); if (v.chk) { const st = d.shown.has(q) ? 'blue' : d.hold.has(q) ? 'yellow' : null; l.set({ o: st ? 1 : q < Math.max(d.next, ...d.hold, 0) ? 1 : 0 }); l.label(st ? String(q) : '缺').tone(st || 'red'); } else { const x = last[i]; l.set({ o: x ? 1 : 0 }); if (x) l.label(String(x)).tone(i + off > 0 && x < d.show[i + off - 1] ? 'red' : 'blue'); } } }
      const fly = d.F.filter(f => !f.lost).length, miss = v.chk ? 0 : d.N - d.show.length - fly - d.F.filter(f => f.lost).length; s.n.cap.label(v.chk ? (d.hold.size ? '黄色的先放着，等缺的补上再一起显示' : '每一条都在，顺序也对') : miss > 0 || d.bad > 0 ? '界面上看不出任何异常，但是少了 ' + miss + ' 条' : '目前一切正常').tone(v.chk ? (d.hold.size ? 'yellow' : 'green') : miss > 0 || d.bad ? 'red' : 'gray');
      api.stat('m', Math.max(0, miss) + ' 条', miss > 0 ? 'red' : 'green'); api.stat('o', d.bad + ' 次', d.bad ? 'red' : 'green'); api.stat('p', d.pull + ' 次'); api.stat('n', d.show.length + ' / ' + d.N);
    },
  });

  /* ---------- 已读 ---------- */
  CS.demo('case-read', {
    type: 'widget', title: '群里谁读过，只存一个数字', intro: '每个人只存「读到第几条」。点一个人，让他读到最新；点一条消息，看看谁读过。',
    mount(root) {
      const W = [['小蓝', 'blue'], ['小橙', 'orange'], ['小绿', 'green'], ['小紫', 'purple'], ['小黄', 'yellow']], R = [8, 5, 8, 2, 6]; let N = 8, sel = 6; const row = el('div.w-row'), bar = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '7px', margin: '4px 0 16px' } }), tb = el('div', { style: { fontSize: '15px' } }), out = el('div.w-out', { style: { marginTop: '12px' } });
      const draw = () => {
        bar.replaceChildren(...Array.from({ length: N }, (_, i) => i + 1).map(k => el('button', { type: 'button', class: k === sel ? 't-ink' : 't-gray', 'aria-pressed': String(k === sel), style: { font: '600 14.5px var(--mono)', minWidth: '44px', padding: '7px 10px', borderRadius: '7px', cursor: 'pointer', border: k === sel ? '2px solid var(--ink)' : '1px solid var(--e)', background: k === sel ? 'var(--panel)' : 'var(--f)', color: 'var(--ink)' }, onclick: () => { sel = k; draw(); } }, '#' + k)));
        const cell = (w, a, ...k) => el('span', { ...a, style: { flex: '0 0 ' + w + 'px', ...(a.style || {}) } }, ...k), num = x => el('b', { style: { fontFamily: 'var(--mono)', fontWeight: 600 } }, x);
        tb.replaceChildren(...W.map(([w, t], i) => { const ok = R[i] >= sel, end = R[i] === N; return el('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 16px', padding: '8px 0', borderTop: '1px solid var(--rule)' } },
          cell(44, { class: 't-' + t, style: { color: 'var(--x)', fontWeight: 700 } }, w), cell(92, {}, '读到 ', num('#' + R[i])), cell(140, {}, '未读 ', num(N + ' − ' + R[i] + ' = ' + (N - R[i]))),
          cell(96, { class: ok ? 't-green' : 't-gray', style: { color: 'var(--x)', fontWeight: 600 } }, '#' + sel + (ok ? ' 读过' : ' 没读')),
          el('button', { type: 'button', class: 'c-btn', style: { padding: '5px 12px', marginLeft: 'auto', opacity: end ? 0.4 : 1 }, disabled: end, onclick: () => { R[i] = N; draw(); } }, end ? '已是最新' : '读到最新')); }));
        const c = R.filter(x => x >= sel).length;
        out.innerHTML = md('第 ' + sel + ' 条：**' + c + ' 人已读，' + (5 - c) + ' 人未读**，只要和 5 个数字比一下大小。换成 500 人的群、一万条消息：给每条消息都记「谁读过」要 ==500 万个标记==，这样做只要 ==500 个数字==。');
      };
      row.append(el('button', { class: 'c-btn t-blue', type: 'button', onclick: () => { if (N >= 20) return; N++; R[0] = N; sel = N; draw(); } }, '小蓝发一条新消息'), el('button', { class: 'c-btn', type: 'button', onclick: () => { N = 8; sel = 6; [8, 5, 8, 2, 6].forEach((x, i) => (R[i] = x)); draw(); } }, '重新开始')); root.append(row, bar, tb, out); draw();
    },
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-im-quest', {
    title: '让「在吗」一定能送到',
    rounds: [
      { q: '「用户在电梯里点了发送，界面显示成功，对方却说从来没收到。」', opts: [
        { t: '服务器存好以后才回复确认；没等到确认就显示「发送中」，并用同一个编号重发。', s: 2, big: '0 条丢失', r: '==界面上的每个状态，都对应一次真实的确认==。发不出去时，用户也看得到。' },
        { t: '发完以后过几秒，查一下历史记录里有没有这条。', s: 1, big: '能发现，多了一倍请求', r: '其实就是绕了一圈的确认。能用，但每条消息都要多查一次。' },
        { t: 'TCP 是可靠的，写进连接就算成功。', s: 0, big: '每天丢几千条', r: '写进去只说明交给了本机的内核。连接断开时，还没送到的都没了。' },
      ] },
      { q: '「加上重发之后，有人开始收到两条一模一样的消息。」', opts: [
        { t: '手机给每条消息生成唯一编号，重发时不变；服务器见过这个编号就不再存，但照样确认。', s: 2, big: '重发十次也只有一条', r: '==重发加上去重，效果就等于刚好送到一次==。' },
        { t: '同一个人 5 秒内发的相同内容，只保留一条。', s: 1, big: '有人的「哈哈」不见了', r: '大部分重复被挡住了，可是有人就是想连发两个「哈哈」。' },
        { t: '那就不要重发了。', s: 0, big: '不重复了，又开始丢了', r: '回到了上一个问题。丢和重只能选一个，再想办法处理另一个。' },
      ] },
      { q: '「两个人几乎同时说话，两部手机上显示的先后顺序不一样。」', opts: [
        { t: '服务器给每个会话分配递增的序号，两边都按序号显示。', s: 2, big: '两边完全一致', r: '==顺序只由一个地方决定，就不会有争议==。序号还能用来发现丢失。' },
        { t: '按服务器收到的时间排序。', s: 1, big: '偶尔还是不一样', r: '好多了。但几台服务器的时钟有误差，同一毫秒的两条也分不出先后。' },
        { t: '按手机上的发送时间排序。', s: 0, big: '昨天的消息排到了最后', r: '有人的手机时间快了一天，他说的话永远在最下面。' },
      ] },
      { q: '「五千人的群一热闹，服务器的写入就满了：每条消息要写五千份。」', opts: [
        { t: '大群的消息只存一份，每个人记住读到第几条；推送按机器合并，一台只发一份。', s: 2, big: '五千次写入变成 1 次', r: '==小群每人一份，大群共用一份==，按人数切换。' },
        { t: '群人数上限改成五百。', s: 1, big: '压力小了，产品不同意', r: '限制规模是很常见的做法，只是大群本来就是这次的需求。' },
        { t: '只写给在线的人，不在线的不存。', s: 0, big: '四千个人看不到历史', r: '他们上线以后，群里一片空白。' },
      ] },
      { q: '「在电脑上已经看过的消息，手机上还显示 12 条未读。」', opts: [
        { t: '「读到第几条」按人存在服务器上；它一更新，就推给这个人的其他设备。', s: 2, big: '红点同时消失', r: '一个数字，==所有设备共用==。而且只会变大，乱序到达也不怕，取最大的就行。' },
        { t: '每次打开应用，重新从服务器取一次未读数。', s: 1, big: '打开时才对', r: '结果是对的，但不打开应用，图标上的红点就一直在。' },
        { t: '每台设备各记各的。', s: 0, big: '同样的消息要读两遍', r: '实现最简单，用户每天都在抱怨。' },
      ] },
    ],
    end: '先存再推，没确认就重发，按编号去重，按序号排队，缺了就去要。',
  });
})();
