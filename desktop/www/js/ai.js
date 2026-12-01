import { h, modal, toast, pickFiles, toggleRow, iconEl } from './ui.js';
import { settings, saveSettings, MODELS, currentModel } from './settings.js';
import { db, uid } from './db.js';
import { isNative, nativeFetch, openUrl } from './native.js';

const ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
export function aspectFor(w, hh) {
  const r = w / hh;
  let best = '1:1', bd = 1e9;
  for (const a of ASPECTS) { const [x, y] = a.split(':').map(Number); const d = Math.abs(Math.log(r / (x / y))); if (d < bd) { bd = d; best = a; } }
  return best;
}

const KEEP = 'You are editing one frame of a hand-drawn stop-motion animation. Keep exactly the same canvas framing, composition, character pose, positions and proportions so the frame still lines up with its neighbouring frames. Return only the edited image. Instruction: ';
const FREE = 'Edit this drawing. Return only the edited image. Instruction: ';
const BETWEEN = 'Image A and image B are two consecutive frames of a hand-drawn stop-motion animation. Draw the single in-between frame exactly halfway between A and B. Use the same drawing style, line weight, colours, canvas framing and background. Move every part halfway between where it is in A and where it is in B. Return only that one frame as a full image.';
const REF = 'Create a clear reference image that will be traced over by hand to make an animation. Plain light background, strong readable silhouette, even lighting, no text. Subject: ';

const CHIPS = [
  { label: '선 깔끔하게', text: '거친 스케치 선을 매끈하고 깔끔한 잉크 선으로 정리해줘. 흰 배경 유지, 색은 넣지 마.' },
  { label: '채색', text: '선은 그대로 두고 깔끔한 단색(셀 채색)으로 색칠해줘.' },
  { label: '명암 추가', text: '그림체를 유지하면서 부드러운 그림자와 하이라이트를 넣어줘.' },
  { label: '배경 그리기', text: '그려진 캐릭터는 그대로 두고 어울리는 간단한 배경을 뒤에 그려줘.' },
  { label: '수채화풍', text: '부드러운 수채화 일러스트 느낌으로 바꿔줘.' },
  { label: '만화풍', text: '굵은 펜선의 만화 일러스트 느낌으로 바꿔줘.' },
  { label: '연필 스케치', text: '흰 종이에 그린 연필 스케치 느낌으로 바꿔줘.' },
  { label: '점토 인형', text: '클레이 애니메이션(점토 인형) 장면처럼 바꿔줘.' },
];

export function canvasToB64(c, mime = 'image/png', q) {
  const s = c.toDataURL(mime, q);
  return s.slice(s.indexOf(',') + 1);
}
export function fitCanvas(src, maxSide, bg) {
  const k = Math.min(1, maxSide / Math.max(src.width, src.height));
  const c = document.createElement('canvas'); c.width = Math.round(src.width * k); c.height = Math.round(src.height * k);
  const x = c.getContext('2d');
  if (bg) { x.fillStyle = bg; x.fillRect(0, 0, c.width, c.height); }
  x.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
export async function blobToCanvas(b) {
  const bmp = await createImageBitmap(b);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close && bmp.close();
  return c;
}

// ---------- API 호출 ----------
export async function post(url, key, body, signal) {
  const headers = { 'Content-Type': 'application/json', 'x-goog-api-key': key };
  const payload = JSON.stringify(body);
  // 앱에서는 네이티브 경로로 보내 CORS 문제를 피함
  if (isNative) {
    if (signal && signal.aborted) throw new DOMException('aborted', 'AbortError');
    const pr = nativeFetch(url, { method: 'POST', headers, body: payload });
    if (!signal) return pr;
    return Promise.race([pr, new Promise((_, rej) => signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))))]);
  }
  try {
    const r = await fetch(url, { method: 'POST', headers, body: payload, signal });
    return { status: r.status, ok: r.ok, text: await r.text() };
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    if (isNative) return nativeFetch(url, { method: 'POST', headers, body: payload });
    throw new Error('네트워크에 연결할 수 없어요');
  }
}

