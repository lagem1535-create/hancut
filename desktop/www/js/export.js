import { h, modal, seg, toast, fmtBytes, toggleRow, iconEl } from './ui.js';
import { db } from './db.js';
import { Mp4Writer } from './mp4.js';
import { GifEncoder, buildPalette } from './gif.js';
import { ZipWriter } from './zip.js';
import { saveToDevice, shareFile } from './native.js';
import { renderPCM, encodeAudio } from './music.js';

const even = v => Math.max(2, Math.round(v / 2) * 2);
const safeName = s => (s || '한컷').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60);

export function openExport(ed) {
  const frames = ed.timeline.frames.slice();
  if (!frames.length) { toast('먼저 프레임을 촬영하세요'); return; }
  const p = ed.project;
  let fmt = 'mp4', size = 'full', repeat = 1, keepAlpha = true;
  let withMusic = !!(p.music && p.music.enabled !== false);
  const ticks = frames.reduce((a, f) => a + (f.hold || 1), 0);
  const info = h('div.help');
  const sizeWrap = h('div');
  const upd = () => {
    const sec = ticks / p.fps * repeat;
    info.textContent = `${frames.length}프레임 · ${p.fps}fps · ${sec.toFixed(1)}초`;
    sizeWrap.innerHTML = '';
    const opts = fmt === 'gif'
      ? [{ value: 360, label: '360' }, { value: 480, label: '480' }, { value: 720, label: '720' }]
      : fmt === 'mp4' ? [{ value: 'full', label: '원본' }, { value: 1080, label: '1080p' }, { value: 720, label: '720p' }] : [{ value: 'full', label: '원본' }, { value: 1080, label: '1080' }];
    if (!opts.some(o => o.value === size)) size = opts[fmt === 'gif' ? 1 : 0].value;
    sizeWrap.append(h('div.field', h('label', fmt === 'gif' ? '크기 (짧은 쪽 기준)' : '해상도'), seg(opts, size, v => { size = v; })));
    alphaRow.hidden = !(fmt === 'zip' && p.bg === 'transparent');
    repWrap.hidden = fmt === 'zip';
    musicRow.hidden = !(fmt === 'mp4' && p.music);
  };
  const fmtSeg = seg([{ value: 'mp4', label: '동영상 MP4' }, { value: 'gif', label: '움짤 GIF' }, { value: 'zip', label: '이미지 묶음 ZIP' }], fmt, v => { fmt = v; upd(); });
  const repWrap = h('div.field', h('label', '반복 횟수'), seg([1, 2, 3, 5, 10].map(v => ({ value: v, label: v + '번' })), repeat, v => { repeat = v; upd(); }));
  const alphaRow = toggleRow('투명 배경 유지', null, keepAlpha, v => keepAlpha = v);
  const musicRow = toggleRow('배경음악 넣기', p.music ? p.music.name : null, withMusic, v => withMusic = v);
  const body = h('div', h('div.field', h('label', '형식'), fmtSeg), sizeWrap, repWrap, musicRow, alphaRow, info,
    h('div.help', '만든 파일은 저장 또는 공유를 눌렀을 때만 기기로 나가요.'));
  upd();
  const md = modal({
    title: '내보내기', body, cls: 'wide',
    actions: [{ label: '취소', fn: () => md.close() }, { label: '만들기', primary: true, fn: () => run() }],
  });

  async function run() {
    const prog = h('div.progress', h('div'));
    const status = h('div.help', '준비 중…');
    md.body.innerHTML = '';
    md.body.append(h('div', { style: { padding: '20px 0 10px' } }, prog, status));
    let cancelled = false;
    md.setActions([{ label: '취소', fn: () => { cancelled = true; md.close(); } }]);
    const setP = (v, t) => { prog.firstChild.style.width = Math.round(v * 100) + '%'; if (t) status.textContent = t; };
    try {
      let out;
      const job = { ed, frames, size, repeat, keepAlpha, withMusic: withMusic && !!p.music, setP, isCancelled: () => cancelled };
      if (fmt === 'mp4') out = await makeVideo(job);
      else if (fmt === 'gif') out = await makeGif(job);
      else out = await makeZip(job);
      if (cancelled) return;
      showResult(out);
    } catch (e) {
      console.error(e);
      if (cancelled) return;
      md.body.innerHTML = '';
      md.body.append(h('div.err', '만들지 못했어요: ' + (e.message || e)));
      md.setActions([{ label: '닫기', fn: () => md.close() }]);
    }
  }

  function showResult({ blob, name, mime, w, h: hh, note }) {
    md.setTitle('완성');
    md.body.innerHTML = '';
    const url = URL.createObjectURL(blob);
    const pv = h('div.export-preview');
    if (mime.startsWith('video')) pv.append(h('video', { src: url, controls: true, autoplay: true, loop: true, muted: true, playsinline: true }));
    else if (mime === 'image/gif') pv.append(h('img', { src: url, alt: '' }));
    else pv.append(h('div', { style: { padding: '40px', color: 'var(--text-2)' } }, iconEl('folder', 'l'), h('div', { style: { marginTop: '8px' } }, `${frames.length}장 이미지 묶음`)));
    md.body.append(...[pv, h('div.kv', h('span', '파일 ', h('b', name)), h('span', '크기 ', h('b', fmtBytes(blob.size))), w ? h('span', '해상도 ', h('b', `${w}×${hh}`)) : null), note ? h('div.help', note) : null].filter(Boolean));
    md.setActions([
      { label: '닫기', fn: () => md.close() },
      'spacer',
      { label: '공유하기', icon: 'share', fn: async () => { try { await shareFile(blob, name, mime); } catch (e) { toast('공유 실패: ' + e.message); } } },
      { label: '기기에 저장', icon: 'save', primary: true, fn: async () => { try { const m = await saveToDevice(blob, name, mime); toast(m); } catch (e) { toast('저장 실패: ' + e.message); } } },
    ]);
    const prevClose = md.close;
    md.close = v => { URL.revokeObjectURL(url); prevClose(v); };
  }
}

