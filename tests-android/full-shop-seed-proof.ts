// Run: npx tsx ../tests-android/full-shop-seed-proof.ts (from backend/)
//
// The case that failed on his phone: a computer holding a real shop (customers, devices, inventory, payments, a deleted
// device) and a freshly installed phone with nothing. One exchange on each side must fill the phone and end clean — no
// exception, every row present, children under the right parents.
//
// It also covers the first-fill seed, which walks every shared table; a table that has no `id` of its own must not stop it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { firestoreExchange, seedQueueOnce } from '../backend/src/core/sync/firestore';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'full-shop-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return new NodeADb(o.db);
};
const count = async (db: NodeADb, sql: string): Promise<number> => ((await db.get<{ n: number }>(sql))?.n ?? 0);

// ---- the computer's shop
const pc = open('pc.db');
await pc.run("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387'), ('سيد عبد الله','01000998877')");
await pc.run("INSERT INTO suppliers (name) VALUES ('مورد القطع')");
await pc.run("INSERT INTO categories (name) VALUES ('شاشات')");
await pc.run("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity, updated_by) VALUES ('شاشة A52','شاشة a52',1,90000,60000,4,'أحمد')");
await pc.run("INSERT INTO device_models (name, name_norm) VALUES ('A52','a52')");
await pc.run("INSERT INTO item_compatible_models (item_id, device_model_id) VALUES (1, (SELECT id FROM device_models WHERE name_norm = 'a52'))");
await pc.run("INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time) VALUES (1, 5, 'opening_balance', 60000)");
await pc.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, status, updated_by)
              VALUES (1,'DV-0176','PC',176,1,'A52',90000,20000,0,110000,'in_repair','أحمد'),
                     (2,'DV-0135','PC',135,2,'A03',0,5000,0,5000,'ready','أحمد'),
                     (3,'DV-0136','PC',136,2,'A03',0,7000,0,7000,'delivered','أحمد')`);
await pc.run("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (1,1,'شاشة A52',1,90000,60000)");
await pc.run('INSERT INTO repair_payments (repair_id, amount) VALUES (1, 50000), (3, 7000)');
await pc.run("INSERT INTO repair_status_history (repair_id, from_status, to_status) VALUES (1,'in_repair','ready'), (3,'ready','delivered')");
await pc.run("INSERT INTO stock_movements (item_id, change_qty, reason, ref_type, ref_id) VALUES (1, -1, 'repair_usage', 'repair', 1)");
await pc.run("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id) VALUES (50000,'repair_collection','repair',1)");
await pc.run("INSERT INTO profit_transactions (amount, kind, ref_type, ref_id) VALUES (30000,'repair_collection','repair',1)");
await pc.run(`INSERT INTO supplier_purchases (supplier_id, item_id, item_name, quantity, unit_cost, total_cost, purchased_at)
              VALUES (1, 1, 'شاشة A52', 5, 60000, 300000, '2026-12-10T09:00:00.000Z')`);
await pc.run("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (1, 100000, '2026-12-11T09:00:00.000Z')");
await pc.run('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (1, 1, 100000)');
// a device he deleted on the computer: the phone must be told, not left guessing
await pc.run('UPDATE repairs SET deleted_at = ? WHERE device_code = ?', '2026-12-16T20:00:00.000Z', 'DV-0136');

// ---- a freshly installed phone
const phone = open('phone.db');

const fake = await fakeFirestore();
const target = { projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url };
const pcClient = createFirestoreClient(target); const phoneClient = createFirestoreClient(target);
pcClient.useToken('owner', 'shop-1'); phoneClient.useToken('owner', 'shop-1');

let error = '';
let seeded = 0;
try {
  const seededRun = await firestoreExchange(pc, pcClient, 'pc');
  seeded = seededRun.sent;
  await firestoreExchange(phone, phoneClient, 'android');
} catch (e) { error = String((e as Error)?.message ?? e); }
check('one exchange on each side ends clean', error === '', error);
check('the computer published its whole shop', seeded >= 15, `sent=${seeded}`);

const tables = ['customers', 'suppliers', 'items', 'repairs', 'repair_items', 'repair_payments', 'repair_status_history',
  'stock_movements', 'supplier_purchases', 'supplier_payments', 'supplier_payment_allocations', 'capital_transactions', 'profit_transactions'];
const missing: string[] = [];
for (const t of tables) {
  const a = await count(pc, `SELECT COUNT(*) AS n FROM ${t}`);
  const b = await count(phone, `SELECT COUNT(*) AS n FROM ${t}`);
  if (a !== b) missing.push(`${t}: ${b}/${a}`);
}
check('every row of every shared table arrived', missing.length === 0, missing.join(', '));
check('the child rows sit under the right parent', (await count(phone, "SELECT COUNT(*) AS n FROM repairs r JOIN customers c ON c.id = r.customer_id WHERE c.name = 'سيد عبد الله'")) === 2);
// A delete travels as a notice, never as a column: the phone keeps the row it just received and tells him the computer
// removed it, so nothing he typed here disappears without his word.
const d136 = await phone.all<{ id: number; deleted_at: string | null; status: string }>("SELECT id, deleted_at, status FROM repairs WHERE device_code = 'DV-0136'");
const notice = await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_notice WHERE tbl = 'repairs' AND kind = 'deleted-elsewhere'");
check('a device he deleted on the computer arrives as a notice, not a silent delete', d136.length === 1 && d136[0]!.deleted_at === null && (notice?.n ?? 0) >= 1, JSON.stringify({ d136, notice }));
check('the phone kept its own journal quiet', (await count(phone, 'SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL')) === 0);

// ---- the seed itself must not trip over a shared table that has no `id` column of its own
let seedError = '';
let queued = 0;
try { queued = await seedQueueOnce(phone, 'android'); } catch (e) { seedError = String((e as Error)?.message ?? e); }
check('the first-fill seed runs on a table set that includes one with no id', seedError === '', seedError);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
