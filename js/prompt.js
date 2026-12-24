/* Разбор запроса словами: «покупай, когда RSI ниже 30, стоп 2 %» → настройки проверки и скрипт стратегии.
   Это набор правил, а не языковая модель: понимает описанный здесь словарь и говорит, если не понял. */
(function (root) {
  'use strict';
  const L = '[а-яa-z]*', PRE = '(?<![а-яa-z0-9])';
  const re = (s, f = '') => new RegExp(s.replace(/~/g, L).replace(/@/g, PRE), f);
  const num = t => +String(t).replace(',', '.');

  const COINS = [
    ['BTC', 'биткоин~|биткойн~|бтц|bitcoin|btc|биток~|битк[аеу]'], ['ETH', 'эфир(?:а|у|е|ом|иум~)?|ethereum|eth'], ['BNB', 'bnb|бнб'], ['SOL', 'солан[аеуы]|solana|sol'], ['XRP', 'xrp|рипл~|ripple'],
    ['DOGE', 'doge~|доги|додж~|догикоин~'], ['ADA', 'ada|кардано|cardano'], ['AVAX', 'avax|аваланч|avalanche'], ['LINK', 'link|чейнлинк~|chainlink'], ['TRX', 'trx|трон~|tron'],
    ['LTC', 'ltc|лайткоин~|litecoin'], ['TON', 'ton|тонкоин~|toncoin'], ['DOT', 'polkadot|полкадот'], ['PEPE', 'pepe|пепе'], ['SHIB', 'shib~|шиба~'], ['NEAR', 'near'], ['SUI', 'sui'], ['UNI', 'uniswap'], ['BCH', 'bch'], ['APT', 'aptos'], ['ARB', 'arbitrum'], ['ETC', 'etc']
  ].map(([c, s]) => [c, re(`@(?:${s})(?:[\\/\\s-]?usdt?)?(?![а-яa-z0-9])`)]);
  const UNIT = { мин: 6e4, час: 36e5, ден: 864e5, нед: 6048e5, мес: 2592e6, год: 31536e6 };
  const COUNT = { один: 1, одну: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, полгода: 6 };

  /* Вынимает из текста найденный кусок, чтобы его числа не попали в условия. */
  function take(s, rx) { const m = rx.exec(s.t); if (!m) return null; s.t = s.t.slice(0, m.index) + ' ' + s.t.slice(m.index + m[0].length); return m; }

  function settings(s) {
    const o = {}; let m;
    // монета и период
    if ((m = take(s, /(?<![a-z0-9])([a-z0-9]{2,12})[\/\s-]?usdt(?![a-z])/))) o.sym = m[1].toUpperCase();
    else for (const [c, rx] of COINS) if (take(s, rx)) { o.sym = c; break; }
    const NUMW = '(\\d+|один|одну|два|две|три|четыре|пять|шесть)?';
    if (take(s, re('@(?:за|на|в течение) полгода'))) o.span = 6 * UNIT.мес;
    else if ((m = take(s, re(`(?<!(?:максимум|минимум|ха[йя]|ло[уй]|high|low)~\\s)@(?:за|последн~|в течение|история|истории)\\s+(?:последн~\\s+)?${NUMW}\\s*(дней|дня|день|недел~|месяц~|год~|лет)(?![а-я])`)))) {
      const u = /^д/.test(m[2]) ? 'ден' : /^н/.test(m[2]) ? 'нед' : /^м/.test(m[2]) ? 'мес' : 'год';
      o.span = (COUNT[m[1]] || num(m[1] || 1)) * UNIT[u];
    } else if ((m = take(s, re('@(?:за|на|последн~)\\s+(?:последн~\\s+)?(\\d{3,6})\\s*(?:свеч~|бар~)')))) o.bars = +m[1];
    // таймфрейм
    const tf = [['15m', '15\\s*-?(?:м|m|мин~|минут~|ти минут~)'], ['30m', '30\\s*-?(?:м|m|мин~|минут~|ти минут~)|получас~'], ['5m', '5\\s*-?(?:м|m|мин~|минут~|ти минут~)|пятиминут~'], ['1m', '1\\s*-?(?:м|m|мин~)|минутк~|минутн~'], ['4h', '4\\s*-?(?:h|ч|час~|х час~)|четыр[её]хчас~|h4'], ['1h', '1\\s*-?(?:h|ч|час~)|часов~|h1|час'], ['1d', '1\\s*-?(?:d|д|день)|дневк~|дневн(?:ой|ом|ых|ые|ая)(?!\\s*(?:sma|ema|скольз|ма))|d1']];
    for (const [k, r] of tf) if (take(s, re(`@(?:на\\s+|тф\\s+|таймфрейм~\\s+|tf\\s+)*(?:${r})(?![а-яa-z0-9])(?:\\s*(?:график~|таймфрейм~|свеч(?:ах|и|ках)|тф))?`))) { o.tf = k; break; }
    take(s, re('@(?:таймфрейм~|тф)(?![а-я])'));
    // стопы
    const lvl = (v, u) => ({ v: num(v), u: /atr|атр/.test(u || '') ? 'atr' : 'pct' }), Q = '(\\d+(?:[.,]\\d+)?)\\s*(%|процент~|atr|атр)?';
    if (take(s, re('@без\\s+(?:стоп~(?:[\\s-]*лосс~)?\\s*(?:и|/)\\s*тейк~|тейк~\\s*(?:и|/)\\s*стоп~)'))) o.sl = o.tp = null;
    if (take(s, re('@(?:без|убери|убрать)\\s+(?:трейлинг~|трал~)(?:[\\s-]*стоп~)?'))) o.trail = null;
    else if ((m = take(s, re(`@(?:трейлинг~|трал~|trailing)(?:[\\s-]*(?:стоп~|stop))?\\s*(?:на|в|=|:)?\\s*${Q}`)))) o.trail = lvl(m[1], m[2]);
    if (take(s, re('@(?:без|убери)\\s+(?:перевод~\\s+|перенос~\\s+)?(?:в\\s+)?безубыт~'))) o.be = false;
    else if (take(s, re('@(?:(?:перевод~|перенос~|двига~|стоп)\\s+)*(?:в\\s+)?(?:безубыт~|breakeven|бу(?![а-я]))'))) o.be = true;
    if (take(s, re('@(?:без|убери|убрать)\\s+(?:стоп~|sl)(?:[\\s-]*лосс~)?'))) o.sl = null;
    if (take(s, re('@(?:без|убери|убрать)\\s+(?:тейк~|цел~|tp)(?:[\\s-]*профит~)?'))) o.tp = null;
    const ST = '(?:стоп~|sl|сл)(?:[\\s-]*(?:лосс~|loss))?', TP = '(?:тейк~|take|tp|тп|цел[ьи]~)(?:[\\s-]*(?:профит~|profit))?', IS = '\\s*(?:на|в|=|:|-|по|поставь|сделай|ставь|будет)?\\s*';
    if ((m = take(s, re(`@${ST}${IS}${Q}`)))) o.sl = lvl(m[1], m[2]); else if ((m = take(s, re(`@(\\d+(?:[.,]\\d+)?)\\s*(%|процент~|atr|атр)\\s*${ST}`)))) o.sl = lvl(m[1], m[2]);
    if ((m = take(s, re(`@${TP}${IS}${Q}`)))) o.tp = lvl(m[1], m[2]); else if ((m = take(s, re(`@(\\d+(?:[.,]\\d+)?)\\s*(%|процент~|atr|атр)\\s*${TP}`)))) o.tp = lvl(m[1], m[2]);
    if ((m = take(s, re('@(?:риск~|соотношен~|rr|r:r)[^\\d]{0,25}1\\s*(?:к|:|/)\\s*(\\d+(?:[.,]\\d+)?)')))) o.rr = num(m[1]);
    // доля счёта и направление
    if (take(s, re('@(?:на\\s+)?весь\\s+(?:счет|депозит|баланс)'))) o.size = 1;
    else if ((m = take(s, re('@(?:по|на)?\\s*(\\d+(?:[.,]\\d+)?)\\s*(?:%|процент~)\\s*(?:от\\s+)?(?:счет~|депозит~|баланс~|капитал~|на\\s+(?:одну\\s+)?сделк~|в\\s+сделк~)')))) o.size = Math.min(1, num(m[1]) / 100);
    if (take(s, re('@(?:без\\s+(?:шорт~|short~)|(?:только|лишь)\\s+(?:в\\s+)?(?:лонг~|long|покупк~|вверх))'))) o.dir = 'long';
    else if (take(s, re('@(?:без\\s+(?:лонг~|long)|(?:только|лишь)\\s+(?:в\\s+)?(?:шорт~|short|вниз))'))) o.dir = 'short';
    else if (take(s, re('@(?:в\\s+обе\\s+сторон~|лонг~?\\s*(?:и|/|\\+)\\s*шорт~|long\\s*(?:and|/|\\+)\\s*short|и\\s+в\\s+лонг\\s*,?\\s*и\\s+в\\s+шорт|добавь\\s+шорт~|с\\s+шорт(?:ом|ами))'))) o.dir = 'both';
    return o;
  }

  // ---------- условия ----------
  const V = (kind, name, code, label, x) => ({ kind, name, code, label, ...x });
  const PRICE = V('price', 'close', 'close', 'цена');
  const ma = (t, n) => V('ma', `${t}${n}`, `ta.${t}(close, ${n})`, `${t.toUpperCase()} ${n}`, { n });
  const NUM = v => V('num', String(v), String(v), String(v), { v });
  const bb = (part, n = 20) => V('bb', ['bbMid', 'bbUp', 'bbLow'][part], '', ['середина Боллинджера', 'верхняя полоса Боллинджера', 'нижняя полоса Боллинджера'][part], { part, acc: ['середину Боллинджера', 'верхнюю полосу Боллинджера', 'нижнюю полосу Боллинджера'][part], gen: ['середины Боллинджера', 'верхней полосы Боллинджера', 'нижней полосы Боллинджера'][part], tuple: `[bbMid, bbUp, bbLow] = ta.bb(close, ${n}, 2)` });
  const edge = (hi, n) => V('edge', `${hi ? 'highest' : 'lowest'}${n}`, hi ? `ta.highest(high, ${n})[1]` : `ta.lowest(low, ${n})[1]`, `${hi ? 'максимум' : 'минимум'} ${n} свечей`, { hi, n, gen: `${hi ? 'максимума' : 'минимума'} ${n} свечей` });
  const MACD = V('macd', 'macdLine', '', 'MACD', { tuple: '[macdLine, macdSignal, macdHist] = ta.macd(close, 12, 26, 9)' }), MSIG = V('msig', 'macdSignal', '', 'сигнальная линия MACD', { tuple: MACD.tuple, acc: 'сигнальную линию', gen: 'сигнальной линии' }), MHIST = V('mhist', 'macdHist', '', 'гистограмма MACD', { tuple: MACD.tuple });
  const STK = V('stoch', 'stochK', 'ta.sma(ta.stoch(close, high, low, 14), 3)', 'стохастик %K'), STD = V('stochd', 'stochD', 'ta.sma(stochK, 3)', 'стохастик %D', { needs: STK });
  const rsi = n => V('rsi', 'rsi' + n, `ta.rsi(close, ${n})`, `RSI ${n}`);
  const LVL = { rsi: [30, 70], stoch: [20, 80], cci: [-100, 100], mfi: [20, 80] };
  const ev = (up, down, lu, ld, x) => ({ k: 'ev', v: { up, down, lu, ld, ...x } });
  const ST = 'supertrend', stup = { tuple: '[stLine, stDir] = ta.supertrend(3, 10)' };

  const CMPNEXT = '(?=\\s*(?:\\)|выше|ниже|больше|меньше|<|>|под[а-я]|опус|пада|упа|раст|ста|выйд|выхо|выше|перес|проб|above|below|cross|в\\s+зон|,))';
  const WORDS = [
    [re('золот~\\s+крест~'), () => ({ k: 'full', v: { t: 'x', dir: 1, a: ma('sma', 50), b: ma('sma', 200) } })],
    [re('(?:смертельн~|м[её]ртв~)\\s+крест~'), () => ({ k: 'full', v: { t: 'x', dir: -1, a: ma('sma', 50), b: ma('sma', 200) } })],
    [re('перепродан~|oversold'), () => ({ k: 'zone', v: 0 })], [re('перекуплен~|overbought'), () => ({ k: 'zone', v: 1 })],
    [re('(?:супер\\s*тренд~|super\\s*trend)(?:\\s*\\(?\\d+[^а-яa-z]*\\))?'), () => ev('stDir < 0', 'stDir > 0', 'Supertrend вверх', 'Supertrend вниз', { ...stup, plot: 'stLine', plotName: 'Supertrend' })],
    [re('(\\d+|два|две|три|четыре|пять)\\s+(зел[её]н~|бел~|растущ~|бычь~|красн~|ч[её]рн~|падающ~|медвежь~)\\s*(?:свеч~)?(?:\\s*подряд)?'), m => { const n = COUNT[m[1]] || +m[1], up = /^(зел|бел|раст|быч)/.test(m[2]); return ev(`math.sum(close > open ? 1 : 0, ${n}) == ${n}`, `math.sum(close < open ? 1 : 0, ${n}) == ${n}`, `${n} зелёных свечей подряд`, `${n} красных свечей подряд`, { fix: up ? 1 : -1 }); }],
    [re('через\\s+(\\d+)\\s*(?:свеч~|бар~)'), m => { const c = `bar_index - strategy.opentrades.entry_bar_index(0) + 1 >= ${m[1]}`, t = `прошло ${m[1]} свечей в сделке`; return ev(c, c, t, t, { fix: 1, still: true }); }],
    [re('(?:цен~\\s+)?(упа~|пада~|снизи~|просад~|обвал~|вырос~|раст~|рост~|подн~)\\s*(?:цен~\\s*)?(?:на|более|больше|чем|\\s)*(\\d+(?:[.,]\\d+)?)\\s*(?:%|процент~)(?:\\s*за\\s*(\\d+)?\\s*(?:свеч~|бар~))?'), m => { const n = +(m[3] || 1), v = num(m[2]), up = /^(выр|рас|рос|под)/.test(m[1]); return ev(`close / close[${n}] - 1 >= ${v} / 100`, `close / close[${n}] - 1 <= -${v} / 100`, `рост на ${v} % за ${n} св.`, `падение на ${v} % за ${n} св.`, { fix: up ? 1 : -1 }); }],
    [re('поглощен~|engulf~'), () => ev('close > open and close[1] < open[1] and close >= open[1] and open <= close[1]', 'close < open and close[1] > open[1] and close <= open[1] and open >= close[1]', 'бычье поглощение', 'медвежье поглощение')],
    [re('(?:молот~|hammer|пин-?\\s?бар~|pin-?\\s?bar)'), () => ev('math.min(open, close) - low > 2 * math.abs(close - open) and high - math.max(open, close) < math.abs(close - open)', 'high - math.max(open, close) > 2 * math.abs(close - open) and math.min(open, close) - low < math.abs(close - open)', 'молот', 'падающая звезда')],
    [re('объ?ем~\\s*(?:в\\s*(\\d+(?:[.,]\\d+)?)\\s*раз~?а?\\s*)?(?:выше|больше|>|превышает)\\s*(?:в\\s*(\\d+(?:[.,]\\d+)?)\\s*раз~\\s*)?(?:(?:чем\\s+)?средн~|обычн~)(?:\\s+объ?ем~)?'), m => { const x = num(m[1] || m[2] || 1), c = `volume > ${x === 1 ? '' : x + ' * '}ta.sma(volume, 20)`, t = `объём выше среднего${x === 1 ? '' : ` в ${x} раза`}`; return ev(c, c, t, t, { fix: 1, still: true }); }],
    [re('(?:высок~|больш~|повышенн~)\\s+объ?ем~'), () => { const c = 'volume > 1.5 * ta.sma(volume, 20)', t = 'объём выше среднего в 1,5 раза'; return ev(c, c, t, t, { fix: 1, still: true }); }],
    [re('(?:adx|адх)(?:\\s*\\(?14\\)?)?'), () => ({ k: 'op', v: V('adx', 'adx', '', 'ADX', { tuple: '[diPlus, diMinus, adx] = ta.dmi(14, 14)' }) })],
    [re('(?:rsi|рси|индекс~\\s+относительн~\\s+сил~)(?:\\s*\\(\\s*(\\d+)\\s*\\)|\\s*[- ]?(\\d{1,2})' + CMPNEXT + ')?'), m => ({ k: 'op', v: rsi(+(m[1] || m[2] || 14)) })],
    [re('гистограмм~(?:\\s+(?:macd|макд~))?|(?:macd|макд~)[\\s-]*гистограмм~'), () => ({ k: 'op', v: MHIST })],
    [re('сигнальн~(?:\\s+лини~)?(?:\\s+(?:macd|макд~))?|signal(?:\\s+line)?'), () => ({ k: 'op', v: MSIG })],
    [re('(?:macd|макд~|мак[- ]?ди)(?:\\s*\\([^)]*\\))?'), () => ({ k: 'op', v: MACD })],
    [re('(?:стохастик~|stoch~)(?:\\s*(?:%?k|\\([^)]*\\)))?'), () => ({ k: 'op', v: STK })],
    [re('%d'), () => ({ k: 'op', v: STD })], [re('%k'), () => ({ k: 'op', v: STK })],
    [re('cci|сси'), () => ({ k: 'op', v: V('cci', 'cci20', 'ta.cci(hlc3, 20)', 'CCI 20') })], [re('mfi'), () => ({ k: 'op', v: V('mfi', 'mfi14', 'ta.mfi(hlc3, 14)', 'MFI 14') })],
    [re('(?:vwap|ввап|вивап)'), () => ({ k: 'op', v: V('ma', 'vw', 'ta.vwap(hlc3)', 'VWAP', { n: 0 }) })],
    [re('(верхн~|нижн~|средн~|upper|lower)\\s*(?:(?:границ~|полос~|лини~|band)\\s*)?(?:болл?инд~|bollinger~|bb|полос~|канал~|band)(?:\\s+(?:болл?инд~|bollinger~|bb))?'), m => ({ k: 'op', v: bb(/^(в|u)/.test(m[1]) ? 1 : /^(н|l)/.test(m[1]) ? 2 : 0) })],
    [re('(?:полос~\\s+|лини~\\s+)?(?:болл?инд~|bollinger~(?:\\s+bands)?|bb)(?:\\s+(верхн~|нижн~|средн~))?'), m => ({ k: 'op', v: m[1] ? bb(/^в/.test(m[1]) ? 1 : /^н/.test(m[1]) ? 2 : 0) : V('bbany', '', '', 'полосы Боллинджера') })],
    [re('(верхн~|нижн~)(?:\\s+границ~)?'), m => ({ k: 'op', v: bb(/^в/.test(m[1]) ? 1 : 2) })],
    [re('(?:локальн~\\s+)?(максимум~|хай|хая|хаев|high~|минимум~|ло[уйя]|лоев|low~)(?:\\s*(?:за|последн~|из|на|\\s)*\\s*(\\d+)(?:\\s*(?:свеч~|бар~|дн~))?)?'), m => ({ k: 'op', v: edge(/^(макс|ха|high)/.test(m[1]), +(m[2] || 20)) })],
    [re('(?:канал~\\s+)?(?:дончиан~|donchian)(?:\\s*(\\d+))?'), m => ({ k: 'donch', v: +(m[1] || 20) })],
    [re('(\\d+)[\\s-]*(?:дневн~|периодн~|ти)?\\s*(экспоненц~\\s+скользящ~(?:\\s+средн~)?|ema|ема|sma|сма|скользящ~(?:\\s+средн~)?|мувинг~|ma|ма)(?!\\s*\\(?\\d|[а-яa-z])'), m => ({ k: 'op', v: ma(/^(э|ema|ема)/.test(m[2]) ? 'ema' : 'sma', +m[1]), pair: true })],
    [re('(экспоненц~\\s+скользящ~(?:\\s+средн~)?|ema|ема|sma|сма|прост~\\s+скользящ~(?:\\s+средн~)?|скользящ~(?:\\s+средн~)?|мувинг~|машк~|ma|ма)(?![а-яa-z])(?:\\s*(?:с\\s+)?(?:период~\\s+)?\\(?\\s*(\\d+)\\)?)?'), m => ({ k: 'op', v: ma(/^(э|ema|ема)/.test(m[1]) ? 'ema' : 'sma', +(m[2] || 0)), pair: true })],
    [re('отскок~|отскак~|отбива~|bounce~'), () => ({ k: 'touch', back: true })], [re('каса~|косн~|задева~|достига~|дойд~|доход~|touch~'), () => ({ k: 'touch' })],
    [re('(?:обратн~|наоборот|противоположн~|развор~|reverse|opposite)(?:\\s+(?:пересечен~|сигнал~|услов~))?'), () => ({ k: 'mirror' })],
    [re('перес[еи][кч]~|кросс~|cross(?:es|ing|over)?|проб(?:ой|оя|ое|ива~|ит~|ил~|ь~|е~)|прорыв~|break~'), () => ({ k: 'x' })], [re('crossunder'), () => ({ k: 'x', dir: -1 })],
    [re('снизу\\s*[- ]?вверх|вверх|наверх|(?:на\\s+)?повышен~|\\bup(?:ward~)?'), () => ({ k: 'dir', v: 1 })], [re('сверху\\s*[- ]?вниз|вниз|(?:на\\s+)?понижен~|\\bdown(?:ward~)?'), () => ({ k: 'dir', v: -1 })], [re('снизу'), () => ({ k: 'dir', v: 1 })], [re('сверху'), () => ({ k: 'dir', v: -1 })],
    [re('не\\s+(выше|больше|более|ниже|меньше|менее)'), m => ({ k: 'cmp', v: /^(в|б)/.test(m[1]) ? '<' : '>' })],
    [re('выше|больше|более|над|>=?|above|over|greater'), () => ({ k: 'cmp', v: '>' })], [re('ниже|меньше|менее|под|<=?|below|under|less'), () => ({ k: 'cmp', v: '<' })],
    [re('цен~|курс~|свеч~|закрыти~|price|close'), () => ({ k: 'op', v: PRICE })],
    [re('нул[а-я]+|ноль'), () => ({ k: 'op', v: NUM(0) })], [re('-?\\d+(?:[.,]\\d+)?(?:\\s*(?:%|\\$|usdt))?'), m => ({ k: 'op', v: NUM(num(m[0].replace(/[^\d.,-]/g, ''))) })],
    [re('или|либо|or'), () => ({ k: 'or' })], [re('и|а также|плюс|при этом|and|,|&|\\+'), () => ({ k: 'and' })]
  ].map(([r, f]) => [new RegExp(PRE.replace('0-9', '') + '(?:' + r.source + ')', 'y'), f]);

  function words(t) {
    const out = []; let p = 0;
    while (p < t.length) {
      if (/\s/.test(t[p])) { p++; continue; }
      let hit = null;
      for (const [rx, f] of WORDS) { rx.lastIndex = p; const m = rx.exec(t); if (m && m[0] && !(/[а-яa-z]$/.test(m[0]) && /[а-яa-z]/.test(t[rx.lastIndex] || ''))) { hit = [m, f]; break; } }
      if (!hit) { const m = /^(?:[а-яa-z]+|.)/.exec(t.slice(p)); p += m[0].length; continue; }
      const tok = hit[1](hit[0]); out.push(tok); p += hit[0][0].length;
      if (tok.pair && tok.v.n) { // «EMA 9 и 21», «EMA 9/21»
        const m = /^\s*(?:и|\/|,|x|х|на|с|and|-)\s*(\d+)(?!\s*(?:%|\d|[.,]\d))/.exec(t.slice(p));
        if (m && !tok.v.name.startsWith('vw')) { out.push({ k: 'op', v: ma(tok.v.name.slice(0, 3), +m[1]) }); p += m[0].length; }
      }
    }
    return out;
  }

  /* Условия одного действия. act: 1 — вход вверх (покупка, откуп шорта), −1 — вниз. */
  function conditions(text, act, ctx) {
    const list = []; let cur = { ops: [] }, join = null, mirror = false;
    const push = c => { if (c.dir === undefined && c.t === 'x') { c.dir = act; c.loose = true; } if (list.length) c.or = join === 'or'; join = null; list.push(c); };
    const flush = () => {
      let { ops: [a, b], cmp, x, dir, touch, back } = cur; cur = { ops: [] };
      if (!a) return;
      if (a.kind === 'num' && b && b.kind !== 'num') { [a, b] = [b, a]; if (cmp) cmp = cmp === '>' ? '<' : '>'; }
      if (a.kind === 'num') { if (ctx.last && ctx.last.kind !== 'price') { b = a; a = ctx.last; } else if (cmp || x || touch) { b = a; a = PRICE; } else return; }
      if (a.kind === 'price' && !b) return;
      if (!x && !cmp && !touch && !dir) { const l = b || a; if (l.part === (act > 0 ? 2 : 1) && (!b || a.kind === 'price')) touch = true; } // «продавай на верхней полосе»
      if (a.kind === 'bbany') { if (b) a = PRICE, b = bb(act > 0 ? 2 : 1); else { b = bb(act > 0 ? 2 : 1); a = PRICE; } touch = touch || !x; if (x) b = bb(act > 0 ? 1 : 2); }
      if (b && b.kind === 'bbany') b = bb(x ? (act > 0 ? 1 : 2) : act > 0 ? 2 : 1);
      if (['edge', 'bb', 'ma'].includes(a.kind) && b && b.kind === 'price') { [a, b] = [b, a]; if (cmp) cmp = cmp === '>' ? '<' : '>'; }
      if (!b && ['edge', 'bb', 'ma'].includes(a.kind)) { b = a; a = PRICE; if (!cmp && !touch) x = true; }
      if (a.kind === 'ma' && b && b.kind === 'num' && Number.isInteger(b.v) && b.v > 1 && b.v <= 500) b = ma(a.name.slice(0, 3), b.v);
      if (a.kind === 'ma' && a.n === 0 && !a.code.includes('vwap')) a = ma(a.name.slice(0, 3), b && b.kind === 'ma' ? 20 : 50);
      if (b && b.kind === 'ma' && b.n === 0 && !b.code.includes('vwap')) b = ma(b.name.slice(0, 3), 50);
      if (a.kind === 'ma' && b && b.kind === 'ma' && a.name === b.name) b = ma(a.name.slice(0, 3), 50);
      if (!b) {
        if (a.kind === 'macd') { b = MSIG; x = true; } else if (a.kind === 'mhist') { b = NUM(0); x = true; }
        else if (a.kind === 'stoch') { b = STD; x = true; }
        else if (LVL[a.kind]) { b = NUM(LVL[a.kind][act > 0 ? 0 : 1]); x = true; }
        else if (a.kind === 'adx') { b = NUM(25); cmp = '>'; } else return;
      }
      if (a.kind !== 'price') ctx.last = a;
      if (touch) {
        if (back) { const d = b.part === 2 || (b.kind === 'edge' && !b.hi) ? 1 : b.part === 1 || b.kind === 'edge' ? -1 : act; push({ t: 'x', dir: d, a: PRICE, b }); return; }
        const low = b.part === 2 || (b.kind === 'edge' && !b.hi) || (b.part === undefined && b.kind !== 'edge' && act > 0);
        if (a.kind === 'price') { push({ t: 'touch', low, a, b }); return; } cmp = act > 0 ? '<' : '>';
      }
      if (x) push({ t: 'x', dir: dir ?? (cmp ? (cmp === '>' ? 1 : -1) : undefined), a, b });
      else if (cmp) push({ t: 'cmp', op: cmp, a, b });
      else if (a.kind === 'macd' || (a.kind === 'ma' && b.kind === 'ma') || a.kind === 'price') push({ t: 'x', dir, a, b });
      else push({ t: 'cmp', op: dir ? (dir > 0 ? '>' : '<') : act > 0 ? '<' : '>', a, b });
    };
    const full = () => cur.ops.length === 2 && (cur.cmp || cur.x || cur.touch), toks = words(text);
    toks.forEach((t, i) => {
      if (t.k === 'op') {
        if (cur.ops.length === 2) { if (cur.x && !toks.slice(0, i).some((q, j) => j > toks.indexOf(cur.tok) && q.k === 'and')) { /* лишнее слово */ } flush(); }
        cur.ops.push(t.v);
      } else if (t.k === 'cmp') {
        const next = toks[i + 1] && toks[i + 1].k === 'op';
        if (cur.ops.length === 2 && cur.x && next) { const b = cur.ops.pop(); flush(); cur = { ops: [b], cmp: t.v }; } // «пересечение MACD и RSI ниже 30»
        else if (cur.ops.length === 2 && cur.x) cur.dir = t.v === '>' ? 1 : -1;
        else { if (full()) flush(); if (!cur.ops.length && next && (ctx.last || toks[i + 1].v.kind !== 'num')) cur.ops.push(toks[i + 1].v.kind === 'num' ? ctx.last : PRICE); cur.cmp = t.v; }
      } else if (t.k === 'x') { if (full()) flush(); cur.x = true; cur.tok = t; if (t.dir) cur.dir = t.dir; }
      else if (t.k === 'touch') { if (full()) flush(); cur.touch = true; cur.back = t.back; }
      else if (t.k === 'dir') { const p = list[list.length - 1]; if (!cur.ops.length && !cur.x && p && p.t === 'x' && p.loose) { p.dir = t.v; p.loose = false; } else cur.dir = t.v; }
      else if (t.k === 'and' || t.k === 'or') { if (full() || (cur.ops.length && (cur.cmp ? cur.ops.length > 1 : cur.x && cur.dir)) || (t.k === 'or' && cur.ops.length)) flush(); if (t.k === 'or' || !join) join = t.k; }
      else if (t.k === 'zone') {
        const o = cur.ops[0] && LVL[cur.ops[0].kind] ? cur.ops[0] : ctx.last && LVL[ctx.last.kind] ? ctx.last : rsi(14); cur = { ops: [] }; ctx.last = o;
        push({ t: 'cmp', op: t.v ? '>' : '<', a: o, b: NUM(LVL[o.kind][t.v]) });
      } else if (t.k === 'donch') { flush(); push({ t: 'x', dir: act, a: PRICE, b: edge(act > 0, t.v) }); }
      else if (t.k === 'full') { flush(); push({ ...t.v }); }
      else if (t.k === 'ev') { flush(); push({ t: 'ev', e: t.v, dir: t.v.fix || act, loose: !t.v.fix }); }
      else if (t.k === 'mirror') { if (cur.x) cur.x = false; mirror = true; }
    });
    flush();
    return { list, mirror: mirror && !list.length };
  }

  function flip(c) {
    const o = v => (v.kind === 'edge' ? edge(!v.hi, v.n) : v.kind === 'bb' && v.part ? { ...bb(3 - v.part), tuple: v.tuple } : v);
    if (c.t === 'ev') return c.e.still ? c : { ...c, dir: -c.dir };
    if (c.t === 'touch') return { ...c, low: !c.low, b: o(c.b) };
    if (c.a.kind === 'adx') return c;
    let b = o(c.b);
    if (b.kind === 'num' && LVL[c.a.kind]) b = NUM(c.a.kind === 'cci' ? -b.v : 100 - b.v); else if (b.kind === 'num' && ['macd', 'mhist'].includes(c.a.kind)) b = NUM(-b.v || 0);
    return c.t === 'x' ? { ...c, a: o(c.a), b, dir: -c.dir } : { ...c, a: o(c.a), b, op: c.op === '>' ? '<' : '>' };
  }
  const SIGN = c => (c.t === 'x' ? (c.dir > 0 ? 'пересекает вверх' : 'пересекает вниз') : c.op === '>' ? 'выше' : 'ниже');
  const say = c => (c.t === 'ev' ? (c.dir > 0 ? c.e.lu : c.e.ld) : c.t === 'touch' ? `цена касается ${c.b.gen || c.b.label}` : `${c.a.label} ${SIGN(c)} ${(c.t === 'x' ? c.b.acc : c.b.gen) || c.b.label}`);
  const sayAll = l => l.map((c, i) => (i ? (c.or ? ' или ' : ' и ') : '') + say(c)).join('');
  const codeOf = c => (c.t === 'ev' ? (c.dir > 0 ? c.e.up : c.e.down) : c.t === 'touch' ? (c.low ? `low <= ${c.b.name}` : `high >= ${c.b.name}`) : c.t === 'x' ? `ta.cross${c.dir > 0 ? 'over' : 'under'}(${c.a.name}, ${c.b.name})` : `${c.a.name} ${c.op} ${c.b.name}`);
  const codeAll = l => { const parts = [[]]; l.forEach((c, i) => { if (i && c.or) parts.push([]); parts[parts.length - 1].push(c.t === 'ev' ? `(${codeOf(c)})` : codeOf(c)); }); return parts.map(p => p.join(' and ')).join(' or '); };

  // ---------- действия ----------
  const ACTIONS = [
    ['cover', '(?:закры~|закро~|выход~|выйти|exit|close|откуп~)\\s+(?:из\\s+)?(?:шорт~|short~)'], ['short', '(?:(?:открыва~|открой~|вход~|войти|заход~|встава~|enter|go)\\s+)?(?:в\\s+)?(?:шорт~|short~)'],
    ['sell', '(?:закры~|закро~|выход~|выйти|exit|close|фиксир~)(?:\\s+(?:из\\s+)?(?:лонг~|long~|сделк~|позици~|прибыл~))?|прода(?!н)~|sell~'], ['buy', '(?:(?:открыва~|открой~|вход~|войти|заход~|enter|go)\\s+)?(?:в\\s+)?(?:лонг~|long~)|(?:по)?купа~|(?:по)?купи~|покупк~|вход~|войти|заход~|buy~|enter|entry']
  ].map(([a, s]) => [a, re('@(?:' + s + ')', 'g')]);
  function actions(t) {
    const found = [];
    for (const [a, rx] of ACTIONS) for (const m of t.matchAll(rx)) {
      if (a === 'sell' && /^закрыти/.test(m[0]) && /цен[а-я]*\s*$/.test(t.slice(0, m.index))) continue; // «цена закрытия»
      if (!found.some(f => m.index < f.end && m.index + m[0].length > f.at)) found.push({ a, at: m.index, end: m.index + m[0].length });
    }
    return found.sort((x, y) => x.at - y.at);
  }

  /* Главное: текст → { set: настройки, rules: { buy, sell, short, cover }, err }. rules нет, если условий в тексте нет. */
  function read(text) {
    const s = { t: ' ' + text.toLowerCase().replace(/ё/g, 'е').replace(/[−–—]/g, '-').replace(/(\d)\s*-\s*(?=\d)/g, '$1 ').replace(/[«»"!?()]+/g, m => (/[()]/.test(m) ? m : ' ')).replace(/\s+/g, ' ') + ' ' };
    const set = settings(s), t = s.t.replace(/[;\n]|\.(?!\d)/g, ' , '), ctx = { last: null }, acts = actions(t), rules = {};
    const add = (a, seg) => {
      const r = conditions(seg, a === 'buy' || a === 'cover' ? 1 : -1, ctx);
      if (r.mirror) rules[a] = rules[a] || 'mirror'; else if (r.list.length) rules[a] = Array.isArray(rules[a]) ? rules[a].concat(r.list) : r.list;
    };
    if (!acts.length) { const r = conditions(t, 1, ctx); if (r.list.length) rules.buy = r.list; }
    else {
      const head = t.slice(0, acts[0].at), first = conditions(head, 1, { last: null }).list.length > 0;
      const tail = conditions(t.slice(acts[acts.length - 1].end), 1, { last: null });
      if (first && !(acts.length === 1 && tail.list.length)) acts.forEach((x, i) => add(x.a, t.slice(i ? acts[i - 1].end : 0, x.at)));
      if (!first || acts.length === 1 || tail.list.length) acts.forEach((x, i) => { if (!first || i === acts.length - 1) add(x.a, t.slice(x.end, acts[i + 1] ? acts[i + 1].at : t.length)); });
      if (first && acts.length === 1 && tail.list.length) add({ sell: 'buy', cover: 'short' }[acts[0].a] || acts[0].a, head); // «отскок от нижней, продавай на верхней»: до слова «продавай» описан вход
    }
    // словами «продавай» и «шорт» без условия просят обратное правило
    for (const x of acts) if (!rules[x.a] && ['short', 'sell', 'cover'].includes(x.a) && (rules.buy || rules.short)) rules[x.a] = 'mirror';
    const mirror = l => l.map(flip), arr = x => (Array.isArray(x) ? x : null);
    if (!arr(rules.buy) && arr(rules.short) && rules.buy) rules.buy = mirror(rules.short);
    if (!arr(rules.buy) && !arr(rules.short) && arr(rules.sell)) { rules.buy = mirror(rules.sell); set.added = 'buy'; }
    for (const [a, from] of [['short', 'buy'], ['sell', 'buy'], ['cover', 'short']]) if (rules[a] === 'mirror') rules[a] = arr(rules[from]) ? mirror(rules[from]) : null;
    if (set.rr) { if (set.sl) set.tp = { v: +(set.sl.v * set.rr).toFixed(4), u: set.sl.u }; }
    const has = arr(rules.buy) || arr(rules.short);
    return { set, rules: has ? rules : null };
  }

  /* Достраивает стратегию: выход, если его не назвали, и шорт как зеркало покупки. */
  function complete(rules, { dir, hasStops }) {
    const r = { ...rules }, notes = [], exitOf = l => { const x = l.filter(c => c.t === 'x' || (c.t === 'ev' && !c.e.still)); return (x.length ? x.slice(0, 1) : l.filter(c => !(c.t === 'ev' && c.e.still) && !(c.a && c.a.kind === 'adx')).slice(0, 1)).map(flip); };
    if (dir !== 'long' && !r.short && r.buy) { r.short = r.buy.map(flip); notes.push(`шорт — зеркально: ${sayAll(r.short)}`); }
    if (dir !== 'short' && !r.buy && r.short && dir === 'both') { r.buy = r.short.map(flip); notes.push(`лонг — зеркально: ${sayAll(r.buy)}`); }
    if (dir === 'long') { r.short = r.cover = null; } if (dir === 'short') { if (!r.cover && r.sell && r.buy) r.cover = r.sell.map(flip); r.buy = r.sell = null; }
    if (r.buy && !r.sell && !hasStops && !r.short) { r.sell = exitOf(r.buy); if (r.sell.length) notes.push(`выход вы не указали, взят обратный сигнал: ${sayAll(r.sell)}`); }
    if (r.short && !r.cover && !r.buy) { if (!hasStops) { r.cover = exitOf(r.short); if (r.cover.length) notes.push(`выход вы не указали, взят обратный сигнал: ${sayAll(r.cover)}`); } }
    if (r.short && r.buy && r.sell && !r.cover) r.cover = r.sell.map(flip);
    for (const a of ['sell', 'cover']) if (r[a] && !r[a].length) r[a] = null;
    return { rules: r, notes };
  }

  /* Скрипт стратегии по правилам: его видно на странице и можно править. */
  function script(r, title) {
    const defs = new Map(), plots = new Map(), all = ['buy', 'sell', 'short', 'cover'].flatMap(a => r[a] || []);
    const def = o => { if (o.needs) def(o.needs); if (o.tuple) defs.set(o.tuple, o.tuple); else if (o.code && o.code !== o.name) defs.set(o.name, `${o.name} = ${o.code}`); if (!['num', 'price'].includes(o.kind)) plots.set(o.name, o.label); };
    for (const c of all) { if (c.t === 'ev') { if (c.e.tuple) { defs.set(c.e.tuple, c.e.tuple); plots.set(c.e.plot, c.e.plotName); } } else { def(c.a); def(c.b); } }
    const out = ['//@version=5', `strategy("${title.replace(/["\\]/g, '')}", overlay=true)`, ...defs.values(), ''];
    const NAME = { buy: 'buySignal', sell: 'exitLong', short: 'shortSignal', cover: 'exitShort' };
    for (const a in NAME) if (r[a]) out.push(`${NAME[a]} = ${codeAll(r[a])}`);
    out.push('');
    if (r.sell) out.push('if exitLong', '    strategy.close("Long")'); if (r.cover) out.push('if exitShort', '    strategy.close("Short")');
    if (r.buy) out.push('if buySignal', '    strategy.entry("Long", strategy.long)'); if (r.short) out.push('if shortSignal', '    strategy.entry("Short", strategy.short)');
    out.push('', ...[...plots].map(([n, l]) => `plot(${n}, "${l}")`));
    return out.join('\n');
  }
  function describe(r) {
    const out = [];
    if (r.buy) out.push('Покупка: ' + sayAll(r.buy)); if (r.sell) out.push('Продажа: ' + sayAll(r.sell));
    if (r.short) out.push('Шорт: ' + sayAll(r.short)); if (r.cover) out.push('Выход из шорта: ' + sayAll(r.cover));
    return out;
  }

  /* Делит вставленное на слова и код: код начинается с первой строки, похожей на скрипт. */
  function splitCode(text) {
    const lines = text.split('\n'), code = /^\s*(\/\/\s*@version|(indicator|study|strategy)\s*\(|(var\s+)?[A-Za-z_]\w*\s*(:?=)\s*\S|\[[\w\s,]+\]\s*=|plot(shape|char)?\s*\(|if\s+[\w(]+.*$(?![а-я])|strategy\.\w+\s*\()/;
    const at = lines.findIndex(l => code.test(l) && !/^\s*[а-яё]/i.test(l));
    const strong = /@version|\b(ta|strategy|input|math)\.\w+\s*\(|\b(indicator|study|strategy|plot|plotshape|sma|ema|rsi|crossover)\s*\(/.test(text);
    return at < 0 || !strong ? { words: text, code: '' } : { words: lines.slice(0, at).join('\n').replace(/```\w*/g, '').trim(), code: lines.slice(at).join('\n').replace(/```[\s\S]*$/, '') };
  }

  const api = { read, complete, script, describe, phrase: sayAll, splitCode, COINS: COINS.map(c => c[0]) };
  if (typeof module !== 'undefined') module.exports = api; else root.Prompt = api;
})(typeof window === 'undefined' ? {} : window);
