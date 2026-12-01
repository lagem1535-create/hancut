import { $, h, iconEl, toast, modal, menu, promptDialog, confirmDialog, popBack, hasOverlay, seg, toggleRow, fmtDate, fmtBytes, pickFiles } from './ui.js';
import { icon } from './icons.js';
import { settings, saveSettings, flushSettings, applyTheme, currentModel } from './settings.js';
import { db } from './db.js';
import { listProjects, createProject, deleteProject, duplicateProject, saveProject, blobUrl, RATIOS, BG_OPTIONS } from './store.js';
import { Editor } from './editor.js';
import { setFullscreen, appInfo, isNative, pendingOpen } from './native.js';
import { keySetup } from './ai.js';
import { exportProjectFile, importProjectFile } from './backup.js';
import { saveToDevice, shareFile } from './native.js';
import { manualCheck, autoCheck } from './updater.js';

class App {
  constructor() {
    applyTheme();
    setFullscreen(settings.fullscreen);
    this.editor = new Editor(this);
    this.screen = 'home';
    $('#homeSettings').innerHTML = icon('settings');
    $('#homeSettings').onclick = () => this.openSettings();
    const imp = h('button.ib', { 'aria-label': '작품 파일 열기', onclick: () => this.importBackup() });
    imp.innerHTML = icon('import') + '<span style="font-size:13px;font-weight:500">파일 열기</span>';
    $('#homeSettings').before(imp);
    window.__onBack = () => this.back();
    window.__onPause = () => { flushSettings(); if (this.screen === 'editor') this.editor.saveDraft(); };
    document.addEventListener('visibilitychange', () => { if (document.hidden) window.__onPause(); });
    document.addEventListener('gesturestart', e => e.preventDefault());
    this.renderHome();
    // .hancut 파일 열기: 안드로이드(파일 앱에서 누르기) · 윈도우(더블클릭/끌어놓기)
    window.__toast = m => toast(m);
    window.__openCache = async (id, name) => {
      try { const r = await fetch('/__cache/open/' + id); if (!r.ok) throw new Error('읽기 실패'); this.importFile(new File([await r.blob()], name || '작품.hancut')); }
      catch (e) { toast('파일을 열지 못했어요: ' + e.message); }
    };
    window.__openBytes = (name, buf) => this.importFile(new File([buf], name || '작품.hancut'));
    if (window.hancutHost) window.hancutHost.onOpen((name, buf) => window.__openBytes(name, buf));
    const po = pendingOpen();
    if (po) { const [id, ...rest] = po.split('|'); window.__openCache(id, rest.join('|')); }
    window.addEventListener('dragover', e => { if ([...(e.dataTransfer?.items || [])].some(i => i.kind === 'file')) e.preventDefault(); });
    window.addEventListener('drop', e => {
      const f = [...(e.dataTransfer?.files || [])].find(x => /\.hancut$/i.test(x.name));
      if (f) { e.preventDefault(); if (this.screen === 'home') this.importFile(f); else toast('작품 목록 화면에서 끌어 놓아 주세요'); }
    });
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { /* 무시 */ }
    setTimeout(() => autoCheck(), 2500);
  }
  show(name) {
    this.screen = name;
    $('#home').classList.toggle('hidden', name !== 'home');
    $('#editor').classList.toggle('hidden', name !== 'editor');
  }
  back() {
    if (popBack()) return true;
    if (this.screen === 'editor' && this.editor.dock.handleBack()) return true;
    if (this.screen === 'editor') { this.editor.back(); return true; }
    return false;
  }

