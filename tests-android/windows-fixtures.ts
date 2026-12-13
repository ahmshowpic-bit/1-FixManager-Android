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
import { openConflicts, resolveConflict } from '../backend/src/core/sync/conflicts';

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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