function targetSize(p, size) {
  if (size === 'full') return { w: even(p.w), h: even(p.h) };
  const k = Math.min(1, size / Math.min(p.w, p.h));
  return { w: even(p.w * k), h: even(p.h * k) };
}

async function frameBitmap(f) {
  const b = await db.getBlob(f.flatId);
  if (!b) throw new Error('프레임 이미지를 찾을 수 없어요');
  return createImageBitmap(b);
}

function makeCanvas(w, hh) { const c = document.createElement('canvas'); c.width = w; c.height = hh; return c; }
function paint(ctx, bmp, w, hh, bg) {
  ctx.globalCompositeOperation = 'source-over';
  if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, w, hh); } else ctx.clearRect(0, 0, w, hh);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, hh);
}

// ---------- MP4 ----------
async function pickConfig(w, hh, fps) {
  if (typeof VideoEncoder === 'undefined') return null;
  const bitrate = Math.max(2e6, Math.min(16e6, Math.round(w * hh * fps * 0.3)));
  const codecs = ['avc1.420033', 'avc1.42002A', 'avc1.420028', 'avc1.4D0033', 'avc1.640033', 'avc1.4D0028', 'avc1.640028', 'avc1.42001F'];
  for (const codec of codecs) {
    for (const hw of ['prefer-hardware', 'no-preference', 'prefer-software']) {
      const cfg = { codec, width: w, height: hh, bitrate, framerate: fps, avc: { format: 'avc' }, latencyMode: 'quality', hardwareAcceleration: hw, bitrateMode: 'variable' };
      try { const s = await VideoEncoder.isConfigSupported(cfg); if (s.supported) return s.config || cfg; } catch (e) { /* 다음 */ }
    }
  }
  return null;
}

