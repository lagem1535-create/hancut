// 대고 그리기 참고 이미지 다듬기: 배경 지우기 · 윤곽선만 남기기
import { h, toast } from './ui.js';
import { db } from './db.js';
import { saveProject, dropBlobUrl } from './store.js';
import { settings } from './settings.js';
import { callGemini, canvasToB64, blobToCanvas, knockoutWhite, keySetup } from './ai.js';

const toPng = c => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('변환 실패')), 'image/png'));

async function drawBlob(blob, maxSide, minSide = 0) {
  const bmp = await createImageBitmap(blob);
  const big = Math.max(bmp.width, bmp.height);
  // 작은 그림은 키워서 처리해야 윤곽선이 가늘고 깨끗하게 나온다
  const k = Math.min(Math.max(1, Math.min(3, minSide / big)), maxSide / big);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  const x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close && bmp.close();
  return c;
}

// 가장자리에서부터 배경색과 비슷한 영역만 지운다 (그림 속 같은 색은 남김)
export function cutBackground(c, tol) {
  const w = c.width, hh = c.height, x = c.getContext('2d', { willReadFrequently: true });
  const d = x.getImageData(0, 0, w, hh), p = d.data;
  const N = w * hh;
  // 이미 투명한 그림이면 건드리지 않음
  let clear = 0; for (let i = 3; i < p.length; i += 4 * 17) if (p[i] < 250) clear++;
  if (clear > (N / 17) * 0.05) return c;
  const br = [], bg = [], bb = [];
  const add = i => { br.push(p[i]); bg.push(p[i + 1]); bb.push(p[i + 2]); };
  for (let i = 0; i < w; i++) { add(i * 4); add(((hh - 1) * w + i) * 4); }
  for (let j = 0; j < hh; j++) { add(j * w * 4); add((j * w + w - 1) * 4); }
  const med = a => { a.sort((u, v) => u - v); return a[a.length >> 1]; };
  const R = med(br), G = med(bg), B = med(bb);
  const T = tol * 3;
  const dist = (i, r, g, b) => Math.abs(p[i] - r) + Math.abs(p[i + 1] - g) + Math.abs(p[i + 2] - b);
  const bgm = new Uint8Array(N);
  const q = new Int32Array(N); let qh = 0, qt = 0;
  const push = n => { if (!bgm[n]) { bgm[n] = 1; q[qt++] = n; } };
  const okSeed = n => dist(n * 4, R, G, B) <= T;
  for (let i = 0; i < w; i++) { if (okSeed(i)) push(i); if (okSeed((hh - 1) * w + i)) push((hh - 1) * w + i); }
  for (let j = 0; j < hh; j++) { if (okSeed(j * w)) push(j * w); if (okSeed(j * w + w - 1)) push(j * w + w - 1); }
  while (qh < qt) {
    const n = q[qh++], cx = n % w, cy = (n / w) | 0, ci = n * 4;
    const nb = [cx > 0 ? n - 1 : -1, cx < w - 1 ? n + 1 : -1, cy > 0 ? n - w : -1, cy < hh - 1 ? n + w : -1];
    for (const m of nb) {
      if (m < 0 || bgm[m]) continue;
      const mi = m * 4, db0 = dist(mi, R, G, B);
      if (db0 <= T || (db0 <= T * 2.4 && dist(mi, p[ci], p[ci + 1], p[ci + 2]) <= 16)) { bgm[m] = 1; q[qt++] = m; }
    }
  }
  // 경계 1px 부드럽게
  const out = new Uint8ClampedArray(N);
  for (let y = 0; y < hh; y++) for (let xx = 0; xx < w; xx++) {
    const n = y * w + xx;
    let s = 0, k = 0;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      const yy = y + oy, x2 = xx + ox; if (yy < 0 || x2 < 0 || yy >= hh || x2 >= w) { s += 1; k++; continue; }
      s += bgm[yy * w + x2]; k++;
    }
    out[n] = Math.round(255 * (1 - s / k));
  }
  // 알파: 배경은 0, 그림은 255, 경계만 부드럽게
  for (let n = 0; n < N; n++) p[n * 4 + 3] = bgm[n] ? 0 : Math.round(255 * Math.min(1, out[n] / 255 * 1.0 + 0.0)) > 0 ? 255 : 0;
  // 경계가 계단지지 않게 알파만 가볍게 흐림
  const al = new Float32Array(N); for (let n = 0; n < N; n++) al[n] = p[n * 4 + 3];
  for (let y = 0; y < hh; y++) for (let xx = 0; xx < w; xx++) {
    let s2 = 0, k = 0;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) { const yy = Math.min(hh - 1, Math.max(0, y + oy)), x2 = Math.min(w - 1, Math.max(0, xx + ox)); s2 += al[yy * w + x2]; k++; }
    p[(y * w + xx) * 4 + 3] = Math.round(s2 / k);
  }
  x.putImageData(d, 0, 0);
  return c;
}

