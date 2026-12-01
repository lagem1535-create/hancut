import { h, iconEl } from './ui.js';
import { settings, saveSettings } from './settings.js';

export const PALETTE = [
  '#1d1c1a', '#4a4845', '#8a8780', '#c9c6bf', '#ffffff', '#6b4a32', '#a8714a', '#e8c39e',
  '#d7322a', '#ef6b3a', '#f4a53b', '#f6d548', '#9ccb4a', '#3f9d58', '#1f7a6e', '#3bb3c9',
  '#2f6fe4', '#2a3f9a', '#6c4bd1', '#b24fc4', '#e65aa0', '#f2a7b8', '#fbe3c6', '#cfe6f7',
];

export function hexToRgb(hex) {
  let s = hex.replace('#', '');
  if (s.length === 3) s = s.split('').map(c => c + c).join('');
  const n = parseInt(s.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}
export function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let hh = 0;
  if (d) {
    if (mx === r) hh = ((g - b) / d) % 6;
    else if (mx === g) hh = (b - r) / d + 2;
    else hh = (r - g) / d + 4;
    hh *= 60; if (hh < 0) hh += 360;
  }
  return [hh, mx ? d / mx : 0, mx];
}
export function hsvToRgb(hh, s, v) {
  const c = v * s, x = c * (1 - Math.abs((hh / 60) % 2 - 1)), m = v - c;
  let r, g, b;
  if (hh < 60) [r, g, b] = [c, x, 0];
  else if (hh < 120) [r, g, b] = [x, c, 0];
  else if (hh < 180) [r, g, b] = [0, c, x];
  else if (hh < 240) [r, g, b] = [0, x, c];
  else if (hh < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

export function pushRecent(hex) {
  const r = settings.recentColors.filter(c => c !== hex);
  r.unshift(hex);
  settings.recentColors = r.slice(0, 8);
  saveSettings();
}

// 색 선택 패널
export function colorPicker(initial, onChange) {
  let [hh, s, v] = rgbToHsv(...hexToRgb(initial));
  const el = h('div.cp');
  const svBox = h('div.cp-sv');
  const svCanvas = h('canvas', { width: 284, height: 170 });
  const svKnob = h('div.cp-knob');
  svBox.append(svCanvas, svKnob);
  const hue = h('div.cp-hue');
  const hueKnob = h('div.cp-knob');
  hue.append(hueKnob);
  const prev = h('div.cp-prev');
  const hexIn = h('input.input', { value: initial.toUpperCase(), maxlength: 7, spellcheck: 'false' });
  const row = h('div.cp-row', prev, hexIn);

  const swatchSec = (title, list, opts = {}) => {
    const grid = h('div.swatches');
    for (const c of list) {
      const sw = h('button.sw', { style: { background: c }, 'aria-label': c, onclick: () => setHex(c, true) });
      if (opts.removable) {
        let t;
        sw.addEventListener('pointerdown', () => { t = setTimeout(() => { settings.customColors = settings.customColors.filter(x => x !== c); saveSettings(); sw.remove(); }, 650); });
        sw.addEventListener('pointerup', () => clearTimeout(t));
        sw.addEventListener('pointerleave', () => clearTimeout(t));
      }
      grid.append(sw);
    }
    if (opts.add) {
      const add = h('button.sw.add', { 'aria-label': '현재 색 저장', onclick: () => {
        const c = cur();
        if (!settings.customColors.includes(c)) { settings.customColors.push(c); saveSettings(); }
        const sw = h('button.sw', { style: { background: c }, onclick: () => setHex(c, true) });
        grid.insertBefore(sw, add);
      } });
      add.append(iconEl('plus', 's'));
      grid.append(add);
    }
    return h('div.sec', h('div.sec-t', title), grid);
  };

  el.append(svBox, hue, row);
  if (settings.recentColors.length) el.append(swatchSec('최근', settings.recentColors));
  el.append(swatchSec('기본 색', PALETTE));
  el.append(swatchSec('내 색 (길게 눌러 삭제)', settings.customColors, { add: true, removable: true }));

  const cur = () => rgbToHex(...hsvToRgb(hh, s, v));
  function drawSV() {
    const c = svCanvas.getContext('2d');
    const W = svCanvas.width, H = svCanvas.height;
    c.fillStyle = `hsl(${hh},100%,50%)`; c.fillRect(0, 0, W, H);
    const g1 = c.createLinearGradient(0, 0, W, 0); g1.addColorStop(0, '#fff'); g1.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = g1; c.fillRect(0, 0, W, H);
    const g2 = c.createLinearGradient(0, 0, 0, H); g2.addColorStop(0, 'rgba(0,0,0,0)'); g2.addColorStop(1, '#000');
    c.fillStyle = g2; c.fillRect(0, 0, W, H);
  }
  function sync(emit) {
    const hex = cur();
    svKnob.style.left = (s * 100) + '%';
    svKnob.style.top = ((1 - v) * 100) + '%';
    svKnob.style.background = hex;
    hueKnob.style.left = (hh / 360 * 100) + '%';
    hueKnob.style.background = `hsl(${hh},100%,50%)`;
    prev.style.background = hex;
    if (document.activeElement !== hexIn) hexIn.value = hex.toUpperCase();
    if (emit) onChange(hex);
  }
  function setHex(hex, emit) {
    const [r, g, b] = hexToRgb(hex);
    const [nh, ns, nv] = rgbToHsv(r, g, b);
    if (ns > 0.001 && nv > 0.001) hh = nh;
    s = ns; v = nv;
    drawSV(); sync(emit);
  }
  const drag = (target, fn) => {
    target.addEventListener('pointerdown', e => {
      target.setPointerCapture(e.pointerId);
      fn(e);
      const mv = ev => fn(ev);
      const up = () => { target.removeEventListener('pointermove', mv); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up); };
      target.addEventListener('pointermove', mv);
      target.addEventListener('pointerup', up);
      target.addEventListener('pointercancel', up);
    });
  };
  drag(svBox, e => {
    const r = svBox.getBoundingClientRect();
    s = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    v = 1 - Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    sync(true);
  });
  drag(hue, e => {
    const r = hue.getBoundingClientRect();
    hh = Math.max(0, Math.min(359.9, (e.clientX - r.left) / r.width * 360));
    drawSV(); sync(true);
  });
  hexIn.addEventListener('input', () => {
    const t = hexIn.value.trim();
    if (/^#?[0-9a-f]{6}$/i.test(t)) setHex(t[0] === '#' ? t : '#' + t, true);
  });
  drawSV(); sync(false);
  el.setHex = hex => setHex(hex, false);
  return el;
}
