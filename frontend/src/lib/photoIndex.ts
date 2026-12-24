import { DEVICE_CODE_PREFIXES, type DeviceCodePrefix } from '../../../shared/deviceCode';

/**
 * Device photos: the file-and-index protocol with no Capacitor and no API import, so a node proof can drive each failure.
 * New files carry the full sticker code, including its MB/PC/DV prefix. Older names remain parseable.
 */
export const MAX_PHOTOS = 4;
/** Folder under the app's own data directory. */
export const DIR = 'photos';
/** New names are reversible and separator-safe; the other two alternatives are legacy forms. */
export const PHOTO_NAME = /^p-(?:c-(?:DV|MB|PC)-\d{1,9}|c\d{1,9}|\d{1,20})-\d{10,14}-\d\.jpg$/;

export type PhotoTarget =
  | { kind: 'code'; value: string }
  | { kind: 'legacy-number'; value: number }
  | { kind: 'id'; value: string };

/** Only digits for a file name or database path. */
const digitsOnly = (v: unknown): string => String(v ?? '').replace(/[^0-9]/g, '');

function deviceCodeParts(value: string): { prefix: DeviceCodePrefix; digits: string } | null {
  const m = /^(DV|MB|PC)-(\d{1,9})$/i.exec(String(value ?? '').trim());
  if (!m) return null;
  const prefix = m[1]!.toUpperCase() as DeviceCodePrefix;
  if (!DEVICE_CODE_PREFIXES.includes(prefix)) return null;
  const number = Number(m[2]);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  return { prefix, digits: m[2]! };
}

/** The new file name contains a reversible full code, not a potentially unsafe row ID or an ambiguous bare number. */
export const photoName = (deviceCode: string, at: number, index: number): string => {
  const identity = deviceCodeParts(deviceCode);
  const code = identity ? `c-${identity.prefix}-${identity.digits}` : 'c-';
  const clock = (digitsOnly(at).slice(-13) || '0').padStart(10, '0');
  const slot = digitsOnly(index).slice(-1) || '0';
  return `p-${code}-${clock}-${slot}.jpg`;
};
/** Raw inputs shown when a filename or device code cannot be validated. */
export const photoNameParts = (deviceCode: string, at: number, index: number): string =>
  `code=${String(deviceCode)} clock=${String(at)} slot=${String(index)}`;

/** Recover the exact target represented by a filename. Old c<number> names have no prefix, so they stay explicitly ambiguous. */
export function photoTargetOf(fileName: string): PhotoTarget | null {
  const current = /^p-c-(DV|MB|PC)-(\d{1,9})-\d{10,14}-\d\.jpg$/.exec(fileName);
  if (current) return { kind: 'code', value: `${current[1]}-${current[2]}` };
  const oldCode = /^p-c(\d{1,9})-\d{10,14}-\d\.jpg$/.exec(fileName);
  if (oldCode) return { kind: 'legacy-number', value: Number(oldCode[1]) };
  const oldId = /^p-(\d{1,20})-\d{10,14}-\d\.jpg$/.exec(fileName);
  if (oldId) return { kind: 'id', value: oldId[1]! };
  return null;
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
  photos(target: PhotoTarget): Promise<Array<{ id: string; fileName: string }>>;
}

const reasonOf = (e: unknown): string => {
  const anyE = e as { message?: unknown; error?: { message?: unknown } } | null;
  const raw = typeof anyE?.message === 'string' ? anyE.message : typeof anyE?.error?.message === 'string' ? anyE.error.message : '';
  return raw.trim() || 'خطأ غير معروف';
};
const quiet = async (p: Promise<unknown>): Promise<void> => { try { await p; } catch { /* the caller decides */ } };

/** One index write, retried once: a single transient failure must not cost a photo. */
async function indexOnce(index: PhotoIndexPorts, target: PhotoTarget, fileName: string): Promise<unknown> {
  try { return await index.addPhoto(target, fileName); }
  catch (first) { await new Promise((r) => setTimeout(r, 250)); return await index.addPhoto(target, fileName).catch(() => { throw first; }); }
}

/** Writes the compressed pictures and records them by their full sticker code. */
export async function savePhotosWith(
  file: PhotoFilePorts, index: PhotoIndexPorts, deviceCode: string, photos: string[], now: () => number = Date.now,
): Promise<PhotoSaveResult> {
  const result: PhotoSaveResult = { saved: 0, failures: [] };
  for (let i = 0; i < Math.min(photos.length, MAX_PHOTOS); i++) {
    const at = now();
    const fileName = photoName(deviceCode, at, i);
    const target = photoTargetOf(fileName);
    const path = `${DIR}/${fileName}`;
    if (!PHOTO_NAME.test(fileName) || target?.kind !== 'code') {
      result.failures.push({ step: 'name', fileName, message: `اسم غير صالح (${photoNameParts(deviceCode, at, i)})` });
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
      result.failures.push({ step: 'verify', fileName, message: reasonOf(e) });
      await quiet(file.delete(path));
      continue;
    }
    try {
      await indexOnce(index, target, fileName);
      result.saved++;
    } catch (e) {
      // The image is complete on disk; keep it so startup re-index can adopt it.
      result.failures.push({ step: 'index', fileName, message: reasonOf(e) });
    }
  }
  return result;
}

export interface PhotoDirPorts { list(): Promise<string[]>; file: PhotoFilePorts }

/** Adopt unindexed files best-effort; an ambiguous old c<number> name is left in place rather than attached to the wrong prefix. */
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
      catch { continue; }
      known.set(key, rows);
    }
    if (rows.has(fileName)) continue;
    try { await indexOnce(index, target, fileName); rows.add(fileName); adopted++; }
    catch { /* the row is ambiguous, the device is gone, or the index is still unavailable: keep the file */ }
  }
  return adopted;
}
