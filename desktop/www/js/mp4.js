// H.264 한 트랙짜리 MP4 작성기 (moov를 앞에 두는 faststart 형식)
class W {
  constructor() { this.parts = []; this.len = 0; }
  u8(v) { this.parts.push(new Uint8Array([v & 255])); this.len += 1; }
  u16(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v); this.parts.push(b); this.len += 2; }
  u32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0); this.parts.push(b); this.len += 4; }
  i32(v) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v | 0); this.parts.push(b); this.len += 4; }
  str(s) { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i)); }
  bytes(a) { this.parts.push(a); this.len += a.length; }
  zeros(n) { this.parts.push(new Uint8Array(n)); this.len += n; }
  out() { const r = new Uint8Array(this.len); let o = 0; for (const p of this.parts) { r.set(p, o); o += p.length; } return r; }
}
function box(type, ...content) {
  const w = new W();
  let size = 8;
  for (const c of content) size += c.length;
  w.u32(size); w.str(type);
  for (const c of content) w.bytes(c);
  return w.out();
}
function full(type, version, flags, fn) {
  const w = new W();
  w.u8(version); w.u8((flags >> 16) & 255); w.u8((flags >> 8) & 255); w.u8(flags & 255);
  fn(w);
  return box(type, w.out());
}
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];

function esds(asc, bitrate) {
  const dsi = [0x05, asc.length, ...asc];
  const br = [(bitrate >>> 24) & 255, (bitrate >>> 16) & 255, (bitrate >>> 8) & 255, bitrate & 255];
  const dcd = [0x04, 13 + dsi.length, 0x40, 0x15, 0, 0, 0, ...br, ...br, ...dsi];
  const sl = [0x06, 1, 0x02];
  const es = [0x03, 3 + dcd.length + sl.length, 0, 1, 0, ...dcd, ...sl];
  return full('esds', 0, 0, w => w.bytes(new Uint8Array(es)));
}
function runsOf(list) {
  const r = [];
  for (const d of list) { const l = r[r.length - 1]; if (l && l[1] === d) l[0]++; else r.push([1, d]); }
  return r;
}

export class Mp4Writer {
  constructor({ width, height, timescale = 90000 }) {
    this.w = width; this.h = height; this.ts = timescale;
    this.samples = []; // {data, pts, dur, key}
    this.desc = null;
    this.audio = null;
  }
  setDescription(d) { if (!this.desc) this.desc = d; }
  add(data, ptsUs, durUs, key) {
    this.samples.push({ data, pts: Math.round(ptsUs * this.ts / 1e6), dur: Math.max(1, Math.round((durUs || 0) * this.ts / 1e6)), key });
  }
  // 오디오 트랙 (AAC 또는 Opus)
  setAudio({ codec, sampleRate, channels, description, bitrate = 160000 }) {
    this.audio = { codec, rate: sampleRate, ch: channels, desc: description, bitrate, samples: [] };
  }
  addAudio(data, durSamples) { this.audio.samples.push({ data, dur: durSamples }); }

