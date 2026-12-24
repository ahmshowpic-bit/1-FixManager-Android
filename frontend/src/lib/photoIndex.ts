/**
 * Device photos: the file-and-index protocol with no Capacitor and no API import, so a node proof can drive every
 * failure (a write that throws, a file that comes back too small, an index write the server refuses).
 *
 * WHAT A NAME CARRIES, AND WHY IT IS NOT THE ROW ID
 * The server checks every name against PHOTO_NAME, and a name it refuses loses the picture. The first attempt carried
 * the repair's row id, and on this install that is a 17-digit number (the per-device id block in core/database/idRange
 * is above 2^53), so the name fell outside the grammar and every photo was refused. A row id is therefore not a usable
 * name part. The device's own number is: MB-0196 → c196 — exact, short, unique per device, and the number the owner
 * reads on the sticker. Older files keep the old shape (a bare row id) and stay readable for ever.
 *
 * THE FILE IS THE OWNER'S; THE ROW IS ONLY HOW THE APP FINDS IT
 *   - write or verify fails  → the file is useless (empty/partial) and is removed, and the reason is reported;
 *   - index fails (twice)    → the FILE STAYS on disk and the failure is reported; reindexOrphanPhotosWith() adopts it
 *                              on a later open, so nothing of his is lost.
 */

export const MAX_PHOTOS = 4;
/** Folder under the app's own data directory. */
export const DIR = 'photos';
/**
 * p-c<device number>-<clock>-<slot>.jpg   what the app writes now (MB-0196 → c196)
 * p-<row id>-<clock>-<slot>.jpg           older files, still read; the id may be long (this install's ids are 17 digits)
 */
export const PHOTO_NAME = /^p-(?:c\d{1,9}|\d{1,20})-\d{10,14}-\d\.jpg$/;

/** What a photo belongs to: the device's own number, or (for a file written before this scheme) a row id kept as text. */
export type PhotoTarget = { kind: 'number'; value: number } | { kind: 'id'; value: string };

/** Only the digits of a value, in Latin numerals whatever the locale: a file name is checked by a machine, not read. */
const digitsOnly = (v: unknown): string => String(v ?? '').replace(/[^0-9]/g, '');

/**
 * The photo's file name, valid BY CONSTRUCTION whatever it is given: the device number is 1-9 digits, the clock is
 * normalised to 13 digits (a clock in seconds is padded, one in microseconds is cut to milliseconds, anything that is
 * not a digit is dropped) and the slot is one digit.
 */
export const photoName = (deviceNumber: number, at: number, index: number): string => {
  const number = digitsOnly(deviceNumber).slice(0, 9) || '0';
  const clock = (digitsOnly(at).slice(-13) || '0').padStart(10, '0');
  const slot = digitsOnly(index).slice(-1) || '0';
  return `p-c${number}-${clock}-${slot}.jpg`;
};
/** The raw parts, for the message when a name still cannot be built. */
export const photoNameParts = (deviceNumber: number, at: number, index: number): string =>
  `device=${String(deviceNumber)} clock=${String(at)} slot=${String(index)}`;

/** Which device (or, for an old file, which row id) a photo file belongs to. Null when the name is not ours. */
export function photoTargetOf(fileName: string): PhotoTarget | null {
  const m = /^p-(c?)(\d{1,20})-\d{10,14}-\d\.jpg$/.exec(fileName);
  if (!m) return null;
  return m[1] === 'c' ? { kind: 'number', value: Number(m[2]) } : { kind: 'id', value: m[2]! };
}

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
  addPhoto(target: PhotoTarget, fileName: string): Promise<unknown>;
  photos(target: PhotoTarget): Promise<Array<{ id: number; fileName: string }>>;
}

const reasonOf = (e: unknown): string => {
  const anyE = e as { message?: unknown; error?: { message?: unknown } } | null;
  const raw = typeof anyE?.message === 'string' ? anyE.message : typeof anyE?.error?.message === 'string' ? anyE.error.message : '';
  return raw.trim() || 'خطأ غير معروف';
};
const quiet = async (p: Promise<unknown>): Promise<void> => { try { await p; } catch { /* the caller decides */ } };

/** One index write, retried once: a single transient failure (a busy database, a dropped bridge call) must not cost a photo. */
async function indexOnce(index: PhotoIndexPorts, target: PhotoTarget, fileName: string): Promise<unknown> {
  try { return await index.addPhoto(target, fileName); }
  catch (first) { await new Promise((r) => setTimeout(r, 250)); return await index.addPhoto(target, fileName).catch(() => { throw first; }); }
}

/**
 * Writes the compressed pictures and records them for this device. A picture whose FILE fails is skipped and removed;
 * a picture whose INDEX write fails is kept on disk and reported, so the re-index pass can adopt it later.
 */
export async function savePhotosWith(
  file: PhotoFilePorts, index: PhotoIndexPorts, deviceNumber: number, photos: string[], now: () => number = Date.now,
): Promise<PhotoSaveResult> {
  const result: PhotoSaveResult = { saved: 0, failures: [] };
  for (let i = 0; i < Math.min(photos.length, MAX_PHOTOS); i++) {
    const at = now();
    const fileName = photoName(deviceNumber, at, i);
    const path = `${DIR}/${fileName}`;
    if (!PHOTO_NAME.test(fileName)) {
      // cannot happen for a device number; if it ever does, say exactly which parts were refused instead of writing a
      // file the app could never index or find again
      result.failures.push({ step: 'name', fileName, message: `اسم غير صالح (${photoNameParts(deviceNumber, at, i)})` });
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
      await indexOnce(index, { kind: 'number', value: deviceNumber }, fileName);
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
 * restore dropped. Best effort: a file whose device is gone, or whose index write still fails, is simply left alone.
 * Old names (a bare row id) are looked up by that id; new ones by the device number.
 */
export async function reindexOrphanPhotosWith(dir: PhotoDirPorts, index: PhotoIndexPorts): Promise<number> {
  let adopted = 0;
  let names: string[];
  try { names = await dir.list(); } catch { return 0; }
  const known = new Map<string, Set<string>>();
  for (const fileName of names) {
    if (!PHOTO_NAME.test(fileName)) continue;
    const target = photoTargetOf(fileName);
    if (!target) continue;
    const key = `${target.kind}:${target.value}`;
    let rows = known.get(key);
    if (!rows) {
      try { rows = new Set((await index.photos(target)).map((p) => p.fileName)); }
      catch { continue; }                     // the index is not answering: try again next open
      known.set(key, rows);
    }
    if (rows.has(fileName)) continue;
    try { await indexOnce(index, target, fileName); rows.add(fileName); adopted++; }
    catch { /* still failing (or the device is gone): the file stays, the next open tries again */ }
  }
  return adopted;
}
