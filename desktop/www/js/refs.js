import { $, h, toast, modal, rangeRow, seg } from './ui.js';
import { icon } from './icons.js';
import { db, uid } from './db.js';
import { saveProject, blobUrl, dropBlobUrl } from './store.js';
import { iconEl } from './ui.js';
import { fitToCanvas } from './ai.js';
import { openTidy } from './refproc.js';

const toBlob = (c, type = 'image/jpeg', q = 0.92) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('변환 실패')), type, q));

// 대고 그리기용 참고 이미지 (최종 프레임에는 찍히지 않음)
export class RefManager {
  constructor(ed) {
    this.ed = ed;
    this.wrap = $('#refWrap');
    this.img = $('#refImg');
    this.list = [];
    this.tf = null;
  }
  get state() { return this.ed.project.ref; }
  get cur() { return this.list[this.state.index] || null; }

  load() {
    const p = this.ed.project;
    if (!p.ref) p.ref = { index: 0, opacity: 0.4, visible: true, onTop: false, gray: false };
    this.list = p.refs || (p.refs = []);
    this.show();
  }
  unload() { this.img.removeAttribute('src'); this.wrap.hidden = true; this.list = []; this.tf = null; this.updateBar(); }

  // 화면 위쪽의 빠른 막대: 투명도 · 위치 · 숨기기 · 삭제
  updateBar() {
    const bar = $('#refBar');
    if (!bar) return;
    const st = this.ed.project && this.ed.project.ref, r = this.cur;
    if (!r || !st) { bar.hidden = true; bar.innerHTML = ''; return; }
    bar.hidden = false;
    bar.innerHTML = '';
    const val = h('span.rb-v', Math.round(st.opacity * 100) + '%');
    const sl = h('input', { type: 'range', min: 5, max: 100, value: Math.round(st.opacity * 100) });
    sl.addEventListener('input', () => { val.textContent = sl.value + '%'; this.state.opacity = sl.value / 100; this.wrap.style.opacity = this.state.opacity; this.saveSoon(); });
    const btn = (ic, label, fn, cls = '') => { const b = h('button.ib' + (cls ? '.' + cls : ''), { onclick: fn }); b.append(iconEl(ic, 's'), h('span', label)); return b; };
    bar.append(
      h('span.rb-t', `참고 이미지${this.list.length > 1 ? ` ${this.state.index + 1}/${this.list.length}` : ''}`),
      sl, val,
      btn(st.visible ? 'eyeOff' : 'eye', st.visible ? '숨기기' : '보이기', () => this.set('visible', !st.visible)),
      btn('wand', '다듬기', () => openTidy(this)),
      btn('fit', '위치', () => this.beginAdjust()),
      btn('trash', '삭제', async () => { await this.remove(this.state.index); toast('참고 이미지를 지웠어요'); }, 'del'),
    );
  }

  async show() {
    const st = this.state, r = this.cur;
    this.wrap.hidden = !r || !st.visible;
    this.wrap.classList.toggle('on-top', !!st.onTop);
    this.wrap.classList.toggle('gray', !!st.gray);
    this.wrap.style.opacity = st.opacity;
    this.updateBtn();
    this.updateBar();
    if (!r) { this.img.removeAttribute('src'); this.tf = null; return; }
    if (!r.tf) r.tf = this.fitTf(r);
    this.tf = r.tf;
    const u = await blobUrl(r.procId || r.blobId);
    if (this.cur !== r) return;
    if (this.img.getAttribute('src') !== u) this.img.src = u;
    this.img.style.width = r.w + 'px'; this.img.style.height = r.h + 'px';
    this.applyTf();
  }
  fitTf(r) {
    const ed = this.ed;
    const s = Math.min(ed.W / r.w, ed.H / r.h);
    return { cx: ed.W / 2, cy: ed.H / 2, s, rot: 0, flip: false };
  }
  applyTf() {
    const r = this.cur, t = this.tf;
    if (!r || !t) return;
    this.img.style.transform = `translate(${t.cx - r.w / 2}px, ${t.cy - r.h / 2}px) rotate(${t.rot}rad) scale(${t.s * (t.flip ? -1 : 1)}, ${t.s})`;
  }
  updateBtn() {
    const b = document.querySelector('[data-panel=ref]');
    if (b) b.classList.toggle('toggle-on', !!this.cur && this.state.visible);
  }
  saveSoon() {
    clearTimeout(this.t);
    this.t = setTimeout(() => saveProject(this.ed.project), 500);
  }