  _videoTrak(off, durMs) {
    const S = this.samples, n = S.length;
    const sorted = S.map(s => s.pts).sort((a, b) => a - b);
    const base = sorted[0];
    const dts = sorted.map(v => v - base);
    const pts = S.map(s => s.pts - base);
    const reordered = pts.some((p, i) => p !== dts[i]);
    const deltas = [];
    for (let i = 0; i < n; i++) deltas.push(i < n - 1 ? Math.max(1, dts[i + 1] - dts[i]) : S[n - 1].dur);
    const total = deltas.reduce((a, b) => a + b, 0);
    const tkhd = full('tkhd', 0, 3, w => {
      w.u32(0); w.u32(0); w.u32(1); w.u32(0); w.u32(durMs); w.zeros(8); w.u16(0); w.u16(0); w.u16(0); w.u16(0);
      MATRIX.forEach(v => w.u32(v)); w.u32(this.w * 65536); w.u32(this.h * 65536);
    });
    const mdhd = full('mdhd', 0, 0, w => { w.u32(0); w.u32(0); w.u32(this.ts); w.u32(total); w.u16(0x55c4); w.u16(0); });
    const hdlr = full('hdlr', 0, 0, w => { w.u32(0); w.str('vide'); w.zeros(12); w.str('VideoHandler'); w.u8(0); });
    const vmhd = full('vmhd', 0, 1, w => { w.u16(0); w.zeros(6); });
    const dinf = box('dinf', full('dref', 0, 0, w => { w.u32(1); w.bytes(full('url ', 0, 1, () => {})); }));
    const avc1 = (() => {
      const w = new W();
      w.zeros(6); w.u16(1); w.zeros(16); w.u16(this.w); w.u16(this.h);
      w.u32(0x00480000); w.u32(0x00480000); w.u32(0); w.u16(1);
      const name = new Uint8Array(32); const nm = 'hancut'; name[0] = nm.length; for (let i = 0; i < nm.length; i++) name[i + 1] = nm.charCodeAt(i);
      w.bytes(name); w.u16(0x0018); w.u16(0xffff);
      w.bytes(box('avcC', this.desc));
      return box('avc1', w.out());
    })();
    const stsd = full('stsd', 0, 0, w => { w.u32(1); w.bytes(avc1); });
    const stts = full('stts', 0, 0, w => { const r = runsOf(deltas); w.u32(r.length); for (const [c, d] of r) { w.u32(c); w.u32(d); } });
    const keys = S.map((s, i) => s.key ? i + 1 : 0).filter(Boolean);
    const stss = full('stss', 0, 0, w => { w.u32(keys.length); keys.forEach(k => w.u32(k)); });
    const stsc = full('stsc', 0, 0, w => { w.u32(1); w.u32(1); w.u32(n); w.u32(1); });
    const stsz = full('stsz', 0, 0, w => { w.u32(0); w.u32(n); S.forEach(s => w.u32(s.data.length)); });
    const stco = full('stco', 0, 0, w => { w.u32(1); w.u32(off); });
    const parts = [stsd, stts];
    if (reordered) parts.push(full('ctts', 1, 0, w => { const r = runsOf(pts.map((p, i) => p - dts[i])); w.u32(r.length); for (const [c, o] of r) { w.u32(c); w.i32(o); } }));
    parts.push(stss, stsc, stsz, stco);
    return box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', vmhd, dinf, box('stbl', ...parts))));
  }

