/* app.js —— 路由、首页线路图、章节页、复习 / 拷打 / 速查、搜索 */
(() => {
  'use strict';
  const CS = window.CS;
  const { el, esc, md, inline, store, srs } = CS;
  const app = document.getElementById('app');
  const $ = (s, r = document) => r.querySelector(s);
  const LV = { 3: '高频', 2: '常考', 1: '深挖' };
  const NAME = '底层线路图';

  const lineOf = id => CS.lines.find(l => l.id === id);
  /* 按 lines.js 里线路的先后排，新题和「上车」按钮都从第一条线开始 */
  CS.chapters.sort((a, b) => CS.lines.indexOf(lineOf(a.line)) - CS.lines.indexOf(lineOf(b.line)) || a.no - b.no);
  const inLine = id => CS.chapters.filter(c => c.line === id);
  const isDone = id => !!store.get('done', {})[id];
  const setDone = (id, v) => { const d = store.get('done', {}); if (v) d[id] = Date.now(); else delete d[id]; store.set('done', d); };

  /* ==================== 顶栏 ==================== */
  const IC = {
    find: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round"><circle cx="10.500" cy="10.500" r="6.500"/><path d="M15.500 15.500 21 21"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4.200"/><path d="M12 2.500v2.500M12 19v2.500M2.500 12H5M19 12h2.500M5.300 5.300 7 7M17 17l1.700 1.700M5.300 18.700 7 17M17 7l1.700-1.700"/></svg>',
    menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    logo: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M2 9h8l8 10h8" fill="none" stroke="var(--N)" stroke-width="5"/><path d="M2 19h8l8-10h8" fill="none" stroke="var(--B)" stroke-width="5"/><circle cx="14" cy="14" r="4.600" fill="var(--bg)" stroke="var(--ink)" stroke-width="2.600"/></svg>',
  };
  const NAV = [['', '', '线路', '图'], ['drill', '随机', '拷打', ''], ['review', '今日', '复习', ''], ['sheet', '', '速查', '表']]; /* 前缀和后缀在手机上隐藏 */
  const nav = el('nav', { 'aria-label': '主导航' });
  const themeB = el('button.ib', { type: 'button', 'aria-label': '切换深浅色', title: '切换深浅色', onclick: () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; store.set('theme', t); paintTheme(); } });
  const paintTheme = () => { themeB.innerHTML = document.documentElement.dataset.theme === 'dark' ? IC.sun : IC.moon; };
  paintTheme();
  new MutationObserver(paintTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); /* 嵌在别的页面里时，主题可能由外面切换 */
  const burger = el('button.ib.burger', { type: 'button', 'aria-label': '打开站点列表', html: IC.menu, onclick: () => menu(true) });
  $('header.top').append(burger, el('a.brand', { href: '#', html: IC.logo + '<span>' + NAME + '</span>' }), nav, el('div.sp'),
    el('button.find', { type: 'button', 'aria-label': '搜索', onclick: openSearch, html: IC.find + '<span>搜索</span><kbd>/</kbd>' }), themeB);

  function menu(on) {
    document.body.classList.toggle('menu', on);
    const s = $('.scrim'); if (s) s.remove();
    if (on) document.body.append(el('div.scrim', { onclick: () => menu(false) }));
  }
  function paintNav(cur) {
    const due = srs.due().length;
    nav.textContent = '';
    NAV.forEach(([h, a, t, b]) => nav.append(el('a', { href: '#' + h, 'aria-label': a + t + b, 'aria-current': cur === h ? 'page' : null }, a ? el('span.xs', a) : null, t, b ? el('span.xs', b) : null, h === 'review' && due ? el('span.due', String(due)) : null)));
  }

  /* ==================== 首页 ==================== */
  function mapSvg() {
    const M = CS.map, P = { t: [0, -20, 'middle'], b: [0, 30, 'middle'], r: [19, 5, 'start'], l: [-19, 5, 'end'], tr: [16, -14, 'start'], bl: [-13, 26, 'end'], tl: [-16, -14, 'end'], br: [13, 26, 'start'] };
    const run = CS.lines.filter(l => !l.plan).map(l => l.id), soon = CS.lines.filter(l => l.plan).map(l => l.id);
    let s = '<svg viewBox="0 ' + (M.y || 0) + ' ' + M.w + ' ' + M.h + '" role="group" aria-label="知识线路图，点站名进入章节"><defs>';
    for (const k in M.d) s += '<path id="mp' + k + '" d="' + M.d[k] + '"/>';
    s += '</defs>';
    soon.forEach(k => { s += '<use href="#mp' + k + '" fill="none" stroke="var(--' + k + ')" stroke-width="7" stroke-dasharray="3 9" stroke-linecap="round" stroke-linejoin="round" opacity=".6"/>'; });
    run.slice().reverse().forEach(k => { s += '<use href="#mp' + k + '" fill="none" stroke="var(--' + k + ')" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>'; });
    if (!CS.reduced()) run.forEach((k, i) => {
      s += '<g><rect x="-22" y="-7" width="44" height="14" rx="5" fill="var(--panel)" stroke="var(--ink)" stroke-width="2"/><path d="M-14 0h.01M-5 0h.01M4 0h.01M13 0h.01" stroke="var(--' + k + ')" stroke-width="6" stroke-linecap="round"/><animateMotion dur="' + (52 + i * 9) + 's" repeatCount="indefinite" rotate="auto" keyPoints="0;1;1;0;0" keyTimes="0;.480;.500;.980;1" calcMode="linear"><mpath href="#mp' + k + '"/></animateMotion></g>';
    });
    for (const k in M.plan) M.plan[k].forEach(([x, y, p, t]) => {
      const q = P[p];
      s += '<g class="plan"><circle cx="' + x + '" cy="' + y + '" r="6.500" fill="var(--stage)" stroke="var(--' + k + ')" stroke-width="3"/><text x="' + (x + q[0]) + '" y="' + (y + q[1]) + '" font-size="13.500" text-anchor="' + q[2] + '">' + t + '</text></g>';
    });
    CS.chapters.forEach(c => {
      const pos = (M.st[c.line] || [])[c.no - 1];
      if (!pos) return;
      const [x, y, p] = pos, q = P[p], big = M.xfer.includes(c.line + c.no), d = isDone(c.id);
      s += '<g class="stn" data-go="' + c.id + '" tabindex="0" role="link" aria-label="' + c.code + ' ' + esc(c.name) + (d ? '（已掌握）' : '') + '"><circle cx="' + x + '" cy="' + y + '" r="22" fill="transparent"/>' +
        '<circle cx="' + x + '" cy="' + y + '" r="' + (big ? 12.5 : 9.5) + '" fill="' + (d ? 'var(--exit)' : 'var(--panel)') + '" stroke="var(--ink)" stroke-width="' + (big ? 4 : 3.2) + '"/>' +
        (big ? '<circle cx="' + x + '" cy="' + y + '" r="4.500" fill="var(--ink)"/>' : '') +
        '<text class="l" x="' + (x + q[0]) + '" y="' + (y + q[1]) + '" font-size="15" font-weight="600" text-anchor="' + q[2] + '" paint-order="stroke" stroke="var(--stage)" stroke-width="5" stroke-linejoin="round">' + esc(c.short || c.name) + '</text></g>';
    });
    /* 图例 */
    s += '<g transform="translate(1034 62)">';
    CS.lines.forEach((l, i) => {
      const all = inLine(l.id), n = all.filter(c => isDone(c.id)).length;
      s += '<g transform="translate(0 ' + i * 62 + ')"><rect width="26" height="26" rx="5" fill="var(--' + l.id + ')"/><text x="13" y="19" text-anchor="middle" font-size="16" font-weight="700" style="fill:var(--on);font-family:var(--num)">' + l.id + '</text><text x="38" y="12" font-size="15.500" font-weight="650">' + l.name + '</text><text x="38" y="31" font-size="13" style="fill:var(--ink2)">' + (l.plan ? '规划中' : '掌握 ' + n + ' / ' + all.length + ' 站') + '</text></g>';
    });
    return s + '</g></svg>';
  }

  const stop = c => el('li', el('a' + (isDone(c.id) ? '.done' : ''), { href: '#' + c.id }, el('b', el('i', c.code), c.name), el('span.k', c.demos + ' 个演示'), el('small', c.sum)));
  function home() {
    const last = CS.byId[store.get('last')], first = CS.chapters[0], due = srs.due().length;
    const map = el('div.map', { html: mapSvg() });
    const go = e => { const g = e.target.closest('[data-go]'); if (g) location.hash = g.dataset.go; };
    map.addEventListener('click', go);
    map.addEventListener('keydown', e => { if (e.key === 'Enter') go(e); });
    const demoN = Object.keys(CS.demos).length + Object.keys(CS.fields).length;
    app.append(el('div.home',
      el('section.hero',
        el('div', el('h1', NAME), el('p', '给计算机硕士复习用的线路图。每一站都有能一步步播放的动画、讲得清出处的细节，还有面试官会一路追问下去的问题。现在通车 ' + CS.chapters.length + ' 站、' + demoN + ' 个演示、' + CS.cards().length + ' 组拷打。')),
        el('div.hero-act',
          last ? el('a.btn.go', { href: '#' + last.id }, '继续：' + last.code + ' ' + (last.short || last.name)) : el('a.btn.go', { href: '#' + first.id }, '从 ' + first.code + ' 上车'),
          due ? el('a.btn', { href: '#review' }, '复习 ' + due + ' 张到期卡') : el('a.btn', { href: '#drill' }, '随机拷打'))),
      map,
      el('section.lines', CS.lines.map(l => el('div.' + l.id + (l.plan ? '.planl' : ''),
        el('h2', el('i', l.id), l.name),
        el('p.sum', l.sum),
        el('ol.stops', l.plan ? l.plan.map(p => el('li', el('div.plan', p))) : inLine(l.id).map(stop)))))));
  }

  /* ==================== 章节页 ==================== */
  function rail(cur) {
    const ord = [lineOf(cur.line), ...CS.lines.filter(l => l.id !== cur.line && !l.plan)];
    return el('aside.rail', { 'aria-label': '站点列表' }, ord.map(l => el('div.' + l.id, el('h3', el('b', l.id), l.name), el('ol', inLine(l.id).map(c =>
      el('li', el('a' + (isDone(c.id) ? '.done' : ''), { href: '#' + c.id, 'aria-current': c === cur ? 'page' : null }, el('i', c.code), c.short || c.name)))))));
  }

  function mythBox(list) {
    return el('div', list.map(m => {
      const why = el('p.why', { hidden: true });
      const vs = el('div.vs');
      const answer = (v, b) => {
        [...vs.children].forEach(x => { x.className = ''; });
        const right = v === m.v;
        b.className = right ? 'r' : 'x';
        why.hidden = false;
        why.innerHTML = '<b class="' + (right ? 'r' : 'x') + '">' + (right ? '判断正确。' : '再想想。') + '</b>这句话是<b>' + (m.v ? '对的' : '错的') + '</b>。' + inline(m.w);
      };
      const bT = el('button', { type: 'button', onclick: () => answer(true, bT) }, '对'), bF = el('button', { type: 'button', onclick: () => answer(false, bF) }, '错');
      vs.append(bT, bF);
      return el('div.myth', el('p', { html: inline(m.s) }), vs, why);
    }));
  }

  /** 一条拷打：主问题 → 参考答案 → 逐个追问 → 自评 */
  function qaCard(card, o = {}) {
    const { q, ch } = card, box = el('div.qa.' + ch.line + (o.big ? '.big' : ''), { 'data-q': card.id });
    const ans = el('div'), rate = el('div.rate', { hidden: true });
    const lv = q.lv || 2;
    box.append(el('div.qa-q', el('span.lv' + (lv === 3 ? '.hot' : ''), LV[lv]), el('span', { html: inline(q.q) })), ans, rate);
    const paint = () => {
      const c = srs.get(card.id);
      rate.textContent = '';
      rate.append(el('span', '这条答得怎么样？'));
      [['不会', 0], ['模糊', 1], ['会了', 2]].forEach(([t, r]) => rate.append(el('button', { type: 'button', 'aria-pressed': String(!!c && c.r === r), onclick: () => { srs.rate(card.id, r); paint(); paintNav(location.hash.slice(1)); if (o.onRate) o.onRate(r); } }, t)));
      if (c) { const d = Math.max(0, c.due - Date.now()); rate.append(el('span', '下次复习：' + (d < 36e5 ? '10 分钟内' : Math.ceil(d / 864e5) + ' 天后'))); }
      if (o.extra) rate.append(o.extra());
    };
    const first = el('button.reveal', { type: 'button', onclick: () => {
      first.remove();
      ans.append(el('div.ans', { html: md(q.a, { toc: [] }) }));
      if (o.onReveal) o.onReveal();
      const fs = q.f || [];
      if (fs.length) {
        const ul = el('ul.fu'); ans.append(ul);
        const add = i => {
          if (i >= fs.length) { rate.hidden = false; paint(); return; }
          const li = el('li', el('div.fq', { html: '<span>追问</span>' + inline(fs[i].q) }));
          const b = el('button.reveal', { type: 'button', onclick: () => { b.remove(); li.classList.add('open'); li.append(el('div.ans', { html: md(fs[i].a, { toc: [] }) })); add(i + 1); } }, '看参考');
          li.append(b); ul.append(li);
        };
        add(0);
      } else { rate.hidden = false; paint(); }
    } }, '先自己说一遍，再看参考');
    ans.append(first);
    return box;
  }

  let spy;
  function chapter(ch) {
    store.set('last', ch.id);
    const sib = inLine(ch.line), i = sib.indexOf(ch), prev = sib[i - 1], next = sib[i + 1], ctx = { toc: [] };
    const prose = el('div.prose', { html: md(ch.body, ctx) });
    const art = el('article',
      el('header.sign',
        el('div.sign-a', el('div.rndl', ch.code), el('div', el('h1', ch.name.match(/[^：，、]+[：，、]?/g).map(x => el('span', x))), el('p.en', ch.en))),
        el('div.sign-b', prev ? el('a', { href: '#' + prev.id }, '‹ ' + (prev.short || prev.name)) : el('span', ''), el('span', '本站'), next ? el('a', { href: '#' + next.id }, (next.short || next.name) + ' ›') : el('span', ''))),
      ch.ask ? el('section.ask', el('span.tag', '题面'), el('p', { html: inline(ch.ask) })) : null,
      el('p.lead', { html: inline(ch.lead) }),
      el('div.meta', el('span', el('b', String(ch.demos)), '个演示'), el('span', el('b', String((ch.qa || []).reduce((n, q) => n + 1 + (q.f || []).length, 0))), '个追问点'), el('span', '约 ', el('b', String(Math.max(5, Math.round(ch.body.length / 420)))), '分钟读完'), el('span', '面试出现率：' + ['', '低', '中', '高'][ch.freq || 2])),
      ch.uses ? el('nav.xfer', { 'aria-label': '用到的站' }, el('b', '换乘'), ch.uses.map(id => CS.byId[id]).filter(Boolean).map(c => el('a.' + c.line, { href: '#' + c.id }, el('i', c.code), c.short || c.name))) : null,
      el('section.tldr', el('h2', '一分钟速记'), el('ul', ch.tldr.map(t => el('li', { html: inline(t) })))),
      prose);
    if ((ch.myths || []).length) art.append(el('h2.block-h#s-myth', '辨真假'), el('p.block-p', '流传很广、但细究会翻车的说法。先判断，再看解释。'), mythBox(ch.myths));
    if ((ch.qa || []).length) art.append(el('h2.block-h#s-qa', '面试拷打'), el('p.block-p', '先自己开口说一遍，再点开。每条后面都有追问；自评之后会进入间隔复习。'), el('div', CS.cards().filter(c => c.ch === ch).map(c => qaCard(c))));
    const used = CS.chapters.filter(c => (c.uses || []).includes(ch.id));
    if (used.length) art.append(el('h2.block-h#s-case', '会用到这一站的场景题'), el('p.block-p', '同样的知识，换成面试官的问法。'), el('ol.stops', { class: 'stops ' + used[0].line }, used.map(c => stop(c))));
    const bar = el('div.done-bar');
    const paintBar = () => {
      const d = isDone(ch.id); bar.textContent = '';
      bar.append(el('span', d ? '这一站已经掌握，线路图上会点亮。' : '动画看懂、追问能答，就把这一站点亮。'),
        el('div.hero-act', el('button.btn' + (d ? '.alt' : ''), { type: 'button', onclick: () => { setDone(ch.id, !d); paintBar(); const a = document.querySelector('.rail a[aria-current]'); if (a) a.classList.toggle('done', !d); } }, d ? '取消标记' : '标记为掌握'), next ? el('a.btn.go', { href: '#' + next.id }, '下一站：' + (next.short || next.name)) : null));
    };
    paintBar(); art.append(bar);
    if (ch.refs) art.append(el('section.refs', el('h2', '出处与延伸阅读'), el('ul', ch.refs.map(r => el('li', r[1] ? el('a', { href: r[1], target: '_blank', rel: 'noopener' }, r[0]) : r[0])))));

    const items = [...ctx.toc]; if (ch.myths) items.push({ x: '?', id: 's-myth', t: '辨真假' }); if (ch.qa) items.push({ x: '!', id: 's-qa', t: '面试拷打' }); if (used.length) items.push({ x: '+', id: 's-case', t: '相关场景题' });
    const toc = el('nav.toc', { 'aria-label': '本站出口' }, el('p', '本站出口'), items.map(t => el('button', { type: 'button', 'data-to': t.id, onclick: () => scrollToId(t.id) }, el('i', t.x), el('span', t.t))));
    app.append(el('div.page.' + ch.line, rail(ch), art, toc));
    CS.mountAll(art);
    const cur = $('.rail a[aria-current]'), rl = $('.rail');
    if (cur && rl) rl.scrollTop = Math.max(0, cur.offsetTop - 200);

    if (spy) spy.disconnect();
    const seen = new Map();
    spy = new IntersectionObserver(es => {
      es.forEach(e => seen.set(e.target.id, e.boundingClientRect.top));
      let on = items[0] && items[0].id;
      items.forEach(t => { const n = document.getElementById(t.id); if (n && n.getBoundingClientRect().top < 160) on = t.id; });
      toc.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.to === on));
    }, { rootMargin: '-80px 0px -70% 0px', threshold: [0, 1] });
    items.forEach(t => { const n = document.getElementById(t.id); if (n) spy.observe(n); });
  }
  function scrollToId(id) { const n = document.getElementById(id); if (n) n.scrollIntoView({ behavior: CS.reduced() ? 'auto' : 'smooth', block: 'start' }); }

  /* ==================== 复习与拷打 ==================== */
  let filt = { line: '', ch: '', hot: false };
  function filterBar(on) {
    const box = el('div.filters');
    const add = (t, act, fn) => box.append(el('button', { type: 'button', 'aria-pressed': String(act), onclick: () => { fn(); on(); } }, t));
    add('全部', !filt.line, () => { filt.line = ''; });
    CS.lines.filter(l => !l.plan).forEach(l => add(l.name, filt.line === l.id, () => { filt.line = l.id; }));
    add('只看高频', filt.hot, () => { filt.hot = !filt.hot; });
    return box;
  }
  const pool = () => CS.cards().filter(c => (!filt.line || c.ch.line === filt.line) && (!filt.hot || (c.q.lv || 2) === 3));
  const head = (c, right) => el('div.card-top.' + c.ch.line, el('span.roundel', c.ch.code), el('a', { href: '#' + c.ch.id }, c.ch.name), right);

  function review() {
    const wrap = el('div.solo'); app.append(wrap);
    const draw = () => {
      wrap.textContent = '';
      const all = pool(), rec = srs.all(), now = Date.now();
      const due = all.filter(c => rec[c.id] && rec[c.id].due <= now), fresh = all.filter(c => !rec[c.id]), ok = all.filter(c => rec[c.id] && rec[c.id].lv >= 4);
      wrap.append(el('h1', '今日复习'), el('p', '答过的题按 1、3、7、15、30、60 天的间隔回来找你；答「不会」的 10 分钟后就回来。记录只存在当前这个浏览器里，换设备不会同步。'),
        el('div.nums', [['到期', due.length], ['没见过', fresh.length], ['学习中', all.length - fresh.length - ok.length], ['已牢固', ok.length]].map(([t, n]) => el('div', el('b', String(n)), el('span', t)))),
        filterBar(draw));
      const queue = [...due.sort((a, b) => rec[a.id].due - rec[b.id].due), ...fresh.slice(0, Math.max(0, 12 - due.length))];
      if (!queue.length) { wrap.append(el('div.empty', el('p', '这个范围里没有要复习的了。'), el('a.btn', { href: '#drill' }, '去随机拷打'))); return; }
      let k = 0;
      const slot = el('div'), prog = el('i'); wrap.append(el('div.pbar', prog), slot);
      const step = () => {
        slot.textContent = ''; prog.style.width = (k / queue.length) * 100 + '%';
        if (k >= queue.length) { slot.append(el('div.empty', el('p', '这一轮 ' + queue.length + ' 题过完了。'), el('button.btn', { type: 'button', onclick: draw }, '再来一轮'))); return; }
        const c = queue[k];
        slot.append(head(c, el('span', { style: { marginLeft: 'auto' } }, k + 1 + ' / ' + queue.length + (rec[c.id] ? '' : ' · 新题'))), qaCard(c, { big: true, onRate: () => { k++; setTimeout(step, 260); } }));
      };
      step();
    };
    draw();
  }

  let timer;
  function drill() {
    const wrap = el('div.solo'); app.append(wrap);
    let last = null;
    const draw = () => {
      clearInterval(timer); wrap.textContent = '';
      wrap.append(el('h1', '随机拷打'), el('p', '随机抽一条，90 秒内开口讲完，场景题给 3 分钟。讲不下去就是没真懂，点开看参考，再接着扛追问。'), filterBar(draw));
      const list = pool().filter(c => c !== last || pool().length < 2);
      if (!list.length) { wrap.append(el('div.empty', '这个范围里还没有题。')); return; }
      const rec = srs.all();
      /* 越不熟的越容易被抽到 */
      const w = list.map(c => 1 / (1 + (rec[c.id] ? rec[c.id].lv : 0)));
      let r = Math.random() * w.reduce((a, b) => a + b, 0), idx = 0;
      while (idx < list.length - 1 && (r -= w[idx]) > 0) idx++;
      const c = (last = list[idx]);
      let left = c.ch.ask ? 180 : 90; const clock = el('span.clock', c.ch.ask ? '3:00' : '1:30'), skip = el('button.btn.alt', { type: 'button', onclick: draw }, '换一题');
      wrap.append(head(c, clock), qaCard(c, { big: true, onReveal: () => clearInterval(timer), extra: () => { skip.hidden = true; return el('button.nx', { type: 'button', onclick: draw }, '下一题'); } }), skip);
      timer = setInterval(() => { left--; clock.textContent = (left < 0 ? '超时 ' : '') + Math.floor(Math.abs(left) / 60) + ':' + String(Math.abs(left) % 60).padStart(2, '0'); clock.classList.toggle('over', left < 0); if (!document.contains(clock)) clearInterval(timer); }, 1000);
    };
    draw();
  }

  function sheet() {
    app.append(el('div.solo.wide', el('h1', '速查表'), el('p', '所有章节的「一分钟速记」合在一页。面试前十分钟从头扫一遍，哪条讲不出来就点站名回去看动画。'),
      CS.lines.filter(l => !l.plan).map(l => el('div.' + l.id, { style: { marginBottom: '40px' } }, el('h2', { style: { fontSize: '24px', margin: '0 0 16px' } }, l.name), el('div.sheet', inLine(l.id).map(c => el('section', el('h3', el('i', c.code), el('a', { href: '#' + c.id }, c.name)), el('ul', c.tldr.map(t => el('li', { html: inline(t) }))))))))));
  }

  /* ==================== 搜索 ==================== */
  let index;
  function build() {
    index = [];
    const strip = s => String(s).replace(/[{}*]|==/g, '');
    CS.chapters.forEach(c => {
      index.push({ c, t: c.name, k: '章节', s: c.name + ' ' + c.en + ' ' + (c.kw || '') + ' ' + c.sum, w: 5 });
      let x = 64;
      c.body.split('\n').forEach(l => {
        const m = l.match(/^(#{2,3})\s+(.*)$/); if (!m) return;
        if (m[1].length === 2) x++;
        index.push({ c, t: strip(m[2]), k: String.fromCharCode(x) + ' 出口', s: strip(m[2]), to: 's-' + String.fromCharCode(x).toLowerCase(), w: m[1].length === 2 ? 3 : 2 });
      });
      (c.body.match(/^@demo\s+(\S+)/gm) || []).forEach(d => { const q = CS.demos[d.split(/\s+/)[1]]; if (q) index.push({ c, t: q.title, k: '演示', s: q.title, demo: q.id, w: 3 }); });
      (c.qa || []).forEach(q => { index.push({ c, t: strip(q.q), k: '拷打', s: strip(q.q + ' ' + (q.f || []).map(f => f.q).join(' ')), qa: CS.cards().find(z => z.q === q).id, w: 1 }); });
    });
  }
  function openSearch() {
    if (!index) build();
    if ($('.pal')) return;
    let hits = [], on = 0;
    const inp = el('input', { type: 'search', placeholder: '搜概念、演示、面试题，例如 TIME_WAIT', 'aria-label': '搜索' }), ul = el('ul'), pal = el('div.pal', { role: 'dialog', 'aria-label': '搜索', onclick: e => { if (e.target === pal) close(); } }, el('div', inp, ul));
    const close = () => { pal.remove(); document.removeEventListener('keydown', key, true); };
    const pickHit = h => { close(); pending = h; if (location.hash === '#' + h.c.id) land(); else location.hash = h.c.id; };
    const draw = () => {
      const ws = inp.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      hits = !ws.length ? index.filter(h => h.k === '章节') : index.map(h => { const s = h.s.toLowerCase(), t = h.t.toLowerCase(); return ws.every(w => s.includes(w)) ? [h, h.w + (ws.every(w => t.includes(w)) ? 4 : 0) + (t.startsWith(ws[0]) ? 2 : 0)] : null; }).filter(Boolean).sort((a, b) => b[1] - a[1]).map(a => a[0]).slice(0, 40);
      on = 0; ul.textContent = '';
      if (!hits.length) ul.append(el('li.none', '没有找到。换个更短的词试试。'));
      hits.forEach((h, i) => ul.append(el('li.' + h.c.line + (i === 0 ? '.on' : ''), el('button', { type: 'button', onclick: () => pickHit(h) }, el('i', h.c.code), el('span', h.t), el('small', h.k)))));
    };
    const key = e => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); on = CS.clamp(on + (e.key === 'ArrowDown' ? 1 : -1), 0, hits.length - 1); [...ul.children].forEach((l, i) => l.classList.toggle('on', i === on)); if (ul.children[on]) ul.children[on].scrollIntoView({ block: 'nearest' }); }
      else if (e.key === 'Enter' && hits[on] && !e.isComposing) { e.preventDefault(); pickHit(hits[on]); }
    };
    inp.addEventListener('input', draw);
    document.addEventListener('keydown', key, true);
    document.body.append(pal); draw(); inp.focus();
  }
  let pending = null;
  function land() {
    const h = pending; pending = null; if (!h) return;
    const n = h.to ? document.getElementById(h.to) : h.demo ? $('[data-demo="' + h.demo + '"]') : h.qa ? $('[data-q="' + h.qa + '"]') : null;
    if (n) requestAnimationFrame(() => n.scrollIntoView({ block: h.demo || h.qa ? 'center' : 'start' }));
  }

  /* ==================== 路由 ==================== */
  CS.chapters.forEach(c => { c.demos = (c.body.match(/^@(demo|fields)\s/gm) || []).length; });
  const PAGES = { drill: [drill, '随机拷打'], review: [review, '今日复习'], sheet: [sheet, '速查表'] };
  function route() {
    const h = decodeURIComponent(location.hash.slice(1)), ch = CS.byId[h], pg = PAGES[h];
    CS.unmountAll(); clearInterval(timer); if (spy) spy.disconnect(); menu(false);
    app.textContent = ''; app.className = ch ? ch.line : '';
    document.title = (ch ? ch.name + ' · ' : pg ? pg[1] + ' · ' : '') + NAME;
    paintNav(ch ? null : pg ? h : '');
    burger.hidden = !ch;
    if (ch) chapter(ch); else if (pg) pg[0](); else home();
    window.scrollTo(0, 0);
    if (pending) land();
  }
  addEventListener('hashchange', route);
  addEventListener('keydown', e => {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.isComposing) return;
    if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) { e.preventDefault(); openSearch(); }
  });
  route();
})();
