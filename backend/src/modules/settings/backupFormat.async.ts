/**
 * Async, fs-free twin of backupFormat.ts for the Android bridge (WebCrypto + browser-compatible scrypt + @noble/hashes).
 * Byte-for-byte the same .msbak container so backups move between desktop and Android unchanged:
 *   "MSBAK001" (8) | header length (uint32 BE) | header (JSON) | database bytes (SQLCipher file, as on disk)
 * Node's AES-256-GCM keeps the tag separate; WebCrypto appends it to the ciphertext — converted at the boundary.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { scrypt, scryptAsync } from '@noble/hashes/scrypt.js';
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

/**
 * The same derivation, yielding between its blocks.
 *
 * scrypt(N=2^15, r=8) is ~0.1 s here and about a second of pure JS on a phone. Run synchronously it freezes the
 * WebView's only thread in the middle of a copy, which is exactly the "stuck" the card must not show; scryptAsync
 * hands the loop back as it goes, so the bar keeps moving through 'seal' and 'verify'.
 */
const deriveAsync = async (password: string, kdf: BackupHeader['kdf']): Promise<Uint8Array<ArrayBuffer>> => {
  assertKdfPinned(kdf);
  return await scryptAsync(password.normalize('NFKC'), unb64(kdf.salt), { N: kdf.N, r: kdf.r, p: kdf.p, dkLen: 32 }) as Uint8Array<ArrayBuffer>;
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

export type AnyBackupHeader = BackupHeader | BackupHeaderV2 | BackupHeaderV3;

export function readBackupHeaderAny(bytes: Uint8Array): { header: AnyBackupHeader; dataOffset: number } {
  const { header, dataOffset } = readBackupHeaderBytes(bytes);
  if (header.v === 1) {
    if (!header.wrap) throw new AppError('VALIDATION_ERROR', 'رأس النسخة الاحتياطية تالف', 422);
    return { header, dataOffset };
  }
  if (header.v === 2) return { header, dataOffset };
  if (header.v === 3) {
    if (header.codec !== 'gzip' || !header.wrap || !Number.isInteger(header.rawBytes)) throw new AppError('VALIDATION_ERROR', 'رأس النسخة الاحتياطية تالف', 422);
    return { header, dataOffset };
  }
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

export function readBackupHeaderBytes(bytes: Uint8Array): { header: AnyBackupHeader; dataOffset: number } {
  const bad = (m: string): never => { throw new AppError('VALIDATION_ERROR', m, 422); };
  if (bytes.length < 12 || !MAGIC.every((b, i) => bytes[i] === b)) bad('الملف ليس نسخة احتياطية صالحة');
  const hlen = new DataView(bytes.buffer, bytes.byteOffset).getUint32(8, false);
  if (hlen < 2 || hlen > 64 * 1024) bad('رأس النسخة الاحتياطية تالف');
  if (bytes.length < 12 + hlen) bad('النسخة الاحتياطية ناقصة');
  let header: AnyBackupHeader;
  try { header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + hlen))) as AnyBackupHeader; } catch { return bad('رأس النسخة الاحتياطية تالف'); }
  if ((header.v !== 1 && header.v !== 2 && header.v !== 3) || header.kdf?.name !== 'scrypt' || !Number.isInteger(header.dbBytes)) bad('إصدار النسخة غير مدعوم');
  assertKdfPinned(header.kdf);
  return { header, dataOffset: 12 + hlen };
}

/** Wrong password → AES-GCM authentication fails. */
export async function unwrapKeyAsync(header: BackupHeader, password: string): Promise<Uint8Array> {
  try {
    const joined = concat(unb64(header.wrap.data), unb64(header.wrap.tag)); // WebCrypto wants tag appended
    const key = new Uint8Array(await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(header.wrap.iv) as Uint8Array<ArrayBuffer> }, await aesKey(await deriveAsync(password, header.kdf)), joined as Uint8Array<ArrayBuffer>));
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

/**
 * v3: the SAME data, gzipped BEFORE it is encrypted. Built, but OFF by default (see shared/backupWriter.ts).
 *
 * v2 stores the SQLCipher image as it is, and ciphertext does not compress (measured: gzip keeps 100% of it).
 * v3 therefore exports a PLAINTEXT image, gzips it (about 27% of its size on real shop data), and only then
 * seals the gzip stream with AES-256-GCM under scrypt(password) — the same KDF, salt and password rule as v2,
 * so the owner's password is still the only thing needed to restore.
 *
 *   "MSBAK001" | header length (uint32 BE) | header (JSON) | AES-256-GCM( gzip( plaintext image ) )
 *
 * Restore = decrypt, gunzip, ATTACH the plaintext image (KEY ''), copy its rows into the live db.
 * A v1/v2 reader cannot open a v3 file, so the Android app keeps writing v2 until the Windows app ships a
 * v3 reader: never write a file the other app cannot restore.
 */
