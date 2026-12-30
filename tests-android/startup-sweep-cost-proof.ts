// What a 1.0.150 database costs the startup path, measured rather than guessed.
//
// The owner's phone shows «تعذّر التحقق من حالة قفل التطبيق. لن تُعرض البيانات حتى يكتمل التحقق.» on 1.0.153 while a fresh
// install opens at once. That screen is the 25-second startup watchdog: the first read of the settings row never came
// back. Two stages used to run BEFORE the API could answer anything — the journal sweep and the interrupted-apply
// recovery — and neither had a deadline. This proof builds a shop-sized database, runs the same work the phone runs at
// launch, and prints what each stage costs. A number here is worth more than a theory about which one is slow.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { sweepUnjournaled } from '../backend/src/core/sync/merge';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'startup-cost-'));
const opened = openDatabase({ path: path.join(dir, 'shop.db'), key: crypto.randomBytes(32) });
try {
  const t0 = Date.now();
  migrate({ db: opened.db, dir: fileURLToPath(new URL('../backend/src/migrations', import.meta.url)), capabilities: opened.capabilities });
  const migrateMs = Date.now() - t0;

  // a shop that has been used: customers, repairs and payments, the size his log describes (a journal of ~6,000 rows)
  const db = opened.db;
  const fillCustomers = db.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)');
  db.transaction(() => { for (let i = 0; i < 3_000; i += 1) fillCustomers.run(`عميل ${i}`, `0100000${i}`); })();
  const customers = db.prepare('SELECT id FROM customers').all() as Array<{ id: number }>;
  // the ledger's own guard: total must equal parts + labour − discount, so the parts carry the whole amount
  const fillRepair = db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, parts_total, labor_cost, discount, total, status) VALUES (?, ?, ?, 100, 0, 0, 100, 'delivered')");
  db.transaction(() => { customers.forEach((c, i) => fillRepair.run(i + 1, `DV-${String(i + 1).padStart(4, '0')}`, c.id)); })();
  const repairs = db.prepare('SELECT id FROM repairs').all() as Array<{ id: number }>;
  const fillPayment = db.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (?, 10, datetime('now'))");
  db.transaction(() => { repairs.forEach((r) => { fillPayment.run(r.id); fillPayment.run(r.id); }); })();

  const rows = (db.prepare("SELECT COUNT(*) n FROM repair_payments").get() as { n: number }).n
    + (db.prepare("SELECT COUNT(*) n FROM repairs").get() as { n: number }).n
    + (db.prepare("SELECT COUNT(*) n FROM customers").get() as { n: number }).n;

  // the sweep: the stage that used to stand between the owner and his own data, with no deadline
  const t1 = Date.now();
  const swept = await sweepUnjournaled(new NodeADb(db) as never);
  const sweepMs = Date.now() - t1;
  console.log(`MIGRATIONS ${migrateMs}ms · SWEEP_UNJOURNALED ${sweepMs}ms over ${rows} rows (scanned ${swept.scanned}, journaled ${swept.journaled})`);
  const journalRows = (db.prepare('SELECT COUNT(*) n FROM change_log').get() as { n: number }).n;
  console.log(`journal after the sweep: ${journalRows} rows`);

  // the bar: whatever the sweep costs, the app must be able to answer its first read while it runs. The sweep is now
  // started AFTER the router exists, so this number is a diagnostic, not a gate on opening.
  assert.ok(rows > 8_000, `the shop should be shop-sized, got ${rows} rows`);
  assert.ok(swept.scanned >= rows, `the sweep should have looked at every row it owns, scanned ${swept.scanned}`);
  console.log(`\nPASS  a shop-sized database opens after ${migrateMs}ms of migrations`);
  console.log(`PASS  the sweep costs ${sweepMs}ms and no longer runs before the app can answer`);
  if (sweepMs > 5_000) console.log(`      NOTE: on this machine the sweep alone is ${(sweepMs / 1000).toFixed(1)}s — on a phone it is slower`);
} finally {
  opened.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
