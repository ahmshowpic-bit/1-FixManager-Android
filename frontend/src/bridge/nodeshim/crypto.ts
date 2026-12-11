/**
 * Minimal sync node:crypto surface for the Android WebView bundle.
 * randomBytes / sha256 / timingSafeEqual are real (WebCrypto RNG + @noble/hashes);
 * scryptSync is real (@noble/hashes, pure JS) for PIN hashing; stream ciphers are not
 * available in-process (backup adapters live outside the bundle path that needs them).
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { scrypt } from '@noble/hashes/scrypt.js';

const HEX = '0123456789abcdef';
export function bytesToHex(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += HEX[b[i]! >> 4]! + HEX[b[i]! & 15]!;
  return s;
}
const b64 = (b: Uint8Array): string => { let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!); return btoa(s); };

/** Uint8Array with node Buffer's toString('hex'|'base64'|'utf8') — covers every call site in scope. */
export class Bytes extends Uint8Array {
  override toString(enc?: string): string {
    if (enc === 'hex') return bytesToHex(this);
    if (enc === 'base64') return b64(this);
    return new TextDecoder().decode(this);
  }
}

export function bytesFrom(data: Uint8Array | number[] | string, enc?: string): Bytes {
  if (typeof data === 'string') {
    if (enc === 'hex') { const a = new Bytes(data.length / 2); for (let i = 0; i < a.length; i++) a[i] = parseInt(data.slice(i * 2, i * 2 + 2), 16); return a; }
    if (enc === 'base64') { const s = atob(data); const a = new Bytes(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; }
    return new Bytes(new TextEncoder().encode(data));
  }
  return new Bytes(data as ArrayLike<number>);
}

const u8 = (d: unknown): Uint8Array =>
  d instanceof Uint8Array ? d : typeof d === 'string' ? new TextEncoder().encode(d) : new Uint8Array(d as ArrayBuffer);

export function randomBytes(n: number): Bytes {
  const b = new Bytes(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

export function createHash(algo: string) {
  if (algo !== 'sha256') throw new Error(`bridge crypto: unsupported hash ${algo}`);
  const h = sha256.create();
  return {
    update(d: unknown) { h.update(u8(d)); return this; },
    digest(enc?: string) { const out = new Bytes(h.digest()); return enc ? out.toString(enc) : out; },
  };
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) throw new Error('bridge crypto: timingSafeEqual length mismatch');
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export function scryptSync(secret: string, salt: Uint8Array, keylen: number, opts?: { N?: number; r?: number; p?: number }): Bytes {
  return new Bytes(scrypt(secret, salt, { N: opts?.N ?? 16384, r: opts?.r ?? 8, p: opts?.p ?? 1, dkLen: keylen }));
}

const noStream = (): never => { throw new Error('bridge crypto: stream ciphers are not available in the Android bundle'); };
export const createCipheriv = noStream;
export const createDecipheriv = noStream;

export default { randomBytes, createHash, timingSafeEqual, scryptSync, createCipheriv, createDecipheriv };
