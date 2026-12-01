// IndexedDB: 모든 작품·프레임·이미지는 앱 내부 저장소에만 보관된다 (갤러리에 저장되지 않음)
const NAME = 'hancut', VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('frames')) {
        const f = d.createObjectStore('frames', { keyPath: 'id' });
        f.createIndex('projectId', 'projectId');
      }
      if (!d.objectStoreNames.contains('blobs')) d.createObjectStore('blobs', { keyPath: 'id' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

function req(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }

async function run(stores, mode, fn) {
  const d = await open();
  const tx = d.transaction(stores, mode);
  const out = fn(tx);
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('abort')); });
  return out instanceof Promise ? out : out;
}

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : (Date.now().toString(36) + Math.random().toString(36).slice(2)));

export const db = {
  async get(store, id) {
    const d = await open();
    return req(d.transaction(store).objectStore(store).get(id));
  },
  async put(store, obj) {
    await run([store], 'readwrite', tx => { tx.objectStore(store).put(obj); });
    return obj;
  },
  async del(store, id) {
    await run([store], 'readwrite', tx => { tx.objectStore(store).delete(id); });
  },
  async all(store) {
    const d = await open();
    return req(d.transaction(store).objectStore(store).getAll());
  },
  async byIndex(store, index, value) {
    const d = await open();
    return req(d.transaction(store).objectStore(store).index(index).getAll(value));
  },
  async putBlob(blob, id = uid()) {
    await run(['blobs'], 'readwrite', tx => { tx.objectStore('blobs').put({ id, blob }); });
    return id;
  },
  async putBlobs(list) { // [{id, blob}]
    if (!list.length) return;
    await run(['blobs'], 'readwrite', tx => { const s = tx.objectStore('blobs'); for (const x of list) s.put(x); });
  },
  async getBlob(id) {
    if (!id) return null;
    const r = await this.get('blobs', id);
    return r ? r.blob : null;
  },
  async delBlobs(ids) {
    ids = ids.filter(Boolean);
    if (!ids.length) return;
    await run(['blobs'], 'readwrite', tx => { const s = tx.objectStore('blobs'); for (const id of ids) s.delete(id); });
  },
};
