/**
 * Restore of a REAL PC (v1, schema 17) backup sample into an Android (schema 18) live db, through the same code as the app:
 * extractBackupBytes -> ATTACH with the unwrapped key -> replaceMainFrom(keepPhoneLock).
 * Sample: fixtures/pc-sample-1234.msbak (dummy data, password 1234), made by the Windows build.
 * Run from backend/:  npx tsx ../tests-android/pc-sample-restore.ts
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { extractBackupBytes, readBackupHeaderBytes } from '../backend/src/modules/settings/backupFormat.async';
import { convertMcPage1ToSqlcipher4 } from '../backend/src/modules/settings/sqlcipherCompat';
import { userTables, replaceMainFrom } from '../backend/src/modules/settings/backupCopy';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' - ' + extra : ''}`); cond ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-sample-'));
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const sample = new Uint8Array(fs.readFileSync(path.join(process.cwd(), '../tests-android/fixtures/pc-sample-1234.msbak')));

let wrong = false;
try { await extractBackupBytes(sample, '9999'); } catch { wrong = true; }
check('wrong password is refused (GCM auth)', wrong);
const x = await extractBackupBytes(sample, '1234');
check('right password unwraps the key and the sha256 matches', x.key.length === 32 && x.header.v === 1);
// x.dbBytes is page-1-converted for real SQLCipher (sqlcipher-android). The Node harness reads with SQLite3MC (legacy=0), so it
// attaches the ORIGINAL bytes; the converted layout was verified against real SQLCipher 4.12 (python sqlcipher3) when it was written.
const origDb = new Uint8Array(sample.subarray(readBackupHeaderBytes(sample).dataOffset));
check('page 1 is rewritten to the SQLCipher 4 layout, pages 2+ untouched', x.dbBytes.length === origDb.length && Buffer.compare(Buffer.from(x.dbBytes.subarray(4096)), Buffer.from(origDb.subarray(4096))) === 0 && Buffer.compare(Buffer.from(x.dbBytes.subarray(0, 4096)), Buffer.from(origDb.subarray(0, 4096))) !== 0);
check('conversion is idempotent (already SQLCipher 4 stays as is)', (await convertMcPage1ToSqlcipher4(x.dbBytes, x.key)).result === 'already-sqlcipher');
check('original bytes convert to the same result', (await convertMcPage1ToSqlcipher4(origDb, x.key)).result === 'converted');
const img = path.join(tmp, 'pc.db'); fs.writeFileSync(img, origDb);

const raw = openDatabase({ path: path.join(tmp, 'live.db'), key: crypto.randomBytes(32) });
migrate({ db: raw.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: raw.capabilities });
const live = new NodeADb(raw.db);
raw.db.prepare("INSERT INTO settings (key, value) VALUES ('license_text','PHONE-LIC'),('pin_hash','PHONE-PIN'),('pin_recovery_hash','PHONE-REC')").run();
raw.db.prepare("INSERT INTO repair_photos (repair_id, file_name) VALUES (7, 'phone-photo.jpg')").run();
raw.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('shop_name','محل الموبايل')").run();

await live.exec(`ATTACH DATABASE '${img}' AS msbak_restore KEY "x'${hex(x.key)}'"`);
const tables = await userTables(live, 'msbak_restore');
await replaceMainFrom(live, 'msbak_restore', tables, { keepPhoneLock: true });
await live.exec('DETACH DATABASE msbak_restore');

const n = (t: string) => (raw.db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
const s = (k: string) => (raw.db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | undefined)?.value;
check('PC rows came across (1 customer, 1 item)', n('customers') === 1 && n('items') === 1);
check('shop name comes from the PC backup', s('shop_name') !== '"محل الموبايل"' && s('shop_name') !== 'محل الموبايل', String(s('shop_name')));
check('license stays this phone\'s', s('license_text') === 'PHONE-LIC');
check('phone app lock stays', s('pin_hash') === 'PHONE-PIN' && s('pin_recovery_hash') === 'PHONE-REC');
check('repair_photos cleared (image has no such table)', n('repair_photos') === 0);
check('schema_migrations still at 18 (phone)', (raw.db.prepare('SELECT max(version) v FROM schema_migrations').get() as { v: number }).v === 18);
check('foreign keys consistent', raw.db.prepare('PRAGMA foreign_key_check').all().length === 0);
// Same-version image with a DIFFERENT ledger (names like "core", other checksum): the phone's ledger must stay untouched.
const img2 = path.join(tmp, 'pc2.db'); fs.writeFileSync(img2, origDb);
const Database = (await import('better-sqlite3-multiple-ciphers')).default;
const p2 = new Database(img2); p2.pragma("cipher='sqlcipher'"); p2.pragma(`key="x'${hex(x.key)}'"`);
p2.prepare("INSERT INTO schema_migrations (version, name, checksum) VALUES (18, 'core', 'WINDOWS-018-OTHER-CHECKSUM')").run();
p2.prepare("UPDATE schema_migrations SET name='core', checksum='other' WHERE version=1").run(); p2.close();
const before = JSON.stringify(raw.db.prepare('SELECT version,name,checksum FROM schema_migrations ORDER BY version').all());
await live.exec(`ATTACH DATABASE '${img2}' AS msbak_restore KEY "x'${hex(x.key)}'"`);
await replaceMainFrom(live, 'msbak_restore', await userTables(live, 'msbak_restore'), { keepPhoneLock: true });
await live.exec('DETACH DATABASE msbak_restore');
check('phone schema_migrations ledger untouched by an image with its own ledger (names/checksums differ)', JSON.stringify(raw.db.prepare('SELECT version,name,checksum FROM schema_migrations ORDER BY version').all()) === before);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
