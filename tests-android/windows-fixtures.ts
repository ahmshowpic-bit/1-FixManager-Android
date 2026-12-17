// Run: npx tsx tests-android/windows-fixtures.ts (from the repo root; also works from backend/)
//
// The fixtures the Windows side asked for, updated to protocol 2: same-field edits are decided by
// Firestore acceptance order with the loser in the review log (no owner question, no clock),
// identical movements with distinct uids both land (the old content-dedupe and its KNOWN RISK are
// gone), a tombstone wins over a concurrent edit and only a deliberate restore after seeing it
// brings a row back (G3 clock resurrection is obsolete), and no device-local table or PIN ever
// travels. Packet/ack fixtures (old E/F) are replaced: Drive packets no longer exist.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, bundleFrom, MERGE_ORDER, openReview } from '../backend/src/core/sync/merge';
import { openConflictCount, openNotices } from '../backend/src/core/sync/conflicts';
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';

const { check, done } = checker();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-win-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '../backend/src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o.db; };
const cnt = (db: Database.Database, sql: string) => (db.prepare(sql).get() as { n: number }).n;

// A. a transfer writes two rows that point at each other
{
  const A = openDb('a1.db'), B = openDb('b1.db');
  const a = new NodeADb(A), b = new NodeADb(B);
  A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  A.prepare("INSERT INTO profit_transactions (amount, kind, note) VALUES (50000,'repair_collection','دفعة')").run();
  const profit = A.prepare("INSERT INTO profit_transactions (amount, kind, note) VALUES (-5000,'transfer_to_capital','تحويل')").run();
  A.prepare("INSERT INTO capital_transactions (amount, kind, note, ref_type, ref_id) VALUES (5000,'profit_transfer','تحويل','profit_transaction',?)").run(Number(profit.lastInsertRowid));
  const r = await applyMergeBundle(b, await bundleFrom(a, 'android'));
  check('A the capital row that points at a profit row written with it still lands',
    cnt(B, 'SELECT count(*) AS n FROM capital_transactions') === 1 && cnt(B, 'SELECT count(*) AS n FROM profit_transactions') === 2,
    JSON.stringify(r.inserted));
  check('A nothing is left parked for that pair', cnt(B, 'SELECT count(*) AS n FROM sync_conflict WHERE resolved_at IS NULL') === 0);
  const cap = B.prepare('SELECT ref_type, ref_id FROM capital_transactions').get() as { ref_type: string; ref_id: number };
  const pr = B.prepare('SELECT id FROM profit_transactions WHERE amount = -5000').get() as { id: number };
  check('A and its reference points at the LOCAL profit row', cap.ref_type === 'profit_transaction' && cap.ref_id === pr.id);
}