// 윤곽선만 남기기 (투명한 곳은 그림의 테두리로 취급)
export function lineArt(c, strength, thick) {
  const w = c.width, hh = c.height, x = c.getContext('2d', { willReadFrequently: true });
  const d = x.getImageData(0, 0, w, hh), p = d.data, N = w * hh;
  const g = new Float32Array(N);
  // 알파가 있으면 그림 안쪽 색은 유지하고 바깥(투명)은 흰색으로 단단히 고정 → 테두리만 깨끗하게 잡힌다
  for (let n = 0; n < N; n++) { const a = p[n * 4 + 3] > 127 ? 1 : 0; g[n] = a ? (0.299 * p[n * 4] + 0.587 * p[n * 4 + 1] + 0.114 * p[n * 4 + 2]) : 255; }
  let b = new Float32Array(N);
  const at = (a, xx, y) => a[Math.min(hh - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, xx))];
  // JPEG 잡음에 속지 않게, 그림이 클수록 여러 번 흐려서 윤곽을 잡는다
  const passes = Math.max(2, Math.round(Math.max(w, hh) / 800));
  let src = g;
  for (let t = 0; t < passes; t++) {
    for (let y = 0; y < hh; y++) for (let xx = 0; xx < w; xx++)
      b[y * w + xx] = (at(src, xx - 1, y - 1) + 2 * at(src, xx, y - 1) + at(src, xx + 1, y - 1) + 2 * at(src, xx - 1, y) + 4 * at(src, xx, y) + 2 * at(src, xx + 1, y) + at(src, xx - 1, y + 1) + 2 * at(src, xx, y + 1) + at(src, xx + 1, y + 1)) / 16;
    src = b; b = new Float32Array(N);
  }
  b = src;
  // 소벨 → 얇게(최대값만 남기기) → 이력 임계값(강한 선에 이어진 약한 선만)
  const mag = new Float32Array(N), gxA = new Float32Array(N), gyA = new Float32Array(N); let mx = 1;
  for (let y = 0; y < hh; y++) for (let xx = 0; xx < w; xx++) {
    const gx = -at(b, xx - 1, y - 1) - 2 * at(b, xx - 1, y) - at(b, xx - 1, y + 1) + at(b, xx + 1, y - 1) + 2 * at(b, xx + 1, y) + at(b, xx + 1, y + 1);
    const gy = -at(b, xx - 1, y - 1) - 2 * at(b, xx, y - 1) - at(b, xx + 1, y - 1) + at(b, xx - 1, y + 1) + 2 * at(b, xx, y + 1) + at(b, xx + 1, y + 1);
    const n = y * w + xx; gxA[n] = gx; gyA[n] = gy; const m = Math.hypot(gx, gy); mag[n] = m; if (m > mx) mx = m;
  }
  const hist = new Uint32Array(256);
  for (let n = 0; n < N; n++) hist[Math.min(255, (mag[n] / mx * 255) | 0)]++;
  let acc = 0, p98 = mx; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= N * 0.985) { p98 = Math.max(mx * (i + 1) / 256, 1); break; } }
  const hi = p98 * (0.62 - strength * 0.0050), lo = hi * 0.45;
  const nms = new Uint8Array(N); // 0 없음, 1 약함, 2 강함
  for (let y = 1; y < hh - 1; y++) for (let xx = 1; xx < w - 1; xx++) {
    const n = y * w + xx, m = mag[n]; if (m < lo) continue;
    const ax = Math.abs(gxA[n]), ay = Math.abs(gyA[n]);
    let a1, a2;
    if (ay <= ax * 0.4142) { a1 = mag[n - 1]; a2 = mag[n + 1]; }
    else if (ay >= ax * 2.4142) { a1 = mag[n - w]; a2 = mag[n + w]; }
    else if (gxA[n] * gyA[n] > 0) { a1 = mag[n - w - 1]; a2 = mag[n + w + 1]; }
    else { a1 = mag[n - w + 1]; a2 = mag[n + w - 1]; }
    if (m >= a1 && m >= a2) nms[n] = m >= hi ? 2 : 1;
  }
  const keep = new Uint8Array(N), stack = new Int32Array(N); let sp = 0;
  for (let n = 0; n < N; n++) if (nms[n] === 2) { keep[n] = 1; stack[sp++] = n; }
  while (sp) {
    const n = stack[--sp], cx = n % w, cy = (n / w) | 0;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      const yy = cy + oy, x2 = cx + ox; if (yy < 0 || x2 < 0 || yy >= hh || x2 >= w) continue;
      const m = yy * w + x2; if (!keep[m] && nms[m] === 1) { keep[m] = 1; stack[sp++] = m; }
    }
  }
  // 아주 짧은 조각(잡음) 지우기
  const seen = new Uint8Array(N), comp = [];
  for (let n0 = 0; n0 < N; n0++) {
    if (!keep[n0] || seen[n0]) continue;
    comp.length = 0; sp = 0; stack[sp++] = n0; seen[n0] = 1;
    while (sp) {
      const n = stack[--sp]; comp.push(n); const cx = n % w, cy = (n / w) | 0;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        const yy = cy + oy, x2 = cx + ox; if (yy < 0 || x2 < 0 || yy >= hh || x2 >= w) continue;
        const m = yy * w + x2; if (keep[m] && !seen[m]) { seen[m] = 1; stack[sp++] = m; }
      }
    }
    if (comp.length < Math.max(8, Math.max(w, hh) / 60)) for (const n of comp) keep[n] = 0;
  }
  let al = new Float32Array(N);
  for (let n = 0; n < N; n++) al[n] = keep[n];
  for (let t = 0; t < thick; t++) {
    const nx = new Float32Array(N);
    for (let y = 0; y < hh; y++) for (let xx = 0; xx < w; xx++) {
      let m = 0;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) { const v = at(al, xx + ox, y + oy); if (v > m) m = v; }
      nx[y * w + xx] = m;
    }
    al = nx;
  }
  const sm = new Float32Array(N); // 가장자리를 부드럽게
  for (let y = 0; y < hh; y++) for (let xx = 0; xx < w; xx++) {
    let s2 = 0; for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) s2 += at(al, xx + ox, y + oy);
    sm[y * w + xx] = Math.min(1, s2 / 9 * 1.8);
  }
  for (let n = 0; n < N; n++) { p[n * 4] = 36; p[n * 4 + 1] = 52; p[n * 4 + 2] = 98; p[n * 4 + 3] = Math.round(sm[n] * 255); }
  x.putImageData(d, 0, 0);
  return c;
}

