import { $, h, toast, menu, modal, confirmDialog, pickFiles, hasOverlay, popBack, pushBack, stepper, seg } from './ui.js';
import { icon } from './icons.js';
import { settings, saveSettings } from './settings.js';
import { db, uid } from './db.js';
import { getProject, saveProject, BG_OPTIONS } from './store.js';
import { Layer, LayerStack, History } from './layers.js';
import { StrokeRenderer, BRUSHES, brushState, setBrushState, sizeToT, tToSize, SIZE_MAX } from './brush.js';
import { View } from './view.js';
import { InputRouter } from './input.js';
import { StrokeEraseTool, BrushTool, ShapeTool, FillTool, EyedropTool, SelectTool, RefAdjustTool } from './tools.js';
import { Timeline } from './timeline.js';
import { Onion } from './onion.js';
import { RefManager } from './refs.js';
import * as panels from './panels.js';
import { openPlayer } from './player.js';
import { openExport } from './export.js';
import { openAI, openAIBatch } from './ai.js';
import { openMusic } from './music.js';
import { Dock } from './dock.js';
import { saveToDevice, vibrate } from './native.js';

export const toBlob = (c, type = 'image/png', q) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('이미지 변환 실패')), type, q));
export async function blobToCanvasDraw(blob, ctx) {
  const bmp = await createImageBitmap(blob);
  ctx.drawImage(bmp, 0, 0);
  bmp.close && bmp.close();
}
export function cropImageData(img, r) {
  const out = new ImageData(r.w, r.h);
  const W = img.width;
  for (let y = 0; y < r.h; y++) {
    const s = ((r.y + y) * W + r.x) * 4;
    out.data.set(img.data.subarray(s, s + r.w * 4), y * r.w * 4);
  }
  return out;
}

const TOOLS = [
  { id: 'brush', label: '브러시' },
  { id: 'eraser', label: '지우개', icon: 'eraser' },
  { id: 'fill', label: '채우기', icon: 'fill' },
  { id: 'shape', label: '도형', icon: 'shape' },
  { id: 'select', label: '선택·이동', icon: 'select' },
  { id: 'eyedrop', label: '스포이드', icon: 'eyedrop' },
];

// 세로 슬라이더
class VSlider {
  constructor(el, onChange) {
    this.el = el; this.onChange = onChange;
    this.track = el.querySelector('.vs-track'); this.fill = el.querySelector('.vs-fill');
    this.thumb = el.querySelector('.vs-thumb'); this.val = el.querySelector('.vs-val');
    this.v = 0.5;
    const set = e => {
      const r = this.track.getBoundingClientRect();
      const v = 1 - (e.clientY - r.top) / r.height;
      this.set(Math.max(0, Math.min(1, v)), true);
    };
    this.track.addEventListener('pointerdown', e => {
      e.preventDefault();
      this.track.setPointerCapture(e.pointerId);
      const startY = e.clientY, startV = this.v;
      const r = this.track.getBoundingClientRect();
      // 상대 드래그 (미세 조절) — 썸 근처를 누르면 상대 이동, 아니면 바로 이동
      const thumbY = r.bottom - this.v * r.height;
      const rel = Math.abs(e.clientY - thumbY) < 22;
      if (!rel) set(e);
      const mv = ev => {
        if (rel) { const v = startV - (ev.clientY - startY) / r.height; this.set(Math.max(0, Math.min(1, v)), true); }
        else set(ev);
      };
      const up = () => { this.track.removeEventListener('pointermove', mv); this.track.removeEventListener('pointerup', up); this.track.removeEventListener('pointercancel', up); this.el.classList.remove('drag'); this.onEnd && this.onEnd(); };
      this.el.classList.add('drag');
      this.track.addEventListener('pointermove', mv);
      this.track.addEventListener('pointerup', up);
      this.track.addEventListener('pointercancel', up);
    });
  }
  set(v, emit) {
    this.v = v;
    this.fill.style.height = (v * 100) + '%';
    this.thumb.style.bottom = `calc(${v * 100}% - ${v * 6}px)`;
    if (emit) this.onChange(v);
  }
  text(t) { this.val.textContent = t; }
  enable(on) { this.el.style.opacity = on ? 1 : 0.3; this.el.style.pointerEvents = on ? '' : 'none'; }
}

export class Editor {
  constructor(app) {
    this.app = app;
    this.root = $('#editor');
    this.stage = $('#stage');
    this.vpEl = $('#viewport');
    this.paper = $('#paper');
    this.stackEl = $('#layerStack');
    this.svg = $('#vpSvg');
    this.cursor = $('#cursor');
    this.hintEl = $('#hint');
    this.fitBtn = $('#fitBtn');
    this.ctxbar = $('#ctxbar');
    this.penSeen = false;
    this.sym = settings.sym || 'off';
    this.tools = {};
    this.float = null;
    this.input = new InputRouter(this);
    this.timeline = new Timeline(this);
    this.onion = new Onion(this);
    this.refs = new RefManager(this);
    this.dock = new Dock(this);
    this._bindChrome();
    this._buildRail();
    window.addEventListener('resize', () => { if (!this.project) return; const wasFit = this.view && (this._wasFit || this.view.isFit()); this.view.measure(); if (wasFit) { this.view.fit(); this._wasFit = true; } this.renderOverlay(); });
    window.addEventListener('keydown', e => this._key(e));
  }

  // ---------- 열기 / 닫기 ----------
  async open(id) {
    const p = await getProject(id);
    if (!p) { toast('작품을 찾을 수 없어요'); return false; }
    this.project = p;
    const W = this.W = p.w, H = this.H = p.h;
    for (const el of [this.vpEl, this.paper, this.stackEl, $('#refWrap'), this.svg]) { el.style.width = W + 'px'; el.style.height = H + 'px'; }
    this.svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    this.applyPaper();
    this.layers = new LayerStack(W, H, this.stackEl, () => this.onLayersChanged());
    this.renderer = new StrokeRenderer(W, H);
    this.layers.extras = [this.renderer.wrap];
    this.history = new History(this.layers, () => this.updateUndo());
    this.view = new View(this.stage, this.vpEl, W, H, () => this.onView());
    this.view.allowRotate = settings.allowRotate;
    this.editing = null;
    this.float = null;
    // 작업 중인 그림 불러오기
    const layers = [];
    for (const d of p.draft.layers || []) {
      const l = new Layer(W, H, d);
      const b = await db.getBlob(d.blobId);
      if (b) { try { await blobToCanvasDraw(b, l.ctx); } catch (e) { console.warn(e); } }
      l.dirty = false;
      layers.push(l);
    }
    if (!layers.length) layers.push(this.layers.create({ name: '레이어 1' }));
    this.layers.replaceAll(layers, p.draft.active ?? layers.length - 1);
    this.history.clear();
    $('#projTitle').textContent = p.name;
    this.app.show('editor');
    await this.timeline.load();
    this.refs.load();
    this.view.fit();
    this._wasFit = true;
    this.setTool(settings.tool === 'eyedrop' ? 'brush' : settings.tool, true);
    this.setColor(settings.color, true);
    window.__penDouble = () => this.penDouble();
    this.updateUndo();
    this.renderOverlay();
    $('#timeline').classList.toggle('collapsed', !!settings.timelineCollapsed);
    this.onion.refresh();
    return true;
  }

