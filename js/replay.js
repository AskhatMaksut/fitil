/* Показ проверки как видео: свечи идут по порядку, сделки открываются и закрываются по очереди.
   Кадр зависит только от времени T, поэтому можно перематывать и записывать в файл. */
(function () {
  'use strict';
  const { num, fmtPrice, signed, pct } = Common, FEE = Core.FEE;
  const clamp = Core.clamp, mix = (a, b, u) => a + (b - a) * u;
  const RUN_MIN = 0.9, RUN_MAX = 6, LEAD = 14;

  /* Где была цена внутри ещё не закрытой свечи: сначала к ближнему краю, потом к дальнему, потом к закрытию. */
  function partial(c, u) {
    if (u >= 0.98) return c;
    const pts = c.c >= c.o ? [c.o, c.l, c.h, c.c] : [c.o, c.h, c.l, c.c], x = u * 3, j = Math.min(2, Math.floor(x)), now = mix(pts[j], pts[j + 1], x - j), seen = [...pts.slice(0, j + 1), now];
    return { t: c.t, o: c.o, c: now, h: Math.max(...seen), l: Math.min(...seen) };
  }

  /* Сценарий: подвод к сделке, вход, ход сделки, выход. Длинные места сжаты. */
  function timeline(res, list) {
    const segs = []; let t = 0, at = Math.max(0, (list.length ? list[0].in : res.from + 40) - 45);
    const add = (kind, a, b, dur, tr, no) => { segs.push({ kind, a, b, dur, tr, no, t0: t }); t += dur; };
    list.forEach((tr, i) => {
      const gap = tr.in - at;
      if (gap > LEAD) add('skip', at, tr.in - LEAD, clamp((gap - LEAD) * 0.03, 0.3, 1.1), tr, i);
      if (gap > 0) add('lead', Math.max(at, tr.in - LEAD), tr.in, Math.min(gap, LEAD) * 0.07, tr, i);
      add('enter', tr.in, tr.in, 1.1, tr, i);
      const out = tr.out == null ? res.k.length - 0.01 : tr.atOpen ? tr.out : tr.out + 0.99;
      add('run', tr.in, out, clamp((out - tr.in) * 0.13, RUN_MIN, RUN_MAX), tr, i);
      add('exit', out, out, 1.6, tr, i); at = out;
    });
    const end = list.length && list[list.length - 1].out == null ? at : Math.min(res.k.length - 0.01, at + 10);
    if (end > at) add('skip', at, end, 0.6, null, list.length);
    add('end', Math.max(at, end), Math.max(at, end), 3.5, null, list.length);
    return { segs, total: t };
  }

  class Painter {
    constructor(res, list) { this.res = res; this.list = list; Object.assign(this, timeline(res, list)); this.y = null; this.lastT = -1; }
    at(T) {
      const { segs } = this; let a = 0, b = segs.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (segs[m].t0 <= T) a = m; else b = m - 1; }
      const s = segs[a], u = s.dur ? clamp((T - s.t0) / s.dur, 0, 1) : 1; return { s, u, j: a, p: mix(s.a, s.b, u) };
    }
    view(f, base) {
      const inTrade = (p, tr) => clamp(p - tr.in + base * 0.35, base, 700), { s, u, j, p } = f;
      if (s.kind === 'enter' || s.kind === 'run' || s.kind === 'exit') return inTrade(p, s.tr);
      for (let q = j - 1; q >= 0 && q >= j - 2; q--) if (this.segs[q].kind === 'exit') return mix(inTrade(this.segs[q].b, this.segs[q].tr), base, s.kind === 'end' ? 0 : clamp(u * 1.5 + (j - q - 1), 0, 1));
      return base;
    }
    draw(g, w, h, T, C, font = 'Bahnschrift, "Segoe UI", system-ui, sans-serif') {
      const { res } = this, { k } = res, f = this.at(T), { s, u, p } = f, F = (px, bold) => { g.font = `${bold ? '600 ' : ''}${px}px ${font}`; };
      const small = w < 560, i0 = clamp(Math.floor(p), 0, k.length - 1), live = partial(k[i0], s.kind === 'enter' ? 0 : p - i0);
      const axis = small ? 62 : 74, top = small ? 62 : 46, bottom = 22, pane = res.pane.length ? Math.round((h - top - bottom) * 0.22) : 0, W = w - axis, H = h - top - bottom - pane - (pane ? 8 : 0);
      const n = this.view(f, clamp(Math.round(W / 9), 38, 100)), step = W * 0.86 / n, X = i => W * 0.86 - (p - i) * step + step / 2, first = Math.max(0, Math.floor(p - n) - 1);
      const inTr = s.kind === 'enter' || s.kind === 'run' || s.kind === 'exit' ? s.tr : null;
      g.save(); g.fillStyle = C.panel; g.fillRect(0, 0, w, h); g.textBaseline = 'middle';

      // шкала цены: плавно следует за видимыми свечами
      let lo = live.l, hi = live.h; for (let i = first; i < i0; i++) { if (k[i].l < lo) lo = k[i].l; if (k[i].h > hi) hi = k[i].h; }
      const lev = inTr && inTr.levels.length ? [...inTr.levels].reverse().find(q => q.i <= i0) || inTr.levels[0] : null, span = hi - lo || hi * 0.01;
      if (lev) for (const v of [lev.sl, lev.tp]) if (v != null && v > lo - span && v < hi + span) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      const pad = (hi - lo) * 0.1 || hi * 0.005; lo -= pad; hi += pad;
      const dt = T - this.lastT; this.lastT = T;
      if (!this.y || dt < 0 || dt > 1.5) this.y = { lo, hi }; else { const q = 1 - Math.exp(-dt / 0.18); this.y.lo = Math.min(mix(this.y.lo, lo, q), live.l); this.y.hi = Math.max(mix(this.y.hi, hi, q), live.h); }
      ({ lo, hi } = this.y); const Y = v => top + (hi - v) / (hi - lo) * H;

      F(12); g.lineWidth = 1; g.textAlign = 'left';
      for (const v of Charts.ticks(lo, hi, small ? 4 : 6)) { const y = Math.round(Y(v)) + 0.5; if (y < top + 6 || y > top + H - 4) continue; g.strokeStyle = C.line; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); g.fillStyle = C.ink2; g.fillText(fmtPrice(v), W + 6, y); }
      const every = Math.max(1, Math.round(n / (small ? 3 : 6))); g.textAlign = 'center';
      for (let i = first - first % every; i <= i0; i += every) if (i >= 0 && X(i) > 40 && X(i) < W - 40) { g.fillStyle = C.ink2; g.fillText(new Date(k[i].t).toLocaleString('ru-RU', res.tf === '1d' ? { day: '2-digit', month: '2-digit', year: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }), X(i), h - bottom / 2); }

      g.save(); g.beginPath(); g.rect(0, top, W, H); g.clip();
      // стоп и тейк текущей сделки
      if (inTr) {
        const x0 = X(inTr.in) - step / 2, x1 = Math.max(x0 + 2, X(p) - step / 2 + (s.kind === 'enter' ? W * 0.12 * u : 4)), box = (v, c) => { g.globalAlpha = 0.14; g.fillStyle = c; g.fillRect(x0, Math.min(Y(v), Y(inTr.entry)), x1 - x0, Math.abs(Y(v) - Y(inTr.entry))); g.globalAlpha = 1; };
        const good = (v, d) => v != null && (v - inTr.entry) * (inTr.side === 'short' ? -1 : 1) * d > 0;
        if (lev && good(lev.sl, -1)) box(lev.sl, C.down); if (lev && good(lev.tp, 1)) box(lev.tp, C.up);
        for (const [key, c] of [['sl', C.down], ['tp', C.up]]) { g.strokeStyle = c; g.lineWidth = 1.5; g.beginPath(); inTr.levels.forEach((q, j) => { if (q[key] == null || q.i > i0) return; const nx = inTr.levels[j + 1], a = X(q.i) - step / 2, b = nx && nx.i <= i0 ? X(nx.i) - step / 2 : x1; g.moveTo(a, Y(q[key])); g.lineTo(b, Y(q[key])); }); g.stroke(); }
        g.strokeStyle = C.ink; g.lineWidth = 1; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(x0, Y(inTr.entry)); g.lineTo(x1, Y(inTr.entry)); g.stroke(); g.setLineDash([]);
      }
      // линии индикаторов — только по закрытым свечам
      const lines = [C.a, C.b, C.ink2, C.up], plot = (v, y, c) => { g.strokeStyle = c; g.lineWidth = 1.6; g.lineJoin = 'round'; g.beginPath(); let pen = false; for (let i = first; i < (p - i0 > 0.97 ? i0 + 1 : i0); i++) { if (v[i] !== v[i]) { pen = false; continue; } if (pen) g.lineTo(X(i), y(v[i])); else g.moveTo(X(i), y(v[i])); pen = true; } g.stroke(); };
      res.over.forEach((q, j) => plot(q.v, Y, lines[j % 4]));
      // свечи
      const bw = Math.max(1, step * 0.66);
      for (let i = first; i <= i0; i++) {
        const c = i === i0 ? live : k[i], x = X(i), up = c.c >= c.o; g.strokeStyle = g.fillStyle = up ? C.up : C.down; g.lineWidth = Math.max(1, Math.min(1.6, step * 0.16));
        g.beginPath(); g.moveTo(x, Y(c.h)); g.lineTo(x, Y(c.l)); g.stroke(); g.fillRect(x - bw / 2, Math.min(Y(c.o), Y(c.c)), bw, Math.max(1, Math.abs(Y(c.o) - Y(c.c))));
      }
      // входы и выходы, которые уже случились
      const arrow = (x, y, dir, c, z = 8) => { g.fillStyle = c; g.strokeStyle = C.panel; g.lineWidth = 2; g.beginPath(); g.moveTo(x, y); g.lineTo(x - z, y + dir * z * 1.5); g.lineTo(x + z, y + dir * z * 1.5); g.closePath(); g.stroke(); g.fill(); };
      for (const tr of res.trades) {
        if (tr.in > p || (tr === s.tr && (s.kind === 'skip' || s.kind === 'lead'))) break;
        const done = tr.out != null && (tr === s.tr ? s.kind === 'exit' : (tr.atOpen ? tr.out : tr.out + 0.98) <= p), xi = X(tr.in) - (tr.inside ? 0 : step / 2), xo = done && X(tr.out) - (tr.atOpen ? step / 2 : 0); if ((done ? xo : W) < 0) continue;
        if (done) { g.strokeStyle = tr.pnl > 0 ? C.up : C.down; g.lineWidth = 1.5; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(xi, Y(tr.entry)); g.lineTo(xo, Y(tr.exit)); g.stroke(); g.setLineDash([]); }
        const L = tr.side !== 'short', pulse = tr === s.tr && s.kind === 'enter' ? 1 + 0.6 * Math.sin(Math.min(1, u * 2) * Math.PI) : 1;
        arrow(xi, Y(tr.entry) + (L ? 5 : -5), L ? 1 : -1, C.a, 8 * pulse);
        if (done) { const z = tr === s.tr && s.kind === 'exit' ? 6 * (1 + 0.6 * Math.sin(Math.min(1, u * 2) * Math.PI)) : 5; g.fillStyle = tr.pnl > 0 ? C.up : C.down; g.strokeStyle = C.panel; g.lineWidth = 2; g.beginPath(); g.arc(xo, Y(tr.exit), z, 0, 7); g.stroke(); g.fill(); }
      }
      g.restore();

      // подписи справа
      const tag = (v, text, bg, fg) => { const y = clamp(Y(v), top + 9, top + H - 9); g.fillStyle = bg; g.fillRect(W + 1, y - 9, axis - 1, 18); g.fillStyle = fg; g.textAlign = 'left'; F(12, true); g.fillText(text, W + 6, y); };
      if (lev && lev.sl != null && Y(lev.sl) > top && Y(lev.sl) < top + H) tag(lev.sl, fmtPrice(lev.sl), C.down, '#fff'); if (lev && lev.tp != null && Y(lev.tp) > top && Y(lev.tp) < top + H) tag(lev.tp, fmtPrice(lev.tp), C.up, '#fff');
      tag(live.c, fmtPrice(live.c), C.action, C.onAction);

      // нижнее окно: RSI, MACD и подобное
      if (pane) {
        const y0 = h - bottom - pane; let a = Infinity, b = -Infinity; for (const q of res.pane) for (let i = first; i < i0; i++) if (q.v[i] === q.v[i]) { a = Math.min(a, q.v[i]); b = Math.max(b, q.v[i]); }
        for (const v of res.lines) { a = Math.min(a, v); b = Math.max(b, v); }
        g.fillStyle = C.soft; g.fillRect(0, y0, W, pane);
        if (a < b || a === b) { if (a === b) { a -= 1; b += 1; } const m = (b - a) * 0.08; a -= m; b += m; const y = v => y0 + (b - v) / (b - a) * pane; g.save(); g.beginPath(); g.rect(0, y0, W, pane); g.clip(); for (const v of res.lines) { g.strokeStyle = C.ink2; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(0, y(v)); g.lineTo(W, y(v)); g.stroke(); g.setLineDash([]); } res.pane.forEach((q, j) => plot(q.v, y, lines[j % 4])); g.restore(); F(12); g.fillStyle = C.ink2; g.textAlign = 'left'; for (const v of Charts.ticks(a, b, 3)) if (y(v) > y0 + 7 && y(v) < y0 + pane - 7) g.fillText(num(v, Math.abs(b - a) > 10 ? 0 : Math.abs(b - a) > 0.1 ? 2 : 5), W + 6, y(v)); }
        this.names(g, res.pane, 8, y0 + 11, lines, C, W, F);
      }
      this.names(g, res.over, 8, top + H - 11, lines, C, W, F);

      // верхняя строка: что проверяем и счёт на этот момент
      const past = res.trades.filter(t => t.out != null && (t === s.tr ? s.kind === 'exit' : t.out + (t.atOpen ? 0 : 0.98) <= p)), wins = past.filter(t => t.pnl > 1e-9).length, bal = s.kind === 'end' ? res.eq[res.eq.length - 1] : s.kind === 'exit' ? res.eq[Math.min(i0, k.length - 1)] : i0 ? res.eq[i0 - 1] : res.start, d = bal / res.start - 1;
      g.fillStyle = C.panel; g.fillRect(0, 0, w, top - 6); g.fillStyle = C.line; g.fillRect(0, top - 6, w, 1);
      const y1 = small ? 16 : 20; g.textAlign = 'left'; F(small ? 14 : 16, true); g.fillStyle = C.ink; const name = `${res.sym}/USDT, ${res.tfName}`; g.fillText(name, 10, y1); const nw = g.measureText(name).width;
      F(12); g.fillStyle = C.ink2; const at = new Date(k[i0].t).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }); g.fillText(at, 22 + nw, y1);
      const parts = [['Сделок ', String(past.length)], ['в плюс ', past.length ? num(wins / past.length * 100, 0) + ' %' : '—'], ['Счёт ', num(bal, 0)], ['', pct(d), d > 0 ? C.up : d < 0 ? C.down : C.ink]];
      let x = w - 10; const y2 = small ? 40 : y1; if (small) { x = 10; g.textAlign = 'left'; for (const [a, b, c] of parts) { F(13); g.fillStyle = C.ink2; g.fillText(a, x, y2); x += g.measureText(a).width; F(13, true); g.fillStyle = c || C.ink; g.fillText(b, x, y2); x += g.measureText(b).width + 12; } }
      else { g.textAlign = 'right'; for (const [a, b, c] of parts.reverse()) { F(15, true); g.fillStyle = c || C.ink; g.fillText(b, x, y2); x -= g.measureText(b).width; F(13); g.fillStyle = C.ink2; g.fillText(a, x, y2); x -= g.measureText(a).width + 16; } }

      this.caption(g, f, live, { W, top, small, C, F });
      if (s.kind === 'end') this.finale(g, w, h, u, C, F, small);
      g.restore();
    }
    names(g, list, x, y, colors, C, W, F) { F(12); g.textAlign = 'left'; list.forEach((q, j) => { const t = q.title || 'линия', tw = g.measureText(t).width; if (x + tw + 24 > W) return; g.globalAlpha = 0.85; g.fillStyle = C.panel; g.fillRect(x - 3, y - 8, tw + 24, 16); g.globalAlpha = 1; g.fillStyle = colors[j % 4]; g.fillRect(x, y - 1, 12, 3); g.fillStyle = C.ink2; g.fillText(t, x + 16, y); x += tw + 32; }); }
    caption(g, { s, u, p }, live, { W, top, small, C, F }) {
      const tr = s.tr; let a, b = '', c = C.ink, big = false;
      if (s.kind === 'skip') { if (u < 0.02) return; a = tr ? `Перемотка до сделки ${this.no(tr)}` : 'До конца показа'; }
      else if (s.kind === 'enter') { a = `Сделка ${this.no(tr)}: ${tr.side === 'short' ? 'открыли шорт' : 'купили'} по ${fmtPrice(tr.entry)}`; const l = tr.levels[0] || {}; b = [l.sl != null && `стоп ${fmtPrice(l.sl)}`, l.tp != null && `тейк ${fmtPrice(l.tp)}`].filter(Boolean).join(', '); big = true; }
      else if (s.kind === 'run') { const v = Core.worth({ side: tr.side, entry: tr.entry, qty: (1 - FEE) / tr.entry }, live.c) - 1; a = `В сделке ${this.no(tr)}: ${pct(v)}`; c = v > 0 ? C.up : C.down; }
      else if (s.kind === 'exit') { a = `${tr.out == null ? 'Сделка ещё открыта' : 'Вышли'} по ${fmtPrice(tr.exit)}: ${pct(tr.pnl)}`; b = `${tr.out == null ? '' : { Стоп: 'сработал стоп, ', Тейк: 'сработал тейк, ', Сигнал: 'по сигналу, ', Трейлинг: 'по трейлингу, ', Безубыток: 'в безубыток, ' }[tr.why] || ''}${signed(tr.got)} USDT`; c = tr.pnl > 0 ? C.up : C.down; big = true; }
      else return;
      const pop = big ? Math.min(1, u * 6) : 1, fs = big ? (small ? 16 : 20) : 14; F(fs, true); const tw = g.measureText(a).width; F(13); const bw = Math.min(W - 16, Math.max(tw, b ? g.measureText(b).width : 0) + 28), bh = b ? fs + 36 : fs + 16, x = 8, y = top + 6 + (1 - pop) * -8;
      g.globalAlpha = pop * 0.95; g.fillStyle = C.panel; g.strokeStyle = C.line; g.lineWidth = 1; g.beginPath(); g.roundRect(x, y, bw, bh, 4); g.fill(); g.stroke(); g.globalAlpha = pop; g.fillStyle = c; g.fillRect(x, y + 1, 4, bh - 2);
      g.textAlign = 'left'; F(fs, true); g.fillStyle = C.ink; g.fillText(a, x + 14, y + 8 + fs / 2, bw - 20); if (b) { F(13); g.fillStyle = C.ink2; g.fillText(b, x + 14, y + bh - 14); } g.globalAlpha = 1;
    }
    no(tr) { return `${this.res.trades.indexOf(tr) + 1} из ${this.res.trades.length}`; }
    finale(g, w, h, u, C, F, small) {
      const st = this.res.stats, q = Math.min(1, u * 5); g.globalAlpha = 0.88 * q; g.fillStyle = C.panel; g.fillRect(0, 0, w, h); g.globalAlpha = q; g.textAlign = 'center';
      F(16); g.fillStyle = C.ink2; g.fillText(`Итог: ${this.res.sym}, ${this.res.tfName}, ${this.res.period}`, w / 2, h / 2 - 66, w - 20);
      F(small ? 44 : 60, true); g.fillStyle = st.ret > 0 ? C.up : st.ret < 0 ? C.down : C.ink; g.fillText(pct(st.ret), w / 2, h / 2 - 14);
      F(small ? 14 : 17); g.fillStyle = C.ink; g.fillText(`Сделок ${st.n}, в плюс ${st.win == null ? '—' : num(st.win * 100, 0) + ' %'}, просадка ${num(st.dd * 100, 1)} %`, w / 2, h / 2 + 40, w - 20);
      F(13); g.fillStyle = C.ink2; g.fillText(`Просто держать ${this.res.sym}: ${pct(st.hold)}. Проверка на истории, комиссия 0,1 %`, w / 2, h / 2 + 68, w - 20); g.globalAlpha = 1;
    }
  }

  const SUB = 76;
  /* Пояснение внизу записанного видео: голос браузер в файл не отдаёт. */
  function subtitles(g, text, C) {
    g.fillStyle = C.soft; g.fillRect(0, 540 - SUB, 960, SUB); if (!text) return;
    let lines, px = 17; do { px--; g.font = `${px}px Bahnschrift, "Segoe UI", system-ui, sans-serif`; lines = ['']; for (const w of text.split(' ')) { const t = lines[lines.length - 1]; if (t && g.measureText(t + ' ' + w).width > 920) lines.push(w); else lines[lines.length - 1] = t ? t + ' ' + w : w; } } while (lines.length * (px + 5) > SUB - 8 && px > 10);
    g.fillStyle = C.ink; g.textAlign = 'center'; g.textBaseline = 'middle'; lines.forEach((l, i) => g.fillText(l, 480, 540 - SUB / 2 + (i - (lines.length - 1) / 2) * (px + 5)));
  }

  /* Плеер на странице. story — пояснения (voice.js), onTick(T, total) — после каждого кадра. */
  class Player {
    constructor(cv, { onTick, onState, story = null }) {
      Object.assign(this, { cv, onTick, onState, story, T: 0, speed: 1, playing: false, painter: null, rec: null });
      new ResizeObserver(() => this.draw()).observe(cv);
      this.loop = this.loop.bind(this);
      document.addEventListener('visibilitychange', () => { this.prev = null; const r = this.rec && this.rec.mr; if (!r) return; if (document.hidden && r.state === 'recording') r.pause(); else if (!document.hidden && r.state === 'paused') r.resume(); });
    }
    load(res, list) { this.stopRecord(true); this.painter = new Painter(res, list); this.T = 0; this.pause(); if (this.story) this.story.load(this.painter); this.draw(); }
    clear() { this.stopRecord(true); this.pause(); this.painter = null; if (this.story) this.story.load(null); }
    get total() { return this.painter ? this.painter.total : 0; }
    play() { if (!this.painter || this.playing) return; if (this.T >= this.total) { this.T = 0; if (this.story) this.story.seek(0); } this.playing = true; this.prev = null; this.onState(); requestAnimationFrame(this.loop); }
    pause() { if (this.rec) return; this.playing = false; if (this.story) this.story.pause(); this.onState(); }
    seek(T) { if (this.rec) return; this.T = clamp(T, 0, this.total); if (this.story) this.story.seek(this.T); this.draw(); }
    /* К началу сделки: d = 1 — следующая, −1 — эта или предыдущая. */
    jump(d) { const e = this.painter ? this.painter.segs.filter(s => s.kind === 'enter') : [], t = d > 0 ? e.find(s => s.t0 > this.T) : [...e].reverse().find(s => s.t0 < this.T - 1.2); this.seek(t ? t.t0 + 0.25 : d > 0 ? this.total : 0); }
    show(tr) { const s = this.painter && this.painter.segs.find(q => q.tr === tr && (q.kind === 'lead' || q.kind === 'enter')); if (s) this.seek(s.t0); return !!s; }
    loop(now) {
      if (!this.playing) return;
      if (this.prev != null) { const sec = Math.min(0.1, (now - this.prev) / 1000), to = this.T + sec * this.speed; this.T = this.story ? this.story.step(this.T, to, sec) : to; }
      this.prev = now; const end = this.T >= this.total; if (end) this.T = this.total;
      this.draw(); if (end) { this.playing = false; if (this.rec) this.stopRecord(); this.onState(); } else requestAnimationFrame(this.loop);
    }
    draw() {
      const { cv } = this, r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1, W = Math.round(r.width * d), H = Math.round(r.height * d); if (!W || !this.painter) return;
      if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
      const g = cv.getContext('2d'), C = Charts.palette(); g.setTransform(d, 0, 0, d, 0, 0); this.painter.draw(g, r.width, r.height, this.T, C);
      if (this.rec) { const q = this.rec; q.g.setTransform(q.k, 0, 0, q.k, 0, 0); const on = this.story && this.story.on; q.painter.draw(q.g, 960, on ? 540 - SUB : 540, this.T, C); if (on) subtitles(q.g, this.story.text, C); }
      this.onTick(this.T, this.total);
    }
    static format() { return window.MediaRecorder && HTMLCanvasElement.prototype.captureStream ? ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01F', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find(t => MediaRecorder.isTypeSupported(t)) || null : null; }
    /* Записывает показ с начала в файл 1280×720. Готовый файл отдаёт в done(blob, расширение). */
    record(done) {
      const type = Player.format(); if (!type || !this.painter) return false;
      this.playing = false; const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
      const q = { g: c.getContext('2d'), k: 1280 / 960, painter: new Painter(this.painter.res, this.painter.list), parts: [], done, type };
      this.rec = q; this.T = 0; if (this.story) { this.story.silent = true; this.story.seek(0); } this.draw();
      q.stream = c.captureStream(30); q.mr = new MediaRecorder(q.stream, { mimeType: type, videoBitsPerSecond: 5e6 });
      q.mr.ondataavailable = e => { if (e.data.size) q.parts.push(e.data); };
      q.mr.onerror = () => { q.failed = true; this.stopRecord(true); };
      q.mr.onstop = () => { q.stream.getTracks().forEach(t => t.stop()); q.done(q.drop ? null : new Blob(q.parts, { type: type.split(';')[0] }), type.includes('mp4') ? 'mp4' : 'webm', q.failed); };
      q.mr.start(1000); this.prev = null; this.playing = true; this.onState(); requestAnimationFrame(this.loop); return true;
    }
    stopRecord(drop = false) { const q = this.rec; if (!q) return; this.rec = null; q.drop = drop; this.playing = false; if (this.story) { this.story.silent = false; this.story.seek(this.T); } setTimeout(() => { if (q.mr.state !== 'inactive') q.mr.stop(); }, drop ? 0 : 200); this.onState(); }
  }
  window.Replay = { Player };
})();
