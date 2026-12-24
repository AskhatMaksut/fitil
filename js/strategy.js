/* Стратегия из сделок, сделанных руками: какое правило входа ближе всего к вашим входам и какие у вас стоп и тейк.
   Чистая логика, её проверяет test-replay.js. */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined', Script = node ? require('./script.js') : root.Script, Prompt = node ? require('./prompt.js') : root.Prompt;
  const NEAR = 3; // вход «совпал», если сигнал был не дальше трёх свечей
  const sig = (name, body, buy, sell) => `//@version=5\nindicator("${name}", overlay=true)\n${body}\nplotshape(${buy}, text="Buy")\nplotshape(${sell}, text="Sell")`;
  /* Готовые индикаторы: их можно добавить на график и взять за правило входа. */
  const READY = [
    ['rsi', 'RSI выходит из зон 30 и 70', `//@version=5\nindicator("RSI 14")\nr = ta.rsi(close, 14)\nplot(r, "RSI 14")\nhline(30)\nhline(70)\nplotshape(ta.crossover(r, 30), text="Buy")\nplotshape(ta.crossunder(r, 70), text="Sell")`],
    ['ema', 'EMA 9 пересекает EMA 21', sig('EMA 9 и 21', 'a = ta.ema(close, 9)\nb = ta.ema(close, 21)\nplot(a, "EMA 9")\nplot(b, "EMA 21")', 'ta.crossover(a, b)', 'ta.crossunder(a, b)')],
    ['macd', 'MACD пересекает сигнальную линию', `//@version=5\nindicator("MACD")\n[m, s, h] = ta.macd(close, 12, 26, 9)\nplot(m, "MACD")\nplot(s, "Сигнальная")\nplotshape(ta.crossover(m, s), text="Buy")\nplotshape(ta.crossunder(m, s), text="Sell")`],
    ['bb', 'Отскок от полос Боллинджера', sig('Боллинджер', '[m, u, l] = ta.bb(close, 20, 2)\nplot(u, "Верхняя")\nplot(l, "Нижняя")', 'ta.crossover(close, l)', 'ta.crossunder(close, u)')],
    ['super', 'Supertrend меняет направление', sig('Supertrend', '[st, d] = ta.supertrend(3, 10)\nplot(st, "Supertrend")', 'ta.crossunder(d, 0)', 'ta.crossover(d, 0)')],
    ['donch', 'Пробой максимума или минимума 20 свечей', sig('Пробой 20 свечей', 'hi = ta.highest(high, 20)[1]\nlo = ta.lowest(low, 20)[1]\nplot(hi, "Максимум 20")\nplot(lo, "Минимум 20")', 'ta.crossover(close, hi)', 'ta.crossunder(close, lo)')],
    ['pull', 'Откат по тренду: EMA 20 при EMA 100', sig('Откат по тренду', 'a = ta.ema(close, 20)\nb = ta.ema(close, 100)\nplot(a, "EMA 20")\nplot(b, "EMA 100")', 'ta.crossover(close, a) and a > b', 'ta.crossunder(close, a) and a < b')]
  ].map(([id, name, code]) => ({ id, name, code }));

  /* Сигналы входа по свечам. Для скрипта-стратегии сигнал — свеча, на закрытии которой он решил войти. */
  function entries(code, k, o = {}) { const s = Script.study(Script.compile(code), k, o); return { long: [...s.buy].sort((a, b) => a - b), short: [...s.sell].sort((a, b) => a - b), src: s.src }; }

  /* Насколько правило похоже на сделки: сколько входов рядом с сигналом и сколько всего сигналов было на отрезке [a, b]. */
  function match(sigs, trades, at, a, b) {
    const sides = new Set(trades.map(t => t.side)); let hit = 0, all = 0; const used = new Set();
    for (const side of sides) all += sigs[side].filter(i => i >= a && i <= b).length;
    for (const t of trades) { const i = at.get(t.t), s = sigs[t.side].filter(x => Math.abs(x - i) <= NEAR && x >= a - NEAR); if (s.length) { hit++; s.forEach(x => used.add(t.side + x)); } }
    const recall = trades.length ? hit / trades.length : 0, precision = all ? Math.min(1, used.size / all) : 0;
    return { hit, all, score: recall + precision ? 2 * recall * precision / (recall + precision) : 0 };
  }
  /* list — [{ id, name, code }]. Сортирует правила по похожести; сломанные пропускает. */
  function rank(list, k, trades, a, b, o = {}) {
    const at = new Map(k.map((c, i) => [c.t, i])), out = [];
    for (const x of list) try { const e = entries(x.code, k, o); out.push({ ...x, src: e.src, ...match(e, trades, at, a, b) }); } catch { /* скрипт не работает на этих свечах */ }
    return out.sort((x, y) => y.score - x.score);
  }

  const median = v => { v = [...v].sort((a, b) => a - b); const n = v.length; return n ? (n % 2 ? v[n >> 1] : (v[n / 2 - 1] + v[n / 2]) / 2) : null; };
  const round = v => (v == null ? null : +v.toFixed(v < 1 ? 2 : 1));
  /* Настройки по сделкам: середина ваших стопов и тейков в процентах, стороны, доля счёта, безубыток. */
  function habits(trades) {
    const dist = f => round(median(trades.filter(t => t[f]).map(t => Math.abs(t[f] / t.entry - 1) * 100))), sides = new Set(trades.map(t => t.side));
    const often = f => trades.filter(f).length * 2 >= trades.length, sl = often(t => t.sl0) ? dist('sl0') : null, tp = often(t => t.tp0) ? dist('tp0') : null;
    return { dir: sides.size === 1 ? [...sides][0] : 'both', sl, tp, be: !!tp && trades.length > 0 && trades.filter(t => t.moved).length * 3 >= trades.length, size: Math.max(1, Math.round((median(trades.map(t => t.share)) || 1) * 100)) };
  }

  /* Условия словами → скрипт. Бросает ScriptError, если входа в тексте нет. */
  function fromWords(text, { dir, hasStops }) {
    const q = Prompt.read(text); if (!q.rules) throw new Script.ScriptError('Не понял, когда входить. Напишите, например: «покупай, когда RSI ниже 30 и цена выше EMA 200».');
    const c = Prompt.complete(q.rules, { dir, hasStops }), said = Prompt.describe(c.rules).join('. ') + '.';
    if (!c.rules.buy && !c.rules.short) throw new Script.ScriptError('Для выбранного направления условия входа нет.');
    return { code: Prompt.script(c.rules, 'Моя стратегия'), said, notes: c.notes, src: { from: 'strategy' } };
  }
  const api = { READY, entries, match, rank, habits, fromWords };
  if (node) module.exports = api; else root.Strategy = api;
})(typeof window === 'undefined' ? {} : window);
