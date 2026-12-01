import { h, iconEl, switchEl, popover, closePopover, rangeRow, seg, toggleRow, pickFiles, menu, promptDialog, toast, confirmDialog } from './ui.js';
import { icon } from './icons.js';
import { settings, saveSettings } from './settings.js';
import { BRUSHES, BRUSH_ORDER, brushState, setBrushState, drawBrushPreview } from './brush.js';
import { colorPicker, pushRecent, PALETTE } from './color.js';
import { saveProject, blobUrl } from './store.js';
import { openAI } from './ai.js';

// ---------- 브러시 ----------
export function brushPanel(ed, anchor) {
  const el = h('div');
  const list = h('div.brush-list');
  const items = BRUSH_ORDER.map(id => {
    const cv = h('canvas');
    const b = h('button.brush-item' + (settings.brush === id ? '.on' : ''), { onclick: () => {
      settings.brush = id; saveSettings();
      items.forEach(x => x.el.classList.toggle('on', x.id === id));
      ed.setTool('brush', true);
      smooth.set(Math.round(brushState(id).smoothing * 100));
    } });
    b.append(iconEl(BRUSHES[id].icon), h('span.bn', BRUSHES[id].name), cv);
    list.append(b);
    return { id, el: b, cv };
  });
  const smooth = rangeRow('손떨림 보정', { min: 0, max: 95, value: Math.round(brushState(settings.brush).smoothing * 100), fmt: v => v + '%', onInput: v => setBrushState(settings.brush, { smoothing: v / 100 }) });
  const curve = seg([{ value: 'soft', label: '부드럽게' }, { value: 'normal', label: '보통' }, { value: 'firm', label: '단단하게' }], settings.pressureCurve, v => { settings.pressureCurve = v; saveSettings(); });
  const cols = h('div.swatches.pen-colors');
  const drawCols = () => {
    cols.innerHTML = '';
    const g = settings.gradient;
    const all = [...new Set([...(settings.quick || []), ...settings.recentColors, ...PALETTE.slice(0, 16)])].slice(0, 15);
    for (const c of all) cols.append(h('button.sw' + (!g.on && c === settings.color ? '.cur' : ''), { style: { background: c }, 'aria-label': c, onclick: () => { g.on = false; ed.updateColorWell(); ed.setColor(c); drawCols(); } }));
    cols.append(h('button.sw.more', { 'aria-label': '더 많은 색', onclick: () => { closePopover(); colorPanel(ed, ed.railBtns.brush); } }, '···'));
  };
  drawCols();
  el.append(h('h4', '펜 종류', h('span.sub', '크기·불투명도는 왼쪽 막대')), list,
    h('div.sec', h('div.sec-t', '색'), cols,
      toggleRow('그라데이션', '획을 따라 색이 변해요', settings.gradient.on, v => { settings.gradient.on = v; saveSettings(); ed.updateColorWell(); })),
    h('div.sec', smooth),
    h('div.sec', h('div.sec-t', 'S펜 필압'), curve),
    h('div.sec', toggleRow('형광펜 납작한 촉', '끄면 둥근 촉 · 선 위에 겹쳐도 아래 선이 보여요', settings.hlChisel !== false, v => { settings.hlChisel = v; saveSettings(); })),
    h('div.sec', toggleRow('그리고 멈추면 반듯하게', '선을 긋고 잠깐 멈추면 직선·원·사각형으로', settings.quickShape, v => { settings.quickShape = v; saveSettings(); })));
  const pop = popover(anchor, el, { side: 'right' });
  if (pop) requestAnimationFrame(() => items.forEach(x => drawBrushPreview(x.cv, x.id, getComputedStyle(document.body).color)));
}

