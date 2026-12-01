import { BRUSHES, brushState, GAMMA, symMatrices, BBox } from './brush.js';
import { settings, saveSettings } from './settings.js';
import { hexToRgb, rgbToHex, pushRecent } from './color.js';
import { toast } from './ui.js';
import { vibrate } from './native.js';

const DEG = Math.PI / 180;
export function snapAngle(dx, dy) {
  const a = Math.atan2(dy, dx), L = Math.hypot(dx, dy);
  const step = 15 * DEG;
  const near = Math.round(a / step) * step;
  const major = Math.abs(Math.round(near / (45 * DEG)) * 45 * DEG - near) < 1e-6;
  const th = major ? 5 * DEG : 2.5 * DEG;
  const b = Math.abs(a - near) < th ? near : a;
  return { dx: Math.cos(b) * L, dy: Math.sin(b) * L, snapped: b !== a, deg: Math.round(((b / DEG) % 360 + 360) % 360) };
}

function ellipsePts(cx, cy, rx, ry, n = 96) {
  const pts = [];
  for (let i = 0; i < n; i++) { const t = i / n * Math.PI * 2; pts.push({ x: cx + Math.cos(t) * rx, y: cy + Math.sin(t) * ry }); }
  return pts;
}

// ---------- 브러시 / 지우개 ----------
export class BrushTool {
  constructor(ed, mode) { this.ed = ed; this.mode = mode; this.name = mode === 'erase' ? 'eraser' : 'brush'; }
  params() {
    const ed = this.ed;
    if (this.mode === 'erase') {
      const e = settings.eraser;
      return { def: { ...BRUSHES.marker, smoothing: 0.2, pressure: false, minRatio: 1 }, size: e.size, opacity: e.opacity, smoothing: 0.2, color: '#000' };
    }
    const id = settings.brush, st = brushState(id);
    let def = BRUSHES[id];
    if (def.chisel && settings.hlChisel === false) def = { ...def, chisel: false };
    const g = settings.gradient;
    const grad = g && g.on && g.stops.length >= 2 && !def.dab ? { stops: g.stops, span: g.span || 700 } : null;
    return { def, size: st.size, opacity: st.opacity, smoothing: st.smoothing, color: grad ? grad.stops[0] : settings.color, grad };
  }
  cursorSize() { return this.params().size; }
  down(pt) {
    const ed = this.ed, layer = ed.layers.active;
    if (!layer) return false;
    if (!layer.visible) { toast('숨긴 레이어에는 그릴 수 없어요'); return false; }
    const p = this.params();
    this.layer = layer;
    ed.renderer.begin({
      ...p, mode: this.mode, layer, sym: symMatrices(ed.sym, ed.W, ed.H),
      gamma: GAMMA[settings.pressureCurve] || 1, viewScale: ed.view.s,
    }, pt);
    ed.renderer.wrap.style.opacity = this.mode === 'erase' ? 1 : p.opacity * layer.opacity;
    this.pts = [pt];
    this.len = 0;
    this.shape = null;
    this.anchor = { x: pt.x, y: pt.y };
    this._armQS();
    this._loop();
    return true;
  }
  _loop() {
    cancelAnimationFrame(this.raf);
    const tick = () => { if (!this.ed.renderer.active) return; if (!this.shape) this.ed.renderer.frame(); this.raf = requestAnimationFrame(tick); };
    this.raf = requestAnimationFrame(tick);
  }
  _armQS() {
    clearTimeout(this.qsT);
    if (!settings.quickShape) return;
    this.qsT = setTimeout(() => this._quickShape(), 520);
  }
  move(pts, predicted) {
    const r = this.ed.renderer;
    for (const pt of pts) {
      const last = this.pts[this.pts.length - 1];
      this.len += Math.hypot(pt.x - last.x, pt.y - last.y);
      this.pts.push(pt);
      if (this.shape) { this._updateShape(pt); continue; }
      r.push(pt);
      if (Math.hypot(pt.x - this.anchor.x, pt.y - this.anchor.y) > 3.5 / this.ed.view.s) { this.anchor = { x: pt.x, y: pt.y }; this._armQS(); }
    }
    if (!this.shape) r.predict(predicted);
  }
  _avgR() {
    const S = this.ed.renderer.S;
    if (!S || !S.length) return this.params().size / 2;
    const rs = S.map(s => s.r).sort((a, b) => a - b);
    return rs[Math.floor(rs.length * 0.6)];
  }
  _quickShape() {
    const ed = this.ed, s = ed.view.s;
    if (!ed.renderer.active || this.shape || this.len < 36 / s || this.ed.renderer.o.def.dab) return;
    const pts = this.pts, a = pts[0], b = pts[pts.length - 1];
    const r = this._avgR();
    const close = Math.hypot(b.x - a.x, b.y - a.y) < Math.max(26 / s, this.len * 0.16);
    if (close && this.len > 90 / s) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2;
      if (rx < 8 || ry < 8) return;
      let eErr = 0, rErr = 0;
      for (const p of pts) {
        eErr += Math.abs(Math.hypot((p.x - cx) / rx, (p.y - cy) / ry) - 1);
        const d = Math.min(Math.abs(p.x - x0), Math.abs(p.x - x1), Math.abs(p.y - y0), Math.abs(p.y - y1));
        rErr += d / Math.min(rx, ry);
      }
      eErr /= pts.length; rErr /= pts.length;
      if (rErr < 0.07 && rErr < eErr * 0.8) {
        this.shape = { kind: 'rect', r };
        ed.renderer.setShape([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], r, true);
        ed.hint('사각형', 900);
      } else if (eErr < 0.16) {
        let RX = rx, RY = ry;
        if (Math.abs(rx - ry) / Math.max(rx, ry) < 0.12) RX = RY = (rx + ry) / 2;
        this.shape = { kind: 'ellipse', r };
        ed.renderer.setShape(ellipsePts(cx, cy, RX, RY), r, true);
        ed.hint(RX === RY ? '원' : '타원', 900);
      } else return;
    } else if (!close) {
      this.shape = { kind: 'line', r, a };
      this._updateShape(b);
    } else return;
    vibrate(8);
  }
  _updateShape(pt) {
    if (this.shape.kind !== 'line') return;
    const a = this.shape.a;
    const sn = snapAngle(pt.x - a.x, pt.y - a.y);
    this.ed.renderer.setShape([{ x: a.x, y: a.y }, { x: a.x + sn.dx, y: a.y + sn.dy }], this.shape.r, false);
    this.ed.hint(sn.snapped ? `직선 ${sn.deg}°` : '직선', 700);
  }
  up(pt) {
    clearTimeout(this.qsT);
    cancelAnimationFrame(this.raf);
    const ed = this.ed, r = ed.renderer;
    if (pt && !this.shape) r.push(pt);
    const rect = r.finish();
    if (rect) {
      const L = this.layer;
      if (this.mode === 'erase') {
        const before = r.snapshotRect(rect);
        ed.history.pushPx(L, rect, before);
      } else {
        const before = L.ctx.getImageData(rect.x, rect.y, rect.w, rect.h);
        r.commit(L, rect);
        ed.history.pushPx(L, rect, before);
      }
      L.touch();
      ed.changed();
    }
    r.end();
    this.shape = null;
  }
  cancel() {
    clearTimeout(this.qsT);
    cancelAnimationFrame(this.raf);
    this.ed.renderer.cancel();
    this.shape = null;
  }
}

