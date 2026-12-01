import { h, modal, toast, pickFiles, rangeRow, toggleRow, iconEl } from './ui.js';
import { db } from './db.js';
import { saveProject, blobUrl, dropBlobUrl } from './store.js';

export const RATE = 48000;
const fmtT = s => { s = Math.max(0, s); const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };

// 애니메이션 전체 길이(초)
export function animSeconds(ed, repeat = 1) {
  const ticks = ed.timeline.frames.reduce((a, f) => a + (f.hold || 1), 0);
  return ticks / ed.project.fps * repeat;
}

const decoded = new Map();
export async function decodeMusic(blobId) {
  if (decoded.has(blobId)) return decoded.get(blobId);
  const b = await db.getBlob(blobId);
  if (!b) throw new Error('음악 파일을 찾을 수 없어요');
  const ac = new OfflineAudioContext(2, 1, RATE);
  const buf = await ac.decodeAudioData(await b.arrayBuffer());
  decoded.clear();
  decoded.set(blobId, buf);
  return buf;
}

// 내보낼 길이만큼 소리 데이터 만들기 (볼륨·끝부분 페이드 적용)
export async function renderPCM(music, seconds) {
  const buf = await decodeMusic(music.blobId);
  const n = Math.max(1, Math.round(seconds * RATE));
  const L = new Float32Array(n), R = new Float32Array(n);
  const c0 = buf.getChannelData(0), c1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : c0;
  const s0 = Math.round((music.offset || 0) * buf.sampleRate);
  const vol = music.volume ?? 1;
  const fadeOut = Math.min(0.6, seconds * 0.2) * RATE, fadeIn = 0.02 * RATE;
  for (let i = 0; i < n; i++) {
    const j = s0 + i;
    if (j >= buf.length) break;
    let g = vol;
    if (i < fadeIn) g *= i / fadeIn;
    if (i > n - fadeOut) g *= Math.max(0, (n - i) / fadeOut);
    L[i] = c0[j] * g; R[i] = c1[j] * g;
  }
  return { L, R };
}

// WebCodecs로 AAC(우선) 또는 Opus 인코딩
export async function encodeAudio(L, R, onProgress) {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return null;
  const cands = [['mp4a.40.2', 'aac'], ['opus', 'opus']];
  let pick = null;
  for (const [codec, kind] of cands) {
    const cfg = { codec, sampleRate: RATE, numberOfChannels: 2, bitrate: 160000 };
    try { const s = await AudioEncoder.isConfigSupported(cfg); if (s.supported) { pick = { cfg, kind }; break; } } catch (e) { /* 다음 */ }
  }
  if (!pick) return null;
  const chunks = [];
  let desc = null, err = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      if (meta && meta.decoderConfig && meta.decoderConfig.description && !desc) desc = new Uint8Array(meta.decoderConfig.description);
      const d = new Uint8Array(chunk.byteLength); chunk.copyTo(d);
      const dur = chunk.duration ? Math.round(chunk.duration * RATE / 1e6) : (pick.kind === 'aac' ? 1024 : 960);
      chunks.push({ data: d, dur });
    },
    error: e => { err = e; },
  });
  enc.configure(pick.cfg);
  const N = L.length, step = 4800;
  for (let i = 0; i < N; i += step) {
    if (err) throw err;
    const n = Math.min(step, N - i);
    const data = new Float32Array(n * 2);
    data.set(L.subarray(i, i + n), 0); data.set(R.subarray(i, i + n), n);
    const ad = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(i / RATE * 1e6), data });
    enc.encode(ad); ad.close();
    if (enc.encodeQueueSize > 8) await new Promise(r => setTimeout(r, 4));
    onProgress && onProgress(i / N);
  }
  await enc.flush();
  enc.close();
  if (err) throw err;
  return { codec: pick.kind, description: desc, chunks, bitrate: pick.cfg.bitrate };
}

