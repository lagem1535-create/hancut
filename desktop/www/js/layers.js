import { uid } from './db.js';

export class Layer {
  constructor(W, H, o = {}) {
    this.id = o.id || uid();
    this.name = o.name || '레이어';
    this.visible = o.visible !== false;
    this.opacity = o.opacity ?? 1;
    this.pinned = !!o.pinned;  // 촬영 후 비우기에서도 남는 레이어 (배경용)
    this.canvas = document.createElement('canvas');
    this.canvas.width = W; this.canvas.height = H;
    this.canvas.style.width = W + 'px'; this.canvas.style.height = H + 'px';
    this.ctx = this.canvas.getContext('2d');
    this.dirty = true;     // 저장 필요
    this.rev = 0;          // 썸네일 갱신용
    this.blobId = o.blobId || null;
  }
  touch() { this.dirty = true; this.rev++; }
  isEmpty() {
    const { width: W, height: H } = this.canvas;
    // 축소본으로 빠르게 판단 (아주 옅은 점은 놓칠 수 있어 128px 기준)
    const s = 128, c = Layer._probe || (Layer._probe = document.createElement('canvas'));
    c.width = s; c.height = Math.max(1, Math.round(s * H / W));
    const x = c.getContext('2d', { willReadFrequently: true });
    x.clearRect(0, 0, c.width, c.height);
    x.drawImage(this.canvas, 0, 0, c.width, c.height);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return false;
    // 축소본에서 안 보이는 아주 작은 점까지 확인
    const full = new Uint32Array(this.ctx.getImageData(0, 0, W, H).data.buffer);
    for (let i = 0; i < full.length; i++) if (full[i]) return false;
    return true;
  }
}

export class LayerStack {
  constructor(W, H, host, onChange) {
    this.W = W; this.H = H; this.host = host; this.onChange = onChange || (() => {});
    this.list = [];
    this.active = null;
    this.extras = []; // 활성 레이어 위에 붙는 요소 (스트로크 미리보기, 떠있는 선택 영역)
  }
  get index() { return this.list.indexOf(this.active); }
  byId(id) { return this.list.find(l => l.id === id); }
  create(o = {}) {
    const n = this.list.length + 1;
    return new Layer(this.W, this.H, { name: o.name || `레이어 ${n}`, ...o });
  }
  add(layer, index = this.list.length) {
    this.list.splice(index, 0, layer);
    this.active = layer;
    this.sync();
    return layer;
  }
  remove(layer) {
    const i = this.list.indexOf(layer);
    if (i < 0) return;
    this.list.splice(i, 1);
    layer.canvas.remove();
    if (this.active === layer) this.active = this.list[Math.max(0, i - 1)] || this.list[0] || null;
    this.sync();
  }
  move(layer, to) {
    const i = this.list.indexOf(layer);
    if (i < 0) return;
    to = Math.max(0, Math.min(this.list.length - 1, to));
    this.list.splice(i, 1);
    this.list.splice(to, 0, layer);
    this.sync();
  }
  setActive(layer) { this.active = layer; this.sync(); }
  snapshot() { return { list: this.list.slice(), active: this.active, props: this.list.map(l => ({ l, visible: l.visible, opacity: l.opacity, name: l.name, pinned: l.pinned })) }; }
  restore(s) {
    for (const l of this.list) if (!s.list.includes(l)) l.canvas.remove();
    this.list = s.list.slice();
    for (const p of s.props) { p.l.visible = p.visible; p.l.opacity = p.opacity; p.l.name = p.name; p.l.pinned = !!p.pinned; }
    this.active = s.active && this.list.includes(s.active) ? s.active : this.list[this.list.length - 1];
    this.sync();
  }
  replaceAll(layers, activeIndex) {
    for (const l of this.list) l.canvas.remove();
    this.list = layers;
    this.active = layers[Math.max(0, Math.min(layers.length - 1, activeIndex ?? layers.length - 1))] || null;
    this.sync();
  }
  sync() {
    const host = this.host;
    let z = 1;
    for (const l of this.list) {
      if (l.canvas.parentNode !== host) host.append(l.canvas);
      l.canvas.style.zIndex = z;
      l.canvas.style.opacity = l.opacity;
      l.canvas.style.display = l.visible ? 'block' : 'none';
      if (l === this.active) {
        z++;
        for (const e of this.extras) { if (e.parentNode !== host) host.append(e); e.style.zIndex = z; }
      }
      z++;
    }
    this.onChange();
  }
  // 보이는 레이어를 하나로 합성
  composite(ctx, { scale = 1, all = false } = {}) {
    for (const l of this.list) {
      if (!all && !l.visible) continue;
      ctx.globalAlpha = l.opacity;
      ctx.drawImage(l.canvas, 0, 0, this.W * scale, this.H * scale);
    }
    ctx.globalAlpha = 1;
  }
  flatten(scale = 1) {
    const c = document.createElement('canvas');
    c.width = Math.round(this.W * scale); c.height = Math.round(this.H * scale);
    this.composite(c.getContext('2d'), { scale });
    return c;
  }
}