  async close() {
    this.dock.hideNative();
    if (this.float) this.commitFloat();
    this.input.cancelAll();
    if (this.editing) {
      clearTimeout(this.saveT);
      await this.timeline.saveEdit({ quiet: true });
      if (this.editing) this.timeline.exitEdit();
    }
    await this.saveDraft();
    this.timeline.unload();
    this.onion.clear();
    this.refs.unload();
    this.layers.replaceAll([]);
    this.project = null;
  }

  applyPaper() {
    const bg = this.project.bg;
    this.paper.classList.toggle('transparent', bg === 'transparent');
    this.paper.style.background = bg === 'transparent' ? '' : bg;
  }

  // ---------- 저장 ----------
  changed(meta = false) {
    if (!this.project) return;
    this.timeline.markDraftChanged();
    if (this.editing) {
      clearTimeout(this.saveT);
      this.saveT = setTimeout(() => this.timeline.saveEdit({ exit: false, quiet: true }), meta ? 600 : 1500);
      return;
    }
    clearTimeout(this.saveT);
    this.saveT = setTimeout(() => this.saveDraft(), meta ? 600 : 1500);
  }
  saveDraft() {
    clearTimeout(this.saveT);
    const run = async () => {
      const p = this.project;
      if (!p || this.editing) return;
      const old = new Set((p.draft.layers || []).map(l => l.blobId).filter(Boolean));
      const puts = [];
      for (const l of this.layers.list) {
        if (l.dirty || !l.blobId || !old.has(l.blobId)) {
          const b = await toBlob(l.canvas);
          l.blobId = uid();
          puts.push({ id: l.blobId, blob: b });
          l.dirty = false;
        }
      }
      await db.putBlobs(puts);
      const keep = new Set(this.layers.list.map(l => l.blobId));
      p.draft = { layers: this.layers.list.map(l => ({ id: l.id, name: l.name, visible: l.visible, opacity: l.opacity, pinned: !!l.pinned, blobId: l.blobId })), active: this.layers.index };
      // 홈 화면용 미리보기 (프레임이 없을 때)
      if (!p.frameIds.length) {
        const t = this.thumbCanvas(this.layers.flatten(Math.min(1, 480 / this.W)));
        const b = await toBlob(t, 'image/jpeg', 0.85);
        const oldT = p.thumbId;
        p.thumbId = await db.putBlob(b);
        if (oldT) old.add(oldT);
      }
      await saveProject(p);
      await db.delBlobs([...old].filter(id => !keep.has(id) && id !== p.thumbId));
    };
    this.saving = (this.saving || Promise.resolve()).then(run).catch(e => console.error('saveDraft', e));
    return this.saving;
  }
  thumbCanvas(src, th) {
    const H = th || src.height, W = Math.round(src.width * H / src.height);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    const bg = this.project.bg;
    x.fillStyle = bg === 'transparent' ? '#ffffff' : bg;
    x.fillRect(0, 0, W, H);
    x.imageSmoothingQuality = 'high';
    // 큰 폭으로 줄일 때는 단계적으로 축소해 가는 선이 끊기지 않게
    let cur = src, cw = src.width, ch = src.height;
    while (cw / 2 > W) {
      const t = document.createElement('canvas'); t.width = Math.round(cw / 2); t.height = Math.round(ch / 2);
      const tx = t.getContext('2d'); tx.imageSmoothingQuality = 'high'; tx.drawImage(cur, 0, 0, t.width, t.height);
      cur = t; cw = t.width; ch = t.height;
    }
    x.drawImage(cur, 0, 0, W, H);
    return c;
  }

  // ---------- 상단 버튼 ----------
  _bindChrome() {
    const r = this.root;
    const set = (sel, name) => { const b = r.querySelector(sel); const i = b.querySelector('i'); if (i) i.outerHTML = icon(name); else b.innerHTML = icon(name); };
    set('[data-act=home]', 'back'); set('[data-act=undo]', 'undo'); set('[data-act=redo]', 'redo');
    set('[data-panel=ref]', 'trace'); set('[data-panel=onion]', 'onion'); set('[data-panel=layers]', 'layers');
    set('[data-act=chat]', 'chat'); set('[data-act=web]', 'globe');
    r.querySelector('[data-act=chat]').onclick = () => this.dock.toggle('chat');
    r.querySelector('[data-act=web]').onclick = () => this.dock.toggle('web');
    set('[data-act=ai]', 'wand'); set('[data-act=play]', 'play'); set('[data-act=export]', 'export'); set('[data-act=menu]', 'more');
    r.querySelector('[data-act=home]').onclick = () => this.app.goHome();
    r.querySelector('[data-act=undo]').onclick = () => this.undo();
    r.querySelector('[data-act=redo]').onclick = () => this.redo();
    r.querySelector('[data-panel=ref]').onclick = e => panels.refPanel(this, e.currentTarget);
    r.querySelector('[data-panel=onion]').onclick = e => panels.onionPanel(this, e.currentTarget);
    r.querySelector('[data-panel=layers]').onclick = e => panels.layersPanel(this, e.currentTarget);
    r.querySelector('[data-act=ai]').onclick = () => { if (this.float) this.commitFloat(); openAI(this, { source: 'canvas' }); };
    r.querySelector('[data-act=play]').onclick = () => { if (this.float) this.commitFloat(); openPlayer(this); };
    r.querySelector('[data-act=export]').onclick = () => { if (this.float) this.commitFloat(); openExport(this); };
    r.querySelector('[data-act=menu]').onclick = e => this.openMenu(e.currentTarget);
    $('#projTitle').onclick = () => this.projectSettings();
    this.fitBtn.onclick = () => { if (this.view.flip) this.view.flip = false; this.view.fit(); this._wasFit = true; };
  }

