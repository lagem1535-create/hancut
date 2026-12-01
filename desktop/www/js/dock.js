// 오른쪽 사이드바: AI 대화(글·말) 와 웹 창(구글·유튜브에서 이미지 가져오기)
import { $, h, iconEl, toast, modal, promptDialog, menu } from './ui.js';
import { settings, saveSettings } from './settings.js';
import { isNative, hasBrowser, browserApi, voice } from './native.js';
import { post, friendly, callGemini, canvasToB64, aspectFor, fitCanvas, fitToCanvas, blobToCanvas, keySetup } from './ai.js';

const GEM = 'https://generativelanguage.googleapis.com/v1beta/models/';
const SYS = '너는 그림 스톱모션 앱 "한컷" 안에서 일하는 친절한 도우미야. 항상 짧고 쉬운 한국어로 답해. 스톱모션 동작 쪼개기(키프레임), 연출, 색, 그리는 방법, 아이디어를 도와줘. 사용자가 그림을 같이 보내면 그 그림을 직접 보고 구체적으로 조언해. 마크다운 기호(#, *, `)는 쓰지 말고 문장으로 말해.';

function plain(t) { return t.replace(/[*#`_>]/g, '').replace(/\n{2,}/g, '\n'); }

export class Dock {
  constructor(ed) {
    this.ed = ed;
    this.el = $('#dock');
    this.tab = 'chat';
    this.msgs = [];          // { role: 'user'|'ai', text, img? }
    this.listening = false;
    this.pendingThumb = null;
    $('#dockClose').innerHTML = ''; $('#dockClose').append(iconEl('close'));
    $('#dockClose').onclick = () => this.close();
    this.el.querySelectorAll('.dock-tab').forEach(b => b.onclick = () => this.open(b.dataset.tab));
    window.addEventListener('resize', () => this.placeSoon());
    window.__browser = (url, title, back, fwd, prog) => this.onBrowser(url, title, back, fwd, prog);
    window.__browserImage = (id, ok, err, mime) => this.onImage(id, ok, err, mime);
    window.__browserImages = s => this.onImages(s);
    window.__speech = (type, text) => this.onSpeech(type, text);
    // 창(대화상자)이 뜨면 웹 창을 잠시 숨겨 가리지 않게
    const root = $('#layer-root');
    new MutationObserver(() => this.syncOverlay()).observe(root, { childList: true });
    this.chatBuilt = false; this.webBuilt = false;
  }

  get isOpen() { return !this.el.hidden; }
  syncOverlay() {
    if (this.tab !== 'web' || !this.isOpen) return;
    browserApi.visible(!document.querySelector('#layer-root .modal-back'));
  }

  toggle(tab) { if (this.isOpen && this.tab === tab) this.close(); else this.open(tab); }
  open(tab) {
    this.tab = tab;
    this.el.hidden = false;
    this.el.querySelectorAll('.dock-tab').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    $('#dockChat').hidden = tab !== 'chat';
    if (this.wideB) this.wideB.hidden = tab !== 'web';
    $('#dockWeb').hidden = tab !== 'web';
    if (tab === 'chat') { if (!this.chatBuilt) this.buildChat(); browserApi.hide(); }
    else { if (!this.webBuilt) this.buildWeb(); }
    this.refit();
    if (tab === 'web') { setTimeout(() => { this.placeNative(true); this.syncOverlay(); }, 80); this.settle(); }
    document.querySelector('[data-act=chat]').classList.toggle('toggle-on', tab === 'chat');
    document.querySelector('[data-act=web]').classList.toggle('toggle-on', tab === 'web');
  }
  close() {
    this.el.hidden = true;
    browserApi.hide();
    voice.stop(); voice.stopSpeak();
    document.querySelector('[data-act=chat]').classList.remove('toggle-on');
    document.querySelector('[data-act=web]').classList.remove('toggle-on');
    this.refit();
  }
  hideNative() { if (this.isOpen) this.close(); }
  refit() {
    const ed = this.ed;
    setTimeout(() => { ed.view.measure(); if (ed._wasFit) ed.view.fit(); }, 60);
  }
  handleBack() {
    if (!this.isOpen) return false;
    if (this.tab === 'web' && this.canBack) { browserApi.back(); return true; }
    this.close();
    return true;
  }

  // ===================== AI 대화 =====================
  buildChat() {
    this.chatBuilt = true;
    const box = $('#dockChat');
    this.mode = 'chat';
    this.list = h('div.chat-list');
    this.input = h('textarea.chat-input', { rows: 1, placeholder: '말하거나 입력하세요' });
    this.input.addEventListener('input', () => { this.input.style.height = 'auto'; this.input.style.height = Math.min(120, this.input.scrollHeight) + 'px'; });
    this.input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.send(); } });
    this.micBtn = h('button.ib.chat-mic', { 'aria-label': '말하기', onclick: () => this.toggleMic() }, iconEl('mic'));
    this.sendBtn = h('button.ib.chat-send', { 'aria-label': '보내기', onclick: () => this.send() }, iconEl('send'));
    const modeSeg = h('div.seg.sm');
    const mk = (v, label) => { const b = h('button' + (v === this.mode ? '.on' : ''), { onclick: () => { this.mode = v; modeSeg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); this.input.placeholder = v === 'chat' ? '말하거나 입력하세요' : '어떻게 그리거나 고칠까요?'; } }, label); return b; };
    modeSeg.append(mk('chat', '대화'), mk('image', '그림 만들기·고치기'));
    const chk = (label, key) => { const c = h('label.chk', h('input', { type: 'checkbox', checked: !!settings[key], onchange: e => { settings[key] = e.target.checked; saveSettings(); if (key === 'chatSpeak' && !e.target.checked) voice.stopSpeak(); } }), label); return c; };
    const head = h('div.chat-tools', modeSeg, chk('내 그림 보여주기', 'chatSeeCanvas'), chk('답을 소리로', 'chatSpeak'),
      h('button.btn.sm.ghost', { onclick: () => this.setModel() }, '모델'));
    box.append(head, this.list, h('div.chat-comp', this.input, this.micBtn, this.sendBtn));
    this.say('ai', '안녕하세요! 글로 쓰거나 마이크로 말해 보세요.\n"이 그림 어디를 고치면 좋을까?"처럼 물어보거나, "그림 만들기·고치기"로 바꿔서 AI가 그림을 그려 주게 할 수도 있어요.');
  }
  async setModel() {
    const v = await promptDialog('대화 모델', settings.chatModel, { placeholder: 'gemini-2.5-flash', maxLength: 80 });
    if (v) { settings.chatModel = v.trim(); saveSettings(); toast('대화 모델: ' + settings.chatModel); }
  }
  say(role, text, extra = {}) {
    const m = { role, text, ...extra };
    this.msgs.push(m);
    const b = h('div.bubble.' + role);
    if (text) b.append(h('div.bt', text));
    if (extra.blob) {
      const img = h('img', { src: URL.createObjectURL(extra.blob), alt: '' });
      b.append(img, h('div.btn-row.wrap',
        h('button.btn.sm', { onclick: () => this.useImage(extra.blob, 'layer') }, '새 레이어로'),
        h('button.btn.sm', { onclick: () => this.useImage(extra.blob, 'frame') }, '새 프레임으로'),
        h('button.btn.sm', { onclick: () => this.useImage(extra.blob, 'ref') }, '참고 이미지로')));
    }
    this.list.append(b);
    this.list.scrollTop = this.list.scrollHeight;
    return b;
  }
  drawingB64() {
    const ed = this.ed;
    const c = ed.layers.flatten();
    const out = document.createElement('canvas'); out.width = ed.W; out.height = ed.H;
    const x = out.getContext('2d');
    x.fillStyle = ed.project.bg === 'transparent' ? '#ffffff' : ed.project.bg; x.fillRect(0, 0, ed.W, ed.H);
    x.drawImage(c, 0, 0);
    return canvasToB64(fitCanvas(out, 1024), 'image/jpeg', 0.88);
  }
  async send() {
    if (this.busy) return;
    const text = this.input.value.trim();
    if (!text) return;
    if (!(settings.apiKey || '').trim()) { toast('먼저 API 키를 넣어 주세요'); keySetup(); return; }
    this.input.value = ''; this.input.style.height = 'auto';
    voice.stopSpeak();
    if (this.ed.float) this.ed.commitFloat();
    this.say('user', text);
    this.busy = true; this.sendBtn.disabled = true;
    const wait = this.say('ai', this.mode === 'image' ? '그리는 중…' : '생각하는 중…');
    wait.classList.add('wait');
    const ctrl = new AbortController(); this.ctrl = ctrl;
    const timer = setTimeout(() => ctrl.abort(), 180000);
    try {
      if (this.mode === 'image') {
        const images = settings.chatSeeCanvas ? [{ mime: 'image/jpeg', b64: this.drawingB64() }] : [];
        const prompt = (images.length ? 'Edit or redraw the attached drawing according to the instruction. Keep the same canvas framing unless told otherwise. Return only the image. Instruction: ' : 'Create an image. Instruction: ') + text;
        const r = await callGemini({ prompt, images, aspect: aspectFor(this.ed.W, this.ed.H), signal: ctrl.signal });
        wait.remove(); this.msgs.pop();
        this.say('ai', r.text ? plain(r.text) : '', { blob: r.blob });
      } else {
        const reply = await this.askText(text, ctrl.signal);
        wait.remove(); this.msgs.pop();
        this.say('ai', reply);
        if (settings.chatSpeak) voice.speak(plain(reply));
      }
    } catch (e) {
      wait.remove(); this.msgs.pop();
      this.say('ai', e.name === 'AbortError' ? '시간이 너무 오래 걸려 멈췄어요.' : '⚠ ' + e.message);
    } finally {
      clearTimeout(timer); this.busy = false; this.sendBtn.disabled = false; this.ctrl = null;
    }
  }
  async askText(text, signal) {
    const key = settings.apiKey.trim();
    const hist = this.msgs.filter(m => m.text && !m.blob).slice(-21, -1);   // 방금 보낸 말은 아래에서 따로
    const contents = hist.map(m => ({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }] }));
    const parts = [{ text }];
    if (settings.chatSeeCanvas) parts.push({ inline_data: { mime_type: 'image/jpeg', data: this.drawingB64() } });
    contents.push({ role: 'user', parts });
    const model = encodeURIComponent((settings.chatModel || 'gemini-2.5-flash').trim());
    const res = await post(`${GEM}${model}:generateContent`, key, { systemInstruction: { parts: [{ text: SYS }] }, contents, generationConfig: { temperature: 0.8 } }, signal);
    if (!res.ok) throw new Error(friendly(res.status, res.text).replace(/모델\(.*?\)을/, `모델(${settings.chatModel})을`));
    let data; try { data = JSON.parse(res.text); } catch (e) { throw new Error('응답을 읽을 수 없어요'); }
    const cand = (data.candidates || [])[0];
    const out = cand && cand.content && (cand.content.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('');
    if (!out) throw new Error('답이 비어 있어요. 다시 말해 주세요.');
    return out.trim();
  }
  async useImage(blob, kind) {
    const ed = this.ed;
    try {
      if (kind === 'ref') { await ed.refs.addBlob(blob); toast('대고 그리기 참고 이미지로 넣었어요'); }
      else {
        const fitted = fitToCanvas(await blobToCanvas(blob), ed.W, ed.H);
        if (kind === 'layer') {
          const before = ed.layers.snapshot();
          const l = ed.layers.create({ name: 'AI' });
          l.ctx.drawImage(fitted, 0, 0);
          ed.layers.add(l, ed.layers.index + 1);
          ed.history.pushStruct(before, ed.layers.snapshot());
          ed.changed(true);
          toast('새 레이어에 넣었어요');
        } else { await ed.timeline.addFrameFromCanvas(fitted, ed.timeline.insertAt); toast('새 프레임으로 추가했어요'); }
      }
    } catch (e) { toast('적용 실패: ' + e.message); }
  }

  // ----- 음성 -----
  toggleMic() {
    if (this.listening) { voice.stop(); this.setListening(false); return; }
    voice.stopSpeak();
    this.baseText = this.input.value ? this.input.value + ' ' : '';
    if (isNative) { voice.start('ko-KR'); this.setListening(true); return; }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast('이 환경에서는 음성 입력을 쓸 수 없어요'); return; }
    const r = new SR(); r.lang = 'ko-KR'; r.interimResults = true;
    r.onresult = e => { const t = [...e.results].map(x => x[0].transcript).join(''); this.onSpeech(e.results[e.results.length - 1].isFinal ? 'final' : 'partial', t); };
    r.onerror = () => this.onSpeech('error', 'web'); r.onend = () => this.onSpeech('end', '');
    r.start(); this.setListening(true);
  }
  setListening(on) {
    this.listening = on;
    if (this.micBtn) { this.micBtn.classList.toggle('rec', on); this.micBtn.setAttribute('aria-label', on ? '듣는 중 · 누르면 멈춤' : '말하기'); }
    if (this.input) this.input.placeholder = on ? '듣고 있어요…' : (this.mode === 'image' ? '어떻게 그리거나 고칠까요?' : '말하거나 입력하세요');
  }
  onSpeech(type, text) {
    if (!this.input) return;
    if (type === 'partial') { this.input.value = this.baseText + text; }
    else if (type === 'final') {
      this.input.value = this.baseText + text; this.setListening(false);
      this.input.dispatchEvent(new Event('input'));
      if (text && settings.chatAutoSend) this.send();
    } else if (type === 'end') { /* 결과를 기다림 */ }
    else if (type === 'error') {
      this.setListening(false);
      const code = String(text);
      const msg = code === 'denied' ? '마이크 권한을 허용해 주세요' : code === 'unavailable' ? '이 기기에 음성 인식 서비스가 없어요' : (code === '7' || code === '6') ? '잘 못 들었어요. 다시 말해 주세요' : code === '8' ? '잠시 뒤 다시 눌러 주세요' : code === '9' ? '마이크 권한을 허용해 주세요' : '음성 인식에 실패했어요 (' + code + ')';
      toast(msg);
    }
  }

  toggleDesktop() {
    this.desktop = !this.desktop;
    this.deskB.classList.toggle('on', this.desktop);
    this.deskB.lastChild.textContent = this.desktop ? 'PC 화면 끄기' : 'PC 화면';
    browserApi.desktop(this.desktop);
    toast(this.desktop ? '컴퓨터용 화면으로 다시 불러와요 (이미지가 더 크게 나와요)' : '모바일 화면으로 돌아왔어요');
  }
  bookmarks(anchor) {
    const list = settings.bookmarks;
    const items = list.map((b, i) => ({ label: b.title, fn: () => browserApi.load(b.url), right: '' }));
    items.push('-');
    items.push({ icon: 'plus', label: '지금 페이지를 북마크에 추가', fn: () => {
      if (!this.curUrl) { toast('열린 페이지가 없어요'); return; }
      if (list.some(b => b.url === this.curUrl)) { toast('이미 북마크에 있어요'); return; }
      list.push({ title: (this.curTitle || this.curUrl).slice(0, 30), url: this.curUrl }); saveSettings(); toast('북마크에 추가했어요');
    } });
    if (list.length) items.push({ icon: 'trash', label: '북마크 모두 지우기', danger: true, fn: () => { settings.bookmarks = []; saveSettings(); toast('북마크를 지웠어요'); } });
    menu(anchor, items);
  }
  // ----- 페이지 이미지 모아보기: 여러 장 골라서 한 번에 -----
  onImages(s) {
    let arr = [];
    try { const v = JSON.parse(s); arr = typeof v === 'string' ? JSON.parse(v) : (v || []); } catch (e) { arr = []; }
    if (!arr.length) { toast('이 페이지에서 가져올 이미지를 찾지 못했어요. 이미지를 눌러 크게 연 뒤 다시 해보세요.', { ms: 3500 }); return; }
    const picked = new Set();
    const grid = h('div.pick-grid');
    const count = h('span');
    const upd = () => { count.textContent = picked.size ? `${picked.size}장 선택` : '이미지를 눌러 고르세요'; };
    arr.forEach(it => {
      const cell = h('button.pick-cell', { onclick: () => { if (picked.has(it.u)) picked.delete(it.u); else picked.add(it.u); cell.classList.toggle('on', picked.has(it.u)); upd(); } },
        h('img', { src: it.u, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }),
        it.w ? h('span.pk-size', `${it.w}×${it.h}`) : null);
      grid.append(cell);
    });
    upd();
    const md = modal({
      title: `이 페이지의 이미지 ${arr.length}장`, cls: 'wide',
      body: h('div', grid),
      actions: [
        { label: '취소', ghost: true, fn: () => md.close() },
        'spacer',
        { label: '고른 이미지 가져오기', primary: true, fn: () => { if (!picked.size) { toast('먼저 이미지를 골라 주세요'); return; } md.close(); this.importMany([...picked]); } },
      ],
    });
    md.foot.prepend(count);
  }
  fetchOne(url) {
    return new Promise((res, rej) => { this.waiter = { res, rej }; browserApi.fetchImage(url); });
  }
  async importMany(urls) {
    const blobs = [];
    toast(`이미지 ${urls.length}장을 가져오는 중…`, { ms: 2500 });
    for (const u of urls) {
      try { blobs.push(await this.fetchOne(u)); } catch (e) { /* 못 받은 건 건너뜀 */ }
    }
    this.waiter = null;
    if (!blobs.length) { toast('이미지를 가져오지 못했어요'); return; }
    if (blobs.length === 1) { this.askUse(blobs[0]); return; }
    const md = modal({
      title: `이미지 ${blobs.length}장을 어떻게 쓸까요?`,
      body: h('div', h('div.pick-grid.small', ...blobs.map(b => h('div.pick-cell', h('img', { src: URL.createObjectURL(b), alt: '' })))),
        h('div.help', '"대고 그리기"는 모두 참고 이미지로 넣어요 (촬영할 때마다 다음 장으로 넘어가요). "그림으로 올리기"는 각각 새 레이어로 올려요.')),
      actions: [
        { label: '취소', ghost: true, fn: () => md.close() },
        { label: '대고 그리기', fn: async () => { md.close(); for (const b of blobs) await this.ed.refs.addBlob(b); toast(`참고 이미지 ${blobs.length}장을 넣었어요`); } },
        { label: '그림으로 올리기', primary: true, fn: async () => { md.close(); for (const b of blobs) await this.ed.insertImage(b, '웹 이미지'); } },
      ],
    });
  }
  // 웹 창 위치를 여러 번 맞춘다 (창이 열리며 움직이는 동안 어긋나지 않게)
  placeSoon() {
    clearTimeout(this._pt);
    this._pt = setTimeout(() => this.placeNative(), 60);
  }
  settle() {
    [0, 120, 260, 450, 700, 1000].forEach(ms => setTimeout(() => this.placeNative(), ms));
  }
  setTools(collapsed) {
    settings.webCollapsed = collapsed; saveSettings();
    this.tools.hidden = collapsed;
    this.colB.replaceChildren(iconEl(collapsed ? 'down' : 'up', 's'));
    this.colB.title = collapsed ? '메뉴 펼치기' : '메뉴 접기';
    this.settle();
  }
  toggleWide() {
    this.el.classList.toggle('wide');
    this.refit();
    this.settle();
  }

  // ===================== 웹 창 =====================
  buildWeb() {
    this.webBuilt = true;
    const box = $('#dockWeb');
    const ib = (name, label, fn) => h('button.ib', { 'aria-label': label, title: label, onclick: fn }, iconEl(name));
    this.backB = ib('back', '뒤로', () => browserApi.back());
    this.fwdB = ib('forward', '앞으로', () => browserApi.forward());
    this.url = h('input.input.web-url', { placeholder: '검색어나 주소', spellcheck: 'false', autocapitalize: 'off', inputmode: 'url' });
    this.url.addEventListener('keydown', e => { if (e.key === 'Enter') { this.go(this.url.value); this.url.blur(); } });
    this.url.addEventListener('focus', () => this.url.select());
    this.prog = h('div.web-prog', h('i'));
    const chip = (label, fn) => h('button.web-chip', { onclick: fn }, label);
    const site = (label, url) => chip(label, () => this.go(url));
    this.wideB = h('button.ib', { 'aria-label': '창 넓히기', title: '창 넓히기·좁히기', onclick: () => this.toggleWide() }, iconEl('fit'));
    $('#dockClose').before(this.wideB);
    box.append(
      h('div.web-bar', this.backB, this.fwdB, ib('refresh', '새로고침', () => browserApi.reload()), this.url, this.colB = ib('up', '메뉴 접기', () => this.setTools(!settings.webCollapsed))),
      this.prog,
      this.tools = h('div.web-tools', h('div.web-sites',
        site('구글', 'https://www.google.com/?hl=ko'),
        site('이미지 검색', 'https://www.google.com/imghp?hl=ko'),
        site('유튜브', 'https://m.youtube.com/'),
        site('핀터레스트', 'https://www.pinterest.com/'),
        site('언스플래시', 'https://unsplash.com/'),
        site('픽사베이', 'https://pixabay.com/ko/')),
      h('div.web-actions',
        h('button.web-act', { onclick: () => this.ytThumb() }, iconEl('image', 's'), h('span', '영상 썸네일')),
        h('button.web-act', { onclick: () => { toast('지금 보이는 화면을 가져와요'); browserApi.capture(); } }, iconEl('image', 's'), h('span', '화면 캡처'))),
      h('div.web-actions',
        h('button.web-act', { onclick: () => { toast('이 페이지의 이미지를 모으는 중…'); browserApi.images(); } }, iconEl('images', 's'), h('span', '페이지 이미지 모아보기')),
        this.bmB = h('button.web-act', { onclick: e => this.bookmarks(e.currentTarget) }, iconEl('plus', 's'), h('span', '북마크')),
        h('button.web-act', { onclick: () => this.ed.insertVideo() }, iconEl('video', 's'), h('span', '영상 장면')),
        this.deskB = h('button.web-act', { onclick: () => this.toggleDesktop() }, iconEl('fit', 's'), h('span', 'PC 화면'))),
      h('div.web-tip', iconEl('image', 's'), h('span', (isNative ? '이미지를 길게 누르면' : '이미지를 오른쪽 클릭(또는 길게 누르기)하면') + ' 가져와서 "그림으로 올릴지, 대고 그릴지" 물어봐요.'))),
      this.hole = h('div.web-hole', hasBrowser ? null : h('div.help', { style: { padding: '16px' } }, '웹 창은 앱에서만 보여요.')));
    this.setTools(!!settings.webCollapsed);
    if ('ResizeObserver' in window) new ResizeObserver(() => this.placeSoon()).observe(this.hole);
    if (!hasBrowser) return;
    this.pendingUrl = 'https://www.google.com/?hl=ko';
  }
  rectFrac() {
    const r = this.hole.getBoundingClientRect();
    const W = document.documentElement.clientWidth, H = document.documentElement.clientHeight;
    return { x: r.left / W, y: r.top / H, w: r.width / W, h: r.height / H };
  }
  placeNative(first) {
    if (!this.isOpen || this.tab !== 'web' || !this.hole) return;
    browserApi.show(this.rectFrac(), first ? this.pendingUrl : '');
  }
  go(v) {
    v = (v || '').trim();
    if (!v) return;
    let u;
    if (/^https?:\/\//i.test(v)) u = v;
    else if (/^[^\s]+\.[a-z]{2,}([\/?#].*)?$/i.test(v)) u = 'https://' + v;
    else u = 'https://www.google.com/search?hl=ko&q=' + encodeURIComponent(v);
    browserApi.load(u);
  }
  onBrowser(url, title, back, fwd, prog) {
    this.canBack = back;
    if (!this.webBuilt) return;
    this.backB.disabled = !back; this.fwdB.disabled = !fwd;
    this.curUrl = url; this.curTitle = title;
    if (document.activeElement !== this.url) this.url.value = url;
    if (prog >= 0) { this.prog.classList.toggle('on', prog < 100); this.prog.firstChild.style.width = prog + '%'; }
  }
  ytThumb() {
    const u = this.curUrl || '';
    const m = u.match(/[?&]v=([\w-]{11})/) || u.match(/youtu\.be\/([\w-]{11})/) || u.match(/\/(?:shorts|embed|live)\/([\w-]{11})/);
    if (!m) { toast('유튜브 영상 화면에서 눌러 주세요 (영상 주소가 필요해요)'); return; }
    this.pendingThumb = m[1];
    browserApi.fetchImage(`https://i.ytimg.com/vi/${m[1]}/maxresdefault.jpg`);
  }
  async onImage(id, ok, err) {
    if (ok === null) { if (!this.waiter) toast('이미지를 가져오는 중…'); return; }
    if (this.waiter) {
      const w = this.waiter; this.waiter = null;
      if (!ok) { w.rej(new Error(err)); return; }
      try { const r = await fetch('/__cache/http/' + id); const b = await r.blob(); try { window.Native.dropCache('http/' + id); } catch (e) { /* 무시 */ } await createImageBitmap(b); w.res(b); } catch (e) { w.rej(e); }
      return;
    }
    if (!ok) {
      if (this.pendingThumb) { const v = this.pendingThumb; this.pendingThumb = null; browserApi.fetchImage(`https://i.ytimg.com/vi/${v}/hqdefault.jpg`); return; }
      toast('이미지를 가져오지 못했어요: ' + err, { ms: 3500 }); return;
    }
    this.pendingThumb = null;
    let blob;
    try {
      const r = await fetch('/__cache/http/' + id);
      blob = await r.blob();
      try { window.Native.dropCache('http/' + id); } catch (e) { /* 무시 */ }
      const bmp = await createImageBitmap(blob); bmp.close && bmp.close();
    } catch (e) { toast('이미지를 열 수 없어요'); return; }
    this.askUse(blob);
  }
  // 가져온 이미지를 어떻게 쓸지 묻기
  askUse(blob) {
    const url = URL.createObjectURL(blob);
    const md = modal({
      title: '이 이미지를 어떻게 쓸까요?',
      body: h('div', h('div.use-prev', h('img', { src: url, alt: '' })),
        h('div.help', '"그림으로 올리기"는 불투명한 그림으로 캔버스에 올려요. "대고 그리기"는 반투명 참고 이미지로 깔아 두고 따라 그려요.')),
      actions: [
        { label: '취소', ghost: true, fn: () => md.close() },
        { label: '대고 그리기', fn: async () => { md.close(); await this.ed.refs.addBlob(blob); toast('대고 그리기 이미지로 넣었어요'); } },
        { label: '그림으로 올리기', primary: true, fn: () => { md.close(); this.ed.insertImage(blob, '웹 이미지'); } },
      ],
      onClose: () => setTimeout(() => URL.revokeObjectURL(url), 1000),
    });
  }
}