export function friendly(status, text) {
  let msg = '';
  try { msg = JSON.parse(text).error.message || ''; } catch (e) { msg = (text || '').slice(0, 300); }
  if (status === 400 && /api key/i.test(msg)) return 'API 키가 올바르지 않아요. 설정에서 키를 확인해 주세요.';
  if (status === 401 || status === 403) return 'API 키 권한이 없어요. 키가 맞는지, Gemini API가 켜져 있는지 확인해 주세요.\n' + msg;
  if (status === 404) return `모델(${currentModel()})을 찾을 수 없어요. 설정에서 다른 모델을 골라 보세요.\n` + msg;
  if (status === 429) return '사용량 한도를 넘었어요. 잠시 뒤 다시 시도하거나 요금제를 확인해 주세요.\n' + msg;
  if (status >= 500) return '구글 서버가 응답하지 않아요. 잠시 뒤 다시 시도해 주세요.\n' + msg;
  return `요청 실패 (${status})\n` + msg;
}

export async function callGemini({ prompt, images = [], aspect, signal }) {
  const key = (settings.apiKey || '').trim();
  const model = currentModel();
  if (!key) throw new Error('API 키가 없어요');
  if (!model) throw new Error('모델을 골라 주세요');
  const parts = [{ text: prompt }, ...images.map(i => ({ inline_data: { mime_type: i.mime, data: i.b64 } }))];
  const contents = [{ role: 'user', parts }];
  const base = 'https://generativelanguage.googleapis.com';
  const m = encodeURIComponent(model);
  const tries = [
    { url: `${base}/v1beta/models/${m}:generateContent`, body: { contents, generationConfig: { responseModalities: ['TEXT', 'IMAGE'], ...(aspect ? { imageConfig: { aspectRatio: aspect } } : {}) } } },
    { url: `${base}/v1/models/${m}:generateContent`, body: { contents, generationConfig: { responseModalities: ['TEXT', 'IMAGE'], ...(aspect ? { responseFormat: { image: { aspectRatio: aspect } } } : {}) } } },
    { url: `${base}/v1beta/models/${m}:generateContent`, body: { contents, generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } } },
  ];
  let res;
  for (let i = 0; i < tries.length; i++) {
    res = await post(tries[i].url, key, tries[i].body, signal);
    if (res.ok) break;
    const schemaErr = res.status === 400 && /imageConfig|responseFormat|aspect|Unknown name|Invalid JSON|unknown field|not supported/i.test(res.text) && !/api key/i.test(res.text);
    if (!schemaErr && res.status !== 404) break;
    if (res.status === 404 && i >= 1) break;
  }
  if (!res.ok) throw new Error(friendly(res.status, res.text));
  let data;
  try { data = JSON.parse(res.text); } catch (e) { throw new Error('응답을 읽을 수 없어요'); }
  const cand = (data.candidates || [])[0];
  if (!cand) {
    const br = data.promptFeedback && data.promptFeedback.blockReason;
    throw new Error(br ? `요청이 차단됐어요 (${br}). 다른 표현으로 시도해 보세요.` : '결과가 비어 있어요');
  }
  const ps = (cand.content && cand.content.parts) || [];
  let img = null, txt = '';
  for (const p of ps) {
    if (p.thought) continue;
    const d = p.inlineData || p.inline_data;
    if (d && /^image\//.test(d.mimeType || d.mime_type || '')) img = { b64: d.data, mime: d.mimeType || d.mime_type };
    else if (p.text) txt += p.text;
  }
  if (!img) {
    const fr = cand.finishReason || '';
    if (/SAFETY|PROHIBITED|BLOCK/i.test(fr)) throw new Error('안전 정책 때문에 이미지를 만들지 못했어요. 다른 표현으로 시도해 보세요.');
    throw new Error('이미지가 오지 않았어요.' + (txt ? '\n모델 답변: ' + txt.slice(0, 400) : ''));
  }
  const bin = atob(img.b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return { blob: new Blob([arr], { type: img.mime }), text: txt };
}

// ---------- 키 설정 ----------
export function keySetup(onDone) {
  const key = h('input.input', { type: 'password', value: settings.apiKey || '', placeholder: 'AIza...', autocomplete: 'off', spellcheck: 'false' });
  const show = h('button.btn.sm.ghost', { onclick: () => { key.type = key.type === 'password' ? 'text' : 'password'; show.textContent = key.type === 'password' ? '보기' : '숨기기'; } }, '보기');
  const sel = h('select.select');
  for (const m of MODELS) sel.append(h('option', { value: m.id, selected: settings.model === m.id }, m.name + (m.note ? ' — ' + m.note : '')));
  const custom = h('input.input', { value: settings.customModel || '', placeholder: '예: gemini-3.1-flash-image', hidden: settings.model !== 'custom', style: { marginTop: '8px' } });
  sel.onchange = () => { custom.hidden = sel.value !== 'custom'; };
  const status = h('div.help');
  const md = modal({
    title: '제미나이 API 연결',
    body: h('div',
      h('div.field', h('label', 'API 키'), h('div', { style: { display: 'flex', gap: '8px' } }, key, show),
        h('div.help', 'Google AI Studio에서 무료로 발급받을 수 있어요. 키는 이 기기 안에만 저장돼요. 사용료가 생기면 본인 Google 계정에 청구돼요. ',
          h('a', { href: '#', onclick: e => { e.preventDefault(); openUrl('https://aistudio.google.com/apikey'); } }, '키 발급 페이지 열기'))),
      h('div.field', h('label', '이미지 모델'), sel, custom),
      status),
    actions: [
      { label: '연결 확인', ghost: true, fn: async () => {
        status.textContent = '확인 중…'; status.className = 'help';
        try {
          const res = await testKey(key.value.trim());
          status.textContent = res; status.className = 'help';
        } catch (e) { status.textContent = e.message; status.className = 'err'; }
      } },
      { label: '저장', primary: true, fn: () => {
        settings.apiKey = key.value.trim(); settings.model = sel.value; settings.customModel = custom.value.trim(); saveSettings();
        md.close(); onDone && onDone();
      } },
    ],
  });
}
async function testKey(key) {
  if (!key) throw new Error('키를 입력하세요');
  const url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200';
  let st, text;
  if (isNative) { const r = await nativeFetch(url, { method: 'GET', headers: { 'x-goog-api-key': key } }); st = r.status; text = r.text; }
  else {
    try { const r = await fetch(url, { headers: { 'x-goog-api-key': key } }); st = r.status; text = await r.text(); }
    catch (e) { throw new Error('네트워크에 연결할 수 없어요'); }
  }
  if (st !== 200) throw new Error(friendly(st, text));
  const names = (JSON.parse(text).models || []).map(m => m.name.replace('models/', ''));
  const imgs = names.filter(n => /image/.test(n));
  return '연결됐어요. ' + (imgs.length ? '쓸 수 있는 이미지 모델: ' + imgs.slice(0, 6).join(', ') : '이미지 모델 목록은 확인하지 못했지만 키는 정상이에요.');
}

// 흰 배경을 투명하게
export function knockoutWhite(c) {
  const x = c.getContext('2d', { willReadFrequently: true });
  const d = x.getImageData(0, 0, c.width, c.height);
  const p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const m = Math.min(p[i], p[i + 1], p[i + 2]);
    const a = Math.max(0, Math.min(1, (248 - m) / 38));
    if (a <= 0) { p[i + 3] = 0; continue; }
    if (a < 1) { for (let k = 0; k < 3; k++) p[i + k] = Math.max(0, Math.min(255, (p[i + k] - 255 * (1 - a)) / a)); }
    p[i + 3] = Math.round(a * p[i + 3]);
  }
  x.putImageData(d, 0, 0);
  return c;
}

