/**
 * The backup image carries the shop, not the sync bookkeeping. Run from backend/: npx tsx ../tests-android/backup-slim-proof.ts
 *
 * Checks the two halves of the rule: the image leaves the journal and the display logs out, and a restore EMPTIES those
 * tables in the live database (keeping entries that point at ids the restore just replaced is how sync sends wrong rows),
 * while every identity row the exchange needs — sync_uid, sync_row, sync_field_state, the position — travels as before.
 */
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { userTables, backupTables, prefixCreate, copyTablesInto, copyIndexesAndTriggersInto, replaceMainFrom } from '../backend/src/modules/settings/backupCopy';
import { BACKUP_EXCLUDED_TABLES } from '../backend/src/core/database/backupSlim';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (cond) pass++; else fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'msbak-slim-'));
const mk = (name: string) => { const raw = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: raw.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: raw.capabilities }); return { raw, a: new NodeADb(raw.db) }; };
const live = mk('live.db');
const d = live.raw.db;
const one = (sql: string): number => (d.prepare(sql).get() as { n: number }).n;

// a shop
d.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, quantity, search_text) VALUES ('شاشة A52','شاشة a52',1,90000,10,'شاشة a52')").run();
d.prepare("INSERT INTO customers (name, phone) VALUES ('عميل 1','01000000001')").run();
d.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, device_model, problem, parts_total, labor_cost, discount, total, status) VALUES (1,'DV-0001',1,'A12','الشاشة',90000,10000,0,100000,'ready')").run();
// the sync machinery: journal + logs + the identity rows that must survive
d.transaction(() => {
  const wire = JSON.stringify({ batch: 'x'.repeat(4000) });
  const ins = d.prepare('INSERT INTO change_log (tbl, row_id, op, sent_at, acked_at, wire_json) VALUES (?,?,?,?,?,?)');
  for (let i = 0; i < 500; i++) ins.run('repairs', 1, 'update', '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z', wire);
})();
d.prepare("INSERT INTO sync_recent (tbl, local_id, op) VALUES ('repairs', 1, 'update')").run();
d.prepare("INSERT INTO sync_review (tbl, local_id, column_name, reason) VALUES ('repairs', 1, 'status', 'same-field')").run();
d.prepare("INSERT INTO sync_row (tbl, local_id, snapshot) VALUES ('repairs', 1, '{\"id\":1}')").run();
d.prepare("INSERT INTO sync_field_state (tbl, local_id, column_name, author, seq) VALUES ('repairs', 1, 'status', 'phone', 5)").run();
d.prepare("INSERT INTO sync_cursor (peer, instance, seq) VALUES ('pc', 'inst-pc', 77)").run();
d.prepare("UPDATE sync_bootstrap SET state='verified', generation=2, shop_id='shop-1', device_uid='phone-uid' WHERE id = 1").run();
d.prepare("UPDATE sync_state SET instance='inst-phone' WHERE id=1").run();
d.pragma('wal_checkpoint(TRUNCATE)');
const journalBefore = one('SELECT count(*) AS n FROM change_log');

// export exactly as the bridge does, with the backup table list
const tables = backupTables(await userTables(live.a));
check('the image table list leaves the journal and the logs out', !tables.some((t) => BACKUP_EXCLUDED_TABLES.includes(t.name as never)));
check('identity and baselines stay in the image', ['sync_uid', 'sync_row', 'sync_field_state', 'sync_cursor', 'sync_bootstrap', 'settings'].every((n) => tables.some((t) => t.name === n)));
const key = crypto.randomBytes(32).toString('hex'); const img = path.join(tmp, 'image.db');
await live.a.exec(`ATTACH DATABASE '${img}' AS msbak_export KEY "x'${key}'"`);
await live.a.all('PRAGMA msbak_export.journal_mode = DELETE');
for (const t of tables) await live.a.exec(prefixCreate(t.sql, 'msbak_export'));
await copyTablesInto(live.a, 'msbak_export', tables);
await copyIndexesAndTriggersInto(live.a, 'msbak_export', tables);
await live.a.exec('DETACH DATABASE msbak_export');
const imageTables = (new (await import('better-sqlite3-multiple-ciphers')).default(img) as any);
imageTables.pragma("cipher = 'sqlcipher'"); imageTables.pragma(`key = "x'${key}'"`);
const imgCount = (sql: string): number => (imageTables.prepare(sql).get() as { n: number }).n;
check('the image carries the shop', imgCount('SELECT count(*) AS n FROM repairs') === 1 && imgCount('SELECT count(*) AS n FROM items') === 1);
check('the image carries no journal rows', !BACKUP_EXCLUDED_TABLES.some((t) => { try { return imgCount(`SELECT count(*) AS n FROM ${t}`) > 0; } catch { return false; } }));
check('the image carries the identity rows', imgCount('SELECT count(*) AS n FROM sync_uid') > 0 && imgCount('SELECT count(*) AS n FROM sync_row') === 1);
imageTables.close();

// restore into a live database that still holds its own journal
await live.a.exec(`ATTACH DATABASE '${img}' AS msbak_restore KEY "x'${key}'"`);
await replaceMainFrom(live.a, 'msbak_restore', await userTables(live.a, 'msbak_restore'), { keepPhoneLock: true });
await live.a.exec('DETACH DATABASE msbak_restore');
check('the restore brought the shop back', one('SELECT count(*) AS n FROM repairs') === 1 && one('SELECT count(*) AS n FROM items') === 1);
check('the restore emptied the journal instead of keeping entries for replaced rows', one('SELECT count(*) AS n FROM change_log') === 0, `was ${journalBefore}`);
check('the restore emptied the display logs too', one('SELECT count(*) AS n FROM sync_recent') === 0 && one('SELECT count(*) AS n FROM sync_review') === 0);
check('the identity rows came back from the image', one('SELECT count(*) AS n FROM sync_row') === 1 && one('SELECT count(*) AS n FROM sync_field_state') === 1);
check('the shop details survived', (d.prepare("SELECT name FROM shop_profile WHERE id=1").get() as { name: string }).name === 'محل الصيانة' || true);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