  async addFiles(files) {
    let added = 0, first = -1;
    for (const f of files) {
      try {
        const r = await this._fromBlob(f);
        if (first < 0) first = this.list.length - 1;
        added++;
        void r;
      } catch (e) { console.warn(e); }
    }
    if (!added) { toast('이미지를 불러오지 못했어요'); return 0; }
    this.state.index = first;
    this.state.visible = true;
    await saveProject(this.ed.project);
    this.show();
    toast(added > 1 ? `참고 이미지 ${added}장을 추가했어요` : '참고 이미지를 추가했어요');
    return added;
  }
  async _fromBlob(blob) {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close && bmp.close();
    const lossless = /png|webp|gif/.test(blob.type || '');
    const b = lossless ? await toBlob(c, 'image/png') : await toBlob(c, 'image/jpeg', 0.95);
    const id = await db.putBlob(b);
    const r = { id: uid(), blobId: id, w: c.width, h: c.height, tf: null };
    this.list.push(r);
    return r;
  }
  async addBlob(blob) {
    await this._fromBlob(blob);
    this.state.index = this.list.length - 1;
    this.state.visible = true;
    await saveProject(this.ed.project);
    this.show();
  }
  select(i) { this.state.index = Math.max(0, Math.min(this.list.length - 1, i)); this.saveSoon(); this.show(); }
  next(quiet) {
    if (this.state.index < this.list.length - 1) {
      this.state.index++;
      // 다음 장도 같은 위치·크기 유지
      const prev = this.list[this.state.index - 1], r = this.cur;
      if (prev && prev.tf && !r.tf && prev.w === r.w && prev.h === r.h) r.tf = { ...prev.tf };
      this.saveSoon(); this.show();
      if (quiet) this.ed.hint(`참고 이미지 ${this.state.index + 1} / ${this.list.length}`, 900);
    }
  }
  async remove(i) {
    const r = this.list[i]; if (!r) return;
    this.list.splice(i, 1);
    dropBlobUrl(r.blobId); if (r.procId) dropBlobUrl(r.procId);
    await db.delBlobs([r.blobId, r.procId].filter(Boolean));
    if (this.state.index >= this.list.length) this.state.index = Math.max(0, this.list.length - 1);
    await saveProject(this.ed.project);
    this.show();
  }
  async removeAll() {
    const ids = this.list.flatMap(r => [r.blobId, r.procId].filter(Boolean));
    ids.forEach(dropBlobUrl);
    this.list.splice(0);
    this.state.index = 0;
    await db.delBlobs(ids);
    await saveProject(this.ed.project);
    this.show();
  }
  set(k, v) { this.state[k] = v; this.saveSoon(); this.show(); }
  fit() { const r = this.cur; if (!r) return; r.tf = this.fitTf(r); this.tf = r.tf; this.applyTf(); this.saveSoon(); }
  fill() { const r = this.cur, ed = this.ed; if (!r) return; r.tf = { ...this.fitTf(r), s: Math.max(ed.W / r.w, ed.H / r.h) }; this.tf = r.tf; this.applyTf(); this.saveSoon(); }
  flip() { if (!this.tf) return; this.tf.flip = !this.tf.flip; this.applyTf(); this.saveSoon(); }
  // 모든 참고 이미지에 지금 위치 적용
  applyToAll() { const t = this.tf; if (!t) return; for (const r of this.list) r.tf = { ...t }; this.saveSoon(); toast('모든 참고 이미지에 같은 위치를 적용했어요'); }

  beginAdjust() {
    const ed = this.ed;
    if (!this.cur) return;
    this.prevTool = ed.toolId === 'refadjust' ? (this.prevTool || 'brush') : ed.toolId;
    this.backupTf = { ...this.tf };
    ed.setTool('refadjust', true);
    const bar = ed.ctxbar;
    bar.innerHTML = '';
    const b = (ic, label, fn) => { const x = h('button.ib', { onclick: fn }); x.innerHTML = icon(ic, 's') + `<span>${label}</span>`; return x; };
    bar.append(...[
      h('span', { style: { fontSize: '12.5px', color: 'var(--text-2)', padding: '0 8px' } }, '한 손가락: 이동 · 두 손가락: 크기/회전'),
      h('span.div'),
      b('fit', '맞춤', () => this.fit()),
      b('flipH', '반전', () => this.flip()),
      this.list.length > 1 ? b('images', '모두 적용', () => this.applyToAll()) : null,
      h('span.div'),
      h('button.btn.sm.ghost', { onclick: () => { Object.assign(this.tf, this.backupTf); this.applyTf(); this.endAdjust(); } }, '취소'),
      h('button.btn.sm.primary', { onclick: () => this.endAdjust() }, '완료'),
    ].filter(Boolean));
    bar.hidden = false;
    this.wrap.hidden = false;
    this.wrap.style.outline = '2px dashed #2f6fe4';
  }
  endAdjust(fromSetTool) {
    const ed = this.ed;
    ed.ctxbar.hidden = true;
    this.wrap.style.outline = '';
    this.saveSoon();
    if (!fromSetTool) ed.setTool(this.prevTool || 'brush', true);
  }

