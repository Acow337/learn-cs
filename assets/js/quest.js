/* quest.js —— 「模拟面试」：面试官一问接一问，你选一个做法，看它上线以后会怎样
 *   CS.quest('演示 id', {
 *     title, intro,
 *     rounds: [{ q: '面试官的话', opts: [{ t: '你的做法', s: 2, big: '站牌上的大字', r: '上线以后发生了什么' }, …] }, …],
 *     end: '走完以后的一段话',
 *   });
 * s：2 稳 / 1 有代价 / 0 会出事，每一问只有一个 2。选项按「稳」在前写就行，显示时会打乱。
 * 每一问第一次点的算成绩，点过之后可以把别的选项也看一遍。 */
(() => {
  'use strict';
  const CS = window.CS, { el, inline } = CS;
  const G = [['会出事', 'red'], ['有代价', 'yellow'], ['稳', 'green']];
  /* 第一次的选项顺序由题目算出来，每次打开都一样；「再来一次」才随机 */
  const mix = (r, k) => { const a = [...r.opts]; let h = k * 7 + 3; for (const c of r.q) h = (h * 31 + c.charCodeAt(0)) >>> 0; for (let i = a.length - 1; i > 0; i--) { h = (h * 1103515245 + 12345) >>> 0; const j = (h >>> 8) % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  CS.quest = (id, q) => CS.demo(id, {
    type: 'widget', tag: '模拟面试', quest: true, title: q.title, rounds: q.rounds,
    intro: q.intro || '每一问先自己想好再点。点过之后，可以把其他选项也点开，看看会发生什么。',
    mount(root) {
      const best = r => r.opts.find(o => o.s === 2);
      let i = 0, got = [], order = q.rounds.map(mix), again = false;
      const draw = move => {
        root.textContent = '';
        const bar = el('ol.qz-bar', { 'aria-hidden': 'true' }, q.rounds.map((r, k) => el('li' + (k === i ? '.cur' : '') + (got[k] ? '.t-' + G[got[k].s][1] : ''))));
        if (i >= q.rounds.length) {
          const n = got.filter(o => o.s === 2).length;
          root.append(el('div.qz', bar,
            el('p.qz-end', el('b', q.rounds.length + ' 问里，' + n + ' 问选到了最稳的做法。'), el('span', { html: inline(q.end || '') })),
            el('p.qz-h', '把每一问的稳妥做法连起来，就是一份能扛住追问的回答：'),
            el('ol.qz-sum', q.rounds.map((r, k) => el('li', el('span', { html: inline(best(r).t) }), got[k].s === 2 ? null : el('small', { html: '你选的是：' + inline(got[k].t) })))),
            el('button.c-btn', { type: 'button', onclick: () => { i = 0; got = []; again = true; order = q.rounds.map(r => [...r.opts].sort(() => Math.random() - 0.5)); draw(true); } }, '再来一次')));
          return;
        }
        const r = q.rounds[i], out = el('div.qz-out', { 'aria-live': 'polite' });
        const list = el('div.qz-opts', order[i].map((o, k) => el('button', { type: 'button', 'aria-pressed': 'false', onclick: e => {
          if (!got[i]) { got[i] = o; bar.children[i].classList.add('t-' + G[o.s][1]); }
          [...list.children].forEach((b, j) => { b.setAttribute('aria-pressed', String(b === e.currentTarget)); b.className = 't-' + G[order[i][j].s][1]; });
          out.className = 'qz-out t-' + G[o.s][1];
          out.textContent = '';
          out.append(el('div.qz-board', el('b', o.big), el('span', G[o.s][0])), el('p', { html: inline(o.r) }));
        } }, el('i', String.fromCharCode(65 + k)), el('span', { html: inline(o.t) }))));
        const next = el('button.c-btn', { type: 'button', onclick: () => { if (got[i]) { i++; draw(true); } } }, i === q.rounds.length - 1 ? '看总结' : '下一问');
        const nav = el('div.qz-nav', el('span', '第 ' + (i + 1) + ' 问，共 ' + q.rounds.length + ' 问'), next);
        root.append(el('div.qz', bar, el('div.qz-ask', el('span.tag', '面试官'), el('p', { html: inline(r.q) })), list, out, nav));
        if (move && !again) root.querySelector('.qz-ask').scrollIntoView({ block: 'nearest', behavior: CS.reduced() ? 'auto' : 'smooth' });
        again = false;
      };
      draw(false);
    },
  });
})();
