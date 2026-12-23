/* Страница: котировки Binance, сигналы, обучение нейросети и демо-счёт. */
(function () {
  'use strict';
  document.getElementById('noScripts').remove();
  const COINS = { BTC: 'Bitcoin', ETH: 'Ethereum', BNB: 'BNB', SOL: 'Solana', XRP: 'XRP', DOGE: 'Dogecoin', ADA: 'Cardano', AVAX: 'Avalanche', LINK: 'Chainlink', TRX: 'Tron' };
  const INTERVALS = { '5m': '5 мин', '15m': '15 мин', '1h': '1 час', '4h': '4 часа', '1d': '1 день' };
  const MS = { '5m': 3e5, '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };
  const REST = ['https://api.binance.com', 'https://data-api.binance.vision'];
  const WS = ['wss://stream.binance.com:9443', 'wss://data-stream.binance.vision'];
  const HISTORY = 5000, START_CASH = 10000;
  const $ = id => document.getElementById(id);

  // ---------- хранилище и формат ----------
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem('fitil.' + k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('fitil.' + k, JSON.stringify(v)); } catch { /* приватный режим */ } }
  };
  const digits = p => (p >= 1000 ? 2 : p >= 10 ? 2 : p >= 1 ? 3 : p >= 0.1 ? 4 : 5);
  const num = (v, d) => v.toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d });
  const fmtPrice = p => num(p, digits(Math.abs(p)));
  const money = v => num(v, 2) + ' USDT';
  const signed = (v, d = 2) => (Math.abs(v) < 0.5 / 10 ** d ? '' : v > 0 ? '+' : v < 0 ? '−' : '') + num(Math.abs(v), d);
  const pct = (v, d = 2) => signed(v * 100, d) + ' %';
  const cls = v => (v > 0 ? 'up' : v < 0 ? 'down' : '');
  const when = t => new Date(t).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  const axisTime = t => new Date(t).toLocaleString('ru-RU', S.tf === '1d' ? { day: '2-digit', month: 'short', year: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const ACTION = { buy: 'Покупать', sell: 'Продавать', wait: 'Ждать' };

  // ---------- состояние ----------
  const S = { sym: 'BTC', tf: '1h', k: [], run: 0, model: null, an: null, training: false };
  const saved = store.get('view', {});
  if (COINS[saved.sym]) S.sym = saved.sym;
  if (INTERVALS[saved.tf]) S.tf = saved.tf;
  const quotes = {}, scan = {};
  let acc = store.get('account', null) || { cash: START_CASH, positions: [], history: [] };

  // ---------- котировки ----------
  async function rest(path) {
    let err;
    for (const host of REST) {
      try {
        const r = await fetch(host + path, { signal: AbortSignal.timeout(12000) });
        if (r.ok) return await r.json();
        err = new Error('Биржа ответила кодом ' + r.status);
      } catch (e) { err = e; }
    }
    throw err;
  }
  const candle = a => ({ t: a[0], o: +a[1], h: +a[2], l: +a[3], c: +a[4], v: +a[5], tb: +a[9] });
  async function klines(sym, tf, total) {
    let out = [], end = '';
    while (out.length < total) {
      const lim = Math.min(1000, total - out.length);
      const part = await rest(`/api/v3/klines?symbol=${sym}USDT&interval=${tf}&limit=${lim}${end && '&endTime=' + end}`);
      out = part.map(candle).concat(out);
      if (part.length < lim) break;
      end = part[0][0] - 1;
    }
    return out;
  }
  async function loadTickers() {
    const list = encodeURIComponent(JSON.stringify(Object.keys(COINS).map(c => c + 'USDT')));
    for (const t of await rest('/api/v3/ticker/24hr?symbols=' + list)) quote(t.symbol.slice(0, -4), +t.lastPrice, +t.openPrice);
  }
  function quote(sym, price, open) {
    quotes[sym] = { price, open: open || (quotes[sym] && quotes[sym].open) || price };
    alive(); checkStops(sym, price); Bot.onQuote(sym, price); dirty = true;
  }

  let ws, wsHost = 0, retry, lastMsg = 0;
  function connect() {
    clearTimeout(retry);
    if (ws) { ws.onclose = null; ws.close(); }
    const streams = Object.keys(COINS).map(c => c.toLowerCase() + 'usdt@miniTicker').concat(`${S.sym.toLowerCase()}usdt@kline_${S.tf}`);
    const sock = ws = new WebSocket(`${WS[wsHost]}/stream?streams=${streams.join('/')}`);
    let opened = false;
    const failTimer = setTimeout(() => { if (!opened) sock.close(); }, 10000);
    sock.onopen = () => { opened = true; clearTimeout(failTimer); };
    sock.onmessage = e => {
      lastMsg = Date.now(); link('on', 'Котировки в реальном времени');
      const { data: d } = JSON.parse(e.data);
      if (d.e === '24hrMiniTicker') quote(d.s.slice(0, -4), +d.c, +d.o);
      else if (d.e === 'kline' && d.s === S.sym + 'USDT' && d.k.i === S.tf) {
        const x = d.k; onCandle({ t: x.t, o: +x.o, h: +x.h, l: +x.l, c: +x.c, v: +x.v, tb: +x.V });
      }
    };
    sock.onclose = () => {
      clearTimeout(failTimer);
      if (!opened) wsHost = 1 - wsHost;
      link('', 'Связь прервана, цены обновляются раз в 10 секунд');
      retry = setTimeout(connect, 4000);
    };
  }
  // запасной путь, если поток молчит
  setInterval(async () => {
    if (Date.now() - lastMsg < 15000) return;
    const run = S.run;
    try {
      await loadTickers();
      if (S.k.length) { const part = await klines(S.sym, S.tf, 3); if (run === S.run) part.forEach(onCandle); }
      link('', 'Цены обновляются раз в 10 секунд');
    } catch { link('off', 'Нет связи с биржей'); }
  }, 10000);
  function link(c, text) { const el = $('link'); if (el.textContent !== text) { el.className = 'link ' + c; el.textContent = text; } }

  function onCandle(c) {
    const k = S.k; if (!k.length) return;
    const last = k[k.length - 1];
    if (c.t === last.t) k[k.length - 1] = c;
    else if (c.t === last.t + MS[S.tf]) { k.push(c); analyse(); }
    else if (c.t > last.t) { open(); return; } // пропустили свечи — перезагрузить историю
    dirty = true;
  }

  // ---------- сигналы ----------
  /* Сигнал считается только по закрытым свечам, поэтому не перерисовывается задним числом. */
  function analyse() {
    const k = S.k.slice(0, -1);
    if (k.length < Core.WARMUP + 1) { S.an = null; return; }
    const ind = Core.indicators(k), i = k.length - 1, m = S.model;
    const p = m ? m.predict(k, ind, i) : null;
    const an = S.an = { ind, p, now: Core.score(k, ind, i, p), atr: ind.atr[i], rsi: ind.rsi[i], close: k[i].c, marks: [] };
    if (m) {
      an.k = k;
      an.bt = Core.backtest(k, j => Core.score(k, ind, j, m.predict(k, ind, j)).action, m.testFrom);
      for (const t of an.bt.trades) { an.marks.push({ i: t.in, side: 'buy' }); if (t.out != null) an.marks.push({ i: t.out, side: 'sell' }); }
    }
    renderSignal(); renderBacktest();
  }

  async function open() {
    const run = ++S.run;
    S.k = []; S.model = null; S.an = null; S.training = false;
    store.set('view', { sym: S.sym, tf: S.tf });
    chart.boxes = []; chart.scale = 1; chart.shift = 0; chart.auto = true; chart.set([], null, []);
    overlay('Загрузка котировок…'); renderHead(); renderSignal(); renderBacktest(); renderModel();
    try {
      const k = await klines(S.sym, S.tf, HISTORY);
      if (run !== S.run) return;
      if (k.length < 2) throw new Error('Биржа вернула пустую историю');
      S.k = k;
    } catch (e) {
      if (run !== S.run) return;
      overlay('Не удалось загрузить котировки. Проверьте интернет или VPN: в некоторых сетях Binance недоступен.', open);
      link('off', 'Нет связи с биржей'); $('nnState').textContent = 'Нет котировок для обучения'; return;
    }
    overlay(null); analyse(); dirty = true; connect(); train(7);
  }

  let trainSeed = 7;
  async function train(seed) {
    const run = S.run, k = S.k.slice(0, -1);
    if (S.training) return;
    if (k.length < 600) { $('nnState').textContent = 'Слишком короткая история: нужно хотя бы 600 свечей'; return; }
    S.training = true; trainSeed = seed; $('retrain').disabled = true;
    const m = await NN.train(k, Core.indicators(k), {
      seed, cancelled: () => run !== S.run,
      onEpoch: (h, max) => {
        if (run !== S.run) return;
        $('nnState').textContent = `Обучается: эпоха ${h.length} из ${max}`;
        drawLoss(h, max);
      }
    });
    if (!m || run !== S.run) return;
    S.training = false; S.model = m; $('retrain').disabled = false;
    analyse(); renderModel(); dirty = true;
  }

  async function runScan() {
    const tf = S.tf;
    for (const c of Object.keys(COINS)) {
      try {
        const k = (await klines(c, tf, 300)).slice(0, -1);
        if (tf !== S.tf) return;
        scan[c] = Core.score(k, Core.indicators(k), k.length - 1, null).action; dirty = true;
      } catch { delete scan[c]; }
    }
  }

  // ---------- демо-счёт ----------
  const persist = () => { store.set('account', acc); dirty = true; };
  const equity = () => acc.cash + Bot.worth() + acc.positions.reduce((s, p) => s + Core.worth(p, quotes[p.sym] ? quotes[p.sym].price : p.entry), 0);
  function buy(sym, amount, { sl, tp, mv }, how) {
    const price = quotes[sym].price, qty = amount * (1 - Core.FEE) / price;
    acc.cash = Math.max(0, acc.cash - amount);
    acc.positions.push({ id: Date.now() + Math.random(), sym, qty, entry: price, cost: amount, t: Date.now(), how, tf: S.tf, sl, tp, mv });
    persist();
  }
  function close(p, price, why, t = Date.now()) {
    const got = p.qty * price * (1 - Core.FEE);
    acc.cash += got; acc.positions = acc.positions.filter(x => x.id !== p.id);
    acc.history.unshift({ sym: p.sym, tf: p.tf, sl: p.sl, tp: p.tp, in: p.t, entry: p.entry, exit: price, pnl: got - p.cost, rel: got / p.cost - 1, t, why });
    acc.history.length = Math.min(acc.history.length, 1000);
    persist();
  }
  /* Стопы и тейки за время, пока страница была закрыта, компьютер спал или не было связи.
     Монета из stale не проверяется по живой цене, пока её пропущенные свечи не просмотрены. */
  const GAP = 180000, stale = new Map(); let seen = store.get('seen', 0), seenSaved = 0, recovering = false;
  const away = { n: 0, pnl: 0 };
  function markStale() { for (const p of acc.positions) if ((p.sl || p.tp || p.mv) && !stale.has(p.sym)) stale.set(p.sym, seen); }
  function alive() {
    const now = Date.now();
    if (seen && now - seen > GAP) { markStale(); recover(); }
    seen = now;
    if (now - seenSaved > 10000) { seenSaved = now; if (!stale.size) store.set('seen', now); }
  }
  async function recover() {
    if (recovering) return;
    recovering = true;
    for (const [sym, since] of [...stale]) {
      const list = acc.positions.filter(p => p.sym === sym && (p.sl || p.tp || p.mv)), now = Date.now();
      try {
        if (list.length) {
          // до времени открытия сделки смотреть нечего
          const from = Math.max(since, Math.min(...list.map(p => p.t))), gap = now - from;
          const [tf, ms] = gap <= 14 * 864e5 ? ['1m', 6e4] : gap <= 90 * 864e5 ? ['5m', 3e5] : ['15m', 9e5];
          const k = await klines(sym, tf, Math.ceil(gap / ms) + 2);
          for (const { id } of list) {
            const p = acc.positions.find(x => x.id === id), hit = p && Core.firstHit(k, p, Math.max(from, p.t, p.mt || 0));
            if (!hit) { if (p) persist(); continue; }
            close(p, hit.price, hit.why, Math.min(hit.t + ms - 1, Date.now()));
            away.n++; away.pnl += acc.history[0].pnl;
          }
        }
        stale.delete(sym);
      } catch { /* нет связи: повторим через 15 секунд */ }
    }
    recovering = false; dirty = true;
    $('mineAway').textContent = away.n ? `Пока вас не было, закрылось ваших сделок: ${away.n}, результат ${signed(away.pnl)} USDT.` : stale.size ? 'Нет связи с биржей: стопы и тейки за пропущенное время проверятся, когда она появится.' : '';
  }
  setInterval(() => { if (stale.size) recover(); }, 15000);
  function checkStops(sym, price) {
    if (stale.has(sym)) return;
    for (const p of acc.positions.filter(x => x.sym === sym)) {
      if (Core.moveStop(p, price)) { p.mt = Date.now(); persist(); }
      if (p.sl && price <= p.sl) close(p, price, Core.stopName(p)); else if (p.tp && price >= p.tp) close(p, price, 'Тейк');
    }
  }
  const say = (t, err) => { $('orderMsg').textContent = t; $('orderMsg').className = 'msg' + (err ? ' err' : ''); };

  /* Стоп и тейк обычной сделки: по волатильности, свои (цена или процент) или без них. */
  let refill = true; // поля ещё не заполнены примером для этой монеты
  const ownMode = () => ['price', 'pct'].includes($('stopMode').value);
  function orderLevels(price) {
    const mode = $('stopMode').value;
    if (mode === 'none') return { sl: null, tp: null };
    if (mode !== 'auto') return Core.ownLevels(price, mode, $('ownSl').value, $('ownTp').value);
    return S.an ? { sl: price - S.an.atr * Core.STOP, tp: price + S.an.atr * Core.TARGET } : { err: 'Стоп ещё не рассчитан: дождитесь загрузки графика.' };
  }
  let fillMove = true, moveOwn = false; // перенос: пора подставить пример; поля правил человек
  const moveUnit = () => ($('stopMode').value === 'pct' ? 'pct' : 'price');
  const orderMove = (price, l) => ($('moveOn').checked ? Core.ownMove(price, moveUnit(), $('moveAt').value, $('moveTo').value, l) : { mv: null });
  const readAmount = () => Number($('amount').value.replace(/\s/g, '').replace(',', '.'));
  function renderStops() {
    const q = quotes[S.sym], mode = $('stopMode').value;
    $('ownStops').hidden = !ownMode();
    if (ownMode()) {
      $('ownSlUnit').textContent = $('ownTpUnit').textContent = mode === 'pct' ? '%' : 'USDT';
      if (refill && q && S.an) {
        const sl = q.price - S.an.atr * Core.STOP, tp = q.price + S.an.atr * Core.TARGET;
        $('ownSl').value = mode === 'pct' ? num((1 - sl / q.price) * 100, 2) : fmtPrice(sl);
        $('ownTp').value = mode === 'pct' ? num((tp / q.price - 1) * 100, 2) : fmtPrice(tp);
        refill = false;
      }
    }
    const l = q && (mode !== 'auto' || S.an) ? orderLevels(q.price) : null, a = readAmount(), hint = $('stopHint');
    hint.className = 'note' + (l && l.err ? ' down' : '');
    renderMove(q, l);
    if (!l || mode === 'none') { hint.textContent = mode === 'none' ? 'Сделку нужно будет закрыть вручную.' : ''; return; }
    if (l.err) { hint.textContent = l.err; return; }
    const cost = Number.isFinite(a) && a > 0 ? a : 0, qty = cost * (1 - Core.FEE) / q.price;
    const line = (name, x) => (x == null ? `${name}: не задан` : `${name} ${fmtPrice(x)} (${pct(x / q.price - 1)}${cost ? `, ${signed(Core.worth({ qty, entry: q.price }, x) - cost)} USDT` : ''})`);
    hint.innerHTML = line('Стоп', l.sl) + '<br>' + line('Тейк', l.tp);
  }

  function renderMove(q, l) {
    const on = $('moveOn').checked, hint = $('moveHint'), pc = moveUnit() === 'pct';
    $('moveBox').hidden = !on; hint.textContent = ''; hint.className = 'note';
    if (!on || !q) return;
    $('moveAtUnit').textContent = $('moveToUnit').textContent = pc ? '%' : 'USDT';
    if (!l || l.err) return;
    if (fillMove && (l.tp || S.an)) {
      // пример: половина пути до тейка, новый стоп в безубыток
      const mv = Core.breakEven(q.price, l.tp || q.price + S.an.atr * Core.TARGET, 0.5) || { at: q.price * 1.005, to: q.price };
      const show = x => (pc ? num((x / q.price - 1) * 100, 2) : fmtPrice(x));
      $('moveAt').value = show(mv.at); $('moveTo').value = show(mv.to); fillMove = false;
    }
    const m = orderMove(q.price, l), a = readAmount();
    if (m.err) { hint.textContent = m.err; hint.className = 'note down'; return; }
    const got = a > 0 ? Core.worth({ qty: a * (1 - Core.FEE) / q.price, entry: q.price }, m.mv.to) - a : null;
    hint.textContent = `Когда цена дойдёт до ${fmtPrice(m.mv.at)} (${pct(m.mv.at / q.price - 1)}), стоп встанет на ${fmtPrice(m.mv.to)}` + (got == null ? '.' : `: сделка закроется с результатом около ${signed(got)} USDT.`);
  }

  // ---------- отрисовка ----------
  let dirty = true;
  const chart = new Charts.CandleChart($('chart'), {
    fmt: v => fmtPrice(v), time: axisTime,
    onHover: i => {
      const c = S.k[i]; if (!c) return;
      const d = c.c / c.o - 1;
      $('readout').innerHTML = `${when(c.t)} &nbsp; Откр. ${fmtPrice(c.o)} &nbsp; Макс. ${fmtPrice(c.h)} &nbsp; Мин. ${fmtPrice(c.l)} &nbsp; Закр. ${fmtPrice(c.c)} &nbsp; <span class="${cls(d)}">${pct(d)}</span>`;
    }
  });
  const lossChart = new Charts.LineChart($('lossChart'), { fmt: v => num(v, 3) });
  const eqChart = new Charts.LineChart($('eqChart'), { fmt: v => num(v, 2) });
  const drawLoss = (h, max) => lossChart.set([{ name: 'обучение', color: 'a', v: h.map(x => x.train) }, { name: 'проверка', color: 'b', v: h.map(x => x.val) }], i => 'эпоха ' + (i + 1), max);

  function overlay(text, again) {
    const o = $('overlay'); o.hidden = !text; o.textContent = text || '';
    if (again) { const b = document.createElement('button'); b.className = 'ghost'; b.type = 'button'; b.textContent = 'Повторить'; b.onclick = again; o.append(b); }
  }
  function renderHead() {
    const q = quotes[S.sym];
    $('pair').textContent = S.sym + ' / USDT';
    $('price').textContent = q ? fmtPrice(q.price) : '—';
    const d = q ? q.price / q.open - 1 : 0;
    $('change').textContent = q ? pct(d) + ' за 24 ч' : ''; $('change').className = 'num ' + cls(d);
    $('buy').textContent = 'Купить ' + S.sym; $('buy').disabled = !q;
    document.title = (q ? fmtPrice(q.price) + ' ' : '') + S.sym + ' · Фитиль';
  }
  /* Цены стопа и тейка от прошлой монеты не подходят, проценты остаются. */
  function newCoin() { say(''); if ($('stopMode').value !== 'pct') { refill = true; $('ownSl').value = $('ownTp').value = ''; clearMove(); } }
  function clearMove() { fillMove = true; moveOwn = false; $('moveAt').value = $('moveTo').value = ''; }
  const rows = {};
  for (const c of Object.keys(COINS)) {
    const b = rows[c] = document.createElement('button');
    b.className = 'market'; b.type = 'button';
    b.innerHTML = `<b>${c} <span class="sig"></span></b><span class="num p">—</span><small class="note">${COINS[c]}</small><small class="num d"></small>`;
    b.onclick = () => { if (S.sym !== c) { S.sym = c; newCoin(); open(); } };
    $('markets').append(b);
  }
  function renderMarkets() {
    for (const c in rows) {
      const q = quotes[c], b = rows[c], s = b.querySelector('.sig'), a = scan[c];
      b.setAttribute('aria-pressed', c === S.sym);
      s.textContent = a === 'buy' ? '▲' : a === 'sell' ? '▼' : ''; s.className = 'sig ' + (a === 'buy' ? 'up' : 'down');
      s.title = a ? 'Индикаторы: ' + ACTION[a].toLowerCase() : '';
      if (!q) continue;
      const d = q.price / q.open - 1, e = b.querySelector('.d');
      b.querySelector('.p').textContent = fmtPrice(q.price); e.textContent = pct(d); e.className = 'num d ' + cls(d);
    }
  }
  function renderSignal() {
    const a = S.an;
    $('verdict').textContent = a ? ACTION[a.now.action] : '—';
    $('verdict').className = 'verdict ' + (a ? { buy: 'up', sell: 'down', wait: '' }[a.now.action] : '');
    $('needle').style.left = 50 + (a ? a.now.value / 2 : 0) + '%';
    $('scoreNum').textContent = a ? signed(a.now.value, 0) : '';
    if (!a) { $('votes').innerHTML = ''; $('levels').textContent = ''; return; }
    const v = a.now.votes, word = x => (x > 0.15 ? '<span class="up">▲ за рост</span>' : x < -0.15 ? '<span class="down">▼ за падение</span>' : 'нейтрально');
    const list = [
      ['Нейросеть', a.p == null ? 'ещё обучается' : `вероятность роста ${num(a.p * 100, 0)} %`, a.p == null ? '—' : word(v.nn)],
      ['Тренд', 'EMA 20 против EMA 50', word(v.trend)],
      ['Импульс', 'гистограмма MACD', word(v.macd)],
      ['RSI', `${num(a.rsi, 0)} из 100`, word(v.rsi)],
      ['Полосы Боллинджера', 'выход цены за границы', word(v.bb)]
    ];
    $('votes').innerHTML = list.map(r => `<tr><td>${r[0]}<small>${r[1]}</small></td><td>${r[2]}</td></tr>`).join('');
    $('levels').textContent = a.now.action === 'buy'
      ? `Расчётные уровни: стоп ${fmtPrice(a.close - Core.STOP * a.atr)}, цель ${fmtPrice(a.close + Core.TARGET * a.atr)}.`
      : `Обновится после закрытия текущей свечи (${INTERVALS[S.tf]}).`;
  }
  function renderModel() {
    const m = S.model;
    if (!m) { $('acc').textContent = '—'; $('nnVerdict').textContent = ''; $('nnInfo').textContent = ''; $('retrain').disabled = true; $('nnState').textContent = 'Ждёт котировки'; return; }
    $('nnState').textContent = `Обучена на ${S.sym}, ${INTERVALS[S.tf]}. Лучшая эпоха: ${m.bestEpoch}`;
    $('acc').innerHTML = `${num(m.acc * 100, 1)} % <small>± ${num(m.margin * 100, 1)}</small>`;
    $('nnVerdict').textContent = m.proven
      ? 'На этом отрезке сеть угадывала чаще, чем можно объяснить случайностью. Это не гарантирует того же дальше.'
      : 'Преимущество не доказано: такой результат мог получиться случайно. Не полагайтесь на этот прогноз.';
    $('nnInfo').textContent = `Прогноз на ${Core.HORIZON} свечей вперёд. Простое правило «всегда одно направление» дало ${num(m.baseline * 100, 1)} %. Сеть ${m.net.sizes.join('–')}, параметров: ${m.net.paramCount}. Свечей: обучение ${m.counts.train}, проверка ${m.counts.val}, тест ${m.counts.test}.`;
    drawLoss(m.history);
  }
  function table(el, head, body, empty) {
    el.innerHTML = body.length
      ? `<thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>`
      : `<tbody><tr><td class="empty">${empty}</td></tr></tbody>`;
  }
  const colored = (v, t) => `<span class="${cls(v)}">${t}</span>`;
  function renderBacktest() {
    const bt = S.an && S.an.bt;
    if (!bt) { $('btStats').innerHTML = ''; eqChart.set([{ v: [], color: 'a' }], () => ''); table($('btTrades'), [], [], 'Появятся после обучения.'); return; }
    const k = S.an.k;
    eqChart.set([{ name: 'по сигналам', color: 'a', v: bt.equity.map(x => x.v) }, { name: 'держать', color: 'b', v: bt.hold.map(x => x.v) }], i => new Date(bt.equity[i].t).toLocaleDateString('ru-RU'));
    const st = [['По сигналам', pct(bt.ret, 1), bt.ret], ['Купить и держать', pct(bt.holdRet, 1), bt.holdRet], ['Худшая просадка', '−' + num(bt.maxDD * 100, 1) + ' %', 0], ['Сделок', bt.trades.length, 0], ['Прибыльных', bt.winRate == null ? '—' : num(bt.winRate * 100, 0) + ' %', 0]];
    $('btStats').innerHTML = st.map(s => `<div><dt>${s[0]}</dt><dd class="${cls(s[2])}">${s[1]}</dd></div>`).join('');
    table($('btTrades'), ['Вход', 'Цена входа', 'Выход', 'Цена выхода', 'Результат'],
      bt.trades.slice().reverse().map(t => [when(k[t.in].t), fmtPrice(t.entry), t.out == null ? 'открыта' : when(k[t.out].t), t.exit == null ? '—' : fmtPrice(t.exit), colored(t.pnl, pct(t.pnl))]),
      'На тестовом отрезке сигналов на покупку не было.');
  }
  const goButton = (p, tf) => `<button class="link-btn" type="button" data-go="${p.sym}" data-tf="${tf || S.tf}" title="Показать на графике">${p.sym}</button>`;
  const sideText = p => (p.side === 'short' ? '<span class="down">▼ Шорт</span>' : '<span class="up">▲ Лонг</span>');
  let shownHistory = null;
  function renderAccount() {
    const e = equity(), d = e - START_CASH, bot = Bot.history(), mine = acc.history;
    $('equityTop').textContent = money(e);
    $('cash').innerHTML = `Баланс <b>${money(e)}</b>, свободно ${money(acc.cash)}, результат ${colored(d, signed(d) + ' USDT')}`;
    // таблицу пересобираем только при изменении состава, чтобы кнопки не терялись под курсором
    const key = [bot.length, bot[0] && bot[0].t, mine.length, mine[0] && mine[0].t].join() + S.tf;
    if (key === shownHistory) return;
    shownHistory = key;
    const all = bot.map(h => ({ ...h, who: 'ИИ' })).concat(mine.map(h => ({ ...h, who: 'Вы' }))).sort((x, y) => y.t - x.t);
    const wins = all.filter(h => h.pnl > 0).length, sum = all.reduce((s, h) => s + h.pnl, 0);
    $('historySum').innerHTML = all.length ? `Сделок ${all.length}, винрейт ${num(wins / all.length * 100, 0)} %, итог ${colored(sum, signed(sum) + ' USDT')}` : '';
    table($('history'), ['Монета', 'Сторона', 'Кто', 'Закрыта', 'Вход', 'Выход', 'PnL', 'Причина'],
      all.slice(0, 500).map(h => [goButton(h, h.tf), sideText(h), h.who, when(h.t), fmtPrice(h.entry), fmtPrice(h.exit), colored(h.pnl, `${signed(h.pnl)} USDT (${pct(h.rel)})`), h.why]),
      'Закрытых сделок пока нет. Здесь появятся и сделки ИИ, и ваши.');
  }

  /* Все открытые позиции, ИИ и ручные, одной таблицей под графиком. */
  let shownPos = null;
  function renderPositions() {
    const list = Bot.positions().map(p => ({ p, key: 'b' + p.sym, bot: true })).concat(acc.positions.map(p => ({ p, key: 'm' + p.id })));
    const key = list.map(x => x.key + x.p.t + (x.p.moved ? 'm' : '')).join() + '|' + S.sym;
    if (key !== shownPos) {
      shownPos = key;
      table($('positions'), ['Монета', 'Сторона', 'Кто', 'Вложено', 'Вход', 'Сейчас', 'Стоп', 'Тейк', 'PnL', ''],
        list.map(({ p, key: id, bot }) => [
          goButton(p, bot ? Bot.timeframe() : p.tf),
          sideText(p), bot ? 'ИИ' : 'Вы', num(p.cost, 2), fmtPrice(p.entry),
          `<span data-now="${id}"></span>`, (p.sl ? fmtPrice(p.sl) : '—') + (p.mv ? `<br><small class="note">станет ${fmtPrice(p.mv.to)} при ${fmtPrice(p.mv.at)}</small>` : p.moved ? '<br><small class="note">перенесён</small>' : ''), p.tp ? fmtPrice(p.tp) : '—', `<span data-pnl="${id}"></span>`,
          `<button class="ghost" type="button" ${bot ? `data-bot="${p.sym}"` : `data-close="${p.id}"`}>Закрыть</button>`]),
        'Открытых позиций пока нет.');
    }
    for (const { p, key: id } of list) {
      const q = quotes[p.sym]; if (!q) continue;
      const pnl = Core.worth(p, q.price) - p.cost, el = document.querySelector(`[data-pnl="${id}"]`);
      document.querySelector(`[data-now="${id}"]`).textContent = fmtPrice(q.price);
      el.textContent = `${signed(pnl)} USDT (${pct(pnl / p.cost)})`; el.className = cls(pnl);
    }
  }
  /* Сделки текущей монеты для подсветки зон на графике. */
  function boxes() {
    const mine = acc.positions.concat(acc.history).filter(p => p.sym === S.sym), now = quotes[S.sym];
    return Bot.trades(S.sym).concat(mine).filter(p => p.sl || p.tp).map(p => {
      const open = p.exit == null, exit = open ? (now ? now.price : p.entry) : p.exit;
      return { side: p.side || 'long', t0: open ? p.t : p.in, t1: open ? null : p.t, entry: p.entry, exit, sl: p.sl, tp: p.tp, label: open ? `${p.side === 'short' ? 'Шорт' : 'Лонг'} ${fmtPrice(p.entry)}, ${pct(Core.worth(p, exit) / p.cost - 1)}` : '' };
    });
  }
  function frame() {
    if (!dirty) return; dirty = false;
    renderHead(); renderMarkets(); renderAccount(); Bot.render(); renderPositions(); renderStops();
    if (S.k.length) {
      chart.opts = { ema: $('showEma').checked, bb: $('showBb').checked, sig: $('showSig').checked };
      chart.boxes = $('showBoxes').checked ? boxes() : [];
      chart.set(S.k, S.an && S.an.ind, S.an ? S.an.marks : []);
    }
  }
  setInterval(frame, 250);
  setInterval(() => Search.tick(), 300);

  // ---------- управление ----------
  function show(sym, tf) {
    const newTf = S.tf !== tf;
    if (S.sym === sym && !newTf) { chart.reset(); return; }
    if (S.sym !== sym) newCoin(); say('');
    S.sym = sym; S.tf = tf;
    document.querySelectorAll('#intervals button').forEach(x => x.setAttribute('aria-pressed', x.dataset.tf === tf));
    if (newTf) for (const c in scan) delete scan[c];
    open(); if (newTf) runScan();
  }
  for (const tf in INTERVALS) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = INTERVALS[tf]; b.dataset.tf = tf;
    b.setAttribute('aria-pressed', tf === S.tf);
    b.onclick = () => {
      show(S.sym, tf);
    };
    $('intervals').append(b);
  }
  ['showEma', 'showBb', 'showSig', 'showBoxes'].forEach(id => { $(id).onchange = () => { dirty = true; }; });
  $('toEnd').onclick = () => chart.reset();
  const setHeight = h => { h = Math.round(Math.max(300, Math.min(1400, h))); $('chartWrap').style.height = h + 'px'; $('grip').setAttribute('aria-valuenow', h); store.set('height', h); };
  if (store.get('height', 0)) setHeight(store.get('height', 0));
  $('grip').onpointerdown = e => {
    const y = e.clientY, h = $('chartWrap').offsetHeight, g = $('grip');
    g.setPointerCapture(e.pointerId);
    g.onpointermove = m => setHeight(h + m.clientY - y);
    g.onpointerup = g.onpointercancel = () => { g.onpointermove = null; };
  };
  $('grip').onkeydown = e => { const d = { ArrowDown: 30, ArrowUp: -30 }[e.key]; if (d) { e.preventDefault(); setHeight($('chartWrap').offsetHeight + d); } };
  $('retrain').onclick = () => train(trainSeed + 1);
  $('quick').onclick = e => { const p = e.target.dataset.p; if (p) { $('amount').value = (Math.floor(acc.cash * p) / 100).toFixed(2).replace('.', ','); dirty = true; } };
  $('order').onsubmit = e => {
    e.preventDefault();
    const a = readAmount();
    if (!Number.isFinite(a) || a < 10) return say('Введите сумму от 10 USDT.', true);
    if (a > acc.cash + 0.005) return say(`Не хватает денег: свободно ${money(acc.cash)}.`, true);
    const l = orderLevels(quotes[S.sym].price);
    if (l.err) return say(l.err, true);
    const m = orderMove(quotes[S.sym].price, l);
    if (m.err) return say(m.err, true);
    buy(S.sym, Math.min(a, acc.cash), { ...l, mv: m.mv }, 'manual');
    say(`Куплено ${S.sym} на ${money(a)}.` + (l.sl ? ` Стоп ${fmtPrice(l.sl)}.` : '') + (l.tp ? ` Тейк ${fmtPrice(l.tp)}.` : '') + (m.mv ? ` Стоп переедет на ${fmtPrice(m.mv.to)} при цене ${fmtPrice(m.mv.at)}.` : ''));
  };
  $('stopMode').value = store.get('stopMode', 'auto');
  $('stopMode').onchange = () => { store.set('stopMode', $('stopMode').value); refill = true; $('ownSl').value = $('ownTp').value = ''; clearMove(); say(''); dirty = true; };
  $('ownSl').oninput = $('ownTp').oninput = () => { refill = false; if (!moveOwn) fillMove = true; dirty = true; };
  $('moveAt').oninput = $('moveTo').oninput = () => { moveOwn = true; dirty = true; };
  $('moveOn').onchange = () => { clearMove(); say(''); dirty = true; };
  $('amount').oninput = () => { dirty = true; };
  $('positions').onclick = e => {
    const { close: id, bot, go, tf } = e.target.dataset, p = acc.positions.find(x => String(x.id) === id);
    if (p && quotes[p.sym]) close(p, quotes[p.sym].price, 'Вручную');
    if (bot) Bot.closeOne(bot);
    if (go) show(go, tf);
  };
  $('reset').onclick = () => {
    if (!confirm('ИИ остановится, все сделки и история удалятся, баланс вернётся к 10 000 USDT. Сбросить?')) return;
    acc = { cash: START_CASH, positions: [], history: [] }; Bot.reset(); stale.clear(); away.n = away.pnl = 0; $('mineAway').textContent = ''; persist();
  };
  Search.init({ coins: Object.keys(COINS), klines, store, table, num, pct, colored, when, use: s => { Bot.use(s); $('botTitle').scrollIntoView({ block: 'start' }); } });
  $('history').onclick = e => { const { go, tf } = e.target.dataset; if (go) show(go, tf); };
  // счёт изменился в другой вкладке: берём свежие данные, чтобы не затереть их старыми
  addEventListener('storage', e => {
    if (e.key === 'fitil.account') { acc = store.get('account', null) || { cash: START_CASH, positions: [], history: [] }; dirty = true; }
    if (e.key === 'fitil.bot') Bot.sync();
  });
  const wallet = { cash: () => acc.cash, equity, add: d => { acc.cash = Math.max(0, acc.cash + d); persist(); } };
  Bot.init({ wallet, coins: Object.keys(COINS), klines, quotes, store, table, num, fmtPrice, money, signed, pct, cls, colored, when, MS, ACTION, touch: () => { dirty = true; } });
  const setTheme = t => { document.documentElement.dataset.theme = t; $('theme').textContent = t === 'dark' ? 'Светлая тема' : 'Тёмная тема'; chart.draw(); Bot.redraw(); lossChart.draw(); eqChart.draw(); };
  setTheme(store.get('theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  $('theme').onclick = () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; store.set('theme', t); setTheme(t); };

  markStale(); seen = Date.now(); recover();
  loadTickers().catch(() => {});
  open(); runScan(); setInterval(runScan, 5 * 60000);
})();
