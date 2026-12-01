// GIF 인코더: 전체 팔레트 + 바뀐 부분만 저장 (스톱모션에 유리)
class Bytes {
  constructor() { this.chunks = []; this.cur = new Uint8Array(1 << 16); this.pos = 0; }
  byte(b) { if (this.pos >= this.cur.length) this.flush(); this.cur[this.pos++] = b; }
  u16(v) { this.byte(v & 255); this.byte((v >> 8) & 255); }
  str(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
  arr(a) { for (let i = 0; i < a.length; i++) this.byte(a[i]); }
  flush() { if (this.pos) this.chunks.push(this.cur.slice(0, this.pos)); this.cur = new Uint8Array(1 << 16); this.pos = 0; }
  blob(type) { this.flush(); return new Blob(this.chunks, { type }); }
}

// 미디언 컷 팔레트
export function buildPalette(samples, maxColors = 255) {
  // samples: Uint8Array rgb 연속
  const n = samples.length / 3;
  let boxes = [{ idx: Array.from({ length: n }, (_, i) => i) }];
  const range = b => {
    let rn = 255, rx = 0, gn = 255, gx = 0, bn = 255, bx = 0;
    for (const i of b.idx) { const r = samples[i * 3], g = samples[i * 3 + 1], bb = samples[i * 3 + 2]; if (r < rn) rn = r; if (r > rx) rx = r; if (g < gn) gn = g; if (g > gx) gx = g; if (bb < bn) bn = bb; if (bb > bx) bx = bb; }
    b.r = [rx - rn, gx - gn, bx - bn];
    return b;
  };
  boxes = boxes.map(range);
  while (boxes.length < maxColors) {
    let bi = -1, best = -1;
    boxes.forEach((b, i) => { const m = Math.max(...b.r) * Math.sqrt(b.idx.length); if (b.idx.length > 1 && m > best) { best = m; bi = i; } });
    if (bi < 0 || best <= 0) break;
    const b = boxes[bi];
    const ch = b.r.indexOf(Math.max(...b.r));
    b.idx.sort((a, c) => samples[a * 3 + ch] - samples[c * 3 + ch]);
    const mid = b.idx.length >> 1;
    boxes.splice(bi, 1, range({ idx: b.idx.slice(0, mid) }), range({ idx: b.idx.slice(mid) }));
  }
  const pal = new Uint8Array(256 * 3);
  boxes.forEach((b, i) => {
    let r = 0, g = 0, bb = 0;
    for (const j of b.idx) { r += samples[j * 3]; g += samples[j * 3 + 1]; bb += samples[j * 3 + 2]; }
    const k = b.idx.length || 1;
    pal[i * 3] = Math.round(r / k); pal[i * 3 + 1] = Math.round(g / k); pal[i * 3 + 2] = Math.round(bb / k);
  });
  return { pal, count: boxes.length };
}

export class GifEncoder {
  constructor(w, h, palette, count) {
    this.w = w; this.h = h; this.pal = palette; this.count = count;
    this.T = 255; // 투명 인덱스
    this.out = new Bytes();
    this.prev = null;
    this.pending = null;
    this.map = new Uint16Array(1 << 18).fill(0xffff);
    const o = this.out;
    o.str('GIF89a'); o.u16(w); o.u16(h); o.byte(0xf7); o.byte(0); o.byte(0);
    o.arr(palette);
    o.byte(0x21); o.byte(0xff); o.byte(11); o.str('NETSCAPE2.0'); o.byte(3); o.byte(1); o.u16(0); o.byte(0);
  }
  nearest(r, g, b) {
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    let v = this.map[key];
    if (v !== 0xffff) return v;
    const p = this.pal;
    let best = 0, bd = 1e9;
    for (let i = 0; i < this.count; i++) {
      const dr = p[i * 3] - r, dg = p[i * 3 + 1] - g, db = p[i * 3 + 2] - b;
      const d = dr * dr * 2 + dg * dg * 4 + db * db * 3;
      if (d < bd) { bd = d; best = i; }
    }
    this.map[key] = best;
    return best;
  }
  // rgba: Uint8ClampedArray (불투명 이미지), delay: 1/100초
  addFrame(rgba, delay) {
    const { w, h } = this;
    const N = w * h;
    const idx = new Uint8Array(N);
    for (let i = 0, j = 0; i < N; i++, j += 4) idx[i] = this.nearest(rgba[j], rgba[j + 1], rgba[j + 2]);
    if (!this.prev) { this.pending = { x: 0, y: 0, w, h, data: idx, delay, trans: false }; this.prev = idx; return; }
    // 바뀐 영역
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    const pv = this.prev;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) if (idx[row + x] !== pv[row + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) { this.pending.delay += delay; return; } // 변화 없음 → 앞 프레임을 늘림
    this._write(this.pending);
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const d = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const k = (y + y0) * w + x + x0;
      d[y * bw + x] = idx[k] === pv[k] ? this.T : idx[k];
    }
    this.pending = { x: x0, y: y0, w: bw, h: bh, data: d, delay, trans: true };
    this.prev = idx;
  }
  _write(f) {
    const o = this.out;
    o.byte(0x21); o.byte(0xf9); o.byte(4); o.byte((1 << 2) | (f.trans ? 1 : 0)); o.u16(Math.max(2, Math.round(f.delay))); o.byte(this.T); o.byte(0);
    o.byte(0x2c); o.u16(f.x); o.u16(f.y); o.u16(f.w); o.u16(f.h); o.byte(0);
    lzw(f.data, 8, o);
  }
  finish() {
    if (this.pending) this._write(this.pending);
    this.out.byte(0x3b);
    return this.out.blob('image/gif');
  }
}

