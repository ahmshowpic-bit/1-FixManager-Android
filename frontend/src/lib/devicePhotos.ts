import { Directory, Filesystem } from '@capacitor/filesystem';
import { repairsApi } from '@/api/repairs';
import { DIR, MAX_PHOTOS, PHOTO_NAME, reindexOrphanPhotosWith, savePhotosWith, type PhotoSaveResult, type PhotoTarget } from './photoIndex';

/**
 * Device photos (optional, up to 4 per device). Small compressed JPEG files kept next to the app's data; they are NOT part of a
 * backup. The database only holds an index (repair_photos). After a restore the index rows may point to files that are gone:
 * every reader here treats a missing file as «الصورة غير متاحة», never as an error.
 *
 * The file-and-index rules live in lib/photoIndex.ts, with no Capacitor and no API import, so the node proof can drive
 * every failure. This file only supplies the real ports.
 */
export { MAX_PHOTOS };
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

const filePorts = {
  write: async (path: string, base64: string): Promise<void> => { await Filesystem.writeFile({ path, directory: Directory.Data, data: base64, recursive: true }); },
  statSize: async (path: string): Promise<number> => (await Filesystem.stat({ path, directory: Directory.Data })).size ?? 0,
  delete: async (path: string): Promise<void> => { await Filesystem.deleteFile({ path, directory: Directory.Data }); },
};
const indexPorts = {
  // a device number goes to the by-number routes (small and exact); an old file's row id goes to the id routes
  addPhoto: (target: PhotoTarget, fileName: string) =>
    target.kind === 'number' ? repairsApi.addPhotoByNumber(target.value, fileName) : repairsApi.addPhoto(target.value, fileName),
  photos: (target: PhotoTarget) =>
    target.kind === 'number' ? repairsApi.photosByNumber(target.value) : repairsApi.photos(target.value),
};

/**
 * Writes the compressed pictures and records them for this device. Returns how many were recorded and, for each one that
 * was not, which step failed and why — the caller shows that reason and logs it. A picture whose index write fails is
 * KEPT on the phone (never deleted) so reindexOrphanPhotos() can adopt it on a later open.
 */
export async function savePhotos(deviceNumber: number, photos: string[]): Promise<PhotoSaveResult> {
  return await savePhotosWith(filePorts, indexPorts, deviceNumber, photos);
}

/** The device's own number from the code he reads: "MB-0196" → 196. Every intake has one (code_number). */
export const deviceNumberOf = (deviceCode: string): number => Number(deviceCode.replace(/[^0-9]/g, '')) || 0;

/**
 * Adopts photo files that are on this phone with no index row (a copy saved while the index was unhappy, or a row a
 * restore dropped), so a picture of his is never lost behind a failed save. Best effort, never throws.
 */
export async function reindexOrphanPhotos(): Promise<number> {
  const list = async (): Promise<string[]> => {
    try { return (await Filesystem.readdir({ path: DIR, directory: Directory.Data })).files.map((f) => f.name); }
    catch { return []; }
  };
  return await reindexOrphanPhotosWith({ list, file: filePorts }, indexPorts);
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
        // Replace by rename, never by writing over the good picture: an overwrite that dies halfway would leave a
        // truncated JPEG where a whole photo used to be. Delete-then-rename keeps the old file until the new one is whole.
        await Filesystem.deleteFile({ path: `${DIR}/${p.fileName}`, directory: Directory.Data });
        await Filesystem.rename({ from: tmp, to: `${DIR}/${p.fileName}`, directory: Directory.Data });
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

export { PHOTO_NAME };
