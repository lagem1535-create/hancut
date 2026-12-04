// 작품 백업 파일(.hancut): 작품 하나의 모든 데이터를 한 파일로
import { db, uid } from './db.js';
import { getProject, loadFrames, listProjects } from './store.js';
import { ZipWriter } from './zip.js';

const FORMAT = 'hancut-backup';

function blobIdsOf(p, frames) {
  const ids = new Set();
  const add = id => id && ids.add(id);
  add(p.thumbId);
  (p.draft?.layers || []).forEach(l => add(l.blobId));
  (p.refs || []).forEach(r => { add(r.blobId); add(r.procId); });
  if (p.music) add(p.music.blobId);
  for (const f of frames) { add(f.flatId); add(f.thumbId); (f.layers || []).forEach(l => add(l.blobId)); }
  return [...ids];
}

export async function exportProjectFile(projectId, onProgress) {
  const p = await getProject(projectId);
  if (!p) throw new Error('작품을 찾을 수 없어요');
  const frames = await loadFrames(p);
  const ids = blobIdsOf(p, frames);
  const zip = new ZipWriter();
  const types = {};
  let n = 0;
  for (const id of ids) {
    const b = await db.getBlob(id);
    if (b) { types[id] = b.type || ''; await zip.add('blobs/' + id, b); }
    onProgress && onProgress(++n / (ids.length + 1));
  }
  const manifest = { format: FORMAT, version: 1, savedAt: Date.now(), project: p, frames, types };
  await zip.add('manifest.json', new Blob([JSON.stringify(manifest)], { type: 'application/json' }));
  onProgress && onProgress(1);
  const safe = (p.name || '작품').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60);
  return { blob: zip.finish(), name: `${safe}.hancut` };
}

// ---------- ZIP 읽기 ----------
async function readZip(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('한컷 백업 파일이 아니에요');
  const count = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  const files = new Map();
  const dec = new TextDecoder();
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('파일이 손상됐어요');
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const loff = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
    const ln = dv.getUint16(loff + 26, true), lx = dv.getUint16(loff + 28, true);
    const start = loff + 30 + ln + lx;
    files.set(name, { method, data: buf.subarray(start, start + csize) });
    p += 46 + nlen + xlen + clen;
  }
  return {
    has: n => files.has(n),
    names: () => [...files.keys()],
    async blob(n, type = '') {
      const f = files.get(n);
      if (!f) return null;
      if (f.method === 0) return new Blob([f.data], { type });
      if (f.method === 8) {
        const ds = new Blob([f.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Blob([await new Response(ds).arrayBuffer()], { type });
      }
      throw new Error('지원하지 않는 압축 방식');
    },
  };
}

export async function importProjectFile(file, onProgress) {
  const z = await readZip(file);
  if (!z.has('manifest.json')) throw new Error('한컷 백업 파일이 아니에요');
  const m = JSON.parse(await (await z.blob('manifest.json')).text());
  if (m.format !== FORMAT) throw new Error('한컷 백업 파일이 아니에요');
  const map = new Map();
  const ids = z.names().filter(n => n.startsWith('blobs/')).map(n => n.slice(6));
  let n = 0;
  for (const id of ids) {
    const b = await z.blob('blobs/' + id, (m.types || {})[id] || '');
    const nid = uid();
    await db.putBlob(b, nid);
    map.set(id, nid);
    onProgress && onProgress(++n / (ids.length + 1));
  }
  const nb = id => (id ? map.get(id) || null : null);
  const p = m.project;
  const names = new Set((await listProjects()).map(x => x.name));
  p.id = uid();
  if (names.has(p.name)) p.name += ' (가져옴)';
  p.thumbId = nb(p.thumbId);
  if (p.draft) for (const l of p.draft.layers || []) l.blobId = nb(l.blobId);
  for (const r of p.refs || []) { r.id = uid(); r.blobId = nb(r.blobId); if (r.procId) r.procId = nb(r.procId) || null; }
  p.refs = (p.refs || []).filter(r => r.blobId);
  if (p.music) { p.music.blobId = nb(p.music.blobId); if (!p.music.blobId) p.music = null; }
  p.frameIds = [];
  for (const f of m.frames || []) {
    f.id = uid(); f.projectId = p.id;
    f.flatId = nb(f.flatId); f.thumbId = nb(f.thumbId);
    for (const l of f.layers || []) l.blobId = nb(l.blobId);
    if (!f.flatId) continue;
    await db.put('frames', f);
    p.frameIds.push(f.id);
  }
  p.updatedAt = Date.now();
  await db.put('projects', p);
  onProgress && onProgress(1);
  return p;
}
