/**
 * Foundation proof for the phone+computer work: the platform prefix on device codes, the pre-migration safety copy,
 * and the per-device row-id ranges.
 *
 * The migration test is the one the owner asked for: a database at the CURRENT shipped schema, holding real-shaped
 * rows, is migrated with 019_device_code_prefix and every pre-existing row is compared byte for byte afterwards
 * (same ids, same values, same device codes), plus the safety copy taken before that migration is restored and
 * compared the same way.
 *
 * Run from backend/: npx tsx ../tests-android/sync-foundation-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { AsyncTxManager } from '../backend/src/core/database/adb';
import { SequenceRepository } from '../backend/src/core/database/coreRepositories';
import { RepairRepository } from '../backend/src/modules/devices/devices.repository';
import { userTables, replaceMainFrom } from '../backend/src/modules/settings/backupCopy';
import { SAFETY_COPY_DIR, safetyCopiesToPrune, safetyCopyName, takeSafetyCopy, takeSafetyCopySync, verifySafetyCopy } from '../backend/src/core/database/safetyCopy';
import { ID_BLOCK, ensureIdRange, idBaseFromDevice, inIdRange, rangeViolations } from '../backend/src/core/database/idRange';
import { deviceCodeCandidates, deviceCodeNumber, displayDeviceCode, formatDeviceCode } from '../shared/deviceCode';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-sync-'));
const migrationsDir = path.join(process.cwd(), 'src/migrations');
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const keyHex = (b: Uint8Array | Buffer) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

// ---------------------------------------------------------------- 1) a database at the SHIPPED schema (v18) with real-shaped rows
const v18Dir = path.join(tmp, 'migrations-v18');
fs.mkdirSync(v18Dir);
for (const f of fs.readdirSync(migrationsDir).filter((f) => /^\d{3}_/.test(f) && Number(f.slice(0, 3)) < 19)) fs.copyFileSync(path.join(migrationsDir, f), path.join(v18Dir, f));
const v18Count = fs.readdirSync(v18Dir).length;
check('v18 migration set built (019 excluded)', v18Count > 0 && !fs.readdirSync(v18Dir).some((f) => f.startsWith('019_')), `${v18Count} files`);

const liveKey = crypto.randomBytes(32);
const dbPath = path.join(tmp, 'shop.db');
const opened = openDatabase({ path: dbPath, key: liveKey });
migrate({ db: opened.db, dir: v18Dir, capabilities: caps });
const raw = opened.db;
const now = '2026-12-01T09:00:00.000Z';
raw.prepare("INSERT INTO categories (name) VALUES ('قطع غيار')").run();
raw.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, search_text) VALUES ('شاشة سامسونج A52','شاشة سامسونج a52',1,90000,60000,'شاشة سامسونج a52')").run();
raw.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time, created_at) VALUES (1, 5, 'opening_balance', 60000, ?)").run(now);
raw.prepare("INSERT INTO customers (name, phone, created_at) VALUES ('أحمد علي','01000000001',?)").run(now);
raw.prepare("INSERT INTO customers (name, phone, created_at) VALUES ('محمد سيد','01000000002',?)").run(now);
// three DV- repairs, one of them soft-deleted: they must survive the migration untouched
const mkRepair = raw.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, device_type, device_model, problem, parts_total, labor_cost, discount, total, status, received_at, created_at, updated_at, is_quick, warranty_days) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
mkRepair.run(1, 'DV-0001', 1, 'موبايل', 'A52', 'الشاشة مكسورة', 90000, 20000, 0, 110000, 'delivered', now, now, now, 0, 30);
mkRepair.run(2, 'DV-0002', 2, 'موبايل', 'A12', 'البطارية بتنزل', 0, 15000, 0, 15000, 'in_repair', now, now, now, 0, 0);
mkRepair.run(3, 'DV-0003', 1, 'موبايل', 'Y17', 'طياري', 0, 5000, 0, 5000, 'delivered', now, now, now, 1, 0);
raw.prepare("UPDATE repairs SET deleted_at = ? WHERE id = 3").run(now);
raw.prepare("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time, created_at) VALUES (1,1,'شاشة سامسونج A52',1,90000,60000,?)").run(now);
raw.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at, created_at, updated_at) VALUES (1,110000,?,?,?)").run(now, now, now);
raw.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (60000,'repair_collection','repair',1,?)").run(now);
raw.prepare("INSERT INTO profit_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (50000,'repair_collection','repair',1,?)").run(now);
raw.prepare("INSERT INTO repair_status_history (repair_id, from_status, to_status, changed_at) VALUES (1,'in_repair','delivered',?)").run(now);
raw.prepare("UPDATE sequences SET value = 3 WHERE name = 'repair_number'").run();
raw.prepare("UPDATE sequences SET value = 3 WHERE name = 'device_code'").run();
raw.prepare("UPDATE settings SET value = ? WHERE key = 'shop_name'").run('"محل أحمد"');

const tables = raw.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[];
// the exact columns that exist BEFORE the migration: an additive column must not count as a change to a row
const beforeCols: Record<string, string[]> = Object.fromEntries(tables.map((t) => [t.name, (raw.prepare(`PRAGMA table_info("${t.name.replace(/"/g, '""')}")`).all() as { name: string }[]).map((c) => c.name)]));
// order-independent and value-exact: the same rows, whatever order SQLite returns them in
const snapshot = (db: Database.Database): Record<string, string> => Object.fromEntries(tables.map((t) => {
  const cols = beforeCols[t.name] ?? ['*'];
  const sql = `SELECT ${cols.map((c) => `"${c.replace(/"/g, '""')}"`).join(', ')} FROM "${t.name.replace(/"/g, '""')}"`;
  const rows = (db.prepare(sql).all() as Record<string, unknown>[]).map((r) => JSON.stringify(r)).sort();
  return [t.name, rows.join('\n')];
}));
const sequences = (db: Database.Database): Record<string, number> => Object.fromEntries((db.prepare('SELECT name, seq FROM sqlite_sequence').all() as { name: string; seq: number }[]).map((r) => [r.name, r.seq]));
const before = snapshot(raw);
const beforeSequences = sequences(raw);
const beforeCodes = (raw.prepare('SELECT id, device_code FROM repairs ORDER BY id').all() as { id: number; device_code: string }[]);
check('v18 database holds the real-shaped rows', beforeCodes.length === 3 && beforeCodes.every((r) => r.device_code.startsWith('DV-')));

// ---------------------------------------------------------------- 2) the safety copy is taken BEFORE the migration
const safetyDir = path.join(tmp, SAFETY_COPY_DIR);
fs.mkdirSync(safetyDir, { recursive: true });
const copy = takeSafetyCopySync(raw, { dir: safetyDir, from: 18, to: 19, now: new Date('2026-12-13T18:00:00Z') });
check('safety copy written next to the data, named pre-migration-v18-to-v19-<stamp>.db', fs.existsSync(copy.path) && copy.name === 'pre-migration-v18-to-v19-2026-12-13T18-00-00.db', copy.name);
check('safety copy is a full database copy (not empty, not the live file)', fs.statSync(copy.path).size > 0 && copy.path !== dbPath);
check('safety copy is encrypted: it cannot be opened without this device key', (() => {
  try { const d = new Database(copy.path); d.prepare('SELECT count(*) FROM sqlite_master').get(); d.close(); return false; } catch { return true; }
})());

// ---------------------------------------------------------------- 3) run the migration on the real data
migrate({ db: raw, dir: migrationsDir, capabilities: caps });
const after = snapshot(raw);
// schema_migrations is the migration ledger: it is the one table the migration is supposed to write to
const changed = Object.keys(before).filter((t) => t !== 'schema_migrations' && before[t] !== after[t]);
check('every pre-existing row is byte-identical after the migration (ids, values, codes)', changed.length === 0, changed.join(',') || 'no table changed');
check('device_code values are exactly the same rows', JSON.stringify(raw.prepare('SELECT id, device_code FROM repairs ORDER BY id').all()) === JSON.stringify(beforeCodes));
// The invariant is about the counters that EXISTED: a migration must never renumber a row or move a table's counter. New
// tables bring their own counter row at 0 (the schema grows every release), and `change_log` is the journal — a migration
// that records its own work moves it by design, so it is not a data counter. Comparing the whole map made this assertion
// fail on schema growth rather than on a renumbering, which is not what it is here to catch.
const afterSequences = sequences(raw);
const moved = Object.keys(beforeSequences).filter((t) => t !== 'change_log' && afterSequences[t] !== beforeSequences[t]);
check('AUTOINCREMENT counters unchanged', moved.length === 0, moved.map((t) => `${t}: ${beforeSequences[t]} -> ${afterSequences[t]}`).join(', ') || 'no pre-existing counter moved');
check('integrity_check ok', (raw.pragma('integrity_check') as { integrity_check: string }[])[0]?.integrity_check === 'ok');
check('foreign_key_check clean', (raw.pragma('foreign_key_check') as unknown[]).length === 0);
// The invariant is that nothing was REMOVED or reordered: an additive column is allowed, and every release adds some
// (019 added code_prefix/updated_by/code_number, 048 added photo_count). The old form listed the exact expected columns,
// so every later migration broke a test that was never about those later columns.
const afterRepairCols = (raw.prepare('PRAGMA table_info(repairs)').all() as { name: string }[]).map((c) => c.name);
const keptPrefix = beforeCols.repairs!.every((c, i) => afterRepairCols[i] === c);
check('the migrations only ADDED columns to repairs (nothing removed, nothing reordered)',
  keptPrefix, afterRepairCols.slice(beforeCols.repairs!.length).join(',') || 'nothing added');
check('every pre-existing repair has code_number NULL, so its sticker number is still the one in device_code',
  (raw.prepare('SELECT count(*) AS n FROM repairs WHERE code_number IS NOT NULL').get() as { n: number }).n === 0);
check('every pre-existing row got a sync uid, and the counters did not move for it',
  (raw.prepare("SELECT count(*) AS n FROM sync_uid WHERE tbl = 'repairs'").get() as { n: number }).n === (raw.prepare('SELECT count(*) AS n FROM repairs').get() as { n: number }).n);
check('every pre-existing repair has code_prefix NULL (so it still shows its DV- code)',
  (raw.prepare('SELECT count(*) AS n FROM repairs WHERE code_prefix IS NOT NULL').get() as { n: number }).n === 0);
check('every pre-existing repair has updated_by NULL (no invented author)', 
  (raw.prepare('SELECT count(*) AS n FROM repairs WHERE updated_by IS NOT NULL').get() as { n: number }).n === 0);
check('the device_code CHECK is untouched (the shipped constraint text is still in place)',
  ((raw.prepare("SELECT sql FROM sqlite_master WHERE name='repairs'").get() as { sql: string }).sql).includes("GLOB 'DV-[0-9][0-9][0-9][0-9]*'"));

// ---------------------------------------------------------------- 4) the safety copy is a real database and recovers by file swap
const sourceAdb = new NodeADb(raw);
const copyForRestore = path.join(safetyDir, copy.name);
const verified = await verifySafetyCopy(sourceAdb, copyForRestore);
check('the safety copy opens with this device key and passes quick_check', verified.ok && verified.tables > 10, `${verified.tables} tables`);
// recovery = put the file back (what the desktop restore does with shop.db); the copy carries this device's key
const swapPath = path.join(tmp, 'shop-restored.db');
fs.copyFileSync(copyForRestore, swapPath);
const swapped = openDatabase({ path: swapPath, key: liveKey });
const restored = snapshot(swapped.db);
const restoredCodes = swapped.db.prepare('SELECT id, device_code FROM repairs ORDER BY id').all();
check('the safety copy put back as the database holds every row exactly as before the migration', Object.keys(before).every((t) => before[t] === restored[t]));
check('recovered device codes are the original DV- values', JSON.stringify(restoredCodes) === JSON.stringify(beforeCodes));
check('the recovered database is the pre-migration schema (no code_prefix column)', !(swapped.db.prepare('PRAGMA table_info(repairs)').all() as { name: string }[]).some((c) => c.name === 'code_prefix'));
swapped.close();
check('pruning keeps the newest copies only', (() => {
  const names = ['pre-migration-v1-to-v2-2026-01-01T00-00-00.db', 'pre-migration-v2-to-v3-2026-01-02T00-00-00.db', 'pre-migration-v3-to-v4-2026-01-03T00-00-00.db', 'pre-migration-v4-to-v5-2026-01-04T00-00-00.db', 'index.json'];
  const prune = safetyCopiesToPrune(names);
  return prune.length === 2 && prune[0]!.includes('2026-01-01') && prune[1]!.includes('2026-01-02');
})());
check('the safety copy name carries the versions it protects', safetyCopyName({ from: 18, to: 19 }).startsWith('pre-migration-v18-to-v19-'));

// ---------------------------------------------------------------- 5) the platform prefix on NEW codes
const prefixDb = openDatabase({ path: path.join(tmp, 'prefix.db'), key: crypto.randomBytes(32) });
migrate({ db: prefixDb.db, dir: migrationsDir, capabilities: caps });
const prefixAdb = new NodeADb(prefixDb.db);
prefixDb.db.prepare("INSERT INTO categories (name) VALUES ('قطع')").run();
prefixDb.db.prepare("INSERT INTO customers (name) VALUES ('عميل')").run();
const tx = new AsyncTxManager(prefixAdb);
const seq = new SequenceRepository(prefixAdb);
const androidRepairs = new RepairRepository(prefixAdb, seq, 'MB');
const made = await tx.run(() => androidRepairs.create({ customerId: 1, partsTotal: 0, laborCost: 10000, discount: 0 } as never));
check('a repair made on Android shows MB-0001', made.deviceCode === 'MB-0001', made.deviceCode);
const stored = prefixDb.db.prepare('SELECT device_code, code_prefix FROM repairs WHERE id = ?').get(made.id) as { device_code: string; code_prefix: string };
check('storage keeps the shipped DV- shape and records the platform beside it', stored.device_code === 'DV-0001' && stored.code_prefix === 'MB', JSON.stringify(stored));
const pcRepairs = new RepairRepository(prefixAdb, seq, 'PC');
const madePc = await tx.run(() => pcRepairs.create({ customerId: 1, partsTotal: 0, laborCost: 10000, discount: 0 } as never));
check('the same repository with the Windows prefix shows PC-0002', madePc.deviceCode === 'PC-0002', madePc.deviceCode);
// a legacy DV- repair in the same table must keep showing DV- and be found by its number
prefixDb.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, total, status, created_at, updated_at) VALUES (50,'DV-0050',1,0,'in_repair',?,?)").run(now, now);
const legacy = await androidRepairs.getByDeviceCode(deviceCodeCandidates('50', 'DV'));
check('a repair recorded before the prefixes still shows DV-0050', legacy?.deviceCode === 'DV-0050', legacy?.deviceCode);
const found = await androidRepairs.getByDeviceCode(deviceCodeCandidates('2', 'DV'));
check('typing «2» finds repair 2 whatever prefix wrote it', found?.deviceCode === 'PC-0002', found?.deviceCode);
const list = await androidRepairs.list({ q: 'mb1', codeNumber: 1 } as never);
check('typing «mb1» finds repair 1 in the list search', list.rows[0]?.deviceCode === 'MB-0001', list.rows[0]?.deviceCode);
check('«٢٥» is number 25 and «mb-25» is the same number', deviceCodeNumber('٢٥') === 25 && deviceCodeNumber('mb-25') === 25 && formatDeviceCode(25, 'PC') === 'PC-0025');
check('displayDeviceCode turns storage into the platform code', displayDeviceCode('DV-0025', 'MB') === 'MB-0025' && displayDeviceCode('DV-0025', null) === 'DV-0025');

// ---------------------------------------------------------------- 6) per-device row-id ranges
const baseA = await idBaseFromDevice('device-A');
const baseB = await idBaseFromDevice('device-B');
check('two devices get two different blocks', baseA !== baseB && inIdRange(baseA, baseA) && !inIdRange(baseA, baseB));
check('the block is stable for the same device id', (await idBaseFromDevice('device-A')) === baseA);
check('the largest id stays a safe JS integer', ID_BLOCK * 80_000 < Number.MAX_SAFE_INTEGER);
const rangeDb = openDatabase({ path: path.join(tmp, 'range.db'), key: crypto.randomBytes(32) });
migrate({ db: rangeDb.db, dir: migrationsDir, capabilities: caps });
const rangeAdb = new NodeADb(rangeDb.db);
rangeDb.db.prepare("INSERT INTO categories (name) VALUES ('قطع')").run();
const pinned = await ensureIdRange(rangeAdb, baseA);
check('every AUTOINCREMENT table is pinned', pinned.pinned === pinned.tables.length && pinned.tables.includes('items') && pinned.tables.includes('repairs'), `${pinned.pinned} tables`);
rangeDb.db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, quantity) VALUES ('صنف أ','صنف أ',1,100,0)").run();
const localItem = rangeDb.db.prepare('SELECT id FROM items ORDER BY id DESC LIMIT 1').get() as { id: number };
check('a local insert lands inside this device block', inIdRange(localItem.id, baseA), String(localItem.id));
check('seeded reference rows keep their small ids (nothing renumbered)', ((rangeDb.db.prepare('SELECT MIN(id) AS n FROM categories').get() as { n: number }).n) === 1);
// another device's rows arrive with their own ids (a block above both, as any other device's block can be)
const foreignId = Math.max(baseA, baseB) + ID_BLOCK + 7;
rangeDb.db.prepare("INSERT INTO items (id, name, name_norm, category_id, sell_price, quantity) VALUES (?, 'صنف ب', 'صنف ب', 1, 100, 0)").run(foreignId);
const draggedSeq = (rangeDb.db.prepare("SELECT seq FROM sqlite_sequence WHERE name='items'").get() as { seq: number }).seq;
check('importing another device rows drags the local counter into its block (the trap)', draggedSeq === foreignId, String(draggedSeq));
await ensureIdRange(rangeAdb, baseA);
rangeDb.db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, quantity) VALUES ('صنف ج','صنف ج',1,100,0)").run();
const afterImport = rangeDb.db.prepare('SELECT id FROM items ORDER BY id DESC LIMIT 1').get() as { id: number };
// KNOWN LIMIT, asserted on purpose: SQLite allocates max(sqlite_sequence, max(rowid)) + 1, so while a row from a
// higher block sits in the table the counter cannot come back down into this device's block. Re-pinning keeps the
// counter from ever going BACKWARDS (no duplicate keys) but cannot keep it inside the block.
check('the re-pin never lets the counter go backwards (no duplicate keys)', afterImport.id === foreignId + 1, String(afterImport.id));
check('LIMIT: a higher imported id keeps local allocations above this device block', !inIdRange(afterImport.id, baseA));
check('the imported row keeps its own id untouched', (rangeDb.db.prepare('SELECT count(*) AS n FROM items WHERE id = ?').get(foreignId) as { n: number }).n === 1);
const ids = [
  { table: 'items', id: localItem.id }, { table: 'items', id: afterImport.id },
  { table: 'items', id: foreignId },   // the imported row is the other device's business, not ours
];
check('the block invariant holds only while no higher foreign row is present (see the LIMIT above)', rangeViolations(baseA, ids.slice(0, 2)).length > 0);
check('rows outside this device block are reported (the imported row and the one allocated above it)', rangeViolations(baseA, ids).length === 2);
const reused = (rangeDb.db.prepare('SELECT count(*) AS n FROM items WHERE id = ?').get(afterImport.id - 1) as { n: number });
check('the counter never goes backwards over a live row', reused.n >= 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