export function eraserPanel(ed, anchor) {
  const E = settings.eraser;
  const sizeRow = rangeRow('지우개 굵기', { min: 2, max: 200, value: Math.min(200, Math.round(E.size)), fmt: v => v + 'px', onInput: v => { E.size = v; saveSettings(); ed.syncSliders(); ed.previewSize(v); }, onChange: () => ed.hideCursor() });
  const opRow = rangeRow('세기', { min: 5, max: 100, value: Math.round(E.opacity * 100), fmt: v => v + '%', onInput: v => { E.opacity = v / 100; saveSettings(); ed.syncSliders(); } });
  const mode = seg([{ value: 'pixel', label: '일반 지우개' }, { value: 'stroke', label: '선 지우기' }], E.mode, v => {
    E.mode = v; saveSettings(); ed.setTool('eraser', true); opRow.style.display = v === 'stroke' ? 'none' : '';
    help.textContent = v === 'stroke' ? '선에 닿으면 이어진 선 하나가 통째로 지워져요. 서로 닿아 있는 선은 함께 지워질 수 있어요.' : '지운 만큼만 지워져요. S펜 버튼을 누른 채 그려도 지우개예요.';
  });
  const help = h('div.help', { style: { marginTop: 0 } }, E.mode === 'stroke' ? '선에 닿으면 이어진 선 하나가 통째로 지워져요. 서로 닿아 있는 선은 함께 지워질 수 있어요.' : '지운 만큼만 지워져요. S펜 버튼을 누른 채 그려도 지우개예요.');
  opRow.style.display = E.mode === 'stroke' ? 'none' : '';
  const el = h('div', { style: { width: '270px' } }, h('h4', '지우개'), mode, h('div.sec', sizeRow, opRow), help,
    h('div.sec', h('button.btn.sm.block', { onclick: () => { closePopover(); ed.layerOp('clear', ed.layers.active); } }, '이 레이어 전부 지우기')));
  popover(anchor, el, { side: 'right' });
}

// ---------- 색 ----------
const GRADS = [
  ['#ff4d6d', '#ffd23f'], ['#7f5af0', '#2cb1ff'], ['#00c9a7', '#ffe66d'], ['#ff9a9e', '#a18cd1'],
  ['#f12711', '#f5af19'], ['#2f6fe4', '#e65aa0'], ['#1d1c1a', '#8a8780'], ['#d7322a', '#f6d548', '#3f9d58', '#2f6fe4'],
];
export function colorPanel(ed, anchor) {
  const g = settings.gradient;
  const wrap = h('div');
  const cp = colorPicker(settings.color, hex => { g.on = false; ed.setColor(hex); syncG(); });
  const gs = h('div.sec');
  const cssOf = st => `linear-gradient(90deg, ${st.join(',')})`;
  const list = h('div.grads');
  const bar = h('div.grad-bar');
  const stopsRow = h('div.grad-stops');
  const syncG = () => {
    list.innerHTML = ''; stopsRow.innerHTML = '';
    for (const st of GRADS) {
      const on = g.on && st.join() === g.stops.join();
      list.append(h('button.gr' + (on ? '.on' : ''), { style: { background: cssOf(st) }, 'aria-label': '그라데이션', onclick: () => { g.stops = st.slice(); g.on = true; saveSettings(); ed.updateColorWell(); syncG(); } }));
    }
    bar.style.background = cssOf(g.stops);
    g.stops.forEach((c, i) => stopsRow.append(h('button.gs', { style: { background: c }, title: '현재 색으로 바꾸기', onclick: () => { g.stops[i] = settings.color; g.on = true; saveSettings(); ed.updateColorWell(); syncG(); } })));
    if (g.stops.length < 4) stopsRow.append(h('button.gs.add', { title: '색 하나 더', onclick: () => { g.stops.push(settings.color); g.on = true; saveSettings(); ed.updateColorWell(); syncG(); } }, '+'));
    if (g.stops.length > 2) stopsRow.append(h('button.gs.add', { title: '마지막 색 빼기', onclick: () => { g.stops.pop(); saveSettings(); ed.updateColorWell(); syncG(); } }, '−'));
    swEl.set(g.on);
  };
  const swEl = switchEl(g.on, v => { g.on = v; saveSettings(); ed.updateColorWell(); syncG(); });
  const sw = h('div.row', h('div.rl', '그라데이션 펜', h('small', '획을 따라 색이 이어서 변해요')), swEl);
  const span = rangeRow('색이 바뀌는 길이', { min: 100, max: 2000, step: 50, value: g.span || 700, fmt: v => v + 'px', onInput: v => { g.span = v; saveSettings(); } });
  gs.append(h('div.sec-t', '그라데이션'), sw, list, h('div.help', { style: { margin: '4px 0' } }, '아래 점을 누르면 지금 고른 색으로 바뀌어요'), h('div.grad-edit', bar, stopsRow), span);
  syncG();
  wrap.append(cp, gs);
  popover(anchor, wrap, { side: 'right', onClose: () => pushRecent(settings.color) });
}

