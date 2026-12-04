import { db, uid } from './db.js';

export const RATIOS = [
  { id: '16:10', w: 1920, h: 1200, label: '16:10', sub: '탭 가로' },
  { id: '16:9', w: 1920, h: 1080, label: '16:9', sub: '영상' },
  { id: '4:3', w: 1600, h: 1200, label: '4:3', sub: '' },
  { id: '1:1', w: 1440, h: 1440, label: '1:1', sub: '정사각' },
  { id: '3:4', w: 1200, h: 1600, label: '3:4', sub: '' },
  { id: '9:16', w: 1080, h: 1920, label: '9:16', sub: '쇼츠·릴스' },
];
export const BG_OPTIONS = [
  { id: '#ffffff', name: '흰색' },
  { id: '#f6f1e6', name: '미색' },
  { id: '#e7e7e4', name: '회색' },
  { id: '#1c1c1b', name: '검정' },
  { id: 'transparent', name: '투명' },
];

export async function listProjects() {
  const all = await db.all('projects');
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function createProject({ name, w, h, bg = '#ffffff', fps = 12 }) {
  const now = Date.now();
  const p = {
    id: uid(), name, w, h, bg, fps,
    frameIds: [], createdAt: now, updatedAt: now, thumbId: null,
    draft: { layers: [], active: 0 },
    refs: [],
    ref: { index: 0, opacity: 0.35, visible: true, onTop: false, gray: false, tf: null },
    onion: { enabled: true, before: 1, after: 1, opacity: 0.3, tint: true },
  };
  await db.put('projects', p);
  return p;
}

export async function getProject(id) { return db.get('projects', id); }

export async function saveProject(p, touch = true) {
  if (touch) p.updatedAt = Date.now();
  await db.put('projects', p);
}

export async function loadFrames(p) {
  const list = await db.byIndex('frames', 'projectId', p.id);
  const map = new Map(list.map(f => [f.id, f]));
  const ordered = p.frameIds.map(id => map.get(id)).filter(Boolean);
  if (ordered.length !== p.frameIds.length) p.frameIds = ordered.map(f => f.id);
  return ordered;
}

export function frameBlobIds(f) {
  return [f.flatId, f.thumbId, ...(f.layers || []).map(l => l.blobId)].filter(Boolean);
}

export async function deleteFrameData(f) {
  await db.delBlobs(frameBlobIds(f));
  await db.del('frames', f.id);
}

export async function deleteProject(id) {
  const p = await getProject(id);
  if (!p) return;
  const frames = await db.byIndex('frames', 'projectId', id);
  const ids = [p.thumbId, ...(p.draft?.layers || []).map(l => l.blobId), ...(p.refs || []).flatMap(r => [r.blobId, r.procId])].filter(Boolean);
  for (const f of frames) ids.push(...frameBlobIds(f));
  await db.delBlobs(ids);
  for (const f of frames) await db.del('frames', f.id);
  await db.del('projects', id);
}

async function copyBlob(id) {
  if (!id) return null;
  const b = await db.getBlob(id);
  return b ? db.putBlob(b) : null;
}

export async function duplicateProject(id) {
  const p = await getProject(id);
  if (!p) return null;
  const frames = await loadFrames(p);
  const np = structuredClone(p);
  np.id = uid();
  np.name = p.name + ' 사본';
  np.createdAt = np.updatedAt = Date.now();
  np.thumbId = await copyBlob(p.thumbId);
  for (const l of np.draft.layers) l.blobId = await copyBlob(l.blobId);
  for (const r of np.refs) { r.id = uid(); r.blobId = await copyBlob(r.blobId); if (r.procId) r.procId = await copyBlob(r.procId); }
  np.frameIds = [];
  for (const f of frames) {
    const nf = structuredClone(f);
    nf.id = uid(); nf.projectId = np.id;
    nf.flatId = await copyBlob(f.flatId);
    nf.thumbId = await copyBlob(f.thumbId);
    for (const l of nf.layers) l.blobId = await copyBlob(l.blobId);
    await db.put('frames', nf);
    np.frameIds.push(nf.id);
  }
  await db.put('projects', np);
  return np;
}

// 썸네일 object URL 캐시
const urlCache = new Map();
export async function blobUrl(id) {
  if (!id) return null;
  if (urlCache.has(id)) return urlCache.get(id);
  const b = await db.getBlob(id);
  if (!b) return null;
  const u = URL.createObjectURL(b);
  urlCache.set(id, u);
  return u;
}
export function dropBlobUrl(id) {
  const u = urlCache.get(id);
  if (u) { URL.revokeObjectURL(u); urlCache.delete(id); }
}
