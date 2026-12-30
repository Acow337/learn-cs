/* core.js —— 注册表、存储、工具函数、迷你 Markdown、代码高亮
 * 全站不依赖任何第三方库，双击 index.html 就能跑。 */
(() => {
  'use strict';

  const CS = (window.CS = {
    lines: [],
    chapters: [],
    byId: Object.create(null),
    demos: Object.create(null),
    fields: Object.create(null),
  });

  /* ---------- 注册 ---------- */
  CS.line = d => { CS.lines.push(d); return d; };
  CS.chapter = d => {
    d.code = d.line + String(d.no).padStart(2, '0');
    CS.chapters.push(d);
    CS.byId[d.id] = d;
    return d;
  };
  CS.demo = (id, d) => { d.id = id; CS.demos[id] = d; return d; };
  CS.field = (id, d) => { d.id = id; CS.fields[id] = d; return d; };

  /* ---------- 工具 ---------- */
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hash = s => {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = a => a[Math.floor(Math.random() * a.length)];

  /** el('div.cls#id', {attr, onclick, html}, ...children) */
  function el(sel, attrs, ...kids) {
    const m = sel.match(/^([a-z0-9]+)?((?:[.#][\w-]+)*)$/i);
    const e = document.createElement(m[1] || 'div');
    (m[2].match(/[.#][\w-]+/g) || []).forEach(t => (t[0] === '.' ? e.classList.add(t.slice(1)) : (e.id = t.slice(1))));
    if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'html') e.innerHTML = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    kids.flat(9).forEach(k => k != null && k !== false && e.append(k));
    return e;
  }

  /* ---------- 本地存储（被禁用时退回内存） ---------- */
  const mem = {};
  const store = {
    get(k, d) {
      try {
        const v = localStorage.getItem('cs:' + k);
        if (v != null) return JSON.parse(v);
      } catch (_) { /* ignore */ }
      return k in mem ? mem[k] : d;
    },
    set(k, v) {
      mem[k] = v;
      try { localStorage.setItem('cs:' + k, JSON.stringify(v)); } catch (_) { /* ignore */ }
    },
  };

  /* ---------- 代码高亮 ---------- */
  const KW = {
    java: 'abstract boolean break case catch class continue default do double else enum extends final finally float for if implements import instanceof int interface long new null private protected public return static super switch synchronized this throw throws try void volatile while true false var record',
    go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map nil package range return select struct switch type var true false make len append string int int64 byte error bool',
    js: 'async await break case catch class const continue default delete do else export extends finally for from function if import in instanceof let new null of return static super switch this throw try typeof undefined var void while yield true false',
    python: 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield self',
    c: 'break case char const continue default do double else enum extern float for goto if int long return short signed sizeof static struct switch typedef union unsigned void volatile while NULL uint32_t uint64_t',
    sql: 'select from where and or not in is null insert into values update set delete create table index unique primary key on join left right inner outer group by order having limit offset distinct as between like exists union all begin commit rollback start transaction for share lock mode alter add drop explain with consistent snapshot isolation level read committed uncommitted repeatable serializable session global show desc asc auto_increment engine default force using',
    bash: 'if then else fi for in do done while case esac function return export echo sudo',
    lua: 'local if then else elseif end function return for do while and or not nil true false in',
    yaml: 'true false null',
    nginx: 'server location upstream listen proxy_pass return limit_req_zone limit_req limit_conn proxy_set_header least_conn ip_hash hash weight',
    dockerfile: 'FROM RUN COPY ADD CMD ENTRYPOINT WORKDIR ENV EXPOSE USER AS ARG',
  };
  const CM = {
    sql: '--[^\\n]*|/\\*[\\s\\S]*?\\*/', lua: '--[^\\n]*', bash: '#\\s[^\\n]*', python: '#[^\\n]*', yaml: '#[^\\n]*', nginx: '#[^\\n]*', redis: '#[^\\n]*', dockerfile: '#[^\\n]*',
  };
  function highlight(code, lang) {
    if (lang === 'http') {
      return code.split('\n').map(l => {
        const m = l.match(/^([A-Za-z][\w-]*)(:\s)(.*)$/);
        if (/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|CONNECT|HTTP\/)/.test(l)) return '<b class="k">' + esc(l) + '</b>';
        if (/^\s*#/.test(l)) return '<i class="c">' + esc(l) + '</i>';
        return m ? '<span class="f">' + esc(m[1]) + '</span>' + m[2] + esc(m[3]) : esc(l);
      }).join('\n');
    }
    if (!KW[lang] && !CM[lang] && lang !== 'json') return esc(code);
    const kw = new Set((KW[lang] || '').split(' '));
    const ci = lang === 'sql';
    const cm = CM[lang] || '//[^\\n]*|/\\*[\\s\\S]*?\\*/';
    const re = new RegExp('(' + cm + ')|("(?:[^"\\\\\\n]|\\\\.)*"|\'(?:[^\'\\\\\\n]|\\\\.)*\')|(\\b0x[\\da-f]+\\b|\\b\\d+(?:\\.\\d+)?\\b)|([A-Za-z_]\\w*)(\\s*\\()?', 'gi');
    let out = '', last = 0, m;
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index));
      last = re.lastIndex;
      if (m[1]) out += '<i class="c">' + esc(m[1]) + '</i>';
      else if (m[2]) out += '<span class="s">' + esc(m[2]) + '</span>';
      else if (m[3]) out += '<span class="n">' + esc(m[3]) + '</span>';
      else {
        const w = m[4], isK = kw.has(ci ? w.toLowerCase() : w);
        out += (isK ? '<b class="k">' + w + '</b>' : m[5] ? '<span class="f">' + w + '</span>' : w) + esc(m[5] || '');
      }
    }
    return out + esc(code.slice(last));
  }

  /* ---------- 迷你 Markdown ----------
   * 行内：{代码}  **加粗**  ==荧光笔==  [文字](#章节id)
   * 块级：## / ### 标题、- 列表、1. 列表、| 表格 |、> 公式或引文、~~~lang 代码块、
   *       :::tip|warn|deep|case|key 标题 … :::  提示块、@demo id、@fields id
   */
  function liftCode(s, bag) {
    let out = '', i = 0;
    while (i < s.length) {
      if (s[i] === '{') {
        let d = 1, j = i + 1;
        while (j < s.length && d) { if (s[j] === '{') d++; else if (s[j] === '}') d--; j++; }
        if (!d) { bag.push(s.slice(i + 1, j - 1)); out += '\u0001' + (bag.length - 1) + '\u0002'; i = j; continue; }
      }
      out += s[i++];
    }
    return out;
  }
  const dropCode = (s, bag) => s.replace(/\u0001(\d+)\u0002/g, (_, n) => '<code>' + esc(bag[n]) + '</code>');
  function spans(s) {
    return s
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/==(.+?)==/g, '<mark>$1</mark>')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) =>
        u[0] === '#' ? '<a href="' + u + '">' + t + '</a>' : '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + t + '</a>');
  }
  function inline(s) {
    const bag = [];
    return dropCode(spans(liftCode(String(s), bag)), bag);
  }

  const NOTE = { tip: '记忆法', warn: '易错点', deep: '往深处挖', case: '实战', key: '关键结论', why: '为什么', think: '想一想', say: '开口说' };

  function md(src, ctx) {
    ctx = ctx || {};
    ctx.toc = ctx.toc || [];
    const L = String(src).replace(/\r/g, '').split('\n');
    let i = 0, out = '';
    const isBlock = l => /^(#{2,4}\s|~~~|:::|@\w+\s|\||>\s|\s*[-]\s|\s*\d+\.\s|<)/.test(l);

    function list(ind) {
      const ord = /^\s*\d+\./.test(L[i]);
      let h = ord ? '<ol>' : '<ul>';
      while (i < L.length) {
        const m = L[i].match(/^(\s*)([-]|\d+\.)\s+(.*)$/);
        if (!m || m[1].length < ind) break;
        if (m[1].length > ind) { h = h.replace(/<\/li>$/, '') + list(m[1].length) + '</li>'; continue; }
        let t = m[3]; i++;
        while (i < L.length && L[i].trim() && !/^\s*([-]|\d+\.)\s/.test(L[i]) && /^\s+/.test(L[i])) t += ' ' + L[i++].trim();
        h += '<li>' + inline(t) + '</li>';
      }
      return h + (ord ? '</ol>' : '</ul>');
    }

    while (i < L.length) {
      const l = L[i];
      let m;
      if (!l.trim()) { i++; continue; }
      if ((m = l.match(/^~~~(\S*)\s*(.*)$/))) {
        const buf = []; i++;
        while (i < L.length && !/^~~~\s*$/.test(L[i])) buf.push(L[i++]);
        i++;
        out += '<div class="code">' + (m[2] ? '<div class="code-t">' + esc(m[2]) + '</div>' : '') +
          '<pre><code class="l-' + m[1] + '">' + highlight(buf.join('\n'), m[1]) + '</code></pre></div>';
        continue;
      }
      if ((m = l.match(/^(#{2,4})\s+(.*)$/))) {
        const lv = m[1].length, raw = m[2];
        if (lv === 2) {
          const x = String.fromCharCode(65 + ctx.toc.length);
          ctx.toc.push({ x, id: 's-' + x.toLowerCase(), t: raw.replace(/[{}*=]/g, '') });
          out += '<h2 id="s-' + x.toLowerCase() + '"><i>' + x + '</i><span>' + inline(raw) + '</span></h2>';
        } else out += '<h' + lv + '>' + inline(raw) + '</h' + lv + '>';
        i++; continue;
      }
      if ((m = l.match(/^@(\w+)\s+(\S+)/))) {
        out += m[1] === 'demo' ? '<div class="slot" data-demo="' + m[2] + '"></div>' : '<div class="slot" data-fields="' + m[2] + '"></div>';
        i++; continue;
      }
      if ((m = l.match(/^:::(\w+)\s*(.*)$/))) {
        const buf = []; let d = 1; i++;
        while (i < L.length) {
          if (/^:::\w/.test(L[i])) d++;
          else if (/^:::\s*$/.test(L[i]) && !--d) break;
          buf.push(L[i++]);
        }
        i++;
        const k = m[1], inner = buf.join('\n');
        if (k === 'cols') {
          out += '<div class="cols">' + inner.split(/^---$/m).map(p => '<div>' + md(p, { toc: [] }) + '</div>').join('') + '</div>';
        } else if (k === 'deep') {
          out += '<details class="note n-deep"><summary><span class="tag">' + NOTE.deep + '</span>' + inline(m[2]) + '</summary><div>' + md(inner, { toc: [] }) + '</div></details>';
        } else {
          out += '<aside class="note n-' + k + '"><div class="note-h"><span class="tag">' + (NOTE[k] || k) + '</span>' + (m[2] ? '<b>' + inline(m[2]) + '</b>' : '') + '</div>' + md(inner, { toc: [] }) + '</aside>';
        }
        continue;
      }
      if (l[0] === '|') {
        const bag = [], rows = [];
        while (i < L.length && L[i][0] === '|') rows.push(liftCode(L[i++], bag));
        const cells = r => r.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map(c => dropCode(spans(c.trim()), bag));
        const hasHead = rows[1] && /^\|[\s:|-]+$/.test(rows[1]);
        let h = '<div class="tbl"><table>';
        if (hasHead) h += '<thead><tr>' + cells(rows[0]).map(c => '<th>' + c + '</th>').join('') + '</tr></thead>';
        h += '<tbody>' + rows.slice(hasHead ? 2 : 0).map(r => '<tr>' + cells(r).map(c => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>';
        out += h; continue;
      }
      if ((m = l.match(/^(\s*)([-]|\d+\.)\s/))) { out += list(m[1].length); continue; }
      if (/^>\s/.test(l)) {
        const buf = [];
        while (i < L.length && /^>\s/.test(L[i])) buf.push(inline(L[i++].slice(2)));
        out += '<blockquote>' + buf.join('<br>') + '</blockquote>'; continue;
      }
      if (l[0] === '<') {
        const buf = [];
        while (i < L.length && L[i].trim()) buf.push(L[i++]);
        out += buf.join('\n'); continue;
      }
      const buf = [l]; i++;
      while (i < L.length && L[i].trim() && !isBlock(L[i])) buf.push(L[i++]);
      out += '<p>' + inline(buf.join('\n').replace(/([\u4e00-\u9fff，。；：、！？）」])\n(?=[\u4e00-\u9fff（「{*=])/g, '$1').replace(/\n/g, ' ')) + '</p>';
    }
    return out;
  }

  /* ---------- 复习排期：简化版间隔重复 ---------- */
  const DAY = 864e5;
  const GAP = [0, 1, 3, 7, 15, 30, 60];
  const srs = {
    all: () => store.get('cards', {}),
    get: id => srs.all()[id],
    /** r: 0 不会 / 1 模糊 / 2 会 */
    rate(id, r) {
      const a = srs.all(), c = a[id] || { lv: 0, n: 0 };
      c.n++;
      if (r === 0) { c.lv = 0; c.due = Date.now() + 10 * 6e4; }
      else if (r === 1) { c.lv = Math.max(1, Math.min(c.lv, 2)); c.due = Date.now() + DAY; }
      else { c.lv = Math.min(GAP.length - 1, c.lv + 1); c.due = Date.now() + GAP[c.lv] * DAY; }
      c.last = Date.now(); c.r = r;
      a[id] = c;
      store.set('cards', a);
      return c;
    },
    due: () => { const t = Date.now(); return Object.entries(srs.all()).filter(([, c]) => c.due <= t).map(([k]) => k); },
  };
  /** 每条「拷打」对应一张卡片，id 由问题文本算出，改顺序不会丢进度 */
  CS.cards = () => {
    if (!CS._cards) {
      CS._cards = [];
      CS.chapters.forEach(ch => (ch.qa || []).forEach(q => CS._cards.push({ id: ch.id + ':' + hash(q.q), ch, q })));
    }
    return CS._cards;
  };

  Object.assign(CS, { esc, hash, clamp, rnd, pick, el, store, highlight, inline, md, srs, reduced: () => matchMedia('(prefers-reduced-motion: reduce)').matches });
})();
