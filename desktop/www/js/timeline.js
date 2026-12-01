import { $, h, toast, popover, stepper, confirmDialog, menu, modal } from './ui.js';
import { icon } from './icons.js';
import { settings, saveSettings } from './settings.js';
import { db, uid } from './db.js';
import { loadFrames, saveProject, deleteFrameData, blobUrl, dropBlobUrl } from './store.js';
import { Layer } from './layers.js';
import { vibrate } from './native.js';
import { openAI, openAIBatch } from './ai.js';
import { openPlayer } from './player.js';

const toBlob = (c, type = 'image/png', q) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('이미지 변환 실패')), type, q));
const TH = 240; // 썸네일 높이(px)

let audioCtx = null;
function shutterSound() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const ac = audioCtx, t = ac.currentTime;
    const len = Math.floor(ac.sampleRate * 0.06);
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    const src = ac.createBufferSource(); src.buffer = buf;
    const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2400; bp.Q.value = 0.8;
    const g = ac.createGain(); g.gain.setValueAtTime(0.5, t);
    src.connect(bp).connect(g).connect(ac.destination);
    src.start(t);
    const o = ac.createOscillator(); o.frequency.setValueAtTime(1800, t); o.frequency.exponentialRampToValueAtTime(600, t + 0.03);
    const g2 = ac.createGain(); g2.gain.setValueAtTime(0.12, t); g2.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
    o.connect(g2).connect(ac.destination); o.start(t); o.stop(t + 0.05);
  } catch (e) { /* 무시 */ }
}

export class Timeline {
  constructor(ed) {
    this.ed = ed;
    this.strip = $('#strip');
    this.info = $('#tlInfo');
    this.actions = $('#tlActions');
    this.shutterBtn = $('#shutter');
    this.shutterLabel = $('#shutterLabel');
    this.banner = $('#editBanner');
    this.frames = [];
    this.sel = -1;
    this.busy = false;
    this.pendingDel = [];
    this.shutterBtn.addEventListener('click', () => this.shutter());
    this.shutterLabel.addEventListener('click', () => {
      if (this.ed.editing) return;
      settings.afterCapture = settings.afterCapture === 'clear' ? 'keep' : 'clear';
      saveSettings();
      this.updateShutter();
      this.ed.hint(settings.afterCapture === 'clear' ? '촬영하면 캔버스를 비워요 (고정 레이어는 남음)' : '촬영해도 그림을 남겨 두고 이어서 고쳐요', 1800);
    });
    this._bindStrip();
  }

  get insertAt() { return this.sel >= 0 ? this.sel + 1 : this.frames.length; }
  get fps() { return this.ed.project.fps; }

  async load() {
    this.frames = await loadFrames(this.ed.project);
    this.sel = -1;
    this.render();
    this.updateShutter();
  }
  unload() {
    this.flushDeletes();
    this.frames = [];
    this.sel = -1;
    this.strip.innerHTML = '';
    this.banner.hidden = true;
  }