export interface BackupHeaderV3 {
  v: 3; createdAt: string;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  codec: 'gzip';
  /** AES-256-GCM over the gzip stream; the stored payload is the ciphertext, the tag lives here. */
  wrap: { iv: string; tag: string };
  /** Size of the plaintext image before gzip (checked after inflating). */
  rawBytes: number;
  dbBytes: number; dbSha256: string;
  platform?: 'android' | 'pc'; schemaVersion?: number;
}

type GzipStreamCtor = new (format: 'gzip') => { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> };
const gzipCtor = (): GzipStreamCtor | undefined => (globalThis as unknown as { CompressionStream?: GzipStreamCtor }).CompressionStream;
const gunzipCtor = (): GzipStreamCtor | undefined => (globalThis as unknown as { DecompressionStream?: GzipStreamCtor }).DecompressionStream;

/** True when this runtime can gzip at all (a v3 file is only written when it can). */
export const hasGzip = (): boolean => typeof gzipCtor() === 'function' && typeof gunzipCtor() === 'function';

/** Bytes moved through one stage, for the card's progress bar (done of total). */
export type ByteProgress = (done: number, total: number) => void;
/** packBackupV3 runs two stages: 'pack' = gzip, 'seal' = AES-256-GCM. */
export type PackStage = 'pack' | 'seal';
export type PackProgress = (stage: PackStage, done: number, total: number) => void;
/** openBackupV3 runs two stages: 'open' = scrypt + decrypt, 'inflate' = gunzip. */
export type OpenStage = 'open' | 'inflate';
export type OpenProgress = (stage: OpenStage, done: number, total: number) => void;

/**
 * 2 MB slices, and a turn of the event loop between them.
 *
 * A single write of the whole 77.6 MB image into the CompressionStream left the WebView's JS thread inside one
 * task until the stream had taken everything, so the settings card could not repaint and the press read as a hang
 * (he reported exactly that on 1.0.124). Slicing costs nothing in size — deflate is streaming, and a write
 * boundary without a flush does not change the compressed bytes — and it lets the bar move while the work runs.
 * tests-android/backup-progress-proof.ts asserts the container is byte-identical to the one-shot write.
 */
const STREAM_CHUNK = 2 * 1024 * 1024;
const yieldToLoop = (): Promise<void> => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

async function streamAll(readable: ReadableStream<Uint8Array>, onProgress?: ByteProgress): Promise<Uint8Array<ArrayBuffer>> {
  const reader = readable.getReader();
  const chunks: Uint8Array[] = []; let size = 0; let sinceYield = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); size += value.length; sinceYield += value.length;
    onProgress?.(size, 0);
    if (sinceYield >= STREAM_CHUNK) { sinceYield = 0; await yieldToLoop(); }
  }
  const out = new Uint8Array(size); let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  onProgress?.(size, size);
  return out;
}

async function gzipBytes(input: Uint8Array<ArrayBuffer>, onProgress?: ByteProgress): Promise<Uint8Array<ArrayBuffer>> {
  const C = gzipCtor();
  if (!C) throw new AppError('VALIDATION_ERROR', 'الضغط غير متاح على هذا الجهاز', 422);
  const s = new C('gzip');
  const out = streamAll(s.readable);            // consume while writing, so a large image cannot deadlock on backpressure
  const w = s.writable.getWriter();
  const total = input.length;
  for (let at = 0; at < total; at += STREAM_CHUNK) {
    const end = Math.min(at + STREAM_CHUNK, total);
    await w.write(input.subarray(at, end));
    onProgress?.(end, total);
    if (end < total) await yieldToLoop();
  }
  if (total === 0) onProgress?.(0, 0);
  await w.close();
  return out;
}