  openMenu(anchor) {
    menu(anchor, [
      { icon: 'settings', label: '작품 설정', right: '이름·속도·배경', fn: () => this.projectSettings() },
      { icon: 'music', label: '배경음악', right: this.project.music ? '있음' : '', fn: () => openMusic(this) },
      { icon: 'image', label: '이미지 넣기', fn: () => this.insertImage() },
      { icon: 'video', label: '영상에서 장면 넣기', fn: () => this.insertVideo() },
      { icon: 'text', label: '글자 넣기', fn: () => this.textDialog() },
      { icon: 'mirror', label: this.view.flip ? '화면 반전 끄기' : '화면 좌우 반전', right: '그림 점검용', fn: () => this.flipView() },
      { icon: 'grid', label: settings.showGrid ? '격자 숨기기' : '격자 보기', fn: () => { settings.showGrid = !settings.showGrid; saveSettings(); this.renderOverlay(); } },
      { icon: 'fit', label: '화면에 맞추기', fn: () => this.view.fit() },
      { icon: settings.timelineCollapsed ? 'expand' : 'collapse', label: settings.timelineCollapsed ? '타임라인 펼치기' : '타임라인 접기', fn: () => this.toggleTimeline() },
      '-',
      { icon: 'save', label: '현재 그림을 기기에 저장', right: 'PNG', fn: () => this.saveCurrentPng() },
      { icon: 'backup', label: '작품 파일(.hancut)로 저장', fn: async () => { await this.saveDraft(); this.app.backupProject(this.project.id); } },
      { icon: 'clear', label: '캔버스 모두 지우기', danger: true, fn: () => this.clearCanvas() },
      '-',
      { icon: 'settings', label: '앱 설정', fn: () => this.app.openSettings() },
    ]);
  }
  toggleTimeline() {
    settings.timelineCollapsed = !settings.timelineCollapsed; saveSettings();
    $('#timeline').classList.toggle('collapsed', settings.timelineCollapsed);
    setTimeout(() => { this.view.measure(); if (this._wasFit) { this.view.fit(); this._wasFit = true; } }, 30);
  }

  projectSettings() {
    const p = this.project;
    const name = h('input.input', { value: p.name, maxlength: 40 });
    let fps = p.fps, bg = p.bg;
    const fpsEl = stepper(fps, { min: 1, max: 30, fmt: v => v + ' fps', onChange: v => fps = v });
    const bgWrap = h('div.bg-opts');
    const bgBtns = BG_OPTIONS.map(o => {
      const b = h('button.bg-opt' + (o.id === 'transparent' ? '.tr' : '') + (o.id === bg ? '.on' : ''), { title: o.name, style: o.id === 'transparent' ? {} : { background: o.id }, onclick: () => { bg = o.id; bgBtns.forEach(x => x.classList.toggle('on', x === b)); } });
      return b;
    });
    bgWrap.append(...bgBtns);
    const md = modal({
      title: '작품 설정',
      body: h('div',
        h('div.field', h('label', '이름'), name),
        h('div.field', h('label', '재생 속도'), h('div', { style: { display: 'flex', alignItems: 'center', gap: '12px' } }, fpsEl, h('span.help', { style: { margin: 0 } }, '스톱모션은 보통 8~12fps'))),
        h('div.field', h('label', '종이 색'), bgWrap),
        h('div.help', `캔버스 크기 ${p.w} × ${p.h}px · 프레임 ${p.frameIds.length}장`),
      ),
      actions: [{ label: '취소', fn: () => md.close() }, { label: '저장', primary: true, fn: async () => {
        p.name = name.value.trim() || p.name; p.fps = fps; p.bg = bg;
        $('#projTitle').textContent = p.name;
        this.applyPaper();
        await saveProject(p);
        this.timeline.renderInfo();
        this.timeline.regenThumbsIfBgChanged && this.timeline.regenThumbsIfBgChanged();
        md.close();
      } }],
    });
  }

  async clearCanvas() {
    const items = [];
    for (const l of this.layers.list) {
      const before = l.ctx.getImageData(0, 0, this.W, this.H);
      l.ctx.clearRect(0, 0, this.W, this.H);
      l.touch();
      items.push(this.history.px(l, { x: 0, y: 0 }, before));
    }
    this.history.pushGroup(items);
    this.changed();
    toast('캔버스를 비웠어요', { action: { label: '되돌리기', fn: () => this.undo() } });
  }

  async saveCurrentPng() {
    try {
      const c = this.layers.flatten();
      const out = document.createElement('canvas'); out.width = this.W; out.height = this.H;
      const x = out.getContext('2d');
      if (this.project.bg !== 'transparent') { x.fillStyle = this.project.bg; x.fillRect(0, 0, this.W, this.H); }
      x.drawImage(c, 0, 0);
      const b = await toBlob(out);
      const msg = await saveToDevice(b, `${this.project.name}_${Date.now()}.png`, 'image/png');
      toast(msg);
    } catch (e) { toast('저장 실패: ' + e.message); }
  }

  // ---------- 도구 레일 ----------
  _buildRail() {
    const wrap = $('#railTools');
    this.railBtns = {};
    for (const t of TOOLS) {
      const b = h('button.rail-btn', { 'aria-label': t.label, title: t.label });
      b.innerHTML = icon(t.icon || 'pen');
      b.onclick = () => {
        if (this.tool && this.tool.name === (t.id === 'eraser' ? 'eraser' : t.id) && this.toolId === t.id) this.toolOptions(t.id, b);
        else this.setTool(t.id);
      };
      this.railBtns[t.id] = b;
      wrap.append(b);
    }
    this.sizeS = new VSlider($('#sizeSlider'), v => this._slider(0, v));
    this.opS = new VSlider($('#opacitySlider'), v => this._slider(1, v));
    this.sizeS.onEnd = this.opS.onEnd = () => { this.hideCursor(); };
    const sym = $('#symBtn');
    sym.onclick = () => panels.symPanel(this, sym);
    $('#colorWell').onclick = e => panels.colorPanel(this, e.currentTarget);
    this.updateSymBtn();
  }
  updateSymBtn() {
    const b = $('#symBtn');
    b.innerHTML = icon(this.sym === 'h' ? 'symH' : this.sym === 'both' ? 'sym4' : 'sym');
    b.classList.toggle('toggle-on', this.sym !== 'off');
    b.title = '대칭 그리기';
  }
  setSym(m) { this.sym = m; settings.sym = m; saveSettings(); this.updateSymBtn(); this.renderOverlay(); }

