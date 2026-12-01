// 앱 업데이트: 공개 저장소의 version.json 을 확인하고, 새 버전이 있으면 받아서 설치 화면을 연다.
import { h, toast, modal } from './ui.js';
import { settings, saveSettings } from './settings.js';
import { appInfo, isNative, nativeFetch, downloadUpdate, installUpdate, canInstallApps, dropUpdateFile } from './native.js';

const SOURCE = 'https://raw.githubusercontent.com/lagem1535-create/hancut/main/version.json';

let busy = false;

/** 새 버전 정보를 가져온다. 없으면 null. 네트워크 문제는 예외로. */
export async function checkForUpdate() {
  const info = appInfo();
  const r = await nativeFetch(SOURCE + '?t=' + Date.now(), { method: 'GET' });
  if (!r.ok) throw new Error('서버 응답 ' + r.status);
  const v = JSON.parse(r.text);
  settings.lastUpdateCheck = Date.now();
  saveSettings();
  if (!v || !Number.isFinite(v.versionCode) || !v.apk) throw new Error('버전 정보가 올바르지 않아요');
  if (v.versionCode <= (info.versionCode || 0)) { dropUpdateFile(); return null; }
  return v;
}

function fmtMB(n) { return (n / 1048576).toFixed(1) + 'MB'; }

/** 업데이트 안내 창: 변경 내용 → 받기 → 설치 */
export function showUpdateDialog(v) {
  if (busy) return;
  const notes = [].concat(v.notes || []).map(t => h('li', t));
  const bar = h('div.upbar', h('i'));
  const status = h('div.help', v.size ? `내려받기 ${fmtMB(v.size)}` : '');
  let go, later, act = () => {};
  const body = h('div.upd',
    h('div.upd-ver', `${appInfo().version} → ${v.versionName}`),
    notes.length ? h('ul.upd-notes', ...notes) : null,
    bar, status);
  let m;
  const close = () => m && m.close();
  m = modal({ title: '새 버전이 나왔어요', body, closable: true, actions: [
    { label: '나중에', ghost: true, ref: b => { later = b; }, fn: () => { settings.skipVersion = v.versionCode; saveSettings(); close(); } },
    { label: '업데이트', primary: true, ref: b => { go = b; }, fn: () => act() },
  ] });

  const install = () => {
    const r = installUpdate();
    if (r === 'need_permission') {
      status.textContent = '설정 화면이 열렸어요. "이 출처 허용"을 켜고 돌아와서 다시 눌러 주세요.';
      go.textContent = '설치'; go.disabled = false;
    } else if (r.startsWith('error')) {
      status.textContent = r.replace(/^error:\s*/, ''); go.textContent = '다시 시도'; go.disabled = false;
      act = start;
    } else {
      status.textContent = '설치 화면에서 "업데이트"를 눌러 주세요. 작품은 그대로 유지돼요.';
      go.textContent = '다시 열기'; go.disabled = false;
    }
  };
  let downloaded = false;
  const start = async () => {
    if (downloaded) { install(); return; }
    busy = true; go.disabled = true; later.disabled = true; go.textContent = '받는 중…';
    try {
      await downloadUpdate(v.apk, v.sha256, (a, b) => {
        const total = b > 0 ? b : (v.size || 0);
        if (total) { bar.firstChild.style.width = Math.min(100, a / total * 100).toFixed(1) + '%'; status.textContent = `${fmtMB(a)} / ${fmtMB(total)}`; }
      });
      downloaded = true; bar.firstChild.style.width = '100%';
      busy = false; later.disabled = false;
      go.textContent = '설치'; go.disabled = false;
      install();
    } catch (e) {
      busy = false; later.disabled = false; go.disabled = false; go.textContent = '다시 시도';
      status.textContent = '실패: ' + e.message;
    }
  };
  act = start;
}

/** 설정 화면의 "업데이트 확인" 버튼용 */
export async function manualCheck(setLabel) {
  if (!isNative) { toast('앱에서만 쓸 수 있어요'); return; }
  setLabel && setLabel('확인 중…');
  try {
    const v = await checkForUpdate();
    if (!v) toast('최신 버전이에요');
    else showUpdateDialog(v);
  } catch (e) {
    toast('확인 실패: ' + e.message, { ms: 3500 });
  } finally { setLabel && setLabel('확인'); }
}

/** 앱을 켤 때 조용히 확인 (하루 한 번, 새 버전이 있을 때만 창을 띄움) */
export async function autoCheck() {
  if (!isNative || !settings.autoUpdate) return;
  if (Date.now() - (settings.lastUpdateCheck || 0) < 6 * 3600 * 1000) return;
  try {
    const v = await checkForUpdate();
    if (v && v.versionCode !== settings.skipVersion) showUpdateDialog(v);
  } catch (e) { /* 조용히 무시 */ }
}