// ---------- 선 지우개: 닿은 선(이어진 덩어리)을 통째로 지운다 ----------
export class StrokeEraseTool {
  constructor(ed) { this.ed = ed; this.name = 'eraser'; }
  cursorSize() { return Math.max(8, settings.eraser.size); }
  down(pt) {
    const ed = this.ed, layer = ed.layers.active;
    if (!layer) return false;
    if (!layer.visible) { toast('숨긴 레이어에는 쓸 수 없어요'); return false; }
    this.layer = layer;
    this.W = ed.W; this.H = ed.H;
    this.orig = layer.ctx.getImageData(0, 0, this.W, this.H);
    this.work = new Uint8ClampedArray(this.orig.data);
    this.box = null;
    this.last = null;
    this.hit(pt);
    return true;
  }
  move(pts) { for (const p of pts) this.hit(p); }
  hit(pt) {
    const W = this.W, H = this.H, d = this.work;
    const r = Math.max(3, settings.eraser.size / 2);
    const x0 = Math.max(0, Math.floor(pt.x - r)), x1 = Math.min(W - 1, Math.ceil(pt.x + r));
    const y0 = Math.max(0, Math.floor(pt.y - r)), y1 = Math.min(H - 1, Math.ceil(pt.y + r));
    const r2 = r * r;
    for (let y = y0; y <= y1; y += 2) {
      for (let x = x0; x <= x1; x += 2) {
        const dx = x - pt.x, dy = y - pt.y;
        if (dx * dx + dy * dy > r2) continue;
        if (d[(y * W + x) * 4 + 3] > 0) this.flood(x, y);
      }
    }
  }
  flood(sx, sy) {
    const W = this.W, H = this.H, d = this.work;
    const stack = [sx, sy];
    let x0 = sx, x1 = sx, y0 = sy, y1 = sy;
    d[(sy * W + sx) * 4 + 3] = 0;
    while (stack.length) {
      const y = stack.pop(), x = stack.pop();
      for (let ny = y - 1; ny <= y + 1; ny++) {
        if (ny < 0 || ny >= H) continue;
        for (let nx = x - 1; nx <= x + 1; nx++) {
          if (nx < 0 || nx >= W) continue;
          const i = (ny * W + nx) * 4 + 3;
          if (d[i] > 0) {
            d[i] = 0; stack.push(nx, ny);
            if (nx < x0) x0 = nx; if (nx > x1) x1 = nx; if (ny < y0) y0 = ny; if (ny > y1) y1 = ny;
          }
        }
      }
    }
    const b = this.box;
    this.box = b ? { x0: Math.min(b.x0, x0), y0: Math.min(b.y0, y0), x1: Math.max(b.x1, x1), y1: Math.max(b.y1, y1) } : { x0, y0, x1, y1 };
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    this.layer.ctx.putImageData(new ImageData(this.work, W, H), 0, 0, x0, y0, w, h);
  }
  up() {
    const b = this.box, ed = this.ed;
    this.work = null;
    if (!b) { this.orig = null; return; }
    const rect = { x: b.x0, y: b.y0, w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1 };
    const before = new ImageData(rect.w, rect.h);
    for (let y = 0; y < rect.h; y++) {
      const s = ((rect.y + y) * this.W + rect.x) * 4;
      before.data.set(this.orig.data.subarray(s, s + rect.w * 4), y * rect.w * 4);
    }
    this.orig = null;
    ed.history.pushPx(this.layer, rect, before);
    this.layer.touch();
    ed.changed();
  }
  cancel() {
    if (this.orig) this.layer.ctx.putImageData(this.orig, 0, 0);
    this.orig = null; this.work = null;
  }
}

