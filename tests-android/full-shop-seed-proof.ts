// Run: npx tsx tests-android/full-shop-seed-proof.ts (from the repo root; also works from backend/)
//
// REPLACED subject: the full-shop SEED is gone. The first transfer is a bootstrap snapshot, and
// what must be proven is its completeness — every shared table, children under the right parents,
// a deleted repair arriving tombstoned with no notice, the phone quiet afterwards. seedQueueOnce
// is a no-op and must stay one.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol-harness';
import { MERGE_ORDER, openReview } from '../backend/src/core/sync/merge';
import { seedQueueOnce } from '../backend/src/core/sync/firestore';
import { openConflictCount, openNotices } from '../backend/src/core/sync/conflicts';
import { shopDigest } from '../backend/src/core/sync/canonical';
import { localBootstrap } from '../backend/src/core/sync/protocol';
import { pendingChanges } from '../backend/src/core/database/changeLog';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
const P = pc.db;
await P.run("INSERT INTO categories (name) VALUES ('شاشات')");
await P.run("INSERT INTO device_models (name, name_norm) VALUES ('Galaxy A12','galaxya12')");
await P.run("INSERT INTO items (name, name_norm, category_id, quantity, purchase_price, sell_price) VALUES ('شاشة A12','شاشة a12',1,0,10000,15000)");
await P.run('INSERT INTO item_compatible_models (item_id, device_model_id) VALUES (1,1)');
await P.run("INSERT INTO stock_movements (item_id, change_qty, reason) VALUES (1,5,'purchase_receipt')");
await P.run("INSERT INTO customers (name, phone) VALUES ('محمد','0100')");
await P.run("INSERT INTO suppliers (name, phone) VALUES ('مورد الشاشات','0111')");
await P.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair')");
await P.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, deleted_at) VALUES (2,'DV-0002',2,1,30000,30000,'in_repair','2026-12-01T00:00:00.000Z')");
await P.run("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (1,1,'شاشة A12',1,15000,10000)");
await P.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,'2026-12-13T10:00:00.000Z')");
await P.run("INSERT INTO repair_status_history (repair_id, from_status, to_status) VALUES (1,NULL,'in_repair')");
await P.run("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id) VALUES (20000,'repair_collection','repair',1)");
await P.run("INSERT INTO profit_transactions (amount, kind, ref_type, ref_id) VALUES (20000,'repair_collection','repair',1)");
await P.run("INSERT INTO supplier_purchases (supplier_id, item_name, quantity, unit_cost, total_cost, paid_amount) VALUES (1,'شاشة A12',10,10000,100000,0)");
await P.run("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (1,40000,'2026-12-13T11:00:00.000Z')");
await P.run('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (1,1,40000)');

check('the seed is a no-op now', (await seedQueueOnce(P, 'pc')) === 0 && (await seedQueueOnce(phone.db, 'android')) === 0);

await pairAndBootstrap(pc, phone);
check('the phone verified the snapshot', (await localBootstrap(phone.db)).state === 'verified', JSON.stringify(await localBootstrap(phone.db)));
let allMatch = true;
const mismatched: string[] = [];
for (const tbl of MERGE_ORDER) {
  const a = await count(pc.db, `SELECT COUNT(*) AS n FROM "${tbl}"`);
  const b = await count(phone.db, `SELECT COUNT(*) AS n FROM "${tbl}"`);
  if (a !== b) { allMatch = false; mismatched.push(`${tbl}:${a}!=${b}`); }
}
check('every shared table arrived complete', allMatch, mismatched.join(' '));
check('record-by-record digests match', (await shopDigest(phone.db)) === (await shopDigest(pc.db)));
const child = await phone.db.get<{ code: string; item: string }>(
  `SELECT r.device_code AS code, i.name AS item FROM repair_items ri
   JOIN repairs r ON r.id = ri.repair_id JOIN items i ON i.id = ri.item_id`);
check('children sit under the right parents', child?.code === 'DV-0001' && child?.item === 'شاشة A12', JSON.stringify(child));
const compat = await phone.db.get<{ item: string; model: string }>(
  `SELECT i.name AS item, m.name AS model FROM item_compatible_models c
   JOIN items i ON i.id = c.item_id JOIN device_models m ON m.id = c.device_model_id`);
check('the compatible-model link arrived pointing at the right rows',
  compat?.item === 'شاشة A12' && compat?.model === 'Galaxy A12', JSON.stringify(compat));
check('a deleted repair arrives tombstoned, not live',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0002' AND deleted_at IS NOT NULL")) === 1);
check('with no notice, no question and no review entry',
  (await openNotices(phone.db)).length === 0 && (await openConflictCount(phone.db)) === 0
  && (await openReview(phone.db)).length === 0);
check('the phone queues nothing back', (await pendingChanges(phone.db, 200)).length === 0);
check('paid_amount recomputed locally, not doubled',
  (await phone.db.get<{ paid_amount: number }>('SELECT paid_amount FROM supplier_purchases'))?.paid_amount === 40000);

await fake.close();
done();