  getTool(id) {
    const key = id === 'eraser' && settings.eraser.mode === 'stroke' ? 'eraserStroke' : id;
    if (!this.tools[key]) {
      this.tools[key] = {
        brush: () => new BrushTool(this, 'paint'), eraser: () => new BrushTool(this, 'erase'), eraserStroke: () => new StrokeEraseTool(this),
        fill: () => new FillTool(this), shape: () => new ShapeTool(this), select: () => new SelectTool(this),
        eyedrop: () => new EyedropTool(this), refadjust: () => new RefAdjustTool(this),
      }[key]();
    }
    return this.tools[key];
  }
  setTool(id, silent) {
    if (this.input.mode === 'draw') return;
    if (this.toolId === 'refadjust' && id !== 'refadjust') this.refs.endAdjust(true);
    if (this.float && id !== 'select') this.commitFloat();
    if (this.toolId && this.toolId !== id && id !== 'refadjust' && this.toolId !== 'refadjust') { this.prevToolId = this.toolId; if (this.toolId !== 'eraser') this.lastNonEraser = this.toolId; }
    this.toolId = id;
    this.tool = this.getTool(id);
    if (id !== 'refadjust' && id !== 'eyedrop') { settings.tool = id; saveSettings(); }
    for (const [k, b] of Object.entries(this.railBtns)) {
      b.classList.toggle('on', k === id);
      b.classList.toggle('has-more', ['brush', 'fill', 'shape', 'select', 'eraser'].includes(k));
    }
    this.railBtns.brush.innerHTML = icon(BRUSHES[settings.brush].icon);
    this.syncSliders();
    this.renderOverlay();
    if (!silent && ['fill', 'shape', 'select'].includes(id) && !this._toolHinted?.[id]) {
      this._toolHinted = { ...this._toolHinted, [id]: true };
      this.hint({ fill: '채울 곳을 누르세요 · 한 번 더 누르면 옵션', shape: '끌어서 도형 그리기 · 한 번 더 누르면 종류 선택', select: '둘러싸서 선택한 뒤 옮기기·크기·회전' }[id], 1800);
    }
  }
  toolOptions(id, anchor) {
    if (id === 'brush') panels.brushPanel(this, anchor);
    else if (id === 'fill') panels.fillPanel(this, anchor);
    else if (id === 'shape') panels.shapePanel(this, anchor);
    else if (id === 'select') panels.selectPanel(this, anchor);
    else if (id === 'eraser') panels.eraserPanel(this, anchor);
  }
  // S펜 버튼 등으로 잠깐 바꾸는 도구
  beginTempTool(id) {
    if (this.toolId === id) return;
    this.tempPrev = this.toolId;
    this.tool = this.getTool(id);
    this.toolId = id;
  }
  endTempTool(fromUp) {
    if (!this.tempPrev) {
      if (!fromUp && this.toolId === 'eyedrop') this.setTool(settings.tool || 'brush', true);
      return;
    }
    const prev = this.tempPrev; this.tempPrev = null;
    this.toolId = prev; this.tool = this.getTool(prev);
  }

  syncSliders() {
    const id = this.toolId;
    const S = this.sizeS, O = this.opS;
    const lab = (el, t) => el.el.setAttribute('data-label', t);
    if (id === 'brush' || id === 'shape') {
      const st = brushState(settings.brush);
      S.enable(true); O.enable(true);
      S.set(sizeToT(st.size)); S.text(fmtSize(st.size));
      O.set(st.opacity); O.text(Math.round(st.opacity * 100) + '%');
    } else if (id === 'eraser') {
      const e = settings.eraser;
      S.enable(true); O.enable(true);
      S.set(sizeToT(e.size)); S.text(fmtSize(e.size));
      O.set(e.opacity); O.text(Math.round(e.opacity * 100) + '%');
    } else if (id === 'fill') {
      S.enable(true); O.enable(true);
      S.set(settings.fill.tolerance / 100); S.text('허용 ' + settings.fill.tolerance);
      O.set(settings.fill.grow / 6); O.text('확장 ' + settings.fill.grow);
    } else {
      S.enable(false); O.enable(false); S.text(''); O.text('');
    }
    lab(S, id === 'fill' ? '허용' : '크기'); lab(O, id === 'fill' ? '확장' : '불투명');
  }
  _slider(which, v) {
    const id = this.toolId;
    if (id === 'brush' || id === 'shape') {
      if (which === 0) { const s = tToSize(v); setBrushState(settings.brush, { size: s }); this.sizeS.text(fmtSize(s)); this.previewSize(s); }
      else { const o = Math.max(0.02, Math.round(v * 100) / 100); setBrushState(settings.brush, { opacity: o }); this.opS.text(Math.round(o * 100) + '%'); }
    } else if (id === 'eraser') {
      if (which === 0) { const s = tToSize(v); settings.eraser.size = s; this.sizeS.text(fmtSize(s)); this.previewSize(s); }
      else { const o = Math.max(0.05, Math.round(v * 100) / 100); settings.eraser.opacity = o; this.opS.text(Math.round(o * 100) + '%'); }
      saveSettings();
    } else if (id === 'fill') {
      if (which === 0) { settings.fill.tolerance = Math.round(v * 100); this.sizeS.text('허용 ' + settings.fill.tolerance); }
      else { settings.fill.grow = Math.round(v * 6); this.opS.text('확장 ' + settings.fill.grow); }
      saveSettings();
    }
  }
  // 크기 조절 중 화면 가운데에 원 표시
  previewSize(size) {
    const d = size * this.view.s;
    const r = this.stage.getBoundingClientRect();
    Object.assign(this.cursor.style, { width: d + 'px', height: d + 'px', transform: `translate(${r.width / 2 - d / 2}px, ${r.height / 2 - d / 2}px)`, background: 'transparent' });
    this.cursor.hidden = false;
  }

  setColor(hex, silent) {
    if (hex !== settings.color) this.prevColor = settings.color;
    settings.color = hex; saveSettings();
    this.updateColorWell();
    this.renderQuick();
    if (!silent && this.toolId === 'eraser') this.setTool('brush');
    if (!silent && this.toolId === 'eyedrop') this.setTool(settings.tool || 'brush', true);
  }
  updateColorWell() {
    const g = settings.gradient, w = $('#colorWell span');
    w.style.background = g && g.on && g.stops.length > 1 ? `linear-gradient(135deg, ${g.stops.join(',')})` : settings.color;
  }
  // 펜 색을 바로 바꾸는 작은 색 점들 (최근에 쓴 색)
  renderQuick() {
    const box = $('#quickColors');
    if (!box) return;
    box.innerHTML = '';
    if (!settings.quick) settings.quick = [];
    if (!settings.quick.includes(settings.color)) { settings.quick.unshift(settings.color); settings.quick = settings.quick.slice(0, 4); }
    const list = settings.quick.slice(0, 4);
    for (const c of list) {
      const b = h('button.qc' + (c === settings.color ? '.on' : ''), { style: { background: c }, 'aria-label': c, onclick: () => { settings.gradient.on = false; this.setColor(c); } });
      box.append(b);
    }
  }
  // S펜 버튼 더블클릭 단축 동작
  penDouble() {
    if (this.app.screen !== 'editor' || hasOverlay()) return;
    const a = settings.penDouble;
    if (a === 'undo') this.undo();
    else if (a === 'redo') this.redo();
    else if (a === 'eraser') this.setTool(this.toolId === 'eraser' ? (this.lastNonEraser || 'brush') : 'eraser');
    else if (a === 'prevtool') {
      const p = this.prevToolId; if (p) { this.setTool(p); this.hint('이전 도구', 700); }
    } else if (a === 'prevcolor') {
      if (this.prevColor) { this.setColor(this.prevColor); this.hint('이전 색', 700); }
    }
    vibrate(10);
  }
  previewColor(hex, pt) {
    if (!hex) { this.cursor.hidden = true; this.cursor.style.background = 'transparent'; return; }
    const q = this.view.toStage(pt.x, pt.y);
    const d = 46;
    Object.assign(this.cursor.style, { width: d + 'px', height: d + 'px', transform: `translate(${q.x - d / 2}px, ${q.y - d - 30}px)`, background: hex });
    this.cursor.hidden = false;
  }

