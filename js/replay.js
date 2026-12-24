/* Торговля на истории: одна позиция за раз, без плеча. Сделка открывается и закрывается по цене закрытия последней
   видимой свечи, стоп и тейк проверяются по следующим. Чистая логика без страницы: её проверяет test-replay.js. */
(function (root) {
  'use strict';
  const Core = typeof module !== 'undefined' ? require('./core.js') : root.Core, START = 10000;
  const number = t => { t = String(t).replace(/[\s%]/g, '').replace('−', '-').replace(',', '.'); return t ? Number(t) : null; };

  /* Стоп и тейк из полей. unit: 'pct' — проценты от entry, 'price' — цены. Стоп сверяется с текущей ценой price:
     у прибыльной сделки он может стоять и выше входа. */
  function levels(side, entry, price, unit, slText, tpText) {
    const d = side === 'short' ? -1 : 1; let sl = number(slText), tp = number(tpText);
    if (sl != null && !Number.isFinite(sl) || tp != null && !Number.isFinite(tp)) return { err: 'Стоп и тейк: введите числа или оставьте поле пустым.' };
    if (unit === 'pct') {
      if (sl != null && !(sl > 0 && sl < 100)) return { err: 'Стоп: укажите процент больше нуля и меньше 100.' };
      if (tp != null && !(tp > 0 && (side !== 'short' || tp < 100))) return { err: 'Тейк: укажите процент больше нуля.' };
      if (sl != null) sl = entry * (1 - d * sl / 100); if (tp != null) tp = entry * (1 + d * tp / 100);
    }
    if (sl != null && !(sl > 0 && d * (price - sl) > 0)) return { err: side === 'short' ? 'Стоп шорта должен быть выше текущей цены.' : 'Стоп должен быть ниже текущей цены.' };
    if (tp != null && !(tp > 0 && d * (tp - price) > 0)) return { err: side === 'short' ? 'Тейк шорта должен быть ниже текущей цены.' : 'Тейк должен быть выше текущей цены.' };
    return { sl, tp };
  }

  class Session {
    constructor({ k, i, cash = START, pos = null, trades = [] }) { Object.assign(this, { k, i, cash, pos, trades }); }
    get price() { return this.k[this.i].c; }
    get done() { return this.i >= this.k.length - 1; }
    equity() { return this.cash + (this.pos ? Core.worth(this.pos, this.price) : 0); }
    /* auto — доля пути до тейка, после которой стоп сам встанет в безубыток, 0 — только вручную. */
    open(side, amount, { sl = null, tp = null, auto = 0 } = {}) {
      if (this.pos) return 'Сначала закройте открытую сделку.';
      if (!(amount >= 10)) return 'Введите сумму от 10 USDT.';
      if (amount > this.cash + 0.005) return 'Не хватает денег на счёте.';
      amount = Math.min(amount, this.cash);
      const share = amount / this.cash, entry = this.price; this.cash -= amount;
      this.pos = { side, entry, cost: amount, qty: amount * (1 - Core.FEE) / entry, t: this.k[this.i].t, sl, tp, sl0: sl, tp0: tp, share, mv: tp && auto ? Core.breakEven(entry, tp, auto, side) : null, be: true };
      return null;
    }
    close(why = 'Вручную', price = this.price) {
      const p = this.pos; if (!p) return null;
      let got = Core.worth(p, price); if (Math.abs(got - p.cost) < 1e-6) got = p.cost; // безубыток ровно в ноль
      this.cash += got; this.pos = null;
      const x = { side: p.side, t: p.t, out: this.k[this.i].t, entry: p.entry, exit: price, sl: p.sl, tp: p.tp, sl0: p.sl0, tp0: p.tp0, share: p.share, moved: !!p.moved, pnl: got - p.cost, rel: got / p.cost - 1, why };
      this.trades.push(x); return x;
    }
    edit({ sl, tp }) {
      const p = this.pos; if (!p) return;
      if (sl !== p.sl) { p.moved = false; p.mv = null; } if (p.sl0 == null) p.sl0 = sl; if (p.tp0 == null) p.tp0 = tp;
      p.sl = sl; p.tp = tp;
    }
    breakeven() { return this.pos ? Core.toBreakEven(this.pos, this.price) : null; }
    /* Следующая свеча. Возвращает закрытую сделку, если сработал стоп или тейк. */
    step() {
      if (this.done) return null;
      this.i++; if (!this.pos) return null;
      const hit = Core.touch(this.pos, this.k[this.i], false);
      return hit ? this.close(hit.why, hit.price) : null;
    }
    stats() {
      const n = this.trades.length, wins = this.trades.filter(t => t.pnl > 0).length, pnl = this.equity() - START;
      return { n, wins, win: n ? wins / n : null, pnl, ret: pnl / START };
    }
  }
  const api = { Session, levels, START };
  if (typeof module !== 'undefined') module.exports = api; else root.Replay = api;
})(typeof window === 'undefined' ? {} : window);