  // ---------- 홈 ----------
  async renderHome() {
    const grid = $('#homeGrid');
    const list = await listProjects();
    $('#homeSub').textContent = list.length ? `작품 ${list.length}개 · 모든 그림은 이 앱 안에만 저장돼요` : '그림을 한 장씩 그리고 촬영해서 움직이는 스톱모션을 만들어요';
    grid.innerHTML = '';
    const nw = h('button.pcard.new', { onclick: () => this.newProject() },
      h('div.pthumb', iconEl('plus', 'l'), h('span', '새 작품')));
    grid.append(nw);
    for (const p of list) {
      const img = h('img', { alt: '' });
      const th = h('div.pthumb', h('div.empty', '빈 캔버스'));
      const more = h('button.ib.pmore', { 'aria-label': '더보기', onclick: e => { e.stopPropagation(); this.projectMenu(p, e.currentTarget); } });
      more.innerHTML = icon('moreV', 's');
      const card = h('div.pcard', { onclick: () => this.openProject(p.id) },
        th,
        h('div.pmeta', h('div', { style: { minWidth: 0 } }, h('div.pname', p.name), h('div.pinfo', `프레임 ${p.frameIds.length} · ${p.w}×${p.h} · ${fmtDate(p.updatedAt)}`)), more));
      grid.append(card);
      (async () => {
        let id = null;
        if (p.frameIds.length) { const f = await db.get('frames', p.frameIds[0]); id = f && f.thumbId; }
        if (!id) id = p.thumbId;
        const u = await blobUrl(id);
        if (u) { img.src = u; th.innerHTML = ''; th.append(img); th.style.background = p.bg === 'transparent' ? '#fff' : p.bg; }
        else if (p.bg !== 'transparent') th.style.background = p.bg;
      })();
    }
  }
  projectMenu(p, anchor) {
    menu(anchor, [
      { icon: 'edit', label: '이름 바꾸기', fn: async () => { const n = await promptDialog('작품 이름', p.name); if (n) { p.name = n; await saveProject(p, false); this.renderHome(); } } },
      { icon: 'copy', label: '복제', fn: async () => { toast('복제하는 중…'); await duplicateProject(p.id); this.renderHome(); } },
      { icon: 'backup', label: '작품 파일(.hancut)로 저장', fn: () => this.backupProject(p.id) },
      '-',
      { icon: 'trash', label: '삭제', danger: true, fn: async () => {
        if (await confirmDialog(`'${p.name}'을(를) 지울까요? 프레임 ${p.frameIds.length}장이 모두 사라지고 되돌릴 수 없어요.`, { ok: '삭제', danger: true, title: '작품 삭제' })) {
          await deleteProject(p.id); this.renderHome();
        }
      } },
    ], { align: 'end' });
  }
  async newProject() {
    const list = await listProjects();
    let ratio = RATIOS[0], bg = '#ffffff', fps = 12;
    const name = h('input.input', { value: `작품 ${list.length + 1}`, maxlength: 40 });
    const rg = h('div.ratio-grid');
    const rbtns = RATIOS.map(r => {
      const k = 34 / Math.max(r.w, r.h);
      const b = h('button.ratio' + (r === ratio ? '.on' : ''), { onclick: () => { ratio = r; rbtns.forEach(x => x.classList.toggle('on', x === b)); } },
        h('div.rb', { style: { width: Math.round(r.w * k) + 'px', height: Math.round(r.h * k) + 'px' } }),
        h('div.rt', r.label), h('div.rs', r.sub || `${r.w}×${r.h}`));
      return b;
    });
    rg.append(...rbtns);
    const bgWrap = h('div.bg-opts');
    const bgBtns = BG_OPTIONS.map(o => {
      const b = h('button.bg-opt' + (o.id === 'transparent' ? '.tr' : '') + (o.id === bg ? '.on' : ''), { title: o.name, style: o.id === 'transparent' ? {} : { background: o.id }, onclick: () => { bg = o.id; bgBtns.forEach(x => x.classList.toggle('on', x === b)); } });
      return b;
    });
    bgWrap.append(...bgBtns);
    const md = modal({
      title: '새 작품',
      body: h('div',
        h('div.field', h('label', '이름'), name),
        h('div.field', h('label', '화면 비율'), rg),
        h('div.field', h('label', '종이 색'), bgWrap),
        h('div.field', h('label', '재생 속도'), seg([{ value: 6, label: '6fps' }, { value: 8, label: '8fps' }, { value: 12, label: '12fps' }, { value: 24, label: '24fps' }], fps, v => fps = v),
          h('div.help', '스톱모션은 보통 8~12fps를 많이 써요. 나중에 바꿀 수 있어요.'))),
      actions: [{ label: '취소', fn: () => md.close() }, { label: '만들기', primary: true, fn: async () => {
        const p = await createProject({ name: name.value.trim() || `작품 ${list.length + 1}`, w: ratio.w, h: ratio.h, bg, fps });
        md.close();
        this.openProject(p.id);
      } }],
    });
  }
  async openProject(id) {
    if (this.opening) return;
    this.opening = true;
    try { await this.editor.open(id); }
    catch (e) { console.error(e); toast('작품을 열지 못했어요: ' + e.message); this.show('home'); }
    finally { this.opening = false; }
  }
  async goHome() {
    if (this.closing) return;
    this.closing = true;
    try { await this.editor.close(); } catch (e) { console.error(e); }
    this.closing = false;
    this.show('home');
    this.renderHome();
  }

