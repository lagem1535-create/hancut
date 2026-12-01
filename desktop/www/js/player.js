import { h, toast, pushBack, stepper } from './ui.js';
import { icon } from './icons.js';
import { db } from './db.js';
import { saveProject, blobUrl } from './store.js';

export function openPlayer(ed, { start = 0 } = {}) {
  const tl = ed.timeline;
  if (!tl.frames.length) { toast('먼저 프레임을 촬영하세요'); return; }
  const p = ed.project;
  const root = document.getElementById('layer-root');
  let fps = p.fps, playing = true, loop = true, pingpong = false, dir = 1, tick = 0;
  let includeDraft = false;
  let frames = [], cum = [];
  let idx = 0;
  const cache = new Map();
  let closed = false, raf = 0;

  // 프레임 목록 (그리는 중인 그림을 넣을 수도 있음)
  function buildList() {
    frames = tl.frames.slice();
    if (includeDraft && !ed.editing) {
      const c = ed.layers.flatten(Math.min(1, 1600 / Math.max(ed.W, ed.H)));
      frames.splice(tl.insertAt, 0, { id: '__draft', hold: 1, canvas: c });
    }
    cum = [0];
    for (const f of frames) cum.push(cum[cum.length - 1] + (f.hold || 1));
    for (const pr of cache.values()) pr.then(b => b && b.close && b.close());
    cache.clear();
    scrub.max = frames.length - 1;
  }

  // 배경음악
  const music = p.music && p.music.enabled !== false ? p.music : null;
  let musicOn = !!music, audio = null;
  if (music) blobUrl(music.blobId).then(u => { if (closed || !u) return; audio = new Audio(u); audio.volume = Math.min(1, music.volume ?? 1); syncAudio(true); });
  const animTime = () => (cum[idx] + tick) / fps;
  function syncAudio(force) {
    if (!audio) return;
    if (!playing || !musicOn) { if (!audio.paused) audio.pause(); return; }
    const exp = (music.offset || 0) + animTime();
    if (pingpong) { if (force) audio.currentTime = (music.offset || 0) + animTime(); }
    else if (force || Math.abs(audio.currentTime - exp) > 0.18) audio.currentTime = exp;
    if (audio.paused) audio.play().catch(() => {});
  }

  const cv = h('canvas');
  const ctx = cv.getContext('2d');
  const counter = h('span.pc');
  const scrub = h('input', { type: 'range', min: 0, max: 0, step: 1, value: 0 });
  const playBtn = h('button.play-big', { 'aria-label': '재생/정지' });
  const mk = (ic, title, on) => { const b = h('button.ib' + (on ? '.on' : ''), { title }); b.innerHTML = icon(ic); return b; };
  const loopBtn = mk('loop', '반복', true);
  const ppBtn = mk('pingpong', '왕복');
  const prevBtn = mk('left', '이전');
  const nextBtn = mk('right', '다음');
  const musicBtn = mk('music', '배경음악', musicOn);
  musicBtn.hidden = !music;
  const draftBtn = h('button.ib', { title: '그리는 중인 그림도 넣어서 보기' });
  draftBtn.innerHTML = icon('paper') + '<span style="font-size:12.5px">그리는 중 포함</span>';
  draftBtn.hidden = !!ed.editing;
  const fpsEl = stepper(fps, { min: 1, max: 30, fmt: v => v + ' fps', onChange: v => { fps = v; p.fps = v; saveProject(p, false); tl.renderInfo(); syncAudio(true); } });
  const closeBtn = h('button.ib', { 'aria-label': '닫기' }); closeBtn.innerHTML = icon('close');
  const info = h('div', { style: { fontSize: '12px', color: '#999' } });
  const el = h('div.player',
    h('div.player-top', h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, closeBtn, h('b', { style: { fontSize: '15px' } }, p.name)),
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, info, draftBtn)),
    h('div.player-stage', cv),
    h('div.player-bar',
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '12px' } }, counter, scrub),
      h('div.player-ctl', loopBtn, ppBtn, musicBtn, h('span', { style: { width: '14px' } }), prevBtn, playBtn, nextBtn, h('span', { style: { width: '14px' } }), fpsEl)));
  root.append(el);
  buildList();
  idx = Math.min(start, frames.length - 1);
  const setInfo = () => { info.textContent = `${frames.length}프레임 · ${(cum[frames.length] / fps).toFixed(1)}초` + (music ? ' · ♪' : ''); };
  setInfo();

  const dpr = devicePixelRatio || 1;
  function layout() {
    const st = el.querySelector('.player-stage');
    const r = st.getBoundingClientRect();
    const k = Math.min((r.width - 40) / p.w, (r.height - 20) / p.h);
    const cw = Math.max(50, Math.round(p.w * k)), chh = Math.max(50, Math.round(p.h * k));
    cv.style.width = cw + 'px'; cv.style.height = chh + 'px';
    cv.width = Math.round(cw * dpr); cv.height = Math.round(chh * dpr);
    draw();
  }
  async function bitmap(i) {
    if (cache.has(i)) return cache.get(i);
    const f = frames[i];
    const opt = { resizeWidth: Math.min(p.w, Math.max(1, cv.width)), resizeHeight: Math.min(p.h, Math.max(1, cv.height)), resizeQuality: 'high' };
    const pr = (async () => {
      if (!f) return null;
      if (f.canvas) return createImageBitmap(f.canvas, opt);
      const b = await db.getBlob(f.flatId);
      if (!b) return null;
      try { return await createImageBitmap(b, opt); } catch (e) { return createImageBitmap(b); }
    })();
    cache.set(i, pr);
    return pr;
  }
  let shown = -1;
  async function draw() {
    const i = idx;
    const bmp = await bitmap(i);
    if (i !== idx && shown >= 0) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = p.bg === 'transparent' ? '#fff' : p.bg;
    ctx.fillRect(0, 0, cv.width, cv.height);
    if (bmp) ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
    shown = i;
    const f = frames[i];
    counter.textContent = f && f.canvas ? `그리는 중 / ${frames.length}` : `${i + 1} / ${frames.length}`;
    scrub.value = i;
  }
  (async () => { for (let i = 0; i < frames.length; i++) { if (closed) return; await bitmap((idx + i) % frames.length); } })();

  function advance() {
    const n = frames.length;
    if (n === 1) return;
    let ni = idx + dir, wrapped = false;
    if (pingpong) {
      if (ni >= n) { dir = -1; ni = n - 2; }
      else if (ni < 0) { dir = 1; ni = 1; wrapped = true; if (!loop) { playing = false; syncPlay(); ni = 0; } }
    } else if (ni >= n) {
      if (loop) { ni = 0; wrapped = true; } else { playing = false; syncPlay(); ni = n - 1; }
    }
    idx = Math.max(0, Math.min(n - 1, ni));
    if (wrapped) syncAudio(true);
  }
  let last = performance.now(), acc = 0, check = 0;
  function loopFn(t) {
    if (closed) return;
    const dt = Math.min(250, t - last); last = t;
    if (playing) {
      acc += dt;
      const tickMs = 1000 / fps;
      while (acc >= tickMs) {
        acc -= tickMs; tick++;
        if (tick >= (frames[idx].hold || 1)) { tick = 0; advance(); draw(); bitmap((idx + 2) % frames.length); }
      }
      if ((check += dt) > 500) { check = 0; syncAudio(false); }
    }
    raf = requestAnimationFrame(loopFn);
  }
  function syncPlay() { playBtn.innerHTML = icon(playing ? 'pause' : 'play', 'l'); syncAudio(true); }
  const seek = i => { playing = false; tick = 0; syncPlay(); idx = (i + frames.length) % frames.length; draw(); };
  playBtn.onclick = () => { playing = !playing; if (playing && !loop && idx === frames.length - 1 && !pingpong) { idx = 0; draw(); } acc = 0; tick = 0; syncPlay(); };
  loopBtn.onclick = () => { loop = !loop; loopBtn.classList.toggle('on', loop); };
  ppBtn.onclick = () => { pingpong = !pingpong; dir = 1; ppBtn.classList.toggle('on', pingpong); syncAudio(true); };
  musicBtn.onclick = () => { musicOn = !musicOn; musicBtn.classList.toggle('on', musicOn); syncAudio(true); };
  draftBtn.onclick = () => {
    includeDraft = !includeDraft;
    draftBtn.classList.toggle('on', includeDraft);
    buildList(); setInfo();
    idx = Math.min(idx, frames.length - 1); tick = 0; draw(); syncAudio(true);
  };
  prevBtn.onclick = () => seek(idx - 1);
  nextBtn.onclick = () => seek(idx + 1);
  scrub.oninput = () => seek(+scrub.value);
  cv.onclick = () => playBtn.onclick();
  const onKey = e => { if (e.key === ' ') { e.preventDefault(); playBtn.onclick(); } else if (e.key === 'ArrowLeft') prevBtn.onclick(); else if (e.key === 'ArrowRight') nextBtn.onclick(); };
  window.addEventListener('keydown', onKey);
  const onResize = () => layout();
  window.addEventListener('resize', onResize);
  const unBack = pushBack(() => close());
  function close() {
    closed = true;
    cancelAnimationFrame(raf);
    unBack();
    if (audio) { audio.pause(); audio.src = ''; }
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    el.remove();
    for (const pr of cache.values()) pr.then(b => b && b.close && b.close());
    cache.clear();
  }
  closeBtn.onclick = close;
  syncPlay();
  requestAnimationFrame(() => { layout(); last = performance.now(); raf = requestAnimationFrame(loopFn); });
}