// 결과를 캔버스 크기에 맞춰 넣기
export function fitToCanvas(src, W, H) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  const k = Math.min(W / src.width, H / src.height);
  const w = src.width * k, hh = src.height * k;
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, (W - w) / 2, (H - hh) / 2, w, hh);
  return c;
}

// ---------- AI 편집 창 ----------
export function openAI(ed, opts = {}) {
  if (!settings.apiKey) { keySetup(() => openAI(ed, opts)); return; }
  const src = opts.source || 'canvas';
  const p = ed.project, W = ed.W, H = ed.H;
  const tl = ed.timeline;
  const bgFill = p.bg === 'transparent' ? '#ffffff' : p.bg;
  let inputs = []; // 미리보기 + 전송용 캔버스
  const extras = []; // 추가 참고 이미지 {canvas}
  let result = null, busy = false, ctrl = null;
  let keep = src !== 'reference';
  let knock = p.bg === 'transparent' || p.bg === '#ffffff';

  const title = { canvas: 'AI 편집 · 지금 그림', between: 'AI 사이 프레임 만들기', reference: 'AI로 참고 이미지 만들기', frame: 'AI 편집 · 프레임' }[src];
  const left = h('div.ai-img', h('div.ph', '불러오는 중…'));
  const right = h('div.ai-img', h('div.ph', '여기에 결과가 나와요'));
  const prompt = h('textarea.textarea', { placeholder: src === 'reference' ? '예: 옆으로 걷는 고양이, 전신, 측면' : src === 'between' ? '(선택) 추가로 원하는 점. 예: 팔 움직임을 더 크게' : '어떻게 바꿀지 적어 주세요. 예: 선을 깔끔하게 정리하고 하늘색으로 칠해줘' });
  const chips = h('div.chips');
  if (src === 'canvas' || src === 'frame') for (const c of CHIPS) chips.append(h('button.chip', { onclick: () => { prompt.value = prompt.value ? prompt.value.trim() + ' ' + c.text : c.text; } }, c.label));
  const extraRow = h('div.ai-extra');
  const renderExtras = () => {
    extraRow.innerHTML = '';
    extraRow.append(h('span', { style: { fontSize: '12px', color: 'var(--text-2)', marginRight: '4px' } }, '참고 이미지'));
    extras.forEach((e, i) => {
      const th = h('div.rp-th', h('img', { src: e.canvas.toDataURL('image/jpeg', 0.6) }), h('button', { onclick: () => { extras.splice(i, 1); renderExtras(); } }, '×'));
      extraRow.append(th);
    });
    if (extras.length < 3) extraRow.append(h('button.btn.sm.ghost', { onclick: async () => { const fs = await pickFiles({ accept: 'image/*', multiple: true }); for (const f of fs.slice(0, 3 - extras.length)) { try { extras.push({ canvas: fitCanvas(await blobToCanvas(f), 1280, '#fff') }); } catch (e) { /* 무시 */ } } renderExtras(); } }, iconEl('plus', 's'), '추가'));
  };
  renderExtras();
  const err = h('div.err', { hidden: true });
  const keepRow = toggleRow('구도·위치 그대로 유지', '애니메이션 프레임이 어긋나지 않게', keep, v => keep = v);
  const knockRow = toggleRow('흰 배경 투명하게', '레이어로 넣을 때 아래 그림이 보이게', knock, v => knock = v);
  const modelNote = h('span.help', { style: { margin: 0 } }, currentModel());
  const setKey = h('a', { href: '#', onclick: e => { e.preventDefault(); keySetup(() => { modelNote.textContent = currentModel(); }); } }, '키·모델 설정');
  const body = h('div',
    h('div.ai-grid', left, right),
    h('div.field', { style: { marginTop: '14px' } }, prompt),
    chips.childNodes.length ? h('div.field', chips) : null,
    src !== 'between' ? h('div.field', extraRow) : null,
    src === 'canvas' || src === 'frame' ? keepRow : null,
    src !== 'between' && src !== 'reference' ? knockRow : null,
    err,
    h('div.help', { style: { display: 'flex', gap: '10px', alignItems: 'center' } }, '모델 ', modelNote, ' · ', setKey));
  const md = modal({ title, body, cls: 'xwide', onClose: () => { if (ctrl) ctrl.abort(); } });

  const showImg = (box, canvasOrUrl, cap) => {
    box.innerHTML = '';
    const img = h('img', { src: typeof canvasOrUrl === 'string' ? canvasOrUrl : canvasOrUrl.toDataURL('image/jpeg', 0.85) });
    box.append(img);
    if (cap) box.append(h('span.cap', cap));
  };

  // 입력 준비
  (async () => {
    try {
      if (src === 'canvas') {
        const flat = ed.layers.flatten();
        inputs = [fitCanvas(flat, 1536, bgFill)];
        showImg(left, inputs[0], '지금 그림');
      } else if (src === 'between') {
        const a = tl.frames[opts.index], b = tl.frames[opts.index + 1];
        const ca = fitCanvas(await blobToCanvas(await db.getBlob(a.flatId)), 1280, bgFill);
        const cb = fitCanvas(await blobToCanvas(await db.getBlob(b.flatId)), 1280, bgFill);
        inputs = [ca, cb];
        const both = document.createElement('canvas'); both.width = ca.width * 2 + 16; both.height = ca.height;
        const x = both.getContext('2d'); x.fillStyle = '#ddd'; x.fillRect(0, 0, both.width, both.height);
        x.drawImage(ca, 0, 0); x.drawImage(cb, ca.width + 16, 0);
        showImg(left, both, `${opts.index + 1}번 → ${opts.index + 2}번`);
      } else if (src === 'frame') {
        const f = tl.frames[opts.index];
        inputs = [fitCanvas(await blobToCanvas(await db.getBlob(f.flatId)), 1536, bgFill)];
        showImg(left, inputs[0], `${opts.index + 1}번 프레임`);
      } else {
        left.innerHTML = ''; left.append(h('div.ph', '글로 설명하면 따라 그릴 참고 이미지를 만들어요'));
      }
    } catch (e) { err.hidden = false; err.textContent = '이미지를 준비하지 못했어요: ' + e.message; }
  })();

  async function run() {
    if (busy) return;
    const text = prompt.value.trim();
    if (!text && src !== 'between') { prompt.focus(); toast('어떻게 할지 적어 주세요'); return; }
    busy = true; err.hidden = true;
    right.innerHTML = ''; right.append(h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' } }, h('div.spinner'), h('div.ph', '만드는 중… 10~40초 걸려요')));
    setActs();
    ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 180000);
    try {
      let full;
      if (src === 'between') full = BETWEEN + (text ? ' Extra notes from the artist: ' + text : '');
      else if (src === 'reference') full = REF + text;
      else full = (keep ? KEEP : FREE) + text;
      if (extras.length && src !== 'between') full += ` (The ${inputs.length ? 'last ' + extras.length : extras.length} image(s) are extra references for style or character.)`;
      const images = [...inputs, ...extras.map(e => e.canvas)].map((c, i) => ({ mime: i < inputs.length ? 'image/png' : 'image/jpeg', b64: i < inputs.length ? canvasToB64(c, 'image/png') : canvasToB64(c, 'image/jpeg', 0.9) }));
      const r = await callGemini({ prompt: full, images, aspect: aspectFor(W, H), signal: ctrl.signal });
      result = { blob: r.blob, canvas: await blobToCanvas(r.blob) };
      showImg(right, URL.createObjectURL(r.blob), '결과');
    } catch (e) {
      right.innerHTML = ''; right.append(h('div.ph', '결과 없음'));
      err.hidden = false;
      err.textContent = e.name === 'AbortError' ? '시간이 너무 오래 걸려 멈췄어요.' : e.message;
    } finally {
      clearTimeout(timer);
      busy = false; ctrl = null;
      setActs();
    }
  }

  async function apply(kind) {
    if (!result) return;
    const fitted = fitToCanvas(result.canvas, W, H);
    try {
      if (kind === 'layer' || kind === 'replace') {
        if (knock) knockoutWhite(fitted);
        if (kind === 'layer') {
          const before = ed.layers.snapshot();
          const l = ed.layers.create({ name: 'AI' });
          l.ctx.drawImage(fitted, 0, 0);
          ed.layers.add(l, ed.layers.index + 1);
          ed.history.pushStruct(before, ed.layers.snapshot());
        } else {
          const l = ed.layers.active;
          const b = l.ctx.getImageData(0, 0, W, H);
          l.ctx.clearRect(0, 0, W, H); l.ctx.drawImage(fitted, 0, 0); l.touch();
          ed.history.pushPx(l, { x: 0, y: 0 }, b);
        }
        ed.changed(true);
        toast('캔버스에 넣었어요 · 실행 취소로 되돌릴 수 있어요');
      } else if (kind === 'frame') {
        await tl.addFrameFromCanvas(fitted, tl.insertAt);
        toast('새 프레임으로 추가했어요');
      } else if (kind === 'between') {
        await tl.addFrameFromCanvas(fitted, opts.index + 1);
        toast(`${opts.index + 1}번과 ${opts.index + 2}번 사이에 넣었어요`);
      } else if (kind === 'ref') {
        await ed.refs.addBlob(result.blob);
        toast('대고 그리기 참고 이미지로 넣었어요');
      }
      md.close();
    } catch (e) { toast('적용 실패: ' + e.message); }
  }

  function setActs() {
    if (busy) { md.setActions([{ label: '멈추기', fn: () => ctrl && ctrl.abort() }]); return; }
    const acts = [{ label: '닫기', fn: () => md.close() }, 'spacer'];
    if (!result) acts.push({ label: '만들기', primary: true, icon: 'wand', fn: run });
    else {
      acts.push({ label: '다시 만들기', ghost: true, fn: run });
      if (src === 'between') acts.push({ label: '참고 이미지로', fn: () => apply('ref') }, { label: '사이에 넣기', primary: true, fn: () => apply('between') });
      else if (src === 'reference') acts.push({ label: '새 레이어로', fn: () => apply('layer') }, { label: '참고 이미지로 쓰기', primary: true, fn: () => apply('ref') });
      else acts.push({ label: '참고 이미지로', fn: () => apply('ref') }, { label: '새 프레임으로', fn: () => apply('frame') }, { label: '현재 레이어 바꾸기', fn: () => apply('replace') }, { label: '새 레이어로', primary: true, fn: () => apply('layer') });
    }
    md.setActions(acts);
  }
  setActs();
  setTimeout(() => { if (src !== 'between') prompt.focus(); }, 80);
}