  // ---------- 백업 ----------
  async backupProject(id) {
    const prog = h('div.progress', h('div'));
    const st = h('div.help', '작품 파일을 만드는 중…');
    const md = modal({ title: '작품 파일 만들기', body: h('div', { style: { padding: '10px 0' } }, prog, st), actions: [] });
    try {
      const { blob, name } = await exportProjectFile(id, v => prog.firstChild.style.width = Math.round(v * 100) + '%');
      md.body.innerHTML = '';
      md.body.append(h('div', { style: { fontSize: '14px', lineHeight: '1.6' } }, `${name} · ${fmtBytes(blob.size)}`),
        h('div.help', '프레임·레이어·참고 이미지·배경음악까지 모두 들어 있어요. 태블릿과 컴퓨터 어디서든 [파일 열기]로 열어서 이어 고칠 수 있어요.'));
      md.setActions([
        { label: '닫기', fn: () => md.close() }, 'spacer',
        { label: '공유하기', icon: 'share', fn: async () => { try { await shareFile(blob, name, 'application/octet-stream'); } catch (e) { toast('공유 실패: ' + e.message); } } },
        { label: '기기에 저장', icon: 'save', primary: true, fn: async () => { try { toast(await saveToDevice(blob, name, 'application/octet-stream')); } catch (e) { toast('저장 실패: ' + e.message); } } },
      ]);
    } catch (e) {
      md.body.innerHTML = ''; md.body.append(h('div.err', '백업 실패: ' + e.message));
      md.setActions([{ label: '닫기', fn: () => md.close() }]);
    }
  }
  async importBackup() {
    const fs = await pickFiles({ accept: '.hancut,application/octet-stream,application/zip' });
    if (fs[0]) this.importFile(fs[0]);
  }
  async importFile(f) {
    if (!f) return;
    if (this.screen === 'editor') { toast('작품 목록에서 열어 주세요'); return; }
    const prog = h('div.progress', h('div'));
    const md = modal({ title: '작품 파일 여는 중', body: h('div', { style: { padding: '10px 0' } }, prog, h('div.help', f.name || '')), actions: [], closable: false });
    try {
      const p = await importProjectFile(f, v => prog.firstChild.style.width = Math.round(v * 100) + '%');
      md.close();
      toast(`'${p.name}'을(를) 열었어요 · 이제 고칠 수 있어요`);
      this.renderHome();
    } catch (e) {
      md.close();
      toast('불러오기 실패: ' + e.message, { ms: 3500 });
    }
  }