// ---------- 도형 ----------
export class ShapeTool {
  constructor(ed) { this.ed = ed; this.name = 'shape'; }
  cursorSize() { return brushState(settings.brush).size; }
  down(pt) {
    const ed = this.ed, layer = ed.layers.active;
    if (!layer || !layer.visible) { toast('숨긴 레이어에는 그릴 수 없어요'); return false; }
    const st = brushState(settings.brush);
    this.layer = layer;
    this.a = pt;
    this.r = Math.max(0.5, st.size / 2);
    ed.renderer.begin({ def: { ...BRUSHES.marker, grain: false }, size: st.size, opacity: st.opacity, color: settings.color, mode: 'paint', layer, sym: symMatrices(ed.sym, ed.W, ed.H), smoothing: 0 }, pt);
    ed.renderer.wrap.style.opacity = st.opacity * layer.opacity;
    this.update(pt);
    return true;
  }
  update(pt) {
    const { kind, filled } = settings.shape;
    const a = this.a, ed = this.ed;
    let pts, closed = true;
    if (kind === 'line') {
      const sn = snapAngle(pt.x - a.x, pt.y - a.y);
      pts = [{ x: a.x, y: a.y }, { x: a.x + sn.dx, y: a.y + sn.dy }];
      closed = false;
      ed.hint(`${Math.round(Math.hypot(sn.dx, sn.dy))}px · ${sn.deg}°`, 600);
    } else {
      let w = pt.x - a.x, hh = pt.y - a.y;
      if (Math.abs(Math.abs(w) - Math.abs(hh)) < Math.max(Math.abs(w), Math.abs(hh)) * 0.06) { const m = Math.max(Math.abs(w), Math.abs(hh)); w = Math.sign(w || 1) * m; hh = Math.sign(hh || 1) * m; }
      const x0 = Math.min(a.x, a.x + w), y0 = Math.min(a.y, a.y + hh), x1 = Math.max(a.x, a.x + w), y1 = Math.max(a.y, a.y + hh);
      if (kind === 'rect') pts = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
      else pts = ellipsePts((x0 + x1) / 2, (y0 + y1) / 2, Math.max(0.5, (x1 - x0) / 2), Math.max(0.5, (y1 - y0) / 2));
      ed.hint(`${Math.round(x1 - x0)} × ${Math.round(y1 - y0)}`, 600);
    }
    ed.renderer.setShape(pts, this.r, closed, filled && kind !== 'line');
  }
  move(pts) { if (pts.length) this.update(pts[pts.length - 1]); }
  up(pt) {
    const ed = this.ed, r = ed.renderer;
    if (pt) this.update(pt);
    const rect = r.finish();
    if (rect && (!pt || Math.hypot(pt.x - this.a.x, pt.y - this.a.y) > 1)) {
      const before = this.layer.ctx.getImageData(rect.x, rect.y, rect.w, rect.h);
      r.commit(this.layer, rect);
      ed.history.pushPx(this.layer, rect, before);
      this.layer.touch();
      ed.changed();
    }
    r.end();
  }
  cancel() { this.ed.renderer.cancel(); }
}

