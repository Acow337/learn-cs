/* demo.js —— 四种演示容器
 *   steps  : 分步动画（播放 / 暂停 / 前进 / 后退 / 跳站 / 变速）
 *   sim    : 实时仿真（滑块、开关、按钮 + 统计数字）
 *   widget : 普通 HTML 交互（计算器、浏览器之类）
 *   fields : 协议头部位图，点字段看解释 */
(() => {
  'use strict';
  const CS = window.CS;
  const { el, Scene, inline, clamp } = CS;
  const live = new Set();

  const I = {
    play: '<svg viewBox="0 0 24 24"><path d="M7 4.500v15l13-7.500z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M6 4.500h4v15H6zM14 4.500h4v15h-4z" fill="currentColor"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M5 5v14l10-7zM17 5h2.500v14H17z" fill="currentColor"/></svg>',
    prev: '<svg viewBox="0 0 24 24"><path d="M19 5v14L9 12zM4.500 5H7v14H4.500z" fill="currentColor"/></svg>',
    again: '<svg viewBox="0 0 24 24"><path d="M5 12a7 7 0 1 0 2.300-5.200M5 4v4.500h4.500" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    full: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };
  const btn = (icon, label, fn, cls) => el('button.ib' + (cls || ''), { type: 'button', 'aria-label': label, title: label, html: I[icon], onclick: fn });

  function segCtl(label, choices, val, on) {
    const box = el('div.seg', { role: 'group', 'aria-label': label });
    const paint = v => [...box.children].forEach(b => b.setAttribute('aria-pressed', String(b._v === v)));
    choices.forEach(([v, t]) => {
      const b = el('button', { type: 'button', onclick: () => { paint(v); on(v); } }, t);
      b._v = v; box.append(b);
    });
    paint(val);
    box.paint = paint;
    return box;
  }

  function frame(def, kind) {
    const f = el('figure.demo.' + kind, { tabindex: '0', 'aria-label': kind === 'steps' ? '分步动画：' + def.title : '交互演示：' + def.title });
    const opts = el('div.d-opts');
    const full = btn('full', '放大 / 还原', () => { f.classList.toggle('full'); document.body.classList.toggle('noscroll', f.classList.contains('full')); CS.store.set('usedFull', 1); f.focus({ preventScroll: true }); });
    const head = el('div.d-head', el('div.d-title', el('span.tag', { 'data-k': kind }, def.tag || { steps: '动画', sim: '仿真', widget: '动手', fields: '头部' }[kind]), el('b', def.title)), opts, full);
    f.append(head);
    f.addEventListener('keydown', e => { if (e.key === 'Escape' && f.classList.contains('full')) full.click(); });
    return { f, opts };
  }
  function stage(def, size) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', def.title);
    const wrap = el('div.d-stage', el('div.d-svg'));
    wrap.firstChild.append(svg);
    if (def.minW) wrap.style.setProperty('--minw', def.minW + 'px');
    return { wrap, sc: new Scene(svg, size[0], size[1]) };
  }
  const sizeOf = (d, o) => (typeof d.size === 'function' ? d.size(o) : d.size || [920, 440]);

  /* ==================== 分步动画 ==================== */
  class Player {
    constructor(host, def) {
      this.def = def; this.gen = 0; this.loopId = 0; this.i = -1; this.done = -1; this.state = 'idle';
      this.opt = {};
      (def.options || []).forEach(o => (this.opt[o.key] = o.value === undefined ? o.choices[0][0] : o.value));
      const { f, opts } = frame(def, 'steps');
      this.f = f;
      (def.options || []).forEach(o => opts.append(segCtl(o.label || o.key, o.choices, this.opt[o.key], v => { this.opt[o.key] = v; this.load(); })));
      const st = stage(def, sizeOf(def, this.opt));
      this.sc = st.sc;
      this.big = el('button.d-big', { type: 'button', 'aria-label': '播放动画', html: I.play, onclick: () => this.toggle() });
      st.wrap.append(this.big);
      this.sc.cam = st.wrap;
      st.wrap.addEventListener('pointerdown', () => { this.sc.hold = performance.now() + 4000; }, { passive: true });
      this.cap = el('div.d-cap', { 'aria-live': 'polite' });
      this.bPlay = btn('play', '播放 / 暂停（空格）', () => this.toggle(), '.main');
      this.line = el('ol.d-line');
      this.spd = el('button.d-spd', { type: 'button', title: '播放速度', onclick: () => this.nextSpeed() }, '1×');
      f.append(st.wrap, this.cap, el('div.d-ctl', btn('prev', '上一步（←）', () => this.go(this.i - 1)), this.bPlay, btn('next', '下一步（→）', () => this.go(this.i + 1)), this.line, this.spd));
      f.addEventListener('keydown', e => {
        if (e.target.closest('input,select,textarea')) return;
        if (e.key === 'ArrowRight') { e.preventDefault(); this.go(this.i + 1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); this.go(this.i - 1); }
        else if (e.key === ' ' && !e.target.closest('button')) { e.preventDefault(); this.toggle(); }
      });
      this.setSpeed(CS.store.get('speed', 1));
      this.load();
      host.append(f);
    }
    load() {
      const d = this.def;
      this.steps = typeof d.steps === 'function' ? d.steps(this.opt) : d.steps;
      this.sc.size(...sizeOf(d, this.opt));
      this.line.textContent = '';
      this.steps.forEach((s, i) => this.line.append(el('li', el('button', { type: 'button', title: (i + 1) + '. ' + s.t, 'aria-label': '第 ' + (i + 1) + ' 步：' + s.t, onclick: () => this.go(i) }))));
      this.loopId++; this.state = 'idle'; this.i = -1; this.done = -1;
      this.sc.pause(false);
      this.show(-1, false);
      this.ui();
    }
    ui() {
      const n = this.steps.length, end = this.i >= n - 1 && this.state === 'idle';
      this.bPlay.innerHTML = this.state === 'playing' ? I.pause : end ? I.again : I.play;
      this.big.hidden = !(this.i < 0 && this.state === 'idle');
      [...this.line.children].forEach((li, i) => { li.className = i < this.i ? 'past' : i === this.i ? 'cur' : ''; });
      this.f.dataset.at = this.i;
    }
    caption() {
      const s = this.steps[this.i];
      this.cap.textContent = '';
      if (!s) { this.cap.append(el('p.intro', { html: inline(this.def.intro || '点播放，或用左右方向键一步一步走。') + (innerWidth <= 720 && !CS.store.get('usedFull') ? '手机上点右上角的放大，可以横屏看全图。' : '') })); return; }
      this.cap.append(
        el('div.d-cap-t', el('span.num', this.i + 1 + '/' + this.steps.length), el('b', { html: inline(s.t) })),
        el('p', { html: inline(s.d || '') }));
    }
    async show(i, animate = true) {
      const g = ++this.gen, sc = this.sc, d = this.def;
      const cont = this.done === i - 1 && i > 0 && this.i === i - 1;
      this.i = i;
      this.ui(); this.caption();
      if (!cont) {
        sc.reset(); sc.instant = true;
        if (d.setup) await d.setup(sc, this.opt);
        for (let k = 0; k < i; k++) if (this.steps[k].run) await this.steps[k].run(sc, this.opt);
        if (g !== this.gen) return false;
      }
      sc.instant = !animate || CS.reduced();
      this.done = i - 0.5;
      if (i >= 0 && this.steps[i].run) await this.steps[i].run(sc, this.opt);
      if (g !== this.gen) return false;
      sc.instant = false;
      this.done = i;
      return true;
    }
    go(i) {
      i = clamp(i, -1, this.steps.length - 1);
      this.loopId++; this.state = 'idle'; this.sc.pause(false);
      this.show(i, true);
      this.ui();
    }
    toggle() {
      if (this.state === 'playing') { this.state = 'paused'; this.sc.pause(true); }
      else if (this.state === 'paused') { this.state = 'playing'; this.sc.pause(false); }
      else { this.state = 'playing'; this.loop(this.i >= this.steps.length - 1 ? 0 : this.i + 1); }
      this.ui();
    }
    async loop(from) {
      const id = ++this.loopId;
      for (let i = from; i < this.steps.length; i++) {
        const t0 = performance.now();
        if (!(await this.show(i, true)) || id !== this.loopId) return;
        const s = this.steps[i], used = (performance.now() - t0) * this.sc.speed;
        const need = 900 + ((s.t + (s.d || '')).length) * 85;
        await this.sc.wait(Math.max(700, need - used));
        if (id !== this.loopId) return;
      }
      this.state = 'idle';
      this.ui();
    }
    setSpeed(v) { this.sc.speed = v; this.spd.textContent = v + '×'; }
    nextSpeed() { const a = [0.5, 1, 1.5, 2]; const v = a[(a.indexOf(this.sc.speed) + 1) % a.length]; this.setSpeed(v); CS.store.set('speed', v); }
    destroy() { this.gen++; this.loopId++; this.sc.destroy(); }
  }

  /* ==================== 实时仿真 ==================== */
  function controls(host, list, v, on) {
    const refs = {};
    list.forEach(c => {
      if (c.type === 'range') {
        const out = el('output', (c.fmt || String)(c.value));
        const inp = el('input', { type: 'range', min: c.min, max: c.max, step: c.step || 1, value: c.value, 'aria-label': c.label });
        v[c.key] = c.value;
        inp.addEventListener('input', () => { v[c.key] = +inp.value; out.textContent = (c.fmt || String)(+inp.value); on(c, +inp.value); });
        refs[c.key] = { set(x) { inp.value = x; v[c.key] = x; out.textContent = (c.fmt || String)(x); } };
        host.append(el('label.c-range', el('span', c.label), inp, out));
      } else if (c.type === 'seg') {
        v[c.key] = c.value === undefined ? c.choices[0][0] : c.value;
        const s = segCtl(c.label || c.key, c.choices, v[c.key], x => { v[c.key] = x; on(c, x); });
        refs[c.key] = { set(x) { v[c.key] = x; s.paint(x); } };
        host.append(el('div.c-seg', c.label ? el('span', c.label) : null, s));
      } else if (c.type === 'toggle') {
        v[c.key] = !!c.value;
        const inp = el('input', { type: 'checkbox', checked: !!c.value });
        inp.addEventListener('change', () => { v[c.key] = inp.checked; on(c, inp.checked); });
        refs[c.key] = { set(x) { inp.checked = x; v[c.key] = x; } };
        host.append(el('label.c-tog', inp, el('i'), el('span', c.label)));
      } else if (c.type === 'button') {
        host.append(el('button.c-btn' + (c.tone ? '.t-' + c.tone : ''), { type: 'button', onclick: () => on(c) }, c.label));
      }
    });
    return refs;
  }

  class SimBox {
    constructor(host, def) {
      this.def = def; this.v = {}; this.want = def.auto !== false && !CS.reduced(); this.vis = false;
      const { f, opts } = frame(def, 'sim');
      this.f = f;
      const st = stage(def, sizeOf(def, this.v));
      this.sc = st.sc;
      this.bPlay = btn('pause', '暂停 / 继续', () => { this.want = !this.want; this.sync(); }, '.main');
      if (def.play === false) this.bPlay.hidden = true; // 只靠点按钮推进、没有东西会自己动的仿真
      opts.append(this.bPlay, btn('again', '重置', () => this.reset()));
      this.stats = {};
      const strip = el('div.d-stats');
      (def.stats || []).forEach(s => { const b = el('b', s.value == null ? '0' : String(s.value)); this.stats[s.key] = b; strip.append(el('div' + (s.tone ? '.t-' + s.tone : ''), b, el('span', s.label))); });
      this.cap = el('div.d-cap.log', { 'aria-live': 'off' });
      const panel = el('div.d-panel');
      f.append(st.wrap);
      if (def.stats) f.append(strip);
      if ((def.controls || []).length) f.append(panel);
      f.append(this.cap);
      const api = (this.api = {
        v: this.v,
        stat: (k, x, tone) => { const b = this.stats[k]; const s = String(x); if (b && b.textContent !== s) b.textContent = s; if (b && tone) b.parentNode.className = 't-' + tone; },
        log: html => { this.cap.innerHTML = '<p>' + inline(html) + '</p>'; },
        set: (k, x) => this.refs[k].set(x),
        reset: () => this.reset(),
      });
      this.refs = controls(panel, def.controls || [], this.v, (c, x) => {
        if (c.act) c.act(this.sc, this.v, api, x);
        if (c.reset) this.reset();
        else if (def.change && c.type !== 'button') def.change(c.key, this.sc, this.v, api);
        if (!this.want && !def.quiet) { this.want = true; this.sync(); }
      });
      host.append(f);
      this.reset();
      this.io = new IntersectionObserver(e => { this.vis = e[e.length - 1].isIntersecting; this.sync(); }, { threshold: 0.05 });
      this.io.observe(f);
    }
    reset() {
      const { sc, def } = this;
      sc.reset(); sc.onTick = null;
      sc.size(...sizeOf(def, this.v));
      this.api.log(def.intro || '');
      def.init(sc, this.v, this.api);
      if (def.tick) sc.onTick = dt => def.tick(sc, dt, this.v, this.api);
      this.sync();
    }
    sync() {
      this.bPlay.innerHTML = this.want ? I.pause : I.play;
      this.sc.pause(!(this.want && this.vis));
    }
    destroy() { this.io.disconnect(); this.sc.destroy(); }
  }

  /* ==================== 自由 HTML ==================== */
  class Widget {
    constructor(host, def) {
      const { f } = frame(def, 'widget');
      const body = el('div.d-body');
      f.append(body);
      if (def.intro) f.append(el('div.d-cap', el('p.intro', { html: inline(def.intro) })));
      host.append(f);
      this.off = def.mount(body, { controls, segCtl, f });
    }
    destroy() { if (typeof this.off === 'function') this.off(); }
  }

  /* ==================== 头部位图 ==================== */
  class Fields {
    constructor(host, def) {
      const { f } = frame(def, 'fields');
      const bits = def.bits || 32, info = el('div.d-cap', { 'aria-live': 'polite' });
      const grid = el('div.hdr', { style: { gridTemplateColumns: 'repeat(' + bits + ',minmax(0,1fr))' } });
      if (def.ruler !== false) for (let b = 0; b < bits; b++) grid.append(el('span.bit', b % 8 === 0 || b === bits - 1 ? String(b) : ''));
      const show = (x, c) => {
        [...grid.querySelectorAll('button')].forEach(q => q.setAttribute('aria-pressed', String(q === c)));
        info.textContent = '';
        info.append(el('div.d-cap-t', el('span.num', x.len || (x.b >= 8 && x.b % 8 === 0 ? x.b / 8 + ' 字节' : x.b + ' bit')), el('b', { html: inline(x.n.replace(/\n/g, ' ') + (x.en ? ' ' + x.en : '')) })), el('p', { html: inline(x.d) }));
      };
      let first;
      def.rows.forEach(x => {
        const span = Math.min(bits, x.span || x.b);
        const c = el('button.fd' + (x.tone ? '.t-' + x.tone : ''), { type: 'button', style: { gridColumn: 'span ' + span }, onclick: () => show(x, c), onmouseenter: () => show(x, c), onfocus: () => show(x, c) }, el('span', x.n));
        if (span <= 2) c.classList.add('thin');
        if (x.h) c.style.minHeight = x.h + 'px';
        grid.append(c);
        first = first || [x, c];
      });
      const wrap = el('div.d-hdr', el('div', grid));
      if (def.minW) wrap.firstChild.style.minWidth = def.minW + 'px';
      f.append(wrap, info);
      host.append(f);
      show(...(def.at != null ? [def.rows[def.at], grid.querySelectorAll('button')[def.at]] : first));
    }
    destroy() {}
  }

  const KIND = { steps: Player, sim: SimBox, widget: Widget };
  CS.mountAll = root => {
    root.querySelectorAll('.slot').forEach(slot => {
      if (slot._d) return;
      const id = slot.dataset.demo, fid = slot.dataset.fields;
      const def = id ? CS.demos[id] : CS.fields[fid];
      if (!def) { slot.append(el('p.missing', '缺少演示：' + (id || fid))); return; }
      slot._d = new (id ? KIND[def.type || 'steps'] : Fields)(slot, def);
      live.add(slot._d);
    });
  };
  CS.unmountAll = () => { live.forEach(d => d.destroy()); live.clear(); document.body.classList.remove('noscroll'); };
  CS.live = live;
  Object.assign(CS, { Player, SimBox, controls, segCtl });
})();