  // ---------- 설정 ----------
  async openSettings() {
    const s = settings;
    const sec = (title, ...rows) => h('div.set-sec', h('h5', title), ...rows);
    const segRow = (label, sub, opts, val, fn) => h('div.row', h('div.rl', label, sub ? h('small', sub) : null), seg(opts, val, fn));
    const aiInfo = h('small', s.apiKey ? `연결됨 · ${currentModel()}` : '연결 안 됨');
    let usage = h('small', '');
    try { const est = await navigator.storage.estimate(); usage.textContent = `사용 중 ${fmtBytes(est.usage || 0)}`; } catch (e) { /* 무시 */ }
    const info = appInfo();
    const upBtn = h('button.btn.sm', { onclick: () => manualCheck(t => { upBtn.textContent = t; }) }, '확인');
    const body = h('div',
      sec('펜과 손가락',
        segRow('손가락으로 그리기', 'S펜을 쓰면 자동으로 손가락은 화면 이동만', [{ value: 'auto', label: '자동' }, { value: 'on', label: '켜기' }, { value: 'off', label: '끄기' }], s.fingerDraw, v => { s.fingerDraw = v; saveSettings(); }),
        segRow('S펜 버튼 누르고 그리면', null, [{ value: 'eraser', label: '지우개' }, { value: 'eyedrop', label: '스포이드' }, { value: 'none', label: '없음' }], s.penButton, v => { s.penButton = v; saveSettings(); }),
        segRow('S펜 버튼 두 번 누르기', '펜을 화면에 대지 않고 버튼을 빠르게 두 번', [{ value: 'undo', label: '실행 취소' }, { value: 'redo', label: '다시 실행' }, { value: 'eraser', label: '지우개' }, { value: 'prevtool', label: '이전 도구' }, { value: 'prevcolor', label: '이전 색' }, { value: 'none', label: '없음' }], s.penDouble, v => { s.penDouble = v; saveSettings(); }),
        toggleRow('두 손가락 탭 = 실행 취소', '세 손가락 탭은 다시 실행', s.twoFingerUndo, v => { s.twoFingerUndo = v; saveSettings(); }),
        toggleRow('두 손가락으로 화면 회전', null, s.allowRotate, v => { s.allowRotate = v; saveSettings(); if (this.editor.view) this.editor.view.allowRotate = v; }),
      ),
      sec('촬영',
        segRow('촬영 후 캔버스', '이어 그리기는 그림을 남겨 두고 조금씩 바꾸는 방식', [{ value: 'keep', label: '이어 그리기' }, { value: 'clear', label: '비우기' }], s.afterCapture, v => { s.afterCapture = v; saveSettings(); }),
        toggleRow('촬영 소리', null, s.captureSound, v => { s.captureSound = v; saveSettings(); }),
        toggleRow('촬영 진동', null, s.captureHaptic, v => { s.captureHaptic = v; saveSettings(); }),
      ),
      sec('화면',
        segRow('테마', null, [{ value: 'light', label: '밝게' }, { value: 'dark', label: '어둡게' }], s.theme, v => { s.theme = v; saveSettings(); applyTheme(); }),
        toggleRow('전체 화면', '상태 표시줄 숨기기', s.fullscreen, v => { s.fullscreen = v; saveSettings(); setFullscreen(v); }),
        toggleRow('왼손잡이 배치', '도구 막대를 오른쪽으로', s.leftHanded, v => { s.leftHanded = v; saveSettings(); applyTheme(); setTimeout(() => this.editor.view && this.editor.view.measure(), 50); }),
      ),
      sec('AI (제미나이)',
        h('div.row', h('div.rl', 'API 키와 모델', aiInfo), h('button.btn.sm', { onclick: () => keySetup(() => { aiInfo.textContent = settings.apiKey ? `연결됨 · ${currentModel()}` : '연결 안 됨'; }) }, '설정'))),
      sec('저장 공간',
        h('div.row', h('div.rl', '모든 작품은 앱 내부에만 저장', usage), h('span')),
        h('div.help', '촬영한 프레임은 갤러리에 저장되지 않아요. 내보내기에서 저장을 눌렀을 때만 기기에 파일이 생겨요. 앱을 지우면 작품도 함께 지워져요.')),
      sec('업데이트',
        toggleRow('앱을 켤 때 새 버전 확인', '새 버전이 있으면 알려 드려요', s.autoUpdate, v => { s.autoUpdate = v; saveSettings(); }),
        h('div.row', h('div.rl', `현재 버전 ${info.version}`, h('small', '업데이트해도 작품은 그대로 유지돼요')), upBtn)),
      h('div.help', { style: { textAlign: 'right' } }, `한컷 ${info.version}`),
    );
    modal({ title: '설정', body, cls: 'wide' });
  }
}

window.addEventListener('error', e => console.error('error', e.message));
window.addEventListener('unhandledrejection', e => console.error('rejection', e.reason));
window.app = new App();
