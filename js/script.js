/* Исполнитель скриптов индикаторов и стратегий: основная часть языка Pine Script (версии 4–5).
   Script.compile(текст) разбирает скрипт, Script.test(...) торгует по нему на свечах.
   Без доступа к странице, код посетителя не превращается в JavaScript: его проверяет test-tester.js. */
(function (root) {
  'use strict';
  const Core = root.Core || require('./core.js');
  const FEE = Core.FEE, START = 10000;

  class ScriptError extends Error { constructor(msg, line) { super(line ? `Строка ${line}: ${msg}` : msg); this.line = line; } }
  const fail = (msg, line) => { throw new ScriptError(msg, line); };

  // ---------- разбор текста на слова ----------
  const WORD = /[A-Za-z_\u0400-\u04FF][\w\u0400-\u04FF]*/y;
  const NUMBER = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
  const OPS = ['=>', ':=', '+=', '-=', '*=', '/=', '%=', '==', '!=', '<=', '>=', '+', '-', '*', '/', '%', '<', '>', '=', '?', ':', ',', '(', ')', '[', ']', '.'];
  const JOIN_AFTER = new Set(['+', '-', '*', '/', '%', '<', '>', '==', '!=', '<=', '>=', '=', ':=', '?', ':', ',', 'and', 'or', 'not']);
  const JOIN_BEFORE = new Set(['+', '*', '/', '%', '<', '>', '==', '!=', '<=', '>=', '?', ':', ',', 'and', 'or', ')', ']']);
  const OPENERS = new Set(['if', 'for', 'while', 'switch', 'else']);

  function lineTokens(text, line) {
    const out = []; let p = 0;
    while (p < text.length) {
      const c = text[p];
      if (/\s/.test(c)) { p++; continue; }
      if (c === '/' && text[p + 1] === '/') break;
      if (c === '"' || c === "'") {
        let q = p + 1, s = '';
        while (q < text.length && text[q] !== c) { if (text[q] === '\\') q++; s += text[q++]; }
        if (q >= text.length) fail('не закрыта кавычка', line);
        out.push({ k: 'str', v: s, line }); p = q + 1; continue;
      }
      if (c === '#') { const m = /^#[0-9a-fA-F]{6,8}/.exec(text.slice(p)); if (!m) fail('непонятный цвет', line); out.push({ k: 'str', v: m[0], line }); p += m[0].length; continue; }
      NUMBER.lastIndex = p; let m = NUMBER.exec(text);
      if (m) { out.push({ k: 'num', v: +m[0], line }); p += m[0].length; continue; }
      WORD.lastIndex = p; m = WORD.exec(text);
      if (m) { out.push({ k: 'id', v: m[0], line }); p += m[0].length; continue; }
      const op = OPS.find(o => text.startsWith(o, p));
      if (!op) fail(`непонятный знак «${c}»`, line);
      out.push({ k: 'op', v: op, line }); p += op.length;
    }
    return out;
  }

  function tokenize(src) {
    const logical = []; let depth = 0;
    src.replace(/\r\n?/g, '\n').replace(/[\u00a0\u2007\u202f]/g, ' ').replace(/[“”]/g, '"').split('\n').forEach((raw, n) => {
      const toks = lineTokens(raw, n + 1); if (!toks.length) return;
      const indent = raw.match(/^\s*/)[0].replace(/\t/g, '    ').length, prev = logical[logical.length - 1];
      const tail = prev && prev.toks[prev.toks.length - 1];
      const opener = prev && (tail.v === '=>' || prev.toks.some(t => t.k === 'id' && OPENERS.has(t.v)));
      const joins = prev && (depth > 0 || (tail.k !== 'str' && JOIN_AFTER.has(tail.v)) || (toks[0].k !== 'str' && JOIN_BEFORE.has(toks[0].v)) || (indent > prev.indent && !opener));
      if (joins) prev.toks.push(...toks); else logical.push({ indent, toks });
      for (const t of toks) if (t.k === 'op') { if (t.v === '(' || t.v === '[') depth++; else if (t.v === ')' || t.v === ']') depth--; }
      if (depth < 0) fail('лишняя закрывающая скобка', n + 1);
    });
    if (depth > 0) fail('не закрыта скобка', logical[logical.length - 1].toks[0].line);
    const out = [], stack = [logical.length ? logical[0].indent : 0];
    for (const { indent, toks } of logical) {
      const line = toks[0].line;
      if (indent > stack[stack.length - 1]) { stack.push(indent); out.push({ k: 'in', line }); }
      while (indent < stack[stack.length - 1] && stack.length > 1) { stack.pop(); out.push({ k: 'out', line }); }
      out.push(...toks, { k: 'nl', line });
    }
    while (stack.length > 1) { stack.pop(); out.push({ k: 'out' }); }
    out.push({ k: 'end' });
    return out;
  }

  // ---------- дерево ----------
  const TYPES = new Set(['var', 'varip', 'const', 'series', 'simple', 'input', 'float', 'int', 'bool', 'string', 'color', 'label', 'line', 'box', 'table', 'linefill', 'polyline', 'array']);
  const ASSIGN = new Set(['=', ':=', '+=', '-=', '*=', '/=', '%=']);
  function parse(toks) {
    let p = 0, uid = 0;
    const is = (v, d = 0) => { const t = toks[p + d]; return t && (t.k === 'op' || t.k === 'id') && t.v === v; };
    const eat = v => (is(v) ? toks[p++] : null);
    const show = t => (!t || t.k === 'end' ? 'конец скрипта' : t.k === 'nl' ? 'конец строки' : t.k === 'in' || t.k === 'out' ? 'отступ' : `«${t.v}»`);
    const need = v => eat(v) || fail(`ожидалось «${v}», а стоит ${show(toks[p])}`, toks[p].line);
    const node = (type, x) => ({ type, id: ++uid, line: toks[Math.min(p, toks.length - 1)].line, ...x });
    const ident = () => (toks[p].k === 'id' ? toks[p++].v : fail(`ожидалось имя, а стоит ${show(toks[p])}`, toks[p].line));

    /* Конец типа, который начинается с q: float, float[], array<float>. Не тип — тот же q. */
    function typeEnd(q) {
      const op = (n, v) => toks[n] && toks[n].k === 'op' && toks[n].v === v, from = q;
      if (toks[q].k !== 'id' || !TYPES.has(toks[q].v)) return from;
      const list = toks[q++].v === 'array';
      if (op(q, '<')) { q = generic(q); if (q < 0) return from; } else if (list) return from;
      if (op(q, '[') && op(q + 1, ']')) q += 2;
      return toks[q] && toks[q].k === 'id' ? q : from;
    }
    function generic(q) { // <float> или <chart.point>
      do { q++; if (!toks[q] || toks[q].k !== 'id') return -1; q++; } while (toks[q].k === 'op' && toks[q].v === '.');
      return toks[q].k === 'op' && toks[q].v === '>' ? q + 1 : -1;
    }

    function block() {
      if (toks[p].k === 'nl') p++;
      if (toks[p].k !== 'in') fail('ожидался блок с отступом', toks[p].line);
      p++; const body = [];
      while (toks[p].k !== 'out' && toks[p].k !== 'end') body.push(...statement());
      if (toks[p].k === 'out') p++;
      return body;
    }
    const endLine = () => { if (toks[p].k === 'nl') p++; else if (toks[p].k !== 'out' && toks[p].k !== 'end') fail(`лишнее в строке: ${show(toks[p])}`, toks[p].line); };
    const BLOCKY = new Set(['if', 'for', 'each', 'while', 'switch']);

    function statement() {
      const out = [];
      do {
        const s = simple(); out.push(s);
        if (s.ended) return out;
      } while (eat(','));
      endLine();
      return out;
    }
    function isFunction() {
      if (toks[p].k !== 'id' || !is('(', 1)) return false;
      let d = 0, q = p + 1;
      for (; toks[q].k !== 'nl' && toks[q].k !== 'end'; q++) {
        if (toks[q].k !== 'op') continue;
        if (toks[q].v === '(') d++; else if (toks[q].v === ')' && --d === 0) break;
      }
      return toks[q + 1] && toks[q + 1].k === 'op' && toks[q + 1].v === '=>';
    }
    function valueOf(s) { s.value = expr(); if (BLOCKY.has(s.value.type)) s.ended = true; return s; }
    function simple() {
      const t = toks[p];
      if (t.k === 'id') {
        if (t.v === 'import' || t.v === 'export' || t.v === 'type' || t.v === 'method') {
          const n = toks[p + 1]; if (n && n.k === 'id') fail(`«${t.v}» здесь не поддерживается`, t.line);
        }
        if (t.v === 'break' || t.v === 'continue') { p++; return node(t.v); }
        if (isFunction()) {
          const s = node('func', { name: ident(), params: [] }); need('(');
          while (!is(')')) {
            for (let q; (q = typeEnd(p)) !== p;) p = q;
            const a = { name: ident() }; if (eat('=')) a.def = expr();
            s.params.push(a); if (!eat(',')) break;
          }
          need(')'); need('=>');
          if (toks[p].k === 'nl') { s.body = block(); s.ended = true; }
          else { s.body = []; do { s.body.push(simple()); } while (eat(',')); if (s.body[s.body.length - 1].ended) s.ended = true; }
          return s;
        }
        let q = p, keep = false;
        for (let r; (r = typeEnd(q)) !== q; q = r) if (toks[q].v === 'var' || toks[q].v === 'varip') keep = true;
        if (toks[q].k === 'id' && toks[q + 1].k === 'op' && ASSIGN.has(toks[q + 1].v)) {
          p = q; const name = ident(), op = toks[p++].v;
          return valueOf(node(op === '=' ? 'decl' : 'set', { name, op, keep }));
        }
        if (q > p) fail('не удалось разобрать объявление', t.line);
      }
      if (t.k === 'op' && t.v === '[') {
        let q = p + 1; while (toks[q].k === 'id' && toks[q + 1].v === ',') q += 2;
        if (toks[q].k === 'id' && toks[q + 1].v === ']' && toks[q + 2].v === '=') {
          p++; const s = node('tuple', { names: [] });
          do s.names.push(ident()); while (eat(','));
          need(']'); need('='); return valueOf(s);
        }
      }
      return valueOf(node('expr', {}));
    }

    const expr = () => {
      if (is('if')) {
        p++; const s = node('if', { cond: ternary(), then: null, other: null }); s.then = block();
        if (eat('else')) s.other = is('if') ? [{ type: 'expr', value: expr(), line: s.line }] : block();
        return s;
      }
      if (is('for')) {
        p++;
        if (is('[') || is('in', 1)) {
          const s = node('each', { names: [] });
          if (eat('[')) { do s.names.push(ident()); while (eat(',')); need(']'); if (s.names.length !== 2) fail('в «for [номер, значение] in …» нужны два имени', s.line); } else s.names.push(ident());
          need('in'); s.list = ternary(); s.body = block(); return s;
        }
        const s = node('for', { name: ident() }); need('='); s.from = ternary(); need('to'); s.to = ternary(); if (eat('by')) s.by = ternary(); s.body = block(); return s;
      }
      if (is('while')) { p++; const s = node('while', { cond: ternary() }); s.body = block(); return s; }
      if (is('switch')) {
        p++; const s = node('switch', { subject: toks[p].k === 'nl' ? null : ternary(), arms: [] });
        if (toks[p].k === 'nl') p++; if (toks[p].k !== 'in') fail('в switch нужны строки с отступом', toks[p].line); p++;
        while (toks[p].k !== 'out' && toks[p].k !== 'end') {
          const a = { cond: is('=>') ? null : ternary() }; need('=>');
          if (toks[p].k === 'nl') a.body = block(); else a.body = statement();
          s.arms.push(a);
        }
        if (toks[p].k === 'out') p++;
        return s;
      }
      return ternary();
    };
    function ternary() {
      const c = binary(0); if (!eat('?')) return c;
      const a = ternary(); need(':'); return node('cond', { c, a, b: ternary() });
    }
    const LEVELS = [['or'], ['and'], ['==', '!='], ['<', '>', '<=', '>='], ['+', '-'], ['*', '/', '%']];
    function binary(l) {
      if (l === LEVELS.length) return unary();
      let a = binary(l + 1);
      for (;;) { const op = LEVELS[l].find(o => is(o)); if (!op) return a; p++; a = node('bin', { op, a, b: binary(l + 1) }); }
    }
    function unary() { for (const op of ['-', '+', 'not']) if (eat(op)) return node('un', { op, a: unary() }); return postfix(); }
    function callArgs() {
      need('('); const args = [], named = Object.create(null);
      while (!is(')')) {
        if (toks[p].k === 'id' && is('=', 1)) { const n = ident(); p++; named[n] = expr(); } else args.push(expr());
        if (!eat(',')) break;
      }
      need(')'); return { args, named };
    }
    function postfix() {
      let e = primary();
      for (;;) {
        if (is('[')) { p++; const n = ternary(); need(']'); e = node('past', { a: e, n }); }
        else if (is('.') && e.type === 'name') { p++; e = node('name', { name: e.name + '.' + ident() }); }
        else if (is('.') && toks[p + 1].k === 'id' && is('(', 2)) { p++; const m = ident(); e = node('method', { a: e, m, ...callArgs() }); }
        else if (is('<') && e.type === 'name' && /^(array|matrix|map)\.new$/.test(e.name) && generic(p) > 0) p = generic(p);
        else if (is('(') && e.type === 'name') e = node('call', { name: e.name, ...callArgs() });
        else return e;
      }
    }
    function primary() {
      const t = toks[p];
      if (t.k === 'num' || t.k === 'str') { p++; return node('const', { v: t.v }); }
      if (eat('(')) { const e = expr(); need(')'); return e; }
      if (eat('[')) { const items = []; do items.push(expr()); while (eat(',')); need(']'); return node('list', { items }); }
      if (t.k === 'id') { p++; return t.v === 'true' ? node('const', { v: true }) : t.v === 'false' ? node('const', { v: false }) : node('name', { name: t.v }); }
      return fail(`здесь не ожидалось ${show(t)}`, t.line);
    }
    const body = [];
    while (toks[p].k !== 'end') body.push(...statement());
    return body;
  }

  // ---------- состояние запуска ----------
  let R = null; // текущий запуск: свечи k, номер свечи i, глобальные переменные g
  const N = NaN, ok = x => typeof x === 'number' && x === x;
  const truthy = v => v === true || (typeof v === 'number' && v === v && v !== 0);
  const isNa = x => x == null || x !== x;
  const len = (n, what = 'длина') => { n = Math.round(n); if (!(n >= 1)) fail(`${what} индикатора должна быть больше нуля`); return Math.min(n, 5000); };
  const sub = (s, k) => s[k] || (s[k] = {});
  /* Окно последних n значений. */
  function win(s, x, n) { const b = s.b || (s.b = []); b.push(x); if (b.length > 2 * n + 50) b.splice(0, b.length - n - 1); return b; }
  const last = (b, j) => b[b.length - 1 - j];

  const T = {
    sma(s, x, n) { n = len(n); const b = win(s, x, n); if (b.length < n) return N; let q = 0; for (let j = 0; j < n; j++) q += last(b, j); return q / n; },
    smooth(s, x, n, a) { // общая часть EMA и RMA: начинается со среднего первых n значений
      if (!ok(x)) return s.e === undefined ? N : s.e;
      if (s.e === undefined) { const b = s.a || (s.a = []); b.push(x); if (b.length < n) return N; s.e = b.reduce((p, q) => p + q, 0) / n; } else s.e += a * (x - s.e);
      return s.e;
    },
    ema: (s, x, n) => (n = len(n), T.smooth(s, x, n, 2 / (n + 1))),
    rma: (s, x, n) => (n = len(n), T.smooth(s, x, n, 1 / n)),
    wma(s, x, n) { n = len(n); const b = win(s, x, n); if (b.length < n) return N; let q = 0; for (let j = 0; j < n; j++) q += last(b, j) * (n - j); return q / (n * (n + 1) / 2); },
    hma: (s, x, n) => T.wma(sub(s, 'c'), 2 * T.wma(sub(s, 'a'), x, Math.max(1, Math.floor(n / 2))) - T.wma(sub(s, 'b'), x, n), Math.max(1, Math.floor(Math.sqrt(n)))),
    swma(s, x) { const b = win(s, x, 4); return b.length < 4 ? N : (last(b, 3) + 2 * last(b, 2) + 2 * last(b, 1) + last(b, 0)) / 6; },
    vwma: (s, x, n) => T.sma(sub(s, 'a'), x * R.k[R.i].v, n) / T.sma(sub(s, 'b'), R.k[R.i].v, n),
    alma(s, x, n, off = 0.85, sig = 6) { n = len(n); const b = win(s, x, n); if (b.length < n) return N; const m = off * (n - 1), w = n / sig; let q = 0, z = 0; for (let j = 0; j < n; j++) { const e = Math.exp(-((j - m) ** 2) / (2 * w * w)); q += e * last(b, n - 1 - j); z += e; } return q / z; },
    stdev(s, x, n) { n = len(n); const b = win(s, x, n); if (b.length < n) return N; let m = 0, q = 0; for (let j = 0; j < n; j++) m += last(b, j); m /= n; for (let j = 0; j < n; j++) q += (last(b, j) - m) ** 2; return Math.sqrt(q / n); },
    dev(s, x, n) { n = len(n); const b = win(s, x, n); if (b.length < n) return N; let m = 0, q = 0; for (let j = 0; j < n; j++) m += last(b, j); m /= n; for (let j = 0; j < n; j++) q += Math.abs(last(b, j) - m); return q / n; },
    linreg(s, x, n, off = 0) { n = len(n); const b = win(s, x, n); if (b.length < n) return N; let sx = 0, sy = 0, xy = 0, xx = 0; for (let j = 0; j < n; j++) { const y = last(b, n - 1 - j); sx += j; sy += y; xy += j * y; xx += j * j; } const d = n * xx - sx * sx, m = d ? (n * xy - sx * sy) / d : 0; return (sy - m * sx) / n + m * (n - 1 - off); },
    edge(s, x, n, sign, bars) { n = len(n); const b = win(s, x, n); if (b.length < n) return N; let e = 0; for (let j = 1; j < n; j++) if (!(sign * last(b, j) <= sign * last(b, e))) e = j; return bars ? -e : last(b, e); },
    change(s, x, n = 1) { n = len(n); const b = win(s, x, n + 1); if (b.length <= n) return typeof x === 'boolean' ? false : N; const y = last(b, n); return typeof x === 'boolean' ? x !== y : x - y; },
    was(s, x, n) { n = len(n); const b = win(s, x, n + 1); return b.length > n ? last(b, n) : N; },
    over(s, a, b) { const r = ok(s.x) && ok(s.y) && a > b && s.x <= s.y; s.x = a; s.y = b; return r; },
    tr() { const c = R.k[R.i], p = R.i ? R.k[R.i - 1].c : c.c; return R.i ? Math.max(c.h - c.l, Math.abs(c.h - p), Math.abs(c.l - p)) : c.h - c.l; },
    rsi(s, x, n) { const d = ok(s.p) ? x - s.p : N; s.p = x; const u = T.rma(sub(s, 'u'), Math.max(d, 0), n), w = T.rma(sub(s, 'd'), Math.max(-d, 0), n); return ok(u) && ok(w) ? (u + w === 0 ? 50 : 100 * u / (u + w)) : N; },
    macd(s, x, f, l, n) { const m = T.ema(sub(s, 'f'), x, f) - T.ema(sub(s, 'l'), x, l), g = T.ema(sub(s, 'g'), m, n); return [m, g, m - g]; },
    bb(s, x, n, k) { const m = T.sma(sub(s, 'm'), x, n), d = k * T.stdev(sub(s, 'd'), x, n); return [m, m + d, m - d]; },
    supertrend(s, f, n) {
      const c = R.k[R.i], a = T.rma(sub(s, 'a'), T.tr(), n), mid = (c.h + c.l) / 2, pc = R.i ? R.k[R.i - 1].c : c.c;
      if (!ok(a)) return [N, 1];
      let up = mid + f * a, lo = mid - f * a;
      if (s.up !== undefined) { if (!(up < s.up || pc > s.up)) up = s.up; if (!(lo > s.lo || pc < s.lo)) lo = s.lo; }
      const dir = s.dir === undefined ? 1 : s.dir === 1 ? (c.c > up ? -1 : 1) : c.c < lo ? 1 : -1;
      Object.assign(s, { up, lo, dir }); return [dir === -1 ? lo : up, dir];
    },
    dmi(s, n, m) {
      const c = R.k[R.i], q = R.i ? R.k[R.i - 1] : null, up = q ? c.h - q.h : N, dn = q ? q.l - c.l : N;
      const t = T.rma(sub(s, 't'), q ? T.tr() : N, n), p = 100 * T.rma(sub(s, 'p'), q ? (up > dn && up > 0 ? up : 0) : N, n) / t, w = 100 * T.rma(sub(s, 'w'), q ? (dn > up && dn > 0 ? dn : 0) : N, n) / t;
      return [p, w, 100 * T.rma(sub(s, 'x'), Math.abs(p - w) / (p + w || 1), m)];
    },
    sar(s, st, inc, max) {
      const c = R.k[R.i], p = R.k[R.i - 1], pp = R.k[R.i - 2]; if (!p) return N;
      if (s.v === undefined) { s.up = c.c > p.c; s.v = s.up ? Math.min(p.l, c.l) : Math.max(p.h, c.h); s.e = s.up ? c.h : c.l; s.a = st; return s.v; }
      let v = s.v + s.a * (s.e - s.v);
      v = s.up ? Math.min(v, p.l, pp ? pp.l : p.l) : Math.max(v, p.h, pp ? pp.h : p.h);
      if (s.up ? c.l < v : c.h > v) { v = s.up ? Math.max(s.e, c.h) : Math.min(s.e, c.l); s.up = !s.up; s.e = s.up ? c.h : c.l; s.a = st; }
      else if (s.up ? c.h > s.e : c.l < s.e) { s.e = s.up ? c.h : c.l; s.a = Math.min(max, s.a + inc); }
      return s.v = v;
    },
    pivot(s, x, l, r, sign) { l = len(l); r = len(r); const b = win(s, x, l + r + 1); if (b.length < l + r + 1) return N; const m = last(b, r); for (let j = 0; j <= l + r; j++) if (j !== r && !(j < r ? sign * last(b, j) < sign * m : sign * last(b, j) <= sign * m)) return N; return m; },
    vwap(s, x) { const c = R.k[R.i], d = Math.floor(c.t / 864e5); if (d !== s.d) { s.d = d; s.p = 0; s.q = 0; } s.p += x * c.v; s.q += c.v; return s.q ? s.p / s.q : N; },
    sum(s, x, n) { return T.sma(s, x, n) * len(n); },
    cum(s, x) { s.c = (s.c || 0) + (ok(x) ? x : 0); return s.c; },
    mfi(s, x, n) { const d = ok(s.p) ? x - s.p : 0, v = R.k[R.i].v; s.p = x; const u = T.sum(sub(s, 'u'), d > 0 ? v * x : 0, n), w = T.sum(sub(s, 'd'), d < 0 ? v * x : 0, n); return u + w === 0 ? 50 : 100 * u / (u + w); }
  };

  const ser = { open: c => c.o, high: c => c.h, low: c => c.l, close: c => c.c, volume: c => c.v, hl2: c => (c.h + c.l) / 2, hlc3: c => (c.h + c.l + c.c) / 3, ohlc4: c => (c.o + c.h + c.l + c.c) / 4, hlcc4: c => (c.h + c.l + 2 * c.c) / 4, time: c => c.t };
  const bar = f => f(R.k[R.i]);
  const date = f => (t => f(new Date(t)));
  const DATE = { year: date(d => d.getUTCFullYear()), month: date(d => d.getUTCMonth() + 1), dayofmonth: date(d => d.getUTCDate()), dayofweek: date(d => d.getUTCDay() + 1), hour: date(d => d.getUTCHours()), minute: date(d => d.getUTCMinutes()), second: date(d => d.getUTCSeconds()) };

  // ---------- массивы, линии и боксы ----------
  const MAX_LIST = 100000, OPS_MAX = 6e7;
  const work = (n, line) => { const was = R.ops; R.ops += n; if (R.ops > OPS_MAX || ((was ^ R.ops) > 1e6 && Date.now() - R.t0 > 20000)) fail('скрипт выполняется слишком долго: проверьте циклы и размер массивов или возьмите период покороче', line); };
  class List { constructor(a, part) { this.a = a; this.part = part; work(a.length >> 1); } toString() { return '[' + this.a.map(show).join(', ') + ']'; } }
  class Shape { constructor(kind, x) { this.kind = kind; Object.assign(this, x); } toString() { return this.kind; } }
  const show = x => (isNa(x) ? 'NaN' : String(x));
  const cheap = x => { if (!(x instanceof List)) fail(isNa(x) ? 'массив ещё не создан' : 'здесь нужен массив'); return x.a; };
  const list = x => { const a = cheap(x); work(a.length >> 3); return a; };
  const edit = x => { const a = cheap(x); if (x.part) fail('менять часть массива (array.slice) нельзя, сделайте копию через array.copy'); return a; };
  const item = x => (x instanceof List || Array.isArray(x) ? fail('массив внутри массива не поддерживается') : x === undefined ? N : x);
  const room = a => { if (a.length >= MAX_LIST) fail(`в массиве может быть не больше ${MAX_LIST} значений`); };
  const place = (a, i, end = 0) => { const n = Math.trunc(i), j = n < 0 ? n + a.length : n; if (!(j >= 0 && j < a.length + end)) fail(`в массиве ${a.length} знач., а запрошен номер ${show(i)} (счёт идёт с нуля)`); return j; };
  const nums = x => list(x).filter(ok), up = (p, q) => (p < q ? -1 : p > q ? 1 : 0), sorted = x => nums(x).sort(up);
  const mean = a => (a.length ? a.reduce((p, q) => p + q, 0) / a.length : N);
  const spread = (a, biased = true) => { const m = mean(a), d = a.length - (truthy(biased) ? 0 : 1); return d > 0 ? a.reduce((p, q) => p + (q - m) ** 2, 0) / d : N; };
  const created = (n = 0, v = N) => { n = Math.trunc(n); if (!(n >= 0 && n <= MAX_LIST)) fail(`размер массива должен быть от 0 до ${MAX_LIST}`); return new List(new Array(n).fill(item(v))); };
  const ends = (x, last) => { const a = cheap(x); return a.length ? a[last ? a.length - 1 : 0] : fail('массив пустой'); };
  const falling = o => o === 'order.descending' || o === false;
  /* Место значения в упорядоченном массиве: первое не меньше v. */
  const lower = (a, v) => { let l = 0, h = a.length; while (l < h) { const m = (l + h) >> 1; if (a[m] < v) l = m + 1; else h = m; } return l; };
  const LIST = {
    new: ['size,initial_value', (s, n, v) => created(n, v)], from: ['', (s, ...a) => new List(a.map(item))],
    size: ['id', (s, x) => cheap(x).length], get: ['id,index', (s, x, i) => { const a = cheap(x); return a[place(a, i)]; }], set: ['id,index,value', (s, x, i, v) => { const a = edit(x); a[place(a, i)] = item(v); }],
    push: ['id,value', (s, x, v) => { const a = edit(x); room(a); a.push(item(v)); }], unshift: ['id,value', (s, x, v) => { const a = edit(x); room(a); a.unshift(item(v)); }], insert: ['id,index,value', (s, x, i, v) => { const a = edit(x); room(a); a.splice(place(a, i, 1), 0, item(v)); }],
    pop: ['id', (s, x) => (ends(x), edit(x).pop())], shift: ['id', (s, x) => (ends(x), edit(x).shift())], remove: ['id,index', (s, x, i) => { const a = edit(x); return a.splice(place(a, i), 1)[0]; }], clear: ['id', (s, x) => { edit(x).length = 0; }],
    first: ['id', (s, x) => ends(x)], last: ['id', (s, x) => ends(x, true)], copy: ['id', (s, x) => new List([...list(x)])],
    concat: ['id1,id2', (s, x, y) => { const a = edit(x), b = list(y); if (a.length + b.length > MAX_LIST) fail(`в массиве может быть не больше ${MAX_LIST} значений`); x.a = a.concat(b); work(x.a.length >> 1); return x; }],
    slice: ['id,index_from,index_to', (s, x, i, j) => { const a = list(x), p = place(a, i, 1), q = place(a, j, 1); if (p > q) fail('начало среза больше конца'); return new List(a.slice(p, q), true); }],
    fill: ['id,value,index_from,index_to', (s, x, v, i = 0, j) => { const a = edit(x); a.fill(item(v), place(a, i, 1), isNa(j) ? a.length : place(a, j, 1)); }],
    join: ['id,separator', (s, x, d = ',') => list(x).map(show).join(String(d)).slice(0, 4096)], reverse: ['id', (s, x) => { edit(x).reverse(); }],
    sort: ['id,order', (s, x, o) => { const a = edit(x); work(a.length); a.sort((p, q) => (isNa(p) ? (isNa(q) ? 0 : 1) : isNa(q) ? -1 : falling(o) ? up(q, p) : up(p, q))); }],
    sort_indices: ['id,order', (s, x, o) => { const a = list(x); work(a.length); return new List(a.map((v, i) => i).sort((p, q) => (falling(o) ? up(a[q], a[p]) : up(a[p], a[q])))); }],
    includes: ['id,value', (s, x, v) => list(x).includes(v)], indexof: ['id,value', (s, x, v) => list(x).indexOf(v)], lastindexof: ['id,value', (s, x, v) => list(x).lastIndexOf(v)],
    max: ['id,nth', (s, x, n = 0) => { const a = n ? sorted(x) : nums(x); return n ? a[a.length - 1 - n] ?? N : a.length ? a.reduce((p, q) => (q > p ? q : p)) : N; }], min: ['id,nth', (s, x, n = 0) => { const a = n ? sorted(x) : nums(x); return n ? a[n] ?? N : a.length ? a.reduce((p, q) => (q < p ? q : p)) : N; }],
    sum: ['id', (s, x) => nums(x).reduce((p, q) => p + q, 0)], avg: ['id', (s, x) => mean(nums(x))], range: ['id', (s, x) => { const a = sorted(x); return a.length ? a[a.length - 1] - a[0] : N; }],
    median: ['id', (s, x) => { const a = sorted(x), n = a.length; return !n ? N : n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2; }],
    mode: ['id', (s, x) => { let best = N, most = 0, run = 0, was; for (const v of sorted(x)) { run = v === was ? run + 1 : 1; was = v; if (run > most) { most = run; best = v; } } return best; }],
    variance: ['id,biased', (s, x, b) => spread(nums(x), b)], stdev: ['id,biased', (s, x, b) => Math.sqrt(spread(nums(x), b))],
    covariance: ['id1,id2,biased', (s, x, y, b = true) => { const p = list(x), q = list(y), n = Math.min(p.length, q.length), mx = mean(p.slice(0, n)), my = mean(q.slice(0, n)), d = n - (truthy(b) ? 0 : 1); let r = 0; for (let i = 0; i < n; i++) r += (p[i] - mx) * (q[i] - my); return d > 0 ? r / d : N; }],
    standardize: ['id', (s, x) => { const a = list(x), m = mean(nums(x)), d = Math.sqrt(spread(nums(x))); return new List(a.map(v => (d ? (v - m) / d : 1))); }], abs: ['id', (s, x) => new List(list(x).map(v => Math.abs(v)))],
    percentile_linear_interpolation: ['id,percentage', (s, x, p) => { const a = sorted(x), q = p / 100 * a.length - 0.5; if (!a.length || !(p >= 0 && p <= 100)) return N; const i = Math.max(0, Math.min(a.length - 1, q)), l = Math.floor(i); return a[l] + (i - l) * ((a[l + 1] ?? a[l]) - a[l]); }],
    percentile_nearest_rank: ['id,percentage', (s, x, p) => { const a = sorted(x); return a.length && p >= 0 && p <= 100 ? a[Math.max(0, Math.ceil(p / 100 * a.length) - 1)] : N; }],
    percentrank: ['id,index', (s, x, i) => { const a = list(x), v = a[place(a, i)]; return a.length < 2 ? N : 100 * (nums(x).filter(q => q <= v).length - 1) / (a.length - 1); }],
    binary_search: ['id,val', (s, x, v) => { const a = list(x), i = lower(a, v); return a[i] === v ? i : -1; }], binary_search_leftmost: ['id,val', (s, x, v) => { const a = list(x), i = lower(a, v); return a[i] === v ? i : i - 1; }],
    binary_search_rightmost: ['id,val', (s, x, v) => { const a = list(x); let i = lower(a, v); if (a[i] !== v) return i; while (a[i + 1] === v) i++; return i; }],
    every: ['id', (s, x) => list(x).every(truthy)], some: ['id', (s, x) => list(x).some(truthy)]
  };
  /* Линии, боксы и подписи не рисуются, но скрипты хранят в них уровни: поля можно читать и менять. */
  const FIELDS = { line: ['x1', 'y1', 'x2', 'y2'], box: ['left', 'top', 'right', 'bottom'], label: ['x', 'y', 'text'] };
  const PAIRS = { line: { set_xy1: ['x1', 'y1'], set_xy2: ['x2', 'y2'] }, box: { set_lefttop: ['left', 'top'], set_rightbottom: ['right', 'bottom'] }, label: { set_xy: ['x', 'y'] } };

  /* Функции: [имена параметров, исполнение(состояние вызова, аргументы…)]. */
  const B = {
    'ta.sma': ['source,length', T.sma], 'ta.ema': ['source,length', T.ema], 'ta.rma': ['source,length', T.rma], 'ta.wma': ['source,length', T.wma], 'ta.hma': ['source,length', T.hma], 'ta.vwma': ['source,length', T.vwma],
    'ta.swma': ['source', T.swma], 'ta.alma': ['series,length,offset,sigma', T.alma], 'ta.linreg': ['source,length,offset', T.linreg], 'ta.rsi': ['source,length', T.rsi],
    'ta.macd': ['source,fastlen,slowlen,siglen', T.macd], 'ta.stdev': ['source,length', T.stdev], 'ta.variance': ['source,length', (s, x, n) => T.stdev(s, x, n) ** 2], 'ta.dev': ['source,length', T.dev],
    'ta.bb': ['series,length,mult', T.bb], 'ta.bbw': ['series,length,mult', (s, x, n, k) => { const [m, u, l] = T.bb(s, x, n, k); return 100 * (u - l) / m; }],
    'ta.kc': ['series,length,mult,useTrueRange', (s, x, n, k, tr = true) => { const m = T.ema(sub(s, 'm'), x, n), r = k * T.ema(sub(s, 'r'), tr ? T.tr() : R.k[R.i].h - R.k[R.i].l, n); return [m, m + r, m - r]; }],
    'ta.tr': ['handle_na', () => T.tr()], 'ta.atr': ['length', (s, n) => T.rma(s, T.tr(), n)],
    'ta.stoch': ['source,high,low,length', (s, x, h, l, n) => { const a = T.edge(sub(s, 'h'), h, n, 1), b = T.edge(sub(s, 'l'), l, n, -1); return a === b ? 50 : 100 * (x - b) / (a - b); }],
    'ta.cci': ['source,length', (s, x, n) => (x - T.sma(sub(s, 'm'), x, n)) / (0.015 * T.dev(sub(s, 'd'), x, n))],
    'ta.mfi': ['series,length', T.mfi], 'ta.mom': ['source,length', T.change], 'ta.change': ['source,length', T.change],
    'ta.roc': ['source,length', (s, x, n) => { const y = T.was(s, x, n); return 100 * (x - y) / y; }],
    'ta.cmo': ['series,length', (s, x, n) => { const d = T.change(sub(s, 'c'), x), u = T.sum(sub(s, 'u'), d > 0 ? d : 0, n), w = T.sum(sub(s, 'd'), d < 0 ? -d : 0, n); return 100 * (u - w) / (u + w); }],
    'ta.tsi': ['source,short_length,long_length', (s, x, a, b) => { const d = T.change(sub(s, 'c'), x); return T.ema(sub(s, 'b'), T.ema(sub(s, 'a'), d, b), a) / T.ema(sub(s, 'e'), T.ema(sub(s, 'f'), Math.abs(d), b), a); }],
    'ta.wpr': ['length', (s, n) => { const a = T.edge(sub(s, 'h'), bar(ser.high), n, 1), b = T.edge(sub(s, 'l'), bar(ser.low), n, -1); return 100 * (bar(ser.close) - a) / (a - b); }],
    'ta.highest': ['source,length', (s, x, n) => (n === undefined ? T.edge(s, bar(ser.high), x, 1) : T.edge(s, x, n, 1))], 'ta.lowest': ['source,length', (s, x, n) => (n === undefined ? T.edge(s, bar(ser.low), x, -1) : T.edge(s, x, n, -1))],
    'ta.highestbars': ['source,length', (s, x, n) => (n === undefined ? T.edge(s, bar(ser.high), x, 1, true) : T.edge(s, x, n, 1, true))], 'ta.lowestbars': ['source,length', (s, x, n) => (n === undefined ? T.edge(s, bar(ser.low), x, -1, true) : T.edge(s, x, n, -1, true))],
    'ta.max': ['source', (s, x) => (s.m = ok(s.m) ? Math.max(s.m, x) : x)], 'ta.min': ['source', (s, x) => (s.m = ok(s.m) ? Math.min(s.m, x) : x)],
    'ta.crossover': ['source1,source2', T.over], 'ta.crossunder': ['source1,source2', (s, a, b) => T.over(s, b, a)], 'ta.cross': ['source1,source2', (s, a, b) => { const x = T.over(sub(s, 'a'), a, b), y = T.over(sub(s, 'b'), b, a); return x || y; }],
    'ta.supertrend': ['factor,atrPeriod', T.supertrend], 'ta.dmi': ['diLength,adxSmoothing', T.dmi], 'ta.sar': ['start,inc,max', T.sar], 'ta.vwap': ['source', T.vwap],
    'ta.pivothigh': ['source,leftbars,rightbars', (s, a, b, c) => (c === undefined ? T.pivot(s, bar(ser.high), a, b, 1) : T.pivot(s, a, b, c, 1))], 'ta.pivotlow': ['source,leftbars,rightbars', (s, a, b, c) => (c === undefined ? T.pivot(s, bar(ser.low), a, b, -1) : T.pivot(s, a, b, c, -1))],
    'ta.barssince': ['condition', (s, c) => { if (truthy(c)) s.n = 0; else if (s.n !== undefined) s.n++; return s.n === undefined ? N : s.n; }],
    'ta.valuewhen': ['condition,source,occurrence', (s, c, x, n = 0) => { const b = s.b || (s.b = []); if (truthy(c)) b.push(x); return b.length > n ? last(b, n) : N; }],
    'ta.cum': ['source', T.cum], 'ta.rising': ['source,length', (s, x, n) => { const b = win(s, x, n + 1); if (b.length <= n) return false; for (let j = 1; j <= n; j++) if (!(x > last(b, j))) return false; return true; }],
    'ta.falling': ['source,length', (s, x, n) => { const b = win(s, x, n + 1); if (b.length <= n) return false; for (let j = 1; j <= n; j++) if (!(x < last(b, j))) return false; return true; }],
    'ta.percentrank': ['source,length', (s, x, n) => { const b = win(s, x, n + 1); if (b.length <= n) return N; let q = 0; for (let j = 1; j <= n; j++) if (last(b, j) <= x) q++; return 100 * q / n; }],
    'ta.median': ['source,length', (s, x, n) => { const b = win(s, x, n); if (b.length < n) return N; const a = b.slice(-n).sort((p, q) => p - q); return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2; }],
    'ta.correlation': ['source1,source2,length', (s, a, b, n) => { const x = T.sma(sub(s, 'a'), a, n), y = T.sma(sub(s, 'b'), b, n), xy = T.sma(sub(s, 'c'), a * b, n); return (xy - x * y) / (T.stdev(sub(s, 'd'), a, n) * T.stdev(sub(s, 'e'), b, n)); }],
    'math.sum': ['source,length', T.sum], 'math.round': ['number,precision', (s, x, d = 0) => { const m = 10 ** d; return Math.round(x * m) / m; }],
    'math.avg': ['', (s, ...a) => a.reduce((p, q) => p + q, 0) / a.length], 'math.max': ['', (s, ...a) => Math.max(...a)], 'math.min': ['', (s, ...a) => Math.min(...a)],
    'math.round_to_mintick': ['number', (s, x) => Math.round(x / R.tick) * R.tick], 'math.todegrees': ['radians', (s, x) => x * 180 / Math.PI], 'math.toradians': ['degrees', (s, x) => x * Math.PI / 180],
    nz: ['source,replacement', (s, x, r = 0) => (isNa(x) ? r : x)], na: ['x', (s, x) => isNa(x)], fixnan: ['source', (s, x) => (isNa(x) ? (s.x === undefined ? N : s.x) : (s.x = x))],
    iff: ['condition,then,else', (s, c, a, b) => (truthy(c) ? a : b)], bool: ['x', (s, x) => truthy(x)], int: ['x', (s, x) => Math.trunc(x)], float: ['x', (s, x) => (isNa(x) ? N : x)], string: ['x', (s, x) => (isNa(x) ? '' : String(x))], color: ['x', () => null],
    input: ['defval,title', (s, x) => x], timestamp: ['', (s, ...a) => { if (typeof a[0] === 'string' && a.length > 1) a.shift(); return typeof a[0] === 'string' ? Date.parse(a[0]) : Date.UTC(a[0], (a[1] || 1) - 1, a[2] || 1, a[3] || 0, a[4] || 0, a[5] || 0); }],
    'str.tostring': ['value,format', (s, x) => String(x)], 'str.format': ['', (s, f) => String(f)], 'str.length': ['string', (s, x) => String(x).length], 'str.contains': ['source,str', (s, a, b) => String(a).includes(b)], 'str.lower': ['source', (s, a) => String(a).toLowerCase()], 'str.upper': ['source', (s, a) => String(a).toUpperCase()],
    'strategy.opentrades.entry_bar_index': ['trade_num', () => (R.b && R.b.pos ? R.b.pos.in : N)], 'strategy.opentrades.entry_price': ['trade_num', () => (R.b && R.b.pos ? R.b.pos.entry : N)],
    'timeframe.change': ['timeframe', () => fail('timeframe.change не поддерживается')]
  };
  for (const f of ['abs', 'sqrt', 'log', 'log10', 'exp', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'floor', 'ceil', 'sign']) B['math.' + f] = ['number', (s, x) => Math[f](x)];
  B['math.pow'] = ['base,exponent', (s, x, y) => x ** y];
  for (const f of ['int', 'float', 'bool', 'string', 'source', 'time', 'timeframe', 'price', 'color', 'text_area', 'session', 'symbol', 'enum']) B['input.' + f] = ['defval,title', (s, x) => x];
  for (const f in DATE) B[f] = ['time', (s, t) => DATE[f](t)];
  for (const f in LIST) B['array.' + f] = LIST[f];
  for (const t of ['float', 'int', 'bool', 'string', 'color', 'line', 'label', 'box', 'table', 'linefill']) B['array.new_' + t] = LIST.new;
  for (const t in FIELDS) {
    const its = x => x instanceof Shape && x.kind === t;
    if (t !== 'label') B[t + '.new'] = [FIELDS[t].join(), (s, ...a) => new Shape(t, Object.fromEntries(FIELDS[t].map((n, i) => [n, a[i] === undefined ? N : a[i]])))];
    for (const n of FIELDS[t]) { B[`${t}.get_${n}`] = ['id', (s, o) => (its(o) ? o[n] : N)]; B[`${t}.set_${n}`] = ['id,' + n, (s, o, v) => { if (its(o)) o[n] = v; }]; }
    for (const f in PAIRS[t]) { const [p, q] = PAIRS[t][f]; B[`${t}.${f}`] = ['id,x,y', (s, o, x, y) => { if (its(o)) { o[p] = x; o[q] = y; } }]; }
    B[t + '.copy'] = ['id', (s, o) => (its(o) ? new Shape(t, o) : N)];
  }
  B['line.get_price'] = ['id,x', (s, o, x) => (o instanceof Shape && o.kind === 'line' ? (o.x2 === o.x1 ? N : o.y1 + (o.y2 - o.y1) * (x - o.x1) / (o.x2 - o.x1)) : N)];
  B['str.split'] = ['string,separator', (s, x, d) => new List(String(x).split(String(d)).slice(0, MAX_LIST))]; B['str.tonumber'] = ['string', (s, x) => (String(x).trim() ? Number(x) : N)];
  for (const f in B) if (typeof B[f][0] === 'string') B[f][0] = B[f][0] ? B[f][0].split(',') : [];

  /* Значения без скобок: [как посчитать, есть ли история через [n]]. */
  const V = {
    na: () => N, bar_index: () => R.i, n: () => R.i, last_bar_index: () => R.k.length - 1, 'math.pi': () => Math.PI, 'math.e': () => Math.E,
    'barstate.isconfirmed': () => true, 'barstate.ishistory': () => true, 'barstate.isrealtime': () => false, 'barstate.isnew': () => true, 'barstate.isfirst': () => R.i === 0, 'barstate.islast': () => R.i === R.k.length - 1, 'barstate.islastconfirmedhistory': () => R.i === R.k.length - 1,
    'syminfo.mintick': () => R.tick, 'syminfo.ticker': () => R.name, 'syminfo.tickerid': () => R.name, tickerid: () => R.name, 'syminfo.pointvalue': () => 1, 'timeframe.period': () => R.tf, period: () => R.tf, 'timeframe.isintraday': () => R.tf !== '1d', 'timeframe.isdaily': () => R.tf === '1d', time_close: () => R.k[R.i].t + (R.k[1].t - R.k[0].t),
    'strategy.long': () => 'long', 'strategy.short': () => 'short', 'strategy.initial_capital': () => START,
    'strategy.position_size': () => (R.b && R.b.pos ? (R.b.pos.side === 'short' ? -1 : 1) * R.b.pos.qty : 0), 'strategy.position_avg_price': () => (R.b && R.b.pos ? R.b.pos.entry : N),
    'strategy.opentrades': () => (R.b && R.b.pos ? 1 : 0), 'strategy.closedtrades': () => (R.b ? R.b.trades.length : 0), 'strategy.wintrades': () => (R.b ? R.b.trades.filter(t => t.pnl > 0).length : 0), 'strategy.losstrades': () => (R.b ? R.b.trades.filter(t => t.pnl < 0).length : 0),
    'strategy.equity': () => (R.b ? R.b.equity() : START), 'strategy.netprofit': () => (R.b ? R.b.trades.reduce((s, t) => s + t.got, 0) : 0), 'strategy.openprofit': () => (R.b && R.b.pos ? Core.worth(R.b.pos, R.k[R.i].c) - R.b.pos.cost : 0)
  };
  for (const f in DATE) V[f] = () => DATE[f](R.k[R.i].t);
  V['ta.tr'] = V.tr = () => T.tr();
  for (const t of ['line.all', 'box.all', 'label.all', 'table.all', 'linefill.all']) V[t] = () => new List([]);
  const STATEFUL = { 'ta.vwap': s => T.vwap(s, bar(ser.hlc3)), 'ta.obv': s => { const c = R.k[R.i], p = R.i ? R.k[R.i - 1].c : c.c; return T.cum(s, Math.sign(c.c - p) * c.v); }, 'ta.accdist': s => { const c = R.k[R.i]; return T.cum(s, c.h === c.l ? 0 : ((c.c - c.l) - (c.h - c.c)) / (c.h - c.l) * c.v); } };
  STATEFUL.vwap = STATEFUL['ta.vwap']; STATEFUL.obv = STATEFUL['ta.obv'];
  const NAMES = /^(color|shape|location|size|plot|hline|display|format|scale|position|barmerge|extend|xloc|yloc|label|line|box|text|font|strategy|input|order|dayofweek|alert|currency|session|syminfo)\./;
  const DAYS = { sunday: 1, monday: 2, tuesday: 3, wednesday: 4, thursday: 5, friday: 6, saturday: 7 };
  const COLORS = new Set(['red', 'green', 'blue', 'orange', 'yellow', 'black', 'white', 'gray', 'silver', 'aqua', 'teal', 'purple', 'navy', 'maroon', 'lime', 'olive', 'fuchsia', 'solid', 'dotted', 'dashed', 'linebr', 'histogram', 'columns', 'circles', 'area', 'stepline', 'cross']);

  /* Рисование сделки не меняет, но подписи «Buy» и «Sell» — это сигналы индикатора. */
  const DRAW = /^(barcolor|bgcolor|fill|plotcandle|plotbar|plotarrow|line\..+|box\..+|table\..+|linefill\..+|polyline\..+|label\.(?!new$).+|log\..+|runtime\.log|color\..+|chart\..+|max_bars_back|strategy\.risk\..+)$/;
  const kindOf = t => {
    t = String(t || '').toLowerCase();
    const sell = /sell|short|bear|exit|close|прода|шорт|выход|медве/.test(t), buy = /buy|long|bull|покуп|лонг|вход|быч/.test(t);
    return /(exit|close|sell).*long/.test(t) ? 'sell' : /(exit|close|cover).*short/.test(t) ? 'buy' : buy === sell ? null : buy ? 'buy' : 'sell';
  };
  const SPECIAL = {
    plot: [['series', 'title', 'color', 'linewidth', 'style'], (id, a, x) => { const p = R.plots.get(id) || newPlot(id, a, x); p.v[R.i] = typeof a.series === 'boolean' ? N : a.series; }],
    hline: [['price', 'title'], (id, a) => { if (!R.lines.has(id)) R.lines.set(id, a.price); }],
    plotshape: [['series', 'title', 'style', 'location', 'color', 'transp', 'offset', 'text'], (id, a, x) => mark(id, truthy(a.series), [a.text, a.title, x.hint], a)],
    plotchar: [['series', 'title', 'char', 'location', 'color', 'transp', 'offset', 'text'], (id, a, x) => mark(id, truthy(a.series), [a.text, a.title, x.hint], a)],
    alertcondition: [['condition', 'title', 'message'], (id, a, x) => mark(id, truthy(a.condition), [a.title, a.message, x.hint], a)],
    alert: [['message', 'freq'], (id, a) => mark(id, true, [a.message], a)],
    'label.new': [['x', 'y', 'text', 'xloc', 'yloc', 'color', 'style'], (id, a) => { mark(id, true, [a.text], a); return new Shape('label', { x: a.x, y: a.y, text: a.text }); }],
    'strategy.entry': [['id', 'direction', 'qty', 'limit', 'stop', 'oca_name', 'oca_type', 'comment', 'when', 'long'], (id, a) => { if (R.b && on(a)) R.b.entry(a.id, side(a), a.limit, a.stop); }],
    'strategy.order': [['id', 'direction', 'qty', 'limit', 'stop', 'oca_name', 'oca_type', 'comment', 'when', 'long'], (id, a) => { if (R.b && on(a)) R.b.entry(a.id, side(a), a.limit, a.stop); }],
    'strategy.close': [['id', 'comment', 'qty', 'qty_percent', 'alert_message', 'immediately', 'when'], (id, a) => { if (R.b && on(a) && a.comment !== false) R.b.close(a.id); }],
    'strategy.close_all': [['comment', 'alert_message', 'immediately', 'when'], (id, a) => { if (R.b && on(a) && a.comment !== false) R.b.close(); }],
    'strategy.cancel': [['id', 'when'], (id, a) => { if (R.b && on(a)) R.b.pending.delete(a.id); }],
    'strategy.cancel_all': [['when'], (id, a) => { if (R.b && on(a)) R.b.pending.clear(); }],
    'strategy.exit': [['id', 'from_entry', 'qty', 'qty_percent', 'profit', 'limit', 'loss', 'stop', 'trail_price', 'trail_points', 'trail_offset', 'oca_name', 'comment', 'when'], (id, a) => { if (R.b && on(a)) R.b.exitAt(a); }]
  };
  const on = a => a.when === undefined || truthy(a.when);
  const side = a => { const d = a.direction === undefined ? a.long : a.direction; return d === false || d === 'short' ? 'short' : 'long'; };
  function newPlot(id, a, x) { const p = { title: typeof a.title === 'string' && a.title ? a.title : x.hint || '', v: new Float64Array(R.k.length).fill(N), pane: a.display === 'display.pane' }; R.plots.set(id, p); return p; }
  function mark(id, cond, texts, a) {
    let m = R.marks.get(id);
    if (!m) R.marks.set(id, m = { kind: null, at: [], texts });
    if (!m.kind) m.kind = texts.map(kindOf).find(Boolean) || (a.location === 'location.belowbar' || /up/i.test(a.style || '') ? 'buy' : a.location === 'location.abovebar' || /down/i.test(a.style || '') ? 'sell' : null);
    if (cond) m.at.push(R.i);
  }

  // имена из скрипта посетителя не должны доставать «constructor» и подобное
  for (const o of [ser, B, V, DATE, STATEFUL, DAYS, SPECIAL]) Object.setPrototypeOf(o, null);

  // ---------- сборка исполнителя ----------
  function compile(src) {
    if (!src.trim()) fail('Скрипт пустой');
    if (src.length > 200000) fail('Скрипт слишком длинный');
    const tree = parse(tokenize(src)), funcs = new Map(), warns = new Set(), info = { calls: new Set(), title: '', overlay: null };
    const G = { size: 0, hist: new Set() }, globals = new Map();
    const top = { vars: globals, up: null, fn: G };
    const find = (sc, name) => { for (let s = sc; s; s = s.up) if (s.vars.has(name)) return { slot: s.vars.get(name), fn: s.fn }; return null; };
    const inner = sc => ({ vars: new Map(), up: sc, fn: sc.fn });
    const declare = (sc, name) => { if (!sc.vars.has(name)) sc.vars.set(name, sc.fn.size++); return sc.vars.get(name); };
    const frame = (f, v) => (v.fn === G ? R.g : f);
    const guard = line => work(1, line);
    const BREAK = {}, CONTINUE = {};
    let acts = 0; // сколько разобрано вызовов, которые что-то меняют или могут остановить скрипт: массивы, заявки, метки

    function body(list, sc) {
      const fs = list.map(s => stat(s, sc)), n = fs.length;
      return f => { let r = N; for (let i = 0; i < n; i++) { r = fs[i](f); if (r === BREAK || r === CONTINUE) return r; } return r; };
    }
    function stat(s, sc) {
      switch (s.type) {
        case 'break': return () => BREAK;
        case 'continue': return () => CONTINUE;
        case 'func': {
          if (sc !== top) fail('функции можно объявлять только на верхнем уровне', s.line);
          const fn = { size: 0, hist: new Set(), params: s.params }, isc = { vars: new Map(), up: top, fn };
          fn.slots = s.params.map(a => declare(isc, a.name)); fn.defs = s.params.map(a => a.def && comp(a.def, top));
          const was = acts; fn.run = body(s.body, isc); fn.acts = acts > was; acts = was; funcs.set(s.name, fn); return () => N;
        }
        case 'decl': {
          const e = comp(s.value, sc, s.name), slot = declare(sc, s.name), id = s.id;
          return s.keep ? f => { if (!f.st[id]) { f.st[id] = true; f.v[slot] = e(f); } return f.v[slot]; } : f => (f.v[slot] = e(f));
        }
        case 'set': {
          const v = find(sc, s.name); if (!v) fail(`переменная «${s.name}» ещё не объявлена`, s.line);
          const e = comp(s.value, sc, s.name), { slot } = v;
          if (s.op === ':=') return f => (frame(f, v).v[slot] = e(f));
          const op = BIN[s.op[0]]; return f => { const q = frame(f, v); return (q.v[slot] = op(q.v[slot], e(f))); };
        }
        case 'tuple': {
          const e = comp(s.value, sc), slots = s.names.map(n => declare(sc, n));
          return f => { const r = e(f); if (!Array.isArray(r)) fail('справа должно быть несколько значений', s.line); slots.forEach((q, i) => { f.v[q] = r[i]; }); return r; };
        }
        default: return comp(s.value, sc);
      }
    }
    const BIN = {
      '+': (a, b) => (typeof a === 'string' || typeof b === 'string' ? String(a) + String(b) : a + b), '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => (b === 0 ? N : a / b), '%': (a, b) => a % b,
      '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b, '==': (a, b) => a === b, '!=': (a, b) => !isNa(a) && !isNa(b) && a !== b,
      and: (a, b) => truthy(a) && truthy(b), or: (a, b) => truthy(a) || truthy(b)
    };
    function name(e, sc) {
      const v = find(sc, e.name);
      if (v) { const { slot } = v; return v.fn === G ? () => R.g.v[slot] : f => f.v[slot]; }
      if (ser[e.name]) { const g = ser[e.name]; return () => g(R.k[R.i]); }
      if (STATEFUL[e.name]) { const g = STATEFUL[e.name], id = e.id; return f => g(f.st[id] || (f.st[id] = {})); }
      if (V[e.name]) return V[e.name];
      if (e.name.startsWith('dayofweek.')) { const d = DAYS[e.name.slice(10)]; return () => d; }
      if (NAMES.test(e.name) || COLORS.has(e.name)) return () => e.name;
      return fail(`неизвестное имя «${e.name}»`, e.line);
    }
    function comp(e, sc, hint) {
      switch (e.type) {
        case 'const': { const { v } = e; return () => v; }
        case 'name': return name(e, sc);
        case 'list': { const fs = e.items.map(x => comp(x, sc)); return f => fs.map(g => g(f)); }
        case 'un': { const a = comp(e.a, sc); return e.op === '-' ? f => -a(f) : e.op === 'not' ? f => !truthy(a(f)) : a; }
        case 'bin': { const a = comp(e.a, sc), was = acts, b = comp(e.b, sc), op = BIN[e.op]; if (acts > was && (e.op === 'and' || e.op === 'or')) return e.op === 'and' ? f => truthy(a(f)) && truthy(b(f)) : f => truthy(a(f)) || truthy(b(f)); return f => { const x = a(f), y = b(f); return op(x, y); }; }
        // обе ветви считаются всегда: индикаторам внутри них нужны все свечи подряд. Ветвь с массивом или меткой — только выбранная
        case 'cond': {
          const c = comp(e.c, sc), n0 = acts, a = comp(e.a, sc, hint), n1 = acts, b = comp(e.b, sc, hint), la = n1 > n0, lb = acts > n1;
          return f => { const q = truthy(c(f)), x = q || !la ? a(f) : N, y = !q || !lb ? b(f) : N; return q ? x : y; };
        }
        case 'past': {
          const n = comp(e.n, sc), id = e.id, back = q => { if (q < 0) fail('нельзя заглядывать в будущее: число в [ ] должно быть не меньше нуля', e.line); return R.i - Math.round(q); };
          const own = e.a.type === 'name' && find(sc, e.a.name);
          if (own) { own.fn.hist.add(own.slot); const { slot } = own; return f => { const j = back(n(f)), q = frame(f, own); if (!(j >= 0)) return N; if (j === R.i) return q.v[slot]; const h = q.h[slot], r = h && h[j]; return r === undefined ? N : r; }; }
          if (e.a.type === 'name' && ser[e.a.name]) { const g = ser[e.a.name]; return f => { const j = back(n(f)); return j >= 0 ? g(R.k[j]) : N; }; }
          const a = comp(e.a, sc);
          return f => { const h = f.st[id] || (f.st[id] = []); h[R.i] = a(f); const j = back(n(f)), r = j >= 0 ? h[j] : N; return r === undefined ? N : r; };
        }
        case 'if': {
          const c = comp(e.cond, sc), a = body(e.then, inner(sc)), b = e.other ? body(e.other, inner(sc)) : () => N;
          return f => (truthy(c(f)) ? a(f) : b(f));
        }
        case 'switch': {
          const s = e.subject && comp(e.subject, sc), arms = e.arms.map(a => [a.cond && comp(a.cond, sc), body(a.body, inner(sc))]);
          return f => { const x = s && s(f); let hit = null; for (const [c, b] of arms) { const y = c ? c(f) : null; if (!hit && (!c || (s ? x === y : truthy(y)))) hit = b; } return hit ? hit(f) : N; };
        }
        case 'for': {
          const a = comp(e.from, sc), b = comp(e.to, sc), by = e.by && comp(e.by, sc), q = inner(sc), slot = declare(q, e.name), run = body(e.body, q);
          return f => {
            const x = a(f), y = b(f), st = Math.abs(by ? by(f) : 1) * (y >= x ? 1 : -1); let r = N;
            if (!ok(x) || !ok(y) || !st) return r;
            for (let i = x; st > 0 ? i <= y : i >= y; i += st) { guard(e.line); f.v[slot] = i; const v = run(f); if (v === BREAK) break; if (v !== CONTINUE) r = v; }
            return r;
          };
        }
        case 'each': {
          const src = comp(e.list, sc), q = inner(sc), slots = e.names.map(n => declare(q, n)), run = body(e.body, q), two = slots.length > 1;
          return f => {
            const x = src(f); let r = N; if (!(x instanceof List)) fail('после «in» нужен массив', e.line);
            for (let i = 0; i < x.a.length; i++) { guard(e.line); if (two) f.v[slots[0]] = i; f.v[slots[two ? 1 : 0]] = x.a[i]; const v = run(f); if (v === BREAK) break; if (v !== CONTINUE) r = v; }
            return r;
          };
        }
        case 'while': { const c = comp(e.cond, sc), run = body(e.body, inner(sc)); return f => { let r = N; while (truthy(c(f))) { guard(e.line); const v = run(f); if (v === BREAK) break; if (v !== CONTINUE) r = v; } return r; }; }
        case 'call': return call(e, sc, hint);
        case 'method': return method(e, comp(e.a, sc), e.m, sc);
      }
      return fail('не удалось разобрать выражение', e.line);
    }
    const label = e => (!e ? '' : e.type === 'name' ? e.name : e.type === 'cond' ? label(e.c) : e.type === 'bin' ? label(e.a) || label(e.b) : e.type === 'un' || e.type === 'past' ? label(e.a) : '');
    const located = (e, fn) => f => { try { return fn(f); } catch (x) { if (x instanceof ScriptError && !x.line) throw new ScriptError(x.message, e.line); throw x; } };
    /* Вызов через точку: уровни.push(x), линия.get_y1(). Что стоит слева, известно только во время работы. */
    function method(e, self, m, sc) {
      acts++;
      const ways = Object.create(null), args = e.args.map(a => comp(a, sc)), named = Object.keys(e.named).map(n => [n, comp(e.named[n], sc)]); let any = false;
      for (const t of ['array', 'line', 'box', 'label']) {
        const w = B[`${t}.${m}`]; if (!w || m.startsWith('new') || m === 'from') continue;
        const at = named.map(([n]) => w[0].indexOf(n)); if (at.includes(-1)) continue;
        any = true; ways[t] = [w[1], at];
      }
      const draw = /^(set_|delete$|cell|merge_cells$|clear$)/.test(m);
      if (!any && !draw) fail(`функция «.${m}» не поддерживается`, e.line);
      const st = e.id;
      return located(e, f => {
        const x = self(f), v = args.map(a => a(f)), t = x instanceof List ? 'array' : x instanceof Shape ? x.kind : null, w = t && ways[t];
        if (!w) { if (t === 'array' || (!t && ways.array && !ways.line && !ways.box && !ways.label)) fail(t ? `у массива нет функции «${m}»` : 'массив ещё не создан'); return N; }
        named.forEach(([, g], i) => { v[w[1][i] - 1] = g(f); });
        const r = w[0](f.st[st] || (f.st[st] = {}), x, ...v); return r === undefined ? N : r;
      });
    }
    function call(e, sc, hint) {
      const id = e.id, at = fn => located(e, fn);
      if (e.name === 'indicator' || e.name === 'study' || e.name === 'strategy') {
        const c = q => (q && q.type === 'const' ? q.v : undefined);
        info.title = String(c(e.args[0]) || c(e.named.title) || ''); const o = c(e.named.overlay) ?? (e.name !== 'strategy' || e.args.length < 4 ? c(e.args[2]) : undefined); info.overlay = typeof o === 'boolean' ? o : null;
        if (e.name === 'strategy') { info.strategy = true; if (c(e.named.pyramiding) > 0) warns.add('Доборы к позиции (pyramiding) не учитываются: одна позиция за раз.'); }
        return () => N;
      }
      const own = funcs.get(e.name);
      if (own) {
        if (own.acts) acts++;
        const names = own.params.map(a => a.name);
        for (const n in e.named) if (!names.includes(n)) fail(`у функции «${e.name}» нет параметра «${n}»`, e.line);
        if (e.args.length > names.length) fail(`у функции «${e.name}» меньше параметров`, e.line);
        const args = names.map((n, i) => { const a = e.args[i] || e.named[n]; return a ? comp(a, sc) : own.defs[i] || fail(`для «${e.name}» не указан параметр «${n}»`, e.line); });
        return f => {
          let q = f.st[id]; if (!q) { q = f.st[id] = newFrame(); R.frames.push([own, q]); }
          const vals = args.map(a => a(f)); own.slots.forEach((s, i) => { q.v[s] = vals[i]; });
          const r = own.run(q); return r === BREAK || r === CONTINUE ? N : r;
        };
      }
      if (SPECIAL[e.name]) {
        info.calls.add(e.name); acts++;
        const [params, run] = SPECIAL[e.name], got = [];
        e.args.forEach((a, i) => { if (params[i]) got.push([params[i], comp(a, sc)]); else comp(a, sc); });
        for (const n in e.named) got.push([n, comp(e.named[n], sc)]);
        if (e.name.startsWith('strategy.') && got.some(([n]) => n === 'qty' || n === 'qty_percent')) warns.add('Размер сделки берётся из настроек, частичные выходы не учитываются.');
        if (got.some(([n]) => /^trail_/.test(n))) warns.add('Трейлинг из strategy.exit не поддерживается: задайте его в поле «Трейлинг».');
        const x = { hint: label(e.args[0] || e.named.series || e.named.condition) };
        return at(f => { const a = {}; for (const [n, g] of got) a[n] = g(f); const r = run(id, a, x); return r === undefined ? N : r; });
      }
      const dot = e.name.lastIndexOf('.'), left = dot > 0 && !B[e.name] && !DRAW.test(e.name) && find(sc, e.name.slice(0, dot));
      if (left) return method(e, name({ ...e, name: e.name.slice(0, dot) }, sc), e.name.slice(dot + 1), sc);
      if (DRAW.test(e.name) && !B[e.name]) {
        const fs = [...e.args, ...Object.values(e.named)].map(a => comp(a, sc)); return f => { for (const g of fs) g(f); return N; };
      }
      if (e.name === 'security' || e.name.startsWith('request.')) fail('данные с других таймфреймов и монет (security) не поддерживаются', e.line);
      if (/^(matrix|map)\./.test(e.name)) fail(`таблицы значений matrix и map («${e.name}») не поддерживаются`, e.line);
      const key = [e.name, 'math.' + e.name, 'ta.' + e.name, 'str.' + e.name].find(n => B[n]);
      if (!key) fail(`функция «${e.name}» не поддерживается`, e.line);
      if (/^(array|line|box|label)\./.test(key)) acts++;
      const [params, run] = B[key], args = e.args.map(a => comp(a, sc));
      for (const n in e.named) {
        const i = params.indexOf(n);
        if (i >= 0) args[i] = comp(e.named[n], sc); else if (/^(line|box)\.new$/.test(key)) comp(e.named[n], sc); else if (!key.startsWith('input')) fail(`у «${e.name}» нет параметра «${n}»`, e.line);
      }
      for (let i = 0; i < args.length; i++) if (!args[i]) args[i] = () => undefined;
      if (params.length && !args.length && !/^(ta\.(tr|vwap)|input.*|array\.new.*|(line|box)\.new)$/.test(key)) fail(`у «${e.name}» не хватает параметров`, e.line);
      const [a, b, c, d] = args;
      const go = args.length === 1 ? (f, s) => run(s, a(f)) : args.length === 2 ? (f, s) => run(s, a(f), b(f)) : args.length === 3 ? (f, s) => run(s, a(f), b(f), c(f)) : args.length === 4 ? (f, s) => run(s, a(f), b(f), c(f), d(f)) : (f, s) => run(s, ...args.map(g => g(f)));
      return at(f => { const r = go(f, f.st[id] || (f.st[id] = {})); return r === undefined ? N : r; });
    }
    const main = body(tree, top);
    return { main, G, globals, info, warns, source: src };
  }
  const newFrame = () => ({ v: [], h: [], st: {} });

  /* Прогоняет скрипт по всем свечам. broker, если есть, исполняет заявки. */
  function run(prog, k, { broker = null, tf = '', name = '', open = false } = {}) {
    let dec = 0; for (const c of k.slice(-300)) { const s = String(c.c), d = s.includes('e-') ? 8 : (s.split('.')[1] || '').length; if (d > dec) dec = d; }
    const boolVars = [...prog.globals].filter(([n]) => kindOf(n)).map(([n, slot]) => ({ name: n, slot, kind: kindOf(n), at: [], bool: true }));
    const prev = R, t0 = Date.now();
    R = { k, i: 0, g: newFrame(), frames: [], ops: 0, t0, tick: 10 ** -dec, tf, name, b: broker, plots: new Map(), lines: new Map(), marks: new Map() };
    R.frames.push([prog.G, R.g]);
    try {
      for (let i = 0; i < k.length; i++) {
        R.i = i;
        if (broker) broker.step(i);
        if (open && i === k.length - 1) break; // последняя свеча ещё не закрыта: на ней только исполняются заявки
        prog.main(R.g);
        for (const [fn, f] of R.frames) for (const s of fn.hist) (f.h[s] || (f.h[s] = []))[i] = f.v[s];
        for (const b of boolVars) { const v = R.g.v[b.slot]; if (v === true) b.at.push(i); else if (v !== false && !isNa(v)) b.bool = false; }
        if (i % 500 === 0 && Date.now() - t0 > 20000) fail('скрипт выполняется слишком долго, возьмите период покороче');
      }
      return { plots: [...R.plots.values()], lines: [...R.lines.values()].filter(ok), marks: [...R.marks.values()], vars: boolVars.filter(b => b.bool) };
    } finally { R = prev; }
  }

  // ---------- торговля ----------
  /* Сигнал на закрытии свечи, сделка по открытию следующей. Одна позиция за раз, без плеча.
     o: sl, tp, trail — { v, u: 'pct' | 'atr' } или null; be — перенос в безубыток на половине пути до тейка; dir; size; from — с какой свечи торговать, предыдущие только для разгона индикаторов.
     live — настоящая торговля: { recs, done, start }. recs — уже совершённые сделки, их история не переписывает; done — последняя обработанная свеча;
     новые сделки возможны только после start и не раньше done. */
  function Broker(k, o) {
    const atr = Core.atr(k), eq = new Float64Array(k.length), trades = [], pending = new Map();
    let cash = START, pos = null, closing = [], exits = new Map();
    const live = o.live, recs = new Map(); if (live) for (const r of live.recs) recs.set(r.t + r.side, r);
    const closedAt = t => !!(live && pos && pos.rec && pos.rec.out === t), later = t => !!(live && pos && (t < live.done && !closedAt(t) || pos.rec && pos.rec.out > t));
    const dist = (x, price, i) => (!x ? 0 : x.u === 'atr' ? x.v * atr[i] : price * x.v / 100);
    const finish = (i, price, why, end) => {
      const rec = pos.rec; if (closedAt(k[i].t)) { price = rec.exit; why = rec.why; }
      const back = Core.worth(pos, price); cash += back;
      trades.push({ rec, id: pos.id, side: pos.side, in: pos.in, out: end ? null : i, tIn: k[pos.in].t, tOut: end ? null : k[i].t, entry: pos.entry, exit: price, why, got: back - pos.cost, pnl: back / pos.cost - 1, levels: pos.levels, inside: pos.inside, atOpen: why === 'Сигнал' });
      pos = null; exits.clear();
    };
    const enter = (i, price, q, inside) => {
      const rec = live && recs.get(k[i].t + q.side); if (rec) { if (rec.skip) return; price = rec.entry; } else if (live && (k[i].t < live.done || k[i].t <= live.start)) return;
      const cost = Math.min(cash, (cash) * o.size); if (!(cost > 0)) return;
      const long = q.side === 'long', d = long ? 1 : -1, a = i ? i - 1 : 0, s = dist(o.sl, price, a), t = dist(o.tp, price, a);
      cash -= cost;
      pos = { rec: rec || null, side: q.side, id: q.id, in: i, entry: price, cost, qty: cost * (1 - FEE) / price, base: s > 0 ? Math.max(price - d * s, 0) || null : null, goal: t > 0 ? Math.max(price + d * t, 0) || null : null, best: price, gap: dist(o.trail, price, a), be: true, inside, levels: [] };
      if (o.be && pos.goal) pos.mv = Core.breakEven(price, pos.goal, 0.5, q.side);
    };
    const wantSide = s => o.dir === 'both' || o.dir === s;
    const self = {
      trades, pending, eq,
      get pos() { return pos; },
      equity: () => cash + (pos ? Core.worth(pos, k[R.i].c) : 0),
      entry(id, s, limit, stop) { pending.set(id, { id, side: s, limit: ok(limit) ? limit : null, stop: ok(stop) ? stop : null }); },
      close(id) { closing.push(id); },
      exitAt(a) { if (pos || pending.size) exits.set(a.id || '', a); },
      signal(s) { if (s === 'buy') self.entry('L', 'long'); else self.entry('S', 'short'); },
      step(i) {
        const c = k[i];
        if (closedAt(c.t) && pos.rec.atOpen) finish(i, c.o, 'Сигнал');
        for (const id of closing) if (pos && !later(c.t) && (id === undefined || id === pos.id)) finish(i, c.o, 'Сигнал');
        closing = [];
        let inside = false;
        for (const [id, q] of [...pending]) {
          const long = q.side === 'long'; let price = c.o, mid = false;
          if (pos && pos.side === q.side) { pending.delete(id); continue; }
          if (q.stop != null) { if (long ? c.h < q.stop : c.l > q.stop) continue; price = long ? Math.max(c.o, q.stop) : Math.min(c.o, q.stop); mid = price !== c.o; }
          else if (q.limit != null) { if (long ? c.l > q.limit : c.h < q.limit) continue; price = long ? Math.min(c.o, q.limit) : Math.max(c.o, q.limit); mid = price !== c.o; }
          pending.delete(id); if (later(c.t)) continue;
          if (pos) { const keep = new Map(exits); finish(i, price, 'Сигнал'); if (mid) trades[trades.length - 1].atOpen = false; exits = keep; }
          if (wantSide(q.side) && i >= o.from) { enter(i, price, q, mid); inside = mid; }
        }
        // сделка была, а пересчёт её не нашёл (история сдвинулась): верим записи
        if (live && !pos) for (const s of ['long', 'short']) { const r = recs.get(c.t + s); if (r && !r.skip && !pos && !trades.some(x => x.rec === r)) { enter(i, r.entry, { side: s, id: r.id }, r.inside); inside = !!r.inside; } }
        if (pos) {
          const long = pos.side === 'long', d = long ? 1 : -1, tight = (a, b) => (a == null ? b : b == null ? a : long ? Math.max(a, b) : Math.min(a, b)), near = (a, b) => (a == null ? b : b == null ? a : long ? Math.min(a, b) : Math.max(a, b));
          const hand = pos.rec && pos.rec.hand; // безубыток, поставленный рукой: действует со следующей свечи после нажатия
          if (hand && c.t > hand.t && !pos.hand) { pos.hand = true; pos.be = true; if (hand.set) { pos.base = pos.sl = hand.to; pos.mv = null; pos.moved = true; } else pos.mv = { at: hand.at, to: hand.to }; }
          let sl = pos.base, tp = pos.goal, name = null; const held = later(c.t);
          for (const x of exits.values()) {
            if (x.from_entry !== undefined && x.from_entry !== '' && x.from_entry !== pos.id) continue;
            for (const v of [x.stop, ok(x.loss) ? pos.entry - d * x.loss * tickOf(k) : null]) if (ok(v)) { if (tight(sl, v) === v && v !== sl) name = 'Стоп'; sl = tight(sl, v); }
            for (const v of [x.limit, ok(x.profit) ? pos.entry + d * x.profit * tickOf(k) : null]) if (ok(v)) tp = near(tp, v);
          }
          if (pos.gap) { const v = pos.best - d * pos.gap; if (tight(sl, v) === v && v !== sl) { name = 'Трейлинг'; sl = v; } }
          pos.sl = sl; pos.tp = tp;
          const was = pos.levels[pos.levels.length - 1];
          if (!was || was.sl !== sl || was.tp !== tp) pos.levels.push({ i, sl, tp });
          const had = pos.mv, hit = Core.touch(pos, c, inside);
          if (had && !pos.mv) pos.base = had.to; pos.name = name;
          if (closedAt(c.t)) finish(i, c.c, 'Сигнал');
          else if (hit && !held) finish(i, hit.price, hit.why === 'Стоп' && name ? name : hit.why);
          else pos.best = long ? Math.max(pos.best, c.h) : Math.min(pos.best, c.l);
        }
        eq[i] = cash + (pos ? Core.worth(pos, c.c) : 0);
      },
      end() { if (pos) finish(k.length - 1, k[k.length - 1].c, 'Ещё открыта', true); }
    };
    return self;
  }
  let tickFor = null, tickVal = 0;
  function tickOf(k) { if (tickFor !== k) { tickFor = k; tickVal = R.tick; } return tickVal; }

  /* Правило по линиям индикатора, если готовых сигналов в скрипте нет. */
  function guess(k, r, overlay, rule) {
    const lines = r.plots.filter(p => p.v.some(ok)), buy = [], sell = [], zone = (v, lo, hi) => { for (let i = 1; i < k.length; i++) { if (v[i] > lo && v[i - 1] <= lo) buy.push(i); if (v[i] < hi && v[i - 1] >= hi) sell.push(i); } }, cross = (a, b) => { for (let i = 1; i < k.length; i++) { const x = a(i), y = b(i), p = a(i - 1), q = b(i - 1); if (x > y && p <= q) buy.push(i); else if (x < y && p >= q) sell.push(i); } };
    if (rule) {
      const v = r.plots.map(p => p.v), a = v[rule.a] || [], b = v[rule.b] || [];
      if (rule.kind === 'zone') zone(a, rule.lo, rule.hi); else cross(rule.kind === 'price' ? i => k[i].c : i => a[i], rule.kind === 'price' ? i => a[i] : rule.kind === 'zero' ? () => 0 : i => b[i]);
      return { buy, sell, text: '', rule };
    }
    if (!lines.length) return null;
    const price = lines.filter(p => overlay !== false && onPrice(p, k)), nm = p => `«${p.title || 'линия'}»`;
    let text; const at = p => r.plots.indexOf(p);
    if (price.length >= 2) { rule = { kind: 'two', a: at(price[0]), b: at(price[1]) }; cross(i => price[0].v[i], i => price[1].v[i]); text = `вход, когда линия ${nm(price[0])} пересекает ${nm(price[1])} вверх, выход — вниз`; }
    else if (price.length === 1) { rule = { kind: 'price', a: at(price[0]) }; cross(i => k[i].c, i => price[0].v[i]); text = `вход, когда цена пересекает линию ${nm(price[0])} вверх, выход — вниз`; }
    else {
      const p = lines[0], hi = r.lines.length > 1 ? Math.max(...r.lines) : null, lo = r.lines.length > 1 ? Math.min(...r.lines) : null;
      if (hi > lo) { rule = { kind: 'zone', a: at(p), lo, hi }; zone(p.v, lo, hi); text = `вход, когда ${nm(p)} выходит вверх из зоны ниже ${lo}, выход — когда спускается из зоны выше ${hi}`; }
      else if (lines.length >= 2) { rule = { kind: 'two', a: at(p), b: at(lines[1]) }; cross(i => p.v[i], i => lines[1].v[i]); text = `вход, когда ${nm(p)} пересекает ${nm(lines[1])} вверх, выход — вниз`; }
      else { rule = { kind: 'zero', a: at(p) }; cross(i => p.v[i], () => 0); text = `вход, когда ${nm(p)} пересекает ноль вверх, выход — вниз`; }
    }
    return { buy, sell, text, rule };
  }
  /* Линия нарисована по шкале цены? RSI рядом с ценой 60 спутать нельзя: у цены и линии должны совпадать и размах, и ход. */
  function onPrice(p, k) {
    if (p.pane || /rsi|stoch|macd|cci|adx|mfi|\bdi\b|atr|volume|объ[её]м|%/i.test(p.title)) return false;
    const st = Math.max(1, Math.floor(k.length / 300)); let n = 0, e = 0, mv = 0, md = 0; const a = [], b = [];
    for (let i = 0; i < k.length; i += st) if (ok(p.v[i])) { n++; e += Math.abs(p.v[i] / k[i].c - 1); a.push(p.v[i]); b.push(k[i].c); mv += p.v[i]; md += k[i].c; }
    if (!n) return false;
    mv /= n; md /= n; let xy = 0, xx = 0, yy = 0; a.forEach((x, i) => { xy += (x - mv) * (b[i] - md); xx += (x - mv) ** 2; yy += (b[i] - md) ** 2; });
    return e / n < 0.5 && (xx === 0 || xy / Math.sqrt(xx * yy) > 0.5);
  }

  const isStrategy = prog => [...prog.info.calls].some(c => c === 'strategy.entry' || c === 'strategy.order');
  /* Сигналы индикатора: метки, переменные или линии. o.src закрепляет выбор, сделанный раньше на других свечах. */
  function signals(prog, k, o = {}) {
    const r = run(prog, k, { tf: o.tf, name: o.name }), pin = o.src && o.src.from !== 'strategy' ? o.src : null;
    const pick = list => { const buy = list.filter(m => m.kind === 'buy' && m.at.length), sell = list.filter(m => m.kind === 'sell' && m.at.length); return pin || buy.length || sell.length ? { buy: buy.flatMap(m => m.at), sell: sell.flatMap(m => m.at), names: [...buy, ...sell] } : null; };
    let s = null, src, text = '';
    if (pin) { src = pin; s = pin.from === 'lines' ? guess(k, r, prog.info.overlay, pin.rule) : pick(pin.from === 'vars' ? r.vars.filter(v => pin.names.includes(v.name)) : r.marks); }
    else if ((s = pick(r.marks))) { src = { from: 'marks' }; text = 'сигналы — метки покупки и продажи самого индикатора'; }
    else if ((s = pick(r.vars)) && s.buy.length && s.sell.length) { src = { from: 'vars', names: s.names.map(v => v.name) }; text = `сигналы — переменные ${s.names.map(v => '«' + v.name + '»').join(', ')}`; }
    else if ((s = guess(k, r, prog.info.overlay))) { src = { from: 'lines', rule: s.rule }; text = `готовых сигналов в скрипте нет, поэтому взято правило: ${s.text}`; }
    else fail('В скрипте нет ни сигналов, ни линий: торговать не по чему. Добавьте plot(…), plotshape(…) или strategy.entry(…).');
    return { r, buy: new Set(s.buy), sell: new Set(s.sell), src, from: src.from, text };
  }
  /* Индикатор для графика: линии на цене и под ней, сигналы — номера свечей, на закрытии которых они появились. */
  function study(prog, k, o = {}) {
    let s;
    if (isStrategy(prog)) { const t = test(prog, k, o), at = side => new Set(t.trades.filter(x => x.side === side).map(x => Math.max(0, x.in - (x.inside ? 0 : 1)))); s = { r: { plots: t.plots, lines: t.lines }, buy: at('long'), sell: at('short'), src: { from: 'strategy' } }; }
    else s = signals(prog, k, o);
    const plots = s.r.plots.filter(p => p.v.some(ok)).map(p => ({ title: p.title, v: p.v, price: prog.info.overlay !== false && onPrice(p, k) }));
    const low = plots.filter(p => !p.price), size = p => { let m = 0; for (const v of p.v) if (ok(v)) m = Math.max(m, Math.abs(v)); return m; }, s0 = low[0] && size(low[0]);
    return { over: plots.filter(p => p.price).slice(0, 4), pane: low.filter(p => size(p) < s0 * 8 && size(p) > s0 / 8 || p === low[0]).slice(0, 3), lines: low.length ? s.r.lines.slice(0, 4) : [], buy: s.buy, sell: s.sell, src: s.src };
  }

  /* Полная проверка: сделки, счёт, линии для показа и пояснение, откуда взялись сигналы. */
  function test(prog, k, o = {}) {
    const opt = { dir: 'both', size: 1, sl: null, tp: null, trail: null, be: false, from: 0, ...o }, broker = Broker(k, opt), warns = new Set(prog.warns);
    let r, from = 'strategy', text = '', src = { from };
    if (isStrategy(prog)) { r = run(prog, k, { ...o, broker }); }
    else {
      const s = signals(prog, k, o); r = s.r; ({ from, text, src } = s); const { buy, sell } = s;
      R = { k, i: 0, tick: 0 };
      try { for (let i = 0; i < k.length; i++) { R.i = i; broker.step(i); if (buy.has(i) && !sell.has(i)) broker.signal('buy'); else if (sell.has(i) && !buy.has(i)) broker.signal('sell'); } } finally { R = null; }
    }
    broker.end();
    const plots = r.plots.filter(p => p.v.some(ok)).map(p => ({ title: p.title, v: p.v, price: prog.info.overlay !== false && onPrice(p, k) }));
    return { trades: broker.trades, eq: broker.eq, plots, lines: r.lines, from, src, text, warns: [...warns], stats: stats(k, broker.trades, broker.eq, opt.from) };
  }
  /* Торговля в реальном времени тем же исполнителем, что и проверка. Последняя свеча k ещё не закрыта.
     o.src — откуда брать сигналы, как решила проверка; recs, done, start — см. Broker.
     Возвращает сделки, открытую позицию с её уровнями и ждущие заявки. */
  function live(prog, k, o) {
    const n = k.length - 1, opt = { dir: 'both', size: 1, sl: null, tp: null, trail: null, be: false, ...o, from: 0, live: { recs: o.recs || [], done: o.done, start: o.start } }, broker = Broker(k, opt), src = o.src || { from: 'strategy' };
    if (src.from === 'strategy') run(prog, k, { tf: o.tf, name: o.name, broker, open: true });
    else {
      const { buy, sell } = signals(prog, k.slice(0, n), { tf: o.tf, name: o.name, src });
      R = { k, i: 0, tick: 0 };
      try { for (let i = 0; i <= n; i++) { R.i = i; broker.step(i); if (i < n && buy.has(i) !== sell.has(i)) broker.signal(buy.has(i) ? 'buy' : 'sell'); } } finally { R = null; }
    }
    const p = broker.pos;
    return {
      trades: broker.trades.map(t => ({ rec: t.rec, id: t.id, side: t.side, t: t.tIn, entry: t.entry, inside: !!t.inside, out: t.tOut, exit: t.exit, why: t.why, atOpen: t.atOpen, ...lastLevels(t.levels) })),
      pos: p && { rec: p.rec, id: p.id, side: p.side, t: k[p.in].t, entry: p.entry, inside: !!p.inside, sl: p.sl ?? null, tp: p.tp ?? null, mv: p.mv || null, moved: !!p.moved, name: p.name || null },
      orders: [...broker.pending.values()].filter(q => (q.limit != null || q.stop != null) && (opt.dir === 'both' || opt.dir === q.side)).map(q => ({ side: q.side, limit: q.limit, stop: q.stop }))
    };
  }
  const lastLevels = l => { const x = l[l.length - 1] || {}; return { sl: x.sl ?? null, tp: x.tp ?? null }; };
  function stats(k, trades, eq, from) {
    let peak = START, dd = 0; for (const v of eq) { peak = Math.max(peak, v); dd = Math.max(dd, 1 - v / peak); }
    const done = trades.filter(t => t.out != null), sum = f => done.reduce((s, t) => s + (f(t.got) ? Math.abs(t.got) : 0), 0), gain = sum(x => x > 0), loss = sum(x => x < 0);
    const wins = done.filter(t => t.pnl > 1e-9).length;
    return { start: START, end: eq[eq.length - 1], ret: eq[eq.length - 1] / START - 1, n: done.length, wins, win: done.length ? wins / done.length : null, dd, pf: loss ? gain / loss : null, hold: k[k.length - 1].c * (1 - FEE) ** 2 / k[from].o - 1, avg: done.length ? done.reduce((s, t) => s + t.pnl, 0) / done.length : null };
  }

  const api = { compile, run, test, live, signals, study, ScriptError, START };
  if (typeof module !== 'undefined') module.exports = api; else root.Script = api;
})(typeof window === 'undefined' ? {} : window);