// ---------- 모든 프레임 AI 편집 (원본은 그대로, 새 작품으로) ----------
export function openAIBatch(ed) {
  if (!settings.apiKey) { keySetup(() => openAIBatch(ed)); return; }
  const tl = ed.timeline, p = ed.project, W = ed.W, H = ed.H;
  const frames = tl.frames.slice();
  if (!frames.length) { toast('먼저 프레임을 촬영하세요'); return; }
  const bgFill = p.bg === 'transparent' ? '#ffffff' : p.bg;
  let keepStyle = true;
  const prompt = h('textarea.textarea', { placeholder: '모든 프레임에 똑같이 할 일. 예: 선을 깔끔하게 정리하고 파스텔 색으로 칠해줘' });
  const chips = h('div.chips');
  for (const c of CHIPS) chips.append(h('button.chip', { onclick: () => { prompt.value = prompt.value ? prompt.value.trim() + ' ' + c.text : c.text; } }, c.label));
  const styleRow = toggleRow('첫 장 결과에 맞추기', '프레임마다 그림체·색이 달라지지 않게 첫 결과를 함께 보내요', keepStyle, v => keepStyle = v);
  const setup = h('div',
    h('div.field', prompt), h('div.field', chips), styleRow,
    h('div.help', `프레임 ${frames.length}장을 하나씩 보내요 (요청 ${frames.length}번, 장당 10~40초). 원래 작품은 그대로 두고 '${p.name} (AI)'라는 새 작품에 결과를 모아요. 사용료는 본인 Google 계정에 청구돼요.`));
  const md = modal({ title: 'AI로 모든 프레임 바꾸기', body: setup, cls: 'wide', onClose: () => { stopped = true; if (ctrl) ctrl.abort(); } });
  let stopped = false, ctrl = null;
  md.setActions([{ label: '취소', fn: () => md.close() }, { label: `${frames.length}장 시작`, primary: true, icon: 'wand', fn: () => run() }]);

  async function copyBlob(id) { const b = await db.getBlob(id); return b ? db.putBlob(b) : null; }

  async function run() {
    const text = prompt.value.trim();
    if (!text) { prompt.focus(); toast('어떻게 바꿀지 적어 주세요'); return; }
    const { createProject, saveProject } = await import('./store.js');
    const { Layer } = await import('./layers.js');
    const np = await createProject({ name: `${p.name} (AI)`, w: p.w, h: p.h, bg: p.bg, fps: p.fps });
    if (p.music) { np.music = { ...p.music, blobId: await copyBlob(p.music.blobId) }; }
    await saveProject(np);
    const prog = h('div.progress', h('div'));
    const status = h('div.help', '시작하는 중…');
    const view = h('div.ai-img', { style: { marginTop: '12px', aspectRatio: `${W}/${H}`, maxHeight: '40vh' } }, h('div.ph', '첫 결과를 기다리는 중'));
    const errBox = h('div.err', { hidden: true });
    md.body.innerHTML = '';
    md.body.append(prog, status, view, errBox);
    md.setActions([{ label: '멈추기', fn: () => { stopped = true; if (ctrl) ctrl.abort(); } }]);
    let styleRef = null, ok = 0, failed = 0, fatal = null;
    for (let i = 0; i < frames.length && !stopped; i++) {
      const f = frames[i];
      status.textContent = `${i + 1} / ${frames.length}장 만드는 중 · 완료 ${ok} · 실패 ${failed}`;
      let resultCanvas = null;
      try {
        const src = fitCanvas(await blobToCanvas(await db.getBlob(f.flatId)), 1536, bgFill);
        const images = [{ mime: 'image/png', b64: canvasToB64(src, 'image/png') }];
        let full = KEEP + text;
        if (keepStyle && styleRef) {
          images.push({ mime: 'image/jpeg', b64: canvasToB64(styleRef, 'image/jpeg', 0.9) });
          full += ' The second image is the already finished first frame of this same animation: match its drawing style, colours, line weight and background exactly.';
        }
        for (let attempt = 0; attempt < 2 && !resultCanvas && !stopped; attempt++) {
          ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 180000);
          try {
            const r = await callGemini({ prompt: full, images, aspect: aspectFor(W, H), signal: ctrl.signal });
            resultCanvas = fitToCanvas(await blobToCanvas(r.blob), W, H);
          } catch (e) {
            if (/API 키|권한|모델\(|사용량 한도/.test(e.message)) { fatal = e.message; stopped = true; }
            else if (attempt === 1 || stopped) { errBox.hidden = false; errBox.textContent = `${i + 1}번: ${e.name === 'AbortError' ? '시간 초과' : e.message}`; }
          } finally { clearTimeout(timer); ctrl = null; }
        }
      } catch (e) { errBox.hidden = false; errBox.textContent = `${i + 1}번: ${e.message}`; }
      if (stopped && !resultCanvas) break;
      let nf;
      if (resultCanvas) {
        const l = new Layer(W, H, { name: '레이어 1' });
        l.ctx.drawImage(resultCanvas, 0, 0);
        const enc = await tl.encode([l]);
        nf = { id: uid(), projectId: np.id, hold: f.hold || 1, layers: enc.layers, flatId: enc.flatId, thumbId: enc.thumbId, createdAt: Date.now() };
        if (!styleRef) styleRef = fitCanvas(resultCanvas, 1024, bgFill);
        view.innerHTML = ''; view.append(h('img', { src: resultCanvas.toDataURL('image/jpeg', 0.8) }), h('span.cap', `${i + 1}번 결과`));
        ok++;
      } else {
        // 실패한 장은 원본을 그대로 넣어 순서를 유지
        nf = { ...structuredClone(f), id: uid(), projectId: np.id, createdAt: Date.now() };
        nf.flatId = await copyBlob(f.flatId); nf.thumbId = await copyBlob(f.thumbId);
        for (const l of nf.layers || []) l.blobId = await copyBlob(l.blobId);
        failed++;
      }
      await db.put('frames', nf);
      np.frameIds.push(nf.id);
      await saveProject(np);
      prog.firstChild.style.width = Math.round((i + 1) / frames.length * 100) + '%';
    }
    status.textContent = fatal ? '중단됐어요' : stopped ? `멈췄어요 · 완료 ${ok}장` : `끝났어요 · 완료 ${ok}장${failed ? ` · 실패 ${failed}장 (원본으로 채움)` : ''}`;
    if (fatal) { errBox.hidden = false; errBox.textContent = fatal; }
    const hasAny = np.frameIds.length > 0;
    md.setActions([
      { label: '닫기', fn: () => md.close() }, 'spacer',
      hasAny ? { label: '새 작품 열기', primary: true, fn: async () => { md.close(); await ed.app.goHome(); ed.app.openProject(np.id); } } : null,
    ].filter(Boolean));
    if (!hasAny) { const { deleteProject } = await import('./store.js'); await deleteProject(np.id); }
  }
}
