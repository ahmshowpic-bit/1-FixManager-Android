/**
 * Async, fs-free twin of backupFormat.ts for the Android bridge (WebCrypto + browser-compatible scrypt + @noble/hashes).
 * Byte-for-byte the same .msbak container so backups move between desktop and Android unchanged:
 *   "MSBAK001" (8) | header length (uint32 BE) | header (JSON) | database bytes (SQLCipher file, as on disk)
 * Node's AES-256-GCM keeps the tag separate; WebCrypto appends it to the ciphertext — converted at the boundary.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { scrypt } from '@noble/hashes/scrypt.js';
import { AppError } from '../../core/errors';


import type { BackupHeader } from './backupFormat';
import { convertMcPage1ToSqlcipher4 } from './sqlcipherCompat';

const MAGIC = new Uint8Array([77, 83, 66, 65, 75, 48, 48, 49]); // MSBAK001
const SCRYPT = { N: 1 << 15, r: 8, p: 1 };

const b64 = (b: Uint8Array): string => { let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!); return btoa(s); };
const unb64 = (s: string): Uint8Array => { const bin = atob(s); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); return b; };
const utf8 = new TextEncoder();
const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

/** The only KDF this app ever writes. A header is untrusted input: anything else is refused BEFORE scrypt runs (no huge-N hang, no weak-N shortcut). */
export function assertKdfPinned(kdf: BackupHeader['kdf'] | undefined): void {
  const bad = (): never => { throw new AppError('VALIDATION_ERROR', 'نسخة غير صالحة (إعدادات التشفير غير معتمدة)', 422); };
  if (!kdf || kdf.name !== 'scrypt' || kdf.N !== SCRYPT.N || kdf.r !== SCRYPT.r || kdf.p !== SCRYPT.p || typeof kdf.salt !== 'string') return bad();
  let len = -1;
  try { len = unb64(kdf.salt).length; } catch { len = -1; }
  if (len !== 16) bad();
}

const derive = (password: string, kdf: BackupHeader['kdf']): Uint8Array<ArrayBuffer> => {
  assertKdfPinned(kdf);
  return scrypt(password.normalize('NFKC'), unb64(kdf.salt), {N:kdf.N,r:kdf.r,p:kdf.p,dkLen:32}) as Uint8Array<ArrayBuffer>;
};

/** scrypt(password) as a SQLCipher raw key (hex) — the v2 backup's database image is encrypted with it directly. */
export const deriveKeyHex = (password: string, kdf: BackupHeader['kdf']): string =>
  [...derive(password, kdf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export interface BackupHeaderV2 {
  v: 2; createdAt: string;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  dbBytes: number; dbSha256: string;
  /** Added in R33. Older files have neither: v2 then means a phone backup. A reader must ignore fields it does not know. */
  platform?: 'android' | 'pc'; schemaVersion?: number;
}

/**
 * Android-native backup (v2): the database image is exported INTO A NEW SQLCIPHER FILE KEYED BY
 * scrypt(password) (plain-SQL copy on the live connection), so no device key material ever
 * leaves the plugin's native secret store or touches a header. Restore = ATTACH with the derived key.
 * Container layout is identical to v1 ("MSBAK001" | len | header | db bytes); only the header's v differs.
 */
export function makeV2Kdf(): BackupHeaderV2['kdf'] {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return { name: 'scrypt', ...SCRYPT, salt: b64(salt) };
}

export function packBackupV2(a: { encryptedDbBytes: Uint8Array; password: string; kdf?: BackupHeaderV2['kdf']; now?: Date; schemaVersion?: number }): { bytes: Uint8Array; header: BackupHeaderV2 } {
  // The caller MUST pass the same kdf it used to key the database image (makeV2Kdf), otherwise the
  // file's header would describe a different salt than the one the image is actually encrypted with.
  const kdf = a.kdf ?? makeV2Kdf();
  const header: BackupHeaderV2 = {
    v: 2, createdAt: (a.now ?? new Date()).toISOString(), kdf, platform: 'android', ...(a.schemaVersion !== undefined ? { schemaVersion: a.schemaVersion } : {}),
    dbBytes: a.encryptedDbBytes.length,
    dbSha256: [...sha256(a.encryptedDbBytes)].map((b) => b.toString(16).padStart(2, '0')).join(''),
  };
  const hb = utf8.encode(JSON.stringify(header));
  const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, hb.length, false);
  return { bytes: concat(MAGIC, len, hb, a.encryptedDbBytes), header };
}

export function readBackupHeaderAny(bytes: Uint8Array): { header: BackupHeader | BackupHeaderV2; dataOffset: number } {
  const { header, dataOffset } = readBackupHeaderBytes(bytes);
  if (header.v === 1) {
    if (!header.wrap) throw new AppError('VALIDATION_ERROR', 'رأس النسخة الاحتياطية تالف', 422);
    return { header, dataOffset };
  }
  if (header.v === 2) return { header, dataOffset };
  throw new AppError('VALIDATION_ERROR', 'إصدار النسخة غير مدعوم', 422);
}

/** Integrity + shape check for a v2 image; the password itself is proven by ATTACHing with the derived key. */
export function checkBackupV2(bytes: Uint8Array): { header: BackupHeaderV2; dbBytes: Uint8Array } {
  const { header, dataOffset } = readBackupHeaderAny(bytes);
  if (header.v !== 2) throw new AppError('VALIDATION_ERROR', 'هذه ليست نسخة أندرويد (v2)', 422);
  const dbBytes = bytes.subarray(dataOffset);
  if (dbBytes.length !== header.dbBytes) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة أو ناقصة', 422);
  const hex = [...sha256(dbBytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== header.dbSha256) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة (فشل فحص السلامة)', 422);
  return { header, dbBytes: new Uint8Array(dbBytes) };
}

/**
 * All buffers here are Uint8Array<ArrayBuffer>: assignable to WebCrypto's BufferSource under both
 * Node and DOM type libs (Node rejects SharedArrayBuffer-backed views; ours never are).
 */
const aesKey = (raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> =>
  globalThis.crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

/** Builds the .msbak bytes around an ALREADY checkpointed, SQLCipher-encrypted database image. */
export async function packBackup(a: { dbBytes: Uint8Array; key: Uint8Array; password: string; now?: Date }): Promise<{ bytes: Uint8Array; header: BackupHeader }> {
  if (a.key.length !== 32) throw new AppError('KEY_UNAVAILABLE', 'مفتاح قاعدة البيانات غير صالح', 500);
  const kdf: BackupHeader['kdf'] = { name: 'scrypt', ...SCRYPT, salt: b64(globalThis.crypto.getRandomValues(new Uint8Array(16))) };
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const wrapped = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as Uint8Array<ArrayBuffer> }, await aesKey(derive(a.password, kdf)), a.key as Uint8Array<ArrayBuffer>));
  const header: BackupHeader = {
    v: 1, createdAt: (a.now ?? new Date()).toISOString(), kdf,
    wrap: { iv: b64(iv), tag: b64(wrapped.slice(-16)), data: b64(wrapped.slice(0, -16)) },
    dbBytes: a.dbBytes.length, dbSha256: [...sha256(a.dbBytes)].map((b) => b.toString(16).padStart(2, '0')).join(''),
  };
  const hb = utf8.encode(JSON.stringify(header));
  const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, hb.length, false);
  return { bytes: concat(MAGIC, len, hb, a.dbBytes), header };
}

