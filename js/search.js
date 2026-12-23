/* Поиск стратегии. Нейросеть учится на первых 60 % истории, перебор идёт на следующих 20 %,
   а последние 20 % нужны только для перепроверки: на выбор лучшей стратегии они не влияют. */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined';
  const Core = node ? require('./core.js') : root.Core, NN = node ? require('./nn.js') : root.NN;
  const HISTORY = 6000, MIN_TRADES = 40, TOP = 8;
  const GRID = { tf: ['15m', '1h', '4h'], source: ['mix', 'nn', 'ind', 'contra'], th: [15, 30, 50], style: ['tight', 'short', 'medium', 'long', 'run'], dir: ['both', 'long', 'short'], entry: ['signal', 'limit'] };
  const PER_TF = GRID.source.length * GRID.th.length * GRID.style.length * GRID.dir.length * GRID.entry.length;

  /* Обучает сеть и запоминает голоса на отрезках поиска и перепроверки. */
  async function prepare(k, cancelled) {
    const ind = Core.indicators(k), model = await NN.train(k, ind, { cancelled, fractions: [0.5, 0.6] });
    if (!model) return null;
    const from = model.testFrom, mid = Math.floor((from + k.length) / 2), values = {};
    for (const s of GRID.source) values[s] = [];
    for (let i = from; i < k.length; i++) {
      const { votes } = Core.score(k, ind, i, model.predict(k, ind, i));
      for (const s of GRID.source) values[s][i] = Core.combine(votes, s);
    }
    return { from, mid, atr: ind.atr, values, early: k.slice(0, mid), k };
  }

  /* Итог стратегии по всем монетам равными долями. part: 'search' или 'check'. */
  function evaluate(data, st, part) {
    let ret = 0, hold = 0, n = 0, wins = 0, up = 0, days = 0;
    for (const d of data) {
      const v = d.values[st.source], k = part === 'search' ? d.early : d.k, from = part === 'search' ? d.from : d.mid;
      const r = Core.backtest(k, i => (v[i] >= st.th ? 'buy' : v[i] <= -st.th ? 'sell' : 'wait'), from,
        { atrAt: i => d.atr[i], style: st.style, reentry: true, limit: st.entry === 'limit', long: st.dir !== 'short', short: st.dir !== 'long' });
      for (const t of r.trades) if (t.out != null) { n++; if (t.pnl > 0) wins++; }
      ret += r.ret / data.length; hold += r.holdRet / data.length; if (r.ret > 0) up++;
      days += (k[k.length - 1].t - k[from].t) / 864e5 / data.length;
    }
    return { n, win: n ? wins / n : 0, ret, hold, up, coins: data.length, days, month: ret / days * 30 };
  }

  /* Лучшие по отрезку поиска. Нужны прибыль, достаточно сделок и плюс хотя бы у половины монет. */
  function rank(all, goal) {
    const key = goal === 'win' ? s => s.win : s => s.month;
    return all.filter(x => x.search.n >= MIN_TRADES && x.search.ret > 0 && x.search.up * 2 >= x.search.coins)
      .sort((a, b) => key(b.search) - key(a.search)).slice(0, TOP);
  }

  async function run({ klines, coins, onProgress = () => {}, cancelled = () => false, tfs = GRID.tf }) {
    const found = { pnl: [], win: [] };
    const all = [], data = {}, steps = tfs.length * coins.length; let done = 0;
    for (const tf of tfs) {
      data[tf] = [];
      for (const c of coins) {
        onProgress(`Учит нейросеть: ${c}, ${++done} из ${steps}`);
        try {
          const k = (await klines(c, tf, HISTORY)).slice(0, -1);
          if (cancelled()) return null;
          if (k.length < 1500) continue;
          const d = await prepare(k, cancelled);
          if (cancelled()) return null;
          if (d) data[tf].push(d);
        } catch { if (cancelled()) return null; }
      }
      if (!data[tf].length) continue;
      for (const source of GRID.source) for (const th of GRID.th) for (const style of GRID.style) {
        for (const dir of GRID.dir) for (const entry of GRID.entry) {
          const st = { tf, source, th, style, dir, entry };
          all.push({ ...st, search: evaluate(data[tf], st, 'search') });
        }
        onProgress(`Перебирает стратегии: ${all.length} из ${PER_TF * tfs.length}`);
        await new Promise(r => setTimeout(r));
        if (cancelled()) return null;
      }
    }
    if (!all.length) throw new Error('Не удалось загрузить котировки');
    for (const goal in found) found[goal] = rank(all, goal).map(x => ({ ...x, check: evaluate(data[x.tf], x, 'check') }));
    return { at: Date.now(), tried: all.length, profitable: all.filter(x => x.search.ret > 0).length, ...found };
  }

  // ---------- страница ----------
  let D, res = null, job = 0, busy = false;
  const $ = id => document.getElementById(id);
  const TF = { '15m': '15 мин', '1h': '1 час', '4h': '4 часа' }, DIR = { both: 'лонг и шорт', long: 'только лонг', short: 'только шорт' };
  const SOURCE = { mix: 'Нейросеть и индикаторы', nn: 'Только нейросеть', ind: 'Только индикаторы', contra: 'Против индикаторов' };
  const TAKE = { tight: 'близкий тейк, дальний стоп', short: 'короткий тейк', medium: 'средний тейк', long: 'длинный тейк', run: 'очень длинный тейк' };
  const describe = s => `${SOURCE[s.source]}, ${TF[s.tf]}, ${TAKE[s.style]}, ${DIR[s.dir]}, ${s.entry === 'limit' ? 'лимитная заявка' : 'по рынку'}, порог ${s.th}`;

  async function start() {
    if (busy) { job++; busy = false; $('findRun').textContent = 'Найти лучшую стратегию'; $('findState').textContent = 'Поиск остановлен'; return; }
    const me = ++job; busy = true; $('findRun').textContent = 'Остановить поиск';
    try {
      const r = await run({ klines: D.klines, coins: D.coins, cancelled: () => me !== job, onProgress: t => { if (me === job) $('findState').textContent = t; } });
      if (!r || me !== job) return;
      res = r; D.store.set('search', r); $('findState').textContent = ''; render();
    } catch (e) { if (me === job) $('findState').textContent = e.message + '. Проверьте интернет и повторите.'; }
    if (me === job) { busy = false; $('findRun').textContent = 'Найти лучшую стратегию'; }
  }

  function render() {
    if (!res) { $('findVerdict').textContent = ''; return; }
    const list = res[$('findGoal').value], best = list[0], p = x => D.colored(x, D.pct(x, 1)), w = x => D.num(x * 100, 0) + ' %';
    const intro = `Поиск от ${D.when(res.at)}: проверено ${res.tried} стратегий, в плюсе на отрезке поиска ${res.profitable}. `;
    if (!best) { $('findVerdict').textContent = intro + 'Ни одна не прошла отбор: нужны прибыль, хотя бы 40 сделок и плюс у половины монет.'; D.table($('findTable'), [], [], 'Подходящих стратегий нет.'); return; }
    $('findVerdict').textContent = intro + (best.check.ret > 0
      ? `Лучшая осталась в плюсе и на новых данных: ${D.pct(best.check.ret, 1)} за ${Math.round(best.check.days)} дн. Это хороший знак, но не гарантия.`
      : `Лучшая не подтвердилась: на новых данных ${D.pct(best.check.ret, 1)} за ${Math.round(best.check.days)} дн. Скорее всего, на отрезке поиска ей просто повезло.`);
    D.table($('findTable'), ['Стратегия', 'Поиск: PnL', 'Винрейт', 'Сделок', 'Новые данные: PnL', 'Винрейт', 'Сделок', 'Держать', ''],
      list.map((s, i) => [`<span class="strategy">${describe(s)}</span>`, `${p(s.search.ret)} <small class="note">за ${Math.round(s.search.days)} дн.</small>`, w(s.search.win), s.search.n,
        `${p(s.check.ret)} <small class="note">за ${Math.round(s.check.days)} дн.</small>`, w(s.check.win), s.check.n, p(s.check.hold), `<button class="ghost" type="button" data-use="${i}">Торговать</button>`]), '');
  }

  function init(deps) {
    D = deps; res = D.store.get('search', null);
    $('findRun').onclick = start; $('findGoal').onchange = render;
    $('findTable').onclick = e => { const i = e.target.dataset.use; if (i != null) D.use(res[$('findGoal').value][i]); };
    render();
  }

  const api = { run, evaluate, prepare, rank, describe, init, GRID };
  if (node) module.exports = api; else root.Search = api;
})(this);
