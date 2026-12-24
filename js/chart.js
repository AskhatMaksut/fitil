/* Графики на canvas: свечной (цена, объём, RSI) и простой линейный. */
(function () {
  'use strict';
  const css = n => getComputedStyle(document.documentElement).getPropertyValue('--' + n).trim();
  const palette = () => Object.fromEntries(['panel', 'line', 'soft', 'ink', 'ink2', 'up', 'down', 'a', 'b', 'c', 'd', 'e', 'f', 'action', 'onAction'].map(n => [n, css(n)]));
  const FONT = '12px Bahnschrift, "Segoe UI", system-ui, sans-serif';

  function setup(cv) {
    const r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    const W = Math.round(r.width * d), H = Math.round(r.height * d);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext('2d');
    g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, r.width, r.height);
    g.font = FONT; g.textBaseline = 'middle';
    return { g, w: r.width, h: r.height };
  }

  function ticks(lo, hi, n) {
    const raw = (hi - lo) / n || 1, p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
    const step = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p, out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v);
    return out;
  }

  class CandleChart {
    constructor(cv, { fmt, time, onHover }) {
      Object.assign(this, { cv, fmt, time, onHover });
      this.k = []; this.count = 110; this.right = 0; this.auto = true; this.scale = 1; this.shift = 0; this.hover = null; this.opts = {}; this.boxes = [];
      new ResizeObserver(() => this.draw()).observe(cv);
      let drag = null, pinch = null; const touches = new Map();
      const at = e => { const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top; return { x, y, zone: x > r.width - 72 ? 'price' : y > r.height - (e.pointerType === 'mouse' ? 22 : 44) ? 'time' : 'plot' }; }; // пальцу нужна полоса шире
      const two = () => { const [a, b] = [...touches.values()]; return { dx: Math.abs(a.x - b.x), dy: Math.abs(a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
      const limit = s => Math.max(0.1, Math.min(12, s));
      /* Щипок: в стороны растягивает время, вверх-вниз — цену. Свеча под пальцами остаётся на месте. */
      const startPinch = () => {
        const t = two();
        pinch = { ...t, count: this.count, scale: this.scale, shift: this.shift, wide: t.dx >= t.dy / 2, tall: t.dy >= t.dx / 2, back: this.right + this.count - t.x / this.step() };
      };
      const movePinch = () => {
        const t = two(), p = pinch, ratio = (a, b) => Math.max(24, a) / Math.max(24, b);
        if (p.wide) this.count = Math.round(Math.max(15, Math.min(1000, p.count * ratio(p.dx, t.dx))));
        if (p.tall) this.scale = limit(p.scale * ratio(p.dy, t.dy));
        if (this.scale !== 1 && this.plotH) this.shift = p.shift * this.scale / p.scale + (t.y - p.y) / this.plotH * this.scale;
        this.pan(p.back - this.count + t.x / this.step());
      };
      /* Шкалы и щипок забираем у браузера, иначе он прокручивает или увеличивает страницу.
         Один палец по самому графику вверх-вниз по-прежнему прокручивает страницу. */
      cv.addEventListener('touchstart', e => {
        const t = e.touches[0];
        if (e.touches.length > 1 || at({ clientX: t.clientX, clientY: t.clientY }).zone !== 'plot') e.preventDefault();
      }, { passive: false });
      cv.addEventListener('touchmove', e => { if (e.cancelable && (pinch || (drag && drag.zone !== 'plot'))) e.preventDefault(); }, { passive: false });
      let tap = 0;
      cv.addEventListener('pointerdown', e => {
        const p = at(e); cv.setPointerCapture(e.pointerId); touches.set(e.pointerId, p);
        if (touches.size === 2) { startPinch(); drag = null; tap = 0; return; }
        drag = { ...p, right: this.right, count: this.count, scale: this.scale, shift: this.shift };
      });
      const end = e => { touches.delete(e.pointerId); drag = pinch = null; };
      cv.addEventListener('pointerup', e => {
        // двойное касание: на телефонах событие dblclick приходит не всегда
        if (e.pointerType !== 'mouse' && drag) {
          const p = at(e), still = Math.hypot(p.x - drag.x, p.y - drag.y) < 10, now = Date.now();
          if (still && now - tap < 350) { this.reset(); tap = 0; } else tap = still ? now : 0;
        }
        end(e);
      }); cv.addEventListener('pointercancel', end);
      cv.addEventListener('pointermove', e => {
        const p = at(e);
        if (touches.has(e.pointerId)) touches.set(e.pointerId, p);
        if (pinch && touches.size === 2) movePinch();
        else if (drag) {
          const dx = p.x - drag.x, dy = p.y - drag.y;
          if (drag.zone === 'price') this.scale = limit(drag.scale * Math.exp(dy / 180));
          else if (drag.zone === 'time') this.setCount(drag.count * Math.exp(-dx / 250));
          else {
            this.pan(drag.right + dx / this.step());
            // по вертикали двигаем, только если масштаб цены уже меняли: иначе график сам держит цену в кадре
            if (this.scale !== 1 && this.plotH) this.shift = drag.shift + dy / this.plotH * this.scale;
          }
        }
        const z = drag ? drag.zone : p.zone;
        cv.style.cursor = z === 'price' ? 'ns-resize' : z === 'time' ? 'ew-resize' : drag ? 'grabbing' : 'crosshair';
        this.hover = p; this.draw();
      });
      cv.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
      cv.addEventListener('dblclick', () => this.reset());
      cv.addEventListener('wheel', e => {
        e.preventDefault(); const f = e.deltaY > 0 ? 1.15 : 1 / 1.15;
        if (at(e).zone === 'price') { this.scale = limit(this.scale * f); this.draw(); } else this.zoom(f);
      }, { passive: false });
      cv.addEventListener('keydown', e => {
        const f = { ArrowLeft: () => this.pan(this.right + 10), ArrowRight: () => this.pan(this.right - 10), '+': () => this.zoom(1 / 1.2), '=': () => this.zoom(1 / 1.2), '-': () => this.zoom(1.2), End: () => this.reset() }[e.key];
        if (f) { e.preventDefault(); f(); }
      });
    }
    reset() { this.scale = 1; this.shift = 0; this.auto = true; this.count = 110; this.draw(); }
    setCount(n) { this.count = Math.round(Math.max(15, Math.min(1000, n))); this.draw(); }
    /* Номер свечи, внутри которой лежит момент t. */
    indexAt(t) { let a = 0, b = this.k.length - 1; if (t < this.k[0].t) return -1; while (a < b) { const m = (a + b + 1) >> 1; this.k[m].t <= t ? a = m : b = m - 1; } return a; }
    step() { return (this.cv.getBoundingClientRect().width - 72) / (this.count + 3); }
    pan(v) { this.auto = false; this.right = Math.round(Math.max(-Math.round(this.count * 0.6), Math.min(this.k.length - 20, v))); this.draw(); }
    zoom(f) { this.setCount(this.count * f); }
    /* own — свои индикаторы: over [{ v, color }], panes [{ title, items: [{ v, color, title }], lines }], marks. */
    set(k, ind, marks, own) { this.k = k; this.ind = ind; this.marks = marks; this.own = own || null; this.draw(); }

    draw() {
      const { g, w, h } = setup(this.cv), k = this.k, ind = this.ind;
      if (!k.length || w < 100) return;
      // пока вид не двигали, держим справа место под зоны открытой сделки
      if (this.auto) this.right = this.boxes.some(b => b.t1 == null) ? -Math.round(this.count * 0.22) : 0;
      const C = palette(), pw = w - 72, st = this.step(), full = h - 22, own = this.own, panes = own ? own.panes.slice(0, 2) : [], bot = full * (1 - [0, .17, .3][panes.length]);
      const edge = k.length - this.right, end = Math.min(k.length, edge), start = Math.max(0, edge - this.count);
      const X = i => (i - (edge - this.count) + 0.5) * st;
      const H1 = bot * 0.66, V0 = bot * 0.68, V1 = bot * 0.79, R0 = bot * 0.83, R1 = bot;

      let lo = Infinity, hi = -Infinity, vm = 0;
      for (let i = start; i < end; i++) {
        lo = Math.min(lo, k[i].l); hi = Math.max(hi, k[i].h); vm = Math.max(vm, k[i].v);
        if (this.opts.bb && ind && ind.bbStd[i]) { lo = Math.min(lo, ind.bbMid[i] - 2 * ind.bbStd[i]); hi = Math.max(hi, ind.bbMid[i] + 2 * ind.bbStd[i]); }
      }
      const n0 = lo, x0 = hi, room = hi - lo;
      if (own) for (const p of own.over) for (let i = start; i < end; i++) { const v = p.v[i]; if (v > n0 - room / 2 && v < x0 + room / 2) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
      const boxes = this.boxes.map(b => ({ ...b, i0: this.indexAt(b.t0), i1: b.t1 == null ? k.length - 1 : this.indexAt(b.t1) })).filter(b => b.i0 >= 0 && b.i0 < edge && b.i1 + 8 >= start);
      // очень далёкий уровень не растягивает график: иначе свечи сплющатся в линию
      const near = hi - lo, l0 = lo - near, h0 = hi + near;
      for (const b of boxes) for (const y of [b.sl, b.tp]) if (y && y >= l0 && y <= h0) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
      const pad = (hi - lo) * 0.07 || hi * 0.01; lo -= pad; hi += pad;
      const mid = (lo + hi) / 2 + this.shift * (hi - lo), half = (hi - lo) / 2 * this.scale;
      lo = mid - half; hi = mid + half;
      const Y = v => 6 + (hi - v) / (hi - lo) * (H1 - 6), RY = v => R0 + (100 - v) / 100 * (R1 - R0);
      this.plotH = H1 - 6;
      const hline = y => { g.beginPath(); g.moveTo(0, Math.round(y) + .5); g.lineTo(pw, Math.round(y) + .5); g.stroke(); };

      g.strokeStyle = C.line; g.lineWidth = 1; g.fillStyle = C.ink2; g.textAlign = 'left';
      const gt = ticks(lo, hi, 6);
      g.globalAlpha = .6; gt.forEach(v => hline(Y(v))); hline(RY(70)); hline(RY(30)); g.globalAlpha = 1;
      gt.forEach(v => g.fillText(this.fmt(v), pw + 8, Y(v)));
      g.fillText('70', pw + 8, RY(70)); g.fillText('30', pw + 8, RY(30));
      hline(R0 - 5);
      g.textAlign = 'center';
      const every = Math.max(1, Math.ceil(86 / st));
      for (let i = Math.ceil(start / every) * every; i < end; i += every) if (X(i) > 34 && X(i) < pw - 34) g.fillText(this.time(k[i].t), X(i), h - 9);

      g.save(); g.beginPath(); g.rect(0, 0, pw, h); g.clip();
      const line = (f, col, y, width = 2) => {
        g.beginPath(); let on = false;
        for (let i = start; i < end; i++) { const v = f(i); if (!Number.isFinite(v)) continue; on ? g.lineTo(X(i), y(v)) : g.moveTo(X(i), y(v)); on = true; }
        g.strokeStyle = col; g.lineWidth = width; g.lineJoin = 'round'; g.stroke();
      };
      if (ind && this.opts.bb) {
        line(i => ind.bbMid[i] + 2 * ind.bbStd[i], C.ink2, Y, 1); line(i => ind.bbMid[i] - 2 * ind.bbStd[i], C.ink2, Y, 1);
      }
      g.restore(); g.save(); g.beginPath(); g.rect(0, 0, pw, H1 + 4); g.clip();
      for (const b of boxes) this.drawBox(g, b, X, Y, st, C, pw);
      const bw = Math.max(1, Math.min(14, st - 2));
      for (let i = start; i < end; i++) {
        const c = k[i], up = c.c >= c.o, x = X(i);
        g.fillStyle = up ? C.up : C.down;
        g.fillRect(Math.round(x) - .5, Y(c.h), 1, Math.max(1, Y(c.l) - Y(c.h)));
        g.fillRect(x - bw / 2, Math.min(Y(c.o), Y(c.c)), bw, Math.max(1, Math.abs(Y(c.o) - Y(c.c))));
      }
      if (ind && this.opts.ema) { line(i => ind.ema20[i], C.a, Y); line(i => ind.ema50[i], C.b, Y); }
      if (own) for (const p of own.over) line(i => p.v[i], C[p.color], Y);
      for (const b of boxes) this.labelBox(g, b, X, Y, st, C, pw);
      {
        for (const m of (this.opts.sig ? this.marks || [] : []).concat(own ? own.marks : [])) {
          if (m.i < start || m.i >= end) continue;
          const buy = m.side === 'buy', x = X(m.i), y = buy ? Y(k[m.i].l) + 8 : Y(k[m.i].h) - 8, d = buy ? 1 : -1;
          g.beginPath(); g.moveTo(x, y); g.lineTo(x - 7, y + 12 * d); g.lineTo(x + 7, y + 12 * d); g.closePath();
          g.strokeStyle = C.panel; g.lineWidth = 4; g.stroke(); g.fillStyle = m.own ? (buy ? C.up : C.down) : C.ink; g.fill();
        }
      }
      g.restore(); g.save(); g.beginPath(); g.rect(0, 0, pw, h); g.clip();
      g.globalAlpha = .45;
      for (let i = start; i < end; i++) {
        const vh = k[i].v / (vm || 1) * (V1 - V0); g.fillStyle = k[i].c >= k[i].o ? C.up : C.down; g.fillRect(X(i) - bw / 2, V1 - vh, bw, vh);
      }
      g.globalAlpha = 1;
      if (ind) line(i => ind.rsi[i], C.ink2, RY, 1.5);
      g.fillStyle = C.ink2; g.textAlign = 'left'; g.fillText('Объём', 8, V0 + 2); g.fillText('RSI 14', 8, R0 + 7);

      g.restore();

      panes.forEach((p, q) => {
        const top = bot + (full - bot) / panes.length * q + 8, low = bot + (full - bot) / panes.length * (q + 1) - 3; let a = Infinity, b = -Infinity;
        for (const it of p.items) for (let i = start; i < end; i++) { const v = it.v[i]; if (Number.isFinite(v)) { a = Math.min(a, v); b = Math.max(b, v); } }
        for (const v of p.lines) if (Number.isFinite(a) && v > a - (b - a) && v < b + (b - a)) { a = Math.min(a, v); b = Math.max(b, v); }
        g.strokeStyle = C.line; g.lineWidth = 1; hline(top - 5); if (!Number.isFinite(a)) return; if (a === b) { a -= 1; b += 1; }
        const PY = v => low - (v - a) / (b - a) * (low - top); g.fillStyle = C.ink2; g.textAlign = 'left';
        g.fillText(this.fmt(b), pw + 8, top + 4); g.fillText(this.fmt(a), pw + 8, low - 5);
        g.save(); g.beginPath(); g.rect(0, top - 4, pw, low - top + 7); g.clip();
        g.setLineDash([3, 3]); for (const v of p.lines) hline(PY(v)); g.setLineDash([]);
        for (const it of p.items) line(i => it.v[i], C[it.color], PY, 1.5);
        g.fillStyle = C.ink2; g.fillText(p.title, 8, top + 6); g.restore();
      });

      const tag = (y, text, bg, fg) => { g.fillStyle = bg; g.fillRect(pw + 1, y - 9, 71, 18); g.fillStyle = fg; g.textAlign = 'left'; g.fillText(text, pw + 8, y); };
      const last = k[k.length - 1].c;
      if (last > lo && last < hi) {
        g.setLineDash([3, 3]); g.strokeStyle = C.ink2; hline(Y(last)); g.setLineDash([]);
        tag(Y(last), this.fmt(last), C.action, C.onAction);
      }

      let idx = k.length - 1;
      if (this.hover && this.hover.x < pw) {
        idx = Math.max(start, Math.min(end - 1, Math.round(this.hover.x / st - 0.5 + edge - this.count)));
        g.strokeStyle = C.ink2; g.globalAlpha = .7; g.beginPath(); g.moveTo(Math.round(X(idx)) + .5, 0); g.lineTo(Math.round(X(idx)) + .5, full); g.stroke();
        if (this.hover.y < H1) hline(this.hover.y);
        g.globalAlpha = 1;
        if (this.hover.y < H1) tag(this.hover.y, this.fmt(hi - (this.hover.y - 6) / (H1 - 6) * (hi - lo)), C.soft, C.ink);
      }
      if (this.onHover) this.onHover(idx);
    }

    /* Зоны сделки: зелёная от входа до тейка, красная от входа до стопа.
       Плотнее закрашен путь от входа до выхода, пунктир соединяет вход и выход. */
    boxX(b, X, st, pw) {
      const x0 = X(b.i0) - st / 2, xe = X(b.i1) + st / 2;
      return { x0, xe, x1: b.t1 == null ? Math.max(xe + 3 * st, Math.min(pw - 6, xe + Math.max(120, 14 * st))) : Math.max(xe, x0 + 6 * st) };
    }
    drawBox(g, b, X, Y, st, C, pw) {
      const { x0, xe, x1 } = this.boxX(b, X, st, pw), e = Y(b.entry), out = Y(b.exit);
      const zone = (y, col, xb, a) => { g.globalAlpha = a; g.fillStyle = col; g.fillRect(x0, Math.min(e, y), xb - x0, Math.abs(y - e)); };
      if (b.tp) zone(Y(b.tp), C.up, x1, .2); if (b.sl && (b.side === 'short' ? b.sl > b.entry : b.sl < b.entry)) zone(Y(b.sl), C.down, x1, .2); // стоп в плюсе рисуется только линией
      const win = b.side === 'short' ? b.exit < b.entry : b.exit > b.entry;
      zone(out, win ? C.up : C.down, xe, .22);
      g.globalAlpha = 1; g.lineWidth = 1;
      const seg = (y, col) => { g.strokeStyle = col; g.beginPath(); g.moveTo(x0, Math.round(y) + .5); g.lineTo(x1, Math.round(y) + .5); g.stroke(); };
      if (b.tp) seg(Y(b.tp), C.up); if (b.sl) seg(Y(b.sl), C.down); seg(e, C.ink2);
      g.strokeStyle = C.ink2; g.setLineDash([5, 4]); g.beginPath(); g.moveTo(x0, e); g.lineTo(X(b.i1), out); g.stroke(); g.setLineDash([]);
    }
    labelBox(g, b, X, Y, st, C, pw) {
      const { x0, x1 } = this.boxX(b, X, st, pw);
      if (b.t1 != null && x1 - x0 < 70) return; // у узких закрытых сделок подписи только мешали бы
      const x = Math.max(4, x0 + 4), up = b.side !== 'short';
      const text = (t, y) => { const w = g.measureText(t).width; g.globalAlpha = .85; g.fillStyle = C.panel; g.fillRect(x - 2, y - 8, w + 4, 16); g.globalAlpha = 1; g.fillStyle = C.ink; g.textAlign = 'left'; g.fillText(t, x, y); };
      if (b.tp) text('Тейк ' + this.fmt(b.tp), Y(b.tp) + (up ? -10 : 10)); if (b.sl) text('Стоп ' + this.fmt(b.sl), Y(b.sl) + (up ? 10 : -10));
      if (b.t1 == null) text(b.label, Y(b.entry));
    }
  }

  /* series: [{name, color: 'a' | 'b', v: number[]}], label(i) — подпись точки. */
  class LineChart {
    constructor(cv, { fmt }) {
      this.cv = cv; this.fmt = fmt; this.series = []; this.hx = null;
      new ResizeObserver(() => this.draw()).observe(cv);
      cv.addEventListener('pointermove', e => { this.hx = e.clientX - cv.getBoundingClientRect().left; this.draw(); });
      cv.addEventListener('pointerleave', () => { this.hx = null; this.draw(); });
    }
    set(series, label, n) { this.series = series; this.label = label; this.n = n || series[0].v.length; this.draw(); }
    draw() {
      const { g, w, h } = setup(this.cv), C = palette();
      const all = this.series.flatMap(s => s.v); if (!all.length || w < 60) return;
      let lo = Math.min(...all), hi = Math.max(...all); const pad = (hi - lo) * .1 || .01; lo -= pad; hi += pad;
      const pw = w - 52, ph = h - 22, X = i => 5 + i / Math.max(1, this.n - 1) * (pw - 10), Y = v => (hi - v) / (hi - lo) * ph;
      g.lineWidth = 1; g.strokeStyle = C.line; g.fillStyle = C.ink2; g.textAlign = 'left';
      for (const v of ticks(lo, hi, 4)) {
        if (Y(v) < 7) continue;
        g.beginPath(); g.moveTo(0, Math.round(Y(v)) + .5); g.lineTo(pw, Math.round(Y(v)) + .5); g.stroke(); g.fillText(this.fmt(v), pw + 6, Y(v));
      }
      const len = this.series[0].v.length;
      g.fillText(this.label(0), 0, h - 8); g.textAlign = 'right'; if (len > 1) g.fillText(this.label(len - 1), Math.max(110, X(len - 1)), h - 8);
      for (const s of this.series) {
        g.beginPath(); s.v.forEach((v, i) => (i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v))));
        g.strokeStyle = C[s.color]; g.lineWidth = 2; g.lineJoin = 'round'; g.stroke();
      }
      if (this.hx == null) return;
      const i = Math.max(0, Math.min(len - 1, Math.round((this.hx - 5) / (pw - 10) * (this.n - 1)))), x = X(i);
      g.strokeStyle = C.ink2; g.lineWidth = 1; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, ph); g.stroke();
      const rows = [this.label(i), ...this.series.map(s => `${s.name}: ${this.fmt(s.v[i])}`)];
      const bw = Math.max(...rows.map(r => g.measureText(r).width)) + 30, bx = x + 12 + bw > pw ? Math.max(0, x - bw - 12) : x + 12;
      this.series.forEach(s => { g.beginPath(); g.arc(x, Y(s.v[i]), 4, 0, 7); g.fillStyle = C[s.color]; g.fill(); g.strokeStyle = C.panel; g.lineWidth = 2; g.stroke(); });
      g.fillStyle = C.panel; g.strokeStyle = C.line; g.lineWidth = 1; g.fillRect(bx, 4, bw, rows.length * 18 + 8); g.strokeRect(bx + .5, 4.5, bw, rows.length * 18 + 8);
      g.textAlign = 'left';
      rows.forEach((r, j) => {
        if (j) { g.fillStyle = C[this.series[j - 1].color]; g.fillRect(bx + 8, 15 + j * 18, 9, 3); }
        g.fillStyle = C.ink; g.fillText(r, bx + (j ? 22 : 8), 17 + j * 18);
      });
    }
  }
  window.Charts = { CandleChart, LineChart, palette, ticks };
})();