// ---------- 채우기 / 도형 / 선택 ----------
export function fillPanel(ed, anchor) {
  const el = h('div', { style: { width: '260px' } }, h('h4', '채우기'),
    rangeRow('허용 범위', { min: 0, max: 100, value: settings.fill.tolerance, onInput: v => { settings.fill.tolerance = v; saveSettings(); ed.syncSliders(); } }),
    rangeRow('선 밑으로 확장', { min: 0, max: 6, value: settings.fill.grow, fmt: v => v + 'px', onInput: v => { settings.fill.grow = v; saveSettings(); ed.syncSliders(); } }),
    toggleRow('모든 레이어 보고 채우기', '선은 다른 레이어, 색은 이 레이어에', settings.fill.sampleAll, v => { settings.fill.sampleAll = v; saveSettings(); }));
  popover(anchor, el, { side: 'right' });
}
export function shapePanel(ed, anchor) {
  const kinds = seg([{ value: 'line', icon: 'line', label: '직선' }, { value: 'rect', icon: 'rect', label: '사각형' }, { value: 'ellipse', icon: 'ellipse', label: '원' }], settings.shape.kind, v => { settings.shape.kind = v; saveSettings(); });
  const el = h('div', { style: { width: '290px' } }, h('h4', '도형'), kinds,
    h('div.sec', toggleRow('안을 채우기', null, settings.shape.filled, v => { settings.shape.filled = v; saveSettings(); })),
    h('div.help', '굵기·색은 현재 펜을 따라요. 수평·수직·45°에 자동으로 맞춰져요.'));
  popover(anchor, el, { side: 'right' });
}
export function selectPanel(ed, anchor) {
  const modes = seg([{ value: 'lasso', icon: 'select', label: '올가미' }, { value: 'rect', icon: 'selRect', label: '사각형' }], settings.select.mode, v => { settings.select.mode = v; saveSettings(); });
  const el = h('div', { style: { width: '300px' } }, h('h4', '선택·이동'), modes,
    h('div.sec', h('div.btn-row',
      h('button.btn.sm', { onclick: () => { closePopover(); ed.selectAll(); } }, '레이어 전체'),
      h('button.btn.sm', { onclick: () => { closePopover(); ed.insertImage(); } }, '이미지 넣기'),
      h('button.btn.sm', { onclick: () => { closePopover(); ed.textDialog(); } }, '글자 넣기'))),
    h('div.help', '움직일 부분을 둘러싼 뒤 끌어서 옮기세요. 모서리는 크기, 위쪽 점은 회전이에요.'));
  popover(anchor, el, { side: 'right' });
}

export function symPanel(ed, anchor) {
  const s = seg([{ value: 'off', label: '끄기' }, { value: 'v', icon: 'sym', label: '좌우' }, { value: 'h', icon: 'symH', label: '상하' }, { value: 'both', icon: 'sym4', label: '4방향' }], ed.sym, v => { ed.setSym(v); });
  const el = h('div', { style: { width: '330px' } }, h('h4', '대칭 그리기'), s, h('div.help', '한쪽에 그리면 반대쪽에도 똑같이 그려져요. 지우개·도형에도 적용돼요.'));
  popover(anchor, el, { side: 'right' });
}