// ---------- 배경음악 창 ----------
export function openMusic(ed) {
  const p = ed.project;
  let audio = null, playing = false, stopT = null;
  const body = h('div');
  const stop = () => { if (audio) { audio.pause(); } playing = false; clearTimeout(stopT); if (playBtn) playBtn.lastChild.textContent = '미리 듣기'; };
  let playBtn = null;
  const render = async () => {
    stop();
    body.innerHTML = '';
    const m = p.music;
    if (!m) {
      body.append(h('div.rp-empty', '애니메이션에 깔 음악을 불러오세요.', h('br'), '재생할 때와 MP4로 내보낼 때 함께 들어가요.'),
        h('div.sec', h('button.btn.primary.block', { onclick: pick }, iconEl('plus', 's'), '음악 파일 불러오기')));
      return;
    }
    const len = animSeconds(ed);
    audio = new Audio(await blobUrl(m.blobId));
    audio.volume = Math.min(1, m.volume ?? 1);
    playBtn = h('button.btn.sm', { onclick: () => {
      if (playing) { stop(); return; }
      audio.currentTime = m.offset || 0; audio.volume = Math.min(1, m.volume ?? 1);
      audio.play().catch(() => toast('재생할 수 없어요'));
      playing = true; playBtn.lastChild.textContent = '멈추기';
      stopT = setTimeout(stop, Math.max(1, len || 5) * 1000);
    } }, iconEl('play', 's'), h('span', '미리 듣기'));
    body.append(
      h('div.row', h('div.rl', m.name, h('small', `길이 ${fmtT(m.duration)} · 애니메이션 ${len.toFixed(1)}초`)), playBtn),
      toggleRow('이 음악 사용', '끄면 소리 없이 재생·내보내기', m.enabled !== false, v => { m.enabled = v; saveProject(p, false); }),
      rangeRow('음악 시작 위치', { min: 0, max: Math.max(0.1, (m.duration || 1) - 0.5), step: 0.1, value: m.offset || 0, fmt: v => fmtT(v) + (v % 1 ? '.' + Math.round((v % 1) * 10) : ''), onInput: v => { m.offset = v; }, onChange: () => saveProject(p, false) }),
      rangeRow('볼륨', { min: 0, max: 100, value: Math.round((m.volume ?? 1) * 100), fmt: v => v + '%', onInput: v => { m.volume = v / 100; if (audio) audio.volume = Math.min(1, m.volume); }, onChange: () => saveProject(p, false) }),
      h('div.help', '애니메이션보다 음악이 길면 끝에서 부드럽게 줄어들어요. GIF에는 소리가 들어가지 않아요.'),
      h('div.sec', h('div.btn-row',
        h('button.btn.sm', { onclick: pick }, '다른 음악으로'),
        h('button.btn.sm', { onclick: async () => { stop(); const id = m.blobId; p.music = null; dropBlobUrl(id); await db.delBlobs([id]); await saveProject(p, false); render(); } }, '음악 빼기'))),
    );
  };
  async function pick() {
    const fs = await pickFiles({ accept: 'audio/*' });
    const f = fs[0];
    if (!f) return;
    stop();
    try {
      const url = URL.createObjectURL(f);
      const a = new Audio(url);
      const dur = await new Promise((res, rej) => { a.onloadedmetadata = () => res(a.duration); a.onerror = () => rej(new Error('이 음악 파일은 열 수 없어요')); setTimeout(() => rej(new Error('음악 정보를 읽지 못했어요')), 15000); });
      URL.revokeObjectURL(url);
      const old = p.music && p.music.blobId;
      const id = await db.putBlob(f);
      p.music = { blobId: id, name: f.name || '음악', duration: isFinite(dur) ? dur : 0, offset: 0, volume: 1, enabled: true };
      if (old) { dropBlobUrl(old); await db.delBlobs([old]); }
      await saveProject(p, false);
      render();
      ed.updateMusicBadge && ed.updateMusicBadge();
    } catch (e) { toast(e.message); }
  }
  render();
  modal({ title: '배경음악', body, onClose: () => { stop(); ed.updateMusicBadge && ed.updateMusicBadge(); } });
}
