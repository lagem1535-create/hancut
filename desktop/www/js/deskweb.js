// 컴퓨터(윈도우) 앱의 웹 창: 안드로이드의 네이티브 웹 창과 같은 약속으로 동작한다.
// 일렉트론의 <webview>를 화면 위에 겹쳐 놓고, 결과는 window.__browser* 콜백으로 돌려준다.
const H = window.hancutHost;
const DESK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const MOB_UA = 'Mozilla/5.0 (Linux; Android 14; SM-X826N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

let wv = null, rect = null, ready = false, wantUrl = '';

function notify(prog = -1) {
  if (!wv || !window.__browser) return;
  try { window.__browser(wv.getURL(), wv.getTitle(), wv.canGoBack(), wv.canGoForward(), prog); } catch (e) { /* 아직 준비 전 */ }
}
function place() {
  if (!wv || !rect) return;
  Object.assign(wv.style, {
    position: 'fixed', zIndex: '40', border: '0', borderRadius: '10px', overflow: 'hidden', background: '#fff',
    left: Math.round(rect.x * innerWidth) + 'px', top: Math.round(rect.y * innerHeight) + 'px',
    width: Math.round(rect.w * innerWidth) + 'px', height: Math.round(rect.h * innerHeight) + 'px',
  });
}
function create(url) {
  wv = document.createElement('webview');
  wv.setAttribute('partition', 'persist:hancut');
  wv.setAttribute('useragent', MOB_UA);
  wv.setAttribute('src', url || 'https://www.google.com/');
  wv.addEventListener('dom-ready', () => { ready = true; notify(); });
  wv.addEventListener('did-start-loading', () => notify(30));
  wv.addEventListener('did-stop-loading', () => notify(100));
  wv.addEventListener('did-navigate', () => notify());
  wv.addEventListener('did-navigate-in-page', () => notify());
  wv.addEventListener('page-title-updated', () => notify());
  // 이미지를 오른쪽 클릭(또는 길게 누르기)하면 가져온다
  wv.addEventListener('context-menu', e => {
    const p = e.params || {};
    if (p.mediaType === 'image' && p.srcURL) fetchImage(p.srcURL);
  });
  document.body.appendChild(wv);
}

export function show(r, url) {
  rect = r;
  if (!wv) create(url); else if (url && url !== wantUrl) { try { wv.loadURL(url); } catch (e) { wv.setAttribute('src', url); } }
  wantUrl = url || wantUrl;
  wv.style.display = 'flex';
  place();
}
export function hide() { if (wv) wv.style.display = 'none'; }
export function visible(on) { if (wv) wv.style.visibility = on ? 'visible' : 'hidden'; }
export function load(u) { if (!wv) return; try { wv.loadURL(u); } catch (e) { wv.setAttribute('src', u); } }
export function back() { try { if (wv && wv.canGoBack()) wv.goBack(); } catch (e) { /* 무시 */ } }
export function forward() { try { if (wv && wv.canGoForward()) wv.goForward(); } catch (e) { /* 무시 */ } }
export function reload() { try { wv && wv.reload(); } catch (e) { /* 무시 */ } }
export function desktop(on) { if (!wv) return; try { wv.setUserAgent(on ? DESK_UA : MOB_UA); wv.reload(); } catch (e) { /* 무시 */ } }

export async function fetchImage(url) {
  const done = (id, ok, err, mime) => window.__browserImage && window.__browserImage(id, ok, err, mime);
  done('', null, '', '');
  try {
    const r = await H.fetchImage(url);
    if (r && r.id) done(r.id, true, '', r.mime || '');
    else done('', false, (r && r.error) || '가져오지 못했어요', '');
  } catch (e) { done('', false, e.message || String(e), ''); }
}
export async function capture() {
  const done = (id, ok, err, mime) => window.__browserImage && window.__browserImage(id, ok, err, mime);
  try {
    if (!wv || !ready) throw new Error('웹 창이 열려 있지 않아요');
    const img = await wv.capturePage();
    const buf = await (await fetch(img.toDataURL())).arrayBuffer();
    const id = await H.putImage(buf, 'image/png');
    done(id, true, '', 'image/png');
  } catch (e) { done('', false, e.message || String(e), ''); }
}
export async function images() {
  const code = "(function(){var o=[],seen={};function add(u,w,h){if(!u||seen[u])return;if(!/^(https?:|data:image)/.test(u))return;seen[u]=1;o.push({u:u,w:w||0,h:h||0});}"
    + "var m=document.querySelector('meta[property=\"og:image\"]');if(m)add(m.content,0,0);"
    + "var im=document.images;for(var i=0;i<im.length;i++){var e=im[i];var w=e.naturalWidth,h=e.naturalHeight;if(w>=100&&h>=100)add(e.currentSrc||e.src,w,h);}"
    + "var els=document.querySelectorAll('[style*=background]');for(var j=0;j<els.length&&j<200;j++){var b=getComputedStyle(els[j]).backgroundImage;var r=/url\\([\"']?([^\"')]+)/.exec(b);if(r)add(r[1],0,0);}"
    + "o.sort(function(a,b){return b.w*b.h-a.w*a.h});return JSON.stringify(o.slice(0,80));})()";
  let v = '[]';
  try { if (wv && ready) v = await wv.executeJavaScript(code); } catch (e) { v = '[]'; }
  window.__browserImages && window.__browserImages(v);
}
window.addEventListener('resize', place);