// ---------- 채우기 ----------
export class FillTool {
  constructor(ed) { this.ed = ed; this.name = 'fill'; }
  down(pt) {
    const ed = this.ed, layer = ed.layers.active;
    if (!layer || !layer.visible) { toast('숨긴 레이어에는 채울 수 없어요'); return false; }
    const W = ed.W, H = ed.H;
    const x = Math.floor(pt.x), y = Math.floor(pt.y);
    if (x < 0 || y < 0 || x >= W || y >= H) return false;
    const opt = settings.fill;
    let src;
    if (opt.sampleAll) {
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const cx = c.getContext('2d', { willReadFrequently: true });
      ed.layers.composite(cx);
      src = cx.getImageData(0, 0, W, H).data;
    } else src = layer.ctx.getImageData(0, 0, W, H).data;
    const T = Math.round(opt.tolerance * 2.55);
    const si = (y * W + x) * 4;
    const sr = src[si], sg = src[si + 1], sb = src[si + 2], sa = src[si + 3];
    const match = i => {
      const a = src[i + 3];
      if (sa <= T && a <= T) return true;
      return Math.abs(src[i] - sr) <= T && Math.abs(src[i + 1] - sg) <= T && Math.abs(src[i + 2] - sb) <= T && Math.abs(a - sa) <= T;
    };
    const mask = new Uint8Array(W * H);
    let x0 = x, x1 = x, y0 = y, y1 = y, count = 0;
    const stack = [x, y];
    while (stack.length) {
      const py = stack.pop(), px = stack.pop();
      let l = px;
      while (l >= 0 && !mask[py * W + l] && match((py * W + l) * 4)) l--;
      l++;
      let r = px;
      while (r < W && !mask[py * W + r] && match((py * W + r) * 4)) r++;
      r--;
      if (r < l) continue;
      for (let i = l; i <= r; i++) mask[py * W + i] = 1;
      count += r - l + 1;
      if (l < x0) x0 = l; if (r > x1) x1 = r; if (py < y0) y0 = py; if (py > y1) y1 = py;
      for (const ny of [py - 1, py + 1]) {
        if (ny < 0 || ny >= H) continue;
        let i = l;
        while (i <= r) {
          while (i <= r && (mask[ny * W + i] || !match((ny * W + i) * 4))) i++;
          if (i > r) break;
          stack.push(i, ny);
          while (i <= r && !mask[ny * W + i] && match((ny * W + i) * 4)) i++;
        }
      }
    }
    if (!count) return false;
    // 선 가장자리 틈을 덮도록 확장
    const g = opt.grow | 0;
    x0 = Math.max(0, x0 - g); y0 = Math.max(0, y0 - g); x1 = Math.min(W - 1, x1 + g); y1 = Math.min(H - 1, y1 + g);
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    let m = new Uint8Array(bw * bh);
    for (let yy = 0; yy < bh; yy++) for (let xx = 0; xx < bw; xx++) m[yy * bw + xx] = mask[(yy + y0) * W + xx + x0];
    for (let k = 0; k < g; k++) {
      const n = m.slice();
      for (let yy = 0; yy < bh; yy++) for (let xx = 0; xx < bw; xx++) {
        if (m[yy * bw + xx]) continue;
        if ((xx > 0 && m[yy * bw + xx - 1]) || (xx < bw - 1 && m[yy * bw + xx + 1]) || (yy > 0 && m[(yy - 1) * bw + xx]) || (yy < bh - 1 && m[(yy + 1) * bw + xx])) n[yy * bw + xx] = 1;
      }
      m = n;
    }
    const [fr, fg, fb] = hexToRgb(settings.color);
    const id = new ImageData(bw, bh);
    for (let i = 0; i < m.length; i++) if (m[i]) { const j = i * 4; id.data[j] = fr; id.data[j + 1] = fg; id.data[j + 2] = fb; id.data[j + 3] = 255; }
    const tmp = document.createElement('canvas'); tmp.width = bw; tmp.height = bh;
    tmp.getContext('2d').putImageData(id, 0, 0);
    const rect = { x: x0, y: y0, w: bw, h: bh };
    const before = layer.ctx.getImageData(x0, y0, bw, bh);
    layer.ctx.drawImage(tmp, x0, y0);
    ed.history.pushPx(layer, rect, before);
    layer.touch();
    ed.changed();
    pushRecent(settings.color);
    return false;
  }
  move() {}
  up() {}
  cancel() {}
}

