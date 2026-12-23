/* Индикаторы, признаки для нейросети, сигналы и бэктест.
   Чистые функции без доступа к странице: их же проверяет test.js. */
(function (root) {
  'use strict';

  const HORIZON = 6;      // на сколько свечей вперёд смотрит прогноз
  const WARMUP = 60;      // столько первых свечей уходит на разгон индикаторов
  const THRESHOLD = 30;   // |оценка| выше порога = сигнал
  const FEE = 0.001;      // комиссия 0,1 % за сделку
  const STOP = 1.5, TARGET = 2.5; // стоп и цель в средних диапазонах свечи (ATR)
  const STYLES = { short: { stop: 1, target: 1.5 }, medium: { stop: STOP, target: TARGET }, long: { stop: 3, target: 6 }, run: { stop: 4, target: 10 }, tight: { stop: 3, target: 1 } };
  const MIN_TARGET = 0.005;       // цель не ближе 0,5 % от входа
  const NOW_THRESHOLD = 10;       // оценка, при которой режим «сразу по рынку» уже покупает
  const LIMIT_GAP = 0.5, LIMIT_LIFE = 3; // лимитная заявка: на 0,5 ATR ниже цены, живёт 3 свечи

  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  function ema(v, n) {
    const out = new Array(v.length), k = 2 / (n + 1);
    let e = v[0];
    for (let i = 0; i < v.length; i++) out[i] = e = i ? v[i] * k + e * (1 - k) : v[0];
    return out;
  }

  /* Скользящие среднее и стандартное отклонение; до n-й точки — NaN. */
  function rolling(v, n) {
    const mean = new Array(v.length).fill(NaN), std = new Array(v.length).fill(NaN);
    for (let i = n - 1; i < v.length; i++) {
      let s = 0, q = 0;
      for (let j = i - n + 1; j <= i; j++) s += v[j];
      const m = s / n;
      for (let j = i - n + 1; j <= i; j++) q += (v[j] - m) ** 2;
      mean[i] = m; std[i] = Math.sqrt(q / n);
    }
    return { mean, std };
  }

  /* RSI по Уайлдеру. */
  function rsi(c, n = 14) {
    const out = new Array(c.length).fill(NaN);
    let g = 0, l = 0;
    for (let i = 1; i < c.length; i++) {
      const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
      if (i <= n) { g += up / n; l += dn / n; }
      else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
      if (i >= n) out[i] = g + l === 0 ? 50 : 100 * g / (g + l);
    }
    return out;
  }

  /* Средний истинный диапазон по Уайлдеру. */
  function atr(k, n = 14) {
    const out = new Array(k.length).fill(NaN);
    let a = 0;
    for (let i = 1; i < k.length; i++) {
      const p = k[i - 1].c, tr = Math.max(k[i].h - k[i].l, Math.abs(k[i].h - p), Math.abs(k[i].l - p));
      a = i <= n ? a + tr / n : (a * (n - 1) + tr) / n;
      if (i >= n) out[i] = a;
    }
    return out;
  }

  function indicators(k) {
    const c = k.map(x => x.c);
    const e12 = ema(c, 12), e26 = ema(c, 26);
    const macd = c.map((_, i) => e12[i] - e26[i]);
    const sig = ema(macd, 9);
    const bb = rolling(c, 20);
    const a = atr(k);
    return {
      ema20: ema(c, 20), ema50: ema(c, 50), rsi: rsi(c), atr: a,
      macdh: macd.map((m, i) => m - sig[i]),
      bbMid: bb.mean, bbStd: bb.std,
      volMean: rolling(k.map(x => x.v), 20).mean,
      atrMean: rolling(a.map(x => (Number.isFinite(x) ? x : 0)), 40).mean
    };
  }

  const FEATURE_COUNT = 16;

  /* Признаки свечи i. Используют только данные до i включительно. */
  function features(k, ind, i) {
    const x = k[i], a = ind.atr[i] || x.c * 1e-6;
    const ret = n => (x.c - k[i - n].c) / (a * Math.sqrt(n));
    return [
      ret(1), ret(3), ret(6), ret(12), ret(24),
      (ind.rsi[i] - 50) / 50,
      ind.macdh[i] / a,
      (x.c - ind.ema20[i]) / a,
      (ind.ema20[i] - ind.ema50[i]) / a,
      (x.c - ind.bbMid[i]) / (ind.bbStd[i] || a),
      Math.log(a / (ind.atrMean[i] || a)),
      Math.log((x.v + 1e-9) / (ind.volMean[i] + 1e-9)),
      x.v > 0 ? x.tb / x.v - 0.5 : 0,
      (x.c - x.o) / a,
      (x.h - Math.max(x.o, x.c)) / a,
      (Math.min(x.o, x.c) - x.l) / a
    ];
  }

  /* Хронологическое деление, по умолчанию 70/15/15. Между частями зазор в HORIZON свечей:
     иначе ответы обучающей части заглядывали бы в проверочную. */
  function split(n, [p, q] = [0.7, 0.85]) {
    const last = n - HORIZON, total = last - WARMUP;
    const a = WARMUP + Math.floor(total * p), b = WARMUP + Math.floor(total * q);
    return { train: [WARMUP, a - HORIZON], val: [a, b - HORIZON], test: [b, last] };
  }

  /* Голоса индикаторов и общая оценка от -100 до +100.
     p — вероятность роста от нейросети или null, если её нет. */
  function score(k, ind, i, p) {
    const a = ind.atr[i] || 1, r = ind.rsi[i];
    const z = (k[i].c - ind.bbMid[i]) / (ind.bbStd[i] || a);
    const votes = {
      trend: clamp((ind.ema20[i] - ind.ema50[i]) / a, -1, 1),
      macd: clamp(ind.macdh[i] / (0.3 * a), -1, 1),
      rsi: r <= 30 ? 1 : r >= 70 ? -1 : 0,
      bb: z <= -2 ? 1 : z >= 2 ? -1 : 0
    };
    let sum = votes.trend + votes.macd + votes.rsi + votes.bb, w = 4;
    if (p != null) { votes.nn = clamp((p - 0.5) / 0.1, -1, 1); sum += 2 * votes.nn; w += 2; }
    const value = sum / w * 100;
    return { value, votes, action: value >= THRESHOLD ? 'buy' : value <= -THRESHOLD ? 'sell' : 'wait' };
  }

  /* Оценка из голосов по выбранному источнику: всё вместе, только сеть, только индикаторы
     или против индикаторов (ставка на разворот). */
  function combine(v, source) {
    const ind = v.trend + v.macd + v.rsi + v.bb;
    return 100 * (source === 'nn' ? v.nn : source === 'ind' ? ind / 4 : source === 'contra' ? -ind / 4 : (ind + 2 * v.nn) / 6);
  }

  /* Стоп и цель для стиля торговли. Цель не ближе MIN_TARGET от входа:
     иначе комиссия за покупку и продажу съедала бы даже удачную сделку. */
  function levels(price, atr, style, side = 'long') {
    const s = STYLES[style], a = Math.max(atr, price * MIN_TARGET / s.target), d = side === 'short' ? -1 : 1;
    return { sl: price - d * s.stop * a, tp: price + d * s.target * a };
  }

  /* Свои стоп и тейк для покупки. unit: 'price' — цены, 'pct' — проценты от цены входа. Пустое поле — без уровня. */
  const readNum = t => { t = t.replace(/[\s%]/g, '').replace('−', '-').replace(',', '.'); return t ? Number(t) : null; };
  function ownLevels(price, unit, slText, tpText) {
    let sl = readNum(slText), tp = readNum(tpText);
    for (const [v, name] of [[sl, 'Стоп'], [tp, 'Тейк']]) if (v != null && !Number.isFinite(v)) return { err: name + ': введите число.' };
    if (unit === 'pct') {
      if (sl != null) { sl = Math.abs(sl); if (!(sl > 0 && sl < 100)) return { err: 'Стоп: укажите от 0 до 100 %.' }; sl = price * (1 - sl / 100); }
      if (tp != null) { if (!(tp > 0)) return { err: 'Тейк: укажите процент больше нуля.' }; tp = price * (1 + tp / 100); }
    } else {
      if (sl != null && !(sl > 0 && sl < price)) return { err: 'Стоп должен быть ниже текущей цены.' };
      if (tp != null && !(tp > price)) return { err: 'Тейк должен быть выше текущей цены.' };
    }
    return { sl, tp };
  }

  /* Перенос стопа обычной сделки: когда цена дойдёт до at, стоп встанет на to. Проценты — от цены входа, 0 — цена входа. */
  function ownMove(price, unit, atText, toText, { sl, tp }) {
    let at = readNum(atText), to = readNum(toText);
    if (at == null || to == null || !Number.isFinite(at) || !Number.isFinite(to)) return { err: 'Перенос стопа: заполните оба поля числами.' };
    if (unit === 'pct') { at = price * (1 + at / 100); to = price * (1 + to / 100); }
    if (!(at > price)) return { err: 'Перенос стопа: цена срабатывания должна быть выше текущей.' };
    if (tp && at >= tp) return { err: 'Перенос стопа: цена срабатывания должна быть ниже тейка.' };
    if (!(to > 0 && to < at)) return { err: 'Перенос стопа: новый стоп должен быть ниже цены срабатывания.' };
    if (sl && to <= sl) return { err: 'Перенос стопа: новый стоп должен быть выше обычного.' };
    return { mv: { at, to } };
  }

  /* Безубыток: пройдена доля f пути до тейка — стоп встаёт туда, где сделка закроется в ноль вместе с комиссиями.
     Для очень близкого тейка места на перенос нет, тогда null. */
  function breakEven(entry, tp, f, side = 'long') {
    const short = side === 'short', d = short ? -1 : 1, dist = Math.abs(tp - entry);
    const to = short ? entry * (2 - 1 / (1 - FEE)) / (1 + FEE) : entry / (1 - FEE) ** 2;
    const path = Math.max(f * dist, 1.5 * Math.abs(to - entry));
    return f > 0 && path < dist ? { at: entry + d * path, to } : null;
  }
  /* Переносит стоп, если цена дошла до уровня p.mv.at. */
  function moveStop(p, price) {
    if (!p.mv || (p.side === 'short' ? price > p.mv.at : price < p.mv.at)) return false;
    p.sl = p.mv.to; p.mv = null; p.moved = true;
    return true;
  }
  const stopName = p => (p.moved ? (p.be ? 'Безубыток' : 'Стоп перенесён') : 'Стоп');
  /* Проверяет позицию по одной свече. Порядок цен внутри свечи неизвестен, поэтому сначала стоп, потом тейк,
     потом перенос стопа. Если свеча открылась за уровнем, цена закрытия — её открытие.
     inside: позиция открылась посреди свечи, её максимум мог быть раньше входа. */
  function touch(p, c, inside) {
    const long = p.side !== 'short', worst = long ? c.l : c.h, best = long ? c.h : c.l, d = long ? 1 : -1;
    if (p.sl && d * (worst - p.sl) <= 0) return { price: long ? Math.min(p.sl, c.o) : Math.max(p.sl, c.o), why: stopName(p) };
    if (inside) return null;
    if (p.tp && d * (best - p.tp) >= 0) return { price: long ? Math.max(p.tp, c.o) : Math.min(p.tp, c.o), why: 'Тейк' };
    if (moveStop(p, best) && d * (c.c - p.sl) <= 0) return { price: p.sl, why: stopName(p) };
    return null;
  }

  /* Первое закрытие позиции на свечах k, начиная со времени from. Перенос стопа меняет саму позицию,
     mt — с какого времени действует новый стоп. */
  function firstHit(k, p, from) {
    for (const c of k) {
      if (c.t < from) continue;
      const had = p.mv, hit = touch(p, c);
      if (had && !p.mv) p.mt = c.t + 1;
      if (hit) return { t: c.t, ...hit };
    }
    return null;
  }

  /* Сколько денег вернётся, если закрыть позицию по этой цене. Комиссия за закрытие учтена.
     Шорт: монета продана по entry и выкупается по price; без плеча, больше вложенного потерять нельзя. */
  function worth(p, price) {
    return p.side === 'short' ? Math.max(0, p.qty * (2 * p.entry - price * (1 + FEE))) : p.qty * price * (1 - FEE);
  }

  /* Покупка по сигналу «покупать», выход по «продавать». Плеча нет.
     Сигнал считается на закрытии свечи, сделка — по открытию следующей.
     Необязательные настройки:
       atrAt, style — включают стоп и цель. Когда свеча задела оба уровня, считаем, что сработал стоп;
       reentry — после стопа или цели можно входить снова со следующей свечи,
                 иначе только после того, как сигнал «покупать» сменится;
       limit — вход лимитной заявкой по цене лучше текущей, она живёт LIMIT_LIFE свечей;
       long, short — какие стороны разрешены (по умолчанию только лонг);
       exitAt — отдельный сигнал для выхода, если он строже сигнала входа. */
  function backtest(k, actionAt, from, { atrAt, style = 'medium', reentry = false, limit = false, long: allowLong = true, short = false, exitAt = actionAt } = {}) {
    const equity = [], hold = [], trades = [], AGAINST = { long: 'sell', short: 'buy' };
    let cash = 1, open = null, order = null, peak = 1, maxDD = 0, blocked = null;
    const enter = (i, price, side) => {
      open = { side, in: i, entry: price, cost: cash, qty: cash * (1 - FEE) / price }; cash = 0; order = null;
      if (atrAt) Object.assign(open, levels(price, atrAt(i - 1), style, side));
    };
    const exit = (i, price) => {
      cash = worth(open, price);
      trades.push({ side: open.side, in: open.in, out: i, entry: open.entry, exit: price, pnl: cash / open.cost - 1 });
      open = null;
    };
    const holdQty = from + 1 < k.length ? (1 - FEE) / k[from + 1].o : 0;
    for (let i = from + 1; i < k.length; i++) {
      const act = actionAt(i - 1), out = exitAt(i - 1), price = k[i].o;
      const side = act === 'buy' && allowLong ? 'long' : act === 'sell' && short ? 'short' : null;
      let inside = false; // вход внутри свечи: цель до или после входа задета, неизвестно
      if (side !== blocked) blocked = null;
      if (open && out === AGAINST[open.side]) exit(i, price);
      if (order && (i > order.until || act === AGAINST[order.side])) order = null;
      if (side && !open && !order && side !== blocked) {
        if (!limit) enter(i, price, side);
        else order = { side, price: k[i - 1].c - (side === 'long' ? 1 : -1) * LIMIT_GAP * atrAt(i - 1), until: i + LIMIT_LIFE - 1 };
      }
      if (order) {
        const long = order.side === 'long', better = long ? Math.min(price, order.price) : Math.max(price, order.price);
        if (long ? k[i].l <= order.price : k[i].h >= order.price) { inside = better !== price; enter(i, better, order.side); }
      }
      if (open && atrAt) {
        const long = open.side === 'long', worse = long ? Math.min : Math.max, best = long ? Math.max : Math.min;
        const stop = long ? k[i].l <= open.sl : k[i].h >= open.sl, goal = !inside && (long ? k[i].h >= open.tp : k[i].l <= open.tp);
        if (stop || goal) {
          const s = open.side;
          exit(i, stop ? worse(open.sl, price) : best(open.tp, price));
          blocked = reentry ? null : s;
        }
      }
      const eq = open ? worth(open, k[i].c) : cash;
      peak = Math.max(peak, eq); maxDD = Math.max(maxDD, 1 - eq / peak);
      equity.push({ t: k[i].t, v: eq }); hold.push({ t: k[i].t, v: holdQty * k[i].c });
    }
    const end = equity.length ? equity[equity.length - 1].v : 1;
    if (open) trades.push({ side: open.side, in: open.in, out: null, entry: open.entry, exit: null, pnl: end / open.cost - 1 });
    const closed = trades.filter(t => t.out != null);
    return {
      equity, hold, trades, maxDD, ret: end - 1,
      holdRet: hold.length ? hold[hold.length - 1].v - 1 : 0,
      winRate: closed.length ? closed.filter(t => t.pnl > 0).length / closed.length : null
    };
  }

  /* Сводит свечи монет на общую шкалу времени. list: [{ k, atr, from, values: { источник: оценки } }]. */
  function align(list) {
    const start = Math.max(...list.map(d => d.k[d.from].t));
    const times = [...new Set(list.flatMap(d => d.k.filter(c => c.t >= start).map(c => c.t)))].sort((a, b) => a - b);
    const idx = list.map(d => { const at = new Map(d.k.map((c, i) => [c.t, i])); return times.map(t => (at.has(t) ? at.get(t) : -1)); });
    return { list, times, idx };
  }

  /* Торговля всеми монетами с одного счёта, как у ИИ-трейдера: не больше max позиций и заявок,
     доля size на сделку, свободное место занимает самый сильный сигнал.
     Для одной монеты и всего счёта совпадает с backtest. a и b — границы отрезка на шкале времени. */
  function simulate(m, o, a, b) {
    const { source = 'mix', th, exitTh = th, style, dir = 'both', limit = false, reentry = true, max = 1, size = 1, be = 0 } = o;
    const n = m.list.length, pos = new Array(n).fill(null), ord = new Array(n).fill(null), blocked = new Array(n).fill(null), last = new Array(n).fill(0), sum = new Array(n).fill(0);
    let cash = 1, eq = 1, busy = 0, trades = 0, wins = 0, shorts = 0, peak = 1, maxDD = 0;
    const enter = (c, i, price, side) => {
      const cost = Math.min(cash, eq * size); if (cost <= 1e-6) return;
      const d = m.list[c]; cash -= cost; busy++;
      const l = levels(price, d.atr[i - 1], style, side);
      pos[c] = { side, entry: price, cost, qty: cost * (1 - FEE) / price, ...l, mv: be ? breakEven(price, l.tp, be, side) : null, be: true };
    };
    const exit = (c, price) => {
      const p = pos[c], got = worth(p, price);
      cash += got; busy--; pos[c] = null; trades++; sum[c] += got - p.cost;
      if (got > p.cost * (1 + 1e-9)) wins++; // безубыток не победа if (p.side === 'short') shorts++;
    };
    for (let s = a + 1; s < b; s++) {
      const want = [];
      for (let c = 0; c < n; c++) {
        const i = m.idx[c][s]; if (i < 1) continue;
        const v = m.list[c].values[source][i - 1]; if (v == null) continue;
        const lean = v >= th ? 'long' : v <= -th ? 'short' : null, side = lean && (dir === 'both' || dir === lean) ? lean : null;
        if (side !== blocked[c]) blocked[c] = null;
        if (pos[c] && (pos[c].side === 'long' ? v <= -exitTh : v >= exitTh)) exit(c, m.list[c].k[i].o);
        if (ord[c] && (s > ord[c].until || (lean && lean !== ord[c].side))) { ord[c] = null; busy--; }
        if (side && !pos[c] && !ord[c] && side !== blocked[c]) want.push({ c, i, side, power: Math.abs(v) });
      }
      if (want.length > 1) want.sort((x, y) => y.power - x.power);
      for (const { c, i, side } of want) {
        if (busy >= max) break;
        const d = m.list[c];
        if (!limit) enter(c, i, d.k[i].o, side);
        else { ord[c] = { side, price: d.k[i - 1].c - (side === 'long' ? 1 : -1) * LIMIT_GAP * d.atr[i - 1], until: s + LIMIT_LIFE - 1 }; busy++; }
      }
      for (let c = 0; c < n; c++) {
        const i = m.idx[c][s];
        if (i >= 1) {
          const k = m.list[c].k[i], q = ord[c]; let inside = false; last[c] = k.c;
          if (q && (q.side === 'long' ? k.l <= q.price : k.h >= q.price)) {
            const price = q.side === 'long' ? Math.min(k.o, q.price) : Math.max(k.o, q.price);
            inside = price !== k.o; ord[c] = null; busy--;
            eq = accountValue(cash, pos, last); enter(c, i, price, q.side);
          }
          const p = pos[c];
          if (p) {
            const hit = touch(p, k, inside);
            if (hit) { exit(c, hit.price); blocked[c] = reentry ? null : p.side; }
          }
        }
      }
      eq = accountValue(cash, pos, last);
      peak = Math.max(peak, eq); maxDD = Math.max(maxDD, 1 - eq / peak);
    }
    let hold = 0;
    for (let c = 0; c < n; c++) {
      const on = []; for (let s = a + 1; s < b; s++) if (m.idx[c][s] >= 0) { on.push(m.idx[c][s]); break; }
      for (let s = b - 1; s > a; s--) if (m.idx[c][s] >= 0) { on.push(m.idx[c][s]); break; }
      if (on.length === 2) hold += (m.list[c].k[on[1]].c * (1 - FEE) / m.list[c].k[on[0]].o - 1) / n;
    }
    return { ret: eq - 1, n: trades, wins, win: trades ? wins / trades : 0, shorts, maxDD, hold, up: sum.filter(x => x > 0).length, used: sum.filter(x => x !== 0).length, days: (m.times[b - 1] - m.times[a]) / 864e5 };
  }
  function accountValue(cash, pos, last) { let v = cash; for (let c = 0; c < pos.length; c++) if (pos[c]) v += worth(pos[c], last[c] || pos[c].entry); return v; }

  const api = { HORIZON, WARMUP, THRESHOLD, FEE, STOP, TARGET, STYLES, MIN_TARGET, NOW_THRESHOLD, LIMIT_GAP, LIMIT_LIFE, levels, ownLevels, ownMove, breakEven, moveStop, stopName, touch, firstHit, worth, align, simulate, FEATURE_COUNT, clamp, ema, rolling, rsi, atr, indicators, features, split, score, combine, backtest };
  if (typeof module !== 'undefined') module.exports = api; else root.Core = api;
})(this);