// ---------- 실행 취소 ----------
export class History {
  constructor(stack, onChange, { maxBytes = 260e6, maxEntries = 80 } = {}) {
    this.stack = stack; this.onChange = onChange || (() => {});
    this.undoList = []; this.redoList = [];
    this.maxBytes = maxBytes; this.maxEntries = maxEntries;
  }
  clear() { this.undoList = []; this.redoList = []; this.onChange(); }
  get canUndo() { return this.undoList.length > 0; }
  get canRedo() { return this.redoList.length > 0; }
  _bytes(e) {
    if (e.type === 'px') return e.data.width * e.data.height * 4;
    if (e.type === 'group') return e.items.reduce((a, x) => a + this._bytes(x), 0);
    return 1000;
  }
  push(e) {
    this.undoList.push(e);
    this.redoList = [];
    let total = this.undoList.reduce((a, x) => a + this._bytes(x), 0);
    while ((total > this.maxBytes || this.undoList.length > this.maxEntries) && this.undoList.length > 1) {
      total -= this._bytes(this.undoList.shift());
    }
    this.onChange();
  }
  // before: 변경 전 ImageData (현재 캔버스는 변경 후 상태)
  px(layer, rect, before) { return { type: 'px', layer, x: rect.x, y: rect.y, data: before }; }
  pushPx(layer, rect, before) { this.push(this.px(layer, rect, before)); }
  struct(before, after) { return { type: 'struct', before, after }; }
  pushStruct(before, after) { this.push(this.struct(before, after)); }
  pushGroup(items) { if (items.length) this.push({ type: 'group', items }); }
  prop(layer, key, before, after) { return { type: 'prop', layer, key, before, after }; }

  _apply(e, dir) {
    if (e.type === 'px') {
      const c = e.layer.ctx;
      const cur = c.getImageData(e.x, e.y, e.data.width, e.data.height);
      c.putImageData(e.data, e.x, e.y);
      e.data = cur;
      e.layer.touch();
    } else if (e.type === 'struct') {
      this.stack.restore(dir < 0 ? e.before : e.after);
    } else if (e.type === 'prop') {
      e.layer[e.key] = dir < 0 ? e.before : e.after;
      this.stack.sync();
    } else if (e.type === 'group') {
      const items = dir < 0 ? e.items.slice().reverse() : e.items;
      for (const x of items) this._apply(x, dir);
    }
  }
  undo() {
    const e = this.undoList.pop();
    if (!e) return false;
    this._apply(e, -1);
    this.redoList.push(e);
    this.onChange(e);
    return true;
  }
  redo() {
    const e = this.redoList.pop();
    if (!e) return false;
    this._apply(e, 1);
    this.undoList.push(e);
    this.onChange(e);
    return true;
  }
}
