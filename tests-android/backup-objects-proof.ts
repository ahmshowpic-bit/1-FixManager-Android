/**
 * The Android backup image must be a COMPLETE database (the PC opens it live): same tables, indexes, triggers and FTS as the live
 * schema, parent-first copy order, clean checks, and a working restore. Run from backend/: npx tsx ../tests-android/backup-objects-proof.ts
 */
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { userTables, prefixCreate, copyTablesInto, copyIndexesAndTriggersInto, parentsFirst, replaceMainFrom } from '../backend/src/modules/settings/backupCopy';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'msbak-obj-'));
const N = Number(process.argv[2] ?? 3000);
const mk = (name: string) => { const raw = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: raw.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: raw.capabilities }); return { raw, a: new NodeADb(raw.db) }; };
const live = mk('live.db');
const d = live.raw.db;
d.prepare("INSERT INTO categories (name) VALUES ('قطع')").run();
d.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, quantity, search_text) VALUES ('شاشة A52','شاشة a52',1,90000,10,'شاشة a52')").run();
d.exec('BEGIN');
for (let i = 1; i <= N; i++) {
  d.prepare("INSERT INTO customers (name, phone) VALUES (?, ?)").run(`عميل ${i}`, `010${String(10000000 + i)}`);
  d.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, device_model, problem, parts_total, labor_cost, discount, total, status) VALUES (?,?,?,?,?,?,?,?,?,?)")
    .run(i, `DV-${String(i).padStart(4, '0')}`, i, 'Samsung A12', 'الشاشة', 90000, 10000, 0, 100000, i % 3 === 0 ? 'delivered' : 'in_repair');
  d.prepare("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (?,?,?,?,?,?)").run(i, 1, "شاشة", 1, 90000, 50000);
}
d.exec('COMMIT');
const tables = await userTables(live.a);
const order = (await parentsFirst(live.a, tables)).map((t) => t.name);
check('parents before children (repairs < repair_items, customers < repairs)', order.indexOf('repairs') < order.indexOf('repair_items') && order.indexOf('customers') < order.indexOf('repairs'));
check('same table set after reorder', order.length === tables.length && new Set(order).size === tables.length);

const key = crypto.randomBytes(32).toString('hex'); const img = path.join(tmp, 'image.db');
const t0 = performance.now();
await live.a.exec(`ATTACH DATABASE '${img}' AS msbak_export KEY ${process.env.PLAIN ? "''" : `"x'${key}'"`}`);
await live.a.all('PRAGMA msbak_export.journal_mode = DELETE');
for (const t of tables) await live.a.exec(prefixCreate(t.sql, 'msbak_export'));
await copyTablesInto(live.a, 'msbak_export', tables);
const tCopy = performance.now() - t0;
await copyIndexesAndTriggersInto(live.a, 'msbak_export');
await live.a.exec('DETACH DATABASE msbak_export');
console.log(`export ${N} repairs: copy ${(tCopy / 1000).toFixed(2)}s, total ${((performance.now() - t0) / 1000).toFixed(2)}s`);

const im = new Database(img); if (!process.env.PLAIN) { im.pragma("cipher = 'sqlcipher'"); im.pragma(`key = "x'${key}'"`); }
const names = (db: Database.Database) => (db.prepare("SELECT type||':'||name AS n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY 1").all() as { n: string }[]).map((r) => r.n);
const a = names(d as unknown as Database.Database), b = names(im);
const missing = a.filter((x) => !b.includes(x)), extra = b.filter((x) => !a.includes(x));
check('image has every table, index, trigger and FTS object of the live schema', missing.length === 0, `live ${a.length}, image ${b.length}, missing ${missing.join(',')}`);
check('image has nothing extra', extra.length === 0, extra.join(','));
check('indexes present (count > 20)', b.filter((x) => x.startsWith('index:')).length > 20, String(b.filter((x) => x.startsWith('index:')).length));
check('triggers present (incl. delivered_at ones)', b.includes('trigger:trg_repairs_delivered_ins') && b.includes('trigger:trg_repairs_delivered_frozen'));
check('quick_check ok', (im.prepare('PRAGMA quick_check').get() as any).quick_check === 'ok');
check('integrity_check ok', (im.prepare('PRAGMA integrity_check').get() as any).integrity_check === 'ok');
check('foreign_key_check clean', im.prepare('PRAGMA foreign_key_check').all().length === 0);
const bad: string[] = [];
for (const t of tables) { if (/VIRTUAL/i.test(t.sql)) continue; const x = (d.prepare(`SELECT count(*) c FROM "${t.name}"`).get() as any).c, y = (im.prepare(`SELECT count(*) c FROM "${t.name}"`).get() as any).c; if (x !== y) bad.push(`${t.name} ${x}/${y}`); }
check('row counts equal in every table', bad.length === 0, bad.join(','));
check('schema_migrations ledger copied', (im.prepare('SELECT max(version) v FROM schema_migrations').get() as any).v === (d.prepare('SELECT max(version) v FROM schema_migrations').get() as any).v);
const vq = 'SELECT count(*) c, sum(total) t, sum(remaining) r FROM v_repair_financials';
check('view v_repair_financials gives the same totals in the image', JSON.stringify(im.prepare(vq).get()) === JSON.stringify(d.prepare(vq).get()));
check('FTS searchable in image', (im.prepare("SELECT count(*) n FROM items_fts WHERE items_fts MATCH 'شاشة'").get() as any).n === 1);
const delivered = (im.prepare("SELECT count(*) c FROM repairs WHERE status='delivered' AND delivered_at IS NULL").get() as any).c;
check('copy did not fire triggers (delivered_at copied as in live)', delivered === (d.prepare("SELECT count(*) c FROM repairs WHERE status='delivered' AND delivered_at IS NULL").get() as any).c);
im.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, total, status) VALUES (?,?,?,?,?)").run(N + 1, `DV-${N + 1}`, 1, 0, 'delivered');
check('trigger works in the image (delivered_at set on insert)', (im.prepare('SELECT delivered_at FROM repairs WHERE repair_number = ?').get(N + 1) as any).delivered_at != null);
im.prepare('DELETE FROM repairs WHERE repair_number = ?').run(N + 1);
const plan = (im.prepare("EXPLAIN QUERY PLAN SELECT * FROM repairs WHERE status='in_repair' AND deleted_at IS NULL ORDER BY received_at DESC LIMIT 25").all() as any[]).map((r) => r.detail).join(' | ');
check('image uses its index for the board query', /ix_repairs_status/.test(plan), plan);
im.close();

// restore into a fresh live db (what the phone does)
const dst = mk('dst.db');
await dst.a.exec(`ATTACH DATABASE '${img}' AS msbak_restore KEY ${process.env.PLAIN ? "''" : `"x'${key}'"`}`);
await replaceMainFrom(dst.a, 'msbak_restore', await userTables(dst.a, 'msbak_restore'), { keepPhoneLock: true });
await dst.a.exec('DETACH DATABASE msbak_restore');
check('restore from the new image: all repairs back', (dst.raw.db.prepare('SELECT count(*) c FROM repairs').get() as any).c === N);
check('restore keeps live indexes/triggers', names(dst.raw.db as unknown as Database.Database).length === a.length);
console.log(`\n${pass} passed, ${fail} failed`);
if (process.env.KEEP_IMAGE) { fs.copyFileSync(img, process.env.KEEP_IMAGE); fs.writeFileSync(process.env.KEEP_IMAGE + '.key', key); }
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
