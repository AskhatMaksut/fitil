/* Страница «Торговля на истории»: свечи открываются по одной, сделки делает человек, из них получается стратегия для бота. */
(function () {
  'use strict';
  document.getElementById('noScripts').remove();
  const { store, num, fmtPrice, money, signed, pct, cls, when, klines } = Common, $ = id => document.getElementById(id);
  const TF = { '1m': ['1 минута', 6e4], '5m': ['5 минут', 3e5], '15m': ['15 минут', 9e5], '30m': ['30 минут', 18e5], '1h': ['1 час', 36e5], '4h': ['4 часа', 144e5], '1d': ['1 день', 864e5] };
  const DAY = 864e5, WARM = 500, AHEAD = 1500, FRESH_DAYS = 90, FRESH_BARS = 10000;
  let S = null, R = null, ind = null, own = null, run = 0, timer = null, loading = false, touched = false; // S — Session, R — { sym, tf, start }
  const option = (el, v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; el.append(o); return o; };
  const plural = (n, a, b, c) => { const x = n % 10, y = n % 100; return `${n} ${x === 1 && y !== 11 ? a : x >= 2 && x <= 4 && (y < 10 || y > 20) ? b : c}`; };
  const read = id => { const t = $(id).value.replace(/[\s%]/g, '').replace(',', '.'); return t ? Number(t) : null; };
  const day = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  for (const t in TF) option($('tf'), t, TF[t][0]);
  for (const c of Prompt.COINS) option($('coins'), c, c);

  // ---------- график ----------
  const chart = new Charts.CandleChart($('chart'), {
    fmt: v => fmtPrice(v), time: t => new Date(t).toLocaleString('ru-RU', R && R.tf === '1d' ? { day: '2-digit', month: 'short', year: '2-digit' } : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
    onHover: i => { const c = S && S.k[i]; if (!c || i > S.i) return; const d = c.c / c.o - 1; $('readout').innerHTML = `${when(c.t)} &nbsp; Откр. ${fmtPrice(c.o)} &nbsp; Макс. ${fmtPrice(c.h)} &nbsp; Мин. ${fmtPrice(c.l)} &nbsp; Закр. ${fmtPrice(c.c)} &nbsp; <span class="${cls(d)}">${pct(d)}</span>`; }
  });
  const overlay = t => { $('overlay').hidden = !t; $('overlay').textContent = t || ''; };
  function study() { if (!S) { Mine.compute([], {}); return; } ind = Core.indicators(S.k); own = Mine.compute(S.k, { tf: R.tf, name: R.sym + 'USDT' }); }
  function draw() {
    if (!S) return;
    chart.opts = { ema: $('showEma').checked, bb: $('showBb').checked, sig: false };
    const list = S.trades.slice(-60).map(t => ({ side: t.side, t0: t.t, t1: t.out, entry: t.entry, exit: t.exit, sl: t.sl, tp: t.tp, label: '' })), p = S.pos;
    if (p) list.push({ side: p.side, t0: p.t, t1: null, entry: p.entry, exit: S.price, sl: p.sl, tp: p.tp, label: `${p.side === 'short' ? 'Шорт' : 'Лонг'} ${fmtPrice(p.entry)}, ${pct(Core.worth(p, S.price) / p.cost - 1)}` });
    chart.boxes = $('showBoxes').checked ? list : [];
    // будущее не показываем: свечи, линии и сигналы только до текущей
    chart.set(S.k.slice(0, S.i + 1), ind, [], own && { ...own, marks: own.marks.filter(m => m.i <= S.i) });
  }

  // ---------- начало и ход ----------
  async function begin(sym, tf, from, back) {
    const me = ++run, ms = TF[tf][1], at = back ? back.at : from; pause(); $('beginMsg').textContent = ''; $('beginMsg').className = 'msg'; overlay('Загружаю историю…');
    const bad = t => { overlay(S ? null : t); $('beginMsg').textContent = t; $('beginMsg').className = 'msg err'; };
    try {
      const end = Math.min(Date.now(), at + AHEAD * ms), total = Math.ceil((end - from) / ms) + WARM;
      const k = (await klines(sym, tf, total, () => me === run, end)); if (me !== run || !k) return;
      const done = k.filter(c => c.t + ms <= Date.now()); let i = -1; while (i + 1 < done.length && (back ? done[i + 1].t <= at : done[i + 1].t + ms <= at)) i++;
      if (done.length < 60) { bad(`У ${sym} слишком короткая история.`); return; }
      if (i < 50) { i = 50; if (!back) $('beginMsg').textContent = `Раньше ${when(done[50].t)} истории ${sym} нет, начинаем с этого времени.`; }
      R = { sym, tf, start: back ? back.start : done[i].t };
      S = new Replay.Session({ k: done, i, ...(back ? { cash: back.cash, pos: back.pos, trades: back.trades } : {}) });
      chart.scale = 1; chart.shift = 0; chart.auto = true; $('plan').hidden = true;
      study(); overlay(null); $('msg').textContent = $('beNote').textContent = ''; if (!touched) suggest(); all(); keep();
    } catch (e) { if (me !== run) return; if (e.status === 400) bad(`Binance не знает пары ${sym}/USDT. Проверьте название монеты.`); else { console.warn(e); bad('Не удалось загрузить историю. Проверьте интернет или VPN: в некоторых сетях Binance недоступен.'); } }
  }
  /* Догружает следующие свечи, когда показанные подходят к концу. */
  async function more() {
    if (loading || !S || S.k.length - S.i > 200) return; const ms = TF[R.tf][1], last = S.k[S.k.length - 1].t, me = run;
    if (last + 2 * ms > Date.now()) return; loading = true;
    try { const add = (await klines(R.sym, R.tf, 1000, null, Math.min(Date.now(), last + 1000 * ms))).filter(c => c.t > last && c.t + ms <= Date.now()); if (me === run && add.length) { S.k = S.k.concat(add); study(); all(); } } catch { /* повторим на следующей свече */ } finally { loading = false; }
  }
  /* Стоп и тейк для примера: по средней волатильности этого места. */
  function suggest() { const a = ind.atr[S.i] / S.price * 100; $('unit').value = 'pct'; $('sl').value = num(a * Core.STOP, 2); $('tp').value = num(a * Core.TARGET, 2); }
  function step() {
    if (!S) return; if (S.done) { pause(); more(); $('msg').textContent = 'История закончилась: это последняя закрытая свеча.'; $('msg').className = 'msg'; return; }
    const x = S.step(); if (x) { pause(); closed(x); } else if (S.pos && S.pos.moved && !S.pos.told) { S.pos.told = true; $('beNote').textContent = 'Стоп стоит в безубытке.'; }
    all(); keep(); more();
  }
  const pause = () => { clearInterval(timer); timer = null; $('play').textContent = 'Пуск'; };
  function play() { if (timer) { pause(); return; } if (!S) return; timer = setInterval(step, 1000 / +$('speed').value); $('play').textContent = 'Пауза'; }
  function closed(x) { $('msg').textContent = `${x.why}: сделка закрыта по ${fmtPrice(x.exit)}, результат ${signed(x.pnl)} USDT (${pct(x.rel)}).`; $('msg').className = 'msg'; $('beNote').textContent = ''; }
  const keep = () => store.set('past', { ...R, at: S.k[S.i].t, cash: S.cash, pos: S.pos, trades: S.trades });

  // ---------- сделка ----------
  const err = t => { $('msg').textContent = t || ''; $('msg').className = 'msg' + (t ? ' err' : ''); return !!t; };
  function open(side) {
    const l = Replay.levels(side, S.price, S.price, $('unit').value, $('sl').value, $('tp').value); if (err(l.err)) return;
    const a = read('amount'); if (err(S.open(side, a, { ...l, auto: +$('auto').value }))) return;
    if (+$('auto').value && !S.pos.mv) $('msg').textContent = l.tp ? 'Тейк слишком близко: безубыток сам не сработает.' : 'Без тейка безубыток сам не сработает, ставьте его кнопкой.';
    all(); keep();
  }
  function edit() {
    const p = S.pos, l = Replay.levels(p.side, p.entry, S.price, $('unit').value, $('sl').value, $('tp').value); if (err(l.err)) return;
    S.edit(l); $('beNote').textContent = ''; $('msg').textContent = 'Стоп и тейк изменены.'; all(); keep();
  }
  function toBe() {
    const r = S.breakeven(), p = S.pos; err('');
    $('beNote').textContent = { set: `Стоп стоит в безубытке, ${fmtPrice(p.sl)}: если цена вернётся, сделка закроется в ноль с учётом комиссий.`, wait: p.mv && `Цена ещё не покрыла комиссии. Стоп сам встанет в безубыток, когда она дойдёт до ${fmtPrice(p.mv.at)}.`, off: 'Перенос в безубыток отменён.', have: 'Стоп уже стоит в безубытке или лучше.' }[r];
    if (r === 'set') p.told = true; all(); keep();
  }

  // ---------- отрисовка ----------
  const cells = (tag, list) => { const tr = document.createElement('tr'); for (const [v, c] of list) { const x = document.createElement(tag); if (tag === 'th') x.scope = 'col'; x.textContent = v; if (c) x.className = c; tr.append(x); } return tr; };
  function table(el, head, rows, empty) {
    const h = document.createElement('thead'), b = document.createElement('tbody');
    if (rows.length) { h.append(cells('th', head.map(x => [x]))); b.append(...rows.map(r => cells('td', r))); } else b.append(cells('td', [[empty, 'empty']]));
    el.replaceChildren(h, b);
  }
  let shown = null;
  function all() {
    const on = !!S, p = on && S.pos, st = on ? S.stats() : { n: 0, wins: 0, win: null, pnl: 0, ret: 0 };
    for (const x of ['next', 'play', 'long', 'short']) $(x).disabled = !on;
    $('entry').hidden = $('sides').hidden = $('auto').hidden = $('autoLabel').hidden = !!p; $('live').hidden = $('manage').hidden = !p;
    if (on) { $('pair').textContent = `${R.sym} / USDT, ${TF[R.tf][0]}`; $('price').textContent = fmtPrice(S.price); $('clock').textContent = when(S.k[S.i].t + TF[R.tf][1]); }
    if (p) {
      const v = Core.worth(p, S.price) - p.cost; $('posName').textContent = `${p.side === 'short' ? 'Шорт' : 'Лонг'} на ${money(p.cost)}`;
      $('posPnl').textContent = signed(v); $('posPnl').className = 'figure num ' + cls(v);
      $('posInfo').textContent = `USDT, ${pct(v / p.cost)}. Вход ${fmtPrice(p.entry)}. Стоп ${p.sl ? fmtPrice(p.sl) : 'не задан'}. Тейк ${p.tp ? fmtPrice(p.tp) : 'не задан'}.` + (p.mv ? ` В безубыток при ${fmtPrice(p.mv.at)}.` : '');
      $('toBe').textContent = p.mv && p.byHand ? 'Отменить перенос в безубыток' : 'Стоп в безубыток';
    }
    $('sum').replaceChildren(...[['Winrate', st.win == null ? '—' : num(st.win * 100, 0) + ' %'], ['PnL', pct(st.ret), st.pnl], ['Сделок', String(st.n)], ['Счёт', on ? num(S.equity(), 0) : '10 000']].map(([a, b, v]) => { const d = document.createElement('div'), t = document.createElement('dt'), x = document.createElement('dd'); t.textContent = a; x.textContent = b; if (v != null) x.className = cls(v); d.append(t, x); return d; }));
    $('make').disabled = !st.n;
    const key = on ? R.sym + R.tf + R.start + st.n : ''; if (key !== shown) {
      shown = key; table($('trades'), ['№', 'Сторона', 'Вход', 'Цена входа', 'Выход', 'Цена выхода', 'Почему', 'Результат'], (on ? S.trades : []).map((t, i) => [[i + 1], [t.side === 'short' ? 'Шорт' : 'Лонг'], [when(t.t)], [fmtPrice(t.entry)], [when(t.out)], [fmtPrice(t.exit)], [t.why], [`${pct(t.rel)} (${signed(t.pnl)} USDT)`, cls(t.pnl)]]).reverse(), 'Сделок пока нет.');
    }
    draw();
  }

  // ---------- стратегия ----------
  let rules = [], checked = null;
  function make() {
    pause(); const a = S.k.findIndex(c => c.t >= R.start), list = [...Strategy.READY, ...Mine.list().filter(x => !Strategy.READY.some(r => r.code === x.code)).map(x => ({ ...x, mine: true }))];
    // правила сравниваются только с тем, что вы уже видели
    rules = Strategy.rank(list, S.k.slice(0, S.i + 1), S.trades, a, S.i, { tf: R.tf, name: R.sym + 'USDT' });
    $('rule').replaceChildren(); rules.forEach((r, i) => option($('rule'), i, `${r.mine ? 'Ваш индикатор: ' : ''}${r.name} — совпало входов: ${r.hit} из ${S.trades.length}`)); option($('rule'), 'words', 'Описать условия словами');
    const h = Strategy.habits(S.trades); $('dir').value = h.dir; $('psl').value = h.sl == null ? '' : num(h.sl, h.sl % 1 ? (h.sl < 1 ? 2 : 1) : 0); $('ptp').value = h.tp == null ? '' : num(h.tp, h.tp % 1 ? (h.tp < 1 ? 2 : 1) : 0); $('pbe').checked = h.be; $('psize').value = h.size;
    $('plan').hidden = false; name(); choose(); $('plan').scrollIntoView({ block: 'nearest' });
  }
  const ruleNow = () => ($('rule').value === 'words' ? null : rules[+$('rule').value]);
  function name() { const r = ruleNow(); $('title').value = `${R.sym}: ${r ? r.name : 'моя стратегия'}`.slice(0, 60); }
  function choose() {
    const r = ruleNow(); $('wordsBox').hidden = !!r; stale();
    $('ruleNote').textContent = !r ? 'Напишите, когда покупать и когда продавать: RSI, EMA, MACD, Боллинджер, Supertrend, стохастик, объём, пробой за N свечей и другие.'
      : `Рядом с сигналами этого правила ${plural(r.hit, 'ваш вход', 'ваших входа', 'ваших входов')} из ${S.trades.length}. Всего сигналов за это время: ${r.all}. ` + (r.hit * 2 < S.trades.length ? 'Это слабое сходство: бот будет торговать иначе, чем вы. Можно описать условия словами.' : S.trades.length < 10 ? 'Сделок мало, поэтому сходство может быть случайным.' : 'Обратный сигнал закрывает сделку.');
  }
  const stale = () => { checked = null; $('found').hidden = true; $('planMsg').textContent = ''; $('planMsg').className = 'msg'; };
  async function check(e) {
    e.preventDefault(); stale(); const me = run, bad = t => { $('planMsg').textContent = t; $('planMsg').className = 'msg err'; };
    const sl = read('psl'), tp = read('ptp'), size = read('psize'), dir = $('dir').value, be = $('pbe').checked;
    if (sl != null && !(sl > 0 && sl < 100)) return bad('Стоп: укажите процент больше нуля и меньше 100.');
    if (tp != null && !(tp > 0)) return bad('Тейк: укажите процент больше нуля.');
    if (!(size > 0 && size <= 100)) return bad('На сделку: укажите от 1 до 100 % счёта.');
    if (be && !tp) return bad('Для безубытка нужен тейк: от него считается половина пути.');
    const lvl = v => (v == null ? null : { v, u: 'pct' }), o = { dir, size: size / 100, sl: lvl(sl), tp: lvl(tp), trail: null, be, tf: R.tf, name: R.sym + 'USDT' }, r = ruleNow(), { sym, tf } = R;
    $('check').disabled = true; $('planMsg').textContent = 'Проверяю…';
    try {
      const w = r ? null : Strategy.fromWords($('words').value, { dir, hasStops: !!(sl || tp) }), code = r ? r.code : w.code, src = r ? (r.mine ? r.src : { from: Script.study(Script.compile(r.code), S.k.slice(0, S.i + 1), o).src.from === 'strategy' ? 'strategy' : 'marks' }) : w.src, prog = Script.compile(code);
      const past = S.k.slice(0, S.i + 1), a = past.findIndex(c => c.t >= R.start), same = Script.test(prog, past, { ...o, src, from: a }), ms = TF[tf][1], bars = Math.min(FRESH_BARS, Math.ceil(FRESH_DAYS * DAY / ms));
      const fresh = (await klines(sym, tf, bars + WARM + 1)).filter(c => c.t + ms <= Date.now()); if (me !== run) return;
      const now = Script.test(prog, fresh, { ...o, src, from: Math.max(0, fresh.length - bars) }), days = Math.round(Math.min(bars, fresh.length) * ms / DAY), hand = S.stats(), row = (n, st) => [[n], [String(st.n)], [st.win == null ? '—' : num(st.win * 100, 0) + ' %'], [pct(st.ret), cls(st.ret)]];
      table($('compare'), ['', 'Сделок', 'Winrate', 'PnL'], [row('Вы сами на этой истории', hand), row('Стратегия на той же истории', same.stats), row(`Стратегия за последние ${plural(days, 'день', 'дня', 'дней')}`, now.stats), row(`Просто держать ${sym} эти ${plural(days, 'день', 'дня', 'дней')}`, { n: '—', win: null, ret: now.stats.hold })]);
      const notes = [...(w ? [w.said, ...w.notes.map(n => n[0].toUpperCase() + n.slice(1) + '.')] : []), ...now.warns], st = now.stats;
      notes.push(!st.n ? 'За последнее время сигналов не было: бот может долго ждать сделку.' : st.ret <= 0 ? 'На свежих данных стратегия теряла деньги. Попробуйте другое правило или другие стоп и тейк.' : st.n < 30 ? 'Сделок мало, поэтому результат может быть случайным.' : 'Прошлый плюс не обещает будущего: сначала посмотрите, как бот торгует на демо-счёте.');
      $('verdict').textContent = notes.join(' ');
      const f = v => num(v, v % 1 ? (v * 10 % 1 ? 2 : 1) : 0);
      checked = { sym, tf, tfName: TF[tf][0], code, dir, size: o.size, sl: o.sl, tp: o.tp, trail: null, be, src, text: `${r ? r.name : w.said.replace(/\.$/, '')}. ${{ both: 'Лонг и шорт', long: 'Только лонг', short: 'Только шорт' }[dir]}${sl ? `, стоп ${f(sl)} %` : ''}${tp ? `, тейк ${f(tp)} %` : ''}${be ? ', безубыток' : ''}.`, test: { n: st.n, win: st.win, ret: st.ret, hold: st.hold } };
      $('planMsg').textContent = ''; $('found').hidden = false;
    } catch (x) { if (me !== run) return; if (x instanceof Script.ScriptError) bad(x.message); else { console.warn(x); bad('Не удалось проверить стратегию. Проверьте интернет и попробуйте ещё раз.'); } }
    finally { $('check').disabled = false; }
  }
  function saveStrategy() {
    if (!checked) return null; const list = store.get('strategies', []), s = { id: 's' + Date.now().toString(36), title: $('title').value.trim() || `${R.sym}: моя стратегия`, ...checked };
    store.set('strategies', (Array.isArray(list) ? list : []).concat(s)); if (!store.get('strategies', []).some(x => x.id === s.id)) { $('planMsg').textContent = 'Браузер запретил сохранение данных, поэтому стратегия не сохранена.'; $('planMsg').className = 'msg err'; return null; }
    return s;
  }
  $('keep').onclick = () => { const s = saveStrategy(); if (s) { stale(); $('planMsg').textContent = `Стратегия «${s.title}» сохранена. Она появилась в списке у бота на странице торговли.`; } };
  $('give').onclick = () => { const s = saveStrategy(); if (!s) return; try { sessionStorage.setItem('fitil.plan', JSON.stringify(s)); } catch { /* выберут в списке */ } location.href = 'index.html#botTitle'; };

  // ---------- события и запуск ----------
  $('begin').onsubmit = e => {
    e.preventDefault(); const sym = $('sym').value.trim().toUpperCase().replace(/[\/\s-]?USDT$/, '').replace(/[^A-Z0-9]/g, ''), tf = $('tf').value, from = new Date($('from').value + 'T00:00').getTime();
    const no = t => { $('beginMsg').textContent = t; $('beginMsg').className = 'msg err'; };
    if (!sym) return no('Укажите монету, например BTC.'); if (!Number.isFinite(from)) return no('Укажите дату.'); if (from > Date.now() - 20 * TF[tf][1]) return no('Выберите дату в прошлом.');
    if (S && (S.trades.length || S.pos) && !confirm('Начать новую тренировку? Сделки этой удалятся.')) return;
    $('sym').value = sym; touched = false; begin(sym, tf, from);
  };
  $('random').onclick = () => { const ms = TF[$('tf').value][1], far = Math.max(2 * 365 * DAY, 1000 * ms), near = Math.max(7 * DAY, 300 * ms); $('from').value = day(Date.now() - near - Math.random() * (far - near)); $('begin').requestSubmit(); };
  $('next').onclick = () => { pause(); step(); }; $('play').onclick = play; $('speed').onchange = () => { if (timer) { pause(); play(); } };
  $('long').onclick = () => open('long'); $('short').onclick = () => open('short'); $('close').onclick = () => { closed(S.close()); all(); keep(); };
  $('toBe').onclick = toBe; $('edit').onclick = edit; $('order').onsubmit = e => { e.preventDefault(); if (S && S.pos) edit(); };
  $('sl').oninput = $('tp').oninput = () => { touched = true; };
  let unit = 'pct';
  $('unit').onchange = () => { // значения переводим в новые единицы, чтобы уровни остались на месте
    const to = $('unit').value, base = S ? (S.pos ? S.pos.entry : S.price) : 0, d = S && S.pos && S.pos.side === 'short' ? -1 : 1, sl = read('sl'), tp = read('tp');
    if (base && to !== unit) { if (to === 'price') { if (sl) $('sl').value = fmtPrice(base * (1 - d * sl / 100)); if (tp) $('tp').value = fmtPrice(base * (1 + d * tp / 100)); } else { if (sl) $('sl').value = num(Math.abs(sl / base - 1) * 100, 2); if (tp) $('tp').value = num(Math.abs(tp / base - 1) * 100, 2); } }
    unit = to;
  };
  $('quick').onclick = e => { const p = e.target.dataset.p; if (p) $('amount').value = num(Math.floor((S ? S.cash : Replay.START) * p) / 100, 2); };
  for (const x of ['showEma', 'showBb', 'showBoxes']) $(x).onchange = draw; $('toEnd').onclick = () => chart.reset();
  $('make').onclick = make; $('plan').onsubmit = check; $('rule').onchange = () => { name(); choose(); };
  for (const x of ['words', 'dir', 'psl', 'ptp', 'psize', 'pbe']) $(x).addEventListener('input', stale);
  Mine.mount('mine', () => { study(); draw(); });
  const setTheme = t => { document.documentElement.dataset.theme = t; $('theme').textContent = t === 'dark' ? 'Светлая тема' : 'Тёмная тема'; chart.draw(); };
  setTheme(store.get('theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  $('theme').onclick = () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; store.set('theme', t); setTheme(t); };
  const old = store.get('past', null); $('from').max = day(Date.now()); $('sym').value = old ? old.sym : 'BTC'; $('tf').value = old && TF[old.tf] ? old.tf : '1h'; $('from').value = day(old ? old.start + (TF[old.tf] ? TF[old.tf][1] : 0) : Date.now() - 60 * DAY); all();
  if (old && TF[old.tf] && Number.isFinite(old.at)) begin(old.sym, old.tf, old.start, old);
})();