// ---------- 레이어 ----------
export function layersPanel(ed, anchor) {
  const el = h('div.lp');
  const list = h('div.lp-list');
  const opRow = h('div.sec');
  const render = () => {
    list.innerHTML = '';
    const L = ed.layers;
    [...L.list].reverse().forEach(l => {
      const th = h('div.lp-thumb');
      const cv = h('canvas', { width: 128, height: Math.round(128 * ed.H / ed.W) });
      cv.getContext('2d').drawImage(l.canvas, 0, 0, cv.width, cv.height);
      th.append(cv);
      const eye = h('button.ib', { 'aria-label': '보이기', onclick: e => {
        e.stopPropagation();
        const b = l.visible;
        l.visible = !l.visible; L.sync();
        ed.history.push(ed.history.prop(l, 'visible', b, l.visible));
        ed.changed(true); render();
      } });
      eye.innerHTML = icon(l.visible ? 'eye' : 'eyeOff', 's');
      const pin = h('button.ib' + (l.pinned ? '.pin-on' : ''), { 'aria-label': '고정', title: '고정: 촬영 후 비우기에서도 남아요 (배경용)', onclick: e => {
        e.stopPropagation();
        const b = l.pinned;
        l.pinned = !l.pinned;
        ed.history.push(ed.history.prop(l, 'pinned', b, l.pinned));
        ed.changed(true); render();
        ed.hint(l.pinned ? `'${l.name}' 고정: 촬영 후 비우기에서도 남아요` : '고정 해제', 1400);
      } });
      pin.innerHTML = icon('pin', 's');
      const more = h('button.ib', { 'aria-label': '더보기', onclick: e => {
        e.stopPropagation();
        const i = L.list.indexOf(l);
        menu(e.currentTarget, [
          { icon: 'edit', label: '이름 바꾸기', fn: async () => { const n = await promptDialog('레이어 이름', l.name); if (n) { l.name = n; L.sync(); ed.changed(true); layersPanel(ed, anchor); } } },
          { icon: 'copy', label: '복제', fn: () => { ed.layerOp('dup', l); layersPanel(ed, anchor); } },
          { icon: 'merge', label: '아래 레이어와 합치기', disabled: i === 0, fn: () => { ed.layerOp('merge', l); layersPanel(ed, anchor); } },
          { icon: 'clear', label: '내용 지우기', fn: () => { ed.layerOp('clear', l); layersPanel(ed, anchor); } },
          '-',
          { icon: 'trash', label: '레이어 삭제', danger: true, fn: () => { ed.layerOp('del', l); layersPanel(ed, anchor); } },
        ], { align: 'end' });
      } });
      more.innerHTML = icon('moreV', 's');
      const row = h('div.lp-item' + (l === L.active ? '.on' : '') + (l.visible ? '' : '.hidden-layer'), { onclick: () => { L.setActive(l); ed.changed(true); render(); } },
        th, h('div.lp-name', l.name, l.pinned ? h('span.pin-tag', '고정') : null, h('small', Math.round(l.opacity * 100) + '%')), pin, eye, more);
      list.append(row);
    });
    opRow.innerHTML = '';
    const a = L.active;
    if (a) {
      let before = a.opacity;
      const r = rangeRow('불투명도', { min: 0, max: 100, value: Math.round(a.opacity * 100), fmt: v => v + '%',
        onInput: v => { a.opacity = v / 100; L.sync(); const s = list.querySelector('.lp-item.on small'); if (s) s.textContent = v + '%'; },
        onChange: () => { if (before !== a.opacity) { ed.history.push(ed.history.prop(a, 'opacity', before, a.opacity)); before = a.opacity; ed.changed(true); } } });
      opRow.append(r);
    }
  };
  const tools = h('div.lp-tools');
  const tb = (ic, label, fn) => { const b = h('button.ib', { onclick: fn }); b.innerHTML = icon(ic, 's') + `<span>${label}</span>`; return b; };
  tools.append(
    tb('plus', '새 레이어', () => { ed.layerOp('add'); render(); }),
    tb('image', '이미지 넣기', () => { closePopover(); ed.insertImage(); }),
    tb('up', '', () => { ed.layerOp('up', ed.layers.active); render(); }),
    tb('down', '', () => { ed.layerOp('down', ed.layers.active); render(); }),
  );
  el.append(h('h4', '레이어', h('span.sub', '위가 앞쪽')), list, opRow, tools);
  render();
  ed._layersPanelRefresh = null;
  popover(anchor, el, { side: 'bottom', onClose: () => { ed._layersPanelRefresh = null; } });
}