async function gunzipBytes(input: Uint8Array<ArrayBuffer>, onProgress?: ByteProgress): Promise<Uint8Array<ArrayBuffer>> {
  const C = gunzipCtor();
  if (!C) throw new AppError('VALIDATION_ERROR', 'فك الضغط غير متاح على هذا الجهاز', 422);
  const s = new C('gzip');
  const out = streamAll(s.readable, onProgress);
  const w = s.writable.getWriter();
  const total = input.length;
  for (let at = 0; at < total; at += STREAM_CHUNK) {
    const end = Math.min(at + STREAM_CHUNK, total);
    await w.write(input.subarray(at, end));
    if (end < total) await yieldToLoop();
  }
  await w.close();
  return out;
}

/** Builds a v3 .msbak around a PLAINTEXT database image (already checkpointed, no key applied). */
export async function packBackupV3(a: { plainDbBytes: Uint8Array; password: string; kdf?: BackupHeaderV3['kdf']; now?: Date; schemaVersion?: number; onProgress?: PackProgress }): Promise<{ bytes: Uint8Array; header: BackupHeaderV3 }> {
  const kdf = a.kdf ?? makeV2Kdf();
  const packed = await gzipBytes(a.plainDbBytes as Uint8Array<ArrayBuffer>,
    a.onProgress ? (done, total) => a.onProgress!('pack', done, total) : undefined);
  a.onProgress?.('seal', 0, 1);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as Uint8Array<ArrayBuffer> }, await aesKey(await deriveAsync(a.password, kdf)), packed));
  a.onProgress?.('seal', 1, 1);
  const cipher = sealed.slice(0, -16);           // WebCrypto appends the tag; the header carries it, like v1
  const header: BackupHeaderV3 = {
    v: 3, createdAt: (a.now ?? new Date()).toISOString(), kdf, codec: 'gzip',
    wrap: { iv: b64(iv), tag: b64(sealed.slice(-16)) },
    rawBytes: a.plainDbBytes.length, dbBytes: cipher.length,
    dbSha256: [...sha256(cipher)].map((b) => b.toString(16).padStart(2, '0')).join(''),
    platform: 'android', ...(a.schemaVersion !== undefined ? { schemaVersion: a.schemaVersion } : {}),
  };
  const hb = utf8.encode(JSON.stringify(header));
  const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, hb.length, false);
  return { bytes: concat(MAGIC, len, hb, cipher), header };
}

/** Shape + integrity check for a v3 file: the password itself is proven by decrypting (openBackupV3). */
export function checkBackupV3(bytes: Uint8Array): { header: BackupHeaderV3; cipher: Uint8Array } {
  const { header, dataOffset } = readBackupHeaderAny(bytes);
  if (header.v !== 3) throw new AppError('VALIDATION_ERROR', 'هذه ليست نسخة مضغوطة (v3)', 422);
  const cipher = bytes.subarray(dataOffset);
  if (cipher.length !== header.dbBytes) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة أو ناقصة', 422);
  const hex = [...sha256(cipher)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== header.dbSha256) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة (فشل فحص السلامة)', 422);
  return { header, cipher: new Uint8Array(cipher) };
}

/** Wrong password → AES-GCM authentication fails; a damaged stream → gunzip or the size check fails. */
export async function openBackupV3(bytes: Uint8Array, password: string, onProgress?: OpenProgress): Promise<{ header: BackupHeaderV3; plainDbBytes: Uint8Array }> {
  const { header, cipher } = checkBackupV3(bytes);
  onProgress?.('open', 0, 1);                    // scrypt (N=2^15, pure JS) is most of this stage on a phone
  let packed: Uint8Array<ArrayBuffer>;
  try {
    const joined = concat(cipher, unb64(header.wrap.tag)); // WebCrypto wants the tag appended
    packed = new Uint8Array(await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(header.wrap.iv) as Uint8Array<ArrayBuffer> }, await aesKey(await deriveAsync(password, header.kdf)), joined as Uint8Array<ArrayBuffer>));
  } catch { throw new AppError('VALIDATION_ERROR', 'كلمة مرور النسخة الاحتياطية غير صحيحة', 422); }
  onProgress?.('open', 1, 1);
  let plain: Uint8Array<ArrayBuffer>;
  try {
    plain = await gunzipBytes(packed, onProgress ? (done, total) => onProgress('inflate', done, total === 0 ? header.rawBytes : total) : undefined);
  } catch { throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة (فشل فك الضغط)', 422); }
  if (plain.length !== header.rawBytes) throw new AppError('VALIDATION_ERROR', 'النسخة الاحتياطية تالفة (فشل فحص السلامة)', 422);
  return { header, plainDbBytes: plain };
}