async function makeVideo(job) {
  const { ed, frames, size, repeat, setP, isCancelled } = job;
  const p = ed.project;
  let { w, h: hh } = targetSize(p, size);
  let cfg = await pickConfig(w, hh, p.fps);
  if (!cfg && size === 'full') { ({ w, h: hh } = targetSize(p, 1080)); cfg = await pickConfig(w, hh, p.fps); }
  if (!cfg) { ({ w, h: hh } = targetSize(p, 720)); cfg = await pickConfig(w, hh, p.fps); }
  if (!cfg) return makeVideoRecorder(job);
  const mux = new Mp4Writer({ width: w, height: hh });
  let err = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      if (meta && meta.decoderConfig && meta.decoderConfig.description) mux.setDescription(new Uint8Array(meta.decoderConfig.description));
      const buf = new Uint8Array(chunk.byteLength); chunk.copyTo(buf);
      mux.add(buf, chunk.timestamp, chunk.duration, chunk.type === 'key');
    },
    error: e => { err = e; },
  });
  enc.configure(cfg);
  const c = makeCanvas(w, hh), x = c.getContext('2d');
  const bg = p.bg === 'transparent' ? '#ffffff' : p.bg;
  const tick = 1e6 / p.fps;
  let t = 0, n = 0;
  const total = frames.length * repeat;
  for (let r = 0; r < repeat; r++) {
    for (let i = 0; i < frames.length; i++) {
      if (isCancelled()) { try { enc.close(); } catch (e) { /* 무시 */ } throw new Error('취소됨'); }
      if (err) throw err;
      const f = frames[i];
      const bmp = await frameBitmap(f);
      paint(x, bmp, w, hh, bg);
      bmp.close && bmp.close();
      const dur = Math.round(tick * (f.hold || 1));
      const vf = new VideoFrame(c, { timestamp: Math.round(t), duration: dur });
      enc.encode(vf, { keyFrame: n % 24 === 0 });
      vf.close();
      t += dur; n++;
      while (enc.encodeQueueSize > 3) await new Promise(res => setTimeout(res, 8));
      setP(n / total * 0.95, `동영상 만드는 중 ${n} / ${total}`);
    }
  }
  await enc.flush();
  enc.close();
  if (err) throw err;
  let note = null;
  if (job.withMusic) {
    setP(0.96, '배경음악 넣는 중…');
    try {
      const pcm = await renderPCM(p.music, t / 1e6);
      const a = await encodeAudio(pcm.L, pcm.R);
      if (a && a.chunks.length) {
        mux.setAudio({ codec: a.codec, sampleRate: 48000, channels: 2, description: a.description, bitrate: a.bitrate });
        for (const c of a.chunks) mux.addAudio(c.data, c.dur);
      } else note = '이 기기에서는 소리 인코딩을 지원하지 않아 영상만 저장했어요.';
    } catch (e) { console.error(e); note = '배경음악을 넣지 못했어요: ' + e.message; }
  }
  setP(1, '마무리 중…');
  const blob = mux.finalize();
  return { blob, name: safeName(p.name) + '.mp4', mime: 'video/mp4', w, h: hh, note };
}

// WebCodecs가 없을 때: 실시간 녹화
async function makeVideoRecorder(job) {
  const { ed, frames, repeat, setP, isCancelled } = job;
  const p = ed.project;
  if (typeof MediaRecorder === 'undefined') throw new Error('이 기기에서는 동영상 인코딩을 지원하지 않아요. GIF로 내보내 보세요.');
  const { w, h: hh } = targetSize(p, 720);
  const c = makeCanvas(w, hh), x = c.getContext('2d');
  const bg = p.bg === 'transparent' ? '#ffffff' : p.bg;
  const bmps = [];
  for (let i = 0; i < frames.length; i++) { bmps.push(await frameBitmap(frames[i])); setP(i / frames.length * 0.2, '준비 중…'); }
  const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const mime = types.find(t => MediaRecorder.isTypeSupported(t)) || '';
  const stream = c.captureStream(0);
  const track = stream.getVideoTracks()[0];
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6e6 });
  const chunks = [];
  rec.ondataavailable = e => e.data.size && chunks.push(e.data);
  const done = new Promise(r => rec.onstop = r);
  paint(x, bmps[0], w, hh, bg); track.requestFrame && track.requestFrame();
  rec.start();
  const tick = 1000 / p.fps;
  const total = frames.length * repeat;
  let n = 0;
  for (let r = 0; r < repeat; r++) for (let i = 0; i < frames.length; i++) {
    if (isCancelled()) { rec.stop(); throw new Error('취소됨'); }
    paint(x, bmps[i], w, hh, bg); track.requestFrame && track.requestFrame();
    await new Promise(res => setTimeout(res, tick * (frames[i].hold || 1)));
    n++; setP(0.2 + n / total * 0.8, `녹화 중 ${n} / ${total}`);
  }
  rec.stop();
  await done;
  bmps.forEach(b => b.close && b.close());
  const type = (mime.split(';')[0]) || 'video/webm';
  const blob = new Blob(chunks, { type });
  return { blob, name: safeName(p.name) + (type.includes('mp4') ? '.mp4' : '.webm'), mime: type, w, h: hh, note: '이 기기는 빠른 인코딩을 지원하지 않아 실시간으로 녹화했어요.' };
}

