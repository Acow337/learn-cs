(() => {
  const CS = window.CS, { el, md, clamp } = CS;
  const size = b => b >= 1e12 ? +(b / 1e12).toFixed(1) + ' TB' : b >= 1e9 ? +(b / 1e9).toFixed(b < 1e10 ? 1 : 0) + ' GB' : b >= 1e6 ? +(b / 1e6).toFixed(b < 1e7 ? 1 : 0) + ' MB' : Math.round(b / 1e3) + ' KB';
  const time = s => s < 1 ? '不到 1 秒' : s < 90 ? Math.round(s) + ' 秒' : s < 5400 ? Math.round(s / 60) + ' 分钟' : s < 129600 ? (s / 3600).toFixed(1) + ' 小时' : Math.round(s / 86400) + ' 天';

  CS.chapter({
    id: 'case-upload', line: 'S', no: 9, freq: 2,
    name: '大文件上传：传到 99% 断网了', short: '大文件上传', en: 'Resumable Upload', kw: '分片上传 断点续传 秒传 预签名 直传 对象存储 OSS S3 multipart tus 文件指纹 哈希 并发上传 合并 转码 client_max_body_size 413',
    ask: '「用户要上传一个 10 GB 的视频，网络时断时续。你怎么设计？」',
    uses: ['http-basics', 'tcp-reliable', 'auth-api', 'web-security', 'mq'],
    sum: '拔掉网线，看整个传和分片传差多少；再看看秒传有什么漏洞。',
    lead: '10 GB 用 20 Mbps 的上行带宽，要传一个多小时。一个多小时里，网络几乎一定会断。所以题目真正在问：==断了以后，怎么不从头再来==。',
    tldr: [
      '**分片**：把文件切成几 MB 一片，一片一片地传，断了只重传没传完的那几片。',
      '**续传**：以服务器记录的为准，重新打开后先问「哪几片已经到了」。',
      '**直传**：文件不经过我们的服务器，用==预签名地址==直接传到对象存储。',
      '**秒传**：先算文件指纹去问，已经有同样的文件，就只加一条记录。',
      '秒传有漏洞：==只知道指纹的人，也能骗到文件==。要抽查内容，或者只在自己的文件里秒传。',
      '一片多大？不能太小，因为==最多一万片==；不能太大，否则断一次白传很多。',
      '传完要校验大小和指纹，然后再进入「处理中」：扫描、转码、最后才可用。',
      '用户放弃的上传会留下碎片，要设置几天后自动清理，否则一直花钱。',
    ],
    body: String.raw`
## 先算一算：为什么不能整个传

> 10 GB × 8 ÷ 20 Mbps ≈ 4000 秒，==一个多小时==

- 一个多小时里，换个 Wi-Fi、进个电梯，连接就断了，一切从头开始。
- 网关和服务器对请求体的大小、时间都有上限。nginx 默认只允许 1 MB，超过就返回 413。
- 如果文件要先经过我们的服务器，一个用户就占住一条连接一个多小时。

## 分片：断了只补一小块

同一个文件、同样的网速，上面整个传，下面切成 60 片来传。点几次「现在就断网」看看：

@demo case-chunk

续传的关键是==谁记得传到哪了==。答案是服务器：

1. 开始前先申请一个上传编号，服务器记下文件大小和分片大小。
2. 每传完一片，服务器记录「第几片，校验值是多少」。
3. 断网、刷新、换个浏览器，都先拿上传编号去问：==哪几片已经有了？== 然后只传缺的。

本地也可以记一份进度，但那只是为了显示。真正算数的是服务器上的。

### 一片该切多大？

@demo case-part

- **太小**：片数太多。对象存储一般最多一万片，而且每片都有一次请求的开销。
- **太大**：断一次，正在传的几片就白传了；有的网关等太久也会超时。
- 手机上可以小一点，网络好就大一点。常用 5 MB 到 64 MB。

同时传 3 到 6 片比较合适。再多并不会更快，因为==总带宽就那么多==，而且[浏览器](#http-evolution)用 HTTP/1.1 时，同一个网站最多开 6 条连接。

## 直传：文件不要经过我们的服务器

@demo case-direct

预签名地址的意思是：我们的服务器用自己的密钥，签出一个==只能做这一件事、过一会儿就失效==的网址，交给浏览器。注意四点：

- 签名要写死：放在哪个路径、多大、什么类型、几分钟内有效。
- 路径由服务器生成，不要用用户给的文件名，否则可能覆盖别人的文件。
- 谁拿到这个地址，谁就能用，所以==有效期要短==，也不要写进日志。
- 浏览器说「传完了」不能信，服务器要自己去看一眼：在不在、多大、校验值对不对。

## 秒传：同一个文件，不传第二遍

先算出文件的指纹（SHA-256），问服务器有没有。一万个人上传同一部电影，实际只存一份。但是，==指纹对上了，就能证明他真的有这个文件吗？==

@demo case-instant

这个漏洞在 2011 年真的出现在 Dropbox 上，后来学界专门研究了怎么证明「我真的有这个文件」。三种应对：

| 办法 | 代价 |
|---|---|
| 只在==同一个用户自己的文件里==秒传 | 省得少，但最简单、最安全 |
| 随机抽一段，加上随机数再算一次 | 多一次来回，要读原文件 |
| 照常上传，服务器收到后再去重 | 省存储，不省带宽 |

:::tip 10 GB 的指纹要算多久？
读文件加计算，大约几十秒。放在后台线程里算，不要卡住页面；边算边传，不要等。也可以先用「大小 + 头中尾各取一段」快速问一次，==大概率没有的就不用算完整指纹了==。
:::

## 传完之后，还没有结束

1. **完成**：把每一片的校验值交上去，对象存储核对无误，拼成一个完整的文件。
2. **处理中**：丢一条[消息](#mq)出去，后台扫描病毒、审核内容、转码成不同清晰度。
3. **可用**：处理完再改状态，通知用户。页面要区分「上传成功」和「可以播放」。

:::warn 两件容易忘的事
- **碎片要花钱**。用户传到一半不要了，已经传的分片会一直留在对象存储里计费。要设置规则：==几天没完成就自动删除==。
- **用户的文件不可信**。单独用一个域名来提供下载，避免有人上传一个网页，在你的网站里运行脚本，见[网页安全](#web-security)。
:::

## 模拟面试

@demo case-upload-quest

:::say 两分钟版本
「10 GB 要传一个多小时，中间一定会断，所以要分片。
浏览器先向我们申请，我们检查权限和额度，生成上传编号和预签名地址，==文件直接传到对象存储，不经过我们的服务器==。
每片 16 MB 左右，同时传 4 片，失败的单独重试。断网或刷新后，先查哪些片已经到了，只补缺的。
全部到齐后，服务器用每片的校验值完成合并，核对大小，再发消息去扫描和转码，处理完才标记可用。
重复的文件可以秒传，但只凭指纹不安全，我会限制在用户自己的文件里，或者抽查一段内容。
没传完的碎片，设置 7 天自动清理。」
:::
`,
    myths: [
      { s: '断点续传时，应该以浏览器本地保存的进度为准。', v: false, w: '本地以为传完了的那一片，可能在路上丢了；换台设备，本地记录也没有了。以服务器记录的已收到分片为准，本地进度只用来显示。' },
      { s: '同时传的片数越多，上传就越快。', v: false, w: '总带宽是固定的。几片同时传可以填满网络的等待时间，再多就只是互相抢，失败后要重传的也更多。' },
      { s: '用户提交的文件指纹和库里的一样，就可以直接把文件给他。', v: false, w: '指纹是可以泄露的。只知道指纹、没有文件的人，也能这样骗到文件。要让他证明手里真的有内容。' },
      { s: '没有传完的分片，不清理的话会一直产生存储费用。', v: true, w: '对象存储会一直留着这些分片，直到你完成或者取消这次上传。应该设置生命周期规则，几天后自动删除。' },
    ],
    qa: [
      { lv: 3, q: '设计一个大文件上传功能，支持断点续传。', a: '分四步：\n\n1. **申请**：检查权限和额度，返回上传编号、分片大小、预签名地址\n2. **上传**：切片，同时传几片，每片独立重试\n3. **续传**：中断后，用上传编号查询已收到的分片，只传缺的\n4. **完成**：提交所有分片的校验值，合并、核对，再异步处理', f: [
        { q: '分片到达的顺序乱了怎么办？', a: '没有关系。每片都带着编号，==编号决定它在文件里的位置==，到齐以后按编号拼起来。同一片传了两次，后一次覆盖前一次。' },
        { q: '怎么保证拼起来的文件是完整的？', a: '两层：每一片传的时候带上校验值，服务器收到就核对；全部完成后，再核对总大小和整体的指纹。注意 S3 的分片上传，==最后的 ETag 不是整个文件的 MD5==，不能直接拿来比。' },
      ] },
      { lv: 3, q: '秒传是怎么实现的？有什么安全问题？', a: '上传前先算文件的 SHA-256，拿去问服务器。已经有这个文件，就==只增加一条「这个用户拥有这个文件」的记录==，不传内容。\n\n问题是：指纹泄露以后，没有文件的人也能领走文件。', f: [
        { q: '怎么防？', a: '服务器随机指定几段，再给一个随机数，要求算出「随机数 + 这几段内容」的指纹。==没有原文件就算不出来==，而且每次的随机数不同，答案不能重复使用。更简单的做法是只在用户自己的文件之间秒传。' },
        { q: '两个不同的文件，指纹会不会碰巧一样？', a: 'SHA-256 可以认为不会。但不要再用 MD5：已经能==人为造出两个 MD5 相同的不同文件==，有人可以借此替换内容。' },
      ] },
      { lv: 2, q: '为什么让浏览器直接传到对象存储，而不经过自己的服务器？', a: '- **带宽**：经过我们，10 GB 进来又出去，要付两次带宽\n- **连接**：一个慢用户会占住一条连接一个多小时\n- **扩展**：对象存储本来就是为海量文件设计的，不用我们操心\n\n我们只负责发「通行证」和最后的检查。', f: [
        { q: '预签名地址泄露了怎么办？', a: '它就像一张临时门票，==谁拿到都能用==。所以有效期只给几分钟，限定路径、大小和类型；每片单独签一个。真的泄露了，影响也只是往这个位置多写了一次。' },
        { q: '怎么防止有人上传违法内容或者病毒？', a: '先放进一个==外面访问不到的隔离区==，扫描、审核通过之后，再移到公开的地方。没有审核完的文件，只有上传者自己能看到。' },
      ] },
      { lv: 2, q: '分片大小怎么定？', a: '三个约束一起看：\n\n- 片数不能超过上限，对象存储一般是一万片：2 TB 的文件，每片至少要 200 MB\n- 每片不能小于 5 MB，最后一片除外\n- 每片最好在一分钟内能传完，断了才不心疼\n\n可以由服务器按文件大小算好，告诉浏览器。', f: [
        { q: '传到一半，用户网速变慢了，能不能改分片大小？', a: '同一次上传里，==中途改大小会让编号和位置对不上==，一般不改。可以减少同时传的片数，或者像 tus 协议那样，不按编号，而是按「已经收到多少字节」继续，每次传多少都行。' },
      ] },
      { lv: 2, q: '用户传到 60% 就关掉了页面，再也没回来。怎么处理？', a: '- 数据库里这条上传记录是「进行中」，超过 7 天改成「已过期」\n- 对象存储设置规则，==自动删除 7 天没完成的分片==\n- 占用的额度还给用户\n\n如果他第三天回来了，用上传编号还能接着传。' },
      { lv: 1, q: '有没有现成的断点续传标准？', a: '有两个可以提：\n\n- **tus**：开放协议，先用 HEAD 问「收到多少字节了」，再用 PATCH 从那里接着传，位置对不上就返回 409\n- **IETF 的可续传上传草案**：思路相近，想把它变成 HTTP 的正式标准，目前还是草案' },
    ],
    refs: [
      ['Amazon S3：分片上传的限制', 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html'],
      ['Amazon S3：分片上传与自动清理', 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html'],
      ['Amazon S3：预签名地址', 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html'],
      ['阿里云 OSS：分片上传', 'https://help.aliyun.com/zh/oss/user-guide/multipart-upload'],
      ['tus：可续传上传协议', 'https://tus.io/protocols/resumable-upload'],
      ['IETF 草案：可续传上传', 'https://datatracker.ietf.org/doc/draft-ietf-httpbis-resumable-upload/'],
      ['秒传漏洞与「证明你有这个文件」（Halevi 等，2011）', 'https://eprint.iacr.org/2011/207'],
      ['nginx：client_max_body_size', 'https://nginx.org/en/docs/http/ngx_http_core_module.html#client_max_body_size'],
    ],
  });

  /* ---------- 整个传 和 分片传 ---------- */
  CS.demo('case-chunk', {
    type: 'sim', title: '同样的网速，整个传和分片传', size: [980, 330], minW: 640, intro: '文件一共 60 份，两边网速完全一样。==断网时，整个传要从头再来，分片只丢掉正在传的几片==。',
    stats: [{ key: 'a', label: '整个传，传到了', tone: 'orange' }, { key: 'b', label: '分片传，传到了', tone: 'green' }, { key: 'wa', label: '整个传白费的流量', tone: 'red' }, { key: 'wb', label: '分片白费的流量', tone: 'red' }],
    controls: [{ type: 'range', key: 'c', label: '同时传几片', min: 1, max: 8, value: 4 }, { type: 'range', key: 'g', label: '大约多久断一次', min: 3, max: 21, value: 8, fmt: v => v > 20 ? '不断' : v + ' 秒' }, { type: 'button', label: '现在就断网', tone: 'red', act: (s, v, api) => s.cut(api, 1.6, '断网了。看上面和下面各损失多少。') }, { type: 'button', label: '刷新网页', act: (s, v, api) => s.cut(api, 1.2, '网页刷新了。分片这边先问服务器：==哪几片已经到了？== 然后接着传。整个传只能重新开始。') }],
    init(s, v, api) {
      const d = (s.d = { a: 0, wa: 0, wb: 0, P: Array(60).fill(0), on: [], off: 0, nx: 0, t: 0, da: 0, db: 0, ask: 0 }); s.text(30, 34, '整个传', { size: 15.5, weight: 700, anchor: 'start' }); s.text(30, 128, '切成 60 片', { size: 15.5, weight: 700, anchor: 'start' }); s.panel(30, 50, 920, 38, ''); s.bar = CS.S('rect', { x: 30, y: 50, width: 0, height: 38, rx: 7, style: 'fill:var(--orange-e)' }, s.group(0, 0).el);
      s.n.net = s.chip(870, 26, '网络正常', { tone: 'green', size: 13.5, w: 110 }); s.n.tip = s.text(490, 300, '', { size: 15.5, weight: 650 }); s.R = d.P.map((_, i) => { const x = 30 + (i % 20) * 46, y = 146 + Math.floor(i / 20) * 44, g = s.group(0, 0); CS.S('rect', { x, y, width: 41, height: 36, rx: 5, style: 'fill:var(--panel);stroke:var(--gray-e);stroke-width:1.2' }, g.el); return CS.S('rect', { x, y, width: 0, height: 36, rx: 5, style: 'fill:var(--green-e)' }, g.el); });
      s.cut = (api, sec, msg) => { if (d.off > 0) return; if (d.a < 60) { d.wa += d.a; d.a = 0; } d.on.forEach(i => { d.wb += d.P[i]; d.P[i] = 0; s.R[i].style.fill = 'var(--red-e)'; }); d.on = []; d.off = sec; if (msg) api.log(msg); s.n.net.label('断开了').tone('red'); };
    },
    tick(s, dt, v, api) {
      const d = s.d, SP = 6; d.t += dt; if (d.off > 0) { d.off -= dt; if (d.off <= 0) { s.n.net.label('网络正常').tone('green'); const n = d.P.filter(x => x >= 1).length; s.n.tip.label(n && n < 60 ? '服务器说：已经收到 ' + n + ' 片，还缺 ' + (60 - n) + ' 片' : ''); } }
      else {
        if (d.a < 60) { d.a = Math.min(60, d.a + SP * dt); if (d.a >= 60) d.da = d.t; }
        /* 几片平分带宽；有一片先传完，省下的带宽马上给下一片，这样两边网速才真的一样 */
        for (let cap = SP * dt; cap > 1e-9;) {
          while (d.on.length < v.c) { const i = d.P.findIndex((x, k) => x < 1 && !d.on.includes(k)); if (i < 0) break; d.on.push(i); s.R[i].style.fill = 'var(--yellow-e)'; }
          const n = d.on.length; if (!n) break; const u = Math.min(cap / n, ...d.on.map(i => 1 - d.P[i])); cap -= u * n;
          d.on = d.on.filter(i => { d.P[i] += u; if (d.P[i] < 1 - 1e-9) return true; d.P[i] = 1; s.R[i].style.fill = 'var(--green-e)'; return false; });
        } if (!d.on.length && d.P.every(x => x >= 1) && !d.db) { d.db = d.t; s.n.tip.label('分片这边全部到齐，可以合并了').tone('green'); api.log('分片传用了 **' + d.db.toFixed(0) + ' 秒**，白费 ' + d.wb.toFixed(1) + ' 份流量；整个传' + (d.da ? '也传完了，用了 ' + d.da.toFixed(0) + ' 秒' : '还在第 ' + d.a.toFixed(0) + ' 份，已经白费 ' + d.wa.toFixed(0) + ' 份') + '。'); }
        if (v.g <= 20 && (!d.da || !d.db) && Math.random() < dt / v.g) s.cut(api, 1.1);
      }
      s.bar.setAttribute('width', d.a / 60 * 920); s.bar.style.fill = d.da ? 'var(--green-e)' : 'var(--orange-e)'; d.P.forEach((x, i) => s.R[i].setAttribute('width', x * 41));
      const ok = d.P.reduce((a, b) => a + b, 0); api.stat('a', Math.floor(d.a / 60 * 100) + '%', d.da ? 'green' : 'orange'); api.stat('b', Math.floor(ok / 60 * 100) + '%'); api.stat('wa', d.wa.toFixed(0) + ' 份', d.wa ? 'red' : 'green'); api.stat('wb', d.wb.toFixed(1) + ' 份', d.wb > 0.05 ? 'red' : 'green');
    },
  });

  /* ---------- 分片大小 ---------- */
  CS.demo('case-part', {
    type: 'widget', title: '一片切多大', intro: '上限按 Amazon S3 的规定：最多 10,000 片，每片 5 MB 到 5 GB，最后一片可以更小。同时传 4 片。',
    mount(root, { controls }) {
      const V = {}, F = v => Math.pow(10, 7 + v / 20), P = v => Math.pow(2, v / 2) * 1e6, nice = b => { const u = Math.pow(10, Math.floor(Math.log10(b))); return Math.round(Math.round(b / u * 10) / 10 * u); }, box = el('div.w-row'), grid = el('div.w-grid'), chk = el('div', { style: { display: 'grid', gap: '8px', margin: '16px 0 0' } }), out = el('div.w-out', { style: { marginTop: '14px' } }); let refs;
      const cell = (l, t, tone) => el('div', { class: 'w-cell' + (tone ? ' t-' + tone : '') }, el('span', null, l), el('b', { style: { color: tone ? 'var(--x)' : '' } }, t)), row = (ok, t) => el('div', { class: ok ? 't-green' : 't-red', style: { display: 'flex', gap: '10px', alignItems: 'baseline', fontSize: '15px' } }, el('b', { style: { color: 'var(--x)', minWidth: '3.2em' } }, ok ? '通过' : '不行'), el('span', null, t));
      const draw = () => { const f = nice(F(V.f)), p = nice(P(V.p)), n = Math.ceil(f / p), all = f * 8 / (+V.s * 1e6), c = Math.min(4, n), fly = Math.min(p * c, f), t = fly * 8 / (+V.s * 1e6);
        grid.replaceChildren(cell('一共多少片', n.toLocaleString('en-US') + ' 片', n > 10000 ? 'red' : null), cell('传完整个文件', time(all)), cell('传完一片', time(t), t > 60 ? 'red' : null), cell('断一次网，平均白传', size(fly / 2)));
        const A = [[n <= 10000, n <= 10000 ? '没有超过一万片' : '超过一万片了，==每片至少要 ' + size(Math.ceil(f / 10000 / 1e6) * 1e6) + '=='], [p >= 5e6 || n === 1, p >= 5e6 || n === 1 ? '每片不小于 5 MB' : '除了最后一片，每片不能小于 5 MB'], [t <= 60, t <= 60 ? '一片一分钟内能传完，断了不心疼' : '一片要传 ' + time(t) + '，中间很容易断']];
        chk.replaceChildren(...A.map(([ok, x]) => { const r = row(ok, ''); r.lastChild.innerHTML = CS.inline(x); return r; })); const good = A.every(a => a[0]); out.innerHTML = md(good ? '**这个大小可以用。**' : f / 10000 > +V.s * 1e6 / 8 * 15 ? '**文件太大、网太慢，两个条件没法同时满足**。片数上限是硬规定，' + (n > 10000 ? '先把分片调大到不超过一万片，然后' : '') + '只能接受每片传久一点，并且减少同时传的片数。' : n > 10000 || p < 5e6 ? '把分片调大一点。' : '把分片调小一点。'); };
      controls(box, [{ type: 'range', key: 'f', label: '文件多大', min: 0, max: 114, value: 60, fmt: v => size(nice(F(v))) }, { type: 'range', key: 'p', label: '每片多大', min: 0, max: 20, value: 8, fmt: v => size(nice(P(v))) }, { type: 'seg', key: 's', label: '上行带宽', choices: [['5', '5 Mbps'], ['20', '20 Mbps'], ['200', '200 Mbps']], value: '20' }], V, draw); root.append(box, grid, chk, out); draw();
    },
  });

  /* ---------- 直传 ---------- */
  CS.demo('case-direct', {
    title: '10 GB 从哪条路走', size: [980, 500], minW: 680,
    options: [{ key: 'm', label: '走法', choices: [['px', '经过我们的服务器'], ['up', '直接传到对象存储']], value: 'up' }],
    intro: '粗线是真正的文件内容，细线只是几百字节的小请求。看看我们的服务器要扛多少流量。',
    setup(s) {
      s.q = s.seq([{ id: 'b', x: 110, label: '浏览器', icon: 'browser', tone: 'blue', side: 1 }, { id: 's', x: 380, label: '我们的服务', icon: 'server', tone: 'orange', side: 1 }, { id: 'o', x: 800, label: '对象存储', icon: 'disk', tone: 'green', side: 1 }], { slope: 22, gap: 14, bottom: 444 }); s.st = async (id, str, tone) => { const c = s.q.state(id, str, tone); await s.q.adv(30); return c; };
      s.n.bw = s.box(490, 474, 520, 38, { label: '我们的服务器经手的流量：0', tone: 'gray', size: 15.5 }); s.fat = async (a, b, label) => { const y = s.q.y; await s.q.msg(a, b, label, { tone: 'purple' }); const L = s.q.L; s.line(L[a].x, y, L[b].x, y + 22, { tone: 'purple', lw: 7, layer: 'back' }).dim(0.35); };
    },
    steps: o => o.m === 'px' ? [
      { t: '文件先传给我们', d: '我们的服务器一边收、一边占着连接和缓冲区，==持续一个多小时==。', async run(s) { await s.fat('b', 's', '文件，10 GB'); await s.st('s', '收了 10 GB', 'yellow'); s.n.bw.label('我们的服务器经手的流量：10 GB').tone('yellow'); } },
      { t: '我们再转给对象存储', d: '同样的内容又发了一遍。进 10 GB，出 10 GB。', async run(s) { await s.fat('s', 'o', '文件，10 GB'); await s.st('o', '收到了', 'green'); s.n.bw.label('我们的服务器经手的流量：20 GB').tone('orange'); } },
      { t: '100 个人同时传呢？', d: '每人 20 Mbps，就是 2 Gbps 进、2 Gbps 出。==一台服务器的网卡和连接，全被搬运文件占满了==，正经请求反而进不来。', async run(s) { const c = await s.st('s', '带宽和连接占满', 'red'); if (!s.instant) await c.shake(); s.n.bw.label('100 个人：一共 2000 GB').tone('red'); } },
    ] : [
      { t: '先申请一张通行证', d: '服务器检查：登录了吗？额度够吗？然后签出一个地址，写死==放在哪、多大、几分钟内有效==。', async run(s) { await s.q.msg('b', 's', '想传 10 GB', { tone: 'blue' }); await s.st('s', '检查权限和额度', 'yellow'); await s.q.msg('s', 'b', '给你签名地址', { tone: 'orange' }); } },
      { t: '拿着通行证，直接传过去', d: '对象存储自己核对签名，不需要再来问我们。文件内容==完全不经过我们的服务器==。', async run(s) { await s.fat('b', 'o', '文件，10 GB'); await s.st('o', '签名正确，收下', 'green'); } },
      { t: '传完了，我们自己去核对', d: '浏览器说传完了，不能直接相信。问一下对象存储：在不在？多大？校验值对不对？', async run(s) { await s.q.msg('b', 's', '传完了', { tone: 'blue' }); await s.q.msg('s', 'o', '在不在，多大', { tone: 'orange' }); await s.q.msg('o', 's', '在，10 GB', { tone: 'green', dash: true }); await s.st('s', '处理中', 'yellow'); s.n.bw.label('我们的服务器经手的流量：几 KB').tone('green'); } },
      { t: '如果签名没有写死大小和路径？', d: '有人拿到地址，就能上传几个 TB 的垃圾，或者==覆盖别人的文件==。到了月底，账单会非常吓人。', async run(s) { await s.q.msg('b', 'o', '再传 5 TB 垃圾', { tone: 'red' }); const c = await s.st('o', '照单全收', 'red'); if (!s.instant) await c.shake(); } },
    ],
  });

  /* ---------- 秒传 ---------- */
  CS.demo('case-instant', {
    title: '秒传：指纹对上了，就把文件给他吗', size: [980, 392], minW: 680,
    options: [{ key: 'm', label: '谁来了', choices: [['first', '第一个上传的人'], ['again', '有同样文件的人'], ['steal', '只知道指纹的人'], ['proof', '加上抽查']] }],
    intro: '文件是一部 2 GB 的电影，指纹是 a91f。数据库里记着「指纹对应哪个文件，哪些人拥有它」。',
    setup(s, o) {
      const who = { first: ['小蓝', 'blue'], again: ['小橙', 'orange'], steal: ['小红', 'red'], proof: ['小红', 'red'] }[o.m]; s.q = s.seq([{ id: 'u', x: 130, label: who[0], icon: 'user', tone: who[1], side: 1 }, { id: 's', x: 400, label: '我们的服务', icon: 'server', tone: 'purple', side: 1 }, { id: 'o', x: 830, label: '仓库', icon: 'disk', tone: 'green', side: 1 }], { slope: 22, gap: 14 }); s.st = async (id, str, tone) => { const c = s.q.state(id, str, tone); await s.q.adv(30); return c; };
      if (o.m !== 'first') { s.q.state('o', '已有 a91f', 'green'); s.q.y += 32; s.q.L.o.cur.bar.setAttribute('height', 32); } s.T = who[1]; s.end = async (id, str, tone) => { const c = s.chip(s.q.L[id].x, s.q.y + 12, str, { tone, solid: true, size: 13.5 }); if (!s.instant) await c.pop(); await s.q.adv(30); };
    },
    steps: o => ({
      first: [
        { t: '先算指纹，去问有没有', d: '指纹是用整个文件的内容算出来的，差一个字节就完全不同。', async run(s) { await s.q.msg('u', 's', '有 a91f 吗', { tone: 'blue' }); await s.q.msg('s', 'u', '没有，请上传', { tone: 'purple', dash: true }); } },
        { t: '没有，就老老实实传一遍', d: '传完以后，记下 a91f 对应这个文件，拥有者是小蓝。', async run(s) { await s.q.msg('u', 'o', '上传 2 GB', { tone: 'blue' }); await s.st('o', '保存 a91f', 'green'); await s.st('s', '小蓝拥有 a91f', 'purple'); await s.end('u', '用了 13 分钟', 'gray'); } },
      ],
      again: [
        { t: '小橙有同一部电影', d: '算出来的指纹也是 a91f，因为内容一模一样。', async run(s) { await s.q.msg('u', 's', '有 a91f 吗', { tone: 'orange' }); await s.q.msg('s', 'u', '有，不用传了', { tone: 'purple', dash: true }); } },
        { t: '只加一条记录，就完成了', d: '==一个字节都没有传。== 仓库里还是只有一份，由两个人共同拥有；都删了才真正删除。', async run(s) { await s.st('s', '小橙也拥有 a91f', 'purple'); await s.end('u', '用了 0.2 秒', 'green'); } },
      ],
      steal: [
        { t: '小红从没见过这部电影，只听说了指纹', d: '指纹可能出现在日志、分享链接、种子网站里。她把 a91f 发了过来。', async run(s) { await s.q.msg('u', 's', '有 a91f 吗', { tone: 'red' }); await s.q.msg('s', 'u', '有，不用传了', { tone: 'purple', dash: true }); await s.st('s', '小红也拥有 a91f', 'red'); } },
        { t: '然后她点了下载', d: '服务器认为她是拥有者。==一串几十个字符的指纹，换走了整个文件。== 如果那是别人的合同呢？', async run(s) { await s.q.msg('u', 's', '下载我的 a91f', { tone: 'red' }); await s.q.msg('o', 'u', '电影内容，2 GB', { tone: 'red' }); await s.end('u', '骗到手了', 'red'); } },
      ],
      proof: [
        { t: '指纹对上了，但还要再考一题', d: '服务器随机挑一段位置，再给一个随机数，让对方算一个新的指纹。', async run(s) { await s.q.msg('u', 's', '有 a91f 吗', { tone: 'red' }); await s.q.msg('s', 'u', '第 317 MB 起 1 MB，加上 8F2C', { tone: 'purple' }); } },
        { t: '小红答不出来', d: '她没有文件内容，==只凭原来的指纹算不出新的答案==。每次的位置和随机数都不同，偷看别人的答案也没用。', async run(s) { await s.q.msg('u', 's', '瞎猜一个', { tone: 'red' }); await s.st('s', '不对，请正常上传', 'red'); await s.end('u', '没骗到', 'gray'); } },
        { t: '真正有文件的人，很容易答对', d: '小橙从本地文件里读出那一段，加上随机数一算，马上通过。只比原来多了一次来回。', async run(s) { s.q.divider('换成小橙'); await s.q.msg('u', 's', '正确的答案', { tone: 'orange' }); await s.st('s', '通过，小橙拥有 a91f', 'green'); } },
      ],
    }[o.m]),
  });

  /* ---------- 模拟面试 ---------- */
  CS.quest('case-upload-quest', {
    title: '把上传功能做到不挨骂',
    rounds: [
      { q: '「用户传 10 GB 的视频，传到九成断网，要从头再来，天天有人投诉。」', opts: [
        { t: '切成小片，每片单独传、单独重试；断了先问服务器收到了哪些，只补缺的。', s: 2, big: '最多重传几十 MB', r: '==断点由服务器记着==，刷新网页、换个网络都能接上。' },
        { t: '断网后自动重试，多试几次。', s: 0, big: '每次都从零开始', r: '一个多小时里几乎一定会断，自动重试只是自动地重新开始。' },
        { t: '提示用户先压缩，或者换个好一点的网络。', s: 1, big: '问题推给了用户', r: '压缩在有些场合有用，但视频本来就是压缩过的，再压也小不了多少。' },
      ] },
      { q: '「晚上 100 个人同时上传，我们的服务器带宽全满，连登录都打不开了。」', opts: [
        { t: '签发短时有效的地址，让浏览器直接传到对象存储，我们只管发证和核对。', s: 2, big: '我们的流量降到几 KB', r: '==搬东西的活交给擅长的人==，自己的服务器只处理小请求。' },
        { t: '多加几台服务器专门接收上传。', s: 1, big: '能扛住，带宽付两份', r: '把上传和登录分开是对的，不会再互相影响，但每个文件仍然一进一出，成本翻倍。' },
        { t: '把服务器的请求体上限调大。', s: 0, big: '更满了', r: '这只是允许更大的文件进来，带宽和连接的压力一点也没减少。' },
      ] },
      { q: '「有用户要传 2 TB 的备份，每片固定 5 MB，传到一半报错了。」', opts: [
        { t: '一共要 40 万片，超过了一万片的上限。改成按文件大小计算，2 TB 每片至少 210 MB。', s: 2, big: '9524 片', r: '==先算片数，再定大小==。2 TB ÷ 一万 = 200 MB，留一点余量。' },
        { t: '把失败的那一片多重试几次。', s: 0, big: '永远不会成功', r: '第 10001 片一定会被拒绝，和网络没有关系。' },
        { t: '限制单个文件不能超过 50 GB。', s: 1, big: '简单，但丢了客户', r: '刚好是一万片乘以 5 MB。说得通，不过用户的需求没有解决。' },
      ] },
      { q: '「同一部电影被一万个人上传，怎么省存储？」', opts: [
        { t: '先比指纹，已有就再抽查一段内容，通过了只加一条记录。', s: 2, big: '只存 1 份', r: '==既省了流量，也不会被只知道指纹的人骗走文件==。' },
        { t: '指纹一样就直接算上传成功。', s: 1, big: '省了，但有漏洞', r: '只要知道指纹，就能把别人的文件变成自己的，再下载下来。' },
        { t: '文件名和大小都一样，就当成同一个文件。', s: 0, big: '有人打开了别人的文件', r: '名字和大小一样，内容完全可能不同。' },
      ] },
      { q: '「页面显示上传成功，用户点开却播放不了。」', opts: [
        { t: '分成「已上传」「处理中」「可以播放」几个状态，转码放在后台做，完成了再通知。', s: 2, big: '用户知道在等什么', r: '==上传成功和可以使用是两件事==，把它们分开告诉用户。' },
        { t: '等转码完成，再告诉用户上传成功。', s: 1, big: '进度条卡在 100%', r: '状态是准确的，可是用户盯着不动的页面等了二十分钟，多半已经关掉重来了。' },
        { t: '提示用户换个播放器。', s: 0, big: '根本没转码完', r: '没有找到原因。文件还在排队转码，换什么播放器都一样。' },
      ] },
    ],
    end: '切成片，直接传，断了只补缺的；传完再核对，处理完才可用。',
  });
})();
