/* Поиск стратегии. Нейросеть учится на первых 60 % истории, перебор идёт на следующих 20 %,
   а последние 20 % нужны только для перепроверки: на выбор лучшей стратегии они не влияют. */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined';
  const Core = node ? require('./core.js') : root.Core, NN = node ? require('./nn.js') : root.NN;
  const HISTORY = 6000, MIN_TRADES = 30, TOP = 8;
  const GRID = { tf: ['15m', '1h', '4h'], source: ['mix', 'nn', 'ind', 'contra'], th: [15, 30, 50], style: ['tight', 'short', 'medium', 'long', 'run'], dir: ['both', 'long', 'short'], entry: ['signal', 'limit'], be: [0, 0.5] };
  const FINE = [5, 10, 15, 20, 25, 30, 40, 50, 60]; // пороги для узкого поиска, где вариантов мало

  /* Сетка поиска: закреплённые настройки берутся как есть, остальные перебираются. */
  function makeGrid(fixed = {}) {
    const g = { ...GRID };
    for (const key in fixed) g[key] = [fixed[key]];
    if (g.tf.length * g.style.length * g.dir.length * g.entry.length * g.be.length <= 12) g.th = FINE;
    return g;
  }
  const count = g => g.tf.length * g.source.length * g.th.length * g.style.length * g.dir.length * g.entry.length * g.be.length;

  /* Обучает сеть и запоминает голоса на отрезках поиска и перепроверки. */
  async function prepare(k, cancelled) {
    const ind = Core.indicators(k), model = await NN.train(k, ind, { cancelled, fractions: [0.5, 0.6] });
    if (!model) return null;
    const from = model.testFrom, values = {};
    for (const s of GRID.source) values[s] = [];
    for (let i = from; i < k.length; i++) {
      const { votes } = Core.score(k, ind, i, model.predict(k, ind, i));
      for (const s of GRID.source) values[s][i] = Core.combine(votes, s);
    }
    return { from, atr: ind.atr, values, k };
  }

  /* Итог стратегии на общем счёте. part: 'search' — первая половина отрезка, 'check' — вторая. */
  function evaluate(market, st, risk, part) {
    const mid = Math.floor(market.times.length / 2), [a, b] = part === 'search' ? [0, mid] : [mid, market.times.length];
    const r = Core.simulate(market, { ...risk, source: st.source, th: st.th, style: st.style, dir: st.dir, limit: st.entry === 'limit', be: st.be }, a, b);
    return { ...r, month: r.ret / r.days * 30 };
  }

  /* Лучшие по отрезку поиска. Нужны прибыль, достаточно сделок и плюс хотя бы у половины монет, которыми торговали. */
  function rank(all, goal) {
    const key = goal === 'win' ? s => s.win : s => s.month;
    return all.filter(x => x.search.n >= MIN_TRADES && x.search.ret > 0 && x.search.up * 2 >= x.search.used)
      .sort((a, b) => key(b.search) - key(a.search)).slice(0, TOP);
  }

  async function run({ klines, coins, onProgress = () => {}, cancelled = () => false, fixed = {}, risk = { max: 10, size: 0.1, reentry: true } }) {
    const found = { pnl: [], win: [] };
    const grid = makeGrid(fixed), tfs = grid.tf, total = count(grid);
    const all = [], data = {}, steps = tfs.length * coins.length; let done = 0;
    for (const tf of tfs) {
      const list = [];
      for (const c of coins) {
        onProgress(`Учит нейросеть: ${c}, ${++done} из ${steps}`);
        try {
          const k = (await klines(c, tf, HISTORY)).slice(0, -1);
          if (cancelled()) return null;
          if (k.length < 1500) continue;
          const d = await prepare(k, cancelled);
          if (cancelled()) return null;
          if (d) list.push(d);
        } catch { if (cancelled()) return null; }
      }
      if (!list.length) continue;
      data[tf] = Core.align(list);
      for (const source of grid.source) for (const th of grid.th) for (const style of grid.style) {
        for (const dir of grid.dir) for (const entry of grid.entry) for (const be of grid.be) {
          const st = { tf, source, th, style, dir, entry, be };
          all.push({ ...st, search: evaluate(data[tf], st, risk, 'search') });
        }
        onProgress(`Перебирает стратегии: ${all.length} из ${total}`);
        await new Promise(r => setTimeout(r));
        if (cancelled()) return null;
      }
    }
    if (!all.length) throw new Error('Не удалось загрузить котировки');
    for (const goal in found) found[goal] = rank(all, goal).map(x => ({ ...x, check: evaluate(data[x.tf], x, risk, 'check') }));
    return { v: 2, risk, fixed, at: Date.now(), tried: all.length, profitable: all.filter(x => x.search.ret > 0).length, ...found };
  }

  // ---------- страница ----------
  let D, res = null, job = 0, busy = false;
  const $ = id => document.getElementById(id);
  const TF = { '5m': '5 мин', '15m': '15 мин', '1h': '1 час', '4h': '4 часа' }, DIR = { both: 'лонг и шорт', long: 'только лонг', short: 'только шорт' };
  const SOURCE = { mix: 'Нейросеть и индикаторы', nn: 'Только нейросеть', ind: 'Только индикаторы', contra: 'Против индикаторов' };
  const TAKE = { tight: 'близкий тейк, дальний стоп', short: 'короткий тейк', medium: 'средний тейк', long: 'длинный тейк', run: 'очень длинный тейк' };
  const beText = be => (be ? `безубыток после ${Math.round(be * 100)} % пути, ` : '');
  const describe = s => `${SOURCE[s.source]}, ${TF[s.tf]}, ${TAKE[s.style]}, ${DIR[s.dir]}, ${s.entry === 'limit' ? 'лимитная заявка' : 'по рынку'}, ${beText(s.be)}порог ${s.th}`;

  /* Настройки из панели ИИ. Доля счёта, число позиций и повторный вход учитываются в обоих режимах. */
  const PANEL = { tf: 'botTf', style: 'botStyle', entry: 'botEntry', dir: 'botDir' };
  const panel = () => Object.fromEntries(Object.entries(PANEL).map(([key, id]) => [key, $(id).value]).concat([['be', +$('botBe').value]]));
  const fixedNow = () => ($('findBy').value === 'mine' ? panel() : {});
  const riskNow = () => ({ max: +$('botMax').value, size: +$('botSize').value, reentry: $('botRe').checked });
  const settingsText = f => (f.tf ? `${TF[f.tf]}, ${TAKE[f.style]}, ${f.entry === 'limit' ? 'лимитная заявка' : 'по рынку'}, ${DIR[f.dir]}, ${beText(f.be) || 'без безубытка, '}` : '');
  const riskText = r => `позиций сразу: ${r.max}, на сделку ${Math.round(r.size * 100)} % счёта, ${r.reentry ? 'с повторным входом' : 'без повторного входа'}`;
  /* Показывает, по каким настройкам пойдёт поиск. */
  function tick() {
    const f = fixedNow(), n = count(makeGrid(f));
    const text = f.tf
      ? `Ваши настройки: ${settingsText(f)}${riskText(riskNow())}. Они не меняются. Нейросеть подберёт под них, каким сигналам верить и насколько сильным: ${n} стратегий.`
      : `Таймфрейм, тейк, вход, направление и безубыток поиск подберёт сам: ${n} стратегий. Из ваших настроек останется: ${riskText(riskNow())}.`;
    if ($('findPlan').textContent !== text) $('findPlan').textContent = text;
  }

  async function start() {
    if (busy) { job++; busy = false; $('findRun').textContent = 'Найти лучшую стратегию'; $('findState').textContent = 'Поиск остановлен'; return; }
    const me = ++job; busy = true; $('findRun').textContent = 'Остановить поиск';
    try {
      const r = await run({ fixed: fixedNow(), risk: riskNow(), klines: D.klines, coins: D.coins, cancelled: () => me !== job, onProgress: t => { if (me === job) $('findState').textContent = t; } });
      if (!r || me !== job) return;
      res = r; D.store.set('search', r); $('findState').textContent = ''; render();
    } catch (e) { if (me === job) $('findState').textContent = e.message + '. Проверьте интернет и повторите.'; }
    if (me === job) { busy = false; $('findRun').textContent = 'Найти лучшую стратегию'; }
  }

  function render() {
    if (!res) { $('findVerdict').textContent = ''; return; }
    const list = res[$('findGoal').value], best = list[0], p = x => D.colored(x, D.pct(x, 1)), w = x => D.num(x * 100, 0) + ' %';
    const intro = `Поиск от ${D.when(res.at)} (${settingsText(res.fixed) || 'все варианты, '}${riskText(res.risk)}). Проверено ${res.tried} стратегий, в плюсе на отрезке поиска ${res.profitable}. `;
    if (!best) { $('findVerdict').textContent = intro + 'Ни одна не прошла отбор: нужны прибыль, хотя бы 30 сделок и плюс у половины монет. Попробуйте другие настройки или поиск по всем вариантам.'; D.table($('findTable'), [], [], 'Подходящих стратегий нет.'); return; }
    $('findVerdict').textContent = intro + (best.check.ret > 0
      ? `Лучшая осталась в плюсе и на новых данных: ${D.pct(best.check.ret, 1)} за ${Math.round(best.check.days)} дн. Это хороший знак, но не гарантия.`
      : `Лучшая не подтвердилась: на новых данных ${D.pct(best.check.ret, 1)} за ${Math.round(best.check.days)} дн. Скорее всего, на отрезке поиска ей просто повезло.`);
    D.table($('findTable'), ['Стратегия', 'Поиск: PnL', 'Винрейт', 'Сделок', 'Новые данные: PnL', 'Винрейт', 'Сделок', 'Держать', ''],
      list.map((s, i) => [`<span class="strategy">${describe(s)}</span>`, `${p(s.search.ret)} <small class="note">за ${Math.round(s.search.days)} дн.</small>`, w(s.search.win), s.search.n,
        `${p(s.check.ret)} <small class="note">за ${Math.round(s.check.days)} дн.</small>`, w(s.check.win), s.check.n, p(s.check.hold), `<button class="ghost" type="button" data-use="${i}">Торговать</button>`]), '');
  }

  function init(deps) {
    D = deps; res = D.store.get('search', null); if (res && res.v !== 2) res = null; // результаты старого расчёта несравнимы
    $('findRun').onclick = start; $('findGoal').onchange = render;
    $('findTable').onclick = e => { const i = e.target.dataset.use; if (i != null) D.use({ ...res[$('findGoal').value][i], risk: res.risk }); };
    $('findBy').value = D.store.get('findBy', 'mine'); $('findBy').onchange = () => { D.store.set('findBy', $('findBy').value); tick(); };
    tick();
    render();
  }

  const api = { run, evaluate, prepare, rank, describe, makeGrid, count, init, tick, GRID };
  if (node) module.exports = api; else root.Search = api;
})(this);
