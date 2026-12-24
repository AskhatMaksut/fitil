/* Пояснения к показу: что происходит в каждой сделке, голосом браузера и текстом под графиком.
   Слова собираются из самих данных проверки. Пока фраза не закончена, показ ждёт. */
(function (root) {
  'use strict';
  const { num, fmtPrice, pct } = root.Common || require('./common.js'), Core = root.Core || require('./core.js');
  const plural = (n, a, b, c) => { const x = n % 10, y = n % 100; return x === 1 && y !== 11 ? a : x >= 2 && x <= 4 && (y < 10 || y > 20) ? b : c; };
  const ok = x => typeof x === 'number' && x === x, per = v => pct(v, Math.abs(v) < 0.1 ? 1 : 0).replace(',0', ''), bare = v => per(Math.abs(v)).replace(/^\+/, ''), cut = t => (t.length > 40 ? t.slice(0, 38) + '…' : t);
  const val = v => num(v, Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 1 ? 1 : 4), money = v => `${num(v, 0)} USDT`;
  const cap = t => t[0].toUpperCase() + t.slice(1);

  /* Что видно на линиях индикаторов на свече i. Только факты: пересечения и положение. */
  function facts(res, i) {
    const out = [], { k } = res, over = res.over.filter(p => p.title).slice(0, 3), side = (a, b, j) => Math.sign(a(j) - b(j)); if (i < 1) return out;
    const cross = (a, b, how) => { const p = side(a, b, i - 1), q = side(a, b, i); if (q && p === p && p !== q) out.push(how(q > 0)); };
    for (let x = 0; x < over.length; x++) for (let y = x + 1; y < over.length; y++) cross(j => over[x].v[j], j => over[y].v[j], u => `линия «${cut(over[x].title)}» пересекла линию «${cut(over[y].title)}» ${u ? 'снизу вверх' : 'сверху вниз'}`);
    for (const p of over) cross(j => k[j].c, j => p.v[j], u => `цена закрылась ${u ? 'выше' : 'ниже'} линии «${cut(p.title)}»`);
    const low = res.pane.find(p => p.title && ok(p.v[i])); if (low) out.push(`${cut(low.title)} сейчас ${val(low.v[i])}`);
    if (!out.length && over.length && ok(over[0].v[i])) out.push(`цена ${k[i].c >= over[0].v[i] ? 'выше' : 'ниже'} линии «${cut(over[0].title)}»`);
    return out.slice(0, 2);
  }
  /* Смысл сигнала простыми словами. Говорится один раз для каждой стороны. */
  function idea(t, long) {
    if (/RSI|Stoch|Стохастик|CCI|MFI|Williams/i.test(t) && (long ? /ниже/ : /выше/).test(t)) return long ? 'Так бывает после сильного падения. Стратегия рассчитывает на отскок вверх.' : 'Так бывает после сильного роста. Стратегия рассчитывает на откат вниз.';
    if (/(EMA|SMA|WMA|HMA|средн)[^.]*пересек[^.]*(EMA|SMA|WMA|HMA|средн)/i.test(t)) return long ? 'Цена в последнее время растёт быстрее обычного. Стратегия ставит на продолжение роста.' : 'Цена в последнее время падает быстрее обычного. Стратегия ставит на продолжение падения.';
    if (/касается (нижн|верхн)/i.test(t)) return 'Цена сильно отошла от средней. Стратегия ждёт, что она вернётся.';
    if (/пересекает вверх максимум|пересекает вниз минимум/i.test(t)) return 'Цена вышла из прежнего диапазона. Стратегия ставит на продолжение движения.';
    if (/supertrend/i.test(t)) return `Индикатор тренда развернулся ${long ? 'вверх' : 'вниз'}. Стратегия идёт за трендом.`;
    if (/MACD/i.test(t)) return `Движение ${long ? 'вверх' : 'вниз'} набирает силу.`;
    return '';
  }

  /* Фразы для сделок списка. У каждой сделки: enter, exit, short и ход — run: [{ i, text }]. */
  function tell(res, list) {
    const why = res.why || {}, told = {}, { k } = res, by = new Map();
    list.forEach((tr, n) => {
      const long = tr.side !== 'short', d = long ? 1 : -1, full = n < 3, i = tr.in - 1, rule = long ? why.buy : why.short, seen = tr.inside ? [] : facts(res, i), t = [], no = res.trades.indexOf(tr) + 1;
      t.push(`Сделка ${no}. ${long ? 'Покупаем' : 'Открываем шорт'} по ${fmtPrice(tr.entry)}.`);
      if (full && !long && !told.what) { told.what = true; t.push('Шорт зарабатывает, когда цена падает.'); }
      if (tr.inside) t.push('Сработала отложенная заявка: цена дошла до её уровня.');
      else if (rule) { const now = seen.filter(x => x.includes(' сейчас ')); if (full || !now.length) t.push(`Причина: ${rule}.`); if (now.length) t.push(cap(now[0]) + '.'); }
      else { if (full || !seen.length) t.push(`${res.from === 'strategy' ? 'Скрипт' : 'Индикатор'} дал сигнал ${long ? 'на покупку' : 'на продажу'}.`); if (seen.length) t.push(cap(seen.join(', ')) + '.'); }
      const sense = !tr.inside && !told[tr.side] && idea(rule || seen.join('. '), long); if (sense) { told[tr.side] = true; t.push(sense); }
      const l = tr.levels[0] || {}, away = v => bare(v / tr.entry - 1);
      if (full) { if (l.sl != null) t.push(`Стоп на ${fmtPrice(l.sl)}, это ${away(l.sl)} от входа.`); if (l.tp != null) t.push(`Цель ${fmtPrice(l.tp)}, это ${away(l.tp)}.`); if (l.sl == null && l.tp == null && !told.free) { told.free = true; t.push('Стопа и тейка нет, ждём сигнала на выход.'); } }

      const run = [], end = tr.out == null ? k.length - 1 : tr.out, size = end - tr.in, worth = p => Core.worth({ side: tr.side, entry: tr.entry, qty: (1 - Core.FEE) / tr.entry }, p) - 1;
      const safe = tr.levels.findIndex((q, j) => j && q.sl != null && d * (q.sl - tr.entry) >= 0 && !(tr.levels[j - 1].sl != null && d * (tr.levels[j - 1].sl - tr.entry) >= 0));
      if (safe > 0 && tr.levels[safe].i < end) run.push({ i: tr.levels[safe].i, text: 'Цена идёт в нашу сторону. Стоп уже перенесён к цене входа или дальше, большого убытка не будет.' });
      else if (size >= 8 && (full || size >= 40)) { const m = tr.in + Math.floor(size / 2), v = worth(k[m].c); run.push({ i: m + 1, text: `Прошло ${m - tr.in + 1} ${plural(m - tr.in + 1, 'свеча', 'свечи', 'свечей')}, сделка пока ${Math.abs(v) < 0.0005 ? 'около нуля' : v > 0 ? 'в плюсе на ' + bare(v) : 'в минусе на ' + bare(v)}.` }); }

      const e = [], last = tr.out == null ? null : tr.atOpen ? tr.out - 1 : tr.out, next = res.trades[no], turn = next && tr.out != null && next.in === tr.out && next.side !== tr.side;
      if (tr.out == null) e.push(`История закончилась, сделка ещё открыта: ${per(tr.pnl)}.`);
      else {
        const back = long ? why.sell : why.cover;
        if (tr.why === 'Стоп') e.push(tr.pnl > 0 ? 'Цена развернулась и дошла до стопа, но он уже стоял в плюсе.' : 'Цена пошла против нас и дошла до стопа.');
        else if (tr.why === 'Тейк') e.push('Цена дошла до цели, забираем прибыль.');
        else if (tr.why === 'Безубыток') e.push('Цена вернулась к входу, стоп закрыл сделку почти без потерь.');
        else if (tr.why === 'Трейлинг') e.push('Цена развернулась, и скользящий стоп закрыл сделку.');
        else if (turn) e.push('Пришёл обратный сигнал, переворачиваемся.');
        else { const f = facts(res, last), now = f.filter(x => x.includes(' сейчас ')); e.push(back ? `Сработало условие выхода: ${back}.` : 'Пришёл сигнал на выход.'); if (back ? now.length : f.length) e.push(cap(back ? now[0] : f[0]) + '.'); }
        e.push(`Закрыли по ${fmtPrice(tr.exit)}, результат ${per(tr.pnl)}.`);
        let best = 0; for (let j = tr.in; j < (tr.atOpen ? tr.out : tr.out); j++) best = Math.max(best, worth(long ? k[j].h : k[j].l));
        if (tr.pnl <= 0 && best >= 0.01) e.push(`По пути было до ${per(best)}, но прибыль не удержали.`);
        if (full || no % 5 === 0) e.push(`На счёте ${money(res.eq[tr.out])}.`);
      }
      by.set(tr, { enter: t.join(' '), run, exit: e.join(' '), short: tr.out == null ? e[0] : `Сделка ${no}: ${per(tr.pnl)}.` });
    });
    const s = res.stats, dir = [why.buy && `Покупаем, когда ${why.buy}.`, why.sell && `Продаём, когда ${why.sell}.`, why.short && `Шорт, когда ${why.short}.`].filter(Boolean);
    const intro = `Проверяем стратегию на истории: ${res.sym}, ${res.tfName}, ${res.period}. ${dir.length ? dir.join(' ') : res.from === 'strategy' ? 'Когда входить и выходить, решает ваш скрипт.' : 'Сигналы берём из вашего индикатора.'} ${res.trades.length === list.length ? `Всего ${list.length} ${plural(list.length, 'сделка', 'сделки', 'сделок')}.` : `Покажу ${list.length} из ${res.trades.length} сделок.`}`;
    const done = res.trades.filter(x => x.out != null), avg = f => { const a = done.filter(f); return a.length ? a.reduce((q, x) => q + x.pnl, 0) / a.length : null; }, win = avg(x => x.pnl > 0), loss = avg(x => x.pnl <= 0), out = [`Проверка закончена. Итог ${per(s.ret)}. Закрыто сделок: ${s.n}, в плюс ${s.wins}.`];
    if (win != null && loss != null) out.push(`В среднем удачная сделка даёт ${per(win)}, неудачная ${per(loss)}.`);
    out.push(`Если бы просто держали ${res.sym}, было бы ${per(s.hold)}.`); if (s.n < 30) out.push('Сделок мало, поэтому результат может быть случайным.');
    return { by, intro, end: out.join(' '), endShort: out[0] };
  }

  /* Расставляет фразы по времени показа. hold — дальше этого места показ не идёт, пока фраза не закончена. */
  function cues(painter, brief) {
    const { segs, list, res, total } = painter, s = tell(res, list), out = [], put = (t, hold, text) => out.push({ t, hold: Math.max(t, hold), text });
    if (!list.length) return out;
    if (!brief) put(0, segs[0].kind === 'enter' ? 0 : Math.max(0, segs.find(x => x.kind === 'enter').t0 - 0.02), s.intro);
    for (const g of segs) {
      const q = g.tr && s.by.get(g.tr), end = g.t0 + g.dur - 0.02;
      if (g.kind === 'end') put(g.t0 + 0.6, total - 0.02, brief ? s.endShort : s.end);
      else if (!q) continue;
      else if (g.kind === 'exit') put(g.t0 + 0.15, end, brief ? q.short : q.exit);
      else if (brief) continue;
      else if (g.kind === 'enter') put(g.t0 + 0.2, end, q.enter);
      else if (g.kind === 'run') for (const r of q.run) put(Math.min(end - 0.05, g.t0 + (g.b > g.a ? Math.max(0, r.i - g.a) / (g.b - g.a) : 0) * g.dur), end, r.text);
    }
    return out;
  }

  // ---------- произношение ----------
  const COIN = { BTC: 'биткоин', ETH: 'эфир', SOL: 'солана', BNB: 'би-эн-би', XRP: 'рипл', DOGE: 'догикоин', ADA: 'кардано', TON: 'тон', TRX: 'трон', LTC: 'лайткоин', AVAX: 'аваланч', LINK: 'чейнлинк', DOT: 'полкадот' };
  const SAY = { RSI: 'эр-эс-ай', EMA: 'е-ма', SMA: 'эс-эм-а', WMA: 'вэ-эм-а', HMA: 'эйч-эм-а', ATR: 'а-тэ-эр', MACD: 'макди', CCI: 'си-си-ай', ADX: 'а-дэ-икс', MFI: 'эм-эф-ай', VWAP: 'ви-вап', Supertrend: 'супертренд' };
  /* Текст с экрана → текст для голоса: без пробелов внутри чисел, со словами вместо знаков. */
  function spoken(t) {
    t = t.replace(/(\d)[\s\u00a0\u202f](?=\d{3}(?!\d))/g, '$1').replace(/\b(\d{4,}),\d+/g, '$1');
    t = t.replace(/(\d+)(,\d+)?[\s\u00a0\u202f]*%/g, (m, a, b) => `${a}${b || ''} ${b ? 'процента' : plural(+a, 'процент', 'процента', 'процентов')}`).replace(/(\d+)(,\d+)?[\s\u00a0\u202f]*USDT/g, (m, a, b) => `${a}${b || ''} ${b ? 'доллара' : plural(+a, 'доллар', 'доллара', 'долларов')}`);
    t = t.replace(/[−-](?=\d)/g, ' минус ').replace(/\+(?=\d)/g, ' плюс ').replace(/[«»]/g, '').replace(/…/g, '');
    return t.replace(/[A-Za-z]+/g, w => COIN[w] || SAY[w] || SAY[w.toUpperCase()] || w).replace(/\s+/g, ' ').replace(/ ([.,:])/g, '$1').trim();
  }
  const parts = t => sentences(t).reduce((a, x) => { const z = a[a.length - 1]; if (z && z.length + x.length < 130) a[a.length - 1] = z + ' ' + x; else a.push(x); return a; }, []);
  const sentences = t => (t.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)|[.!?]/g) || [t]).map(x => x.trim()).filter(x => /[\wа-яё]/i.test(x)); // короткими кусками: длинные Chrome обрывает

  const synth = root.speechSynthesis || null;
  class Voice {
    constructor(onVoices, onFail) { this.list = []; this.name = ''; this.job = null; this.onFail = onFail; if (!synth) return; const load = () => { this.list = synth.getVoices().filter(v => /^ru/i.test(v.lang)); if (this.live) onVoices(); }; load(); this.live = true; if (synth.addEventListener) synth.addEventListener('voiceschanged', load); else synth.onvoiceschanged = load; root.addEventListener('pagehide', () => synth.cancel()); }
    get ready() { return this.list.length > 0; }
    get voice() { return this.list.find(v => v.name === this.name) || this.list.find(v => /natural|google/i.test(v.name)) || this.list[0]; }
    /* Телефоны разрешают голос только после нажатия: первое нажатие запускает пустую фразу. */
    wake() { if (!synth || this.awake) return; this.awake = true; const u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u); }
    say(text, rate, done) {
      this.stop(); const list = parts(spoken(text)), job = this.job = { keep: [] }; let n = 0;
      const next = () => {
        if (this.job !== job) return; clearTimeout(job.guard); if (n >= list.length) { this.job = null; done(true); return; }
        const u = new SpeechSynthesisUtterance(list[n++]), v = this.voice; let gone = false; job.keep.push(u); // ссылка нужна: иначе Chrome теряет событие конца
        const once = good => { if (gone || this.job !== job) return; gone = true; if (good) next(); else { this.stop(); this.onFail(); done(false); } };
        u.lang = 'ru-RU'; if (v) u.voice = v; u.rate = rate; u.onstart = () => { clearTimeout(job.guard); job.guard = setTimeout(() => { synth.cancel(); once(true); }, 6000 + u.text.length * 160 / rate); };
        u.onend = () => once(true); u.onerror = e => once(e.error === 'interrupted' || e.error === 'canceled'); job.guard = setTimeout(() => once(false), 6000); synth.speak(u);
      };
      if (synth.paused) synth.resume(); next();
    }
    stop() { const j = this.job; this.job = null; if (j) { clearTimeout(j.guard); synth.cancel(); } }
  }

  /* Ведёт пояснения по показу. mode: voice — голос и текст, text — только текст, off — ничего. */
  class Narrator {
    constructor({ voice, onText }) { Object.assign(this, { voice, onText, mode: 'voice', speed: 1, silent: false, painter: null, cues: [], next: 0, cur: null }); }
    get on() { return this.mode !== 'off' && this.cues.length > 0; }
    read(text) { return Math.max(1.6, text.length / 17) / (this.speed > 1 ? Math.sqrt(this.speed) : 1); }
    load(painter) { this.painter = painter; this.plan(); }
    plan(T = 0) { this.brief = this.speed >= 4; this.cues = this.painter && this.mode !== 'off' ? cues(this.painter, this.brief) : []; this.seek(T); }
    seek(T) { this.hush(); this.next = this.cues.findIndex(c => c.hold >= T); if (this.next < 0) this.next = this.cues.length; }
    hush() { if (this.voice) this.voice.stop(); this.cur = null; this.show(''); }
    /* Пауза: недосказанная фраза после паузы прозвучит сначала. */
    pause() { if (this.cur && !this.cur.done && this.cur.loud) { this.voice.stop(); this.next = this.cur.no; this.cur = null; } }
    show(t) { if (t !== this.text) { this.text = t; this.onText(t); } }
    begin(no) {
      const c = this.cues[no], cur = this.cur = { no, hold: c.hold, left: this.read(c.text), done: false, loud: false }; this.next = no + 1; this.show(c.text);
      if (this.mode !== 'voice' || this.silent || !this.voice || !this.voice.ready) return;
      cur.loud = true; this.voice.say(c.text, Math.min(1.7, this.speed <= 1 ? 1.2 : 1.2 + (this.speed - 1) * 0.3), good => { if (good) cur.done = true; else cur.loud = false; });
    }
    /* Показ хочет перейти от from к to за sec секунд. Возвращает, докуда можно. */
    step(from, to, sec) {
      if (!this.on) return to;
      const c = this.cur; if (c && !c.done && !c.loud && (c.left -= sec) <= 0) c.done = true;
      if (c && !c.done) return Math.max(from, Math.min(to, c.hold));
      const q = this.cues[this.next]; if (q && q.t <= to) { this.begin(this.next); return Math.max(from, Math.min(to, q.t)); }
      return to;
    }
    /* Сколько секунд займёт показ без голоса. */
    length() { let t = 0, at = 0; for (const c of this.cues) { t += Math.max(0, c.t - at) / this.speed + Math.max(this.read(c.text), (c.hold - c.t) / this.speed); at = c.hold; } return t + Math.max(0, this.painter.total - at) / this.speed; }
  }
  const api = { Voice, Narrator, tell, cues, facts, spoken, parts };
  if (typeof module !== 'undefined') module.exports = api; else root.Story = api;
})(typeof window === 'undefined' ? {} : window);
