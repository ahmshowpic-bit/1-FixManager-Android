/**
 * Device photos: the file-and-index protocol with no Capacitor and no API import, so a node proof can drive every
 * failure (a write that throws, a file that comes back too small, an index write the server refuses).
 *
 * The rule the app learned the hard way: a picture that reached the disk must never be thrown away because the INDEX
 * write failed. The file is the owner's photo; the row is only how the app finds it again. So:
 *   - write or verify fails  → the file is useless (empty/partial) and is removed, and the reason is reported;
 *   - index fails (twice)    → the FILE STAYS on disk and the failure is reported; reindexOrphanPhotosWith() adopts it
 *                              on a later open, so nothing of his is lost.
 */

export const MAX_PHOTOS = 4;
/** Folder under the app's own data directory. */
export const DIR = 'photos';
/** File names are made by the app and checked by the server, so nothing else can ever be read or deleted through the API. */
export const PHOTO_NAME = /^p-\d{1,9}-\d{10,14}-\d\.jpg$/;

/** Only the digits of a value, in Latin numerals whatever the locale: a file name is checked by a machine, not read. */
const digitsOnly = (v: unknown): string => String(v ?? '').replace(/[^0-9]/g, '');

/**
 * The photo's file name, valid BY CONSTRUCTION whatever it is given (this is what the server's PHOTO_NAME checks, and a
 * name it refuses loses the picture):
 *   - the repair id is kept exactly, because the re-index pass reads it back out of the name;
 *   - the clock only keeps two photos of one device apart, so it is normalised to 13 digits — a clock in seconds is
 *     padded, one in microseconds is cut to milliseconds, anything that is not a digit is dropped;
 *   - the slot is the last digit of the index.
 */
export const photoName = (repairId: number, at: number, index: number): string => {
  const id = digitsOnly(repairId) || '0';
  const clock = (digitsOnly(at).slice(-13) || '0').padStart(10, '0');
  const slot = digitsOnly(index).slice(-1) || '0';
  return `p-${id}-${clock}-${slot}.jpg`;
};
/** The raw parts, for the message when a name still cannot be built (a repair id longer than the name allows). */
export const photoNameParts = (repairId: number, at: number, index: number): string => `id=${String(repairId)} clock=${String(at)} slot=${String(index)}`;
/** The repair a photo file belongs to, read from its own name (null when the name is not ours). */
export const repairIdOf = (fileName: string): number | null => {
  const m = /^p-(\d{1,9})-\d{10,14}-\d\.jpg$/.exec(fileName);
  return m ? Number(m[1]) : null;
};

/** Which step of the save went wrong — the same word reaches the log line the owner can send. */
export type PhotoStep = 'name' | 'write' | 'verify' | 'index';
export interface PhotoFailure { step: PhotoStep; fileName: string; message: string }
export interface PhotoSaveResult { saved: number; failures: PhotoFailure[] }

export interface PhotoFilePorts {
  write(path: string, base64: string): Promise<void>;
  /** Size in bytes of a file that was just written. */
  statSize(path: string): Promise<number>;
  delete(path: string): Promise<void>;
}
export interface PhotoIndexPorts {
  addPhoto(repairId: number, fileName: string): Promise<unknown>;
  photos(repairId: number): Promise<Array<{ id: number; fileName: string }>>;
}

const reasonOf = (e: unknown): string => {
  const anyE = e as { message?: unknown; error?: { message?: unknown } } | null;
  const raw = typeof anyE?.message === 'string' ? anyE.message : typeof anyE?.error?.message === 'string' ? anyE.error.message : '';
  return raw.trim() || 'خطأ غير معروف';
};
const quiet = async (p: Promise<unknown>): Promise<void> => { try { await p; } catch { /* the caller decides */ } };

/** One index write, retried once: a single transient failure (a busy database, a dropped bridge call) must not cost a photo. */
async function indexOnce(index: PhotoIndexPorts, repairId: number, fileName: string): Promise<unknown> {
  try { return await index.addPhoto(repairId, fileName); }
  catch (first) { await new Promise((r) => setTimeout(r, 250)); return await index.addPhoto(repairId, fileName).catch(() => { throw first; }); }
}

/**
 * Writes the compressed pictures and records them for this device. A picture whose FILE fails is skipped and removed;
 * a picture whose INDEX write fails is kept on disk and reported, so the re-index pass can adopt it later.
 */
export async function savePhotosWith(
  file: PhotoFilePorts, index: PhotoIndexPorts, repairId: number, photos: string[], now: () => number = Date.now,
): Promise<PhotoSaveResult> {
  const result: PhotoSaveResult = { saved: 0, failures: [] };
  for (let i = 0; i < Math.min(photos.length, MAX_PHOTOS); i++) {
    const at = now();
    const fileName = photoName(repairId, at, i);
    const path = `${DIR}/${fileName}`;
    if (!PHOTO_NAME.test(fileName)) {
      // cannot happen for a normal repair id; if it ever does, say exactly which parts were refused instead of writing a
      // file the app could never index or find again
      result.failures.push({ step: 'name', fileName, message: `اسم غير صالح (${photoNameParts(repairId, at, i)})` });
      continue;
    }
    try {
      await file.write(path, photos[i]!);
    } catch (e) {
      result.failures.push({ step: 'write', fileName, message: reasonOf(e) });
      await quiet(file.delete(path));
      continue;
    }
    try {
      const size = await file.statSize(path);
      if (!size || size < 100) throw new Error('الملف فارغ');
    } catch (e) {
      // nothing usable was written: remove it, and say so
      result.failures.push({ step: 'verify', fileName, message: reasonOf(e) });
      await quiet(file.delete(path));
      continue;
    }
    try {
      await indexOnce(index, repairId, fileName);
      result.saved++;
    } catch (e) {
      // the picture is on the phone and good: keep it, report it, and let the re-index pass find it
      result.failures.push({ step: 'index', fileName, message: reasonOf(e) });
    }
  }
  return result;
}

export interface PhotoDirPorts { list(): Promise<string[]>; file: PhotoFilePorts }

/**
 * Adopts photo files that exist on the phone with no index row — a copy saved while the index was unhappy, or a row a
 * restore dropped. Best effort: a file whose repair is gone, or whose index write still fails, is simply left alone.
 */
export async function reindexOrphanPhotosWith(dir: PhotoDirPorts, index: PhotoIndexPorts): Promise<number> {
  let adopted = 0;
  let names: string[];
  try { names = await dir.list(); } catch { return 0; }
  const rowsByRepair = new Map<number, Set<string>>();
  for (const fileName of names) {
    if (!PHOTO_NAME.test(fileName)) continue;
    const repairId = repairIdOf(fileName);
    if (repairId === null) continue;
    let known = rowsByRepair.get(repairId);
    if (!known) {
      try { known = new Set((await index.photos(repairId)).map((p) => p.fileName)); }
      catch { continue; }                     // the index is not answering: try again next open
      rowsByRepair.set(repairId, known);
    }
    if (known.has(fileName)) continue;
    try { await indexOnce(index, repairId, fileName); known.add(fileName); adopted++; }
    catch { /* still failing (or the device is gone): the file stays, the next open tries again */ }
  }
  return adopted;
}
