const KEY = 'hancut.settings.v1';

const DEFAULTS = {
  theme: 'light',            // light | dark
  fullscreen: true,
  leftHanded: false,
  fingerDraw: 'auto',        // auto | on | off
  penButton: 'eraser',       // eraser | eyedrop | none
  twoFingerUndo: true,
  allowRotate: true,
  pressureCurve: 'normal',   // soft | normal | firm
  quickShape: true,
  captureSound: true,
  captureHaptic: true,
  afterCapture: 'keep',      // keep | clear
  autoNextRef: true,
  apiKey: '',
  model: 'gemini-3.1-flash-image',
  customModel: '',
  brushes: {},               // 브러시별 크기/불투명도
  tool: 'brush',
  brush: 'pen',
  color: '#1d1c1a',
  recentColors: [],
  customColors: [],
  fill: { tolerance: 24, sampleAll: true, grow: 2 },
  shape: { kind: 'line', filled: false },
  select: { mode: 'lasso' },
  eraser: { size: 30, opacity: 1, mode: 'pixel' },
  timelineCollapsed: false,
  showGrid: false,
  penDouble: 'undo',         // undo | redo | eraser | prevtool | prevcolor | none
  hlChisel: true,
  gradient: { on: false, stops: ['#ff4d6d', '#ffd23f'], span: 700 },
  quick: ['#1d1c1a', '#d7322a', '#2f6fe4', '#3f9d58'],
  chatModel: 'gemini-2.5-flash',
  chatSpeak: false,
  chatSeeCanvas: true,
  webCollapsed: false,
  chatAutoSend: true,
  bookmarks: [],
  autoUpdate: true,
  lastUpdateCheck: 0,
  skipVersion: 0,
};

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return deepMerge(structuredClone(DEFAULTS), JSON.parse(raw));
  } catch (e) { /* 무시 */ }
  return structuredClone(DEFAULTS);
}
function deepMerge(a, b) {
  for (const k in b) {
    if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) deepMerge(a[k], b[k]);
    else a[k] = b[k];
  }
  return a;
}

export const settings = load();
let t = null;
export function saveSettings() {
  clearTimeout(t);
  t = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (e) { /* 무시 */ } }, 200);
}
export function flushSettings() {
  clearTimeout(t);
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (e) { /* 무시 */ }
}

export const MODELS = [
  { id: 'gemini-3.1-flash-image', name: 'Nano Banana 2 (3.1 Flash Image)', note: '기본 추천 · 여러 장 참고 가능' },
  { id: 'gemini-3-pro-image', name: 'Nano Banana Pro (3 Pro Image)', note: '가장 정교함 · 느리고 비쌈' },
  { id: 'gemini-3.1-flash-lite-image', name: 'Nano Banana 2 Lite', note: '가장 빠르고 저렴' },
  { id: 'gemini-2.5-flash-image', name: 'Nano Banana (2.5 Flash Image)', note: '이전 모델' },
  { id: 'custom', name: '직접 입력', note: '' },
];
export function currentModel() {
  return settings.model === 'custom' ? (settings.customModel || '').trim() : settings.model;
}

export function applyTheme() {
  document.documentElement.classList.toggle('dark', settings.theme === 'dark');
  document.body.classList.toggle('left-handed', !!settings.leftHanded);
}
