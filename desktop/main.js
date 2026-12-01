const { app, BrowserWindow, protocol, net, shell, Menu, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

const CH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const imgs = new Map(); // 웹에서 가져온 이미지(메모리)
function stash(buf, mime) {
  const id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  imgs.set(id, { buf, mime });
  while (imgs.size > 40) imgs.delete(imgs.keys().next().value);
  return id;
}
ipcMain.handle('fetch-image', async (_e, url) => {
  try {
    if (/^data:/i.test(url)) {
      const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url);
      if (!m) return { error: '이미지 주소를 읽지 못했어요' };
      const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]));
      return { id: stash(buf, m[1] || 'image/png'), mime: m[1] || 'image/png' };
    }
    if (!/^https?:/i.test(url)) return { error: '지원하지 않는 주소예요' };
    const ref = new URL(url).origin + '/';
    const r = await net.fetch(url, { headers: { 'User-Agent': CH_UA, Referer: ref, Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' } });
    if (!r.ok) return { error: '서버가 ' + r.status + '을 돌려줬어요' };
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 40 * 1024 * 1024) return { error: '이미지가 너무 커요' };
    const mime = (r.headers.get('content-type') || 'image/jpeg').split(';')[0];
    return { id: stash(buf, mime), mime };
  } catch (e) { return { error: String(e.message || e) }; }
});
ipcMain.handle('put-image', (_e, buf, mime) => stash(Buffer.from(buf), mime || 'image/png'));
app.on('web-contents-created', (_e, wc) => {
  if (wc.getType() === 'webview') wc.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) wc.loadURL(url); return { action: 'deny' }; });
});

let win = null, ready = false;
const pending = [];
function findFile(argv) { return argv.slice(1).find(a => /\.hancut$/i.test(a) && fs.existsSync(a)); }
function sendFile(p) {
  try {
    const buf = fs.readFileSync(p);
    const name = path.basename(p);
    if (win && ready) { win.webContents.send('open-file', name, buf); if (win.isMinimized()) win.restore(); win.focus(); }
    else pending.push([name, buf]);
  } catch (e) { /* 읽지 못하면 무시 */ }
}
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', (_e, argv) => { const f = findFile(argv); if (f) sendFile(f); else if (win) win.focus(); });
ipcMain.on('renderer-ready', () => { ready = true; while (pending.length) { const [n, b] = pending.shift(); win.webContents.send('open-file', n, b); } });

function create() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 900, minHeight: 600,
    title: '한컷', backgroundColor: '#ffffff', autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, webviewTag: true, preload: path.join(__dirname, 'preload.js') },
  });
  win.loadURL('app://hancut/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type === 'keyDown' && i.key === 'F11') win.setFullScreen(!win.isFullScreen());
    if (i.type === 'keyDown' && i.key === 'F12' && process.env.HANCUT_DEBUG) win.webContents.openDevTools();
  });
}

app.whenReady().then(() => {
  const root = path.join(__dirname, 'www');
  protocol.handle('app', req => {
    const u = new URL(req.url);
    let p = decodeURIComponent(u.pathname);
    if (p.startsWith('/__cache/http/')) {
      const it = imgs.get(p.slice('/__cache/http/'.length));
      if (!it) return new Response('not found', { status: 404 });
      return new Response(it.buf, { headers: { 'Content-Type': it.mime, 'Cache-Control': 'no-store' } });
    }
    if (p === '/' || p === '') p = '/index.html';
    const f = path.normalize(path.join(root, p));
    if (!f.startsWith(root)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(f).toString());
  });
  const f0 = findFile(process.argv); if (f0) sendFile(f0);
  create();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) create(); });
});
app.on('window-all-closed', () => app.quit());