// ---------- GIF ----------
async function makeGif(job) {
  const { ed, frames, size, repeat, setP, isCancelled } = job;
  const p = ed.project;
  const { w, h: hh } = targetSize(p, size);
  const c = makeCanvas(w, hh), x = c.getContext('2d', { willReadFrequently: true });
  const bg = p.bg === 'transparent' ? '#ffffff' : p.bg;
  // 1) 팔레트용 샘플
  const samples = [];
  const step = Math.max(1, Math.floor(frames.length / 24));
  for (let i = 0; i < frames.length; i += step) {
    const bmp = await frameBitmap(frames[i]);
    paint(x, bmp, w, hh, bg); bmp.close && bmp.close();
    const d = x.getImageData(0, 0, w, hh).data;
    const stride = Math.max(1, Math.floor((w * hh) / 6000)) * 4;
    for (let j = 0; j < d.length; j += stride) samples.push(d[j], d[j + 1], d[j + 2]);
    setP(i / frames.length * 0.15, '색 정리 중…');
  }
  const { pal, count } = buildPalette(new Uint8Array(samples), 255);
  const gif = new GifEncoder(w, hh, pal, count);
  // 2) 프레임
  let n = 0, tAcc = 0, cs = 0;
  const total = frames.length * repeat;
  for (let r = 0; r < repeat; r++) for (let i = 0; i < frames.length; i++) {
    if (isCancelled()) throw new Error('취소됨');
    const bmp = await frameBitmap(frames[i]);
    paint(x, bmp, w, hh, bg); bmp.close && bmp.close();
    tAcc += (frames[i].hold || 1) / p.fps;
    const target = Math.round(tAcc * 100);
    const delay = target - cs; cs = target;
    gif.addFrame(x.getImageData(0, 0, w, hh).data, delay);
    n++;
    setP(0.15 + n / total * 0.83, `GIF 만드는 중 ${n} / ${total}`);
    if (n % 2 === 0) await new Promise(res => setTimeout(res, 0));
  }
  const blob = gif.finish();
  return { blob, name: safeName(p.name) + '.gif', mime: 'image/gif', w, h: hh };
}

// ---------- ZIP ----------
async function makeZip(job) {
  const { ed, frames, size, keepAlpha, setP, isCancelled } = job;
  const p = ed.project;
  const { w, h: hh } = targetSize(p, size);
  const c = makeCanvas(w, hh), x = c.getContext('2d');
  const bg = p.bg === 'transparent' ? (keepAlpha ? null : '#ffffff') : p.bg;
  const zip = new ZipWriter();
  let n = 0;
  const toBlob = () => new Promise(r => c.toBlob(r, 'image/png'));
  for (let i = 0; i < frames.length; i++) {
    if (isCancelled()) throw new Error('취소됨');
    const bmp = await frameBitmap(frames[i]);
    paint(x, bmp, w, hh, bg); bmp.close && bmp.close();
    const b = await toBlob();
    for (let k = 0; k < (frames[i].hold || 1); k++) {
      n++;
      await zip.add(`${safeName(p.name)}_${String(n).padStart(4, '0')}.png`, b);
    }
    setP((i + 1) / frames.length, `이미지 묶는 중 ${i + 1} / ${frames.length}`);
  }
  const blob = zip.finish();
  return { blob, name: safeName(p.name) + '_frames.zip', mime: 'application/zip', w, h: hh, note: `프레임 길이(×2 등)만큼 같은 그림을 반복해 ${n}장으로 저장했어요 · ${p.fps}fps 기준` };
}
