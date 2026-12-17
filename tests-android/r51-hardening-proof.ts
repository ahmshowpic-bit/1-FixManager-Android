/**
 * R51 hardening proof. Run from backend/: npx tsx ../tests-android/r51-hardening-proof.ts
 * KDF pinning (crafted headers refused before scrypt), real old-format samples still read, wrong-password throttle, quote escaping.
 */
import fs from 'node:fs';
import { assertKdfPinned, readBackupHeaderBytes, readBackupHeaderAny, checkBackupV2, deriveKeyHex, packBackupV2, makeV2Kdf } from '../backend/src/modules/settings/backupFormat.async';
import { q } from '../backend/src/modules/settings/backupCopy';
import { BackupAttemptGuard, WRONG_BACKUP_PASSWORD, sharedAttempts } from '../frontend/src/bridge/backupGuard';
import { AppError } from '../backend/src/core/errors';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
// Only a 422 counts as "refused". Anything else — a missing sample file, a typo — is the harness failing, not the guard
// passing, so it is re-thrown loudly instead of being counted as a refusal.
const throws = (f: () => unknown): boolean => {
  try { f(); return false; }
  catch (e) {
    if (e instanceof AppError) return e.status === 422;
    throw e;
  }
};
const SAMPLE = '/tmp/samples/android-R48-style-complete-SYNTHETIC-3000.msbak';
if (!fs.existsSync(SAMPLE)) {
  console.error(`FAIL the sample this proof crafts from is missing: ${SAMPLE}`);
  process.exit(1);
}
const salt16 = Buffer.alloc(16, 7).toString('base64');
const good = { name: 'scrypt' as const, N: 32768, r: 8, p: 1, salt: salt16 };

check('good kdf accepted', !throws(() => assertKdfPinned(good)));
for (const [n, k] of Object.entries({
  hugeN: { ...good, N: 2 ** 24 }, smallN: { ...good, N: 1000 }, notPow2: { ...good, N: 32767 }, r0: { ...good, r: 0 }, p0: { ...good, p: 0 },
  r9: { ...good, r: 9 }, p2: { ...good, p: 2 }, saltMissing: { ...good, salt: undefined }, salt15: { ...good, salt: Buffer.alloc(15).toString('base64') },
  salt17: { ...good, salt: Buffer.alloc(17).toString('base64') }, saltBad: { ...good, salt: '***not base64***' }, nameOther: { ...good, name: 'pbkdf2' }, strN: { ...good, N: '32768' },
})) check(`kdf refused: ${n}`, throws(() => assertKdfPinned(k as never)));
check('kdf refused: no kdf at all', throws(() => assertKdfPinned(undefined)));

// crafted file with a huge N: refused at header read AND at derive, immediately
const craft = (kdf: object): Uint8Array => {
  const base = new Uint8Array(fs.readFileSync('/tmp/samples/android-R48-style-complete-SYNTHETIC-3000.msbak'));
  const hlen = new DataView(base.buffer, base.byteOffset).getUint32(8, false);
  const h = JSON.parse(new TextDecoder().decode(base.subarray(12, 12 + hlen)));
  h.kdf = { ...h.kdf, ...kdf };
  const hb = new TextEncoder().encode(JSON.stringify(h));
  const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, hb.length, false);
  const out = new Uint8Array(12 + hb.length + (base.length - 12 - hlen));
  out.set(base.subarray(0, 8)); out.set(len, 8); out.set(hb, 12); out.set(base.subarray(12 + hlen), 12 + hb.length);
  return out;
};
const t0 = Date.now();
check('crafted N=2^24 file refused at header read', throws(() => readBackupHeaderBytes(craft({ N: 2 ** 24 }))));
check('crafted r=0 file refused', throws(() => readBackupHeaderAny(craft({ r: 0 }))));
check('crafted short salt refused', throws(() => checkBackupV2(craft({ salt: Buffer.alloc(8).toString('base64') }))));
check('derive refuses a bad kdf before scrypt', throws(() => deriveKeyHex('1234', { ...good, N: 2 ** 24 })));
check('all refusals instant', Date.now() - t0 < 1000, `${Date.now() - t0} ms`);

// real samples (R46/R47 tables-only, R48 complete) still open: header, integrity, key derivation
for (const f of ['android-R46R47-style-tables-only-SYNTHETIC-3000', 'android-R48-style-complete-SYNTHETIC-3000']) {
  const b = new Uint8Array(fs.readFileSync(`/tmp/samples/${f}.msbak`));
  const r = checkBackupV2(b);
  check(`sample ${f.slice(8, 20)} header + sha ok`, r.header.v === 2 && r.dbBytes.length === r.header.dbBytes);
  check(`sample ${f.slice(8, 20)} derives a key`, deriveKeyHex('1234', r.header.kdf).length === 64);
}
const fresh = makeV2Kdf(); check('a fresh backup kdf is accepted', !throws(() => assertKdfPinned(fresh)));
const pk = packBackupV2({ encryptedDbBytes: new Uint8Array(100), password: '1234', kdf: fresh });
check('a freshly packed v2 file reads back', readBackupHeaderAny(pk.bytes).header.v === 2);

// attempt throttle (fake clock)
let now = 1_000_000; const g = new BackupAttemptGuard(() => now);
const wrong = () => Promise.reject(new AppError('VALIDATION_ERROR', WRONG_BACKUP_PASSWORD, 422));
const outcome = async (f: () => Promise<unknown>) => { try { await f(); return 'ok'; } catch (e) { return (e as Error).message; } };
for (let i = 0; i < 4; i++) await outcome(() => g.run(wrong));
check('4 misses: still allowed to try', (await outcome(() => g.run(async () => 1))) === 'ok');
for (let i = 0; i < 5; i++) await outcome(() => g.run(wrong));
const blocked = await outcome(() => g.run(async () => 1));
check('success resets, then 5 misses block', blocked.startsWith('محاولات كثيرة'), blocked);
now += 31_000;
check('after 30 s allowed again', (await outcome(() => g.run(async () => 1))) === 'ok');
const g2 = new BackupAttemptGuard(() => now);
for (let i = 0; i < 9; i++) await outcome(() => g2.run(() => Promise.reject(new Error('disk full'))));
check('non-password errors never lock', (await outcome(() => g2.run(async () => 1))) === 'ok');
check('shared guard exists', sharedAttempts instanceof BackupAttemptGuard);

// quote escaping
check('q doubles quotes', q('a"b') === 'a""b' && q('x') === 'x' && q('"') === '""');
const evil = 'x"; DROP TABLE customers; --';
check('escaped name stays one identifier', `"${q(evil)}"` === '"x""; DROP TABLE customers; --"');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