function lzw(pixels, initCodeSize, out) {
  out.byte(initCodeSize);
  const BITS = 12, HSIZE = 5003, maxmaxcode = 1 << BITS;
  const htab = new Int32Array(HSIZE), codetab = new Int32Array(HSIZE);
  const initBits = initCodeSize + 1;
  let nBits = initBits, maxcode = (1 << nBits) - 1;
  const ClearCode = 1 << initCodeSize, EOFCode = ClearCode + 1;
  let freeEnt = ClearCode + 2, clearFlg = false;
  let curAccum = 0, curBits = 0;
  const accum = new Uint8Array(256); let aCount = 0;
  const flushChar = () => { if (aCount > 0) { out.byte(aCount); for (let i = 0; i < aCount; i++) out.byte(accum[i]); aCount = 0; } };
  const charOut = c => { accum[aCount++] = c; if (aCount >= 254) flushChar(); };
  const output = code => {
    curAccum &= (1 << curBits) - 1;
    curAccum = curBits > 0 ? (curAccum | (code << curBits)) : code;
    curBits += nBits;
    while (curBits >= 8) { charOut(curAccum & 0xff); curAccum >>>= 8; curBits -= 8; }
    if (freeEnt > maxcode || clearFlg) {
      if (clearFlg) { nBits = initBits; maxcode = (1 << nBits) - 1; clearFlg = false; }
      else { ++nBits; maxcode = nBits === BITS ? maxmaxcode : (1 << nBits) - 1; }
    }
    if (code === EOFCode) { while (curBits > 0) { charOut(curAccum & 0xff); curAccum >>>= 8; curBits -= 8; } flushChar(); }
  };
  const clHash = () => htab.fill(-1);
  clHash();
  output(ClearCode);
  let ent = pixels[0];
  let hshift = 0; for (let f = HSIZE; f < 65536; f *= 2) ++hshift; hshift = 8 - hshift;
  for (let p = 1; p < pixels.length; p++) {
    const c = pixels[p];
    const fcode = (c << BITS) + ent;
    let i = (c << hshift) ^ ent;
    if (htab[i] === fcode) { ent = codetab[i]; continue; }
    if (htab[i] >= 0) {
      let disp = HSIZE - i; if (i === 0) disp = 1;
      let found = false;
      do {
        if ((i -= disp) < 0) i += HSIZE;
        if (htab[i] === fcode) { ent = codetab[i]; found = true; break; }
      } while (htab[i] >= 0);
      if (found) continue;
    }
    output(ent);
    ent = c;
    if (freeEnt < maxmaxcode) { codetab[i] = freeEnt++; htab[i] = fcode; }
    else { clHash(); freeEnt = ClearCode + 2; clearFlg = true; output(ClearCode); }
  }
  output(ent);
  output(EOFCode);
  out.byte(0);
}
