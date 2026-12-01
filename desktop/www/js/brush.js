import { settings, saveSettings } from './settings.js';
import { hexToRgb } from './color.js';

// 브러시 정의 (크기는 캔버스 픽셀 기준 지름)
export const BRUSHES = {
  pen:         { name: '펜',       icon: 'pen',         size: 6,  opacity: 1,    smoothing: 0.35, minRatio: 0.16, pressure: true },
  pencil:      { name: '연필',     icon: 'pencil',      size: 5,  opacity: 0.9,  smoothing: 0.15, minRatio: 0.55, pressure: true, grain: true },
  brush:       { name: '붓',       icon: 'brush',       size: 22, opacity: 1,    smoothing: 0.45, minRatio: 0.05, pressure: true, taper: [16, 26] },
  marker:      { name: '마커',     icon: 'marker',      size: 12, opacity: 1,    smoothing: 0.25, minRatio: 1,    pressure: false },
  highlighter: { name: '형광펜',   icon: 'highlighter', size: 30, opacity: 0.45, smoothing: 0.3,  minRatio: 1,    pressure: false, chisel: true, multiply: true },
  airbrush:    { name: '에어브러시', icon: 'airbrush',   size: 70, opacity: 0.7,  smoothing: 0.1,  minRatio: 0.35, pressure: true, dab: true, flow: 0.12 },
};
export const BRUSH_ORDER = ['pen', 'pencil', 'brush', 'marker', 'highlighter', 'airbrush'];

export function brushState(id) {
  const d = BRUSHES[id];
  if (!settings.brushes[id]) settings.brushes[id] = { size: d.size, opacity: d.opacity, smoothing: d.smoothing };
  return settings.brushes[id];
}
export function setBrushState(id, patch) { Object.assign(brushState(id), patch); saveSettings(); }

export const GAMMA = { soft: 0.6, normal: 1, firm: 1.6 };

// 크기 슬라이더 매핑 (0..1 ↔ 1..300px)
export const SIZE_MIN = 1, SIZE_MAX = 300;
export const sizeToT = s => Math.sqrt((s - SIZE_MIN) / (SIZE_MAX - SIZE_MIN));
export const tToSize = t => Math.max(SIZE_MIN, Math.round((SIZE_MIN + t * t * (SIZE_MAX - SIZE_MIN)) * 10) / 10);

// ---------- 연필 질감 ----------
let grainCache = null;
export function grain() {
  if (grainCache) return grainCache;
  const S = 256;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const x = c.getContext('2d');
  // 큰 알갱이
  const small = document.createElement('canvas'); small.width = small.height = S / 2;
  const sx = small.getContext('2d');
  const sd = sx.createImageData(S / 2, S / 2);
  for (let i = 0; i < sd.data.length; i += 4) { const v = Math.random() * 255; sd.data[i] = sd.data[i + 1] = sd.data[i + 2] = v; sd.data[i + 3] = 255; }
  sx.putImageData(sd, 0, 0);
  x.imageSmoothingEnabled = true;
  x.drawImage(small, 0, 0, S, S);
  const big = x.getImageData(0, 0, S, S);
  const out = x.createImageData(S, S);
  for (let i = 0; i < out.data.length; i += 4) {
    const n = (big.data[i] / 255) * 0.55 + Math.random() * 0.45;
    const a = Math.max(0.12, Math.min(1, (n - 0.22) / 0.55));
    out.data[i] = out.data[i + 1] = out.data[i + 2] = 0;
    out.data[i + 3] = Math.round(a * 255);
  }
  x.putImageData(out, 0, 0);
  grainCache = { canvas: c, url: c.toDataURL('image/png'), size: S };
  return grainCache;
}

const TAU = Math.PI * 2;

