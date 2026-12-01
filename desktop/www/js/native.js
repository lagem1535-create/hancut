// 안드로이드 네이티브 브리지 (브라우저에서 테스트할 때는 대체 동작)
const N = window.Native;
export const isNative = !!(N && typeof N.info === 'function');

export function appInfo() {
  if (!isNative) return { version: 'web', sdk: 0 };
  try { return JSON.parse(N.info()); } catch (e) { return { version: '?', sdk: 0 }; }
}
export function pendingOpen() { try { return isNative && N.pendingOpen ? N.pendingOpen() : ''; } catch (e) { return ''; } }
export function penState() { try { return isNative && N.penState ? N.penState() : 0; } catch (e) { return 0; } }
export function vibrate(ms = 12) {
  try { if (isNative) N.vibrate(ms); else navigator.vibrate && navigator.vibrate(ms); } catch (e) { /* 무시 */ }
}
export function setFullscreen(on) { if (isNative) N.setFullscreen(!!on); }
export function exitApp() { if (isNative) N.exitApp(); }
export function openUrl(url) {
  if (isNative) N.openUrl(url); else window.open(url, '_blank');
}

function blobToB64(blob) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => { const s = fr.result; res(s.slice(s.indexOf(',') + 1)); };
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(blob);
  });
}

// 블롭을 앱 캐시에 파일로 기록 → 경로 반환
export async function writeTempFile(blob, name, onProgress) {
  const h = N.fileOpen(name);
  if (!h) throw new Error('파일을 만들 수 없어요');
  const CH = 3 * 256 * 1024;
  for (let i = 0; i < blob.size; i += CH) {
    const b64 = await blobToB64(blob.slice(i, i + CH));
    if (!N.fileWrite(h, b64)) throw new Error('파일 쓰기 실패');
    onProgress && onProgress(Math.min(1, (i + CH) / blob.size));
  }
  const path = N.fileClose(h);
  if (!path) throw new Error('파일 저장 실패');
  return path;
}

const tempPaths = new WeakMap();
async function ensurePath(blob, name) {
  let p = tempPaths.get(blob);
  if (!p) { p = await writeTempFile(blob, name); tempPaths.set(blob, p); }
  return p;
}

// 사용자가 직접 누른 경우에만 기기(갤러리/다운로드)에 저장
export async function saveToDevice(blob, name, mime) {
  if (!isNative) { downloadBlob(blob, name); return '다운로드했어요'; }
  const path = await ensurePath(blob, name);
  const r = N.saveToGallery(path, mime, name);
  if (!r.startsWith('ok')) throw new Error(r.replace(/^error:\s*/, ''));
  return r.slice(3) || '저장했어요';
}

export async function shareFile(blob, name, mime) {
  if (!isNative) {
    if (navigator.canShare && navigator.canShare({ files: [new File([blob], name, { type: mime })] })) {
      await navigator.share({ files: [new File([blob], name, { type: mime })] });
    } else downloadBlob(blob, name);
    return;
  }
  const path = await ensurePath(blob, name);
  const r = N.share(path, mime, name);
  if (r !== 'ok') throw new Error(r.replace(/^error:\s*/, ''));
}

export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// 네이티브 HTTP (브라우저 CORS 문제를 피하기 위한 예비 경로)
let seq = 0;
const waiting = new Map();
window.__nativeHttp = (id, status, err) => {
  const w = waiting.get(id);
  if (w) { waiting.delete(id); w({ status, err }); }
};
export async function nativeFetch(url, { method = 'POST', headers = {}, body = '' } = {}) {
  if (!isNative) throw new Error('native unavailable');
  const id = 'r' + Date.now() + '_' + (++seq);
  const done = new Promise(r => waiting.set(id, r));
  N.httpRequest(id, method, url, JSON.stringify(headers), body);
  const { status, err } = await done;
  if (status <= 0) throw new Error(err || '네트워크 오류');
  const res = await fetch('/__cache/http/' + id);
  const text = await res.text();
  try { N.dropCache('http/' + id); } catch (e) { /* 무시 */ }
  return { status, ok: status >= 200 && status < 300, text };
}

// ---------- 앱 업데이트 ----------
const upWait = new Map();
window.__nativeUpdate = (id, state, a, b, msg) => {
  const w = upWait.get(id);
  if (w) w(state, a, b, msg);
};
/** 업데이트 APK 받기. onProgress(받은바이트, 전체) */
export function downloadUpdate(url, sha256, onProgress) {
  return new Promise((resolve, reject) => {
    if (!isNative) { reject(new Error('앱에서만 쓸 수 있어요')); return; }
    const id = 'u' + Date.now();
    upWait.set(id, (state, a, b, msg) => {
      if (state === 'progress') { onProgress && onProgress(a, b); return; }
      upWait.delete(id);
      if (state === 'done') resolve(); else reject(new Error(msg || '다운로드 실패'));
    });
    N.downloadUpdate(id, url, sha256 || '');
  });
}
// ---------- 웹 창 · 음성 ----------
// 컴퓨터 앱(일렉트론)에서는 deskweb.js 가 같은 약속을 맡는다
const useDesk = !isNative && !!(window.hancutHost && window.hancutHost.fetchImage);
export const hasBrowser = isNative || useDesk;
const D = useDesk ? await import('./deskweb.js') : null;
export const browserApi = {
  show(r, url) { if (isNative) N.browserShow(r.x, r.y, r.w, r.h, url || ''); else if (D) D.show(r, url); },
  hide() { if (isNative) N.browserHide(); else if (D) D.hide(); },
  visible(on) { if (isNative) N.browserVisible(!!on); else if (D) D.visible(!!on); },
  load(u) { if (isNative) N.browserLoad(u); else if (D) D.load(u); },
  back() { if (isNative) N.browserBack(); else if (D) D.back(); },
  forward() { if (isNative) N.browserForward(); else if (D) D.forward(); },
  reload() { if (isNative) N.browserReload(); else if (D) D.reload(); },
  fetchImage(u) { if (isNative) N.browserFetchImage(u); else if (D) D.fetchImage(u); },
  images() { if (isNative) N.browserImages(); else if (D) D.images(); },
  desktop(on) { if (isNative) N.browserDesktop(!!on); else if (D) D.desktop(!!on); },
  capture() { if (isNative) N.browserCapture(); else if (D) D.capture(); },
};
export const voice = {
  start(lang = 'ko-KR') { if (isNative) N.startListening(lang); },
  stop() { if (isNative) N.stopListening(); },
  speak(t) { if (isNative) N.speak(t); },
  stopSpeak() { if (isNative) N.stopSpeak(); },
};
export function installUpdate() { return isNative ? N.installUpdate() : 'error: 앱에서만 쓸 수 있어요'; }
export function canInstallApps() { try { return isNative ? N.canInstall() : true; } catch (e) { return true; } }
export function dropUpdateFile() { try { if (isNative) N.dropCache('exports/update.apk'); } catch (e) { /* 무시 */ } }