  // ---------- 커서 ----------
  showCursor(cx, cy) {
    if (!this.tool || !this.tool.cursorSize) { this.cursor.hidden = true; return; }
    const r = this.view.rect;
    const d = Math.max(4, this.tool.cursorSize() * this.view.s);
    Object.assign(this.cursor.style, { width: d + 'px', height: d + 'px', transform: `translate(${cx - r.left - d / 2}px, ${cy - r.top - d / 2}px)`, background: 'transparent' });
    this.cursor.hidden = false;
  }
  hideCursor() { this.cursor.hidden = true; }

  hint(text, ms = 1200) {
    const el = this.hintEl;
    el.textContent = text; el.hidden = false;
    clearTimeout(this.hintT);
    this.hintT = setTimeout(() => el.hidden = true, ms);
  }

  // ---------- 실행 취소 ----------
  undo(fromGesture) {
    if (this.float) { this.cancelFloat(); return; }
    if (this.history.undo()) { this.changed(); this.hint('실행 취소', 600); }
    else if (fromGesture) this.hint('더 이상 취소할 수 없어요', 800);
  }
  redo(fromGesture) {
    if (this.float) return;
    if (this.history.redo()) { this.changed(); this.hint('다시 실행', 600); }
    else if (fromGesture) this.hint('다시 실행할 내용이 없어요', 800);
  }
  updateUndo() {
    this.root.querySelector('[data-act=undo]').disabled = !this.history.canUndo && !this.float;
    this.root.querySelector('[data-act=redo]').disabled = !this.history.canRedo;
  }
  onLayersChanged() {
    if (this._layersPanelRefresh) this._layersPanelRefresh();
  }

  // ---------- 보기 ----------
  onView() {
    const v = this.view;
    this._wasFit = false;
    const pct = Math.round(v.s * 100);
    const deg = Math.round(((v.r * 180 / Math.PI) % 360 + 360) % 360);
    this.fitBtn.innerHTML = icon('fit', 's') + `<span>${pct}%${deg ? ' · ' + deg + '°' : ''}${v.flip ? ' · 반전' : ''}</span>`;
    this.fitBtn.hidden = v.isFit() && !v.flip;
    if (this.float || this.sym !== 'off' || settings.showGrid) this.renderOverlay();
  }

  // ---------- 오버레이 (대칭선, 격자, 선택 영역) ----------
  renderOverlay() {
    if (!this.project) return;
    const W = this.W, H = this.H, s = this.view ? this.view.s : 1;
    let out = '';
    const ns = 'vector-effect="non-scaling-stroke"';
    if (settings.showGrid) {
      const cell = Math.min(W, H) / 8;
      let d = '';
      for (let x = cell; x < W - 1; x += cell) d += `M${x} 0V${H}`;
      for (let y = cell; y < H - 1; y += cell) d += `M0 ${y}H${W}`;
      out += `<path d="${d}" stroke="rgba(47,111,228,.28)" stroke-width="1" fill="none" ${ns}/>`;
      out += `<path d="M${W / 3} 0V${H}M${W * 2 / 3} 0V${H}M0 ${H / 3}H${W}M0 ${H * 2 / 3}H${W}" stroke="rgba(47,111,228,.5)" stroke-width="1" fill="none" ${ns}/>`;
    }
    if (this.sym !== 'off') {
      let d = '';
      if (this.sym === 'v' || this.sym === 'both') d += `M${W / 2} 0V${H}`;
      if (this.sym === 'h' || this.sym === 'both') d += `M0 ${H / 2}H${W}`;
      out += `<path d="${d}" stroke="#2f6fe4" stroke-width="1.5" stroke-dasharray="6 5" fill="none" ${ns}/>`;
    }
    if (this.lasso) out += this.lasso;
    if (this.float) out += this._floatSvg(s);
    this.svg.innerHTML = out;
    this.updateUndo();
  }

