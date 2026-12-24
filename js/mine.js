/* Свои индикаторы: загрузка файлом или текстом, хранение в браузере, расчёт линий и сигналов для графика. Общее для обеих страниц. */
(function () {
  'use strict';
  const { store } = Common, COLORS = ['c', 'd', 'e', 'f'], $ = id => document.getElementById(id), MAX = 20, LONGEST = 200000;
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  let list = store.get('inds', []), change = () => {}, notes = {}, legend = {}, edit = null, box; const progs = new Map();
  if (!Array.isArray(list)) list = [];
  const save = () => store.set('inds', list), newId = () => 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);

  /* После удаления тестера: свой скрипт человека переезжает в индикаторы, остальное от убранных функций стирается, ключ модели тоже. */
  (function leftovers() {
    const old = store.get('tester', null);
    if (old && typeof old.code === 'string' && old.code.trim() && !old.rules && !list.some(x => x.code === old.code)) { list.push({ id: newId(), name: 'Скрипт из тестера', code: old.code, on: false }); save(); }
    try { for (const k of ['ai', 'tester', 'voice', 'search', 'findBy']) localStorage.removeItem('fitil.' + k); sessionStorage.removeItem('fitil.ai'); } catch { /* приватный режим */ }
  })();

  function prog(x) { let p = progs.get(x.id); if (!p || p.code !== x.code) progs.set(x.id, p = { code: x.code, prog: Script.compile(x.code) }); return p.prog; }

  /* Считает включённые индикаторы на закрытых свечах k. */
  function compute(k, o) {
    const out = { over: [], panes: [], marks: [] }; notes = {}; legend = {}; let n = 0;
    if (k.length < 2) { draw(); return out; }
    for (const x of list) {
      if (!x.on) continue;
      try {
        const s = Script.study(prog(x), k, o), paint = (p, own) => { const color = own || COLORS[n++] || 'ink2'; (legend[x.id] = legend[x.id] || []).push([color, p.title || 'линия']); return { v: p.v, title: p.title, color }; };
        for (const p of s.over) out.over.push(paint(p));
        if (s.pane.length) { if (out.panes.length < 2) out.panes.push({ title: x.name, items: s.pane.map((p, i) => paint(p, ['a', 'b', 'ink2'][i])), lines: s.lines }); else notes[x.id] = 'Под графиком помещаются два индикатора. Выключите один из них.'; }
        for (const [set, side] of [[s.buy, 'buy'], [s.sell, 'sell']]) for (const i of set) out.marks.push({ i, side, own: true });
      } catch (e) { notes[x.id] = e instanceof Script.ScriptError ? e.message : 'Индикатор сломался: ' + e.message; if (!(e instanceof Script.ScriptError)) console.error(e); }
    }
    draw(); return out;
  }

  // ---------- список и загрузка ----------
  let ui = {};
  function mount(id, onChange) {
    box = $(id); change = onChange;
    ui.rows = el('div', { className: 'ind-rows' });
    ui.file = el('input', { type: 'file', accept: '.pine,.txt,.pinescript,text/plain', hidden: true, id: 'indFile' });
    ui.name = el('input', { id: 'indName', autocomplete: 'off', maxLength: 60, placeholder: 'Например, мой тренд' });
    ui.code = el('textarea', { id: 'indCode', rows: 8, spellcheck: false, className: 'code', placeholder: '//@version=5\nindicator("Мой индикатор", overlay=true)\nplot(ta.ema(close, 50))' }); ui.code.setAttribute('autocapitalize', 'off');
    ui.msg = el('p', { className: 'msg', id: 'indMsg' }); ui.msg.setAttribute('role', 'status');
    ui.ready = el('select', { id: 'indReady' }, el('option', { value: '', textContent: 'Добавить готовый…' }), ...Strategy.READY.map(r => el('option', { value: r.id, textContent: r.name })));
    const pick = el('button', { type: 'button', className: 'ghost', textContent: 'Выбрать файл', onclick: () => ui.file.click() });
    ui.cancel = el('button', { type: 'button', className: 'ghost', textContent: 'Отмена', onclick: () => show(false) });
    ui.form = el('form', { id: 'indForm', hidden: true, onsubmit: submit }, el('label', { htmlFor: 'indName', textContent: 'Название' }), ui.name, el('label', { htmlFor: 'indCode', textContent: 'Скрипт на Pine Script: вставьте текст или выберите файл' }), ui.code, el('div', { className: 'controls' }, el('button', { type: 'submit', className: 'primary', id: 'indSave', textContent: 'Сохранить индикатор' }), pick, ui.cancel),
      el('p', { className: 'note', textContent: 'Скопируйте код индикатора из редактора Pine в TradingView. Понимаются версии 4 и 5: основные функции ta.*, math.*, array.*, условия, циклы, свои функции. Данные с других таймфреймов (security) и свои типы не поддерживаются.' }));
    ui.add = el('button', { type: 'button', className: 'ghost', id: 'indAdd', textContent: 'Загрузить свой индикатор', onclick: () => { edit = null; ui.name.value = ui.code.value = ''; say(''); show(true); } });
    ui.file.onchange = async () => {
      const f = ui.file.files[0]; ui.file.value = ''; if (!f) return;
      if (f.size > LONGEST) { say('Файл слишком большой для скрипта.', true); return; }
      ui.code.value = await f.text(); if (!ui.name.value) ui.name.value = f.name.replace(/\.[^.]+$/, '').slice(0, 60); say(`Файл «${f.name}» прочитан. Нажмите «Сохранить индикатор».`);
    };
    ui.ready.onchange = () => { const r = Strategy.READY.find(x => x.id === ui.ready.value); ui.ready.value = ''; if (!r) return; const had = list.find(x => x.code === r.code); if (had) had.on = true; else if (list.length < MAX) list.push({ id: newId(), name: r.name, code: r.code, on: true }); else { say(`Можно хранить до ${MAX} индикаторов. Удалите лишний.`, true); return; } say(''); save(); change(); };
    box.replaceChildren(ui.rows, el('div', { className: 'controls' }, ui.add, ui.ready), ui.form, ui.file, ui.msg); draw();
    addEventListener('storage', e => { if (e.key === 'fitil.inds') { list = store.get('inds', []); change(); } });
  }
  const show = on => { ui.form.hidden = !on; ui.add.hidden = ui.ready.hidden = on; if (on) ui.name.focus(); };
  const say = (t, err) => { ui.msg.textContent = t; ui.msg.className = 'msg' + (err ? ' err' : ''); };
  function submit(e) {
    e.preventDefault(); const code = ui.code.value.trim(); if (!code) { say('Вставьте скрипт или выберите файл.', true); return; }
    if (code.length > LONGEST) { say('Скрипт слишком длинный.', true); return; }
    let p; try { p = Script.compile(code); } catch (x) { if (!(x instanceof Script.ScriptError)) console.error(x); say(x.message, true); return; }
    const name = ui.name.value.trim() || p.info.title || 'Мой индикатор', old = list.find(x => x.id === edit);
    if (!old && list.length >= MAX) { say(`Можно хранить до ${MAX} индикаторов. Удалите лишний.`, true); return; }
    if (old) Object.assign(old, { name, code, on: true }); else list.push({ id: newId(), name, code, on: true });
    edit = null; save(); show(false); say(`Индикатор «${name}» добавлен на график.`); change();
  }
  function draw() {
    if (!box) return;
    ui.rows.replaceChildren(...list.map(x => {
      const on = el('input', { type: 'checkbox', checked: x.on, onchange: e => { x.on = e.target.checked; save(); change(); } });
      const keys = el('span', { className: 'note' }); for (const [c, t] of legend[x.id] || []) keys.append(el('i', { className: 'key ' + c }), t + ' ');
      const row = el('div', { className: 'ind-row' }, el('label', { className: 'check' }, on, el('span', { textContent: x.name })), keys,
        el('button', { type: 'button', className: 'link-btn', textContent: 'Изменить', onclick: () => { edit = x.id; ui.name.value = x.name; ui.code.value = x.code; say(''); show(true); } }),
        el('button', { type: 'button', className: 'link-btn', textContent: 'Удалить', onclick: () => { if (!confirm(`Удалить индикатор «${x.name}»?`)) return; list = list.filter(y => y !== x); progs.delete(x.id); save(); change(); } }));
      if (notes[x.id]) row.append(el('p', { className: 'msg err', textContent: notes[x.id] })); return row;
    }));
  }
  window.Mine = { mount, compute, list: () => list };
})();