  // ---------- 그리기 ----------
  render(popId) {
    const ed = this.ed, p = ed.project;
    const st = this.strip;
    const sl = st.scrollLeft;
    st.innerHTML = '';
    const w = Math.round(72 * p.w / p.h);
    const editingIdx = ed.editing ? ed.editing.index : -1;
    const draft = () => {
      const d = h('div.fr.draft', { style: { width: Math.max(w, 78) + 'px' }, dataset: { draft: '1' } });
      this.draftCanvas = h('canvas', { width: Math.round(w * 2), height: TH, style: { width: '100%', height: '100%', position: 'absolute', inset: '0' } });
      d.append(this.draftCanvas);
      this._drawDraft(true);
      return d;
    };
    if (!this.frames.length && !ed.editing) {
      st.append(draft(), h('div.tl-empty', '그림을 다 그렸으면 촬영 버튼을 누르세요. 이 앱 안에만 저장돼요.'));
    }
    this.frames.forEach((f, i) => {
      if (i === this.insertAt && this.frames.length) st.append(draft());
      const el = h('div.fr' + (i === this.sel && !ed.editing ? '.sel' : '') + (i === editingIdx ? '.editing' : '') + (f.id === popId ? '.fr-new' : ''),
        { style: { width: w + 'px' }, dataset: { i } });
      const img = h('img', { alt: '' });
      el.append(img, h('span.no', String(i + 1)));
      if (f.hold > 1) el.append(h('span.hold', '×' + f.hold));
      blobUrl(f.thumbId).then(u => { if (u) img.src = u; });
      st.append(el);
    });
    if (this.frames.length && this.insertAt === this.frames.length) st.append(draft());
    this.updateMode();
    st.scrollLeft = sl;
    if (popId) {
      const el = st.querySelector('.fr-new'), d = st.querySelector('.fr.draft');
      const right = (d || el) ? (d || el).offsetLeft + (d || el).offsetWidth + 24 - st.clientWidth : 0;
      if (right > st.scrollLeft) st.scrollTo({ left: right, behavior: 'smooth' });
      else if (el && el.offsetLeft - 20 < st.scrollLeft) st.scrollTo({ left: el.offsetLeft - 20, behavior: 'smooth' });
    }
    this.renderInfo();
    this.renderActions();
  }

  markDraftChanged() {
    clearTimeout(this._dT);
    this._dT = setTimeout(() => this._drawDraft(), 500);
  }
  _drawDraft() {
    const c = this.draftCanvas;
    if (!c || !this.ed.layers) return;
    const x = c.getContext('2d');
    x.clearRect(0, 0, c.width, c.height);
    c.parentNode && c.parentNode.classList.toggle('add', !!this.ed.editing);
    if (this.ed.editing) return;
    this.ed.layers.composite(x, { scale: c.width / this.ed.W });
  }

  totalTicks() { return this.frames.reduce((a, f) => a + (f.hold || 1), 0); }
  renderInfo() {
    const n = this.frames.length;
    const sec = this.totalTicks() / this.fps;
    this.info.innerHTML = `<b>프레임 ${n}</b><span>${this.fps}fps · ${sec.toFixed(1)}초</span>` + (this.sel >= 0 && !this.ed.editing ? `<span>· ${this.sel + 1}번 선택</span>` : '');
  }
  renderActions() {
    const a = this.actions, ed = this.ed;
    a.innerHTML = '';
    const B = (ic, label, fn, opts = {}) => {
      const b = h('button.ib', { onclick: fn, title: label, disabled: opts.disabled });
      b.innerHTML = icon(ic) + (opts.noText ? '' : `<span>${label}</span>`);
      return b;
    };
    const div = () => h('span.div');
    a.append(B('plus', '새 종이', () => this.newPaper()), div());
    if (ed.editing) {

    } else if (this.sel >= 0) {
      const i = this.sel, f = this.frames[i];
      a.append(
        B('edit', '수정', () => this.editFrame(i)),
        B('import', '캔버스로', () => this.importFrame(i)),
        B('copy', '복제', () => this.duplicate(i)),
        B('trash', '삭제', () => this.remove(i)),
        div(),
        B('left', '앞으로', () => this.move(i, i - 1), { noText: true, disabled: i === 0 }),
        B('right', '뒤로', () => this.move(i, i + 1), { noText: true, disabled: i === this.frames.length - 1 }),
        div(),
        B('clock', '×' + (f.hold || 1), e => this.holdPopover(i, e.currentTarget)),
        B('between', 'AI 사이 프레임', () => openAI(ed, { source: 'between', index: i }), { disabled: i >= this.frames.length - 1 }),
        B('play', '여기부터', () => openPlayer(ed, { start: i }), { noText: true }),
        div(),
        B('close', '선택 해제', () => this.select(-1), { noText: true }),
      );
    } else if (this.frames.length) {
      a.append(B('play', '처음부터 재생', () => openPlayer(ed)));
    }
    if (!ed.editing) {
      const more = h('button.ib', { title: '프레임 전체 작업', onclick: e => this.bulkMenu(e.currentTarget) });
      more.innerHTML = icon('more');
      a.append(more);
    }
    const col = h('button.ib', { title: '타임라인 접기', onclick: () => ed.toggleTimeline() });
    col.innerHTML = icon(settings.timelineCollapsed ? 'expand' : 'collapse');
    a.append(col);
  }
  updateShutter() {
    const editing = !!this.ed.editing;
    this.shutterBtn.classList.toggle('save', editing);
    this.shutterLabel.innerHTML = editing ? '완료' : (settings.afterCapture === 'clear' ? '비우고 다음' : '이어 그리기') + ' <span class="caret">▾</span>';
    this.shutterLabel.disabled = editing;
    this.shutterBtn.setAttribute('aria-label', editing ? '프레임 저장' : '촬영');
    this.banner.hidden = !editing;
    this.updateMode();
    if (editing) {
      this.banner.innerHTML = '';
      this.banner.append(
        h('button.btn.primary', { onclick: () => this.saveEdit() }, '완료'),
      );
    }
  }