// 그라데이션: 획이 진행되는 거리에 따라 색이 이어서 변한다 (왕복)
export function gradColor(stops, d, span) {
  const n = stops.length;
  if (n < 2) return stops[0] || '#000';
  let t = (d / Math.max(50, span)) % 2;
  if (t > 1) t = 2 - t;
  const f = t * (n - 1), i = Math.min(n - 2, Math.floor(f)), u = f - i;
  const a = hexToRgb(stops[i]), b = hexToRgb(stops[i + 1]);
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * u)},${Math.round(a[1] + (b[1] - a[1]) * u)},${Math.round(a[2] + (b[2] - a[2]) * u)})`;
}
// 납작한 촉(형광펜): 비스듬한 막대가 지나간 자리를 볼록 껍질로 채운다
const NIB_A = -Math.PI / 4;
function nibPts(x, y, r) {
  const c = Math.cos(NIB_A) * r, s = Math.sin(NIB_A) * r, th = Math.max(1.2, r * 0.3);
  const tx = -Math.sin(NIB_A) * th, ty = Math.cos(NIB_A) * th;
  return [[x - c - tx, y - s - ty], [x - c + tx, y - s + ty], [x + c - tx, y + s - ty], [x + c + tx, y + s + ty]];
}
function hull(pts) {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  lo.pop(); up.pop();
  return lo.concat(up);
}
function chiselQuad(path, a, s) {
  const h = hull([...nibPts(a.x, a.y, a.r), ...nibPts(s.x, s.y, s.r)]);
  path.moveTo(h[0][0], h[0][1]);
  for (let i = 1; i < h.length; i++) path.lineTo(h[i][0], h[i][1]);
  path.closePath();
}
function capsule(path, x0, y0, r0, x1, y1, r1) {
  const dx = x1 - x0, dy = y1 - y0, d = Math.hypot(dx, dy);
  if (d < 1e-3 || d <= Math.abs(r1 - r0)) {
    const big = r0 >= r1, x = big ? x0 : x1, y = big ? y0 : y1, r = big ? r0 : r1;
    path.moveTo(x + r, y); path.arc(x, y, r, 0, TAU);
    return;
  }
  const a = Math.atan2(dy, dx), b = Math.acos((r0 - r1) / d);
  path.moveTo(x0 + r0 * Math.cos(a + b), y0 + r0 * Math.sin(a + b));
  path.arc(x0, y0, r0, a + b, a + TAU - b);
  path.arc(x1, y1, r1, a - b, a + b);
  path.closePath();
}

class BBox {
  constructor() { this.reset(); }
  reset() { this.x0 = Infinity; this.y0 = Infinity; this.x1 = -Infinity; this.y1 = -Infinity; }
  add(x, y, r) { if (x - r < this.x0) this.x0 = x - r; if (y - r < this.y0) this.y0 = y - r; if (x + r > this.x1) this.x1 = x + r; if (y + r > this.y1) this.y1 = y + r; }
  union(b) { if (b.empty()) return; this.add(b.x0, b.y0, 0); this.add(b.x1, b.y1, 0); }
  empty() { return this.x1 < this.x0; }
  rect(W, H, pad = 2) {
    if (this.empty()) return null;
    const x = Math.max(0, Math.floor(this.x0 - pad)), y = Math.max(0, Math.floor(this.y0 - pad));
    const x2 = Math.min(W, Math.ceil(this.x1 + pad)), y2 = Math.min(H, Math.ceil(this.y1 + pad));
    if (x2 <= x || y2 <= y) return null;
    return { x, y, w: x2 - x, h: y2 - y };
  }
}
export { BBox };

export function symMatrices(mode, W, H) {
  const I = [1, 0, 0, 1, 0, 0];
  if (mode === 'v') return [I, [-1, 0, 0, 1, W, 0]];
  if (mode === 'h') return [I, [1, 0, 0, -1, 0, H]];
  if (mode === 'both') return [I, [-1, 0, 0, 1, W, 0], [1, 0, 0, -1, 0, H], [-1, 0, 0, -1, W, H]];
  return [I];
}
function tx(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }

// ---------- 스트로크 렌더러 ----------
// 안정 구간(stable)은 한 번만 그리고, 끝부분(tail)은 매 프레임 다시 그린다.
export class StrokeRenderer {
  constructor(W, H) {
    this.W = W; this.H = H;
    this.wrap = document.createElement('div');
    this.wrap.className = 'stroke-wrap';
    Object.assign(this.wrap.style, { width: W + 'px', height: H + 'px', display: 'none' });
    this.stable = this._canvas(); this.tail = this._canvas();
    this.wrap.append(this.stable, this.tail);
    this.sctx = this.stable.getContext('2d');
    this.tctx = this.tail.getContext('2d');
    this.mix = document.createElement('canvas'); this.mix.width = W; this.mix.height = H;
    this.mctx = this.mix.getContext('2d');
    this.active = false;
  }
  _canvas() {
    const c = document.createElement('canvas'); c.width = this.W; c.height = this.H;
    c.style.width = this.W + 'px'; c.style.height = this.H + 'px';
    return c;
  }

  // o: { def, size, opacity, color, sym, touch, pen, mode: 'paint'|'erase', layer, gamma }
  begin(o, pt) {
    this.o = o;
    this.active = true;
    this.S = [];
    this.raw = null;
    this.sm = null;
    this.pred = [];
    this.drawnSeg = 0;
    this.carry = null;      // 안정 구간 마지막 샘플 {x,y,r,d}
    this.dabCarry = 0;
    this.bbox = new BBox();
    this.tailBox = new BBox();
    this.lastTailRect = null;
    this.shape = null;
    this.ps = null;
    this.sym = o.sym || [[1, 0, 0, 1, 0, 0]];
    const s = this.wrap.style;
    s.opacity = o.mode === 'erase' ? 1 : o.opacity;
    s.mixBlendMode = o.def.multiply && o.mode !== 'erase' ? 'multiply' : '';
    s.display = o.mode === 'erase' ? 'none' : 'block';
    const g = o.def.grain && o.mode !== 'erase' ? grain() : null;
    s.webkitMaskImage = s.maskImage = g ? `url(${g.url})` : '';
    s.webkitMaskSize = s.maskSize = g ? `${g.size}px ${g.size}px` : '';
    s.webkitMaskRepeat = s.maskRepeat = g ? 'repeat' : '';
    this.sctx.setTransform(1, 0, 0, 1, 0, 0);
    this.tctx.setTransform(1, 0, 0, 1, 0, 0);
    this.sctx.clearRect(0, 0, this.W, this.H);
    this.tctx.clearRect(0, 0, this.W, this.H);
    this.sctx.fillStyle = this.tctx.fillStyle = o.mode === 'erase' ? '#000' : o.color;
    if (o.def.dab) this._makeDab();
    if (o.mode === 'erase') {
      // 지우개: 레이어 원본을 복사해두고 매 프레임 바뀐 영역만 다시 합성
      this.snap = this.snap && this.snap.width === this.W ? this.snap : this._canvas();
      const sc = this.snap.getContext('2d');
      sc.globalCompositeOperation = 'copy';
      sc.drawImage(o.layer.canvas, 0, 0);
      sc.globalCompositeOperation = 'source-over';
      this.dirty = new BBox();
    }
    this.push(pt);
  }

  _makeDab() {
    const S = 128;
    const c = this.dabC || (this.dabC = document.createElement('canvas'));
    c.width = c.height = S;
    const x = c.getContext('2d');
    x.clearRect(0, 0, S, S);
    const g = x.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    const col = this.o.mode === 'erase' ? '#000' : this.o.color;
    g.addColorStop(0, col); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g;
    // 부드러운 감쇠: 여러 겹으로
    x.globalAlpha = 1; x.fillRect(0, 0, S, S);
    const d2 = x.getImageData(0, 0, S, S);
    for (let i = 3; i < d2.data.length; i += 4) { const a = d2.data[i] / 255; d2.data[i] = Math.round(255 * a * a * (3 - 2 * a)); }
    x.putImageData(d2, 0, 0);
  }

  _pressure(pt) {
    const o = this.o;
    let p;
    if (pt.type === 'pen') p = Math.max(0.02, pt.p || 0);
    else {
      // 손가락/마우스: 속도로 필압 흉내
      if (this.raw) {
        const dt = Math.max(1, pt.t - this.raw.t);
        const v = Math.hypot(pt.x - this.raw.x, pt.y - this.raw.y) / dt / (o.viewScale || 1);
        p = Math.max(0.4, Math.min(1, 1.12 - v * 0.28));
      } else p = 0.75;
    }
    this.ps = this.ps == null ? p : this.ps + (p - this.ps) * 0.45;
    const pp = Math.pow(this.ps, o.gamma || 1);
    return pp;
  }
  _radius(p) {
    const d = this.o.def;
    const ratio = d.pressure ? d.minRatio + (1 - d.minRatio) * p : 1;
    return Math.max(0.4, this.o.size * 0.5 * ratio);
  }

  push(pt) {
    if (!this.active || this.shape) return;
    const p = this._pressure(pt);
    this.raw = pt;
    const a = 1 - 0.88 * Math.min(0.95, this.o.smoothing || 0);
    if (!this.sm) this.sm = { x: pt.x, y: pt.y };
    else { this.sm.x += (pt.x - this.sm.x) * a; this.sm.y += (pt.y - this.sm.y) * a; }
    const r = this._radius(p);
    const last = this.S[this.S.length - 1];
    if (!last || Math.hypot(this.sm.x - last.x, this.sm.y - last.y) >= Math.max(0.6, r * 0.12)) {
      this.S.push({ x: this.sm.x, y: this.sm.y, r });
    } else {
      last.r = last.r * 0.6 + r * 0.4;
    }
    this.lastP = p;
  }
  predict(pts) { this.pred = pts || []; }

  // 남은 거리를 끝 점으로 채움 (스무딩 지연 보정)
  _catchUp() {
    if (!this.raw || !this.sm) return;
    const last = this.S[this.S.length - 1];
    const r = last ? last.r : this._radius(this.lastP || 0.5);
    const d = Math.hypot(this.raw.x - this.sm.x, this.raw.y - this.sm.y);
    if (d > 0.5) this.S.push({ x: this.raw.x, y: this.raw.y, r });
  }

  // 세그먼트 i 의 (시작, 제어, 끝)
  _seg(i) {
    const S = this.S, n = S.length - 1;
    const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, r: (a.r + b.r) / 2 });
    if (i === 0) return [S[0], null, n >= 1 ? mid(S[0], S[1]) : S[0]];
    if (i < n) return [mid(S[i - 1], S[i]), S[i], mid(S[i], S[i + 1])];
    return [mid(S[n - 1], S[n]), null, S[n]]; // i === n (마지막 직선)
  }
  _segCount() { return this.S.length; } // 0..n 까지 n+1개 (마지막은 꼬리)

  // 샘플 생성
  _sample(a, c, b, startD, out) {
    const L = c ? (Math.hypot(c.x - a.x, c.y - a.y) + Math.hypot(b.x - c.x, b.y - c.y)) : Math.hypot(b.x - a.x, b.y - a.y);
    const step = Math.max(0.6, Math.min(6, Math.min(a.r, b.r) * 0.45));
    const n = Math.max(1, Math.ceil(L / step));
    let px = a.x, py = a.y, d = startD;
    for (let k = 1; k <= n; k++) {
      const t = k / n, it = 1 - t;
      let x, y;
      if (c) { x = it * it * a.x + 2 * it * t * c.x + t * t * b.x; y = it * it * a.y + 2 * it * t * c.y + t * t * b.y; }
      else { x = a.x + (b.x - a.x) * t; y = a.y + (b.y - a.y) * t; }
      d += Math.hypot(x - px, y - py); px = x; py = y;
      out.push({ x, y, r: a.r + (b.r - a.r) * t, d });
    }
    return d;
  }

  _taper(s, total) {
    const tp = this.o.def.taper;
    if (!tp) return s.r;
    let f = 1;
    if (tp[0] > 0) f *= 0.12 + 0.88 * Math.pow(Math.min(1, s.d / (tp[0] * Math.max(0.6, this.o.size / 20))), 0.6);
    if (total != null && tp[1] > 0) f *= 0.12 + 0.88 * Math.pow(Math.min(1, Math.max(0, total - s.d) / (tp[1] * Math.max(0.6, this.o.size / 20))), 0.6);
    return Math.max(0.35, s.r * f);
  }

  _fillPath(ctx, path, box) {
    for (const m of this.sym) {
      ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      ctx.fill(path);
      if (box && m !== this.sym[0]) {
        const b = box;
        for (const [x, y] of [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]]) { const q = tx(m, x, y); this._extra.add(q[0], q[1], 0); }
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  _drawSamples(ctx, samples, prev, box, total) {
    if (this.o.def.dab) return this._drawDabs(ctx, samples, prev, box);
    if (this.o.grad || this.o.def.chisel) return this._drawEach(ctx, samples, prev, box, total);
    const path = new Path2D();
    let a = prev;
    if (!a && samples.length) { const s0 = samples[0]; const r0 = this._taper(s0, total); path.moveTo(s0.x + r0, s0.y); path.arc(s0.x, s0.y, r0, 0, TAU); box.add(s0.x, s0.y, r0); a = { ...s0, r: r0 }; }
    for (const s of samples) {
      const r = this._taper(s, total);
      capsule(path, a.x, a.y, a.r, s.x, s.y, r);
      box.add(s.x, s.y, r);
      a = { x: s.x, y: s.y, r, d: s.d };
    }
    this._extra = new BBox();
    this._fillPath(ctx, path, box);
    box.union(this._extra);
    return a;
  }

  // 샘플마다 따로 채우기: 그라데이션(색이 바뀜) 또는 납작한 촉
  _drawEach(ctx, samples, prev, box, total) {
    const o = this.o, chisel = !!o.def.chisel, grad = o.grad;
    let a = prev;
    const one = (s, r, from) => {
      const path = new Path2D(), bb = new BBox();
      if (chisel) {
        const f = from || { x: s.x, y: s.y, r };
        chiselQuad(path, { x: f.x, y: f.y, r: f.r }, { x: s.x, y: s.y, r });
        bb.add(f.x, f.y, r * 1.1); bb.add(s.x, s.y, r * 1.1);
      } else if (from) { capsule(path, from.x, from.y, from.r, s.x, s.y, r); bb.add(from.x, from.y, from.r); bb.add(s.x, s.y, r); }
      else { path.moveTo(s.x + r, s.y); path.arc(s.x, s.y, r, 0, TAU); bb.add(s.x, s.y, r); }
      if (grad) ctx.fillStyle = gradColor(grad.stops, s.d, grad.span);
      this._extra = new BBox();
      this._fillPath(ctx, path, bb);
      box.union(bb); box.union(this._extra);
    };
    if (!a && samples.length) { const s0 = samples[0]; const r0 = this._taper(s0, total); one(s0, r0, null); a = { ...s0, r: r0 }; }
    for (const s of samples) {
      const r = this._taper(s, total);
      one(s, r, a);
      a = { x: s.x, y: s.y, r, d: s.d };
    }
    return a;
  }

  _drawDabs(ctx, samples, prev, box) {
    const flow = this.o.def.flow || 0.08;
    let a = prev || samples[0];
    let carry = this.dabCarry;
    const dab = this.dabC;
    this._extra = new BBox();
    for (const s of samples) {
      const segL = Math.hypot(s.x - a.x, s.y - a.y);
      const sp = Math.max(1, s.r * 0.22);
      let t = sp - carry;
      while (t <= segL) {
        const k = segL ? t / segL : 1;
        const x = a.x + (s.x - a.x) * k, y = a.y + (s.y - a.y) * k, r = a.r + (s.r - a.r) * k;
        ctx.globalAlpha = flow * (0.35 + 0.65 * (this.lastP ?? 0.6));
        for (const m of this.sym) {
          ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
          ctx.drawImage(dab, x - r, y - r, r * 2, r * 2);
        }
        box.add(x, y, r);
        t += sp;
      }
      carry = segL - (t - sp);
      a = s;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    this.dabCarry = carry;
    for (const m of this.sym.slice(1)) for (const [x, y] of [[box.x0, box.y0], [box.x1, box.y0], [box.x0, box.y1], [box.x1, box.y1]]) { const q = tx(m, x, y); this._extra.add(q[0], q[1], 0); }
    box.union(this._extra);
    return a;
  }

  // 매 프레임 호출
  frame(final = false) {
    if (!this.active) return;
    if (this.shape) return;
    const o = this.o;
    const nSeg = this._segCount();
    if (nSeg === 0) return;
    const holdLen = final ? 0 : (o.def.taper ? o.def.taper[1] * Math.max(0.6, o.size / 20) : 0);
    // 안정 구간: 0 .. nSeg-2 (마지막 직선 제외)
    let upto = nSeg - 1;
    if (final) upto = nSeg;
    if (holdLen > 0 && !final) {
      // 끝에서 holdLen 이내 세그먼트는 보류
      let acc = 0, i = nSeg - 1;
      while (i > 0 && acc < holdLen) { const a = this.S[i], b = this.S[i - 1]; acc += Math.hypot(a.x - b.x, a.y - b.y); i--; }
      upto = Math.min(upto, Math.max(0, i));
    }
    const box = new BBox();
    if (upto > this.drawnSeg) {
      const samples = [];
      let d = this.carry ? this.carry.d : 0;
      for (let i = this.drawnSeg; i < upto; i++) {
        const [a, c, b] = this._seg(i);
        const st = i === 0 && !this.carry ? [{ x: a.x, y: a.y, r: a.r, d: 0 }] : [];
        if (st.length) samples.push(...st);
        d = this._sample(a, c, b, d, samples);
      }
      const total = final ? d : null;
      this.carry = this._drawSamples(this.sctx, samples, this.carry, box, total);
      this.drawnSeg = upto;
      this.bbox.union(box);
    }
    // 꼬리
    if (!o.def.dab) {
      const tc = this.tctx;
      if (this.lastTailRect) { const r = this.lastTailRect; tc.clearRect(r.x, r.y, r.w, r.h); }
      this.lastTailRect = null;
      if (!final) {
        const samples = [];
        let d = this.carry ? this.carry.d : 0;
        for (let i = this.drawnSeg; i < nSeg; i++) {
          const [a, c, b] = this._seg(i);
          if (i === 0 && !this.carry) samples.push({ x: a.x, y: a.y, r: a.r, d: 0 });
          d = this._sample(a, c, b, d, samples);
        }
        if (this.pred.length && samples.length) {
          let last = samples[samples.length - 1];
          for (const p of this.pred.slice(0, 2)) {
            const s = { x: p.x, y: p.y, r: last.r, d: last.d + Math.hypot(p.x - last.x, p.y - last.y) };
            samples.push(s); last = s;
          }
        }
        if (samples.length) {
          const tb = new BBox();
          this._drawSamples(tc, samples, this.carry, tb, null);
          this.tailBox = tb;
          this.lastTailRect = tb.rect(this.W, this.H, 3);
        }
      } else this.tailBox = new BBox();
    }
    if (o.mode === 'erase') this._liveErase(box);
  }

  _liveErase(newBox) {
    const L = this.o.layer.ctx;
    const d = new BBox();
    d.union(newBox); d.union(this.tailBox);
    if (this._prevTail) d.union(this._prevTail);
    this._prevTail = this.tailBox;
    const r = d.rect(this.W, this.H, 3);
    if (!r) return;
    const m = this.mctx;
    m.globalCompositeOperation = 'copy';
    m.drawImage(this.stable, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    m.globalCompositeOperation = 'source-over';
    m.drawImage(this.tail, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    L.save();
    L.globalCompositeOperation = 'copy';
    L.beginPath(); L.rect(r.x, r.y, r.w, r.h); L.clip();
    L.drawImage(this.snap, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    L.globalCompositeOperation = 'destination-out';
    L.globalAlpha = this.o.opacity;
    L.drawImage(this.mix, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
    L.restore();
  }

  // 도형 모드: 점 목록을 일정 굵기로 다시 그림
  setShape(pts, r, closed, filled) {
    this.shape = { pts, r, closed, filled };
    const oldBox = this.bbox;
    const c = this.sctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (this.lastShapeRect) { const q = this.lastShapeRect; c.clearRect(q.x, q.y, q.w, q.h); } else c.clearRect(0, 0, this.W, this.H);
    this.tctx.clearRect(0, 0, this.W, this.H);
    this.lastTailRect = null;
    const box = new BBox();
    const path = new Path2D();
    if (filled && pts.length > 2) {
      path.moveTo(pts[0].x, pts[0].y);
      for (const p of pts.slice(1)) path.lineTo(p.x, p.y);
      path.closePath();
      for (const p of pts) box.add(p.x, p.y, r);
    }
    const list = closed ? [...pts, pts[0]] : pts;
    for (let i = 1; i < list.length; i++) capsule(path, list[i - 1].x, list[i - 1].y, r, list[i].x, list[i].y, r);
    if (list.length === 1) { path.moveTo(list[0].x + r, list[0].y); path.arc(list[0].x, list[0].y, r, 0, TAU); }
    for (const p of list) box.add(p.x, p.y, r);
    this._extra = new BBox();
    this._fillPath(c, path, box);
    box.union(this._extra);
    this.bbox = box;
    this.lastShapeRect = box.rect(this.W, this.H, 4);
    if (this.o.mode === 'erase') {
      const u = new BBox(); u.union(oldBox); u.union(box);
      this.tailBox = new BBox(); this._prevTail = null;
      this._liveErase(u);
    }
  }

  // 획 마무리: 꼬리까지 안정 캔버스에 그림
  finish() {
    if (!this.active) return null;
    if (!this.shape) {
      this.pred = [];
      this._catchUp();
      if (this.S.length === 1 && !this.o.def.dab) {
        const s = this.S[0];
        const path = new Path2D(); path.moveTo(s.x + s.r, s.y); path.arc(s.x, s.y, s.r, 0, TAU);
        this._extra = new BBox(); const b = new BBox(); b.add(s.x, s.y, s.r);
        this._fillPath(this.sctx, path, b); b.union(this._extra); this.bbox.union(b);
        this.drawnSeg = 1;
        if (this.lastTailRect) { const r = this.lastTailRect; this.tctx.clearRect(r.x, r.y, r.w, r.h); }
        if (this.o.mode === 'erase') { this.tailBox = new BBox(); this._liveErase(b); }
      } else {
        this.frame(true);
      }
    }
    return this.bbox.rect(this.W, this.H, 3);
  }

  // 레이어에 합성 (그리기 모드)
  commit(layer, rect) {
    if (!rect) return;
    const s = this.sctx;
    if (this.o.def.grain) {
      const g = grain();
      s.save();
      s.globalCompositeOperation = 'destination-in';
      s.fillStyle = s.createPattern(g.canvas, 'repeat');
      s.fillRect(rect.x, rect.y, rect.w, rect.h);
      s.restore();
    }
    const L = layer.ctx;
    L.save();
    L.globalAlpha = this.o.opacity;
    if (this.o.def.multiply) L.globalCompositeOperation = 'multiply';
    L.drawImage(this.stable, rect.x, rect.y, rect.w, rect.h, rect.x, rect.y, rect.w, rect.h);
    L.restore();
  }

  end() {
    this.active = false;
    this.shape = null;
    this.lastShapeRect = null;
    this.wrap.style.display = 'none';
    const r = this.bbox ? this.bbox.rect(this.W, this.H, 6) : null;
    this.sctx.setTransform(1, 0, 0, 1, 0, 0);
    if (r) { this.sctx.clearRect(r.x, r.y, r.w, r.h); this.tctx.clearRect(r.x, r.y, r.w, r.h); }
    else { this.sctx.clearRect(0, 0, this.W, this.H); this.tctx.clearRect(0, 0, this.W, this.H); }
    if (this.lastTailRect) { const q = this.lastTailRect; this.tctx.clearRect(q.x, q.y, q.w, q.h); this.lastTailRect = null; }
    this._prevTail = null;
  }

  // 취소: 지우개였다면 원상 복구
  cancel() {
    if (!this.active) return;
    if (this.o.mode === 'erase') {
      const L = this.o.layer.ctx;
      L.save(); L.globalCompositeOperation = 'copy'; L.drawImage(this.snap, 0, 0); L.restore();
    }
    this.end();
  }

  // 지우개 실행취소용 원본 픽셀
  snapshotRect(rect) {
    return this.snap.getContext('2d').getImageData(rect.x, rect.y, rect.w, rect.h);
  }
}

// 브러시 미리보기 그림
export function drawBrushPreview(canvas, id, color) {
  const dpr = devicePixelRatio || 1;
  const w = canvas.clientWidth || 160, hgt = canvas.clientHeight || 34;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(hgt * dpr);
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const d = BRUSHES[id];
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    pts.push({ x: 8 + t * (w - 16), y: hgt / 2 + Math.sin(t * Math.PI * 2) * hgt * 0.22, p: Math.sin(t * Math.PI) * 0.9 + 0.1 });
  }
  const base = id === 'airbrush' ? 9 : id === 'highlighter' ? 10 : id === 'brush' ? 8 : id === 'marker' ? 5 : 3.2;
  c.fillStyle = color;
  c.globalAlpha = d.opacity;
  if (d.dab) {
    for (const p of pts) {
      const r = base * (0.5 + 0.5 * p.p);
      const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, color); g.addColorStop(1, 'rgba(0,0,0,0)');
      c.globalAlpha = 0.18; c.fillStyle = g; c.beginPath(); c.arc(p.x, p.y, r, 0, TAU); c.fill();
    }
    return;
  }
  const path = new Path2D();
  let a = null;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    let r = base * (d.pressure ? d.minRatio + (1 - d.minRatio) * p.p : 1) * 0.5 + 0.4;
    if (d.taper) r *= Math.min(1, i / 8, (pts.length - 1 - i) / 8) * 0.88 + 0.12;
    if (a) capsule(path, a.x, a.y, a.r, p.x, p.y, r);
    a = { x: p.x, y: p.y, r };
  }
  c.fill(path);
  if (d.grain) {
    c.globalCompositeOperation = 'destination-in';
    c.globalAlpha = 1;
    c.fillStyle = c.createPattern(grain().canvas, 'repeat');
    c.fillRect(0, 0, w, hgt);
    c.globalCompositeOperation = 'source-over';
  }
}
