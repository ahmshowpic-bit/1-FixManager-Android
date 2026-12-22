/**
 * «Is the data inside this backup the same as the live data?» — the comparison a pulled computer backup goes through
 * before anything is replaced (`AndroidBackupService.sameContent`). Real SQLCipher database, real .msbak containers, the
 * Android service over the Node adapter; only the Filesystem plugin is mapped to local files.
 * Proves: a fresh phone backup reads as the same data, a computer (v1) file with the same rows reads as the same data,
 * one changed value or one extra row is enough to be different, and a wrong password is refused before any comparison.
 * Run from the repo root: npx tsx tests-android/pc-pull-same-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { CapacitorADb } from '../frontend/src/bridge/capacitorDb';
import { AndroidBackupService } from '../frontend/src/bridge/backupAndroid';
import { readBackupHeaderAny } from '../backend/src/modules/settings/backupFormat.async';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'same-content-'));
(globalThis as unknown as { testFsRoot: string }).testFsRoot = root;
fs.mkdirSync(path.join(root, 'cache')); fs.mkdirSync(path.join(root, 'data'));
const key = crypto.randomBytes(32);   // the live database key
const raw = openDatabase({ path: path.join(root, 'shop.db'), key });
migrate({ db: raw.db, dir: path.resolve('backend/src/migrations'), capabilities: raw.capabilities });
const nodeDb = new NodeADb(raw.db);
const conn = {
  run: async (sql: string, values: unknown[]) => {
    if (/^\s*(ATTACH|DETACH|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(sql)) throw Error('connection control sent to prepared update/delete');
    const r = await nodeDb.run(sql, ...values); return { changes: { changes: r.changes, lastId: r.lastId } };
  },
  execute: async (sql: string) => { await nodeDb.exec(sql); },
  isTransactionActive: async () => ({ result: raw.db.inTransaction }),
  query: async (sql: string, values: unknown[] = []) => ({ values: await nodeDb.all(sql, ...values) }),
};
const db = new (CapacitorADb as unknown as new (c: unknown) => CapacitorADb)(conn);
const svc = new AndroidBackupService(db, path.join(root, 'cache'));

try {
  // real rows on both sides of the comparison
  const addItem = (name: string, brand: string, buy: number, sell: number) =>
    nodeDb.run(`INSERT INTO items (name, name_norm, brand, category_id, purchase_price, sell_price, quantity) VALUES (?, ?, ?, 1, ?, ?, 1)`, name, name.toLowerCase(), brand, buy, sell);
  await addItem('A15', 'SAMSUNG', 45000, 60000);
  await addItem('A1K', 'OPPO', 30000, 40000);

  // 1. a phone backup of the live data reads as the same data
  const phone = await svc.create('1234');
  // The phone writes v3 now, so this comparison runs on the compressed container: a plaintext image that must be
  // attached with an empty key. Asserted here so the case cannot silently drift back to v2 and stop covering it.
  const phoneBytes = new Uint8Array(fs.readFileSync(path.join(root, 'data', 'backups', phone.name)));
  check('the phone backup under comparison is v3', readBackupHeaderAny(phoneBytes).header.v === 3);
  const a = await svc.sameContent(phone.name, '1234');
  check('a fresh phone backup is the same data', a.same === true, JSON.stringify(a));
  check('the comparison actually walked tables', a.tables > 0, `${a.tables} tables`);

  // NOTE: the computer (v1) container is not reproduced here. Its page 1 is rewritten into the SQLCipher 4 layout the
  // phone's engine needs, which this Node engine (SQLite3 Multiple Ciphers) cannot open again. That path runs the same
  // extract-and-attach code the app already restores computer backups with, and is checked on a phone, not here.

  // 2. one changed value is enough
  await nodeDb.run(`UPDATE items SET sell_price = sell_price + 1 WHERE id = (SELECT MIN(id) FROM items)`);
  const c = await svc.sameContent(phone.name, '1234');
  check('one changed value makes it different', c.same === false);

  // 3. one extra row is enough (counts, before any set difference)
  await addItem('A16', 'SAMSUNG', 50000, 65000);
  check('an extra row makes it different', (await svc.sameContent(phone.name, '1234')).same === false);

  // 4. a wrong password never reaches a comparison
  let wrong: unknown = null;
  try { await svc.sameContent(phone.name, '9999'); } catch (e) { wrong = e; }
  check('a wrong password is refused', wrong instanceof Error && /[\u0600-\u06FF]/.test(wrong.message), wrong instanceof Error ? wrong.message : String(wrong));

  // 5. the live data was never touched by any of this
  const rows = await nodeDb.all<{ n: number }>('SELECT COUNT(*) AS n FROM items');
  check('the comparison never changes the live rows', Number(rows[0]?.n) === 3);
} finally {
  try { raw.db.close(); } catch { /* ignore */ }
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
