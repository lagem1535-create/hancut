import { $ } from './ui.js';
import { db } from './db.js';

const PREV = '#e2412f', NEXT = '#2f7fe0';

// 어니언 스킨: 앞·뒤 프레임을 흐리게 겹쳐 보여줌
export class Onion {
  constructor(ed) {
    this.ed = ed;
    this.canvas = $('#onion');
    this.cache = new Map(); // frameId → canvas/bitmap
    this.tmp = document.createElement('canvas');
    this.token = 0;
  }
  put(id, canvas) {
    // 축소본으로 보관 (메모리 절약)
    const ed = this.ed, k = Math.min(1, 1280 / Math.max(ed.W, ed.H));
    const c = document.createElement('canvas'); c.width = Math.round(ed.W * k); c.height = Math.round(ed.H * k);
    c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
    this.cache.delete(id); this.cache.set(id, c);
    while (this.cache.size > 10) this.cache.delete(this.cache.keys().next().value);
  }
  drop(id) { this.cache.delete(id); }
  async get(f) {
    if (this.cache.has(f.id)) { const c = this.cache.get(f.id); this.cache.delete(f.id); this.cache.set(f.id, c); return c; }
    const b = await db.getBlob(f.flatId);
    if (!b) return null;
    const bmp = await createImageBitmap(b);
    this.put(f.id, bmp);
    bmp.close && bmp.close();
    return this.cache.get(f.id);
  }
  clear() {
    const c = this.canvas;
    c.getContext('2d').clearRect(0, 0, c.width, c.height);
    this.cache.clear();
  }
  async refresh() {
    const ed = this.ed, p = ed.project;
    if (!p) return;
    const o = p.onion;
    const c = this.canvas;
    if (c.width !== ed.W || c.height !== ed.H) { c.width = ed.W; c.height = ed.H; c.style.width = ed.W + 'px'; c.style.height = ed.H + 'px'; }
    const my = ++this.token;
    const tl = ed.timeline, frames = tl.frames;
    const list = [];
    if (o.enabled && frames.length) {
      let prevStart, nextStart;
      if (ed.editing) { prevStart = ed.editing.index - 1; nextStart = ed.editing.index + 1; }
      else { prevStart = tl.insertAt - 1; nextStart = tl.insertAt; }
      for (let k = o.after; k >= 1; k--) { const f = frames[nextStart + k - 1]; if (f) list.push({ f, k, col: NEXT }); }
      for (let k = o.before; k >= 1; k--) { const f = frames[prevStart - k + 1]; if (f) list.push({ f, k, col: PREV }); }
    }
    const imgs = await Promise.all(list.map(x => this.get(x.f)));
    if (my !== this.token) return;
    const x = c.getContext('2d');
    x.clearRect(0, 0, c.width, c.height);
    c.style.display = list.length ? 'block' : 'none';
    const t = this.tmp;
    list.forEach((it, i) => {
      const img = imgs[i]; if (!img) return;
      const a = o.opacity * (it.k === 1 ? 1 : it.k === 2 ? 0.55 : 0.32);
      if (o.tint) {
        if (t.width !== img.width || t.height !== img.height) { t.width = img.width; t.height = img.height; }
        const tx = t.getContext('2d');
        tx.globalCompositeOperation = 'copy'; tx.drawImage(img, 0, 0);
        tx.globalCompositeOperation = 'source-in'; tx.fillStyle = it.col; tx.fillRect(0, 0, t.width, t.height);
        tx.globalCompositeOperation = 'source-over';
        x.globalAlpha = a; x.drawImage(t, 0, 0, ed.W, ed.H);
      } else { x.globalAlpha = a; x.drawImage(img, 0, 0, ed.W, ed.H); }
    });
    x.globalAlpha = 1;
    this.updateBtn();
  }
  updateBtn() {
    const b = document.querySelector('[data-panel=onion]');
    if (b && this.ed.project) b.classList.toggle('toggle-on', !!this.ed.project.onion.enabled);
  }
}