// ---------- 스포이드 ----------
export class EyedropTool {
  constructor(ed) { this.ed = ed; this.name = 'eyedrop'; this.c = document.createElement('canvas'); this.c.width = this.c.height = 1; this.x = this.c.getContext('2d', { willReadFrequently: true }); }
  sample(pt) {
    const ed = this.ed, x = this.x;
    const px = Math.floor(pt.x), py = Math.floor(pt.y);
    if (px < 0 || py < 0 || px >= ed.W || py >= ed.H) return null;
    x.globalAlpha = 1;
    x.fillStyle = ed.project.bg === 'transparent' ? '#ffffff' : ed.project.bg;
    x.fillRect(0, 0, 1, 1);
    for (const l of ed.layers.list) {
      if (!l.visible) continue;
      x.globalAlpha = l.opacity;
      x.drawImage(l.canvas, px, py, 1, 1, 0, 0, 1, 1);
    }
    const d = x.getImageData(0, 0, 1, 1).data;
    return rgbToHex(d[0], d[1], d[2]);
  }
  down(pt) { this.cur = this.sample(pt); if (this.cur) this.ed.previewColor(this.cur, pt); return true; }
  move(pts) { const pt = pts[pts.length - 1]; if (!pt) return; const c = this.sample(pt); if (c) { this.cur = c; this.ed.previewColor(c, pt); } }
  up() { if (this.cur) { this.ed.setColor(this.cur); pushRecent(this.cur); } this.ed.previewColor(null); this.ed.endTempTool(); }
  cancel() { this.ed.previewColor(null); }
}

