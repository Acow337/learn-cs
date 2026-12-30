/* selftest.js —— 开发自检：把每个演示的每个选项、每一步都跑一遍
 * 用法：打开网站，在控制台执行
 *   const s = document.createElement('script'); s.src = 'tools/selftest.js'; document.head.append(s);
 *   await CS.selftest();            // 全部
 *   await CS.selftest(['encap']);   // 指定几个
 *   CS.gallery([['encap', {}, 5]]); // 并排看某一步的画面 */
(() => {
  const CS = window.CS;
  const visible = n => { for (let p = n; p && p.tagName !== 'svg'; p = p.parentNode) if (p.style && p.style.opacity !== '' && +p.style.opacity < 0.15) return false; return true; };

  function geometry(svg, w, h, sim) {
    const R = svg.getBoundingClientRect(), k = w / R.width, bad = [];
    const box = n => { const b = n.getBoundingClientRect(); return { l: (b.left - R.left) * k, t: (b.top - R.top) * k, r: (b.right - R.left) * k, b: (b.bottom - R.top) * k }; };
    const T = [...svg.querySelectorAll('text')].filter(t => t.textContent.trim() && visible(t)).map(t => ({ el: t, fr: !!t.closest('.L-front'), s: t.textContent.slice(0, 22), ...box(t) }));
    T.forEach(a => {
      if (a.l < -1 || a.r > w + 1 || a.t < -2 || a.b > h + 2) bad.push('出界「' + a.s + '」');
      const p = a.el.parentNode, rc = p.querySelector(':scope > rect.bx');
      if (rc && !a.el.classList.contains('halo')) { const q = box(rc); if (a.l < q.l - 1 || a.r > q.r + 1) bad.push('撑破「' + a.s + '」' + Math.round(a.r - a.l) + '>' + Math.round(q.r - q.l)); }
    });
    for (let i = 0; i < T.length; i++) for (let j = i + 1; j < T.length; j++) {
      const a = T[i], b = T[j];
      if (a.fr !== b.fr || (sim && a.fr)) continue; // 包在标签上方飞过、仿真里包与包擦肩而过都是正常的
      const ix = Math.min(a.r, b.r) - Math.max(a.l, b.l), iy = Math.min(a.b, b.b) - Math.max(a.t, b.t) - 5;
      if (ix > 3 && iy > 3) bad.push('重叠「' + a.s + '」×「' + b.s + '」');
    }
    return bad;
  }
  const combos = opts => (opts || []).reduce((acc, o) => acc.flatMap(a => o.choices.map(c => ({ ...a, [o.key]: c[0] }))), [{}]);

  CS.selftest = async ids => {
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;left:0;top:0;width:920px;z-index:-1;opacity:.01;pointer-events:none';
    document.body.append(host);
    const rep = [], errs = [];
    const onErr = e => errs.push(String((e.reason && e.reason.stack) || e.message || e.reason).slice(0, 260));
    addEventListener('error', onErr); addEventListener('unhandledrejection', onErr);
    let steps = 0;
    for (const id of ids || Object.keys(CS.demos)) {
      const d = CS.demos[id], kind = d.type || 'steps', out = new Set();
      host.textContent = '';
      try {
        if (kind === 'steps') {
          for (const o of combos(d.options)) {
            host.textContent = '';
            const p = new CS.Player(host, d); await new Promise(r => setTimeout(r));
            Object.assign(p.opt, o); p.load();
            await new Promise(r => setTimeout(r));
            const tag = Object.values(o).join('/');
            for (let i = -1; i < p.steps.length; i++) {
              const ok = await Promise.race([p.show(i, false), new Promise(r => setTimeout(() => r('卡住'), 1500))]);
              if (ok === '卡住') { out.add('[' + tag + '] 第' + (i + 1) + '步卡住'); break; }
              steps++;
              geometry(p.sc.svg, p.sc.w, p.sc.h).forEach(b => out.add('[' + tag + '] 步' + (i + 1) + ' ' + b));
            }
            p.destroy();
          }
        } else if (kind === 'sim') {
          const p = new CS.SimBox(host, d); let t = performance.now();
          p.want = true; p.vis = true; p.sc.pause(false);
          const run = async n => { for (let i = 0; i < n; i++) { cancelAnimationFrame(p.sc.raf); p.sc.raf = 0; p.sc.last = t; t += 50; p.sc.frame(t); if (i % 8 === 0) await null; } };
          await run(160); geometry(p.sc.svg, p.sc.w, p.sc.h, 1).forEach(b => out.add(b));
          for (const c of d.controls || []) {
            if (c.type === 'range') for (const x of [c.min, c.max, c.value]) { p.refs[c.key].set(x); if (c.reset) p.reset(); else if (d.change) d.change(c.key, p.sc, p.v, p.api); await run(60); }
            else if (c.type === 'seg') for (const x of [...c.choices.map(q => q[0]), p.v[c.key]]) { p.refs[c.key].set(x); if (c.act) c.act(p.sc, p.v, p.api, x); if (c.reset) p.reset(); else if (d.change) d.change(c.key, p.sc, p.v, p.api); await run(60); geometry(p.sc.svg, p.sc.w, p.sc.h, 1).forEach(b => out.add('[' + x + '] ' + b)); }
            else if (c.type === 'toggle') for (const x of [true, false]) { p.refs[c.key].set(x); if (c.reset) p.reset(); else if (d.change) d.change(c.key, p.sc, p.v, p.api); await run(60); }
            else if (c.act) for (let q = 0; q < 4; q++) { c.act(p.sc, p.v, p.api); await run(24); }
          }
          geometry(p.sc.svg, p.sc.w, p.sc.h, 1).forEach(b => out.add('末 ' + b));
          p.destroy();
        } else {
          const def = { ...d }; const box = document.createElement('div'); host.append(box);
          const off = def.mount(box, { controls: CS.controls, segCtl: CS.segCtl, f: box });
          box.querySelectorAll('button').forEach((b, i) => i < 60 && b.isConnected && b.click());
          box.querySelectorAll('input[type=range]').forEach(r => [r.min, r.max].forEach(v => { r.value = v; r.dispatchEvent(new Event('input', { bubbles: true })); }));
          if (typeof off === 'function') off();
        }
      } catch (e) { out.add('异常 ' + (e.stack || e).toString().slice(0, 300)); }
      await new Promise(r => setTimeout(r));
      while (errs.length) out.add('异常 ' + errs.shift());
      if (out.size) rep.push(id + '\n  ' + [...out].slice(0, 14).join('\n  ') + (out.size > 14 ? '\n  …共 ' + out.size : ''));
    }
    host.remove(); removeEventListener('error', onErr); removeEventListener('unhandledrejection', onErr);
    const miss = CS.chapters.flatMap(c => (c.body.match(/^@(demo|fields)\s+\S+/gm) || []).filter(m => { const [k, i] = m.slice(1).split(/\s+/); return !(k === 'demo' ? CS.demos : CS.fields)[i]; }).map(m => c.id + ' 缺 ' + m));
    const links = CS.chapters.flatMap(c => (JSON.stringify(c).match(/\]\(#[\w-]+\)/g) || []).filter(l => !CS.byId[l.slice(3, -1)]).map(l => c.id + ' 断链 ' + l));
    return ['步骤 ' + steps + '，问题演示 ' + rep.length, ...rep, ...new Set(miss), ...new Set(links)].join('\n');
  };

  /** 并排画出若干演示的某一步，方便肉眼检查 */
  CS.gallery = async (list, cols = 2) => {
    const old = document.getElementById('gal'); if (old) old.remove();
    const g = document.createElement('div'); g.id = 'gal';
    g.style.cssText = 'position:fixed;inset:0;z-index:999;background:var(--bg);overflow:auto;display:grid;gap:8px;padding:8px;align-content:start;grid-template-columns:repeat(' + cols + ',minmax(0,1fr))';
    document.body.append(g);
    for (const [id, opt, at] of list) {
      const c = document.createElement('div'); c.style.cssText = '--minw:0;border:1px solid var(--rule);position:relative'; g.append(c);
      const d = CS.demos[id];
      if ((d.type || 'steps') === 'steps') {
        const p = new CS.Player(c, { ...d, options: (d.options || []).map(o => (opt && opt[o.key] != null ? { ...o, value: opt[o.key] } : o)) }); await new Promise(r => setTimeout(r)); await p.show(at == null ? p.steps.length - 1 : Math.min(at, p.steps.length - 1), false);
      } else if (d.type === 'sim') { const p = new CS.SimBox(c, d); for (const k in opt) { p.refs[k].set(opt[k]); } if (Object.keys(opt).length) p.reset(); p.want = p.vis = true; let t = performance.now(); for (let i = 0; i < (at || 200); i++) { cancelAnimationFrame(p.sc.raf); p.sc.raf = 0; p.sc.last = t; t += 50; p.sc.paused = false; p.sc.frame(t); if (i % 4 === 0) await null; } p.want = false; p.sync(); }
      else { const s = document.createElement('div'); s.className = 'slot'; s.dataset.demo = id; c.append(s); CS.mountAll(c); }
      c.querySelectorAll('.d-ctl').forEach(x => x.remove());
      c.querySelectorAll('.demo').forEach(x => { x.style.margin = 0; });
    }
    return list.length;
  };
})();