// ---------- 대고 그리기 (참고 이미지) ----------
export function refPanel(ed, anchor) {
  const R = ed.refs, st = R.state;
  const el = h('div.rp');
  const render = async () => {
    el.innerHTML = '';
    el.append(h('h4', '대고 그리기', h('span.sub', '촬영에는 찍히지 않아요')));
    if (!R.list.length) {
      el.append(h('div.rp-empty', '따라 그릴 사진이나 그림을 불러오세요.', h('br'), '여러 장을 넣으면 촬영할 때마다 다음 장으로 넘어가요.'));
    } else {
      const strip = h('div.rp-strip');
      R.list.forEach((r, i) => {
        const img = h('img', { alt: '' });
        blobUrl(r.blobId).then(u => img.src = u);
        const th = h('button.rp-th' + (i === st.index ? '.on' : ''), { onclick: () => { R.select(i); render(); } }, img, h('span', String(i + 1)));
        strip.append(th);
      });
      el.append(strip);
      el.append(
        toggleRow('보이기', null, st.visible, v => { R.set('visible', v); }),
        rangeRow('투명도', { min: 5, max: 100, value: Math.round(st.opacity * 100), fmt: v => v + '%', onInput: v => R.set('opacity', v / 100) }),
        toggleRow('흑백으로', '색 사진도 선 따기 쉽게', st.gray, v => R.set('gray', v)),
        toggleRow('그림 위에 표시', '칠한 부분 위로도 보이게', st.onTop, v => R.set('onTop', v)),
        toggleRow('촬영하면 다음 장으로', null, settings.autoNextRef, v => { settings.autoNextRef = v; saveSettings(); }),
        h('div.sec', h('div.btn-row',
          h('button.btn.sm', { onclick: () => { closePopover(); R.beginAdjust(); } }, '위치·크기 조정'),
          h('button.btn.sm', { onclick: () => { R.fill(); } }, '꽉 채우기'),
          h('button.btn.sm', { onclick: async () => { const i = st.index; menu(delBtn, [
            { icon: 'trash', label: `${i + 1}번 지우기`, danger: true, fn: async () => { await R.remove(i); render(); } },
            { icon: 'trash', label: '모두 지우기', danger: true, fn: async () => { if (await confirmDialog(`참고 이미지 ${R.list.length}장을 모두 지울까요?`, { ok: '지우기', danger: true })) { await R.removeAll(); render(); } } },
          ]); }, ref: null }, '지우기'))),
      );
    }
    const delBtn = el.querySelector('.btn-row .btn:last-child');
    const add = h('div.sec',
      h('button.btn.sm.primary.block', { onclick: async () => { const fs = await pickFiles({ accept: 'image/*', multiple: true }); if (fs.length) { await R.addFiles(fs); render(); } } }, iconEl('images', 's'), R.list.length ? '사진 더 불러오기' : '사진 불러오기 (여러 장 가능)'),
      h('div.btn-row', { style: { marginTop: '6px' } },
        h('button.btn.sm', { onclick: async () => { const fs = await pickFiles({ accept: 'video/*' }); if (fs[0]) { closePopover(); R.fromVideo(fs[0]); } } }, iconEl('video', 's'), '동영상에서 뽑기'),
        h('button.btn.sm', { onclick: () => { closePopover(); openAI(ed, { source: 'reference' }); } }, iconEl('wand', 's'), 'AI로 만들기')));
    el.append(add);
    if (pop) pop.place();
  };
  let pop = null;
  render();
  pop = popover(anchor, el, { side: 'bottom' });
}

// ---------- 어니언 스킨 ----------
export function onionPanel(ed, anchor) {
  const p = ed.project, o = p.onion;
  const save = () => { saveProject(p, false); ed.onion.refresh(); };
  const el = h('div', { style: { width: '280px' } }, h('h4', '어니언 스킨', h('span.sub', '앞뒤 프레임 겹쳐 보기')),
    toggleRow('켜기', null, o.enabled, v => { o.enabled = v; save(); }),
    rangeRow('앞 프레임 (빨강)', { min: 0, max: 3, value: o.before, fmt: v => v + '장', onInput: v => { o.before = v; save(); } }),
    rangeRow('뒤 프레임 (파랑)', { min: 0, max: 3, value: o.after, fmt: v => v + '장', onInput: v => { o.after = v; save(); } }),
    rangeRow('진하기', { min: 5, max: 80, value: Math.round(o.opacity * 100), fmt: v => v + '%', onInput: v => { o.opacity = v / 100; save(); } }),
    toggleRow('색으로 구분', '끄면 원래 색으로 보여요', o.tint, v => { o.tint = v; save(); }));
  popover(anchor, el, { side: 'bottom' });
}
