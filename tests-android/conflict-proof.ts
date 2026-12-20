/**
 * Rows both devices changed (protocol 2): no owner question. Two gates are asserted here:
 *   1. applying the same bundle twice duplicates no stock or cash movement;
 *   2. a same-field edit is decided by Firestore acceptance order (never a device clock), the loser
 *      goes to the review log, and a sequential edit made after seeing the winner applies normally.
 * Run from backend/: npx tsx ../tests-android/conflict-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle, MERGE_ORDER, openReview, setFieldState, type MergeBundle } from '../backend/src/core/sync/merge';
import { openConflictCount, openConflicts, resolveConflict } from '../backend/src/core/sync/conflicts';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-conflict-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const openDb = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };
const A = openDb('a.db'); const B = openDb('b.db');
const a = new NodeADb(A.db);

B.db.prepare("INSERT INTO categories (name) VALUES ('قطع')").run();
B.db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity) VALUES ('شاشة','شاشة',1,90000,60000,0)").run();
B.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time) VALUES (1,5,'opening_balance',60000)").run();
B.db.prepare("INSERT INTO customers (name) VALUES ('محمد')").run();
B.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, parts_total, labor_cost, discount, total, status) VALUES (1,'DV-0001',1,90000,20000,0,110000,'in_repair')").run();
B.db.prepare("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (1,1,'شاشة',1,90000,60000)").run();
B.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, ref_type, ref_id) VALUES (1,-1,'repair_usage','repair',1)").run();
B.db.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id) VALUES (60000,'repair_collection','repair',1)").run();

const dump = (db: Database.Database): MergeBundle => {
  const rows: MergeBundle['rows'] = {};
  for (const t of MERGE_ORDER) rows[t] = db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[];
  return { from: 'computer', rows };
};
const bundle = dump(B.db);
const first = await applyMergeBundle(a, bundle);
check('the clean merge files nothing', first.conflicts.length === 0 && (await openConflictCount(a)) === 0);
const localRepair = A.db.prepare("SELECT * FROM repairs WHERE repair_number = 1").get() as { id: number; labor_cost: number; total: number };
const movements = () => (A.db.prepare('SELECT count(*) AS n FROM stock_movements').get() as { n: number }).n;
const cash = () => (A.db.prepare('SELECT count(*) AS n FROM capital_transactions').get() as { n: number }).n;
const movesAfterFirst = movements(), cashAfterFirst = cash();
check('the merge brought the two stock movements and one cash row', movesAfterFirst === 2 && cashAfterFirst === 1, `moves=${movesAfterFirst} cash=${cashAfterFirst}`);

// gate 1: the same bundle again must add nothing at all
const second = await applyMergeBundle(a, bundle);
check('gate 1: applying the same bundle twice duplicates no stock movement', movements() === movesAfterFirst, `${movements()} vs ${movesAfterFirst}`);
check('gate 1: and no cash movement', cash() === cashAfterFirst);
check('gate 1: and inserts nothing anywhere', Object.values(second.inserted).reduce((s, n) => s + n, 0) === 0);

// gate 2: both edit the same fields from the same base — a question, and his value stays until he answers
A.db.prepare("UPDATE repairs SET labor_cost = 25000, total = 115000, updated_by = 'المدير' WHERE id = ?").run(localRepair.id);
await setFieldState(a, 'repairs', localRepair.id, ['labor_cost', 'total'], 'android', 50, '2026-12-17T10:00:00.000Z');
B.db.prepare("UPDATE repairs SET labor_cost = 30000, total = 120000 WHERE repair_number = 1").run();
const incoming = (acceptedAt: string, base: Record<string, unknown>) => {
  const d = dump(B.db);
  d.rows.repairs = (d.rows.repairs ?? []).map((r) => ({ ...r, __author: 'computer', __seq: 51, __acceptedAt: acceptedAt,
    __changed: ['labor_cost', 'total'], __base: { fields: base, deleted: false } }));
  return d as never;
};
const third = await applyMergeBundle(a, incoming('2026-12-17T11:00:00.000Z', { labor_cost: 20000, total: 110000 }));
const cost = () => (A.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(localRepair.id) as { labor_cost: number }).labor_cost;
check('gate 2: a same-field two-sided edit is filed as a question', third.conflicts.length === 1 && (await openConflictCount(a)) === 1,
  JSON.stringify(third.conflicts));
check('gate 2: his own value stays on the row', cost() === 25000, `labor_cost=${cost()}`);
const q2 = (await openConflicts(a))[0];
check('gate 2: the question carries both versions', !!q2
  && q2.fields.some((f) => f.column === 'labor_cost' && Number(f.local) === 25000 && Number(f.remote) === 30000),
  JSON.stringify(q2?.fields ?? []));
if (q2) await resolveConflict(a, q2.id, 'remote');
check('gate 2: his answer applies and closes it', cost() === 30000 && (await openConflictCount(a)) === 0, `labor_cost=${cost()}`);
const review1 = await openReview(a);
check('gate 2: nothing was silently overwritten', !review1.some((e) => e.column === 'labor_cost'),
  JSON.stringify(review1));

// the other acceptance order: a local edit Firestore has not accepted yet loses to the accepted incoming one
A.db.prepare("UPDATE repairs SET labor_cost = 27000, total = 117000, updated_by = 'المدير' WHERE id = ?").run(localRepair.id);
await setFieldState(a, 'repairs', localRepair.id, ['labor_cost', 'total'], 'android', 52, null);
B.db.prepare("UPDATE repairs SET labor_cost = 40000, total = 130000 WHERE repair_number = 1").run();
await applyMergeBundle(a, incoming('2026-12-17T12:00:00.000Z', { labor_cost: 25000, total: 115000 }));
check('an accepted incoming edit is a question too, and the local value is kept',
  cost() === 27000 && (await openConflictCount(a)) === 1, `labor_cost=${cost()} questions=${await openConflictCount(a)}`);
const q3 = (await openConflicts(a))[0];
if (q3) await resolveConflict(a, q3.id, 'remote');
check('his answer takes the incoming version', cost() === 40000 && (await openConflictCount(a)) === 0, `labor_cost=${cost()}`);

// sequential: an edit made after seeing the winning value has it as its base and applies normally
B.db.prepare("UPDATE repairs SET labor_cost = 45000, total = 135000 WHERE repair_number = 1").run();
const seq = await applyMergeBundle(a, incoming('2026-12-17T13:00:00.000Z', { labor_cost: 40000, total: 130000 }));
check('a sequential edit applies normally', seq.conflicts.length === 0
  && (A.db.prepare('SELECT labor_cost FROM repairs WHERE id = ?').get(localRepair.id) as { labor_cost: number }).labor_cost === 45000);
const localCustomer = A.db.prepare("SELECT id FROM customers WHERE name = 'محمد'").get() as { id: number };
const lineRepairId = (A.db.prepare('SELECT repair_id FROM repair_items').get() as { repair_id: number }).repair_id;
check('its references still point at the LOCAL rows', (A.db.prepare('SELECT customer_id FROM repairs WHERE id = ?').get(localRepair.id) as { customer_id: number }).customer_id === localCustomer.id && lineRepairId === localRepair.id, `customer=${localCustomer.id} line.repair_id=${lineRepairId} repair=${localRepair.id}`);
check('no stock or cash movement was duplicated by any of it', movements() === movesAfterFirst && cash() === cashAfterFirst, `moves=${movements()} cash=${cash()}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
