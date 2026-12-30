/* scene.js —— SVG 动画舞台
 * 一个 Scene = 一块画布 + 一个可暂停、可变速、可瞬移的时钟。
 * 所有动画函数都返回 Promise；scene.instant = true 时立刻到终态（用来跳步）。 */
(() => {
  'use strict';
  const CS = window.CS;
  const NS = 'http://www.w3.org/2000/svg';

  function S(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  const EASE = {
    lin: t => t,
    io: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    out: t => 1 - Math.pow(1 - t, 3),
    in: t => t * t,
    back: t => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2),
  };

  /* 不查 DOM 估算文字宽度：汉字 1em，等宽 0.61em，其余 0.56em */
  function textW(str, size, mono) {
    let w = 0;
    for (const c of String(str)) w += c.charCodeAt(0) > 0x2e7f ? 1 : c === ' ' ? 0.3 : mono ? 0.61 : /[A-Z0-9@%&]/.test(c) ? 0.64 : /[ilI.,:;'|!()\[\]]/.test(c) ? 0.32 : 0.54;
    return w * size;
  }

  /* ---------- 图标：48×48，原点在中心 ---------- */
  const ICON = {
    laptop: '<rect x="-17" y="-15" width="34" height="24" rx="3"/><path d="M-22 14h44l-3-5h-38z"/>',
    phone: '<rect x="-10.5" y="-19" width="21" height="38" rx="4"/><path class="o" d="M-3 14h6"/>',
    server: '<rect x="-17" y="-19" width="34" height="11" rx="2.5"/><rect x="-17" y="-5.5" width="34" height="11" rx="2.5"/><rect x="-17" y="8" width="34" height="11" rx="2.5"/><path class="o d" d="M-11.5-13.5h.01M-11.5 0h.01M-11.5 13.5h.01"/><path class="o" d="M1-13.5h10M1 0h10M1 13.5h10"/>',
    db: '<path d="M-15-12v24c0 3.4 6.7 6 15 6s15-2.600 15-6v-24"/><ellipse cy="-12" rx="15" ry="6"/><path class="o" d="M-15 0c0 3.400 6.700 6 15 6S15 3.400 15 0"/>',
    router: '<circle r="19"/><path class="o" d="M-13-4.500h9m-3.500-3.500 3.500 3.500-3.500 3.500M13 4.500H4M7.500 1 4 4.500 7.500 8M4.500-13v0M0-14v7m-3-3.500L0-14l3 3.500M0 14V9"/>',
    wifi: '<rect x="-20" y="0" width="40" height="15" rx="3.500"/><path class="o" d="M-12 0v-15M12 0v-15"/><path class="o d" d="M-13 7.500h.01M-6 7.500h.01M1 7.500h.01"/>',
    switch: '<rect x="-22" y="-11" width="44" height="22" rx="3.500"/><path class="o" d="M-14-3.500H-1M-4.500-7l3.500 3.500L-4.500 0M14 4H1m3.500-3.500L1 4l3.500 3.500"/>',
    cloud: '<path d="M-13 12.500h26a9 9 0 0 0 1.500-17.900A13 13 0 0 0-10.500-7 9.800 9.800 0 0 0-13 12.500z"/>',
    browser: '<rect x="-20" y="-16" width="40" height="32" rx="3.500"/><path class="o" d="M-20-7h40"/><path class="o d" d="M-15-11.500h.01M-10-11.500h.01M-5-11.500h.01"/>',
    cache: '<rect x="-17" y="-17" width="34" height="34" rx="7"/><path class="o" d="M3-11-7 2.500H0L-3 11 7-2.500H0z"/>',
    queue: '<rect x="-21" y="-11" width="42" height="22" rx="3.500"/><path class="o" d="M-10.500-11v22M0-11v22M10.500-11v22"/>',
    lb: '<circle r="19"/><path class="o" d="M-13 0h7C1 0 0-8 7-8h5M-6 0h18M-6 0c7 0 6 8 13 8h5M9-11l3 3-3 3M9-3l3 3-3 3M9 5l3 3-3 3"/>',
    gateway: '<path d="M-17 18V-6a17 13 0 0 1 34 0v24z"/><path class="o" d="M-7 18V1a7 6 0 0 1 14 0v17"/>',
    lock: '<rect x="-13" y="-3" width="26" height="19" rx="3.500"/><path class="o" d="M-7.500-3v-5a7.500 7.500 0 0 1 15 0v5M0 4.500v4"/>',
    key: '<circle cx="-9" r="7.500"/><path class="o" d="M-1.500 0H19M13 0v6M18 0v5"/>',
    cert: '<rect x="-18" y="-15" width="36" height="26" rx="2.500"/><path class="o" d="M-12-8H4M-12-2H0"/><path d="M6 12l-1 8 5-3 5 3-1-8"/><circle cx="10" cy="7" r="5.500"/>',
    user: '<circle cy="-8" r="8"/><path d="M-15.500 17.500c0-9.500 6.500-14 15.500-14s15.500 4.500 15.500 14z"/>',
    hacker: '<path d="M-14 18c0-7 6-9.500 14-9.500S14 11 14 18z"/><path d="M-10-5h20v6a10 8 0 0 1-20 0z"/><path d="M-19-5h38M-11.500-5l3-12h17l3 12z"/><path class="o" d="M-6.500 1h4M2.500 1h4"/>',
    globe: '<circle r="18.500"/><path class="o" d="M-18.500 0h37M0-18.500c6 5 8.500 11 8.500 18.500S6 13.500 0 18.500C-6 13.500-8.500 7.500-8.500 0S-6-13.500 0-18.500z"/>',
    disk: '<rect x="-19" y="-14" width="38" height="28" rx="4"/><circle class="o" cx="-4" r="8.500"/><circle class="o" cx="-4" r="1.500"/><path class="o" d="M12.500-7V7"/>',
    cpu: '<rect x="-13" y="-13" width="26" height="26" rx="3.500"/><rect class="o" x="-6" y="-6" width="12" height="12" rx="1.500"/><path class="o" d="M-6-13v-6M0-13v-6M6-13v-6M-6 13v6M0 13v6M6 13v6M-13-6h-6M-13 0h-6M-13 6h-6M13-6h6M13 0h6M13 6h6"/>',
    file: '<path d="M-13-18H4l9 9v27h-26z"/><path class="o" d="M4-18v9h9M-7-2H7M-7 5H7M-7 12H1"/>',
    service: '<path d="M0-19.500 17-9.750v19.500L0 19.500-17 9.750v-19.500z"/><circle class="o" r="6.500"/>',
    shield: '<path d="M0-19.500 16.500-13v11C16.500 8.500 9.500 15 0 19.500-9.500 15-16.500 8.500-16.500-2v-11z"/><path class="o" d="M-7-1l5 5.500L7.500-5.500"/>',
    box: '<path d="M0-18.500 17-10V9L0 18.500-17 9v-19z"/><path class="o" d="M-17-10 0-1l17-9M0-1v19.500"/>',
    clock: '<circle r="18"/><path class="o" d="M0-11V0l8 5"/>',
    thread: '<circle r="17"/><path class="o" d="M-8-6c6-5 10 5 16 0M-8 1c6-5 10 5 16 0M-8 8c6-5 10 5 16 0"/>',
    mail: '<rect x="-18" y="-12.500" width="36" height="25" rx="3"/><path class="o" d="M-17-11 0 2.500 17-11"/>',
    gear: '<circle r="13"/><circle class="o" r="5"/><path class="o" d="M0-13v-6M0 13v6M-13 0h-6M13 0h6M-9.200-9.200l-4.200-4.200M9.200 9.200l4.200 4.200M-9.200 9.200l-4.200 4.200M9.200-9.200l4.200-4.200"/>',
  };

  /* ---------- 文字 ---------- */
  function mkText(parent, x, y, str, o = {}) {
    const size = o.size || 14;
    const t = S('text', {
      x, y, 'font-size': size, 'text-anchor': o.anchor || 'middle',
      class: (o.mono ? 'mono ' : '') + (o.cls || ''), 'font-weight': o.weight,
    }, parent);
    t._o = { size, x, y, lh: o.lh || 1.45, v: o.v || 'mid' };
    putText(t, str);
    return t;
  }
  function putText(t, str) {
    const { size, x, y, lh, v } = t._o;
    const L = String(str == null ? '' : str).split('\n');
    t.textContent = '';
    const top = v === 'top' ? y + size * 0.85 : y + size * 0.36 - ((L.length - 1) * size * lh) / 2;
    L.forEach((l, i) => { S('tspan', { x, y: top + i * size * lh }, t).textContent = l; });
  }

  /* ---------- 节点 ---------- */
  class Nd {
    constructor(s, parent, x = 0, y = 0) {
      this.s = s;
      this.el = S('g', {}, parent);
      this.x = x; this.y = y; this.k = 1; this.r = 0; this.o = 1;
      this.apply();
    }
    apply() {
      this.el.setAttribute('transform', 'translate(' + this.x.toFixed(2) + ' ' + this.y.toFixed(2) + ')' + (this.r ? ' rotate(' + this.r + ')' : '') + (this.k !== 1 ? ' scale(' + this.k + ')' : ''));
      this.el.style.opacity = this.o === 1 ? '' : this.o;
      return this;
    }
    set(p) { Object.assign(this, p); return this.apply(); }
    to(p, ms = 450, ease) {
      const f = {};
      for (const k in p) f[k] = this[k];
      return this.s.tween(ms, t => { for (const k in p) this[k] = f[k] + (p[k] - f[k]) * t; this.apply(); }, ease).then(() => this);
    }
    show(ms = 280) { return this.to({ o: 1 }, ms, EASE.out); }
    hide(ms = 280) { return this.to({ o: 0 }, ms, EASE.out); }
    dim(v = 0.28, ms = 280) { return this.to({ o: v }, ms, EASE.out); }
    pop(ms = 360) { this.set({ k: 0.6, o: 0 }); return this.s.tween(ms, t => { this.k = 0.6 + 0.4 * EASE.back(t); this.o = Math.min(1, t * 2.5); if (t === 1) { this.k = 1; this.o = 1; } this.apply(); }, EASE.lin).then(() => this); }
    async pulse(n = 1, k = 1.14) { for (let i = 0; i < n; i++) { await this.to({ k }, 150, EASE.out); await this.to({ k: 1 }, 190, EASE.out); } return this; }
    shake() { const x = this.x; return this.s.tween(380, t => { this.x = x + Math.sin(t * 22) * 6 * (1 - t); this.apply(); }, EASE.lin).then(() => this.set({ x })); }
    tone(t) { [...this.el.classList].forEach(c => c.startsWith('t-') && this.el.classList.remove(c)); if (t) this.el.classList.add('t-' + t); return this; }
    cls(c, on = true) { this.el.classList.toggle(c, on); return this; }
    label(v) { if (this.lab) putText(this.lab, v); return this; }
    sub(v) { if (this.subt) putText(this.subt, v); return this; }
    remove() { this.el.remove(); return this; }
    async out(ms = 240) { await this.hide(ms); return this.remove(); }
  }

  const isN = a => a instanceof Nd;
  const pt = a => (isN(a) ? [a.x, a.y] : a);
  /* 线段从节点边缘出发，不从圆心 */
  function edge(a, b, pad = 4) {
    const [x, y] = pt(a), [tx, ty] = pt(b);
    if (!isN(a)) return [x, y];
    const dx = tx - x, dy = ty - y, d = Math.hypot(dx, dy) || 1;
    let r;
    if (a.w) r = Math.min(Math.abs(dx) > 1e-6 ? (a.w / 2) / Math.abs(dx / d) : 1e9, Math.abs(dy) > 1e-6 ? (a.h / 2) / Math.abs(dy / d) : 1e9);
    else r = a.rad || 0;
    r = Math.min(r + pad, d * 0.48);
    return [x + (dx / d) * r, y + (dy / d) * r];
  }

  /* ---------- 舞台 ---------- */
  class Scene {
    constructor(svg, w, h) {
      this.svg = svg;
      this.speed = 1; this.paused = false; this.instant = false; this.onTick = null;
      this.tw = new Set(); this.raf = 0; this.last = 0; this.dead = false;
      this.eye = new Set(); this.cam = null; this.hold = 0;
      this.frame = this.frame.bind(this);
      this.size(w, h);
      this.reset();
    }
    size(w, h) { this.w = w; this.h = h; this.svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h); return this; }
    reset() {
      this.tw.clear(); this.eye.clear();
      this.svg.textContent = '';
      this.back = S('g', { class: 'L-back' }, this.svg);
      this.mid = S('g', { class: 'L-mid' }, this.svg);
      this.front = S('g', { class: 'L-front' }, this.svg);
      this.n = {}; this.d = {};
    }
    destroy() { this.dead = true; this.tw.clear(); this.onTick = null; cancelAnimationFrame(this.raf); this.raf = 0; }

    /* 时钟 */
    tween(ms, fn, ease = EASE.io) {
      if (this.dead) return new Promise(() => {});
      if (this.instant || ms <= 0) { fn(1); return Promise.resolve(); }
      return new Promise(res => { this.tw.add({ t: 0, ms, fn, ease, res }); this.wake(); });
    }
    wait(ms) { return this.tween(ms, () => {}, EASE.lin); }
    wake() { if (!this.raf && !this.paused && !this.dead) { this.last = performance.now(); this.raf = requestAnimationFrame(this.frame); } }
    pause(v = true) { this.paused = v; if (!v) this.wake(); }
    frame(now) {
      this.raf = 0;
      if (this.dead || this.paused) return;
      const dt = Math.max(0, Math.min(64, now - this.last)) * this.speed;
      this.last = now;
      for (const w of [...this.tw]) {
        if (!this.tw.has(w)) continue;
        w.t += dt;
        const p = Math.min(1, w.t / w.ms);
        w.fn(w.ease(p));
        if (p >= 1) { this.tw.delete(w); w.res(); }
      }
      if (this.onTick) this.onTick(dt / 1000);
      if (this.cam && this.eye.size) this.look(dt);
      if (!this.raf && !this.paused && (this.tw.size || this.onTick)) this.raf = requestAnimationFrame(this.frame);
    }

    /* 手机上舞台比屏幕宽：镜头横向跟着正在飞的包走，手指一碰就让位几秒 */
    look(dt) {
      const c = this.cam;
      if (innerWidth > 760 || performance.now() < this.hold) return;
      const over = c.scrollWidth - c.clientWidth;
      if (over < 8) return;
      let a = 1e9, b = -1e9;
      this.eye.forEach(n => { a = Math.min(a, n.x); b = Math.max(b, n.x); });
      const to = Math.max(0, Math.min(over, ((a + b) / 2 / this.w) * c.scrollWidth - c.clientWidth / 2));
      c.scrollLeft += (to - c.scrollLeft) * Math.min(1, dt / 240);
    }

    /* 图元 */
    group(x = 0, y = 0, o = {}) { return new Nd(this, o.in ? o.in.el || o.in : this[o.layer || 'mid'], x, y); }
    text(x, y, str, o = {}) {
      const n = this.group(x, y, o);
      n.lab = mkText(n.el, 0, 0, str, o);
      if (o.tone) n.tone(o.tone);
      return n;
    }
    box(x, y, w, h, o = {}) {
      const n = this.group(x, y, o);
      n.w = w; n.h = h; n.rad = Math.min(w, h) / 2;
      n.rect = S('rect', { x: -w / 2, y: -h / 2, width: w, height: h, rx: o.r == null ? 8 : o.r, class: 'bx' + (o.dash ? ' dash' : '') + (o.solid ? ' solid' : '') }, n.el);
      const ty = o.ty || 0;
      if (o.label != null) n.lab = mkText(n.el, o.anchor === 'start' ? -w / 2 + 12 : 0, ty + (o.sub != null ? -9 - (o.gap || 0) : 0), o.label, { size: o.size || 15, weight: o.weight || 600, mono: o.mono, cls: o.solid ? 'on' : '', anchor: o.anchor });
      if (o.sub != null) n.subt = mkText(n.el, o.anchor === 'start' ? -w / 2 + 12 : 0, ty + 11 + (o.gap || 0), o.sub, { size: o.subSize || 12.5, mono: o.subMono !== false, cls: o.solid ? 'on' : 'mut', anchor: o.anchor });
      if (o.tone) n.tone(o.tone);
      return n;
    }
    /** 左上角定位的大面板，标题在左上 */
    panel(x, y, w, h, title, o = {}) {
      const n = this.group(x, y, Object.assign({ layer: 'back' }, o));
      n.rect = S('rect', { width: w, height: h, rx: o.r == null ? 10 : o.r, class: 'pn' + (o.dash ? ' dash' : '') }, n.el);
      if (title) n.lab = mkText(n.el, 14, 18, title, { size: 13, weight: 600, anchor: 'start', cls: 'mut2' });
      if (o.tone) n.tone(o.tone);
      return n;
    }
    host(x, y, type, o = {}) {
      const n = this.group(x, y, o), k = o.k || 1.15;
      n.rad = 24 * k;
      const g = S('g', { class: 'ic', transform: 'scale(' + k + ')' }, n.el);
      g.innerHTML = ICON[type] || ICON.box;
      const ly = o.above ? -24 * k - (o.sub != null ? 26 : 10) : 24 * k + 11;
      if (o.label != null) n.lab = mkText(n.el, 0, ly, o.label, { size: o.size || 14.5, weight: 600, cls: 'halo' });
      if (o.sub != null) n.subt = mkText(n.el, 0, ly + 17, o.sub, { size: 12, mono: true, cls: 'mut halo' });
      if (o.tone) n.tone(o.tone);
      return n;
    }
    /** 附着在节点旁的小状态牌 */
    chip(x, y, str, o = {}) {
      const size = o.size || 12.5, w = o.w || textW(str, size, o.mono) + 18;
      const n = this.group(x, y, o);
      n.w = w; n.h = size + 11; n.rad = n.h / 2;
      n.rect = S('rect', { x: o.anchor === 'start' ? 0 : o.anchor === 'end' ? -w : -w / 2, y: -n.h / 2, width: w, height: n.h, rx: o.r == null ? 4 : o.r, class: 'bx' + (o.solid ? ' solid' : '') }, n.el);
      n.lab = mkText(n.el, o.anchor === 'start' ? w / 2 : o.anchor === 'end' ? -w / 2 : 0, 0, str, { size, weight: 600, mono: o.mono, cls: o.solid ? 'on' : '' });
      n.tone(o.tone || 'gray');
      return n;
    }
    packet(x, y, str, o = {}) {
      const size = o.size || 13, w = o.w || Math.max(26, textW(str, size, o.mono) + 20);
      const n = this.group(x, y, Object.assign({ layer: 'front' }, o));
      n.w = w; n.h = o.h || size + 12; n.rad = n.h / 2;
      n.rect = S('rect', { x: -w / 2, y: -n.h / 2, width: w, height: n.h, rx: o.r == null ? 5 : o.r, class: 'bx solid' }, n.el);
      n.lab = mkText(n.el, 0, 0, str, { size, weight: 700, mono: o.mono, cls: 'on' });
      if (o.sub != null) n.subt = mkText(n.el, 0, n.h / 2 + 11, o.sub, { size: 12, mono: true, cls: 'halo' });
      n.tone(o.tone || 'blue');
      return n;
    }
    line(x1, y1, x2, y2, o = {}) {
      const n = this.group(0, 0, Object.assign({ layer: 'back' }, o));
      n.line = S('line', { x1, y1, x2, y2, class: 'ln' + (o.dash ? ' dash' : '') + (o.flow ? ' flow' : ''), 'stroke-width': o.lw }, n.el);
      if (o.tone) n.tone(o.tone);
      return n;
    }
    path(d, o = {}) {
      const n = this.group(0, 0, Object.assign({ layer: 'back' }, o));
      n.path = S('path', { d, class: 'ln' + (o.dash ? ' dash' : '') + (o.flow ? ' flow' : '') + (o.fill ? ' fl' : ''), 'stroke-width': o.lw }, n.el);
      if (o.tone) n.tone(o.tone);
      return n;
    }
    /** 两个节点之间的连线 */
    link(a, b, o = {}) {
      const p = edge(a, b, o.pad == null ? 2 : o.pad), q = edge(b, a, o.pad == null ? 2 : o.pad);
      const n = this.line(p[0], p[1], q[0], q[1], o);
      if (o.label) { n.lab = mkText(n.el, (p[0] + q[0]) / 2 + (o.lx || 0), (p[1] + q[1]) / 2 - 10 + (o.ly || 0), o.label, { size: 12.5, cls: 'halo mut' }); }
      return n;
    }
    /** 带箭头；ms>0 时逐渐画出 */
    async arrow(a, b, o = {}) {
      const p = edge(a, b, o.pad), q = edge(b, a, o.pad);
      const n = this.group(0, 0, o);
      n.line = S('line', { x1: p[0], y1: p[1], x2: p[0], y2: p[1], class: 'ln' + (o.dash ? ' dash' : ''), 'stroke-width': o.lw || 2 }, n.el);
      const ang = (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI;
      const hd = S('path', { d: 'M0 0-9-4.500-9 4.500z', class: 'hd', transform: 'translate(' + q[0] + ' ' + q[1] + ') rotate(' + ang + ')' }, n.el);
      hd.style.opacity = 0;
      n.tone(o.tone || 'ink');
      if (o.label) n.lab = mkText(n.el, (p[0] + q[0]) / 2 + (o.lx || 0), (p[1] + q[1]) / 2 - 10 + (o.ly || 0), o.label, { size: o.size || 13, cls: 'halo', weight: 600 });
      const tip = { x: p[0] }; if (!this.instant) this.eye.add(tip);
      await this.tween(o.ms == null ? 420 : o.ms, t => {
        tip.x = p[0] + (q[0] - p[0]) * t;
        n.line.setAttribute('x2', tip.x); n.line.setAttribute('y2', p[1] + (q[1] - p[1]) * t);
        if (t > 0.98) hd.style.opacity = 1;
      });
      this.eye.delete(tip);
      return n;
    }
    /** 飞一个包：a→b。lost 为 0~1 的小数表示飞到哪里丢；via 传中间点；keep 保留 */
    async fly(a, b, o = {}) {
      const pts = [a, ...(o.via || []), b];
      const P = pts.map((p, i) => (i === 0 ? edge(p, pts[1], o.pad == null ? 2 : o.pad) : i === pts.length - 1 ? edge(p, pts[i - 1], o.pad == null ? 2 : o.pad) : pt(p)));
      const seg = P.slice(1).map((p, i) => Math.hypot(p[0] - P[i][0], p[1] - P[i][1]));
      const tot = seg.reduce((x, y) => x + y, 0) || 1;
      const at = u => { let d = u * tot; for (let i = 0; i < seg.length; i++) { if (d <= seg[i] || i === seg.length - 1) { const k = seg[i] ? d / seg[i] : 1; return [P[i][0] + (P[i + 1][0] - P[i][0]) * k, P[i][1] + (P[i + 1][1] - P[i][1]) * k]; } d -= seg[i]; } };
      const n = o.node || this.packet(P[0][0], P[0][1], o.label || '', o);
      if (!o.node) n.set({ o: 0 });
      const end = o.lost ? (o.lost === true ? 0.55 : o.lost) : 1, off = o.off || 0;
      if (!this.instant) this.eye.add(n);
      await this.tween(o.ms || 850, t => { const p = at(t * end); n.x = p[0]; n.y = p[1] + off - (o.arc ? Math.sin(t * end * Math.PI) * o.arc : 0); n.o = Math.min(1, t * 8); n.apply(); }, o.ease);
      this.eye.delete(n);
      if (o.lost) {
        n.tone('red');
        const c = this.cross(n.x, n.y - 24);
        await n.to({ o: 0, y: n.y + 22 }, 480);
        n.remove();
        if (!o.keepCross) c.hide(500).then(() => c.remove());
        return null;
      }
      if (!o.keep) { await n.to({ o: 0, k: 0.75 }, 140, EASE.out); n.remove(); }
      return n;
    }
    cross(x, y, o = {}) { const n = this.group(x, y, Object.assign({ layer: 'front' }, o)); S('path', { d: 'M-8-8 8 8M8-8-8 8', class: 'ln', 'stroke-width': 4, 'stroke-linecap': 'round' }, n.el); n.tone('red'); if (!this.instant) n.pop(260); return n; }
    check(x, y, o = {}) { const n = this.group(x, y, Object.assign({ layer: 'front' }, o)); S('path', { d: 'M-9 0-3 7 9-7', class: 'ln', 'stroke-width': 4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }, n.el); n.tone('green'); if (!this.instant) n.pop(260); return n; }
    /** 一排格子（队列、滑动窗口、数组、位图） */
    cells(x, y, list, o = {}) {
      const w = o.w || 34, h = o.h || 34, gap = o.gap == null ? 4 : o.gap;
      const out = list.map((v, i) => {
        const it = v && typeof v === 'object' ? v : { t: v };
        const n = this.box(x + (o.vert ? 0 : i * (w + gap)) + w / 2, y + (o.vert ? i * (h + gap) : 0) + h / 2, w, h, { label: it.t == null ? '' : it.t, sub: it.s, r: o.r == null ? 5 : o.r, size: o.size || 13.5, mono: o.mono, tone: it.tone || o.tone, in: o.in, weight: o.weight, subSize: o.subSize });
        n.i = i;
        return n;
      });
      return out;
    }
    /** 表格：cols=[{w,t}]，返回 {add, rows, clear} */
    table(x, y, o) {
      const s = this, rh = o.rh || 26, W = o.cols.reduce((a, c) => a + c.w, 0);
      const root = this.group(x, y, { in: o.in, layer: o.layer });
      const th = o.title ? 24 : 0, hh = o.head === false ? 0 : rh;
      if (o.title) root.lab = mkText(root.el, 0, 10, o.title, { size: 13.5, weight: 700, anchor: 'start' });
      const frame = S('rect', { y: th, width: W, height: hh + rh * (o.min || 0), rx: 6, class: 'tb' }, root.el);
      if (hh) {
        S('path', { d: 'M0 ' + (th + hh) + 'V' + (th + 6) + 'a6 6 0 0 1 6-6H' + (W - 6) + 'a6 6 0 0 1 6 6V' + (th + hh) + 'z', class: 'tbh' }, root.el);
        let cx = 0;
        o.cols.forEach(c => { mkText(root.el, cx + 10, th + hh / 2, c.t, { size: 12, anchor: 'start', cls: 'mut2', weight: 600 }); cx += c.w; });
      }
      const T = {
        root, rows: [], W, x, y,
        fit() { frame.setAttribute('height', hh + rh * Math.max(o.min || 0, T.rows.length)); },
        yOf: i => th + hh + rh * i,
        add(vals, r = {}) {
          const at = r.at == null ? T.rows.length : r.at;
          const n = new Nd(s, root.el, 0, T.yOf(at));
          n.bg = S('rect', { x: 1.5, y: 1, width: W - 3, height: rh - 2, rx: 4, class: 'tr' }, n.el);
          let cx = 0;
          n.cells = o.cols.map((c, k) => { const t = mkText(n.el, cx + 10, rh / 2, vals[k] == null ? '' : vals[k], { size: o.size || 13, anchor: 'start', mono: c.mono !== false }); cx += c.w; return t; });
          n.put = (k, v) => { putText(n.cells[k], v); return n; };
          n.vals = vals;
          if (r.tone) n.tone(r.tone);
          T.rows.splice(at, 0, n);
          T.rows.forEach((q, i) => { if (q !== n && Math.abs(q.y - T.yOf(i)) > 0.5) q.to({ y: T.yOf(i) }, 240); });
          T.fit();
          if (!s.instant && r.anim !== false) { n.set({ o: 0 }); n.show(300); }
          return n;
        },
        del(n) { const i = T.rows.indexOf(n); if (i < 0) return; T.rows.splice(i, 1); n.out(200); T.rows.forEach((q, j) => q.to({ y: T.yOf(j) }, 260)); T.fit(); },
        clear() { T.rows.forEach(n => n.remove()); T.rows = []; T.fit(); },
        flash(n, tone = 'yellow') { n.tone(tone); return n; },
      };
      T.fit();
      (o.rows || []).forEach(r => T.add(r, { anim: false }));
      return T;
    }
    /** 坐标系：返回 {X,Y,line(id,tone),push(id,x,y),clear()} */
    plot(x, y, w, h, o) {
      const root = this.group(x, y, { layer: 'back' });
      const X = v => ((v - (o.x0 || 0)) / (o.xmax - (o.x0 || 0))) * w, Y = v => h - (v / o.ymax) * h;
      S('rect', { width: w, height: h, class: 'pl' }, root.el);
      (o.yt || []).forEach(v => { S('line', { x1: 0, x2: w, y1: Y(v), y2: Y(v), class: 'gr' }, root.el); mkText(root.el, -8, Y(v), v + (o.yu || ''), { size: 12, anchor: 'end', cls: 'mut' }); });
      (o.xt || []).forEach(v => { mkText(root.el, X(v), h + 14, v + (o.xu || ''), { size: 12, cls: 'mut' }); });
      if (o.xl) mkText(root.el, w, h + (o.xt ? 32 : 16), o.xl, { size: 12.5, anchor: 'end', cls: 'mut' });
      if (o.yl) mkText(root.el, 0, -12, o.yl, { size: 12.5, anchor: 'start', cls: 'mut' });
      const P = {
        root, X, Y, L: {}, x, y, w, h,
        line(id, tone, q = {}) { const e = S('path', { class: 'ln' + (q.dash ? ' dash' : ''), fill: 'none', 'stroke-width': q.lw || 2.5 }, S('g', { class: 't-' + tone }, root.el)); P.L[id] = { e, pts: [] }; return P; },
        push(id, a, b) { const l = P.L[id]; l.pts.push([a, b]); P.draw(id); },
        draw(id) { const l = P.L[id]; l.e.setAttribute('d', l.pts.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(Math.min(p[1], o.ymax)).toFixed(1)).join('')); },
        clear(id) { (id ? [id] : Object.keys(P.L)).forEach(k => { P.L[k].pts = []; P.draw(k); }); },
      };
      return P;
    }
    seq(lanes, o) { return new Seq(this, lanes, o); }
  }

  /* ---------- 时序图：时间向下流 ---------- */
  class Seq {
    constructor(s, lanes, o = {}) {
      this.s = s; this.top = o.top || 34; this.bottom = o.bottom || s.h - 14; this.slope = o.slope == null ? 26 : o.slope; this.gap = o.gap == null ? 30 : o.gap;
      this.L = {};
      lanes.forEach((l, i) => {
        const side = l.side || (i === 0 ? -1 : 1);
        const hd = s.group(l.x, this.top);
        if (l.icon) {
          const g = S('g', { class: 'ic', transform: 'translate(0 -4) scale(.82)' }, hd.el); g.innerHTML = ICON[l.icon];
          if (l.tone) hd.tone(l.tone);
          mkText(hd.el, side * 26, l.sub ? -9 : -3, l.label, { size: 15, weight: 700, anchor: side < 0 ? 'end' : 'start' });
          if (l.sub) mkText(hd.el, side * 26, 9, l.sub, { size: 12, mono: true, cls: 'mut', anchor: side < 0 ? 'end' : 'start' });
        } else {
          const w = l.w || textW(l.label, 14.5) + 28;
          S('rect', { x: -w / 2, y: -15, width: w, height: 30, rx: 6, class: 'bx' }, hd.el);
          mkText(hd.el, 0, 0, l.label, { size: 14.5, weight: 700 });
          if (l.tone) hd.tone(l.tone);
        }
        s.line(l.x, this.top + 20, l.x, this.bottom, { tone: 'gray', lw: 1.5, dash: true });
        this.L[l.id] = { x: l.x, side, cur: null, hd };
      });
      this.y = this.top + 40;
    }
    /** 推进时间轴，同时拉长各泳道的状态条 */
    async adv(px, ms) {
      const y0 = this.y, y1 = y0 + px;
      const cur = Object.values(this.L).filter(l => l.cur);
      await this.s.tween(ms == null ? Math.min(300, px * 8) : ms, t => { this.y = y0 + px * t; cur.forEach(l => l.cur && l.cur.bar.setAttribute('height', Math.max(0, this.y - l.cur.y0))); }, EASE.lin);
      this.y = y1;
      return this;
    }
    state(id, str, tone = 'gray', o = {}) {
      const l = this.L[id], s = this.s, y = o.y == null ? this.y : o.y;
      if (l.cur) l.cur.bar.setAttribute('height', Math.max(0, y - l.cur.y0));
      const g = s.group(0, 0, { layer: 'mid' });
      g.tone(tone);
      const bar = S('rect', { x: l.x - 4, y, width: 8, height: 0, rx: 2, class: 'bar' }, g.el);
      l.cur = { bar, y0: y };
      const c = s.chip(l.x + l.side * 14, y + 2, str, { tone, mono: o.mono !== false, anchor: l.side < 0 ? 'end' : 'start', size: 12.5 });
      if (!s.instant) c.pop(260);
      return c;
    }
    async msg(a, b, label, o = {}) {
      const s = this.s, A = this.L[a], B = this.L[b], dir = B.x > A.x ? 1 : -1;
      const y0 = o.y == null ? this.y : o.y, dy = o.dy == null ? this.slope : o.dy;
      const x0 = A.x + dir * 7, x1 = B.x - dir * 8, end = o.lost ? (o.lost === true ? 0.52 : o.lost) : 1, tone = o.tone || 'ink';
      const g = s.group(0, 0, { layer: 'mid' }).tone(o.lost ? 'red' : tone);
      const ln = S('line', { x1: x0, y1: y0, x2: x0, y2: y0, class: 'ln' + (o.dash ? ' dash' : ''), 'stroke-width': 2.2 }, g.el);
      const ang = (Math.atan2(dy, x1 - x0) * 180) / Math.PI, ra = dir > 0 ? ang : ang + 180;
      const mx = x0 + (x1 - x0) * 0.5 * (o.lost ? end : 1), my = y0 + dy * 0.5 * (o.lost ? end : 1);
      const lab = s.group(mx, my, { in: g.el }).set({ r: ra, o: 0 });
      const t = mkText(lab.el, 0, -12, '', { size: 14, cls: 'halo' });
      t.textContent = '';
      const t1 = S('tspan', { 'font-weight': 700 }, t); t1.textContent = label;
      if (o.sub) { const t2 = S('tspan', { class: 'mono mut', dx: 8, 'font-size': 12.5 }, t); t2.textContent = o.sub; }
      t.setAttribute('x', 0); t.setAttribute('y', -7);
      const pk = s.packet(x0, y0, o.pk || label.split(/[\s（(]/)[0], { tone: o.lost ? 'red' : tone, size: 12 }).set({ o: 0 });
      const cur = Object.values(this.L).filter(l => l.cur), yy0 = this.y;
      const adv = o.y == null; if (!s.instant) s.eye.add(pk);
      await s.tween(o.ms || 900, u => {
        const v = u * end;
        const x = x0 + (x1 - x0) * v, y = y0 + dy * v;
        ln.setAttribute('x2', x); ln.setAttribute('y2', y);
        pk.set({ x, y, o: Math.min(1, u * 8) });
        lab.set({ o: Math.max(0, (u - 0.35) / 0.65) });
        if (adv) { this.y = yy0 + dy * u; cur.forEach(l => l.cur && l.cur.bar.setAttribute('height', Math.max(0, this.y - l.cur.y0))); }
      });
      s.eye.delete(pk);
      if (o.lost) { s.cross(x0 + (x1 - x0) * end, y0 + dy * end); }
      else S('path', { d: 'M0 0-10-5-10 5z', class: 'hd', transform: 'translate(' + x1 + ' ' + (y0 + dy) + ') rotate(' + ang + ')' }, g.el);
      if (s.instant) pk.remove(); else pk.out(140);
      if (adv && o.gap !== 0) await this.adv(o.gap == null ? this.gap : o.gap, 160);
      return g;
    }
    /** 泳道旁的注释块；side 可覆盖左右 */
    note(id, str, o = {}) {
      const l = this.L[id], s = this.s, side = o.side || -l.side, lines = String(str).split('\n');
      const size = o.size || 13, w = o.w || Math.max(...lines.map(t => textW(t, size))) + 22, h = lines.length * size * 1.45 + 12;
      const y = o.y == null ? this.y : o.y;
      const n = s.box(l.x + side * (w / 2 + (o.dx || 16)), y + (o.dy || 0), w, h, { label: str, size, weight: 400, tone: o.tone || 'yellow', r: 5 });
      if (!s.instant) n.pop(260);
      return n;
    }
    divider(str, o = {}) {
      const s = this.s, xs = Object.values(this.L).map(l => l.x), a = Math.min(...xs), b = Math.max(...xs), y = o.y == null ? this.y : o.y;
      const g = s.line(a, y, b, y, { tone: o.tone || 'gray', dash: true, lw: 1.2 });
      if (str) mkText(g.el, (a + b) / 2, y - 9, str, { size: 12.5, cls: 'halo', weight: 600 });
      return g;
    }
    /** 竖向尺子：标 RTT、超时 */
    span(id, y0, y1, str, o = {}) {
      const l = this.L[id], side = o.side || l.side, x = l.x + side * (o.dx || 22), s = this.s;
      const g = s.path('M' + (x - 4) + ' ' + y0 + 'h8M' + x + ' ' + y0 + 'V' + y1 + 'M' + (x - 4) + ' ' + y1 + 'h8', { layer: 'mid', tone: o.tone || 'yellow', lw: 1.8 });
      mkText(g.el, x + side * 10, (y0 + y1) / 2, str, { size: 12.5, weight: 600, anchor: side < 0 ? 'end' : 'start', cls: 'halo' });
      if (!s.instant) { g.set({ o: 0 }); g.show(300); }
      return g;
    }
  }

  Object.assign(CS, { S, Scene, Seq, EASE, ICON, textW, mkText, putText, Nd });
})();
