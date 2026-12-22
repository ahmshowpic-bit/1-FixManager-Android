/**
 * v3 backup proof at Node level, against the EXACT production code:
 *   backend/src/modules/settings/backupFormat.async.ts (packBackupV3 / checkBackupV3 / openBackupV3)
 *   shared/backupWriter.ts        (the writer flag: v3 is ON — the Windows reader ships in the same release)
 *   backend/src/modules/settings/backupCopy.ts (the export / restore steps AndroidBackupService runs)
 *
 * v3 = PLAINTEXT image -> gzip -> AES-256-GCM(scrypt(password)).
 * Restore = decrypt, gunzip, ATTACH the plaintext image with KEY '', copy its rows into the live db.
 * Device-native steps (plugin Filesystem, native SQLCipher) stay on the on-device checklist.
 * Run from backend/: npx tsx ../tests-android/backup-v3-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { packBackupV3, checkBackupV3, openBackupV3, readBackupHeaderAny, checkBackupV2, makeV2Kdf, deriveKeyHex, packBackupV2 } from '../backend/src/modules/settings/backupFormat.async';
import { userTables, prefixCreate, copyTablesInto, replaceMainFrom } from '../backend/src/modules/settings/backupCopy';
import { ANDROID_BACKUP_WRITER, canWriteV3 } from '../shared/backupWriter';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'msbak-v3-'));
const keyHex = (b: Uint8Array | Buffer) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const openKeyed = (p: string, hex: string): Database.Database => {
  const db = new Database(p);
  db.pragma("cipher = 'sqlcipher'");
  db.pragma(`key = "x'${hex}'"`);
  db.prepare('SELECT count(*) FROM sqlite_master').get();
  return db;
};
const message = (e: unknown) => (e as { message?: string }).message ?? '';
const ftsCount = (d: Database.Database, q: string) => (d.prepare('SELECT count(*) AS n FROM items_fts WHERE items_fts MATCH ?').get(q) as { n: number }).n;

// 0) THE FLAG: the phone writes v3 in the same build that ships the Windows reader. That is the condition the flag
//    sets for itself («flip it in the SAME release that ships the PC reader»), and this release is that one.
check('writer flag is v3: the phone writes the compressed container', ANDROID_BACKUP_WRITER === 'v3');
check('canWriteV3() is true in this runtime (gzip + WebCrypto present)', canWriteV3() === true);

// 1) A live db with real migrations and enough content that compression is measurable.
const livePath = path.join(tmp, 'live.db');
const liveKey = crypto.randomBytes(32);
const liveRaw = openDatabase({ path: livePath, key: liveKey });
migrate({ db: liveRaw.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: liveRaw.capabilities });
const live = new NodeADb(liveRaw.db);
liveRaw.db.prepare("INSERT INTO categories (name) VALUES ('قطع غيار')").run();
const addItem = liveRaw.db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity, search_text) VALUES (?,?,1,?,?,?,?)");
const addMove = liveRaw.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time) VALUES (?,?,'opening_balance',?)");
liveRaw.db.transaction(() => {
  for (let i = 0; i < 400; i++) {
    const name = `شاشة سامسونج A${100 + i}`;
    addItem.run(name, name, 90000 + i, 60000 + i, 3, name);
  }
  for (let i = 0; i < 2000; i++) addMove.run((i % 400) + 1, 1, 60000 + i);
})();
liveRaw.db.prepare("UPDATE settings SET value = ? WHERE key = 'shop_name'").run('"محل التست"');
liveRaw.db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('license_text', 'OLD-INSTALL-LICENSE', '2026-01-01T00:00:00Z'), ('license_last_seen_ms', '111', '2026-01-01T00:00:00Z')").run();

// 2) EXPORT, exactly as AndroidBackupService.exportDbImage(null) does it: an UNENCRYPTED image (ATTACH ... KEY '').
const password = 'backup-pass-123';
const imagePath = path.join(tmp, 'image.db');
await live.pragma('wal_checkpoint(TRUNCATE)');
await live.exec(`ATTACH DATABASE '${imagePath}' AS msbak_export KEY ''`);
await live.exec('PRAGMA msbak_export.journal_mode = DELETE'); // the image must be ONE file (same step as production)
const tables = await userTables(live);
for (const t of tables) await live.exec(prefixCreate(t.sql, 'msbak_export'));
await copyTablesInto(live, 'msbak_export', tables);
await live.exec('DETACH DATABASE msbak_export');
const image = new Uint8Array(fs.readFileSync(imagePath));
check('plaintext export is a real SQLite image (no SQLCipher header)', Buffer.from(image.subarray(0, 15)).toString('utf8') === 'SQLite format 3');
check('plaintext export holds the live rows', (() => { const d = new Database(imagePath); const n = (d.prepare('SELECT count(*) AS n FROM items').get() as { n: number }).n; d.close(); return n === 400; })());
check('plaintext export rebuilt the FTS5 index', ftsCount(new Database(imagePath), 'شاشة') === 400);

// 3) PACK: gzip first, then AES-256-GCM under scrypt(password).
const kdf = makeV2Kdf();
const { bytes, header } = await packBackupV3({ plainDbBytes: image, password, kdf, schemaVersion: 17 });
const readAny = readBackupHeaderAny(bytes); const read = readAny.header;
check('header reads as v3 with codec=gzip', read.v === 3 && (read as { codec?: string }).codec === 'gzip');
check('header records platform=android and the schema version', (read as { platform?: string }).platform === 'android' && (read as { schemaVersion?: number }).schemaVersion === 17);
check('header records the plaintext size and the stored payload size', header.rawBytes === image.length && header.dbBytes === bytes.length - readAny.dataOffset);
check('the stored file really is smaller (compression happened)', header.dbBytes < image.length * 0.8, `${header.dbBytes} of ${image.length} bytes`);
check('payload is ciphertext, not the plain image', !Buffer.from(bytes.subarray(bytes.length - header.dbBytes)).includes(Buffer.from('SQLite format 3')));
const chk = checkBackupV3(bytes);
check('checkBackupV3 passes (size + sha256)', chk.cipher.length === header.dbBytes);

// 4) The compatibility claim in the flag: a v1/v2 reader CANNOT open a v3 file.
let v2ReaderRefuses = false;
try { checkBackupV2(bytes); } catch (e) { v2ReaderRefuses = message(e).includes('v2'); }
check('the current v2 reader refuses a v3 file (this is why the flag stays off)', v2ReaderRefuses);

// 5) OPEN: right password gives back the image byte for byte; wrong password and damage are refused.
const opened = await openBackupV3(bytes, password);
check('right password returns the image byte for byte', opened.plainDbBytes.length === image.length && opened.plainDbBytes.every((b, i) => b === image[i]));
let wrongPassword = false;
try { await openBackupV3(bytes, 'wrong-password'); } catch (e) { wrongPassword = message(e) === 'كلمة مرور النسخة الاحتياطية غير صحيحة'; }
check('wrong password is refused with the app wording', wrongPassword);
const tampered = new Uint8Array(bytes); tampered[tampered.length - 50] ^= 1;
let tamperRejected = false;
try { await openBackupV3(tampered, password); } catch (e) { tamperRejected = message(e).includes('تالفة'); }
check('a tampered payload is refused (GCM authentication)', tamperRejected);
let truncatedRejected = false;
try { checkBackupV3(bytes.subarray(0, bytes.length - 10)); } catch (e) { truncatedRejected = message(e).includes('ناقصة'); }
check('a truncated file is refused', truncatedRejected);
const v4 = new Uint8Array(bytes); // a header from a future build must not be guessed at
const hdrLen = new DataView(v4.buffer, v4.byteOffset).getUint32(8, false);
const hdrJson = JSON.parse(new TextDecoder().decode(v4.subarray(12, 12 + hdrLen)));
v4.set(new TextEncoder().encode(JSON.stringify({ ...hdrJson, v: 4 })), 12);
let v4Rejected = false;
try { readBackupHeaderAny(v4); } catch (e) { v4Rejected = message(e).includes('غير مدعوم'); }
check('an unknown container version is refused', v4Rejected);

// 6) RESTORE into a differently-keyed live db holding different content: ATTACH the plaintext image with KEY ''.
const live2Path = path.join(tmp, 'live2.db');
const live2Key = crypto.randomBytes(32);
const live2Raw = openDatabase({ path: live2Path, key: live2Key });
migrate({ db: live2Raw.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: live2Raw.capabilities });
const live2 = new NodeADb(live2Raw.db);
live2Raw.db.prepare("INSERT INTO categories (name) VALUES ('قديم')").run();
live2Raw.db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, quantity) VALUES ('بطارية قديمة', 'بطارية قديمة', 1, 100, 1)").run();
live2Raw.db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('license_text', 'THIS-DEVICE-LICENSE', '2026-11-24T00:00:00Z'), ('license_last_seen_ms', '999', '2026-11-24T00:00:00Z')").run();
const restorePath = path.join(tmp, 'restore.db');
fs.writeFileSync(restorePath, Buffer.from(opened.plainDbBytes));
await live2.exec(`ATTACH DATABASE '${restorePath}' AS msbak_restore KEY ''`);
await replaceMainFrom(live2, 'msbak_restore', await userTables(live2, 'msbak_restore'));
await live2.exec('DETACH DATABASE msbak_restore');
const restored = live2Raw.db.prepare('SELECT count(*) AS n FROM items').get() as { n: number };
const setting = (k: string) => (live2Raw.db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | undefined)?.value;
check('restore replaces the live content with the backup image', restored.n === 400);
check('restore keeps THIS device license (backup license is not copied in)', setting('license_text') === 'THIS-DEVICE-LICENSE' && setting('license_last_seen_ms') === '999');
check('restore still restores business settings', setting('shop_name') === '"محل التست"');
check('restored FTS5 index searchable', ftsCount(live2Raw.db, 'شاشة') === 400);
live2Raw.db.close();
check('restored live db still opens with ITS OWN device key', (() => {
  try { const d = openKeyed(live2Path, keyHex(live2Key)); d.prepare('SELECT count(*) FROM items').get(); d.close(); return true; } catch { return false; }
})());

// 7) REGRESSION: v2 is still what the app writes, and it still round-trips through the same file layout.
const v2kdf = makeV2Kdf();
const v2key = deriveKeyHex(password, v2kdf);
const v2imagePath = path.join(tmp, 'image2.db');
await live.exec(`ATTACH DATABASE '${v2imagePath}' AS msbak_export KEY "x'${v2key}'"`);
await live.exec('PRAGMA msbak_export.journal_mode = DELETE');
for (const t of tables) await live.exec(prefixCreate(t.sql, 'msbak_export'));
await copyTablesInto(live, 'msbak_export', tables);
await live.exec('DETACH DATABASE msbak_export');
const v2 = packBackupV2({ encryptedDbBytes: new Uint8Array(fs.readFileSync(v2imagePath)), password, kdf: v2kdf });
check('v2 pack still reads as v2', readBackupHeaderAny(v2.bytes).header.v === 2 && checkBackupV2(v2.bytes).dbBytes.length > 0);
check('v2 file is larger than the v3 file for the same data', v2.bytes.length > bytes.length, `v2 ${v2.bytes.length} vs v3 ${bytes.length}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
