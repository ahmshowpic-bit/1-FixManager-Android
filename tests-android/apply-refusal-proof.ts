// Run: npx tsx ../tests-android/apply-refusal-proof.ts (from backend/)
//
// The failure on his phone (build 4aea52a): the link succeeded, some rows applied, and from then on every exchange ended with
// «خطأ داخلي في قاعدة البيانات» — our wrapper for any SQLite error that escapes the per-row guard in the merge. This proof
// pins the two ways a single row escaped it and shows each one now ends as one row, with the rest of the bundle applied:
//
//  1. A device he already handed over (delivered_at frozen by 004_devices.sql) arriving again with the other device's
//     delivery time. The trigger refuses the write with a plain message ('delivered_at is immutable once set'), which the
//     guard did not recognise, so it rethrew and killed the whole exchange on every tick.
//  2. Any other refusal whose text has none of SQLite's four well-known sentences — here a trigger that speaks Arabic, as an
//     older build's trigger does. It must land in the rejected list, not take the bundle down.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient, type ChangeDocument } from '../backend/src/core/sync/firestoreClient';
import { applyDocuments, firestoreExchange } from '../backend/src/core/sync/firestore';
import { fakeFirestore } from './firestore-fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-refusal-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'src/migrations');
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return new NodeADb(o.db);
};

const pc = open('pc.db');
const phone = open('phone.db');

await pc.run("INSERT INTO customers (name, phone) VALUES ('سيد عبد الله','01000000001')");
await pc.run("INSERT INTO categories (name) VALUES ('شاشات')");
await pc.run("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity, updated_by) VALUES ('شاشة A52','شاشة a52',1,90000,60000,4,'أحمد')");
// handed over on the computer at 21:00
await pc.run(`INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_model, parts_total, labor_cost, discount, total, delivered_at, status, updated_by)
  VALUES (200,'DV-0200','PC',200,1,'A52',90000,20000,0,110000,'2026-12-16T21:00:00.000Z','delivered','أحمد')`);

const fake = await fakeFirestore();
const target = { projectId: 'demo-refusal', apiKey: 'unused', baseUrl: fake.url };
const pcClient = createFirestoreClient(target); const phoneClient = createFirestoreClient(target);
pcClient.useToken('owner', 'shop-1'); phoneClient.useToken('owner', 'shop-1');
await firestoreExchange(pc, pcClient, 'pc');
await firestoreExchange(phone, phoneClient, 'android');

const repair = await phone.get<{ id: number; delivered_at: string | null }>("SELECT id, delivered_at FROM repairs WHERE device_code = 'DV-0200'");
check('the phone has the device he handed over on the computer', repair?.delivered_at === '2026-12-16T21:00:00.000Z', JSON.stringify(repair));
const uidRow = await phone.get<{ uid: string }>("SELECT uid FROM sync_uid WHERE tbl = 'repairs' AND local_id = ?", repair!.id);
const rowId = (await pc.get<{ id: number }>("SELECT id FROM repairs WHERE device_code = 'DV-0200'"))!.id;
const doc = (over: Partial<ChangeDocument>): ChangeDocument => ({
  id: crypto.randomUUID(), instance: 'pc-1', seq: 9000, device: 'pc', tbl: 'repairs', rowId, op: 'update',
  at: '2026-12-16T22:00:00.000Z', row: null, uid: uidRow?.uid ?? null, agreed: false, parents: '[]', ...over,
});

// ---- 1. the same device, handed over on both sides seconds apart
const pcRow = await pc.get<Record<string, unknown>>("SELECT * FROM repairs WHERE device_code = 'DV-0200'");
const secondTime = { ...pcRow, delivered_at: '2026-12-16T21:00:04.000Z' };
let thrown = '';
try {
  await applyDocuments(phone, 'pc', [doc({ agreed: true, row: JSON.stringify(secondTime) })]);
} catch (e) { thrown = String((e as Error)?.message ?? e); }
check('a second delivery time does not kill the exchange', thrown === '', thrown);
const after = await phone.get<{ delivered_at: string | null }>("SELECT delivered_at FROM repairs WHERE device_code = 'DV-0200'");
check('the delivery he already recorded here keeps its own time', after?.delivered_at === '2026-12-16T21:00:00.000Z', JSON.stringify(after));

// ---- 2. a row the phone's own trigger refuses with a plain Arabic message (an older build's wording)
await phone.run(`CREATE TRIGGER t_phone_refuses_customer BEFORE INSERT ON customers
  BEGIN SELECT RAISE(ABORT, 'العميل ده مش مسموح'); END`);
const pcItem = await pc.get<Record<string, unknown>>("SELECT * FROM items WHERE name = 'شاشة A52'");
let thrown2 = '';
let rejected = 0;
let itemLanded = false;
try {
  const one = await applyDocuments(phone, 'pc', [
    doc({ tbl: 'customers', rowId: 501, uid: null, seq: 9001, row: JSON.stringify({ id: 501, name: 'عميل جديد', phone: null }) }),
    doc({ tbl: 'items', rowId: 502, uid: null, seq: 9002, row: JSON.stringify({ ...pcItem, id: 502, name: 'بطارية', internal_code: null }) }),
  ]);
  rejected = one.rejected?.length ?? 0;
  itemLanded = ((await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM items WHERE name = 'بطارية'"))?.n ?? 0) === 1;
} catch (e) { thrown2 = String((e as Error)?.message ?? e); }
check('a row the database refuses does not kill the rest of the batch', thrown2 === '', thrown2);
check('it is filed as one rejected row', rejected === 1, `rejected=${rejected}`);
check('the row behind it still landed', itemLanded);

// ---- 3. a row that cannot even be FILED (the bookkeeping table is itself unusable) must not take the batch down
await phone.run('ALTER TABLE sync_conflict DROP COLUMN detail');
let thrown3 = '', rejected3 = 0, item3 = false;
try {
  const one = await applyDocuments(phone, 'pc', [
    doc({ tbl: 'customers', rowId: 601, uid: null, seq: 9201, row: JSON.stringify({ id: 601, name: 'عميل تالت', phone: null }) }),
    doc({ tbl: 'items', rowId: 602, uid: null, seq: 9202, row: JSON.stringify({ ...pcItem, id: 602, name: 'جراب', internal_code: null }) }),
  ]);
  rejected3 = one.rejected?.length ?? 0;
  item3 = ((await phone.get<{ n: number }>("SELECT COUNT(*) AS n FROM items WHERE name = 'جراب'"))?.n ?? 0) === 1;
} catch (e) { thrown3 = String((e as Error)?.message ?? e); }
check('3: a row that cannot be filed does not kill the batch', thrown3 === '', thrown3);
check('3: it is still reported, with its own reason', rejected3 === 1, `rejected=${rejected3}`);
check('3: and the row behind it still landed', item3);

// put the column back: the point was the failure, not a permanently broken phone
await phone.run('ALTER TABLE sync_conflict ADD COLUMN detail TEXT');

// ---- 4. and the whole cycle stays clean afterwards
let cycleError = '';
try { await firestoreExchange(phone, phoneClient, 'android'); await firestoreExchange(pc, pcClient, 'pc'); } catch (e) { cycleError = String((e as Error)?.message ?? e); }
check('the next exchange on both sides ends clean', cycleError === '', cycleError);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