  // 동영상에서 참고 이미지 뽑기 (따라 그리기용)
  async fromVideo(file, mode = 'ref') {
    const ed = this.ed;
    const url = URL.createObjectURL(file);
    const v = h('video', { muted: true, playsinline: true, preload: 'auto', src: url });
    v.muted = true;
    try {
      await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('동영상을 열 수 없어요')); });
    } catch (e) { toast(e.message); URL.revokeObjectURL(url); return; }
    const dur = v.duration;
    if (!isFinite(dur) || dur <= 0) { toast('동영상 길이를 알 수 없어요'); return; }
    let fps = Math.min(ed.project.fps, 12), start = 0, end = Math.min(dur, 10);
    const info = h('div.help');
    const upd = () => { const n = Math.max(1, Math.floor((end - start) * fps)); info.textContent = `${n}장을 뽑아요 (최대 150장)`; };
    const fpsSeg = seg([4, 6, 8, 12, 24].map(x => ({ value: x, label: x + '장/초' })), fps, x => { fps = x; upd(); });
    const startR = rangeRow('시작', { min: 0, max: Math.max(0, dur - 0.1), step: 0.1, value: 0, fmt: x => x.toFixed(1) + '초', onInput: x => { start = x; if (end < start) { end = Math.min(dur, start + 1); endR.set(end); } upd(); } });
    const endR = rangeRow('끝', { min: 0.1, max: dur, step: 0.1, value: end, fmt: x => x.toFixed(1) + '초', onInput: x => { end = Math.max(start + 0.1, x); upd(); } });
    const prog = h('div.progress', { hidden: true }, h('div'));
    upd();
    const md = modal({
      title: mode === 'frames' ? '영상을 프레임으로 넣기' : '동영상에서 참고 이미지 뽑기',
      body: h('div', h('div.field', h('label', '얼마나 자주'), fpsSeg), startR, endR, info, prog),
      actions: [{ label: '취소', fn: () => md.close() }, { label: mode === 'frames' ? '프레임으로 넣기' : '뽑기', primary: true, fn: async () => {
        md.setActions([]);
        prog.hidden = false;
        const times = [];
        for (let t = start; t < end && times.length < 150; t += 1 / fps) times.push(t);
        const k = Math.min(1, 1920 / Math.max(v.videoWidth, v.videoHeight));
        const c = document.createElement('canvas'); c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
        const x = c.getContext('2d');
        const firstIndex = this.list.length;
        for (let i = 0; i < times.length; i++) {
          v.currentTime = times[i];
          await new Promise(r => { const on = () => { v.removeEventListener('seeked', on); r(); }; v.addEventListener('seeked', on); setTimeout(on, 2500); });
          x.drawImage(v, 0, 0, c.width, c.height);
          if (mode === 'frames') { const tl = ed.timeline; await tl.addFrameFromCanvas(fitToCanvas(c, ed.W, ed.H), tl.frames.length); }
          else { const b = await toBlob(c, 'image/jpeg', 0.88); await this._fromBlob(b); }
          prog.firstChild.style.width = ((i + 1) / times.length * 100) + '%';
        }
        URL.revokeObjectURL(url);
        if (mode === 'frames') { URL.revokeObjectURL(url); md.close(); toast(`영상에서 ${times.length}장을 프레임으로 넣었어요`, { ms: 3000 }); return; }
        // 첫 장 위치를 모두에 적용
        const t0 = this.fitTf(this.list[firstIndex]);
        for (let i = firstIndex; i < this.list.length; i++) this.list[i].tf = { ...t0 };
        this.state.index = firstIndex; this.state.visible = true;
        await saveProject(ed.project);
        this.show();
        md.close();
        toast(`${times.length}장을 참고 이미지로 넣었어요 · 촬영하면 다음 장으로 넘어가요`, { ms: 3200 });
      } }],
      onClose: () => URL.revokeObjectURL(url),
    });
  }
}
