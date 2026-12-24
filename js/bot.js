/* Бот: торгует выбранной стратегией на общем демо-счёте (D.wallet). Одна монета, одна позиция.
   Скрипт выполняет тот же исполнитель, что и в проверке (Script.live). На каждой новой свече история проходится заново,
   а совершённые сделки берутся из B.plan.recs, поэтому пересчёт их не меняет. Между свечами стоп и тейк ловят живые цены. */
(function () {
  'use strict';
  const START = 10000, MIN_CASH = 10, GAP = 180000, AWAY_MAX = 90 * 864e5, WARM = 1000, KEEP = 6000, AWAY_BARS = 15000;
  const $ = id => document.getElementById(id);
  let D, B, chart;               // зависимости страницы, состояние, график
  let session = 0;               // меняется при каждом запуске и остановке: старые задачи видят это и прекращаются
  let state = 'off', status = 'Остановлен', release = null;
  let line = null, offered = null, plans = []; // line: { prog, k, next, busy, tried }

  const fresh = () => ({ running: false, plan: null, positions: [], history: [], curve: [], startedAt: null, seen: null, away: null });
  const read = () => { const old = D.store.get('bot', {}), b = fresh(); for (const x in b) if (old[x] !== undefined) b[x] = old[x]; return b; };
  const priceOf = p => (D.quotes[p.sym] ? D.quotes[p.sym].price : p.entry);
  /* Стоимость открытой позиции и общий PnL: закрытые сделки плюс открытая. */
  const worth = () => B.positions.reduce((s, p) => s + Core.worth(p, priceOf(p)), 0);
  const pnl = () => B.history.reduce((s, x) => s + x.pnl, 0) + worth() - B.positions.reduce((s, p) => s + p.cost, 0);
  const save = () => { D.store.set('bot', B); D.touch(); };
  const setStatus = t => { status = t; D.touch(); };
  function point() {
    B.curve.push({ t: Date.now(), v: pnl() });
    if (B.curve.length > 1500) B.curve = B.curve.filter((_, i) => i % 2 === 0 || i === B.curve.length - 1);
  }

  const recOf = p => B.plan && B.plan.recs.find(x => x.t + x.side === p.plan);

  // ---------- сделки ----------
  function enter(x) {
    const p = B.plan, rec = { t: x.t, side: x.side, entry: x.entry, id: x.id, inside: x.inside }, amount = Math.min(D.wallet.cash(), D.wallet.equity() * p.size);
    p.recs.push(rec); if (amount < MIN_CASH) { rec.skip = true; return rec; }
    D.wallet.add(-amount);
    B.positions.push({ plan: x.t + x.side, sym: p.sym, side: x.side, qty: amount * (1 - Core.FEE) / x.entry, entry: x.entry, cost: amount, t: x.t, tf: p.tf, sl: x.sl, tp: x.tp, mv: null, be: true });
    point(); return rec;
  }
  /* at — когда сделка закрылась по пересчёту: { out: свеча, time, atOpen }. Без него она закрывается сейчас. */
  function exit(p, price, why, at) {
    let got = Core.worth(p, price); if (Math.abs(got - p.cost) < 1e-6) got = p.cost;
    D.wallet.add(got); B.positions = B.positions.filter(x => x !== p);
    const time = at ? at.time : Date.now(), rec = recOf(p), step = D.MS[p.tf];
    if (rec) Object.assign(rec, { out: at ? at.out : Math.max(rec.t, Math.floor(time / step) * step), exit: price, why, atOpen: !!(at && at.atOpen) });
    B.history.unshift({ sym: p.sym, side: p.side, tf: p.tf, sl: p.sl, tp: p.tp, entry: p.entry, exit: price, pnl: got - p.cost, rel: got / p.cost - 1, in: p.t, t: time, why });
    point(); save();
  }
  function onQuote(sym, price) {
    if (!B || state !== 'on') return;
    // компьютер спал или не было связи: сначала навёрстываем пропуск
    if (Date.now() - B.seen > GAP) { save(); session++; state = 'off'; start(); return; }
    B.seen = Date.now();
    const b = B.plan; if (sym !== b.sym || !line || !line.k) return;
    const p = B.positions[0], me = session;
    if (p) {
      if (Core.moveStop(p, price)) { const r = recOf(p); if (r && r.hand) r.hand = { t: Math.floor(Date.now() / D.MS[p.tf]) * D.MS[p.tf], set: true, to: p.sl }; save(); } // действует со следующей свечи: минимум этой мог быть раньше переноса
      const d = p.side === 'short' ? -1 : 1, stop = Core.stopName(p);
      const why = p.sl && d * (price - p.sl) <= 0 ? (stop === 'Стоп' && p.name ? p.name : stop) : p.tp && d * (price - p.tp) >= 0 ? 'Тейк' : null;
      if (why) exit(p, price, why);
    }
    const hit = (b.orders || []).some(o => (o.stop != null ? (o.side === 'long' ? price >= o.stop : price <= o.stop) : o.side === 'long' ? price <= o.limit : price >= o.limit));
    if ((hit || Date.now() >= line.next + 1500) && Date.now() - line.tried > 3000) tick(me);
  }

  // ---------- ход стратегии ----------
  async function load(me) {
    const p = B.plan, step = D.MS[p.tf], had = line.k, from = had ? had[had.length - 1].t : p.t0;
    const part = await D.klines(p.sym, p.tf, Math.ceil((Date.now() - from) / step) + 2, () => me === session);
    if (me !== session || !part) return false;
    const add = part.filter(c => c.t >= from); if (!add.length) return false;
    line.k = had ? had.slice(0, -1).concat(add) : add; return true;
  }
  function advance() {
    const p = B.plan, k = line.k, step = D.MS[p.tf], last = k[k.length - 1].t;
    if (p.start == null) { p.start = p.done = last; p.recs = []; } // первая сделка возможна только на следующей свече, прошлые не засчитываются
    const r = Script.live(line.prog, k, { ...p, name: p.sym + 'USDT' }), mine = rec => B.positions.find(x => x.plan === rec.t + rec.side);
    for (const t of r.trades) {
      const rec = t.rec || enter(t), pos = mine(rec); if (!pos || rec.out != null) continue;
      if (t.sl != null) pos.sl = t.sl;
      exit(pos, t.exit, t.why, { out: t.out, atOpen: t.atOpen, time: Math.min(Date.now(), t.out + (t.atOpen ? 0 : step - 1)) });
    }
    if (r.pos) {
      const rec = r.pos.rec || enter(r.pos), pos = mine(rec);
      // безубыток, поставленный рукой на этой же свече, пересчёт ещё не видит
      if (pos && rec.hand && last <= rec.hand.t) pos.tp = r.pos.tp;
      else if (pos) Object.assign(pos, { sl: r.pos.sl, tp: r.pos.tp, mv: r.pos.mv, moved: r.pos.moved, name: r.pos.name });
    }
    p.orders = r.orders; p.done = last; line.next = last + step;
    if (k.length > KEEP) { const open = p.recs.find(x => x.out == null && !x.skip), from = open ? open.t : last; p.t0 = from - WARM * step; line.k = k.filter(c => c.t >= p.t0); p.recs = p.recs.filter(x => x.t >= from); }
    save();
  }
  async function tick(me) {
    const l = line; if (!l || l.busy) return; l.busy = true; l.tried = Date.now();
    try { if (await load(me)) { advance(); working(); } }
    catch (e) { if (e instanceof Script.ScriptError) { l.next = Date.now() + 6e4; setStatus('Скрипт стратегии остановился с ошибкой: ' + e.message); } /* нет связи: повторим через 10 секунд */ }
    finally { l.busy = false; }
  }
  const working = () => { if (B.plan && line) setStatus(`Торгует: ${B.plan.sym}, ${B.plan.tfName}. Следующая проверка сигнала ${D.when(line.next)}`); };

  async function start() {
    if (state !== 'off') return;
    if (!B.plan) { setStatus('Сначала создайте стратегию'); return; }
    state = 'prep'; const me = ++session; if (!B.running) setStatus('Запускается…');
    if (!release && !await lock()) { state = 'off'; setStatus('Бот уже торгует в другой вкладке' + (offered ? '. Остановите его там, и новая стратегия запустится здесь' : '')); return; }
    if (me !== session) { unlock(); return; }
    const old = read(), since = old.running && old.plan && old.seen; // бота не останавливали: продолжаем с того же места
    if (since) B = old; else Object.assign(B, { running: true, seen: Date.now(), away: null });
    if (!B.startedAt) B.startedAt = Date.now();
    save();
    const p = B.plan, step = D.MS[p.tf], off = text => { session++; state = 'off'; line = null; unlock(); setStatus(text); };
    setStatus(`Загружает историю ${p.sym}…`);
    if (!since) p.start = null;
    if (p.start == null) p.t0 = (Math.floor(Date.now() / step) - WARM) * step;
    line = { prog: null, k: null, next: 0, busy: false, tried: 0 };
    try { line.prog = Script.compile(p.code); } catch (e) { B.running = false; save(); off('Скрипт стратегии не запустился: ' + e.message); return; }
    const had = B.history.length, before = pnl(), gap = since ? Date.now() - since : 0, most = Math.min(AWAY_MAX, AWAY_BARS * step);
    try {
      if (!await load(me)) { if (me === session) throw new Error('нет свечей'); return; }
      if (gap > most) line.k = line.k.filter(c => c.t <= since + most);
      advance();
    } catch (e) {
      if (me !== session) return;
      if (e instanceof Script.ScriptError) { B.running = false; save(); off('Скрипт стратегии остановился с ошибкой: ' + e.message); return; }
      if (!since) { B.running = false; save(); }
      off(since ? 'Нет связи с биржей. Бот продолжит торговлю, когда она появится' : 'Не удалось загрузить котировки. Проверьте интернет и запустите ещё раз'); return;
    }
    if (gap > most) for (const x of [...B.positions]) exit(x, line.k[line.k.length - 1].c, 'Остановка', { out: p.done, time: Math.min(Date.now(), p.done + step - 1) });
    if (gap > 3e5) B.away = { from: since, to: gap > most ? since + most : Date.now(), n: B.history.length - had, pnl: pnl() - before };
    if (gap > most) { B.running = false; B.seen = null; save(); off(`Остановлен: вас не было больше ${Math.round(most / 864e5)} дней`); return; }
    if (!B.curve.length) B.curve.push({ t: Date.now(), v: 0 });
    state = 'on'; B.seen = Date.now(); D.watch(p.sym); working(); save(); loop(me); askOffer();
  }
  async function loop(me) {
    while (me === session) {
      await new Promise(r => setTimeout(r, 10000));
      if (me !== session) return;
      if (Date.now() >= line.next) await tick(me);
      if (me !== session) return;
      if (!B.curve.length || Date.now() - B.curve[B.curve.length - 1].t > 60000) point();
      save();
    }
  }
  function stop() {
    if (B.positions.some(p => !D.quotes[p.sym])) { setStatus('Нет цены для закрытия позиции. Подождите несколько секунд и остановите ещё раз'); return; }
    session++; state = 'off'; B.running = false; B.seen = null;
    for (const p of [...B.positions]) exit(p, priceOf(p), 'Остановка');
    line = null; save(); unlock(); setStatus('Остановлен');
  }

  // ---------- выбор стратегии ----------
  const clean = p => ({ ...p, start: null, recs: [], orders: [] });
  function setPlan(p, run) {
    B.plan = clean(p); B.running = false; save(); showPlans(); D.watch(p.sym); if (run) start();
  }
  const dropOffer = () => { offered = null; try { sessionStorage.removeItem('fitil.plan'); } catch { /* приватный режим */ } };
  /* Новая стратегия пришла, а бот ещё торгует прежней: сначала он досчитал своё время, теперь спрашиваем. */
  function askOffer() {
    if (!offered || state !== 'on') return;
    if (B.positions.some(p => !D.quotes[p.sym])) { setTimeout(askOffer, 1000); return; }
    const p = offered; dropOffer();
    if (!confirm('Бот сейчас торгует. Закрыть его позицию и перейти на новую стратегию?')) return;
    stop(); if (state === 'off') setPlan(p, true);
  }
  function showPlans() {
    plans = D.store.get('strategies', []); if (!Array.isArray(plans)) plans = [];
    if (B.plan && !B.plan.id) B.plan.id = 's' + Date.now().toString(36); // стратегия из прежнего тестера
    if (B.plan && !plans.some(x => x.id === B.plan.id)) { const { start: a, done, t0, recs, orders, ...keep } = B.plan; plans = plans.concat(keep); D.store.set('strategies', plans); }
    if (!B.plan && plans.length) { B.plan = clean(plans[plans.length - 1]); save(); }
    const pick = $('botPick'); if (!pick.replaceChildren) return; // в тестах страницы нет
    pick.replaceChildren(...plans.map(x => { const o = document.createElement('option'); o.value = x.id; o.textContent = `${x.title.replace(/\.$/, '')} (${x.sym}, ${x.tfName})`; return o; }));
    if (B.plan) {
      pick.value = B.plan.id; const size = String(B.plan.size), s = $('botSize');
      if (![...s.options].some(o => o.value === size)) { const o = document.createElement('option'); o.value = size; o.textContent = D.num(size * 100, size * 100 % 1 ? 1 : 0) + ' % счёта'; s.append(o); }
      s.value = size;
    }
  }
  function forget() {
    const p = B.plan; if (!p || state !== 'off' || !confirm(`Удалить стратегию «${p.title.replace(/\.$/, '')}»? Сделки бота останутся в истории.`)) return;
    D.store.set('strategies', plans.filter(x => x.id !== p.id)); B.plan = null; save(); showPlans();
  }

  /* Одновременно торгует только одна вкладка, иначе сделки задвоятся. */
  function lock() {
    if (!navigator.locks) return Promise.resolve(true);
    return new Promise(ok => {
      navigator.locks.request('fitil.bot', { ifAvailable: true }, l => {
        if (!l) { ok(false); return; }
        return new Promise(r => { release = r; ok(true); });
      }).catch(() => ok(true));
    });
  }
  function unlock() { if (release) release(); release = null; }

  // ---------- отрисовка ----------
  let shown = '';
  function render() {
    if (!B) return;
    const off = state === 'off', total = pnl(), h = B.history, wins = h.filter(x => x.pnl > 0), plan = B.plan;
    const done = h.reduce((s, x) => s + x.pnl, 0), loss = h.filter(x => x.pnl <= 0).reduce((s, x) => s - x.pnl, 0), gain = wins.reduce((s, x) => s + x.pnl, 0);
    $('botState').textContent = plan || !off ? status : '';
    $('botTop').textContent = off ? 'выключен' : D.signed(total) + ' USDT'; $('botTop').className = 'num ' + (off ? '' : D.cls(total));
    $('botRun').textContent = off ? 'Запустить бота' : 'Остановить бота'; $('botRun').className = 'primary' + (off ? '' : ' stop');
    $('botNone').hidden = !!plan; $('botHave').hidden = !plan; $('botPick').disabled = $('botDrop').disabled = !off;
    if (plan) $('botText').textContent = plan.text;
    $('botAway').textContent = B.away ? `Пока вас не было (${D.when(B.away.from)} – ${D.when(B.away.to)}), бот закрыл сделок: ${B.away.n}, результат ${D.signed(B.away.pnl)} USDT.` : '';
    $('botPnl').innerHTML = `<span class="${D.cls(total)}">${D.signed(total)}</span> <small>USDT</small>`;
    $('botPnlNote').textContent = `PnL бота (${D.pct(total / START)} от начального счёта)` + (B.startedAt ? `, с ${D.when(B.startedAt)}` : '');
    const st = [
      ['Винрейт', h.length ? D.num(wins.length / h.length * 100, 0) + ' %' : '—', 0],
      ['Закрыто сделок', h.length ? `${h.length} (${wins.length} в плюс)` : '0', 0],
      ['Сейчас', off ? '—' : B.positions.length ? (B.positions[0].side === 'short' ? 'в шорте' : 'в лонге') : 'ждёт сигнала', 0],
      ['Закрытый PnL', D.signed(done), done],
      ['Открытый PnL', D.signed(total - done), total - done],
      ['Прибыль / убыток', loss > 0 ? D.num(gain / loss, 2) : '—', 0]
    ];
    $('botStats').innerHTML = st.map(s => `<div><dt>${s[0]}</dt><dd class="${D.cls(s[2])}">${s[1]}</dd></div>`).join('');
    const key = plan ? plan.id : '';
    if (key !== shown) {
      shown = key; const t = plan && plan.test;
      D.table($('botHist'), ['Проверка на истории', 'Сделок', 'Винрейт', 'PnL'], t ? [['Эта стратегия', t.n, t.win == null ? '—' : D.num(t.win * 100, 0) + ' %', D.colored(t.ret, D.pct(t.ret, 1))], ['Купить и держать', '—', '—', D.colored(t.hold, D.pct(t.hold, 1))]] : [], 'Здесь появится проверка выбранной стратегии.');
    }
    const c = B.curve.concat({ t: Date.now(), v: total });
    chart.set([{ name: 'PnL', color: 'a', v: c.map(x => x.v) }], i => D.when(c[i].t));
  }

  function init(deps) {
    D = deps; D.MS = { '1m': 6e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5, '1d': 864e5, ...D.MS };
    B = read();
    // прежний ИИ-трейдер убран: его открытые позиции переходят человеку вместе со стопами и тейками
    const orphans = B.positions.filter(p => !p.plan);
    if (orphans.length) { B.positions = B.positions.filter(p => p.plan); orphans.forEach(D.adopt); }
    if (B.running && !B.plan) { B.running = false; B.seen = null; }
    chart = new Charts.LineChart($('botChart'), { fmt: v => D.num(v, 2) });
    showPlans(); save();
    $('botSize').onchange = () => { if (!B.plan) return; B.plan.size = +$('botSize').value; const s = plans.find(x => x.id === B.plan.id); if (s) { s.size = B.plan.size; D.store.set('strategies', plans); } save(); };
    $('botPick').onchange = () => { const p = plans.find(x => x.id === $('botPick').value); if (p && state === 'off') setPlan(p, false); };
    $('botDrop').onclick = forget;
    $('botRun').onclick = () => (state === 'off' ? start() : stop());
    if (B.plan) D.watch(B.plan.sym);
    try { offered = JSON.parse(sessionStorage.getItem('fitil.plan')); } catch { /* приватный режим */ }
    if (offered && !B.running) { const p = offered; dropOffer(); setPlan(p, true); }
    if (B.running) start(); // страницу закрыли или перезагрузили во время торговли
    // нет связи или торгует другая вкладка: пробуем продолжить позже
    setInterval(() => { if (state !== 'off') return; if (B.running) start(); else if (offered) { const p = offered; dropOffer(); setPlan(p, true); } }, 15000);
  }

  /* Общий сброс счёта: бот останавливается, его сделки и история удаляются, стратегии остаются. */
  function reset() {
    session++; state = 'off'; line = null; unlock(); setStatus('Остановлен');
    B = { ...fresh(), plan: B.plan && clean(B.plan) }; save();
  }
  /* Другая вкладка изменила сделки или стратегии. */
  function sync() { if (state === 'off') { B = read(); showPlans(); D.touch(); } }
  const positions = () => (B ? B.positions : []);
  const trades = sym => (B ? B.positions.concat(B.history.slice(0, 200)).filter(x => x.sym === sym) : []);
  function closeOne() { const p = B.positions[0]; if (p && D.quotes[p.sym]) exit(p, D.quotes[p.sym].price, 'Вручную'); }
  function toBreakEven() {
    const p = B.positions[0], r = p && recOf(p); if (!r || !D.quotes[p.sym]) return null;
    const did = Core.toBreakEven(p, D.quotes[p.sym].price), step = D.MS[p.tf], t = Math.max(r.t, Math.floor(Date.now() / step) * step);
    if (did === 'set') r.hand = { t, set: true, to: p.sl }; else if (did === 'wait') r.hand = { t, ...p.mv }; else if (did === 'off') delete r.hand;
    save(); return did;
  }

  window.Bot = { init, render, onQuote, worth: () => (B ? worth() : 0), positions, history: () => (B ? B.history : []), reset, sync, trades, closeOne, toBreakEven, redraw: () => chart && chart.draw() };
})();