  _audioTrak(off, durMs) {
    const A = this.audio, S = A.samples, n = S.length;
    const total = S.reduce((a, s) => a + s.dur, 0);
    const tkhd = full('tkhd', 0, 3, w => {
      w.u32(0); w.u32(0); w.u32(2); w.u32(0); w.u32(durMs); w.zeros(8); w.u16(0); w.u16(1); w.u16(0x0100); w.u16(0);
      MATRIX.forEach(v => w.u32(v)); w.u32(0); w.u32(0);
    });
    const mdhd = full('mdhd', 0, 0, w => { w.u32(0); w.u32(0); w.u32(A.rate); w.u32(total); w.u16(0x55c4); w.u16(0); });
    const hdlr = full('hdlr', 0, 0, w => { w.u32(0); w.str('soun'); w.zeros(12); w.str('SoundHandler'); w.u8(0); });
    const smhd = full('smhd', 0, 0, w => { w.u16(0); w.u16(0); });
    const dinf = box('dinf', full('dref', 0, 0, w => { w.u32(1); w.bytes(full('url ', 0, 1, () => {})); }));
    const entry = (() => {
      const w = new W();
      w.zeros(6); w.u16(1); w.zeros(8); w.u16(A.ch); w.u16(16); w.u16(0); w.u16(0); w.u32(A.rate * 65536);
      if (A.codec === 'aac') {
        let asc = A.desc && A.desc.length ? A.desc : null;
        if (!asc) { // AAC-LC, 48kHz, 스테레오
          const idx = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000].indexOf(A.rate);
          const v = (2 << 11) | ((idx < 0 ? 3 : idx) << 7) | (A.ch << 3);
          asc = new Uint8Array([(v >> 8) & 255, v & 255]);
        }
        w.bytes(esds(asc, A.bitrate));
        return box('mp4a', w.out());
      }
      // Opus
      let preSkip = 312, inRate = A.rate;
      const d = A.desc;
      if (d && d.length >= 19 && String.fromCharCode(...d.slice(0, 8)) === 'OpusHead') {
        preSkip = d[10] | (d[11] << 8);
        inRate = (d[12] | (d[13] << 8) | (d[14] << 16) | (d[15] << 24)) >>> 0;
      }
      w.bytes(box('dOps', (() => { const x = new W(); x.u8(0); x.u8(A.ch); x.u16(preSkip); x.u32(inRate); x.u16(0); x.u8(0); return x.out(); })()));
      return box('Opus', w.out());
    })();
    const stsd = full('stsd', 0, 0, w => { w.u32(1); w.bytes(entry); });
    const stts = full('stts', 0, 0, w => { const r = runsOf(S.map(s => s.dur)); w.u32(r.length); for (const [c, d] of r) { w.u32(c); w.u32(d); } });
    const stsc = full('stsc', 0, 0, w => { w.u32(1); w.u32(1); w.u32(n); w.u32(1); });
    const stsz = full('stsz', 0, 0, w => { w.u32(0); w.u32(n); S.forEach(s => w.u32(s.data.length)); });
    const stco = full('stco', 0, 0, w => { w.u32(1); w.u32(off); });
    return box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', smhd, dinf, box('stbl', stsd, stts, stsc, stsz, stco))));
  }

  finalize() {
    if (!this.desc) throw new Error('코덱 정보가 없어요');
    const S = this.samples;
    if (!S.length) throw new Error('인코딩된 프레임이 없어요');
    const hasAudio = this.audio && this.audio.samples.length;
    // 영상 길이(ms)
    const sorted = S.map(s => s.pts).sort((a, b) => a - b);
    const vTotal = sorted[sorted.length - 1] - sorted[0] + S[S.length - 1].dur;
    const vMs = Math.round(vTotal * 1000 / this.ts);
    const aMs = hasAudio ? Math.round(this.audio.samples.reduce((a, s) => a + s.dur, 0) * 1000 / this.audio.rate) : 0;
    const durMs = Math.max(vMs, aMs);
    const ftyp = box('ftyp', (() => { const w = new W(); w.str('isom'); w.u32(0x200); w.str('isom'); w.str('iso2'); w.str('avc1'); w.str('mp41'); return w.out(); })());
    const mvhd = full('mvhd', 0, 0, w => {
      w.u32(0); w.u32(0); w.u32(1000); w.u32(durMs); w.u32(0x00010000); w.u16(0x0100); w.zeros(10);
      MATRIX.forEach(v => w.u32(v)); w.zeros(24); w.u32(hasAudio ? 3 : 2);
    });
    const vSize = S.reduce((a, s) => a + s.data.length, 0);
    const aSize = hasAudio ? this.audio.samples.reduce((a, s) => a + s.data.length, 0) : 0;
    const build = (vOff, aOff) => hasAudio ? box('moov', mvhd, this._videoTrak(vOff, vMs), this._audioTrak(aOff, aMs)) : box('moov', mvhd, this._videoTrak(vOff, vMs));
    let moov = build(0, 0);
    const vOff = ftyp.length + moov.length + 8;
    moov = build(vOff, vOff + vSize);
    const mdatHead = new W(); mdatHead.u32(vSize + aSize + 8); mdatHead.str('mdat');
    const parts = [ftyp, moov, mdatHead.out(), ...S.map(s => s.data)];
    if (hasAudio) parts.push(...this.audio.samples.map(s => s.data));
    return new Blob(parts, { type: 'video/mp4' });
  }
}