export function readBackupHeaderBytes(bytes: Uint8Array): { header: BackupHeader; dataOffset: number } {
  const bad = (m: string): never => { throw new AppError('VALIDATION_ERROR', m, 422); };
  if (bytes.length < 12 || !MAGIC.every((b, i) => bytes[i] === b)) bad('الملف ليس نسخة احتياطية صالحة');
  const hlen = new DataView(bytes.buffer, bytes.byteOffset).getUint32(8, false);
  if (hlen < 2 || hlen > 64 * 1024) bad('رأس النسخة الاحتياطية تالف');
  if (bytes.length < 12 + hlen) bad('النسخة الاحتياطية ناقصة');
  let header: BackupHeader;
  try { header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + hlen))) as BackupHeader; } catch { return bad('رأس النسخة الاحتياطية تالف'); }
  if ((header.v !== 1 && header.v !== 2) || header.kdf?.name !== 'scrypt' || !Number.isInteger(header.dbBytes)) bad('إصدار النسخة غير مدعوم');
  assertKdfPinned(header.kdf);
  return { header, dataOffset: 12 + hlen };
}

/** Wrong password → AES-GCM authentication fails. */
export async function unwrapKeyAsync(header: BackupHeader, password: string): Promise<Uint8Array> {
  try {
    const joined = concat(unb64(header.wrap.data), unb64(header.wrap.tag)); // WebCrypto wants tag appended
    const key = new Uint8Array(await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(header.wrap.iv) as Uint8Array<ArrayBuffer> }, await aesKey(derive(password, header.kdf)), joined as Uint8Array<ArrayBuffer>));
    if (key.length !== 32) throw new Error('bad key length');
    return key;
  } catch { throw new AppError('VALIDATION_ERROR', 'كلمة مرور النسخة الاحتياطية غير صحيحة', 422); }
}

/** Checks password + integrity, returns the raw (still SQLCipher-encrypted) database image and its key. */
export async function extractBackupBytes(bytes: Uint8Array, password: string): Promise<{ key: Uint8Array; header: BackupHeader; dbBytes: Uint8Array }> {
  const { header, dataOffset } = readBackupHeaderBytes(bytes);
  if (header.v !== 1) throw new AppError('VALIDATION_ERROR', 'هذه النسخة بصيغة أندرويد (v2) — استرجعها من تطبيق أندرويد', 422);
  const key = await unwrapKeyAsync(header, password);
  const dbBytes = bytes.subarray(dataOffset);
  if (dbBytes.length !== header.dbBytes) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة أو ناقصة', 422);
  const hex = [...sha256(dbBytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== header.dbSha256) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة (فشل فحص السلامة)', 422);
  // Windows writes page 1 in SQLite3MC's own layout; sqlcipher-android needs the SQLCipher 4 layout (integrity was checked above, on the original bytes).
  const fixed = await convertMcPage1ToSqlcipher4(new Uint8Array(dbBytes), key);
  return { key, header, dbBytes: fixed.bytes };
}
