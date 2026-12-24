/* ИИ-трейдер: обучает по нейросети на монету и сам торгует на общем демо-счёте (D.wallet).
   Входит по рынку или лимитной заявкой, выходит по сигналу «продавать», стопу или цели. */
(function () {
  'use strict';
  const START = 10000, HISTORY = 4000, MIN_CASH = 10;
  const $ = id => document.getElementById(id);
  let D, B, chart;               // зависимости страницы, счёт, график
  let session = 0;               // меняется при каждом запуске и остановке: старые задачи видят это и прекращаются
  let state = 'off', status = 'Остановлен', release = null;
  let brains = {}, hist = null;  // монета → { k, model, view, past }
  let sim = null, tries = 0;     // sim: { t, q } — время и цены, пока ИИ навёрстывает пропущенное
  const GAP = 180000, AWAY_MAX = 90 * 864e5;
  const clock = () => (sim ? sim.t : Date.now()), quote = sym => (sim ? sim.q[sym] : D.quotes[sym]);

  const fresh = () => ({ running: false, tf: '15m', size: 0.1, style: 'medium', entry: 'now', dir: 'both', max: 1, reentry: true, be: 0, custom: null, plan: null, positions: [], orders: [], history: [], blocked: {}, curve: [], startedAt: null, seen: null, away: null });
  const NO_CASH = 'Нет свободных денег', SIDE = { long: 'Лонг', short: 'Шорт' };
  const STYLE_NAME = { short: 'Короткий', medium: 'Средний', long: 'Длинный', run: 'Очень длинный', tight: 'Близкий' };
  const PICK = ['size', 'style', 'entry', 'dir', 'max', 'reentry', 'be'];
  // при своей стратегии обычные настройки спрятаны и остаются как были
  const settings = () => (B && B.plan ? Object.fromEntries(PICK.map(x => [x, B[x]])) : { size: +$('botSize').value, style: $('botStyle').value, entry: $('botEntry').value, dir: $('botDir').value, max: +$('botMax').value, reentry: $('botRe').checked, be: +$('botBe').value });
  /* В режиме «сразу по рынку» для покупки хватает небольшого перевеса в сторону роста. */
  function entryAction(value, entry) {
    const exit = B.custom ? B.custom.th : Core.THRESHOLD, th = !B.custom && entry === 'now' ? Core.NOW_THRESHOLD : exit;
    return value >= th ? 'buy' : value <= -th ? 'sell' : 'wait';
  }
  const valueOf = votes => Core.combine(votes, B.custom ? B.custom.source : 'mix');
  const priceOf = p => (quote(p.sym) ? quote(p.sym).price : p.entry);
  /* Стоимость открытых позиций ИИ и его общий PnL: закрытые сделки плюс открытые. */
  const worth = () => B.positions.reduce((s, p) => s + Core.worth(p, priceOf(p)), 0);
  const pnl = () => B.history.reduce((s, x) => s + x.pnl, 0) + worth() - B.positions.reduce((s, p) => s + p.cost, 0);
  const save = () => { if (sim) return; D.store.set('bot', B); D.touch(); };
  const setStatus = t => { status = t; D.touch(); };

  function point() {
    B.curve.push({ t: clock(), v: pnl() });
    if (B.curve.length > 1500) B.curve = B.curve.filter((_, i) => i % 2 === 0 || i === B.curve.length - 1);
  }

  // ---------- сделки ----------
  function enter(sym, side, price, atr) {
    const amount = Math.min(D.wallet.cash(), D.wallet.equity() * B.size);
    if (amount < MIN_CASH) return NO_CASH;
    D.wallet.add(-amount);
    const l = Core.levels(price, atr, B.style, side);
    B.positions.push({ sym, side, qty: amount * (1 - Core.FEE) / price, entry: price, cost: amount, t: clock(), tf: B.tf, style: B.style, ...l, mv: Core.breakEven(price, l.tp, B.be, side), be: true });
    point(); save();
    return side === 'long' ? 'Открыл лонг' : 'Открыл шорт';
  }
  function exit(p, price, why, at) {
    let got = Core.worth(p, price); if (Math.abs(got - p.cost) < 1e-6) got = p.cost;
    D.wallet.add(got); B.positions = B.positions.filter(x => x !== p);
    const time = at ? at.time : clock();
    if (p.plan && B.plan) { const r = B.plan.recs.find(x => x.t + x.side === p.plan), step = D.MS[B.plan.tf]; if (r) Object.assign(r, { out: at ? at.out : Math.max(r.t, Math.floor(time / step) * step), exit: price, why, atOpen: !!(at && at.atOpen) }); }
    B.history.unshift({ sym: p.sym, side: p.side || 'long', tf: p.tf || B.tf, sl: p.sl, tp: p.tp, entry: p.entry, exit: price, pnl: got - p.cost, rel: got / p.cost - 1, in: p.t, t: time, why });
    point(); save();
  }
  function onQuote(sym, price) {
    if (!B || (state !== 'on' && !sim)) return;
    if (!sim) {
      // компьютер спал или не было связи: сначала навёрстываем пропуск
      if (Date.now() - B.seen > GAP) { save(); session++; state = 'off'; start(); return; }
      B.seen = Date.now();
    }
    if (B.plan) { planQuote(sym, price); return; }
    const o = B.orders.find(x => x.sym === sym), p = B.positions.find(x => x.sym === sym);
    if (o && clock() > o.until) { dropOrder(sym); manage(sym, price); fill(); return; }
    if (o && !p && (o.side === 'long' ? price <= o.price : price >= o.price)) {
      dropOrder(sym); note(sym, enter(sym, o.side, price, o.atr)); return;
    }
    if (!p) return;
    if (Core.moveStop(p, price)) save();
    const d = p.side === 'short' ? -1 : 1, why = d * (price - p.sl) <= 0 ? Core.stopName(p) : d * (price - p.tp) >= 0 ? 'Тейк' : null;
    if (!why) return;
    exit(p, price, why);
    // без повторного входа новое место заполнится только на следующей свече и другой монетой
    if (B.reentry) { manage(sym, price); fill(); } else { B.blocked[sym] = p.side || 'long'; note(sym, 'Ждёт нового сигнала после закрытия'); }
  }
  const dropOrder = sym => { B.orders = B.orders.filter(x => x.sym !== sym); };
  const note = (sym, did) => { if (brains[sym] && brains[sym].view) brains[sym].view.did = did; };

  /* Пересчитывает оценку по последней закрытой свече и ведёт открытую позицию. price — свежая цена. */
  function decide(sym, price) {
    const b = brains[sym];
    look(b, Core.indicators(b.k), b.k.length - 1); manage(sym, price);
  }
  function look(b, ind, i) {
    const k = b.k, p = b.model.predict(k, ind, i);
    b.view = { p, votes: Core.score(k, ind, i, p).votes, atr: ind.atr[i], t: k[i].t, did: '' };
  }
  /* Закрывает позицию или снимает заявку, если сигнал развернулся. Новых сделок не открывает: это делает fill. */
  function manage(sym, price) {
    const v = brains[sym] && brains[sym].view;
    if (!v) return;
    v.value = valueOf(v.votes); v.action = entryAction(v.value, B.entry);
    v.side = v.action === 'buy' && B.dir !== 'short' ? 'long' : v.action === 'sell' && B.dir !== 'long' ? 'short' : null;
    // закрываем раньше стопа и тейка только по сильному сигналу против позиции
    const strong = entryAction(v.value, 'signal'), against = strong === 'buy' ? 'short' : strong === 'sell' ? 'long' : null;
    const pos = B.positions.find(x => x.sym === sym), order = B.orders.find(x => x.sym === sym);
    if (B.blocked[sym] && B.blocked[sym] !== v.side) delete B.blocked[sym];
    if (pos) {
      if ((pos.side || 'long') !== against) { v.did = 'Держит ' + (pos.side === 'short' ? 'шорт' : 'лонг'); return; }
      exit(pos, price, 'Сигнал'); v.did = 'Закрыл по сигналу'; return;
    }
    const lean = v.action === 'buy' ? 'long' : v.action === 'sell' ? 'short' : null;
    if (order && (!lean || order.side === lean)) { v.did = orderText(order); return; }
    if (order) dropOrder(sym);
    v.did = v.side ? '' : v.action === 'sell' ? 'Падение, а шорт выключен' : v.action === 'buy' ? 'Рост, а лонг выключен' : 'Ждёт сигнала';
  }
  /* Занимает свободные места самыми сильными сигналами. Пока мест нет, новых сделок не будет.
     Заявка тоже занимает место. */
  function fill() {
    const views = Object.entries(brains).filter(([s, b]) => b.view && quote(s)), newest = Math.max(...views.map(([, b]) => b.view.t));
    const free = views.filter(([s, { view: v }]) => v.side && v.t === newest && !B.positions.some(p => p.sym === s) && !B.orders.some(o => o.sym === s))
      .sort((a, b) => Math.abs(b[1].view.value) - Math.abs(a[1].view.value));
    for (const [sym, { view: v }] of free) {
      const price = quote(sym).price;
      if (B.blocked[sym] === v.side) v.did = 'Ждёт нового сигнала после закрытия';
      else if (B.positions.length + B.orders.length >= B.max) v.did = 'Ждёт, пока закроется другая позиция';
      else if (B.entry === 'limit') {
        const order = { sym, side: v.side, price: price - (v.side === 'long' ? 1 : -1) * Core.LIMIT_GAP * v.atr, atr: v.atr, until: clock() + Core.LIMIT_LIFE * D.MS[B.tf] };
        B.orders.push(order); v.did = orderText(order); save();
      } else v.did = enter(sym, v.side, price, v.atr);
    }
  }
  const orderText = o => `Заявка: ${o.side === 'short' ? 'шорт' : 'лонг'} от ${D.fmtPrice(o.price)}`;

  /* Как выбранный вход сработал бы на тестовом отрезке при каждом из трёх стилей. */
  function review() {
    const list = Object.values(brains);
    if (!list.length) { hist = null; return; }
    const market = Core.align(list.map(({ past: h }) => ({ k: h.k, atr: h.atr, from: h.from, values: { mix: h.votes.map(valueOf) } })));
    const th = B.custom ? B.custom.th : B.entry === 'now' ? Core.NOW_THRESHOLD : Core.THRESHOLD, exitTh = B.custom ? B.custom.th : Core.THRESHOLD;
    hist = Object.keys(STYLE_NAME).map(style => {
      const r = Core.simulate(market, { th, exitTh, style, dir: B.dir, limit: B.entry === 'limit', reentry: B.reentry, max: B.max, size: B.size, be: B.be }, 0, market.times.length);
      return { style, n: r.n, win: r.n ? r.win : null, ret: r.ret, hold: r.hold, days: Math.round(r.days) };
    });
  }

  /* Настройки меняются на ходу: старые заявки снимаются, открытые позиции сохраняют свои стоп и цель. */
  function change(e) {
    if (B.plan) { B.plan.size = +$('botSize').value; save(); return; }
    // найденная стратегия проверялась целиком, поэтому правка любой её части возвращает обычный режим
    if (e && !['botSize', 'botMax'].includes(e.target.id)) B.custom = null;
    Object.assign(B, settings(), { orders: [] });
    B.blocked = {};
    if (state === 'on') { review(); for (const s in brains) if (D.quotes[s]) manage(s, D.quotes[s].price); fill(); }
    save();
  }

  // ---------- работа ----------
  /* until — когда страницу закрыли: сеть учится только на свечах, закрытых к этому времени. */
  async function prepare(sym, until) {
    const step = D.MS[B.tf], missed = until ? Math.ceil((Date.now() - until) / step) : 0;
    const all = await D.klines(sym, B.tf, HISTORY + missed), k = all.slice(0, -1);
    const known = until ? k.filter(c => c.t + step <= until).length : k.length, past = k.slice(0, known);
    if (known < 600) throw new Error('короткая история');
    const me = session, model = await NN.train(past, Core.indicators(past), { cancelled: () => me !== session });
    if (!model) return null;
    const ind = Core.indicators(k);
    const votes = [];
    for (let i = model.testFrom; i < k.length; i++) votes[i] = Core.score(k, ind, i, model.predict(k, ind, i)).votes;
    return { k, model, ind, known, past: { k, votes, atr: ind.atr, from: model.testFrom } };
  }

  /* Навёрстывает время, пока страница была закрыта: проходит мелкие свечи по порядку теми же правилами,
     что и живые котировки. Если свеча задела и стоп, и тейк, считается стоп. */
  async function catchUp(from, me) {
    const end = Math.min(Date.now(), from + AWAY_MAX), gap = Date.now() - from, step = D.MS[B.tf];
    const [tf, ms] = gap <= 2 * 864e5 ? ['1m', 6e4] : gap <= 14 * 864e5 || step < 9e5 ? ['5m', 3e5] : ['15m', 9e5];
    const syms = Object.keys(brains), fine = {};
    for (const [i, sym] of syms.entries()) {
      setStatus(`Навёрстывает время без вас: ${sym}, ${i + 1} из ${syms.length}`);
      const list = await D.klines(sym, tf, Math.ceil(gap / ms) + 2);
      if (me !== session) return false;
      fine[sym] = new Map(list.filter(c => c.t >= from && c.t < end).map(c => [c.t, c]));
    }
    const times = [...new Set(syms.flatMap(s => [...fine[s].keys()]))].sort((a, b) => a - b), had = B.history.length, before = pnl();
    const at = {}; for (const s of syms) at[s] = brains[s].known - 2;
    sim = { t: from, q: {} };
    try {
      for (const t of times) {
        sim.t = t; let fresh = false;
        const now = syms.filter(s => fine[s].has(t));
        for (const s of now) { sim.q[s] = { price: fine[s].get(t).o }; onQuote(s, sim.q[s].price); }
        for (const s of now) {
          const b = brains[s]; let i = at[s];
          while (i + 1 < b.k.length && b.k[i + 1].t + step <= t) i++;
          if (i === at[s]) continue;
          at[s] = i; fresh = true; look(b, b.ind, i); manage(s, sim.q[s].price);
        }
        if (fresh) { fill(); point(); }
        sim.t = Math.min(t + ms - 1, end);
        for (const s of now) {
          const c = fine[s].get(t), to = p => { sim.q[s] = { price: p }; onQuote(s, p); };
          const p = B.positions.find(x => x.sym === s), o = B.orders.find(x => x.sym === s), hit = x => c.l <= x && x <= c.h;
          if (p) { if (hit(p.sl)) to(p.sl); else if (hit(p.tp)) to(p.tp);
            // стоп перенесён в этой свече, а закрылась она уже за ним
            else if (p.mv && hit(p.mv.at)) { to(p.mv.at); if (p.side === 'short' ? c.c > p.sl : c.c < p.sl) to(p.sl); } } else if (o && hit(o.price)) to(o.price);
          to(c.c);
        }
      }
      if (gap > AWAY_MAX) { B.orders = []; for (const p of [...B.positions]) exit(p, priceOf(p), 'Остановка'); }
      if (gap > 3e5) B.away = { from, to: end, n: B.history.length - had, pnl: pnl() - before };
      B.seen = end;
    } finally { sim = null; }
    return true;
  }

  /* Подтягивает новые закрытые свечи. Последняя свеча ответа ещё не закрыта. */
  async function refresh(sym, me) {
    const b = brains[sym], last = b.k[b.k.length - 1].t, step = D.MS[B.tf];
    if (Date.now() < last + 2 * step) return;
    const need = Math.ceil((Date.now() - last) / step) + 3;
    if (need > 900) { const nb = await prepare(sym); if (nb && me === session) { brains[sym] = nb; decide(sym, nb.k[nb.k.length - 1].c); } return; }
    const part = await D.klines(sym, B.tf, need);
    if (me !== session) return;
    const add = part.slice(0, -1).filter(c => c.t > last);
    if (!add.length) return;
    b.k = b.k.concat(add); decide(sym, part[part.length - 1].c);
  }

  async function start() {
    if (state !== 'off') return;
    state = 'prep'; const me = ++session; if (!B.running) setStatus('Запускается…');
    if (!release && !await lock()) { state = 'off'; setStatus('ИИ уже торгует в другой вкладке' + (offered ? '. Остановите его там, и новая стратегия запустится здесь' : '')); return; }
    if (me !== session) { unlock(); return; }
    const old = D.store.get('bot', {}), since = old.running && old.seen; // ИИ не останавливали: продолжаем с того же места
    if (since) { B = Object.assign(fresh(), old); showSettings(); setStatus('Продолжает торговлю…'); }
    else B = Object.assign(fresh(), old, settings(), { tf: $('botTf').value, orders: [], running: true, seen: Date.now(), away: null });
    if (!B.startedAt) B.startedAt = Date.now();
    save(); brains = {}; hist = null;
    if (B.plan) { await startPlan(me, since); return; }
    const failed = [];
    for (const [i, sym] of D.coins.entries()) {
      setStatus(`Обучает нейросеть для ${sym}: ${i + 1} из ${D.coins.length}`);
      try {
        const b = await prepare(sym, since);
        if (me !== session) return;
        if (b) brains[sym] = b;
      } catch { if (me !== session) return; failed.push(sym); }
    }
    const ready = Object.keys(brains);
    if (since) {
      // пропуск должен быть восстановлен целиком, поэтому без связи ждём и пробуем снова
      let done = ready.length > 0 && (!failed.length || tries >= 3);
      if (done) try { done = await catchUp(since, me); } catch { done = false; }
      if (me !== session) return;
      if (!done) { tries++; session++; state = 'off'; brains = {}; unlock(); setStatus('Нет связи с биржей. ИИ продолжит торговлю, когда она появится'); return; }
      tries = 0;
      if (Date.now() - since > AWAY_MAX) { session++; state = 'off'; B.running = false; B.seen = null; brains = {}; save(); unlock(); setStatus('Остановлен: вас не было больше 90 дней'); return; }
    }
    if (!ready.length) {
      // позиции не трогаем: без котировок их нельзя честно закрыть
      session++; state = 'off'; B.running = false; save(); unlock(); setStatus('Не удалось загрузить котировки. Проверьте интернет и запустите ещё раз'); return;
    }
    review();
    if (!B.curve.length) B.curve.push({ t: Date.now(), v: 0 });
    state = 'on'; B.seen = Date.now();
    for (const s of ready) if (D.quotes[s]) { onQuote(s, D.quotes[s].price); decide(s, D.quotes[s].price); }
    fill(); save();
    setStatus(`Торгует, монет под наблюдением: ${ready.length}` + (failed.length ? `. Не загрузились: ${failed.join(', ')}` : ''));
    loop(me); askOffer();
  }

  async function loop(me) {
    while (me === session) {
      await new Promise(r => setTimeout(r, 10000));
      let fresh = false; // появилась новая закрытая свеча
      for (const sym in brains) {
        if (me !== session) return;
        const seen = brains[sym].view && brains[sym].view.t;
        try { await refresh(sym, me); if (brains[sym].view && brains[sym].view.t !== seen) fresh = true; } catch { /* нет связи: повторим через 10 секунд */ }
      }
      if (me !== session) return;
      if (B.plan && Date.now() >= line.next) await planTick(me);
      if (me !== session) return;
      if (fresh) fill();
      if (!B.curve.length || Date.now() - B.curve[B.curve.length - 1].t > 60000) point();
      save();
    }
  }

  function stop() {
    if (B.positions.some(p => !D.quotes[p.sym])) { setStatus('Нет цен для закрытия позиций. Подождите несколько секунд и остановите ещё раз'); return; }
    session++; state = 'off'; B.running = false; B.seen = null; B.orders = [];
    for (const p of [...B.positions]) exit(p, priceOf(p), 'Остановка');
    line = null; save(); unlock(); setStatus('Остановлен');
  }

  // ---------- своя стратегия из тестера ----------
  /* Скрипт выполняет тот же исполнитель, что и в тестере (Script.live). На каждой новой свече история проходится заново,
     а совершённые сделки берутся из B.plan.recs, поэтому пересчёт их не меняет. Между свечами стоп и тейк ловят живые цены. */
  const WARM = 1000, KEEP = 6000, AWAY_BARS = 15000;
  let line = null, offered = null; // line: { prog, k, next, busy, tried }
  async function planLoad(me) {
    const p = B.plan, step = D.MS[p.tf], had = line.k, from = had ? had[had.length - 1].t : p.t0;
    const part = await D.klines(p.sym, p.tf, Math.ceil((Date.now() - from) / step) + 2, () => me === session);
    if (me !== session || !part) return false;
    const add = part.filter(c => c.t >= from); if (!add.length) return false;
    line.k = had ? had.slice(0, -1).concat(add) : add; return true;
  }
  function planEnter(x) {
    const p = B.plan, rec = { t: x.t, side: x.side, entry: x.entry, id: x.id, inside: x.inside }, amount = Math.min(D.wallet.cash(), D.wallet.equity() * p.size);
    p.recs.push(rec); if (amount < MIN_CASH) { rec.skip = true; return rec; }
    D.wallet.add(-amount);
    B.positions.push({ plan: x.t + x.side, sym: p.sym, side: x.side, qty: amount * (1 - Core.FEE) / x.entry, entry: x.entry, cost: amount, t: x.t, tf: p.tf, sl: x.sl, tp: x.tp, mv: null, be: true });
    point(); return rec;
  }
  function planAdvance() {
    const p = B.plan, k = line.k, step = D.MS[p.tf], last = k[k.length - 1].t;
    if (p.start == null) { p.start = p.done = last; p.recs = []; } // первая сделка возможна только на следующей свече, прошлые не засчитываются
    const r = Script.live(line.prog, k, { ...p, name: p.sym + 'USDT' }), mine = rec => B.positions.find(x => x.plan === rec.t + rec.side);
    for (const t of r.trades) {
      const rec = t.rec || planEnter(t), pos = mine(rec); if (!pos || rec.out != null) continue;
      if (t.sl != null) pos.sl = t.sl;
      exit(pos, t.exit, t.why, { out: t.out, atOpen: t.atOpen, time: Math.min(Date.now(), t.out + (t.atOpen ? 0 : step - 1)) });
    }
    if (r.pos) { const pos = mine(r.pos.rec || planEnter(r.pos)); if (pos) Object.assign(pos, { sl: r.pos.sl, tp: r.pos.tp, mv: r.pos.mv, moved: r.pos.moved, name: r.pos.name }); }
    p.orders = r.orders; p.done = last; line.next = last + step;
    if (k.length > KEEP) { const open = p.recs.find(x => x.out == null && !x.skip), from = open ? open.t : last; p.t0 = from - WARM * step; line.k = k.filter(c => c.t >= p.t0); p.recs = p.recs.filter(x => x.t >= from); }
    save();
  }
  async function planTick(me) {
    const l = line; if (!l || l.busy) return; l.busy = true; l.tried = Date.now();
    try { if (await planLoad(me)) { planAdvance(); planStatus(); } }
    catch (e) { if (e instanceof Script.ScriptError) { l.next = Date.now() + 6e4; setStatus('Скрипт стратегии остановился с ошибкой: ' + e.message); } /* нет связи: повторим через 10 секунд */ }
    finally { l.busy = false; }
  }
  function planStatus() {
    const p = B.plan; if (!p || !line) return;
    setStatus(`Торгует вашей стратегией: ${p.sym}, ${p.tfName}. Следующая проверка сигнала ${D.when(line.next)}`);
  }
  function planQuote(sym, price) {
    const b = B.plan; if (sym !== b.sym || !line || !line.k) return;
    const p = B.positions.find(x => x.plan), me = session;
    if (p) {
      if (Core.moveStop(p, price)) save();
      const d = p.side === 'short' ? -1 : 1, stop = Core.stopName(p);
      const why = p.sl && d * (price - p.sl) <= 0 ? (stop === 'Стоп' && p.name ? p.name : stop) : p.tp && d * (price - p.tp) >= 0 ? 'Тейк' : null;
      if (why) exit(p, price, why);
    }
    const hit = (b.orders || []).some(o => (o.stop != null ? (o.side === 'long' ? price >= o.stop : price <= o.stop) : o.side === 'long' ? price <= o.limit : price >= o.limit));
    if ((hit || Date.now() >= line.next + 1500) && Date.now() - line.tried > 3000) planTick(me);
  }
  async function startPlan(me, since) {
    const p = B.plan, step = D.MS[p.tf], off = text => { session++; state = 'off'; line = null; unlock(); setStatus(text); };
    setStatus(`Загружает историю ${p.sym}…`);
    if (!since) p.start = null;
    if (p.start == null) p.t0 = (Math.floor(Date.now() / step) - WARM) * step;
    line = { prog: null, k: null, next: 0, busy: false, tried: 0 };
    try { line.prog = Script.compile(p.code); } catch (e) { B.running = false; save(); off('Скрипт стратегии не запустился: ' + e.message); return; }
    const had = B.history.length, before = pnl(), gap = since ? Date.now() - since : 0, most = Math.min(AWAY_MAX, AWAY_BARS * step);
    try {
      if (!await planLoad(me)) { if (me === session) throw new Error('нет свечей'); return; }
      if (gap > most) line.k = line.k.filter(c => c.t <= since + most);
      planAdvance();
    } catch (e) {
      if (me !== session) return;
      if (e instanceof Script.ScriptError) { B.running = false; save(); off('Скрипт стратегии остановился с ошибкой: ' + e.message); return; }
      if (!since) { B.running = false; save(); }
      off(since ? 'Нет связи с биржей. ИИ продолжит торговлю, когда она появится' : 'Не удалось загрузить котировки. Проверьте интернет и запустите ещё раз'); return;
    }
    if (gap > most) for (const x of [...B.positions]) exit(x, line.k[line.k.length - 1].c, 'Остановка', { out: p.done, time: Math.min(Date.now(), p.done + step - 1) });
    if (gap > 3e5) B.away = { from: since, to: gap > most ? since + most : Date.now(), n: B.history.length - had, pnl: pnl() - before };
    if (gap > most) { B.running = false; B.seen = null; save(); off(`Остановлен: вас не было больше ${Math.round(most / 864e5)} дней`); return; }
    if (!B.curve.length) B.curve.push({ t: Date.now(), v: 0 });
    state = 'on'; B.seen = Date.now(); D.watch(p.sym); planStatus(); save(); loop(me); askOffer();
  }
  function setPlan(p) {
    B.custom = null; B.plan = { ...p, start: null, recs: [], orders: [] }; B.running = false; B.orders = []; save(); showSettings(); D.watch(p.sym); start();
  }
  function leavePlan() {
    if (state !== 'off') { if (!confirm('ИИ остановится и закроет позицию по рынку. Вернуться к обычным настройкам?')) return; stop(); if (state !== 'off') return; }
    B.plan = null; save(); showSettings();
  }
  const dropOffer = () => { offered = null; try { sessionStorage.removeItem('fitil.plan'); } catch { /* приватный режим */ } };
  /* Стратегия пришла из тестера, а ИИ ещё торгует прежней: сначала он досчитал своё время, теперь спрашиваем. */
  function askOffer() {
    if (!offered || state !== 'on') return;
    if (B.positions.some(p => !D.quotes[p.sym])) { setTimeout(askOffer, 1000); return; }
    const p = offered; dropOffer();
    if (!confirm('ИИ сейчас торгует. Закрыть его позиции и перейти на новую стратегию?')) return;
    stop(); if (state === 'off') setPlan(p);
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
    const off = state === 'off', total = pnl(), h = B.history, wins = h.filter(x => x.pnl > 0);
    const done = h.reduce((s, x) => s + x.pnl, 0), loss = h.filter(x => x.pnl <= 0).reduce((s, x) => s - x.pnl, 0), gain = wins.reduce((s, x) => s + x.pnl, 0);
    $('botState').textContent = status;
    $('botTop').textContent = off ? 'выключен' : D.signed(total) + ' USDT'; $('botTop').className = 'num ' + (off ? '' : D.cls(total));
    for (const id of ['botRun', 'botRun2']) { $(id).textContent = off ? 'Запустить торговлю с ИИ' : 'Остановить ИИ'; $(id).className = 'primary' + (off ? '' : ' stop'); }
    $('botState2').textContent = off ? 'ИИ: ' + status.toLowerCase() : `ИИ: ${status}`;
    $('botTf').disabled = !off;
    const plan = B.plan; $('botPlain').hidden = $('botAbout').hidden = !!plan; $('botPlan').hidden = !plan;
    if (plan) { $('botPlanName').textContent = plan.title; $('botPlanText').textContent = plan.text; }
    $('botCustom').textContent = B.custom ? `Найденная стратегия: ${B.custom.text}.` : '';
    $('botAway').textContent = B.away ? `Пока вас не было (${D.when(B.away.from)} – ${D.when(B.away.to)}), ИИ закрыл сделок: ${B.away.n}, результат ${D.signed(B.away.pnl)} USDT.` : '';
    $('botPnl').innerHTML = `<span class="${D.cls(total)}">${D.signed(total)}</span> <small>USDT</small>`;
    $('botPnlNote').textContent = `PnL сделок ИИ (${D.pct(total / START)} от начального счёта)` + (B.startedAt ? `, с ${D.when(B.startedAt)}` : '');
    const st = [
      ['Винрейт', h.length ? D.num(wins.length / h.length * 100, 0) + ' %' : '—', 0],
      ['Закрыто сделок', h.length ? `${h.length} (${wins.length} в плюс)` : '0', 0],
      ['Открыто сейчас', `${B.positions.length} из ${plan ? 1 : B.max}` + (B.orders.length ? ` (заявок ${B.orders.length})` : ''), 0],
      ['Закрытый PnL', D.signed(done), done],
      ['Открытый PnL', D.signed(total - done), total - done],
      ['Прибыль / убыток', loss > 0 ? D.num(gain / loss, 2) : '—', 0]
    ];
    $('botStats').innerHTML = st.map(s => `<div><dt>${s[0]}</dt><dd class="${D.cls(s[2])}">${s[1]}</dd></div>`).join('');

    const key = JSON.stringify([B.positions.map(p => p.sym + p.t), h.length, h[0] && h[0].t, Object.entries(brains).map(([s, b]) => [s, b.view]), hist, B.style, B.custom, plan && [plan.done, plan.start, plan.sym, plan.code.length, off]]);
    if (key !== shown) {
      shown = key;
      if (plan) {
        const t = plan.test, row = (a, n, w, v) => [a, n, w, D.colored(v, D.pct(v, 1))], live = B.positions.find(x => x.plan);
        D.table($('botHist'), ['Проверка на истории', 'Сделок', 'Винрейт', 'PnL'], [row('Ваша стратегия', t.n, t.win == null ? '—' : D.num(t.win * 100, 0) + ' %', t.ret), row('Купить и держать', '—', '—', t.hold)], '');
        D.table($('botView'), ['Монета', 'Решение ИИ'], off ? [] : [[plan.sym, live ? 'Держит ' + (live.side === 'short' ? 'шорт' : 'лонг') : (plan.orders || []).length ? 'Ждёт цену заявки' : 'Ждёт сигнала стратегии']], 'Появится после запуска.');
      } else {
      D.table($('botHist'), hist ? [`Проверка на истории, ${hist[0].days} дн.`, 'Сделок', 'Винрейт', 'Результат'] : [],
        hist ? hist.map(x => [(x.style === B.style ? '<b>' + STYLE_NAME[x.style] + ' тейк</b> (выбран)' : STYLE_NAME[x.style] + ' тейк'), x.n, x.win == null ? '—' : D.num(x.win * 100, 0) + ' %', D.colored(x.ret, D.pct(x.ret, 1))]).concat([['Купить и держать', '—', '—', D.colored(hist[0].hold, D.pct(hist[0].hold, 1))]]) : [],
        'После запуска здесь появится, сколько выбранный способ заработал бы на недавней истории.');
      D.table($('botView'), ['Монета', 'Вероятность роста', 'Общая оценка', 'Сигнал', 'Решение ИИ'],
        Object.entries(brains).filter(([, b]) => b.view).map(([s, { view: v }]) => [s, D.num(v.p * 100, 0) + ' %', D.signed(v.value, 0), `<span class="${{ buy: 'up', sell: 'down', wait: '' }[v.action]}">${{ buy: 'Рост', sell: 'Падение', wait: 'Неясно' }[v.action]}</span>`, v.did]),
        'Появится после запуска.');
      }
    }
    const c = B.curve.concat({ t: Date.now(), v: total });
    chart.set([{ name: 'PnL', color: 'a', v: c.map(x => x.v) }], i => D.when(c[i].t));
  }

  function init(deps) {
    D = deps; D.MS = { '1m': 6e4, '30m': 18e5, '1h': 36e5, '4h': 144e5, '1d': 864e5, ...D.MS, '5m': 3e5 };
    B = Object.assign(fresh(), D.store.get('bot', {}));
    if (B.cash != null) { // раньше у ИИ был отдельный счёт: переносим его результат и открытые сделки на общий
      D.wallet.add(B.cash - START); delete B.cash; save();
    }
    chart = new Charts.LineChart($('botChart'), { fmt: v => D.num(v, 2) });
    showSettings();
    for (const id of ['botSize', 'botStyle', 'botEntry', 'botDir', 'botMax', 'botRe', 'botBe']) $(id).onchange = change;
    $('botTf').onchange = () => { B.custom = null; save(); };
    $('botRun').onclick = $('botRun2').onclick = () => (state === 'off' ? start() : stop());
    $('botPlanOff').onclick = leavePlan; if (B.plan) D.watch(B.plan.sym);
    try { offered = JSON.parse(sessionStorage.getItem('fitil.plan')); } catch { /* приватный режим */ }
    if (offered && !B.running) { const p = offered; dropOffer(); setPlan(p); }
    if (B.running) start(); // страницу закрыли или перезагрузили во время торговли
    // нет связи или торгует другая вкладка: пробуем продолжить позже
    if (navigator.locks) setInterval(() => { if (state !== 'off') return; if (B.running) start(); else if (offered) { const p = offered; dropOffer(); setPlan(p); } }, 15000);
  }
  function showSettings() {
    const size = String(B.plan ? B.plan.size : B.size), pick = $('botSize');
    if (pick.options && ![...pick.options].some(o => o.value === size)) { const o = document.createElement('option'); o.value = size; o.textContent = D.num(size * 100, size * 100 % 1 ? 1 : 0) + ' % счёта'; pick.append(o); }
    $('botTf').value = B.tf; pick.value = size; $('botStyle').value = B.style; $('botEntry').value = B.entry;
    $('botDir').value = B.dir; $('botMax').value = String(B.max); $('botRe').checked = B.reentry; $('botBe').value = String(B.be);
  }

  /* Для страницы: открытые позиции, сделки монеты для подсветки на графике и закрытие вручную. */
  const history = () => (B ? B.history : []);
  /* Общий сброс счёта: ИИ останавливается, его сделки и история удаляются. */
  function reset() {
    session++; state = 'off'; unlock(); setStatus('Остановлен');
    B = Object.assign(fresh(), settings(), { tf: $('botTf').value, custom: B.custom, plan: B.plan && { ...B.plan, start: null, recs: [], orders: [] } }); line = null; hist = null; brains = {}; save();
  }
  /* Другая вкладка изменила сделки ИИ: показываем их, если сами не торгуем. */
  function sync() { if (state === 'off') { B = Object.assign(fresh(), D.store.get('bot', {})); D.touch(); } }
  const positions = () => (B ? B.positions : []);
  const trades = sym => (B ? B.positions.concat(B.history.slice(0, 200)).filter(x => x.sym === sym) : []);
  function closeOne(sym) {
    const p = B.positions.find(x => x.sym === sym);
    if (!p || !D.quotes[sym]) return;
    B.blocked[sym] = p.side || 'long'; exit(p, D.quotes[sym].price, 'Вручную'); note(sym, 'Закрыто вами, ждёт нового сигнала');
  }

  /* Запускает найденную стратегию. Если ИИ уже торгует, он сначала закрывает свои позиции. */
  function use(s) {
    if (state !== 'off') {
      if (!confirm('ИИ закроет открытые позиции и начнёт торговать новой стратегией. Продолжить?')) return;
      stop(); if (state !== 'off') return;
    }
    B.plan = null;
    $('botTf').value = s.tf; $('botStyle').value = s.style; $('botEntry').value = s.entry; $('botDir').value = s.dir; $('botRe').checked = s.risk.reentry; $('botBe').value = String(s.be || 0); $('botMax').value = String(s.risk.max); $('botSize').value = String(s.risk.size);
    Object.assign(B, settings(), { tf: s.tf, running: false, custom: { source: s.source, th: s.th, text: Search.describe(s) } });
    save(); start();
  }

  window.Bot = { use, init, render, onQuote, worth: () => (B ? worth() : 0), positions, history, reset, sync, trades, closeOne, timeframe: () => B.tf, redraw: () => chart && chart.draw() };
})();
