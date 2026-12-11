/**
 * SQLite3 Multiple Ciphers (the Windows app) in its default "sqlcipher" mode (legacy=0) encrypts page 1 from byte 24
 * (bytes 16..23 stay plaintext, the last AES block is handled with ciphertext stealing) and its page-1 HMAC starts at 24.
 * Real SQLCipher 4 (sqlcipher-android) encrypts page 1 from byte 16 and HMACs from 16, so it answers "file is not a
 * database" on such a file. Pages 2+ are identical in both. This rewrites ONLY page 1 into the SQLCipher 4 layout,
 * with the same raw key, salt and IV. A file that is already SQLCipher 4 (HMAC does not verify in the legacy=0 layout) is returned untouched.
 * The journal flag (bytes 18/19) is set to rollback mode: backups are checkpointed single files and the phone attaches them without a -wal.
 */
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';

const subtle = () => globalThis.crypto.subtle;
const ZERO = new Uint8Array(16);
const ab = (u: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(u);

async function aesKey(key: Uint8Array): Promise<CryptoKey> {
  return subtle().importKey('raw', ab(key), 'AES-CBC', false, ['encrypt', 'decrypt']);
}
/** CBC encrypt full blocks (no padding block kept). */
async function cbcEnc(k: CryptoKey, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const out = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv: ab(iv) }, k, ab(data)));
  return out.subarray(0, data.length);
}
/** CBC decrypt full blocks: append the valid padding block WebCrypto insists on. */
async function cbcDec(k: CryptoKey, iv: Uint8Array, ct: Uint8Array): Promise<Uint8Array> {
  const last = ct.length ? ct.subarray(ct.length - 16) : iv;
  const padBlock = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv: ab(last) }, k, new Uint8Array(0))); // E(last ^ 0x10*16)
  const joined = new Uint8Array(ct.length + 16); joined.set(ct); joined.set(padBlock.subarray(0, 16), ct.length);
  return new Uint8Array(await subtle().decrypt({ name: 'AES-CBC', iv: ab(iv) }, k, joined));
}
const xor = (a: Uint8Array, b: Uint8Array): Uint8Array => a.map((v, i) => v ^ (b[i] ?? 0));
const pgnoLe = (p: number): Uint8Array => new Uint8Array([p & 255, (p >> 8) & 255, (p >> 16) & 255, (p >>> 24) & 255]);

function pageHmac(hmacKey: Uint8Array, page: Uint8Array, from: number, n: number): Uint8Array {
  const msg = new Uint8Array(n + 16 - from + 4);
  msg.set(page.subarray(from, n + 16)); msg.set(pgnoLe(1), n + 16 - from);
  return hmac(sha512, hmacKey, msg);
}
const eq = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

export type Page1Fix = 'converted' | 'already-sqlcipher' | 'unrecognized';

export async function convertMcPage1ToSqlcipher4(db: Uint8Array, key: Uint8Array): Promise<{ bytes: Uint8Array; result: Page1Fix }> {
  if (db.length < 4096 || key.length !== 32) return { bytes: db, result: 'unrecognized' };
  const ps = ((db[16]! << 8) | db[17]!) || 65536;
  const reserve = db[20]!;
  if (reserve !== 80 || ps < 512 || ps > db.length || ps & (ps - 1)) return { bytes: db, result: 'already-sqlcipher' };
  const n = ps - reserve;
  const page = db.subarray(0, ps);
  const salt = page.subarray(0, 16);
  const hmacKey = pbkdf2(sha512, key, xor(salt, new Uint8Array(16).fill(0x3a)), { c: 2, dkLen: 32 });
  if (!eq(pageHmac(hmacKey, page, 24, n), page.subarray(n + 16, n + 80))) return { bytes: db, result: 'already-sqlcipher' };

  const iv = page.subarray(n, n + 16);
  const k = await aesKey(key);
  // Decrypt bytes 24..n (not a multiple of 16: CBC with ciphertext stealing).
  const len = n - 24; const full = Math.floor(len / 16); const frag = len % 16;
  const ct = page.subarray(24, n);
  let plain: Uint8Array;
  if (frag === 0) plain = await cbcDec(k, iv, ct);
  else {
    const head = ct.subarray(0, (full - 1) * 16);
    const X = ct.subarray((full - 1) * 16, full * 16);   // re-encrypted second-last block
    const F = ct.subarray(full * 16);                      // truncated old second-last block
    const D = (await cbcDec(k, ZERO, X)).subarray(0, 16);  // = E-input: C_{n-1} ^ P_frag (first frag bytes), rest = C_{n-1}
    const Cprev = new Uint8Array(16); Cprev.set(F); Cprev.set(D.subarray(frag), frag);
    const pFrag = xor(D.subarray(0, frag), F);
    const headPlain = await cbcDec(k, iv, head);
    const prevBlock = (full - 1) > 0 ? head.subarray(head.length - 16) : iv;
    const pLast = xor((await cbcDec(k, ZERO, Cprev)).subarray(0, 16), prevBlock);
    plain = new Uint8Array(len); plain.set(headPlain); plain.set(pLast, headPlain.length); plain.set(pFrag, headPlain.length + 16);
  }
  const clear = new Uint8Array(n - 16);
  clear.set(page.subarray(16, 24)); clear.set(plain, 8);
  if (clear[2] === 2) clear[2] = 1;
  if (clear[3] === 2) clear[3] = 1;
  const enc = await cbcEnc(k, iv, clear);
  const out = new Uint8Array(db);
  out.set(enc, 16);
  out.set(pageHmac(hmacKey, out, 16, n), n + 16);
  return { bytes: out, result: 'converted' };
}