// ---------- 선택 / 변형 ----------
export class SelectTool {
  constructor(ed) { this.ed = ed; this.name = 'select'; }
  down(pt) {
    const ed = this.ed, f = ed.float;
    this.op = null;
    if (f) {
      const hit = ed.floatHit(pt);
      if (hit) {
        this.op = { kind: hit, start: pt, cx: f.cx, cy: f.cy, s: f.s, rot: f.rot };
        return true;
      }
      ed.commitFloat();
      return false;
    }
    const layer = ed.layers.active;
    if (!layer || !layer.visible) { toast('보이는 레이어를 선택하세요'); return false; }
    this.path = [pt];
    this.mode = settings.select.mode;
    ed.drawLasso(this.path, this.mode);
    return true;
  }
  move(pts) {
    const ed = this.ed, pt = pts[pts.length - 1];
    if (!pt) return;
    if (this.op) {
      const f = ed.float, o = this.op;
      if (o.kind === 'move') { f.cx = o.cx + pt.x - o.start.x; f.cy = o.cy + pt.y - o.start.y; }
      else if (o.kind === 'scale') {
        const d0 = Math.hypot(o.start.x - o.cx, o.start.y - o.cy) || 1, d1 = Math.hypot(pt.x - o.cx, pt.y - o.cy);
        f.s = Math.max(0.02, o.s * d1 / d0);
        ed.hint(Math.round(f.s * 100) + '%', 600);
      } else if (o.kind === 'rotate') {
        const a0 = Math.atan2(o.start.y - o.cy, o.start.x - o.cx), a1 = Math.atan2(pt.y - o.cy, pt.x - o.cx);
        let r = o.rot + a1 - a0;
        const q = 15 * DEG, near = Math.round(r / q) * q;
        if (Math.abs(r - near) < 2.5 * DEG) r = near;
        f.rot = r;
        ed.hint(Math.round(((r / DEG) % 360 + 360) % 360) + '°', 600);
      }
      ed.renderFloat();
      return;
    }
    if (!this.path) return;
    if (this.mode === 'rect') this.path = [this.path[0], pt];
    else for (const p of pts) this.path.push(p);
    ed.drawLasso(this.path, this.mode);
  }
  up(pt) {
    const ed = this.ed;
    if (this.op) { this.op = null; return; }
    if (!this.path) return;
    let poly;
    if (this.mode === 'rect') {
      const a = this.path[0], b = pt || this.path[1] || a;
      poly = [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }, { x: a.x, y: b.y }];
    } else poly = this.path;
    this.path = null;
    ed.drawLasso(null);
    ed.liftSelection(poly);
  }
  cancel() { this.path = null; this.op = null; this.ed.drawLasso(null); }
}

// ---------- 참고 이미지 위치 조정 ----------
export class RefAdjustTool {
  constructor(ed) { this.ed = ed; this.name = 'refadjust'; this.fingerOk = true; this.ownsGesture = true; }
  down(pt) { const tf = this.ed.refs.tf; if (!tf) return false; this.start = pt; this.o = { ...tf }; return true; }
  move(pts) {
    const pt = pts[pts.length - 1]; if (!pt || !this.o) return;
    const tf = this.ed.refs.tf;
    tf.cx = this.o.cx + pt.x - this.start.x; tf.cy = this.o.cy + pt.y - this.start.y;
    this.ed.refs.applyTf();
  }
  up() { this.o = null; this.ed.refs.saveSoon(); }
  cancel() { if (this.o) { Object.assign(this.ed.refs.tf, this.o); this.ed.refs.applyTf(); } this.o = null; }
  gestureBegin(a, b) {
    const v = this.ed.view;
    this.g = { pa: v.toCanvas(a.x, a.y), pb: v.toCanvas(b.x, b.y), tf: { ...this.ed.refs.tf } };
  }
  gestureUpdate(a, b) {
    if (!this.g) return;
    const v = this.ed.view, { pa, pb, tf: t0 } = this.g;
    const qa = v.toCanvas(a.x, a.y), qb = v.toCanvas(b.x, b.y);
    const k = Math.hypot(qb.x - qa.x, qb.y - qa.y) / (Math.hypot(pb.x - pa.x, pb.y - pa.y) || 1);
    let dr = Math.atan2(qb.y - qa.y, qb.x - qa.x) - Math.atan2(pb.y - pa.y, pb.x - pa.x);
    const tf = this.ed.refs.tf;
    tf.s = Math.max(0.02, t0.s * k);
    let rot = t0.rot + dr;
    const q = 90 * DEG, near = Math.round(rot / q) * q;
    if (Math.abs(rot - near) < 3 * DEG) rot = near;
    tf.rot = rot;
    // 가운데 점 기준으로 이동
    const m0 = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }, m1 = { x: (qa.x + qb.x) / 2, y: (qa.y + qb.y) / 2 };
    const ox = t0.cx - m0.x, oy = t0.cy - m0.y;
    const c = Math.cos(rot - t0.rot) * k, s = Math.sin(rot - t0.rot) * k;
    tf.cx = m1.x + ox * c - oy * s; tf.cy = m1.y + ox * s + oy * c;
    this.ed.refs.applyTf();
  }
  gestureEnd() { this.g = null; this.ed.refs.saveSoon(); }
}
