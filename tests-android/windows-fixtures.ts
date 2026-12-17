/**
 * The fixtures the Windows side asked for, so each claim in the compatibility answers is a test and not a story.
 * Run from backend/: npx tsx ../tests-android/windows-fixtures.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, bundleFrom } from '../backend/src/core/sync/merge';
import { buildPacket, applyPacket, syncOnce, memoryStore, type SyncPacket } from '../backend/src/core/sync/transport';
import { MERGE_ORDER } from '../backend/src/core/sync/merge';
import { openConflicts, openNotices, resolveConflict, resolveNotice } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-win-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o.db; };
const count = (db: Database.Database, sql: string) => (db.prepare(sql).get() as { n: number }).n;

// ------------------------------------------------------------------ A. a transfer writes two rows that point at each other
{
  const A = openDb('a1.db'), B = openDb('b1.db');
  const a = new NodeADb(A), b = new NodeADb(B);
  A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  A.prepare("INSERT INTO profit_transactions (amount, kind, note) VALUES (50000,'repair_collection','دفعة')").run();
  const profit = A.prepare("INSERT INTO profit_transactions (amount, kind, note) VALUES (-5000,'transfer_to_capital','تحويل')").run();
  A.prepare("INSERT INTO capital_transactions (amount, kind, note, ref_type, ref_id) VALUES (5000,'profit_transfer','تحويل','profit_transaction',?)").run(Number(profit.lastInsertRowid));
  const r = await applyMergeBundle(b, await bundleFrom(a, 'phone'));
  check('A the capital row that points at a profit row written with it still lands (retried within the same apply)', count(B, 'SELECT count(*) AS n FROM capital_transactions') === 1 && count(B, 'SELECT count(*) AS n FROM profit_transactions') === 2, JSON.stringify(r.inserted));
  check('A nothing is left parked for that pair', count(B, 'SELECT count(*) AS n FROM sync_conflict WHERE resolved_at IS NULL') === 0);
  const cap = B.prepare("SELECT ref_type, ref_id FROM capital_transactions").get() as { ref_type: string; ref_id: number };
  const pr = B.prepare("SELECT id FROM profit_transactions WHERE amount = -5000").get() as { id: number };
  check('A and its reference points at the LOCAL profit row', cap.ref_type === 'profit_transaction' && cap.ref_id === pr.id);
}

// ------------------------------------------------------------------ B. both devices edit the same field, one publishes first
{
  const A = openDb('a2.db'), B = openDb('b2.db');
  const a = new NodeADb(A), b = new NodeADb(B);
  A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  A.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, notes) VALUES (1,'DV-0001',1,1,20000,20000,'in_repair','الأول')").run();
  const store = memoryStore();
  await syncOnce(a, { device: 'phone', peer: 'computer', store });          // A publishes v1
  await syncOnce(b, { device: 'computer', peer: 'phone', store });          // B applies v1, acks
  A.prepare("UPDATE repairs SET notes = 'من الموبايل' WHERE id = 1").run(); // A edits
  B.prepare("UPDATE repairs SET notes = 'من الكومبيوتر' WHERE id = 1").run(); // B edits, neither has published the edit
  await syncOnce(a, { device: 'phone', peer: 'computer', store });          // A publishes its edit
  const packet = await syncOnce(b, { device: 'computer', peer: 'phone', store }); // B publishes its edit
  check('B the computer published its own version', !!packet.packet);
  const applied = await syncOnce(a, { device: 'phone', peer: 'computer', store }); // A receives it
  const q = (await openConflicts(a)).find((c) => c.tbl === 'repairs');
  check('B the two edits become ONE question instead of a silent overwrite', !!q && applied.applied!.conflicts.length === 1, JSON.stringify(applied.applied?.conflicts));
  check('B the phone kept its own value until he answers', (A.prepare('SELECT notes FROM repairs WHERE id = 1').get() as { notes: string }).notes === 'من الموبايل');
  check('B the question shows only notes, with both values', !!q && q.fields.map((f) => f.column).join(',') === 'notes', JSON.stringify(q?.fields));
  // the three choices
  await resolveConflict(a, q!.id, 'local');
  check('B «احتفظ بقيمة الموبايل» keeps the phone value', (A.prepare('SELECT notes FROM repairs WHERE id = 1').get() as { notes: string }).notes === 'من الموبايل');
  check('B and the question is closed', count(A, 'SELECT count(*) AS n FROM sync_conflict WHERE resolved_at IS NULL') === 0);
  check('B the answer is recorded as evidence', (A.prepare('SELECT resolution FROM sync_conflict WHERE id = ?').get(q!.id) as { resolution: string }).resolution === 'local');
  const replay = await applyPacket(a, JSON.parse(JSON.stringify({ ...(await buildPacket(b, 'computer'))! })) as SyncPacket);
  check('B a replay of the same packet inserts nothing and asks nothing', Object.values(replay.inserted).reduce((s, n) => s + n, 0) === 0 && replay.conflicts.length === 0, JSON.stringify(replay.inserted));
}

// ------------------------------------------------------------------ C. two choices on a second question
{
  const A = openDb('a3.db'), B = openDb('b3.db');
  const a = new NodeADb(A), b = new NodeADb(B);
  A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  A.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,20000,20000,'in_repair')").run();
  const store = memoryStore();
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  A.prepare("UPDATE repairs SET labor_cost = 25000, total = 25000 WHERE id = 1").run();
  B.prepare("UPDATE repairs SET labor_cost = 30000, total = 30000 WHERE id = 1").run();
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  const q = (await openConflicts(a)).find((c) => c.tbl === 'repairs')!;
  await resolveConflict(a, q.id, 'remote');
  const row = A.prepare('SELECT labor_cost, total FROM repairs WHERE id = 1').get() as { labor_cost: number; total: number };
  check('C «خد قيمة الكومبيوتر» writes the computer value here', row.labor_cost === 30000 && row.total === 30000, JSON.stringify(row));
  const next = await syncOnce(a, { device: 'phone', peer: 'computer', store });
  check('C and it is not offered again', next.applied === null || next.applied.conflicts.length === 0);
}

// ------------------------------------------------------------------ D. payments: what dedupe does and does not collapse
{
  const A = openDb('a4.db'), B = openDb('b4.db');
  const a = new NodeADb(A), b = new NodeADb(B);
  A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  A.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,90000,90000,'in_repair')").run();
  const store = memoryStore();
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  const pay = (db: Database.Database, amount: number, at: string, note: string | null = null) =>
    db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at, note) VALUES (1,?,?,?)').run(amount, at, note);

  // D1 the same event, typed on both sides with the same timestamp: one row
  pay(A, 20000, '2026-12-13T10:00:00.000Z');
  pay(B, 20000, '2026-12-13T10:00:00.000Z');
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  check('D1 the same payment recorded on both devices counts once on each side',
    count(A, "SELECT count(*) AS n FROM repair_payments WHERE amount = 20000") === 1 && count(B, "SELECT count(*) AS n FROM repair_payments WHERE amount = 20000") === 1,
    `phone=${count(A, 'SELECT count(*) AS n FROM repair_payments')} computer=${count(B, 'SELECT count(*) AS n FROM repair_payments')}`);

  // D2 the same payment typed twice with different timestamps: two rows (counted twice)
  pay(A, 30000, '2026-12-14T09:00:00.000Z');
  pay(B, 30000, '2026-12-14T09:00:05.000Z');
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  check('D2 the same payment with two different timestamps is NOT collapsed (it counts twice)',
    count(A, "SELECT count(*) AS n FROM repair_payments WHERE amount = 30000") === 2, String(count(A, "SELECT count(*) AS n FROM repair_payments WHERE amount = 30000")));

  // D3 two genuinely separate payments that share amount + timestamp + repair: only one survives
  pay(B, 7000, '2026-12-15T11:00:00.000Z', 'دفعة أولى');
  pay(B, 7000, '2026-12-15T11:00:00.000Z', 'دفعة تانية');
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  check('D3 KNOWN RISK: two real payments sharing amount+timestamp are collapsed into one',
    count(A, "SELECT count(*) AS n FROM repair_payments WHERE amount = 7000") === 1, `computer sent 2, phone holds ${count(A, "SELECT count(*) AS n FROM repair_payments WHERE amount = 7000")}`);
}

// ------------------------------------------------------------------ D4. the cash and profit rows of a deduped payment
{
  const A = openDb('a7.db'), B = openDb('b7.db');
  const a = new NodeADb(A), b = new NodeADb(B);
  A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  A.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,90000,90000,'in_repair')").run();
  const store = memoryStore();
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  const at = '2026-12-13T10:00:00.000Z';
  const collect = (db: Database.Database, created: string) => {
    db.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,?)').run(at);
    db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',1,?)").run(created);
    db.prepare("INSERT INTO profit_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',1,?)").run(created);
  };
  collect(A, '2026-12-13T10:00:02.000Z');
  collect(B, '2026-12-13T10:00:47.000Z');   // the same collection, written 45 seconds later on the other device
  for (let i = 0; i < 2; i++) { await syncOnce(a, { device: 'phone', peer: 'computer', store }); await syncOnce(b, { device: 'computer', peer: 'phone', store }); }
  const cash = (db: Database.Database) => count(db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind = 'repair_collection'");
  check('D4 the same collection counts once in the cash book on both devices', cash(A) === 20000 && cash(B) === 20000, `phone=${cash(A)} computer=${cash(B)}`);
  check('D4 and once in the profit book', count(A, "SELECT count(*) AS n FROM profit_transactions WHERE kind = 'repair_collection'") === 1 && count(B, "SELECT count(*) AS n FROM profit_transactions WHERE kind = 'repair_collection'") === 1);
  // two REAL collections of the same amount at different times must both survive
  A.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,5000,'2026-12-16T09:00:00.000Z')").run();
  A.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (5000,'repair_collection','repair',1,'2026-12-16T09:00:01.000Z')").run();
  A.prepare("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,5000,'2026-12-16T11:00:00.000Z')").run();
  A.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (5000,'repair_collection','repair',1,'2026-12-16T11:00:01.000Z')").run();
  for (let i = 0; i < 2; i++) { await syncOnce(a, { device: 'phone', peer: 'computer', store }); await syncOnce(b, { device: 'computer', peer: 'phone', store }); }
  check('D4 two genuinely separate collections of the same amount both survive', count(B, 'SELECT count(*) AS n FROM capital_transactions WHERE amount = 5000') === 2, String(count(B, 'SELECT count(*) AS n FROM capital_transactions WHERE amount = 5000')));
}

// ------------------------------------------------------------------ E. what a packet carries
{
  const A = openDb('a5.db');
  const a = new NodeADb(A);
  A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  A.prepare("INSERT INTO technicians (name, pin_hash) VALUES ('فني','pbkdf2$310000$abc$def')").run();
  const packet = (await buildPacket(a, 'phone'))!;
  check('E a packet carries only the merged tables', JSON.stringify(Object.keys(packet.rows)) === JSON.stringify(['customers']), JSON.stringify(Object.keys(packet.rows)));
  check('E the technician PIN hash never leaves the device', !JSON.stringify(packet).includes('pbkdf2'));
  // The invariant is which tables travel, not how many there are: every table the shop shares must be in the set, and the
  // device-local ones must never be. A pinned total broke the day a synced table was added (shop_profile), which says
  // nothing about whether a PIN hash can leak.
  const expectedMerged = ['categories', 'device_models', 'items', 'item_compatible_models', 'customers', 'suppliers', 'repairs',
    'repair_items', 'repair_payments', 'repair_status_history', 'supplier_purchases', 'supplier_payments',
    'supplier_payment_allocations', 'stock_movements', 'capital_transactions', 'profit_transactions'];
  const notMerged = expectedMerged.filter((t) => !(MERGE_ORDER as readonly string[]).includes(t));
  const extra = (MERGE_ORDER as readonly string[]).filter((t) => !expectedMerged.includes(t));
  check('E every table the shop shares is in the merged set, and the staff table is not',
    notMerged.length === 0 && !(MERGE_ORDER as readonly string[]).includes('technicians'),
    [notMerged.length ? `missing: ${notMerged.join(',')}` : '', extra.length ? `added: ${extra.join(',')}` : ''].filter(Boolean).join(' · ') || `${MERGE_ORDER.length} tables`);
  // `item_compatible_models` is deliberately NOT here: migration 040 made it a shared table (an item's compatible models are
  // shop data). The list is the device-local ones: settings, logs, photos and the sync bookkeeping.
  const forbidden = ['settings', 'activity_log', 'security_events', 'repair_photos',
    'change_log', 'sync_state', 'id_map', 'sync_alias', 'sync_row', 'sync_conflict', 'sync_uid', 'sync_notice'];
  check('E no device-local table can appear in a packet, at any size', forbidden.every((t) => !(MERGE_ORDER as readonly string[]).includes(t)));
}

// ------------------------------------------------------------------ F. an ack from before a reinstall is ignored
{
  const A = openDb('a6.db');
  const a = new NodeADb(A);
  A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  const store = memoryStore();
  const first = await syncOnce(a, { device: 'phone', peer: 'computer', store });
  check('F the packet names the journal it came from', typeof first.packet?.instance === 'string' && first.packet.instance.length === 32, String(first.packet?.instance));
  const pendingBefore = count(A, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL');
  // an ack written for a different database must not mark anything as delivered
  await store.put('sync/ack-phone.json', JSON.stringify({ throughSeq: 999999, instance: 'ffffffffffffffffffffffffffffffff' }));
  const stale = await syncOnce(a, { device: 'phone', peer: 'computer', store });
  check('F an ack naming another journal marks nothing as sent', stale.acknowledged === 0 && count(A, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL') === pendingBefore);
  // the real ack, for this journal, is honoured
  await store.put('sync/ack-phone.json', JSON.stringify({ throughSeq: first.packet!.throughSeq, instance: first.packet!.instance }));
  const real = await syncOnce(a, { device: 'phone', peer: 'computer', store });
  check('F the ack for this journal is honoured', real.acknowledged > 0 && count(A, 'SELECT count(*) AS n FROM change_log WHERE sent_at IS NULL') === 0, String(real.acknowledged));
}

// ------------------------------------------------------------------ G. a delete is reported, never applied
{
  const A = openDb('a8.db'), B = openDb('b8.db');
  const a = new NodeADb(A), b = new NodeADb(B);
  A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  A.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,20000,20000,'in_repair')").run();
  A.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (2,'DV-0002',2,1,30000,30000,'in_repair')").run();
  const store = memoryStore();
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  const visible = (db: Database.Database) => count(db, 'SELECT count(*) AS n FROM repairs WHERE deleted_at IS NULL');

  // G1 a delete is a TOMBSTONE decided by the clock, never a question (his rule: «لازم أي تعديل يروح بتاريخه»)
  A.prepare("UPDATE repairs SET deleted_at = '2026-12-20T12:00:00.000Z', updated_at = '2026-12-20T12:00:00.000Z' WHERE id = 1").run();
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  check('G1 a tombstone newer than the row deletes it on the computer too', visible(B) === 1, `visible=${visible(B)}`);
  check('G1 and he is asked nothing about it', (await openNotices(b)).length === 0, JSON.stringify(await openNotices(b)));
  check('G1 the tombstone carries its own time', (B.prepare('SELECT deleted_at FROM repairs WHERE id = 1').get() as { deleted_at: string | null }).deleted_at === '2026-12-20T12:00:00.000Z');

  // G2 the same deletion coming again changes nothing and still asks nothing
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  check('G2 replaying the deletion is a no-op', (await openNotices(b)).length === 0 && visible(B) === 1);

  // G3 a genuinely NEWER edit on the computer brings it back — that is the clock rule, not a resurrection
  // an undelete is an edit that clears the flag — that is what the app does when he puts a device back
  B.prepare("UPDATE repairs SET notes = 'رجعت بتعديل أحدث', deleted_at = NULL, updated_at = '2026-12-21T09:00:00.000Z' WHERE id = 1").run();
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  check('G3 an edit newer than the tombstone brings the row back', visible(A) === 2, `visible=${visible(A)}`);
  check('G3 with his new value', (A.prepare('SELECT notes FROM repairs WHERE id = 1').get() as { notes: string | null }).notes === 'رجعت بتعديل أحدث');

  // G4 a hard delete on the other device is a tombstone here too: the row stays, flagged, and nothing is asked
  B.prepare("INSERT INTO customers (name) VALUES ('عميل قديم')").run();
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  const custId = (B.prepare("SELECT id FROM customers WHERE name = 'عميل قديم'").get() as { id: number }).id;
  B.prepare('DELETE FROM customers WHERE id = ?').run(custId);
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  const custRow = A.prepare("SELECT deleted_at FROM customers WHERE name = 'عميل قديم'").get() as { deleted_at: string | null } | undefined;
  check('G4 a row deleted outright on the other device is flagged here, not silently dropped', !!custRow && custRow.deleted_at !== null, JSON.stringify(custRow));
  check('G4 and nothing is asked about it', (await openNotices(a)).length === 0, JSON.stringify(await openNotices(a)));

  // G5 taking the other device's version of a conflict cannot hide a local row either
  A.prepare("UPDATE repairs SET notes = 'على الموبايل' WHERE id = 2").run();
  B.prepare("UPDATE repairs SET notes = 'على الكومبيوتر' WHERE id = 2").run();
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  const q = (await openConflicts(a)).find((c) => c.tbl === 'repairs');
  const before = count(A, 'SELECT count(*) AS n FROM repairs WHERE deleted_at IS NULL');
  if (q) await resolveConflict(a, q.id, 'remote');
  check('G5 choosing the other version never deletes or un-deletes a row on its own',
    count(A, 'SELECT count(*) AS n FROM repairs WHERE deleted_at IS NULL') === before, `${before} -> ${count(A, 'SELECT count(*) AS n FROM repairs WHERE deleted_at IS NULL')}`);
}

// ------------------------------------------------------------------ H. a later batch pointing at a deduped copy
{
  const A = openDb('a9.db'), B = openDb('b9.db');
  const a = new NodeADb(A), b = new NodeADb(B);
  A.prepare("INSERT INTO categories (name) VALUES ('قطع')").run();
  A.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
  A.prepare("INSERT INTO items (name, name_norm, category_id) VALUES ('شاشة','شاشه',1)").run();
  A.prepare("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (1,10,'opening_balance')").run();
  A.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,20000,20000,'in_repair')").run();
  const T = '2026-12-13T09:00:00.000Z';
  A.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, ref_type, ref_id, created_at) VALUES (1,-1,'repair_usage','repair',1,?)").run(T);
  const store = memoryStore();
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  // the same movement typed twice more on the computer: each copy dedupes onto the phone's one row
  B.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, ref_type, ref_id, created_at) VALUES (1,-1,'repair_usage','repair',1,?)").run(T);
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  B.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, ref_type, ref_id, created_at) VALUES (1,-1,'repair_usage','repair',1,?)").run(T);
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  await syncOnce(a, { device: 'phone', peer: 'computer', store });
  // The rule since b95b1b5: a movement's identity is its OWN uid, never a clock — so a movement that is re-sent (the same
  // row, the same uid) is applied once, and a second movement that merely LOOKS the same is a second real operation, which
  // is what the shop actually did. This block used to assert content-dedupe, which that commit deliberately removed.
  check('H a movement re-sent with the same uid is applied once', count(A, "SELECT count(*) AS n FROM stock_movements WHERE reason = 'repair_usage'") === 3,
    String(count(A, "SELECT count(*) AS n FROM stock_movements WHERE reason = 'repair_usage'")));
  check('H and the two devices agree on the book', (A.prepare("SELECT quantity FROM items WHERE id = 1").get() as { quantity: number }).quantity ===
    (B.prepare("SELECT quantity FROM items WHERE id = 1").get() as { quantity: number }).quantity,
    JSON.stringify({ phone: (A.prepare('SELECT quantity FROM items WHERE id = 1').get() as { quantity: number }).quantity, computer: (B.prepare('SELECT quantity FROM items WHERE id = 1').get() as { quantity: number }).quantity }));
  // a later row on the computer points at the last movement: the phone must translate it to its own id, not park it
  const second = (B.prepare('SELECT id FROM stock_movements ORDER BY id DESC LIMIT 1').get() as { id: number }).id;
  B.prepare("INSERT INTO capital_transactions (amount, kind, note, ref_type, ref_id) VALUES (-1000,'adjustment','تصحيح','stock_movement',?)").run(second);
  await syncOnce(b, { device: 'computer', peer: 'phone', store });
  const late = await syncOnce(a, { device: 'phone', peer: 'computer', store });
  const cap = A.prepare("SELECT ref_type, ref_id FROM capital_transactions WHERE kind = 'adjustment'").get() as { ref_type: string; ref_id: number } | undefined;
  const localMove = (A.prepare("SELECT id FROM stock_movements WHERE reason = 'repair_usage' ORDER BY id DESC LIMIT 1").get() as { id: number }).id;
  check('H a later row that points at a movement is translated to the local id, not held', !!cap && cap.ref_type === 'stock_movement' && cap.ref_id === localMove, JSON.stringify({ cap, localMove, conflicts: late.applied?.conflicts }));
  check('H and nothing is left parked', count(A, 'SELECT count(*) AS n FROM sync_conflict WHERE resolved_at IS NULL') === 0);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