  select(i) {
    if (this.ed.editing) return;
    this.sel = i === this.sel ? -1 : i;
    this.render();
    this.ed.onion.refresh();
  }

  // ---------- 스트립 터치 (스크롤·탭·길게 눌러 순서 바꾸기) ----------
  _bindStrip() {
    const st = this.strip;
    st.style.touchAction = 'none';
    let s = null, lp = null, raf = null;
    st.addEventListener('wheel', e => { st.scrollLeft += e.deltaY + e.deltaX; e.preventDefault(); }, { passive: false });
    st.addEventListener('pointerdown', e => {
      cancelAnimationFrame(raf);
      const item = e.target.closest('.fr');
      s = { id: e.pointerId, x0: e.clientX, y0: e.clientY, lx: e.clientX, lt: e.timeStamp, v: 0, sc: st.scrollLeft, item, mode: 'pending' };
      try { st.setPointerCapture(e.pointerId); } catch (_) { /* 무시 */ }
      clearTimeout(lp);
      if (item && item.dataset.i != null && !this.ed.editing) lp = setTimeout(() => { if (s && s.mode === 'pending') this._dragStart(s, e); }, 380);
    });
    st.addEventListener('pointermove', e => {
      if (!s || e.pointerId !== s.id) return;
      const dx = e.clientX - s.x0;
      if (s.mode === 'pending' && Math.abs(dx) > 7) { s.mode = 'scroll'; clearTimeout(lp); }
      if (s.mode === 'scroll') {
        st.scrollLeft = s.sc - dx;
        const dt = Math.max(1, e.timeStamp - s.lt);
        s.v = 0.7 * s.v + 0.3 * ((e.clientX - s.lx) / dt);
        s.lx = e.clientX; s.lt = e.timeStamp;
      } else if (s.mode === 'drag') this._dragMove(s, e);
    });
    const end = (e, cancel) => {
      if (!s || e.pointerId !== s.id) return;
      clearTimeout(lp);
      const cur = s; s = null;
      if (cur.mode === 'pending' && !cancel) {
        if (cur.item && cur.item.dataset.i != null) { this.sel = +cur.item.dataset.i; this.editFrame(this.sel); }
        else if (cur.item && cur.item.dataset.draft) {
          if (this.ed.editing) this.leaveEdit();
          else if (this.sel >= 0) this.select(-1);
        }
      } else if (cur.mode === 'scroll') {
        let v = -cur.v * 16;
        const step = () => { if (Math.abs(v) < 0.4) return; st.scrollLeft += v; v *= 0.93; raf = requestAnimationFrame(step); };
        raf = requestAnimationFrame(step);
      } else if (cur.mode === 'drag') this._dragEnd(cur, cancel);
    };
    st.addEventListener('pointerup', e => end(e, false));
    st.addEventListener('pointercancel', e => end(e, true));
  }
  _dragStart(s, e) {
    s.mode = 'drag';
    vibrate(10);
    const r = s.item.getBoundingClientRect();
    s.from = +s.item.dataset.i;
    s.ghost = s.item.cloneNode(true);
    s.ghost.classList.add('fr-ghost');
    Object.assign(s.ghost.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    s.offX = s.x0 - r.left;
    document.body.append(s.ghost);
    s.item.classList.add('dragging');
    s.mark = h('div.drop-mark');
  }
  _dragMove(s, e) {
    const st = this.strip;
    s.ghost.style.left = (e.clientX - s.offX) + 'px';
    const items = [...st.querySelectorAll('.fr[data-i]')];
    let to = items.length;
    for (const it of items) { const r = it.getBoundingClientRect(); if (e.clientX < r.left + r.width / 2) { to = +it.dataset.i; break; } }
    s.to = to;
    const ref = items.find(it => +it.dataset.i === to);
    if (ref) st.insertBefore(s.mark, ref); else st.append(s.mark);
    const sr = st.getBoundingClientRect();
    if (e.clientX < sr.left + 50) st.scrollLeft -= 12;
    else if (e.clientX > sr.right - 50) st.scrollLeft += 12;
  }
  _dragEnd(s, cancel) {
    s.ghost.remove(); s.mark.remove();
    s.item.classList.remove('dragging');
    if (cancel || s.to == null) return;
    let to = s.to;
    if (to > s.from) to--;
    if (to !== s.from) this.move(s.from, to);
  }

  // ---------- 촬영 ----------
  shutter() {
    if (this.ed.editing) this.saveEdit();
    else this.capture();
  }
  async encode(layers) {
    const ed = this.ed;
    const flat = document.createElement('canvas'); flat.width = ed.W; flat.height = ed.H;
    const fx = flat.getContext('2d');
    for (const l of layers) { if (!l.visible) continue; fx.globalAlpha = l.opacity; fx.drawImage(l.canvas, 0, 0); }
    fx.globalAlpha = 1;
    const thumb = ed.thumbCanvas(flat, TH);
    // 빈 레이어는 저장하지 않음 (속도·용량)
    const empty = layers.map(l => l.isEmpty());
    const blobs = await Promise.all([toBlob(flat), toBlob(thumb, 'image/jpeg', 0.86), ...layers.map((l, i) => empty[i] ? null : toBlob(l.canvas))]);
    const ids = blobs.map(b => b ? uid() : null);
    await db.putBlobs(blobs.map((blob, i) => blob ? { id: ids[i], blob } : null).filter(Boolean));
    return {
      flatId: ids[0], thumbId: ids[1],
      layers: layers.map((l, i) => ({ name: l.name, visible: l.visible, opacity: l.opacity, pinned: !!l.pinned, blobId: ids[i + 2] })),
      flat,
    };
  }
  async capture() {
    const ed = this.ed;
    if (this.busy) return;
    if (ed.float) ed.commitFloat();
    if (ed.input.mode === 'draw') return;
    this.busy = true;
    this.shutterBtn.classList.add('busy');
    const fl = $('#flash'); fl.classList.remove('go'); void fl.offsetWidth; fl.classList.add('go');
    if (settings.captureSound) shutterSound();
    if (settings.captureHaptic) vibrate(18);
    try {
      const enc = await this.encode(ed.layers.list);
      const f = { id: uid(), projectId: ed.project.id, hold: 1, layers: enc.layers, flatId: enc.flatId, thumbId: enc.thumbId, createdAt: Date.now() };
      await db.put('frames', f);
      const at = this.insertAt;
      this.frames.splice(at, 0, f);
      ed.project.frameIds = this.frames.map(x => x.id);
      await saveProject(ed.project);
      ed.onion.put(f.id, enc.flat);
      this.sel = at;
      this.render(f.id);
      // 촬영 후 처리
      if (settings.afterCapture === 'clear') {
        const items = [];
        for (const l of ed.layers.list) {
          if (l.pinned) continue; // 고정 레이어는 남김
          const b = l.ctx.getImageData(0, 0, ed.W, ed.H);
          l.ctx.clearRect(0, 0, ed.W, ed.H); l.touch();
          items.push(ed.history.px(l, { x: 0, y: 0 }, b));
        }
        ed.history.pushGroup(items);
        ed.changed();
      }
      if (settings.autoNextRef && ed.refs.list.length > 1) ed.refs.next(true);
      ed.onion.refresh();
    } catch (e) {
      console.error(e);
      toast('촬영 실패: ' + e.message);
    } finally {
      this.busy = false;
      this.shutterBtn.classList.remove('busy');
    }
  }

  // 캔버스(한 장)로 새 프레임 추가 (AI 결과 등)
  async addFrameFromCanvas(canvas, at) {
    const ed = this.ed;
    const l = new Layer(ed.W, ed.H, { name: '레이어 1' });
    l.ctx.drawImage(canvas, 0, 0, ed.W, ed.H);
    const enc = await this.encode([l]);
    const f = { id: uid(), projectId: ed.project.id, hold: 1, layers: enc.layers, flatId: enc.flatId, thumbId: enc.thumbId, createdAt: Date.now() };
    await db.put('frames', f);
    this.frames.splice(at, 0, f);
    ed.project.frameIds = this.frames.map(x => x.id);
    await saveProject(ed.project);
    ed.onion.put(f.id, enc.flat);
    this.sel = at;
    this.render(f.id);
    ed.onion.refresh();
    return f;
  }

  async loadLayers(f) {
    const ed = this.ed;
    const out = [];
    const list = f.layers && f.layers.length ? f.layers : [{ name: '레이어 1', visible: true, opacity: 1, blobId: f.flatId }];
    for (const d of list) {
      const l = new Layer(ed.W, ed.H, { name: d.name, visible: d.visible, opacity: d.opacity, pinned: d.pinned });
      const b = await db.getBlob(d.blobId);
      if (b) { const bmp = await createImageBitmap(b); l.ctx.drawImage(bmp, 0, 0, ed.W, ed.H); bmp.close && bmp.close(); }
      l.dirty = true;
      out.push(l);
    }
    return out;
  }

  // ---------- 프레임 수정 ----------
  async editFrame(i) {
    const ed = this.ed;
    if (this.busy) return;
    if (ed.editing) {
      if (ed.editing.index === i) return;
      await this.saveEdit({ exit: true, quiet: true });
      if (ed.editing) return;
    }
    if (ed.float) ed.commitFloat();
    this.busy = true;
    try {
      await ed.saveDraft();
      const f = this.frames[i];
      const layers = await this.loadLayers(f);
      this.stash = { list: ed.layers.list.slice(), active: ed.layers.index, history: ed.history };
      ed.history = new (ed.history.constructor)(ed.layers, () => ed.updateUndo());
      ed.layers.replaceAll(layers, layers.length - 1);
      ed.editing = { index: i, frame: f };
      ed.updateUndo();
      this.updateShutter();
      this.render();
      ed.onion.refresh();
      ed.hint('고치면 자동으로 저장돼요', 1400);
    } finally { this.busy = false; }
  }
  async saveEdit(o = {}) {
    const { exit = true, quiet = false } = o;
    const ed = this.ed;
    if (!ed.editing) return;
    if (this.busy) { if (quiet) { clearTimeout(this.autoT); this.autoT = setTimeout(() => this.saveEdit(o), 800); } return; }
    if (ed.float) ed.commitFloat();
    this.busy = true;
    this.shutterBtn.classList.add('busy');
    try {
      const f = ed.editing.frame;
      const enc = await this.encode(ed.layers.list);
      const old = [f.flatId, f.thumbId, ...f.layers.map(l => l.blobId)].filter(Boolean);
      old.forEach(dropBlobUrl);
      f.flatId = enc.flatId; f.thumbId = enc.thumbId; f.layers = enc.layers;
      await db.put('frames', f);
      await db.delBlobs(old);
      ed.onion.put(f.id, enc.flat);
      await saveProject(ed.project);
      if (settings.captureHaptic) vibrate(14);
      if (!quiet) toast(`${ed.editing.index + 1}번 프레임을 저장했어요`);
      if (exit) this.exitEdit();
    } catch (e) {
      toast('저장 실패: ' + e.message);
    } finally { this.busy = false; this.shutterBtn.classList.remove('busy'); }
  }
  // 수정을 끝내고 새로 그리는 상태로
  async leaveEdit() {
    if (!this.ed.editing) return;
    await this.saveEdit({ exit: true, quiet: true });
    this.sel = -1; this.render(); this.ed.onion.refresh();
  }
  // 새 종이: 하얀 바탕에서 새 프레임을 시작
  async newPaper() {
    const ed = this.ed;
    if (this.busy) return;
    if (ed.editing) await this.leaveEdit();
    if (ed.float) ed.commitFloat();
    this.sel = -1;
    const items = [];
    for (const l of ed.layers.list) {
      if (l.pinned || l.isEmpty()) continue;
      const b = l.ctx.getImageData(0, 0, ed.W, ed.H);
      l.ctx.clearRect(0, 0, ed.W, ed.H); l.touch();
      items.push(ed.history.px(l, { x: 0, y: 0 }, b));
    }
    if (items.length) { ed.history.pushGroup(items); ed.changed(); }
    this.render(); ed.onion.refresh();
    toast('새 종이를 폈어요', items.length ? { action: { label: '되돌리기', fn: () => ed.undo() } } : undefined);
  }
  // 지금 무엇을 만들고 있는지 테두리·꼬리표로 표시
  updateMode() {
    const ed = this.ed, tag = $('#modeTag'), paper = ed.paper;
    if (!paper || !ed.project) return;
    const editing = !!ed.editing;
    paper.dataset.mode = editing ? 'edit' : 'new';
    if (tag) {
      tag.hidden = false;
      tag.dataset.mode = paper.dataset.mode;
      tag.textContent = `페이지 ${editing ? ed.editing.index + 1 : this.insertAt + 1}`;
    }
  }
  async cancelEdit() {
    const ed = this.ed;
    if (!ed.editing) return;
    if (ed.history.canUndo) {
      const ok = await confirmDialog('고친 내용을 버릴까요?', { ok: '버리기', danger: true, title: '수정 취소' });
      if (!ok) return;
    }
    this.exitEdit();
  }
  exitEdit() {
    const ed = this.ed, s = this.stash;
    if (ed.float) ed.cancelFloat();
    ed.layers.replaceAll(s.list, s.active);
    ed.history = s.history;
    ed.editing = null;
    this.stash = null;
    ed.updateUndo();
    this.updateShutter();
    this.render();
    ed.onion.refresh();
  }

  async importFrame(i) {
    const ed = this.ed;
    const before = ed.layers.snapshot();
    const layers = await this.loadLayers(this.frames[i]);
    ed.layers.replaceAll(layers, layers.length - 1);
    ed.history.pushStruct(before, ed.layers.snapshot());
    ed.changed(true);
    toast(`${i + 1}번 프레임을 캔버스로 가져왔어요`, { action: { label: '되돌리기', fn: () => ed.undo() } });
  }

  async duplicate(i) {
    const ed = this.ed, f = this.frames[i];
    const nf = await this.copyFrame(f);
    this.frames.splice(i + 1, 0, nf);
    ed.project.frameIds = this.frames.map(x => x.id);
    await saveProject(ed.project);
    this.sel = i + 1;
    this.render(nf.id);
    ed.onion.refresh();
  }

  remove(i) {
    const ed = this.ed, f = this.frames[i];
    this.frames.splice(i, 1);
    ed.project.frameIds = this.frames.map(x => x.id);
    saveProject(ed.project);
    const rec = { f, i, restored: false };
    this.pendingDel.push(rec);
    this.sel = Math.min(i, this.frames.length - 1);
    if (!this.frames.length) this.sel = -1;
    this.render();
    ed.onion.refresh();
    toast(`${i + 1}번 프레임을 지웠어요`, {
      action: { label: '되돌리기', fn: () => {
        rec.restored = true;
        this.frames.splice(Math.min(rec.i, this.frames.length), 0, f);
        ed.project.frameIds = this.frames.map(x => x.id);
        saveProject(ed.project);
        this.sel = rec.i;
        this.render(f.id);
        ed.onion.refresh();
      } },
      onDone: () => this.flushDeletes(),
    });
  }
  flushDeletes() {
    const list = this.pendingDel; this.pendingDel = [];
    for (const r of list) {
      if (r.restored) continue;
      deleteFrameData(r.f).catch(console.error);
      [r.f.thumbId].forEach(dropBlobUrl);
      this.ed.onion.drop(r.f.id);
    }
  }

  async move(i, to) {
    if (to < 0 || to >= this.frames.length || to === i) return;
    const ed = this.ed;
    const [f] = this.frames.splice(i, 1);
    this.frames.splice(to, 0, f);
    ed.project.frameIds = this.frames.map(x => x.id);
    await saveProject(ed.project);
    this.sel = to;
    this.render();
    ed.onion.refresh();
  }

  holdPopover(i, anchor) {
    const f = this.frames[i];
    const note = h('div.help');
    const upd = () => note.textContent = `${((f.hold || 1) / this.fps).toFixed(2)}초 동안 보여요`;
    const el = h('div', { style: { width: '230px' } },
      h('h4', '프레임 길이'),
      stepper(f.hold || 1, { min: 1, max: 24, fmt: v => '×' + v, onChange: async v => { f.hold = v; upd(); await db.put('frames', f); this.render(); } }),
      note);
    upd();
    popover(anchor, el, { side: 'top', force: true });
  }

  // ---------- 전체 프레임 작업 ----------
  bulkMenu(anchor) {
    const n = this.frames.length;
    menu(anchor, [
      { icon: 'blank', label: '빈 프레임 넣기', right: `${this.insertAt + 1}번 자리`, fn: () => this.insertBlank() },
      { icon: 'clock', label: '모든 프레임 길이 바꾸기', disabled: !n, fn: () => this.allHoldsDialog() },
      { icon: 'reverse', label: '순서 뒤집기', right: '거꾸로 재생', disabled: n < 2, fn: () => this.reverseAll() },
      { icon: 'pingpong', label: '왕복으로 늘리기', right: '앞→뒤→앞', disabled: n < 3, fn: () => this.makePingpong() },
      '-',
      { icon: 'wand', label: 'AI로 모든 프레임 바꾸기', right: '새 작품으로', disabled: !n, fn: () => openAIBatch(this.ed) },
      '-',
      { icon: 'trash', label: '모든 프레임 지우기', danger: true, disabled: !n, fn: () => this.clearAll() },
    ], { side: 'top', align: 'end' });
  }
  async insertBlank() {
    const c = document.createElement('canvas'); c.width = this.ed.W; c.height = this.ed.H;
    await this.addFrameFromCanvas(c, this.insertAt);
    toast('빈 프레임을 넣었어요');
  }
  allHoldsDialog() {
    let v = this.frames[0].hold || 1;
    const note = h('div.help');
    const upd = () => note.textContent = `프레임마다 ${(v / this.fps).toFixed(2)}초 · 전체 ${(v * this.frames.length / this.fps).toFixed(1)}초`;
    upd();
    const md = modal({
      title: '모든 프레임 길이',
      body: h('div', h('div.field', stepper(v, { min: 1, max: 24, fmt: x => '×' + x, onChange: x => { v = x; upd(); } })), note),
      actions: [{ label: '취소', fn: () => md.close() }, { label: '적용', primary: true, fn: async () => {
        md.close();
        const before = this.frames.map(f => f.hold || 1);
        for (const f of this.frames) { f.hold = v; await db.put('frames', f); }
        this.render();
        toast(`모든 프레임을 ×${v}로 바꿨어요`, { action: { label: '되돌리기', fn: async () => { for (let i = 0; i < this.frames.length; i++) { this.frames[i].hold = before[i] ?? 1; await db.put('frames', this.frames[i]); } this.render(); } } });
      } }],
    });
  }
  async reverseAll() {
    const ed = this.ed;
    this.frames.reverse();
    ed.project.frameIds = this.frames.map(x => x.id);
    await saveProject(ed.project);
    this.sel = -1;
    this.render(); ed.onion.refresh();
    toast('순서를 뒤집었어요', { action: { label: '되돌리기', fn: () => this.reverseAll() } });
  }
  async copyFrame(f) {
    const copy = async id => { const b = await db.getBlob(id); return b ? db.putBlob(b) : null; };
    const nf = { ...structuredClone(f), id: uid(), createdAt: Date.now() };
    nf.flatId = await copy(f.flatId); nf.thumbId = await copy(f.thumbId);
    for (const l of nf.layers || []) l.blobId = await copy(l.blobId);
    await db.put('frames', nf);
    return nf;
  }
  async makePingpong() {
    const ed = this.ed, n = this.frames.length;
    const added = [];
    for (let i = n - 2; i >= 1; i--) added.push(await this.copyFrame(this.frames[i]));
    this.frames.push(...added);
    ed.project.frameIds = this.frames.map(x => x.id);
    await saveProject(ed.project);
    this.render(); ed.onion.refresh();
    toast(`${added.length}장을 뒤에 거꾸로 붙였어요`, { action: { label: '되돌리기', fn: async () => {
      const ids = new Set(added.map(f => f.id));
      this.frames = this.frames.filter(f => !ids.has(f.id));
      ed.project.frameIds = this.frames.map(x => x.id);
      await saveProject(ed.project);
      for (const f of added) await deleteFrameData(f);
      this.sel = -1; this.render(); ed.onion.refresh();
    } } });
  }
  async clearAll() {
    const ed = this.ed, n = this.frames.length;
    if (!await confirmDialog(`프레임 ${n}장을 모두 지울까요? 지금 그리는 그림은 남아요. 되돌릴 수 없어요.`, { ok: '모두 지우기', danger: true, title: '모든 프레임 지우기' })) return;
    const list = this.frames; this.frames = []; this.sel = -1;
    ed.project.frameIds = [];
    await saveProject(ed.project);
    for (const f of list) { await deleteFrameData(f); dropBlobUrl(f.thumbId); ed.onion.drop(f.id); }
    this.render(); ed.onion.refresh();
    toast('모든 프레임을 지웠어요');
  }

  // 배경색이 바뀌면 썸네일 다시 만들기
  async regenThumbsIfBgChanged() {
    const ed = this.ed;
    for (const f of this.frames) {
      const b = await db.getBlob(f.flatId);
      if (!b) continue;
      const bmp = await createImageBitmap(b);
      const t = ed.thumbCanvas(bmp, TH);
      bmp.close && bmp.close();
      const tb = await toBlob(t, 'image/jpeg', 0.86);
      const old = f.thumbId;
      f.thumbId = await db.putBlob(tb);
      await db.put('frames', f);
      dropBlobUrl(old);
      await db.delBlobs([old]);
    }
    this.render();
  }
}
