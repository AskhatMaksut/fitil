/* Страница «Тестер стратегий»: запрос → скрипт → проверка на истории → показ. */
(function () {
  'use strict';
  document.getElementById('noScripts').remove();
  const { store, num, fmtPrice, signed, pct, cls, when, klines } = Common, $ = id => document.getElementById(id);
  const TF = { '1m': ['1 минута', 6e4], '5m': ['5 минут', 3e5], '15m': ['15 минут', 9e5], '30m': ['30 минут', 18e5], '1h': ['1 час', 36e5], '4h': ['4 часа', 144e5], '1d': ['1 день', 864e5] };
  const DAY = 864e5, SPANS = { 7: '1 неделя', 30: '1 месяц', 90: '3 месяца', 180: '6 месяцев', 365: '1 год', 730: '2 года', 1825: '5 лет' };
  const MAX = 20000, WARM = 300;
  const EXAMPLES = ['Покупай, когда RSI ниже 30, продавай, когда выше 70. Стоп 3 %', 'EMA 9 пересекает EMA 21 вверх, лонг и шорт, ETH, 4 часа, за год', 'Пробой максимума 20 свечей, стоп 1,5 ATR, тейк 3 ATR, безубыток', 'Supertrend на SOL, 1 час, за 6 месяцев', 'Отскок от нижней полосы Боллинджера, цена выше EMA 200, продавай на верхней'];
  let rules = null, title = '', res = null, busy = false, shown = [];
  const days = d => { const r10 = d % 10, r100 = d % 100; return `${d} ${r10 === 1 && r100 !== 11 ? 'день' : r10 >= 2 && r10 <= 4 && (r100 < 10 || r100 > 20) ? 'дня' : 'дней'}`; };
  const plural = (n, a, b, c) => { const x = n % 10, y = n % 100; return `${num(n, 0)} ${x === 1 && y !== 11 ? a : x >= 2 && x <= 4 && (y < 10 || y > 20) ? b : c}`; };

  // ---------- настройки ----------
  const option = (el, v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; el.append(o); };
  for (const t in TF) option($('tf'), t, TF[t][0]);
  for (const d in SPANS) option($('span'), d, SPANS[d]);
  for (const c of Prompt.COINS) option($('coins'), c, c);
  const setSpan = ms => { const d = Math.max(1, Math.round(ms / DAY)), near = Object.keys(SPANS).find(x => Math.abs(x - d) <= x * 0.02); const v = near || String(d); if (![...$('span').options].some(o => o.value === v)) option($('span'), v, days(d)); $('span').value = v; };
  const lvlText = x => (x ? `${num(x.v, x.v % 1 ? (x.v * 10 % 1 ? 2 : 1) : 0)} ${x.u === 'atr' ? 'ATR' : '%'}` : '');
  function readLvl(id, name) {
    const t = $(id).value.trim().toLowerCase().replace(',', '.'); if (!t || t === 'нет' || t === '0') return null;
    const m = /^(\d+(?:\.\d+)?)\s*(%|atr|атр)?$/.exec(t); if (!m || !(+m[1] > 0) || (!/a|а/.test(m[2] || '') && id !== 'tp' && +m[1] >= 100)) throw new Script.ScriptError(`${name}: напишите, например, «2 %» или «1,5 ATR».`);
    return { v: +m[1], u: /a|а/.test(m[2] || '') ? 'atr' : 'pct' };
  }
  function readForm() {
    const size = +$('size').value.replace(',', '.').replace(/[%\s]/g, ''), sym = $('sym').value.trim().toUpperCase().replace(/[\/\s-]?USDT$/, '').replace(/[^A-Z0-9]/g, '');
    if (!sym) throw new Script.ScriptError('Укажите монету, например BTC.');
    if (!(size > 0 && size <= 100)) throw new Script.ScriptError('На сделку: укажите от 1 до 100 % счёта.');
    const o = { sym, tf: $('tf').value, span: +$('span').value, dir: $('dir').value, size: size / 100, sl: readLvl('sl', 'Стоп'), tp: readLvl('tp', 'Тейк'), trail: readLvl('trail', 'Трейлинг'), be: $('be').checked };
    $('sym').value = sym; return o;
  }
  function fill(o) {
    if (o.sym) $('sym').value = o.sym; if (o.tf) $('tf').value = o.tf; if (o.dir) $('dir').value = o.dir; if (o.size) $('size').value = num(o.size * 100, o.size * 100 % 1 ? 1 : 0);
    for (const x of ['sl', 'tp', 'trail']) if (o[x] !== undefined) $(x).value = lvlText(o[x]); if (o.be !== undefined) $('be').checked = o.be;
    if (o.span) setSpan(o.span * DAY);
  }
  const save = () => { try { store.set('tester', { form: readForm(), code: $('code').value, rules, title }); } catch { /* в поле ошибка, сохраним позже */ } };

  // ---------- переписка ----------
  function say(who, lines, kind = '') {
    const d = document.createElement('div'); d.className = `say ${who} ${kind}`;
    for (const l of [].concat(lines)) { const p = document.createElement('p'); p.textContent = l; d.append(p); }
    $('log').append(d); while ($('log').children.length > 60) $('log').firstChild.remove(); $('log').scrollTop = $('log').scrollHeight; return d;
  }
  for (const t of EXAMPLES) { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.onclick = () => { if (!busy) ask(t); }; $('chips').append(b); }

  /* Скрипт из правил с учётом направления и стопов из полей. */
  function build(f) { const c = Prompt.complete(rules, { dir: f.dir, hasStops: !!(f.sl || f.tp || f.trail) }); $('code').value = Prompt.script(c.rules, title); return c; }

  async function ask(text) {
    text = text.trim(); if (!text || busy) return;
    const { words, code } = Prompt.splitCode(text); say('me', code ? [words, `Скрипт, ${plural(code.trim().split('\n').length, 'строка', 'строки', 'строк')}`].filter(Boolean) : text); $('text').value = '';
    if (ai.key) { // готовый рабочий скрипт без пояснений модель не читает: платить не за что
      let ready = false; if (code && !words) try { Script.compile(code); ready = true; } catch { /* перепишет модель */ }
      if (!ready) { await askAi(words, code); return; }
    }
    const q = Prompt.read(words), s = q.set, note = [];
    let form; try { form = readForm(); } catch (e) { form = null; }
    if (code) {
      rules = null; title = ''; fill({ sl: null, tp: null, trail: null, be: false, dir: 'both', ...pickSet(s, form) }); $('code').value = code;
      if (q.rules) note.push('Условия взяты из скрипта, описание словами использовано только для настроек.');
    } else if (q.rules) {
      const more = /^\s*(?:и\s+|ещ[её]\s+|теперь\s+)?(?:добав|плюс|фильтр)/i.test(words) && rules && rules.buy && q.rules.buy && !q.rules.sell && !q.rules.short;
      if (more) { rules = { ...rules, buy: [...rules.buy.map(c => ({ ...c })), ...q.rules.buy.map(c => ({ ...c, or: false }))] }; if (rules.buy.some(c => c.or)) note.push('В условии есть «или»: новый фильтр действует только на его последнюю часть. Проверьте скрипт ниже.'); delete rules.short; fill(pickSet(s, form)); }
      else {
        rules = q.rules; title = words.replace(/\s+/g, ' ').replace(/^(.{70}\S*).*$/, '$1…');
        const dir = s.dir || (rules.short ? (rules.buy ? 'both' : 'short') : 'long');
        fill({ sl: null, tp: null, trail: null, be: false, ...pickSet(s, form), dir });
        if (s.added) note.push('Вы назвали только продажу, вход взят обратный.');
      }
    } else if (Object.keys(s).length && $('code').value.trim()) { fill(pickSet(s, form)); if (s.dir && !rules) note.push('Скрипт ваш, поэтому направление только отсекает лишние сделки, новых условий не добавляет.'); }
    else { say('it', [Object.keys(s).length ? 'Настройки понял, но условия входа не нашёл.' : 'Не понял, когда входить в сделку.', 'Назовите индикатор и условие, например: «покупай, когда RSI ниже 30, продавай, когда выше 70, стоп 3 %». Или вставьте скрипт индикатора.'], 'err'); if (Object.keys(s).length) fill(pickSet(s, form)); return; }
    if (s.rr && !s.sl) { const sl = form && form.sl; if (sl) fill({ tp: { v: +(sl.v * s.rr).toFixed(4), u: sl.u } }); else note.push(`Соотношение 1 к ${num(s.rr, s.rr % 1 ? 1 : 0)} не применено: сначала задайте стоп.`); }
    await check(note, true);
  }
  function pickSet(s, form) {
    const o = {}; for (const x of ['sym', 'tf', 'dir', 'size', 'sl', 'tp', 'trail', 'be']) if (s[x] !== undefined) o[x] = s[x];
    const tf = s.tf || (form && form.tf) || '1h', ms = TF[tf][1];
    if (s.tp === null && !s.be) o.be = false; // без тейка безубытку не от чего считать путь
    if (s.span) o.span = s.span / DAY; else if (s.bars) o.span = Math.max(1, s.bars * ms / DAY);
    else if (s.tf && form && s.tf !== form.tf) { const bars = form.span * DAY / ms; if (bars < 700) o.span = tf === '1d' ? 730 : 180; else if (bars > MAX) o.span = tf === '1m' ? 7 : 30; } // период под новый таймфрейм
    return o;
  }

  // ---------- проверка ----------
  const cache = new Map();
  async function history(sym, tf, need, onPart) {
    const key = sym + tf, c = cache.get(key); if (c && c.need >= need && Date.now() - c.at < 3e5) return c.k.slice(-need);
    const k = await klines(sym, tf, need + 1, onPart); const done = k.filter(x => x.t + TF[tf][1] <= Date.now()); if (cache.size > 6) cache.clear(); cache.set(key, { k: done, need, at: Date.now() }); return done.slice(-need);
  }
  async function check(note = [], fromAsk = false, quiet = false) {
    if (busy) return null; let f; $('setMsg').textContent = ''; $('setMsg').className = 'msg';
    const bad = t => { say('it', t, 'err'); if (!fromAsk) { $('setMsg').textContent = [].concat(t)[0]; $('setMsg').className = 'msg err'; } };
    try { f = readForm(); } catch (e) { bad(e.message); return null; }
    let broken = null, why = null; busy = true; $('go').disabled = $('rerun').disabled = true; player.clear(); overlay('Готовлю проверку…'); const line = say('it', 'Готовлю проверку…', 'wait').firstChild;
    try {
      const understood = []; if (rules) { const c = build(f); understood.push(...Prompt.describe(c.rules)); why = {}; for (const a of ['buy', 'sell', 'short', 'cover']) if (c.rules[a]) why[a] = Prompt.phrase(c.rules[a]); note = [...note, ...c.notes.map(n => n[0].toUpperCase() + n.slice(1) + '.')]; }
      const prog = Script.compile($('code').value); save();
      const ms = TF[f.tf][1], want = Math.ceil(f.span * DAY / ms), bars = Math.min(MAX, want), need = bars + WARM;
      const k = await history(f.sym, f.tf, need, n => { overlay(line.textContent = `Загружаю историю: ${num(Math.min(n, need), 0)} из ${num(need, 0)} свечей`); });
      if (k.length < 50) throw new Script.ScriptError(`У ${f.sym} слишком короткая история: ${k.length} свечей.`);
      const from = Math.max(0, k.length - bars); overlay(line.textContent = 'Считаю сделки…'); await new Promise(r => setTimeout(r, 30));
      const r = Script.test(prog, k, { ...f, from, name: f.sym + 'USDT', tf: f.tf });
      if (want > MAX) note.push(`Для этого таймфрейма период слишком длинный: проверены последние ${num(MAX, 0)} свечей.`);
      const got = Math.round((k.length - from) * ms / DAY), period = want > MAX || k.length - from < want * 0.97 ? days(Math.max(1, got)) : $('span').selectedOptions[0].textContent;
      if (want <= MAX && k.length - from < want * 0.97) note.push(`На бирже есть только ${days(got)} истории.`);
      const over = r.plots.filter(p => p.price).slice(0, 4), low = r.plots.filter(p => !p.price), size = p => { let m = 0; for (const v of p.v) if (v === v) m = Math.max(m, Math.abs(v)); return m; }, s0 = low[0] && size(low[0]);
      res = { ...r, why, k, from, over, pane: low.filter(p => size(p) < s0 * 8 && size(p) > s0 / 8).slice(0, 3), lines: low.length ? r.lines.slice(0, 4) : [], start: Script.START, sym: f.sym, tf: f.tf, tfName: TF[f.tf][0], period };
      const st = r.stats, out = [];
      if (understood.length) out.push('Понял так. ' + understood.join('. ') + '.'); else if (!quiet) out.push(r.from === 'strategy' ? 'Скрипт сам открывает и закрывает сделки.' : r.text[0].toUpperCase() + r.text.slice(1) + '.');
      out.push(`${f.sym}, ${TF[f.tf][0]}, ${period}, ${{ both: 'лонг и шорт', long: 'только лонг', short: 'только шорт' }[f.dir]}, ${num(f.size * 100, 0)} % счёта на сделку${f.sl ? ', стоп ' + lvlText(f.sl) : ''}${f.tp ? ', тейк ' + lvlText(f.tp) : ''}${f.trail ? ', трейлинг ' + lvlText(f.trail) : ''}${f.be ? ', безубыток' : ''}.`, ...note, ...r.warns);
      if (f.be && !f.tp) out.push('Безубыток не сработает: для него нужен тейк.');
      out.push(r.trades.length ? `Итог ${pct(st.ret)}: ${plural(st.n, 'сделка', 'сделки', 'сделок')}${st.n ? `, в плюс ${st.wins}` : ''}. Просто держать ${f.sym} дало бы ${pct(st.hold)}.` : 'Сделок не было: условия входа ни разу не выполнились. Смягчите их или возьмите период длиннее.');
      line.parentNode.remove(); say('it', out); render();
      if (r.trades.length) {
        overlay(null); $('which').value = 'all'; load();
        if (fromAsk && window.innerWidth < 900) $('player').scrollIntoView({ block: 'start' });
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) player.play();
      } else overlay('Сделок не было');
    } catch (e) {
      line.parentNode.remove(); overlay('Проверка не получилась, причина написана в переписке'); $('result').hidden = true; res = null; state();
      if (e instanceof Script.ScriptError && quiet) broken = e.message; else if (e instanceof Script.ScriptError) bad(e.message); else if (e.status === 400) bad(`Binance не знает пары ${f.sym}/USDT. Проверьте название монеты.`);
      else if (e.status || e.name === 'TypeError' || e.name === 'TimeoutError' || e.name === 'AbortError') { console.warn(e); bad('Не удалось загрузить историю. Проверьте интернет или VPN: в некоторых сетях Binance недоступен.'); }
      else { console.error(e); bad('Проверка сломалась: ' + e.message); }
    } finally { busy = false; $('go').disabled = $('rerun').disabled = false; }
    return broken;
  }
  function overlay(t) { $('overlay').hidden = !t; if (t) $('overlay').textContent = t; }

  // ---------- плеер ----------
  const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const voice = new Story.Voice(() => voices(), () => { $('voiceNote').textContent = 'Голос в этом браузере не запустился, поэтому пояснения идут текстом.'; });
  const story = new Story.Narrator({ voice, onText: t => { $('sub').textContent = t; } });
  const player = new Replay.Player($('film'), { story,
    onTick(T, total) { if (!$('seek').matches(':active')) $('seek').value = total ? Math.round(T / total * 1000) : 0; const v = player.speed; const at = story.on && player.painter.at(T).s; $('clock').textContent = at ? (at.tr ? `Сделка ${player.painter.no(at.tr)}` : 'Итог') : `${mmss(T / v)} / ${mmss(total / v)}`; $('seek').setAttribute('aria-valuetext', $('clock').textContent); },
    onState: () => state()
  });
  function state() {
    const on = !!(res && res.trades.length && player.painter), rec = !!player.rec;
    for (const x of ['prev', 'next', 'seek', 'play', 'speed', 'which', 'talk', 'voice']) $(x).disabled = !on || rec; $('save').disabled = !on;
    $('play').textContent = player.playing && !rec ? 'Пауза' : 'Смотреть'; $('save').textContent = rec ? 'Остановить запись' : 'Сохранить видео';
  }
  function load() {
    const t = res.trades, w = $('which').value, rank = [...t].filter(x => x.out != null).sort((a, b) => b.pnl - a.pnl);
    shown = w === 'last' ? t.slice(-10) : w === 'edge' ? t.filter(x => rank.slice(0, 5).includes(x) || rank.slice(-5).includes(x)) : t;
    player.load(res, shown); strip(); state();
  }
  function strip() {
    const cv = $('strip'), r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1; cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d); if (!player.painter || !r.width) return;
    const g = cv.getContext('2d'), C = Charts.palette(), px = 8, w = cv.width - 2 * px * d; g.fillStyle = C.line; g.fillRect(px * d, cv.height / 2 - d / 2, w, d);
    for (const s of player.painter.segs) if (s.kind === 'run') { g.fillStyle = s.tr.pnl > 0 ? C.up : C.down; const x = s.t0 / player.total * w + px * d; g.fillRect(x, s.tr.pnl > 0 ? 0 : cv.height / 2, Math.max(1.5 * d, s.dur / player.total * w - d), cv.height / 2); }
  }
  new ResizeObserver(strip).observe($('strip'));
  $('play').onclick = () => (player.playing ? player.pause() : player.play());
  $('prev').onclick = () => player.jump(-1); $('next').onclick = () => player.jump(1);
  $('seek').oninput = e => player.seek(e.target.value / 1000 * player.total);
  $('speed').onchange = e => { player.speed = story.speed = +e.target.value; story.plan(player.T); player.draw(); };
  function voices() {
    const pick = $('voice'), many = story.mode === 'voice' && voice.list.length > 1; $('voiceBox').hidden = !many; pick.replaceChildren(); for (const v of voice.list) option(pick, v.name, v.name.replace(/^Microsoft |Google /g, '').replace(/ - Russian.*| \(?Russian.*/i, '')); if (voice.ready) pick.value = voice.voice.name;
    $('sub').hidden = story.mode === 'off'; $('voiceNote').textContent = story.mode === 'voice' && !voice.ready ? 'В этом браузере нет русского голоса, поэтому пояснения идут текстом. Голос есть в Chrome, Edge и Safari, если в системе установлен русский язык.' : '';
  }
  const saved = store.get('voice', {}); if (['voice', 'text', 'off'].includes(saved.mode)) story.mode = saved.mode; voice.name = String(saved.name || ''); $('talk').value = story.mode; voices();
  $('talk').onchange = e => { story.mode = e.target.value; voice.wake(); store.set('voice', { mode: story.mode, name: voice.name }); story.plan(player.T); voices(); if (player.painter) player.draw(); };
  $('voice').onchange = e => { voice.name = e.target.value; store.set('voice', { mode: story.mode, name: voice.name }); story.plan(player.T); };
  for (const x of ['pointerup', 'keydown']) document.addEventListener(x, () => { if (story.mode === 'voice') voice.wake(); }, { once: true });
  $('which').onchange = () => { load(); player.play(); };
  $('film').onclick = () => { if (!player.rec && res) (player.playing ? player.pause() : player.play()); };
  if (!$('player').requestFullscreen) $('full').hidden = true;
  $('full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('player').requestFullscreen());
  document.addEventListener('fullscreenchange', () => { $('full').textContent = document.fullscreenElement ? 'Выйти из полного экрана' : 'На весь экран'; });
  $('save').onclick = () => {
    if (player.rec) { player.stopRecord(true); return; }
    const name = `fitil-${res.sym}-${res.tf}`;
    const ok = player.record((blob, ext, failed) => {
      state(); if (!blob) { $('saveNote').textContent = failed ? 'Браузер прервал запись видео.' : 'Запись остановлена, файл не сохранён.'; return; }
      const a = document.createElement('a'), url = URL.createObjectURL(blob); a.href = url; a.download = `${name}.${ext}`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 6e4);
      $('saveNote').textContent = `Видео сохранено: ${name}.${ext}, ${num(blob.size / 1048576, 1)} МБ.`;
    });
    $('saveNote').textContent = ok ? `Идёт запись, она займёт ${mmss(story.on ? story.length() : player.total / player.speed)}. Не закрывайте вкладку.${story.on ? ' Голос браузер в файл не отдаёт, поэтому пояснения будут текстом внизу видео.' : ''} Чтобы записать быстрее, остановите и выберите скорость выше или меньше сделок.` : 'Этот браузер не умеет записывать видео. Откройте страницу в Chrome, Edge или свежем Safari.';
  };

  // ---------- итоги ----------
  const eqChart = new Charts.LineChart($('equity'), { fmt: v => num(v, 0) });
  function render() {
    const { stats: s, trades, k, eq, from } = res; $('result').hidden = !trades.length; if (!trades.length) { state(); return; }
    $('stats').replaceChildren(...[['Итог', pct(s.ret), s.ret], ['Сделок', num(s.n, 0)], ['В плюс', s.win == null ? '—' : num(s.win * 100, 0) + ' %'], ['Средняя сделка', s.avg == null ? '—' : pct(s.avg), s.avg], ['Просадка', num(s.dd * 100, 1) + ' %'], ['Прибыль к убыткам', s.pf == null ? '—' : num(s.pf, 2)], ['Просто держать', pct(s.hold), s.hold]].map(([a, b, v]) => { const d = document.createElement('div'), t = document.createElement('dt'), x = document.createElement('dd'); t.textContent = a; x.textContent = b; if (v != null) x.className = cls(v); d.append(t, x); return d; }));
    $('caution').textContent = s.n < 30 ? `Сделок мало (${s.n}), поэтому результат может быть случайным. Проверьте период длиннее или другую монету.` : 'Проверьте ту же стратегию на другой монете и другом периоде: если плюс исчезает, это было совпадение.';
    const st = Math.max(1, Math.ceil((k.length - from) / 600)), ix = []; for (let i = from; i < k.length; i += st) ix.push(i); if (ix[ix.length - 1] !== k.length - 1) ix.push(k.length - 1);
    eqChart.set([{ name: 'Стратегия', color: 'a', v: ix.map(i => eq[i]) }, { name: 'Держать', color: 'b', v: ix.map(i => Script.START * k[i].c / k[from].o * (1 - Core.FEE)) }], i => when(k[ix[i]].t));
    const head = ['№', 'Сторона', 'Вход', 'Цена входа', 'Выход', 'Цена выхода', 'Почему', 'Результат'], tb = document.createElement('tbody'), th = document.createElement('thead'), hr = document.createElement('tr');
    for (const h of head) { const c = document.createElement('th'); c.scope = 'col'; c.textContent = h; hr.append(c); } th.append(hr);
    trades.slice(0, 2000).forEach((t, i) => {
      const r = document.createElement('tr'), b = document.createElement('button'); b.type = 'button'; b.className = 'link-btn'; b.textContent = i + 1; b.title = 'Показать эту сделку';
      b.onclick = () => { if (player.rec) return; if (!player.show(t)) { $('which').value = 'all'; load(); player.show(t); } $('player').scrollIntoView({ block: 'start' }); player.play(); };
      [b, t.side === 'short' ? 'Шорт' : 'Лонг', when(t.tIn), fmtPrice(t.entry), t.tOut ? when(t.tOut) : '—', fmtPrice(t.exit), t.why, `${pct(t.pnl)} (${signed(t.got)} USDT)`].forEach((v, j) => { const c = document.createElement('td'); c.append(v); if (j === 7) c.className = cls(t.pnl); r.append(c); }); tb.append(r);
    });
    $('trades').replaceChildren(th, tb); state();
  }

  // ---------- языковая модель ----------
  const session = { get() { try { return JSON.parse(sessionStorage.getItem('fitil.ai')); } catch { return null; } }, set(v) { try { if (v) sessionStorage.setItem('fitil.ai', JSON.stringify(v)); else sessionStorage.removeItem('fitil.ai'); } catch { /* приватный режим */ } } };
  const forget = () => { try { localStorage.removeItem('fitil.ai'); } catch { /* приватный режим */ } session.set(null); };
  const ai = { key: '', model: 'claude-opus-5-6', spent: 0, stop: null, chat: [] };
  const usd = v => (v < 0.01 ? 'меньше 0,01 $' : num(v, 2) + ' $');
  function aiState() {
    $('aiName').textContent = ai.key ? `Claude ${AI.MODELS[ai.model][0].split(',')[0]}` : 'простой разбор'; $('aiOff').hidden = !ai.key; $('aiKey').value = ''; $('aiKey').placeholder = ai.key ? 'ключ сохранён' : 'sk-ant-…';
    $('aiModel').value = ai.model; $('textLabel').textContent = ai.key ? 'Опишите стратегию, вставьте скрипт или спросите о результате' : 'Опишите стратегию или вставьте скрипт индикатора (Pine Script)';
  }
  for (const m in AI.MODELS) option($('aiModel'), m, AI.MODELS[m][0]);
  const aiMsg = (t, err) => { $('aiMsg').textContent = t; $('aiMsg').className = 'msg' + (err ? ' err' : ''); };
  $('aiForm').onsubmit = async e => {
    e.preventDefault(); const key = $('aiKey').value.trim() || ai.key, model = $('aiModel').value;
    if (!key) { aiMsg('Вставьте ключ.', true); return; }
    if (!/^sk-ant-[\w-]{20,}$/.test(key) || key.startsWith('sk-ant-admin')) { aiMsg('Нужен обычный ключ Claude API, он начинается с sk-ant-. Ключ администратора не подойдёт.', true); return; }
    $('aiSave').disabled = true; aiMsg('Проверяю ключ, это бесплатно…');
    try {
      await AI.verify(key, model); ai.key = key; ai.model = model; forget(); const v = { key, model }; if ($('aiKeep').checked) store.set('ai', v); else session.set(v);
      aiState(); aiMsg('Готово: запросы теперь читает Claude.');
    } catch (x) { aiMsg(x.message, true); } finally { $('aiSave').disabled = false; }
  };
  $('aiOff').onclick = () => { if (ai.stop) ai.stop.abort(); forget(); ai.key = ''; ai.chat = []; $('aiKeep').checked = false; aiState(); aiMsg('Ключ удалён из браузера. Работает простой разбор.'); };
  $('aiStop').onclick = () => { if (ai.stop) ai.stop.abort(); };

  async function askAi(words, code) {
    if (busy) return; busy = true; $('go').disabled = $('rerun').disabled = true; $('aiStop').hidden = false; ai.stop = new AbortController();
    const signal = AbortSignal.any ? AbortSignal.any([ai.stop.signal, AbortSignal.timeout(3e5)]) : ai.stop.signal, before = { script: $('code').value, rules, title }, t0 = Date.now(), chat = ai.chat.slice(); let line = null, paid = 0, fix = null, tick = null;
    const idle = () => { clearInterval(tick); if (line) line.remove(); line = null; busy = false; $('go').disabled = $('rerun').disabled = false; };
    let form = {}; try { const f = readForm(); form = { coin: f.sym, timeframe: f.tf, days: f.span, direction: f.dir, size_percent: f.size * 100, stop: lvlText(f.sl) || 'none', take: lvlText(f.tp) || 'none', trailing: lvlText(f.trail) || 'none', breakeven: f.be }; } catch { /* в поле ошибка: модель задаст значение сама */ }
    const result = AI.summary(res), back = () => { $('code').value = before.script; rules = before.rules; title = before.title; };
    try {
      for (let n = 1; n <= 3; n++) {
        busy = true; $('go').disabled = $('rerun').disabled = true; line = say('it', n > 1 ? 'Скрипт не запустился, модель исправляет…' : 'Claude думает…', 'wait'); const text = line.firstChild, base = text.textContent;
        tick = setInterval(() => { text.textContent = `${base} ${Math.round((Date.now() - t0) / 1000)} с`; }, 1000);
        let a; try { a = await AI.ask({ key: ai.key, model: ai.model, words: Script.words(), signal, context: { words, code, chat, script: before.script, form, result, fix } }); } finally { idle(); }
        paid += a.cost;
        if (a.action === 'answer') { say('it', a.reply || 'Модель не дала ответа. Спросите иначе.'); talk(words, code, a.reply); break; }
        const { form: next, bad } = AI.toForm(a.settings), script = a.script || (fix ? fix.script : before.script);
        if (!script.trim()) { say('it', [a.reply, 'Проверять пока нечего: опишите, когда входить в сделку.']); talk(words, code, a.reply); break; }
        let err = null; try { Script.compile(script); } catch (x) { if (!(x instanceof Script.ScriptError)) throw x; err = x.message; }
        if (!err) {
          if (a.script) { rules = null; title = ''; $('code').value = script; }
          fill(next); if (bad.length) say('it', `Модель предложила неверные настройки (${bad.join(', ')}), они не изменены.`, 'err');
          const card = say('it', a.reply); err = await check([], true, true); if (err) card.remove();
        }
        if (!err) { talk(words, code, a.reply); break; }
        fix = { script, error: err };
        if (n === 3 || signal.aborted) { if (a.script) back(); say('it', ['Модель не смогла написать рабочий скрипт. Последняя ошибка: ' + err, 'Прежний скрипт оставлен. Попробуйте описать стратегию проще.'], 'err'); break; }
      }
    } catch (x) {
      idle(); if (fix) back(); paid += x.cost || 0; if (!(x instanceof AI.AiError)) console.error(x); say('it', x instanceof AI.AiError ? x.message : 'Запрос к модели сломался: ' + x.message, x.kind === 'stop' ? '' : 'err');
      if (x.kind === 'key') { $('aiBox').open = true; aiMsg(x.message, true); }
    } finally { idle(); ai.stop = null; $('aiStop').hidden = true; ai.spent += paid; if (ai.spent) $('aiCost').textContent = `Запрос: примерно ${usd(paid)}. С открытия страницы: ${usd(ai.spent)}.`; save(); }
  }
  const talk = (words, code, reply) => { ai.chat.push({ who: 'user', text: words + (code ? ' [pasted a script]' : '') }, { who: 'assistant', text: reply }); ai.chat = ai.chat.slice(-8); };

  // ---------- события и запуск ----------
  $('ask').onsubmit = e => { e.preventDefault(); ask($('text').value); };
  $('text').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches && !$('text').value.includes('\n')) { e.preventDefault(); $('ask').requestSubmit(); } };
  $('code').oninput = () => { rules = null; };
  $('set').onsubmit = e => { e.preventDefault(); if (!$('code').value.trim()) { $('setMsg').textContent = 'Сначала опишите стратегию или вставьте скрипт.'; $('setMsg').className = 'msg err'; return; } check([]).then(() => { if (res) $('player').scrollIntoView({ block: 'start' }); }); };
  const setTheme = t => { document.documentElement.dataset.theme = t; $('theme').textContent = t === 'dark' ? 'Светлая тема' : 'Тёмная тема'; player.draw(); strip(); eqChart.draw(); };
  setTheme(store.get('theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  $('theme').onclick = () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; store.set('theme', t); setTheme(t); };
  const old = store.get('tester', null);
  fill({ sym: 'BTC', tf: '1h', span: 90, dir: 'long', size: 1, ...(old && old.form) });
  if (old && old.code) { $('code').value = old.code; rules = old.rules || null; title = old.title || ''; }
  say('it', old && old.code ? ['Прошлая стратегия сохранилась в настройках.', 'Напишите новую, уточните прошлую («добавь стоп 2 %») или нажмите «Проверить с этими настройками».'] : ['Напишите, когда покупать и когда продавать. Я проверю это на истории и покажу каждую сделку.', 'Можно вставить и готовый скрипт индикатора из TradingView.']);
  const kept = store.get('ai', null), known = kept || session.get();
  if (known && typeof known.key === 'string' && known.key) { ai.key = known.key; if (AI.MODELS[known.model]) ai.model = known.model; $('aiKeep').checked = !!kept; }
  aiState(); state();
})();