export const defaultFx = () => ({ cut: false, tol: 40, lines: false, strength: 55, thick: 2, ai: false });

async function renderFx(base, fx, maxSide, aiBlob) {
  const c = await drawBlob(aiBlob || base, maxSide, fx.lines ? Math.min(maxSide, 1600) : 0);
  if (aiBlob) { knockoutWhite(c); }
  else if (fx.cut) cutBackground(c, fx.tol);
  if (fx.lines) lineArt(c, fx.strength, fx.thick);
  return c;
}

// 참고 이미지 다듬기 창 (캔버스 위에서 바로 보면서 조절)
export function openTidy(refs) {
  const r = refs.cur; if (!r) return;
  const ed = refs.ed;
  const fx = Object.assign(defaultFx(), r.fx || {});
  let aiBlob = null, baseBlob = null, busy = false, timer = null, token = 0;
  document.querySelector('.ref-tidy')?.remove();
  const prevOpacity = refs.state.opacity;
  const close = async (keep) => {
    clearTimeout(timer); token++;
    box.remove();
    if (!keep) { refs.show(); }
  };
  const row = (label, input) => h('label.rt-row', h('span', label), input);
  const chk = (val, on) => { const i = h('input', { type: 'checkbox' }); i.checked = !!val; i.onchange = () => on(i.checked); return i; };
  const rng = (min, max, val, on) => { const i = h('input', { type: 'range', min, max, value: val }); i.oninput = () => on(+i.value); return i; };
  const thickSeg = h('div.rt-seg', [1, 2, 3].map(n => h('button', { 'data-n': n, onclick: () => { fx.thick = n; mark(); update(); } }, ['가늘게', '보통', '굵게'][n - 1])));
  const mark = () => thickSeg.querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.n === fx.thick));
  const cutRange = rng(5, 100, fx.tol, v => { fx.tol = v; update(); });
  const lineRange = rng(5, 100, fx.strength, v => { fx.strength = v; update(); });
  const aiBtn = h('button.btn.sm', { onclick: () => runAi() }, 'AI로 배경 지우기');
  const status = h('div.rt-note', '');
  const box = h('div.ref-tidy',
    h('div.rt-head', h('b', '참고 이미지 다듬기'), h('button.ib', { onclick: () => close(false), 'aria-label': '닫기' }, '✕')),
    row('배경 지우기', chk(fx.cut, v => { fx.cut = v; fx.ai = false; aiBlob = null; update(); })),
    row('  지우는 정도', cutRange),
    h('div.rt-row', aiBtn),
    row('윤곽선만 남기기', chk(fx.lines, v => { fx.lines = v; update(); })),
    row('  선 세기', lineRange),
    h('div.rt-row', h('span', '  선 굵기'), thickSeg),
    status,
    h('div.rt-acts',
      h('button.btn.sm.ghost', { onclick: async () => { await reset(); } }, '원본으로'),
      h('button.btn.sm.primary', { onclick: () => apply() }, '적용')));
  document.body.append(box);
  mark();

  async function getBase() { if (!baseBlob) baseBlob = await db.getBlob(r.blobId); return baseBlob; }
  async function update() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const my = ++token;
      if (!fx.cut && !fx.lines && !aiBlob) { refs.show(); status.textContent = '원본 그대로예요'; return; }
      status.textContent = '미리 만드는 중…';
      try {
        const c = await renderFx(await getBase(), fx, 1100, aiBlob);
        if (my !== token) return;
        const u = URL.createObjectURL(await toPng(c));
        refs.img.src = u; refs.wrap.hidden = false; refs.wrap.style.opacity = fx.lines ? Math.max(refs.state.opacity, 0.85) : refs.state.opacity;
        status.textContent = '';
      } catch (e) { status.textContent = '다듬지 못했어요: ' + e.message; }
    }, 140);
  }
  async function runAi() {
    if (busy) return;
    if (!settings.apiKey) { keySetup(() => {}); return; }
    busy = true; aiBtn.disabled = true; status.textContent = 'AI가 배경을 지우는 중… 10~40초';
    try {
      const src = await drawBlob(await getBase(), 1280);
      const res = await callGemini({
        prompt: 'Remove the background completely. Keep ONLY the main subject, exactly as it is (same pose, colors, details, proportions), on a pure flat white (#FFFFFF) background. Do not add shadows, text or anything else.',
        images: [{ mime: 'image/png', b64: canvasToB64(src, 'image/png') }],
      });
      aiBlob = res.blob; fx.ai = true; fx.cut = false;
      status.textContent = 'AI가 배경을 지웠어요';
      update();
    } catch (e) { status.textContent = e.message; }
    finally { busy = false; aiBtn.disabled = false; }
  }
  async function reset() {
    aiBlob = null; fx.cut = false; fx.lines = false; fx.ai = false;
    box.querySelectorAll('input[type=checkbox]').forEach(i => { i.checked = false; });
    await commit(null, null);
    toast('원본으로 되돌렸어요'); close(true); refs.show();
  }
  async function commit(blob, fxSave) {
    if (r.procId) { dropBlobUrl(r.procId); await db.delBlobs([r.procId]); r.procId = null; }
    if (blob) r.procId = await db.putBlob(blob);
    r.fx = fxSave;
    await saveProject(ed.project);
  }
  async function apply() {
    if (!fx.cut && !fx.lines && !aiBlob) { await commit(null, null); close(true); refs.show(); return; }
    status.textContent = '적용하는 중…';
    try {
      const c = await renderFx(await getBase(), fx, 2560, aiBlob);
      await commit(await toPng(c), { ...fx });
      if (fx.lines && refs.state.opacity < 0.85) { refs.state.opacity = 0.9; }
      toast('다듬었어요 · 투명도는 위쪽 막대에서 조절해요');
      close(true); refs.show();
    } catch (e) { status.textContent = '적용하지 못했어요: ' + e.message; }
  }
  void prevOpacity; void blobToCanvas;
}
