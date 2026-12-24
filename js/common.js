/* Общее для всех страниц: хранилище, формат чисел и история свечей Binance. */
(function (root) {
  'use strict';
  const REST = ['https://api.binance.com', 'https://data-api.binance.vision'];
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem('fitil.' + k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('fitil.' + k, JSON.stringify(v)); } catch { /* приватный режим */ } }
  };
  const digits = p => (p >= 1000 ? 2 : p >= 10 ? 2 : p >= 1 ? 3 : p >= 0.1 ? 4 : p >= 0.001 ? 5 : 8);
  const num = (v, d) => v.toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });
  const fmtPrice = p => num(p, digits(Math.abs(p)));
  const money = v => num(v, 2) + ' USDT';
  const signed = (v, d = 2) => (Math.abs(v) < 0.5 / 10 ** d ? '' : v > 0 ? '+' : v < 0 ? '−' : '') + num(Math.abs(v), d);
  const pct = (v, d = 2) => signed(v * 100, d) + ' %';
  const cls = v => (v > 0 ? 'up' : v < 0 ? 'down' : '');
  const when = t => new Date(t).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });

  async function rest(path) {
    let err;
    for (const host of REST) {
      try {
        const r = await fetch(host + path, { signal: AbortSignal.timeout(12000) });
        if (r.ok) return await r.json();
        err = Object.assign(new Error('Биржа ответила кодом ' + r.status), { status: r.status });
        if (r.status === 400) break; // такой пары нет, второй адрес ответит то же
      } catch (e) { err = e; }
    }
    throw err;
  }
  const candle = a => ({ t: a[0], o: +a[1], h: +a[2], l: +a[3], c: +a[4], v: +a[5], tb: +a[9] });
  /* Последние total свечей, а если задан end — последние перед этим временем. */
  async function klines(sym, tf, total, onPart, end = '') {
    let parts = [], n = 0;
    while (n < total) {
      const lim = Math.min(1000, total - n);
      const part = await rest(`/api/v3/klines?symbol=${encodeURIComponent(sym)}USDT&interval=${tf}&limit=${lim}${end && '&endTime=' + end}`);
      parts.unshift(part.map(candle)); n += part.length;
      if (onPart && onPart(n) === false) return null;
      if (part.length < lim) break;
      end = part[0][0] - 1;
    }
    return parts.flat();
  }
  const api = { store, digits, num, fmtPrice, money, signed, pct, cls, when, rest, klines };
  if (typeof module !== 'undefined') module.exports = api; else root.Common = api;
})(this);
