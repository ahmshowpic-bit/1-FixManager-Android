import { Directory, Filesystem } from '@capacitor/filesystem';
import { repairsApi } from '@/api/repairs';

/**
 * Device photos (optional, up to 4 per device). Small compressed JPEG files kept next to the app's data; they are NOT part of a
 * backup. The database only holds an index (repair_photos). After a restore the index rows may point to files that are gone:
 * every reader here treats a missing file as «الصورة غير متاحة», never as an error.
 */
export const MAX_PHOTOS = 4;
const DIR = 'photos';
/** Quality B (chosen by the owner): 1024 px on the long side, JPEG 60 % (about 70-130 KB). */
export const MAX_SIDE = 1024;
export const QUALITY = 0.6;

/** A picture from the camera/gallery → a JPEG with the longest side at most 1024 px (typically 70-130 KB). Returns base64 without the data: prefix. */
export async function compressImage(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('bad image')); i.src = url; });
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('no canvas');
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', QUALITY);
    const i = dataUrl.indexOf(',');
    if (i < 0) throw new Error('bad data');
    return dataUrl.slice(i + 1);
  } finally { URL.revokeObjectURL(url); }
}

const nameFor = (repairId: number, index: number): string => `p-${repairId}-${Date.now()}-${index}.jpg`;

/** Writes the compressed pictures and records them for this device. A picture that fails is skipped; returns how many were saved. */
export async function savePhotos(repairId: number, photos: string[]): Promise<number> {
  let saved = 0;
  for (let i = 0; i < Math.min(photos.length, MAX_PHOTOS); i++) {
    const fileName = nameFor(repairId, i);
    try {
      await Filesystem.writeFile({ path: `${DIR}/${fileName}`, directory: Directory.Data, data: photos[i]!, recursive: true });
      // a row is only recorded for a file that really exists and is not empty
      const st = await Filesystem.stat({ path: `${DIR}/${fileName}`, directory: Directory.Data });
      if (!st.size || st.size < 100) throw new Error('empty photo file');
      await repairsApi.addPhoto(repairId, fileName);
      saved++;
    } catch { await Filesystem.deleteFile({ path: `${DIR}/${fileName}`, directory: Directory.Data }).catch(() => undefined); }
  }
  return saved;
}

export type PhotoLoad = { state: 'ok'; src: string } | { state: 'missing' } | { state: 'error' };
const MISSING = /not exist|no such|not found|doesn't exist|does not exist|ENOENT/i;
let queue: Promise<unknown> = Promise.resolve();   // photos are read one at a time (several large reads at once through the bridge can fail)
const readOnce = async (fileName: string): Promise<PhotoLoad> => {
  try {
    const r = await Filesystem.readFile({ path: `${DIR}/${fileName}`, directory: Directory.Data });
    const b64 = typeof r.data === 'string' ? r.data : await (r.data as Blob).text();
    return b64 ? { state: 'ok', src: `data:image/jpeg;base64,${b64}` } : { state: 'error' };
  } catch (e) { return MISSING.test(String((e as { message?: string } | null)?.message ?? e)) ? { state: 'missing' } : { state: 'error' }; }
};
/** A stored photo: `missing` only when the file is truly not on this phone (after a reinstall); a read problem is `error` after one retry. */
export function loadPhoto(fileName: string): Promise<PhotoLoad> {
  const job = queue.then(async () => {
    const first = await readOnce(fileName);
    if (first.state !== 'error') return first;
    await new Promise((r) => setTimeout(r, 400));
    return readOnce(fileName);
  });
  queue = job.catch(() => undefined);
  return job;
}

const RECOMPRESS_FLAG = 'fm-photos-quality-b';
/** First open of R34: pictures taken by R33 (up to 1280 px, q70) are rewritten to quality B. Never loses a picture: the old file is replaced only by a verified, smaller one. */
export async function recompressOldPhotos(): Promise<void> {
  try { if (localStorage.getItem(RECOMPRESS_FLAG)) return; } catch { return; }
  try {
    const rows = await repairsApi.allPhotos();
    let failed = false;
    for (const p of rows) {
      try {
        const cur = await readOnce(p.fileName);
        if (cur.state === 'missing') continue;
        if (cur.state === 'error') { failed = true; continue; }
        const blob = await (await fetch(cur.src)).blob();
        if (blob.size < 150_000) { const dim = await new Promise<number>((res) => { const i = new Image(); i.onload = () => res(Math.max(i.naturalWidth, i.naturalHeight)); i.onerror = () => res(0); i.src = cur.src; }); if (dim && dim <= MAX_SIDE) continue; }
        const b64 = await compressImage(blob);
        const small = Math.floor((b64.length * 3) / 4);
        if (small >= blob.size) continue;
        const tmp = `${DIR}/${p.fileName}.tmp`;
        await Filesystem.writeFile({ path: tmp, directory: Directory.Data, data: b64, recursive: true });
        const st = await Filesystem.stat({ path: tmp, directory: Directory.Data });
        if (!st.size || st.size < 100) { await Filesystem.deleteFile({ path: tmp, directory: Directory.Data }).catch(() => undefined); failed = true; continue; }
        await Filesystem.writeFile({ path: `${DIR}/${p.fileName}`, directory: Directory.Data, data: b64 });
        await Filesystem.deleteFile({ path: tmp, directory: Directory.Data }).catch(() => undefined);
      } catch { failed = true; }
    }
    if (!failed) localStorage.setItem(RECOMPRESS_FLAG, '1');
  } catch { /* try again next open */ }
}

/**
 * Run when the app opens: removes the pictures (and their index rows) of devices delivered more than 30 days ago,
 * of deleted devices, and of rows a restore left behind for devices that do not exist. Best effort, never throws.
 */
export async function sweepExpiredPhotos(): Promise<number> {
  try {
    const rows = await repairsApi.expiredPhotos();
    for (const p of rows) {
      await Filesystem.deleteFile({ path: `${DIR}/${p.fileName}`, directory: Directory.Data }).catch(() => undefined);
      await repairsApi.removePhoto(p.id).catch(() => undefined);
    }
    return rows.length;
  } catch { return 0; }
}