// B/C/D/G/H over the real exchange
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name) VALUES ('محمد')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, notes) VALUES (1,'DV-0001',1,1,90000,90000,'in_repair','الأول')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (2,'DV-0002',2,1,30000,30000,'in_repair')");
await pc.db.run("INSERT INTO categories (name) VALUES ('قطع')");
await pc.db.run("INSERT INTO items (name, name_norm, category_id) VALUES ('شاشة','شاشه',1)");
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (1,10,'opening_balance')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };
const notesOf = async (d: Device) => (await d.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0001'"))?.notes;

// B. both edit the same field; the phone publishes first, so its value wins on both
await phone.db.run("UPDATE repairs SET notes = 'من الموبايل' WHERE device_code = 'DV-0001'");
await pc.db.run("UPDATE repairs SET notes = 'من الكومبيوتر' WHERE device_code = 'DV-0001'");
await tick(phone); await tick(pc); await tick(phone);
check('B the first-accepted same-field value wins on both devices, no question',
  (await notesOf(phone)) === 'من الموبايل' && (await notesOf(pc)) === 'من الموبايل'
  && (await openConflictCount(phone.db)) === 0 && (await openConflictCount(pc.db)) === 0,
  `phone=${await notesOf(phone)} pc=${await notesOf(pc)}`);
check('B the losing value is in the review log naming only notes',
  [...(await openReview(phone.db)), ...(await openReview(pc.db))]
    .some((e) => e.column === 'notes' && e.lost === 'من الكومبيوتر'));
await both();
check('B replaying exchanges inserts nothing and asks nothing',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM repairs')) === 2 && (await openConflictCount(pc.db)) === 0);

// C. the other acceptance order, then a sequential edit
await phone.db.run("UPDATE repairs SET labor_cost = 25000, total = 25000 WHERE device_code = 'DV-0002'");
await pc.db.run("UPDATE repairs SET labor_cost = 32000, total = 32000 WHERE device_code = 'DV-0002'");
await tick(pc); await tick(phone); await tick(pc);   // computer accepted first
check('C the computer-first value wins on the phone too',
  (await phone.db.get<{ labor_cost: number }>("SELECT labor_cost FROM repairs WHERE device_code = 'DV-0002'"))?.labor_cost === 32000,
  JSON.stringify({ phone: await phone.db.get("SELECT labor_cost, total FROM repairs WHERE device_code = 'DV-0002'"),
    pc: await pc.db.get("SELECT labor_cost, total FROM repairs WHERE device_code = 'DV-0002'"),
    reviewPhone: await openReview(phone.db), reviewPc: await openReview(pc.db) }));
await phone.db.run("UPDATE repairs SET labor_cost = 33000, total = 33000 WHERE device_code = 'DV-0002'");
await both();
check('C a sequential edit after seeing the winner applies normally',
  (await pc.db.get<{ labor_cost: number }>("SELECT labor_cost FROM repairs WHERE device_code = 'DV-0002'"))?.labor_cost === 33000);

// D. payments: duplication is judged by uid alone
const pay = async (d: Device, amount: number, at: string, note: string | null = null) =>
  d.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at, note) VALUES ((SELECT id FROM repairs WHERE device_code = 'DV-0001'),?,?,?)", amount, at, note);
await pay(phone, 20000, '2026-12-13T10:00:00.000Z');
await pay(pc, 20000, '2026-12-13T10:00:00.000Z');
await both();
check('D1 identical payments typed on both devices are two real movements on each side',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 20000')) === 2
  && (await count(pc.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 20000')) === 2);
await pay(phone, 30000, '2026-12-14T09:00:00.000Z');
await pay(pc, 30000, '2026-12-14T09:00:05.000Z');
await both();
check('D2 the same amount at different moments also counts twice',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 30000')) === 2);
await pay(pc, 7000, '2026-12-15T11:00:00.000Z', 'دفعة أولى');
await pay(pc, 7000, '2026-12-15T11:00:00.000Z', 'دفعة تانية');
await both();
check('D3 two real payments sharing amount+timestamp BOTH survive (old KNOWN RISK is fixed)',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments WHERE amount = 7000')) === 2);

// D4. the cash/profit rows of identical collections likewise both count
const collect = async (d: Device, created: string) => {
  await d.db.run("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',(SELECT id FROM repairs WHERE device_code = 'DV-0001'),?)", created);
  await d.db.run("INSERT INTO profit_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',(SELECT id FROM repairs WHERE device_code = 'DV-0001'),?)", created);
};
await collect(phone, '2026-12-13T10:00:02.000Z');
await collect(pc, '2026-12-13T10:00:47.000Z');
await both();
check('D4 identical collections count twice in both books (distinct uids)',
  (await count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'")) === 40000
  && (await count(pc.db, "SELECT COUNT(*) AS n FROM profit_transactions WHERE kind='repair_collection'")) === 2);

// E. what travels: only the merged tables, never a PIN (packet fixture replaced by bundle/MERGE_ORDER)
{
  const A = openDb('a5.db');
  const a = new NodeADb(A);
  A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  A.prepare("INSERT INTO technicians (name, pin_hash) VALUES ('فني','pbkdf2$310000$abc$def')").run();
  const bundle = await bundleFrom(a, 'android');
  check('E a bundle carries only the merged tables',
    Object.keys(bundle.rows).every((t) => (MERGE_ORDER as readonly string[]).includes(t)),
    Object.keys(bundle.rows).join(','));
  check('E the technician PIN hash never leaves the device', !JSON.stringify(bundle).includes('pbkdf2'));
  const expectedMerged = ['shop_profile', 'categories', 'device_models', 'items', 'item_compatible_models', 'customers',
    'suppliers', 'repairs', 'repair_items', 'repair_payments', 'repair_status_history', 'supplier_purchases',
    'supplier_payments', 'supplier_payment_allocations', 'stock_movements', 'capital_transactions', 'profit_transactions'];
  check('E the merged set is exactly the 17 shared tables',
    JSON.stringify([...MERGE_ORDER]) === JSON.stringify(expectedMerged), MERGE_ORDER.join(','));
  const forbidden = ['settings', 'activity_log', 'security_events', 'repair_photos', 'technicians',
    'change_log', 'sync_state', 'id_map', 'sync_alias', 'sync_row', 'sync_conflict', 'sync_uid', 'sync_notice'];
  check('E no device-local table can travel', forbidden.every((t) => !(MERGE_ORDER as readonly string[]).includes(t)));
}

// G. deletes: tombstone wins, clock never decides, deliberate restore only
await phone.db.run("UPDATE repairs SET notes = 'تعديل متزامن' WHERE device_code = 'DV-0002'");
await pc.db.run("UPDATE repairs SET deleted_at = '2020-01-01T00:00:00.000Z' WHERE device_code = 'DV-0002'");   // old stamp on purpose
await both();
check('G1 the tombstone deletes it on the phone too, whatever its stamp',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0002' AND deleted_at IS NOT NULL")) === 1);
check('G1 and he is asked nothing about it', (await openNotices(phone.db)).length === 0 && (await openConflictCount(phone.db)) === 0);
await both();
check('G2 replaying the deletion is a no-op',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL')) === 1);
// G3 (obsolete clock resurrection replaced): a newer-stamped edit that never saw the tombstone does
// NOT bring it back; a deliberate restore by the side that saw it does.
await phone.db.run("UPDATE repairs SET deleted_at = NULL, notes = 'رجعت قصدًا', updated_at = '2999-01-01T00:00:00.000Z' WHERE device_code = 'DV-0002'");
await both();
check('G3 a deliberate restore after seeing the tombstone brings the row back on both',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0002' AND deleted_at IS NULL")) === 1
  && (await pc.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0002'"))?.notes === 'رجعت قصدًا');
// G4 hard delete travels as a tombstone
await pc.db.run("INSERT INTO customers (name) VALUES ('عميل قديم')");
await both();
await pc.db.run("DELETE FROM customers WHERE name = 'عميل قديم'");
await both();
check('G4 a row deleted outright on the other device is flagged here, not dropped, nothing asked',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل قديم' AND deleted_at IS NOT NULL")) === 1
  && (await openNotices(phone.db)).length === 0);
// G5 a same-field resolution never deletes or un-deletes a row on its own
await phone.db.run("UPDATE repairs SET notes = 'على الموبايل' WHERE device_code = 'DV-0001'");
await pc.db.run("UPDATE repairs SET notes = 'على الكومبيوتر' WHERE device_code = 'DV-0001'");
await both();
check('G5 same-field convergence never changes deleted state',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL')) === 2
  && (await count(pc.db, 'SELECT COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL')) === 2);

// H. movements: same uid once, distinct identical movements both, later refs translated
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason, ref_type, ref_id, created_at) VALUES (1,-1,'repair_usage','repair',(SELECT id FROM repairs WHERE device_code = 'DV-0001'),'2026-12-13T09:00:00.000Z')");
await both();
await phone.db.run("INSERT INTO stock_movements (item_id, change_qty, reason, ref_type, ref_id, created_at) VALUES (1,-1,'repair_usage','repair',(SELECT id FROM repairs WHERE device_code = 'DV-0001'),'2026-12-13T09:00:00.000Z')");
await both(); await both();
check('H distinct identical movements both land; re-delivery of the same uid lands once',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM stock_movements WHERE reason = 'repair_usage'")) === 2
  && (await count(pc.db, "SELECT COUNT(*) AS n FROM stock_movements WHERE reason = 'repair_usage'")) === 2);
check('H and the two devices agree on the book',
  (await phone.db.get<{ quantity: number }>('SELECT quantity FROM items WHERE id = 1'))?.quantity
  === (await pc.db.get<{ quantity: number }>('SELECT quantity FROM items WHERE id = 1'))?.quantity);
const lastMove = (await pc.db.get<{ id: number }>("SELECT id FROM stock_movements WHERE reason = 'repair_usage' ORDER BY id DESC LIMIT 1"))!.id;
await pc.db.run("INSERT INTO capital_transactions (amount, kind, note, ref_type, ref_id) VALUES (-1000,'adjustment','تصحيح','stock_movement',?)", lastMove);
await both();
const cap = await phone.db.get<{ ref_type: string; ref_id: number }>("SELECT ref_type, ref_id FROM capital_transactions WHERE kind = 'adjustment'");
const localMove = (await phone.db.get<{ id: number }>("SELECT id FROM stock_movements WHERE reason = 'repair_usage' ORDER BY id DESC LIMIT 1"))!.id;
check('H a later row pointing at a movement is translated to the local id, not held',
  cap?.ref_type === 'stock_movement' && cap?.ref_id === localMove, JSON.stringify({ cap, localMove }));
check('H and nothing is left parked', (await openConflictCount(phone.db)) === 0);

await fake.close();
done();
