import { icon } from './icons.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// 간단한 DOM 빌더: h('div.cls#id', {props}, ...children)
export function h(tag, props, ...kids) {
  let t = tag, cls = [], id = null;
  const m = tag.match(/^([a-z0-9-]+)?((?:[.#][^.#]+)*)$/i);
  if (m) {
    t = m[1] || 'div';
    (m[2].match(/[.#][^.#]+/g) || []).forEach(x => x[0] === '.' ? cls.push(x.slice(1)) : (id = x.slice(1)));
  }
  const el = document.createElement(t);
  if (cls.length) el.className = cls.join(' ');
  if (id) el.id = id;
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) { kids.unshift(props); props = null; }
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className += (el.className ? ' ' : '') + v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, v);
    }
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}

export function iconEl(name, cls) {
  const t = document.createElement('template');
  t.innerHTML = icon(name, cls);
  return t.content.firstChild;
}

export function ibtn(name, label, onClick, opts = {}) {
  const b = h('button.ib' + (opts.cls ? '.' + opts.cls : ''), { 'aria-label': label, title: label, onclick: onClick });
  b.append(iconEl(name, opts.small ? 's' : ''));
  if (opts.text) b.append(h('span', opts.text));
  return b;
}

const root = () => document.getElementById('layer-root');

// ---------- 뒤로가기 스택 ----------
const backStack = [];
export function pushBack(fn) { backStack.push(fn); return () => { const i = backStack.indexOf(fn); if (i >= 0) backStack.splice(i, 1); }; }
export function popBack() { const fn = backStack.pop(); if (fn) { fn(); return true; } return false; }
export function hasOverlay() { return backStack.length > 0; }

// ---------- 토스트 ----------
let toastWrap;
export function toast(msg, opts = {}) {
  if (!toastWrap) { toastWrap = h('div.toast-wrap'); document.body.append(toastWrap); }
  const t = h('div.toast', h('span', msg));
  if (opts.action) {
    t.append(h('button', { onclick: () => { opts.action.fn(); done(); } }, opts.action.label));
  }
  toastWrap.append(t);
  let gone = false;
  const done = () => {
    if (gone) return; gone = true;
    t.classList.add('out');
    setTimeout(() => t.remove(), 220);
    opts.onDone && opts.onDone();
  };
  setTimeout(done, opts.ms || (opts.action ? 5000 : 2200));
  return done;
}

// ---------- 팝오버 ----------
let openPop = null;
export function closePopover() { if (openPop) openPop.close(); }
export function popover(anchor, content, opts = {}) {
  const anchorRect = anchor.getBoundingClientRect();
  if (openPop) {
    const same = openPop.anchor === anchor;
    openPop.close();
    if (same && !opts.force) return null;
  }
  const catcher = h('div.pop-catch');
  const pop = h('div.pop' + (opts.cls ? '.' + opts.cls : ''));
  pop.append(content);
  root().append(catcher, pop);
  let closed = false;
  const unBack = pushBack(() => close());
  function close() {
    if (closed) return; closed = true;
    unBack();
    catcher.remove(); pop.remove();
    if (openPop === api) openPop = null;
    anchor && anchor.classList && anchor.classList.remove('pop-open');
    opts.onClose && opts.onClose();
  }
  catcher.addEventListener('pointerdown', e => { e.preventDefault(); close(); });
  const api = { el: pop, close, anchor, place };
  openPop = api;
  anchor && anchor.classList && anchor.classList.add('pop-open');
  function place() {
    const r = anchor.isConnected ? anchor.getBoundingClientRect() : anchorRect;
    const pw = pop.offsetWidth, ph = pop.offsetHeight;
    const vw = innerWidth, vh = innerHeight, m = 8;
    let x, y;
    const side = opts.side || 'bottom';
    if (side === 'right') { x = r.right + m; y = r.top; }
    else if (side === 'left') { x = r.left - pw - m; y = r.top; }
    else if (side === 'top') { x = r.left + r.width / 2 - pw / 2; y = r.top - ph - m; }
    else { x = opts.align === 'start' ? r.left : (opts.align === 'center' ? r.left + r.width / 2 - pw / 2 : r.right - pw); y = r.bottom + m; }
    if (side === 'right' && x + pw > vw - m) x = r.left - pw - m;
    if (side === 'left' && x < m) x = r.right + m;
    x = Math.max(m, Math.min(x, vw - pw - m));
    y = Math.max(m, Math.min(y, vh - ph - m));
    pop.style.left = x + 'px'; pop.style.top = y + 'px';
  }
  place();
  requestAnimationFrame(place);
  return api;
}

export function menu(anchor, items, opts = {}) {
  const el = h('div.menu');
  let api;
  for (const it of items) {
    if (it === '-') { el.append(h('div.msep')); continue; }
    if (!it) continue;
    const b = h('button' + (it.danger ? '.danger' : ''), { onclick: () => { api.close(); it.fn && it.fn(); }, disabled: it.disabled });
    if (it.icon) b.append(iconEl(it.icon, 's'));
    b.append(h('span', it.label));
    if (it.right) b.append(h('span.mr', it.right));
    el.append(b);
  }
  api = popover(anchor, el, { cls: 'menu-pop', side: opts.side || 'bottom', align: opts.align, force: true });
  if (api) api.el.style.padding = '0';
  return api;
}

// ---------- 모달 ----------
export function modal({ title, body, actions = [], cls = '', onClose, closable = true, headRight }) {
  const back = h('div.modal-back');
  const m = h('div.modal' + (cls ? '.' + cls.split(' ').join('.') : ''));
  const head = h('div.modal-h', h('h3', title || ''));
  const hr = h('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } });
  if (headRight) hr.append(headRight);
  if (closable) hr.append(ibtn('close', '닫기', () => close()));
  head.append(hr);
  const b = h('div.modal-b');
  if (body) b.append(body);
  const f = h('div.modal-f');
  m.append(head, b, f);
  back.append(m);
  root().append(back);
  let closed = false;
  const unBack = pushBack(() => { if (closable) close(); });
  back.addEventListener('pointerdown', e => { if (e.target === back && closable) { e.preventDefault(); close(); } });
  function close(v) {
    if (closed) return; closed = true;
    unBack(); back.remove();
    onClose && onClose(v);
  }
  function setActions(acts) {
    f.innerHTML = '';
    f.hidden = !acts.length;
    for (const a of acts) {
      if (a === 'spacer') { f.append(h('div.spacer')); continue; }
      const btn = h('button.btn' + (a.primary ? '.primary' : '') + (a.danger ? '.danger' : '') + (a.ghost ? '.ghost' : ''),
        { onclick: () => a.fn ? a.fn(api) : close(), disabled: a.disabled });
      if (a.icon) btn.append(iconEl(a.icon, 's'));
      btn.append(a.label);
      a.ref && a.ref(btn);
      f.append(btn);
    }
  }
  setActions(actions);
  const api = { el: m, body: b, foot: f, close, setActions, setTitle: t => head.querySelector('h3').textContent = t };
  return api;
}

export function confirmDialog(msg, { title = '확인', ok = '확인', danger = false, cancel = '취소' } = {}) {
  return new Promise(res => {
    let v = false;
    const md = modal({
      title, body: h('div', { style: { fontSize: '14px', lineHeight: '1.6', color: 'var(--text-2)', paddingBottom: '6px' } }, msg),
      actions: [{ label: cancel, fn: () => md.close() }, { label: ok, primary: !danger, danger, fn: () => { v = true; md.close(); } }],
      onClose: () => res(v),
    });
  });
}

export function promptDialog(title, value = '', { ok = '확인', placeholder = '', maxLength = 60 } = {}) {
  return new Promise(res => {
    let v = null;
    const inp = h('input.input', { value, placeholder, maxlength: maxLength });
    const md = modal({
      title, body: h('div.field', inp),
      actions: [{ label: '취소', fn: () => md.close() }, { label: ok, primary: true, fn: () => { v = inp.value.trim(); md.close(); } }],
      onClose: () => res(v),
    });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { v = inp.value.trim(); md.close(); } });
    setTimeout(() => { inp.focus(); inp.select(); }, 60);
  });
}

// ---------- 컨트롤 ----------
export function switchEl(on, onChange) {
  const s = h('button.switch' + (on ? '.on' : ''), { role: 'switch' });
  s.addEventListener('click', () => { on = !on; s.classList.toggle('on', on); onChange(on); });
  s.set = v => { on = v; s.classList.toggle('on', v); };
  return s;
}
export function toggleRow(label, sub, on, onChange) {
  return h('div.row', h('div.rl', label, sub ? h('small', sub) : null), switchEl(on, onChange));
}
export function seg(options, value, onChange) {
  const el = h('div.seg');
  const btns = options.map(o => {
    const b = h('button' + (o.value === value ? '.on' : ''), { onclick: () => { value = o.value; btns.forEach(x => x.classList.toggle('on', x === b)); onChange(o.value); } });
    if (o.icon) b.append(iconEl(o.icon, 's'));
    if (o.label) b.append(o.label);
    if (o.icon && o.label) { b.style.display = 'flex'; b.style.alignItems = 'center'; b.style.justifyContent = 'center'; b.style.gap = '6px'; }
    return b;
  });
  el.append(...btns);
  el.set = v => { value = v; btns.forEach((b, i) => b.classList.toggle('on', options[i].value === v)); };
  return el;
}
export function rangeRow(label, { min, max, step = 1, value, fmt = v => v, onInput, onChange }) {
  const val = h('span.rv', fmt(value));
  const inp = h('input', { type: 'range', min, max, step, value });
  inp.addEventListener('input', () => { val.textContent = fmt(+inp.value); onInput && onInput(+inp.value); });
  inp.addEventListener('change', () => onChange && onChange(+inp.value));
  const el = h('div.range-row', h('span.rl', label), val, inp);
  el.set = v => { inp.value = v; val.textContent = fmt(v); };
  return el;
}
export function stepper(value, { min = 1, max = 99, fmt = v => v, onChange }) {
  const sp = h('span', fmt(value));
  const set = v => { value = Math.max(min, Math.min(max, v)); sp.textContent = fmt(value); onChange(value); };
  const el = h('div.stepper', h('button', { onclick: () => set(value - 1) }, '−'), sp, h('button', { onclick: () => set(value + 1) }, '+'));
  el.set = v => { value = v; sp.textContent = fmt(v); };
  return el;
}

// 파일 선택
export function pickFiles({ accept = 'image/*', multiple = false } = {}) {
  return new Promise(res => {
    const inp = h('input', { type: 'file', accept, multiple, style: { display: 'none' } });
    let done = false;
    inp.addEventListener('change', () => { done = true; res([...inp.files]); inp.remove(); });
    inp.addEventListener('cancel', () => { if (!done) { done = true; res([]); } inp.remove(); });
    document.body.append(inp);
    inp.click();
  });
}

export function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}
export function fmtDate(t) {
  const d = new Date(t), now = new Date();
  const same = d.toDateString() === now.toDateString();
  if (same) return `오늘 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
}
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));
