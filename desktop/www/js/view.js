// 캔버스 확대/이동/회전
export class View {
  constructor(stage, viewport, W, H, onChange) {
    this.stage = stage; this.vp = viewport; this.W = W; this.H = H;
    this.onChange = onChange || (() => {});
    this.s = 1; this.r = 0; this.tx = 0; this.ty = 0;
    this.flip = false; // 화면 좌우 반전 (그림 자체는 그대로)
    this.allowRotate = true;
    this.measure();
  }
  measure() { this.rect = this.stage.getBoundingClientRect(); }
  apply() {
    const c = Math.cos(this.r) * this.s, sn = Math.sin(this.r) * this.s;
    this.vp.style.transform = `matrix(${c},${sn},${-sn},${c},${this.tx},${this.ty})` + (this.flip ? ` translate(${this.W}px,0) scale(-1,1)` : '');
    this.onChange();
  }
  fit() {
    this.measure();
    const pad = 28;
    const sw = this.rect.width - pad * 2, sh = this.rect.height - pad * 2;
    this.s = Math.max(0.02, Math.min(sw / this.W, sh / this.H));
    this.r = 0;
    this.tx = (this.rect.width - this.W * this.s) / 2;
    this.ty = (this.rect.height - this.H * this.s) / 2;
    this.apply();
  }
  isFit() {
    this.measure();
    const pad = 28;
    const s = Math.min((this.rect.width - pad * 2) / this.W, (this.rect.height - pad * 2) / this.H);
    return Math.abs(this.s - s) < 1e-3 && Math.abs(this.r) < 1e-4;
  }
  // 화면(클라이언트) → 캔버스 좌표
  toCanvas(cx, cy) {
    const x = cx - this.rect.left - this.tx, y = cy - this.rect.top - this.ty;
    const c = Math.cos(-this.r) / this.s, s = Math.sin(-this.r) / this.s;
    const u = x * c - y * s, v = x * s + y * c;
    return { x: this.flip ? this.W - u : u, y: v };
  }
  // 캔버스 → 무대 기준 화면 좌표
  toStage(x, y) {
    if (this.flip) x = this.W - x;
    const c = Math.cos(this.r) * this.s, s = Math.sin(this.r) * this.s;
    return { x: x * c - y * s + this.tx, y: x * s + y * c + this.ty };
  }
  _u(p) { return this.flip ? { x: this.W - p.x, y: p.y } : p; }
  beginGesture(a, b) {
    this.g = { pa: this._u(this.toCanvas(a.x, a.y)), pb: this._u(this.toCanvas(b.x, b.y)) };
  }
  toggleFlip() {
    // 화면 가운데 지점이 그대로 보이도록 반전
    this.measure();
    const cx = this.rect.left + this.rect.width / 2, cy = this.rect.top + this.rect.height / 2;
    const p = this.toCanvas(cx, cy);
    this.flip = !this.flip;
    const q = this.toStage(p.x, p.y);
    this.tx += this.rect.width / 2 - q.x; this.ty += this.rect.height / 2 - q.y;
    this.apply();
  }
  updateGesture(a, b) {
    if (!this.g) return;
    const { pa, pb } = this.g;
    const qa = { x: a.x - this.rect.left, y: a.y - this.rect.top }, qb = { x: b.x - this.rect.left, y: b.y - this.rect.top };
    const dpx = pb.x - pa.x, dpy = pb.y - pa.y, dqx = qb.x - qa.x, dqy = qb.y - qa.y;
    const lp = Math.hypot(dpx, dpy) || 1e-6, lq = Math.hypot(dqx, dqy);
    let s = Math.max(0.03, Math.min(40, lq / lp));
    let r = this.allowRotate ? Math.atan2(dqy, dqx) - Math.atan2(dpy, dpx) : this.r;
    if (this.allowRotate) {
      const q = Math.PI / 2, near = Math.round(r / q) * q;
      if (Math.abs(r - near) < 0.07) r = near;
      r = Math.atan2(Math.sin(r), Math.cos(r));
    }
    // 두 손가락 가운데 점이 같은 캔버스 위치를 가리키도록
    const mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2;
    const sx = (qa.x + qb.x) / 2, sy = (qa.y + qb.y) / 2;
    const c = Math.cos(r) * s, sn = Math.sin(r) * s;
    this.s = s; this.r = r;
    this.tx = sx - (mx * c - my * sn);
    this.ty = sy - (mx * sn + my * c);
    this.apply();
  }
  endGesture() { this.g = null; }
  pan(dx, dy) { this.tx += dx; this.ty += dy; this.apply(); }
  zoomAt(cx, cy, f) {
    const p = this.toCanvas(cx, cy);
    this.s = Math.max(0.03, Math.min(40, this.s * f));
    const q = this.toStage(p.x, p.y);
    this.tx += (cx - this.rect.left) - q.x;
    this.ty += (cy - this.rect.top) - q.y;
    this.apply();
  }
}
