const { contextBridge, ipcRenderer } = require('electron');
let handler = null;
const queue = [];
ipcRenderer.on('open-file', (_e, name, buf) => {
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  if (handler) handler(name, ab); else queue.push([name, ab]);
});
contextBridge.exposeInMainWorld('hancutHost', {
  fetchImage: url => ipcRenderer.invoke('fetch-image', url),
  putImage: (buf, mime) => ipcRenderer.invoke('put-image', buf, mime),
  onOpen(cb) { handler = cb; while (queue.length) { const [n, b] = queue.shift(); cb(n, b); } ipcRenderer.send('renderer-ready'); },
});