  drawLasso(path, mode) {
    if (!path) { this.lasso = null; this.renderOverlay(); return; }
    let d;
    if (mode === 'rect') {
      const a = path[0], b = path[1] || a;
      d = `M${a.x} ${a.y}H${b.x}V${b.y}H${a.x}Z`;
    } else d = 'M' + path.map(p => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L');
    const ns = 'vector-effect="non-scaling-stroke"';
    this.lasso = `<path d="${d}" fill="rgba(47,111,228,.08)" stroke="#fff" stroke-width="3" ${ns}/><path d="${d}" fill="none" stroke="#2f6fe4" stroke-width="1.5" stroke-dasharray="5 4" ${ns}/>`;
    this.renderOverlay();
  }

  // ---------- 떠 있는 선택 영역 ----------
  liftSelection(poly) {
    if (poly.length < 3) return;
    const W = this.W, H = this.H;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of poly) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(W, Math.ceil(x1)); y1 = Math.min(H, Math.ceil(y1));
    const bw = x1 - x0, bh = y1 - y0;
    if (bw < 2 || bh < 2) return;
    const layer = this.layers.active;
    const path = new Path2D();
    path.moveTo(poly[0].x, poly[0].y);
    for (const p of poly.slice(1)) path.lineTo(p.x, p.y);
    path.closePath();
    const fc = document.createElement('canvas'); fc.width = bw; fc.height = bh;
    const fx = fc.getContext('2d');
    fx.translate(-x0, -y0); fx.clip(path); fx.drawImage(layer.canvas, 0, 0);
    const data = fx.getImageData(0, 0, bw, bh).data;
    let any = false;
    for (let i = 3; i < data.length; i += 16) if (data[i]) { any = true; break; }
    if (!any) { toast('선택한 곳에 그림이 없어요'); return; }
    const before = layer.ctx.getImageData(0, 0, W, H);
    layer.ctx.save(); layer.ctx.globalCompositeOperation = 'destination-out'; layer.ctx.fill(path); layer.ctx.restore();
    layer.touch();
    this._makeFloat({ layer, canvas: fc, x: x0, y: y0, before, poly: poly.map(p => ({ x: p.x - x0, y: p.y - y0 })) });
  }
  _makeFloat({ layer, canvas, x, y, before, poly, newLayer, structBefore, s = 1 }) {
    const w = canvas.width, hh = canvas.height;
    canvas.className = 'float-sel';
    Object.assign(canvas.style, { width: w + 'px', height: hh + 'px', opacity: layer.opacity });
    this.float = { layer, canvas, w, h: hh, cx: x + w * s / 2, cy: y + hh * s / 2, s, rot: 0, fx: 1, fy: 1, before, poly, orig: { x, y, w, h: hh }, newLayer, structBefore, stamped: false };
    this.layers.extras = [this.renderer.wrap, canvas];
    this.layers.sync();
    if (this.toolId !== 'select') this.setTool('select', true);
    this.renderFloat();
    this.showFloatBar();
  }
  renderFloat() {
    const f = this.float; if (!f) return;
    f.canvas.style.transform = `translate(${f.cx}px,${f.cy}px) rotate(${f.rot}rad) scale(${f.s * f.fx},${f.s * f.fy}) translate(${-f.w / 2}px,${-f.h / 2}px)`;
    this.renderOverlay();
  }
  _floatCorners() {
    const f = this.float;
    const c = Math.cos(f.rot), sn = Math.sin(f.rot);
    const hw = f.w * f.s / 2, hh = f.h * f.s / 2;
    return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => ({ x: f.cx + x * c - y * sn, y: f.cy + x * sn + y * c }));
  }
  _rotHandle(s) {
    const f = this.float;
    const hh = f.h * f.s / 2 + 34 / s;
    return { x: f.cx + hh * Math.sin(f.rot), y: f.cy - hh * Math.cos(f.rot) };
  }
  _floatSvg(s) {
    const f = this.float;
    const ns = 'vector-effect="non-scaling-stroke"';
    const cs = this._floatCorners();
    const d = 'M' + cs.map(p => `${p.x} ${p.y}`).join('L') + 'Z';
    const tr = `translate(${f.cx} ${f.cy}) rotate(${f.rot * 180 / Math.PI}) scale(${f.s * f.fx} ${f.s * f.fy}) translate(${-f.w / 2} ${-f.h / 2})`;
    const poly = f.poly ? `<path transform="${tr}" d="M${f.poly.map(p => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L')}Z" fill="none" stroke="#2f6fe4" stroke-width="1" stroke-dasharray="4 3" ${ns}/>` : '';
    const hr = 7 / s, rh = this._rotHandle(s);
    const top = { x: (cs[0].x + cs[1].x) / 2, y: (cs[0].y + cs[1].y) / 2 };
    let out = `<path d="${d}" fill="none" stroke="#2f6fe4" stroke-width="1.5" ${ns}/>${poly}`;
    out += `<path d="M${top.x} ${top.y}L${rh.x} ${rh.y}" stroke="#2f6fe4" stroke-width="1.5" ${ns}/>`;
    for (const p of cs) out += `<rect x="${p.x - hr}" y="${p.y - hr}" width="${hr * 2}" height="${hr * 2}" fill="#fff" stroke="#2f6fe4" stroke-width="1.5" ${ns}/>`;
    out += `<circle cx="${rh.x}" cy="${rh.y}" r="${hr * 1.15}" fill="#2f6fe4" stroke="#fff" stroke-width="1.5" ${ns}/>`;
    return out;
  }
  floatHit(pt) {
    const f = this.float; if (!f) return null;
    const s = this.view.s, tol = 26 / s;
    const rh = this._rotHandle(s);
    if (Math.hypot(pt.x - rh.x, pt.y - rh.y) < tol) return 'rotate';
    for (const c of this._floatCorners()) if (Math.hypot(pt.x - c.x, pt.y - c.y) < tol) return 'scale';
    const dx = pt.x - f.cx, dy = pt.y - f.cy;
    const c = Math.cos(-f.rot), sn = Math.sin(-f.rot);
    const lx = (dx * c - dy * sn) / f.s, ly = (dx * sn + dy * c) / f.s;
    const pad = 10 / s / f.s;
    if (Math.abs(lx) <= f.w / 2 + pad && Math.abs(ly) <= f.h / 2 + pad) return 'move';
    return null;
  }
  _drawFloatInto(ctx) {
    const f = this.float;
    ctx.save();
    ctx.translate(f.cx, f.cy); ctx.rotate(f.rot); ctx.scale(f.s * f.fx, f.s * f.fy);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(f.canvas, -f.w / 2, -f.h / 2);
    ctx.restore();
  }
  _floatRect() {
    const W = this.W, H = this.H, f = this.float;
    if (f.stamped) return { x: 0, y: 0, w: W, h: H };
    const cs = this._floatCorners();
    let x0 = f.orig.x, y0 = f.orig.y, x1 = f.orig.x + f.orig.w, y1 = f.orig.y + f.orig.h;
    if (f.newLayer) { x0 = Infinity; y0 = Infinity; x1 = -Infinity; y1 = -Infinity; }
    for (const p of cs) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    x0 = Math.max(0, Math.floor(x0) - 2); y0 = Math.max(0, Math.floor(y0) - 2); x1 = Math.min(W, Math.ceil(x1) + 2); y1 = Math.min(H, Math.ceil(y1) + 2);
    if (x1 <= x0 || y1 <= y0) return { x: 0, y: 0, w: 1, h: 1 };
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  commitFloat(drop = false) {
    const f = this.float; if (!f) return;
    const rect = this._floatRect();
    if (!drop) this._drawFloatInto(f.layer.ctx);
    const px = this.history.px(f.layer, rect, cropImageData(f.before, rect));
    if (f.newLayer) this.history.pushGroup([this.history.struct(f.structBefore, this.layers.snapshot()), px]);
    else this.history.push(px);
    f.layer.touch();
    this._clearFloat();
    this.changed(true);
  }
  cancelFloat() {
    const f = this.float; if (!f) return;
    f.layer.ctx.putImageData(f.before, 0, 0);
    f.layer.touch();
    if (f.newLayer) this.layers.restore(f.structBefore);
    this._clearFloat();
  }
  stampFloat() {
    const f = this.float; if (!f) return;
    this._drawFloatInto(f.layer.ctx);
    f.stamped = true;
    f.layer.touch();
    f.cx += 24 / this.view.s; f.cy += 24 / this.view.s;
    this.renderFloat();
    this.hint('복제했어요 · 옮겨서 놓으세요', 1100);
  }
  flipFloat(axis) { const f = this.float; if (!f) return; if (axis === 'h') f.fx *= -1; else f.fy *= -1; this.renderFloat(); }
  _clearFloat() {
    const f = this.float;
    if (f) f.canvas.remove();
    this.float = null;
    this.layers.extras = [this.renderer.wrap];
    this.layers.sync();
    this.ctxbar.hidden = true;
    this.renderOverlay();
    if (this._unBackFloat) { this._unBackFloat(); this._unBackFloat = null; }
  }
  showFloatBar() {
    const bar = this.ctxbar;
    bar.innerHTML = '';
    const b = (ic, label, fn) => { const x = h('button.ib', { onclick: fn }); x.innerHTML = icon(ic, 's') + `<span>${label}</span>`; return x; };
    bar.append(
      b('flipH', '좌우 반전', () => this.flipFloat('h')),
      b('flipV', '상하 반전', () => this.flipFloat('v')),
      b('copy', '복제', () => this.stampFloat()),
      b('trash', '삭제', () => this.commitFloat(true)),
      h('span.div'),
      h('button.btn.sm.ghost', { onclick: () => this.cancelFloat() }, '취소'),
      h('button.btn.sm.primary', { onclick: () => this.commitFloat() }, '완료'),
    );
    bar.hidden = false;
    if (this._unBackFloat) this._unBackFloat();
    this._unBackFloat = pushBack(() => this.cancelFloat());
  }

  selectAll() {
    const l = this.layers.active;
    if (!l) return;
    this.liftSelection([{ x: 0, y: 0 }, { x: this.W, y: 0 }, { x: this.W, y: this.H }, { x: 0, y: this.H }]);
  }

  // 이미지를 새 레이어에 넣고 바로 옮기기/크기 조절
  async insertImage(fileOrBlob, layerName) {
    let blob = fileOrBlob;
    if (!blob) { const fs = await pickFiles({ accept: 'image/*' }); blob = fs[0]; }
    if (!blob) return;
    let c;
    if (blob instanceof HTMLCanvasElement) c = blob;
    else {
      let bmp;
      try { bmp = await createImageBitmap(blob); } catch (e) { toast('이미지를 열 수 없어요'); return; }
      const maxSide = 4096;
      const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
      c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close && bmp.close();
    }
    if (this.float) this.commitFloat();
    const structBefore = this.layers.snapshot();
    const layer = this.layers.create({ name: layerName || '이미지' });
    this.layers.add(layer, this.layers.index + 1);
    const s = Math.min(1, (this.W * 0.8) / c.width, (this.H * 0.8) / c.height);
    const before = layer.ctx.getImageData(0, 0, this.W, this.H);
    this._makeFloat({ layer, canvas: c, x: (this.W - c.width * s) / 2, y: (this.H - c.height * s) / 2, before, poly: null, newLayer: true, structBefore, s });
    this.hint('옮기고 크기를 맞춘 뒤 완료를 누르세요', 1800);
  }

  // 영상 넣기: 영상 전체가 아니라 한 장면만 골라 쓴다
  async insertVideo() {
    const fs = await pickFiles({ accept: 'video/*' });
    const f = fs[0];
    if (!f) return;
    const url = URL.createObjectURL(f);
    const v = h('video', { src: url, muted: true, playsinline: true, preload: 'auto', style: { width: '100%', maxHeight: '46vh', background: '#000', borderRadius: '8px' } });
    v.muted = true;
    try { await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('영상을 열 수 없어요')); }); }
    catch (e) { toast(e.message); URL.revokeObjectURL(url); return; }
    const dur = v.duration;
    if (!isFinite(dur) || dur <= 0) { toast('영상 길이를 알 수 없어요'); URL.revokeObjectURL(url); return; }
    const seekTo = t => new Promise(r => { const on = () => { v.removeEventListener('seeked', on); r(); }; v.addEventListener('seeked', on); v.currentTime = Math.min(Math.max(0, t), dur); setTimeout(on, 2500); });
    const label = h('div.help', { style: { textAlign: 'center', margin: '6px 0 0' } }, '0.0초');
    const bar = h('input', { type: 'range', min: 0, max: dur, step: 0.04, value: 0, style: { width: '100%' } });
    const show = () => { label.textContent = `${(+bar.value).toFixed(2)}초 / ${dur.toFixed(1)}초`; };
    bar.addEventListener('input', () => { show(); seekTo(+bar.value); });
    const step = d => { bar.value = Math.min(dur, Math.max(0, +bar.value + d)); show(); seekTo(+bar.value); };
    const md = modal({
      title: '영상에서 한 장면 고르기',
      body: h('div', v, bar, label,
        h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '8px' } },
          h('button.btn', { onclick: () => step(-1 / 24) }, '◀ 한 칸'),
          h('button.btn', { onclick: () => step(1 / 24) }, '한 칸 ▶'))),
      actions: [
        { label: '취소', ghost: true, fn: () => md.close() },
        { label: '이 장면 쓰기', primary: true, fn: async () => {
          const k = Math.min(1, 1920 / Math.max(v.videoWidth, v.videoHeight));
          const c = document.createElement('canvas');
          c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k);
          c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
          const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));
          md.close();
          if (!blob) { toast('장면을 가져오지 못했어요'); return; }
          this.dock.askUse(blob);
        } },
      ],
      onClose: () => setTimeout(() => URL.revokeObjectURL(url), 1000),
    });
    show();
  }

  flipView() {
    this.view.toggleFlip();
    this.hint(this.view.flip ? '화면을 좌우로 뒤집어 보는 중 (그림은 그대로)' : '원래 방향', 1300);
  }

  // 글자 넣기: 글자를 그림으로 만들어 새 레이어에 띄움 → 옮기고 크기 조절 후 완료
  textDialog() {
    const ta = h('textarea.textarea', { placeholder: '넣을 글자를 입력하세요', style: { fontSize: '18px' } });
    let font = settings.textFont || 'sans-serif', weight = settings.textWeight || '700', size = settings.textSize || 96, align = 'center';
    const preview = h('canvas', { style: { width: '100%', height: '120px', borderRadius: '9px', background: this.project.bg === 'transparent' ? '#fff' : this.project.bg, display: 'block' } });
    const render = (scale = 1) => {
      const lines = (ta.value || '').split('\n');
      const c = document.createElement('canvas');
      const x0 = c.getContext('2d');
      const f = `${weight} ${size * scale}px ${font}`;
      x0.font = f;
      const lh = size * scale * 1.25;
      const w = Math.max(1, ...lines.map(l => x0.measureText(l || ' ').width));
      const pad = size * scale * 0.2;
      c.width = Math.ceil(w + pad * 2); c.height = Math.ceil(lh * lines.length + pad * 2);
      const x = c.getContext('2d');
      x.font = f; x.fillStyle = settings.color; x.textBaseline = 'middle';
      x.textAlign = align;
      const ax = align === 'center' ? c.width / 2 : align === 'right' ? c.width - pad : pad;
      lines.forEach((l, i) => x.fillText(l, ax, pad + lh * i + lh / 2));
      return c;
    };
    const drawPrev = () => {
      const dpr = devicePixelRatio || 1;
      const W = preview.clientWidth || 420, H = 120;
      preview.width = W * dpr; preview.height = H * dpr;
      const x = preview.getContext('2d');
      x.clearRect(0, 0, preview.width, preview.height);
      if (!ta.value.trim()) return;
      const c = render(1);
      const k = Math.min(preview.width * 0.92 / c.width, preview.height * 0.85 / c.height, 1.5 * dpr);
      x.drawImage(c, (preview.width - c.width * k) / 2, (preview.height - c.height * k) / 2, c.width * k, c.height * k);
    };
    ta.addEventListener('input', drawPrev);
    const fontSeg = seg([{ value: 'sans-serif', label: '고딕' }, { value: 'serif', label: '명조' }, { value: 'monospace', label: '고정폭' }], font, v => { font = v; drawPrev(); });
    const wSeg = seg([{ value: '400', label: '보통' }, { value: '700', label: '굵게' }], weight, v => { weight = v; drawPrev(); });
    const aSeg = seg([{ value: 'left', label: '왼쪽' }, { value: 'center', label: '가운데' }, { value: 'right', label: '오른쪽' }], align, v => { align = v; drawPrev(); });
    const sizeEl = stepper(size, { min: 12, max: 600, fmt: v => v + 'px', onChange: v => { size = v; drawPrev(); } });
    const md = modal({
      title: '글자 넣기',
      body: h('div',
        h('div.field', ta),
        h('div.field', preview),
        h('div.field', h('label', '글꼴'), h('div', { style: { display: 'flex', gap: '8px' } }, fontSeg, wSeg)),
        h('div.field', h('label', '정렬과 크기'), h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center' } }, aSeg, sizeEl)),
        h('div.help', '색은 지금 고른 펜 색을 따라요. 넣은 뒤에도 옮기기·크기·회전을 할 수 있어요.')),
      actions: [{ label: '취소', fn: () => md.close() }, { label: '넣기', primary: true, fn: () => {
        if (!ta.value.trim()) { ta.focus(); return; }
        settings.textFont = font; settings.textWeight = weight; settings.textSize = size; saveSettings();
        const c = render(1);
        md.close();
        this.insertImage(c, '글자');
      } }],
    });
    setTimeout(() => { ta.focus(); drawPrev(); }, 60);
  }

  // ---------- 레이어 조작 (패널에서 사용) ----------
  layerOp(kind, layer) {
    const L = this.layers, before = L.snapshot();
    if (this.float) this.commitFloat();
    if (kind === 'add') {
      if (L.list.length >= 12) { toast('레이어는 12개까지 만들 수 있어요'); return; }
      L.add(L.create(), L.index + 1);
      this.history.pushStruct(before, L.snapshot());
    } else if (kind === 'dup') {
      const n = L.create({ name: layer.name + ' 복사', opacity: layer.opacity });
      n.ctx.drawImage(layer.canvas, 0, 0);
      L.add(n, L.list.indexOf(layer) + 1);
      this.history.pushStruct(before, L.snapshot());
    } else if (kind === 'del') {
      if (L.list.length <= 1) { // 마지막 레이어는 비우기
        const b = layer.ctx.getImageData(0, 0, this.W, this.H);
        layer.ctx.clearRect(0, 0, this.W, this.H); layer.touch();
        this.history.pushPx(layer, { x: 0, y: 0 }, b);
      } else {
        L.remove(layer);
        this.history.pushStruct(before, L.snapshot());
      }
    } else if (kind === 'merge') {
      const i = L.list.indexOf(layer);
      if (i <= 0) return;
      const below = L.list[i - 1];
      const b = below.ctx.getImageData(0, 0, this.W, this.H);
      below.ctx.save(); below.ctx.globalAlpha = layer.opacity; below.ctx.drawImage(layer.canvas, 0, 0); below.ctx.restore();
      below.touch();
      L.remove(layer); L.setActive(below);
      this.history.pushGroup([this.history.px(below, { x: 0, y: 0 }, b), this.history.struct(before, L.snapshot())]);
    } else if (kind === 'clear') {
      const b = layer.ctx.getImageData(0, 0, this.W, this.H);
      layer.ctx.clearRect(0, 0, this.W, this.H); layer.touch();
      this.history.pushPx(layer, { x: 0, y: 0 }, b);
    } else if (kind === 'up' || kind === 'down') {
      const i = L.list.indexOf(layer);
      L.move(layer, i + (kind === 'up' ? 1 : -1));
      this.history.pushStruct(before, L.snapshot());
    }
    this.changed(true);
  }

  // ---------- 키보드 (블루투스 키보드용) ----------
  _key(e) {
    if (!this.project || this.root.classList.contains('hidden')) return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); this.redo(); }
    else if (hasOverlay()) return;
    else if (k === 'b') this.setTool('brush');
    else if (k === 'e') this.setTool('eraser');
    else if (k === 'g') this.setTool('fill');
    else if (k === 'u') this.setTool('shape');
    else if (k === 's') this.setTool('select');
    else if (k === 'i') this.setTool('eyedrop');
    else if (k === 'm') this.flipView();
    else if (k === 't') this.textDialog();
    else if (k === ' ' || k === 'enter') { e.preventDefault(); this.timeline.shutter(); }
    else if (k === '[') { const st = brushState(settings.brush); setBrushState(settings.brush, { size: Math.max(1, st.size / 1.15) }); this.syncSliders(); }
    else if (k === ']') { const st = brushState(settings.brush); setBrushState(settings.brush, { size: Math.min(SIZE_MAX, st.size * 1.15) }); this.syncSliders(); }
  }

  // 뒤로가기 버튼
  back() {
    if (popBack()) return true;
    if (this.float) { this.cancelFloat(); return true; }
    if (this.toolId === 'refadjust') { this.refs.endAdjust(); return true; }
    if (this.editing) { this.timeline.saveEdit(); return true; }
    this.app.goHome();
    return true;
  }
}

function fmtSize(s) { return s < 10 ? s.toFixed(1).replace(/\.0$/, '') : Math.round(s) + ''; }
