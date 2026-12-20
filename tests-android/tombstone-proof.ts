// Run: npx tsx tests-android/tombstone-proof.ts (from the repo root; also works from backend/)
//
// Tombstones under protocol 2: a delete wins over a concurrent edit whatever the clocks say
// (the edit goes to the review log, no question, no notice), replay never resurrects, and a
// deliberate restore AFTER seeing the tombstone brings the row back. The old clock-decides
// resurrection cases are obsolete and replaced by acceptance order.
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openReview } from '../backend/src/core/sync/merge';
import { openConflictCount, openNotices } from '../backend/src/core/sync/conflicts';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','0100')");
await pc.db.run("INSERT INTO categories (name) VALUES ('شاشات')");
await pc.db.run("INSERT INTO items (name, name_norm, category_id, quantity, purchase_price, sell_price) VALUES ('شاشة','شاشة',1,0,10000,15000)");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (2,'DV-0002',2,1,30000,30000,'in_repair')");
await pc.db.run("INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time) VALUES (1,1,'شاشة',1,15000,10000)");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };
const live = async (d: Device, code: string) =>
  count(d.db, `SELECT COUNT(*) AS n FROM repairs WHERE device_code = '${code}' AND deleted_at IS NULL`);

// computer deletes DV-0001 while the phone edits it, stamps lying in both directions
await phone.db.run("UPDATE repairs SET notes = 'تعديل متزامن', updated_at = '2999-01-01T00:00:00.000Z' WHERE device_code = 'DV-0001'");
await pc.db.run("UPDATE repairs SET deleted_at = '2020-01-01T00:00:00.000Z' WHERE device_code = 'DV-0001'");
await both();
check('the tombstone wins on both devices, clock stamps notwithstanding',
  (await live(phone, 'DV-0001')) === 0 && (await live(pc, 'DV-0001')) === 0);
check('the concurrent edit is in the review log, not asked about and not noticed',
  (await openReview(pc.db)).concat(await openReview(phone.db))
    .some((e) => (e.reason === 'edit-vs-delete' || e.reason === 'delete-vs-edit'))
  && (await openConflictCount(pc.db)) + (await openConflictCount(phone.db)) === 0
  && (await openNotices(pc.db)).length + (await openNotices(phone.db)).length === 0);
await both();
check('replay does not resurrect it', (await live(phone, 'DV-0001')) === 0 && (await live(pc, 'DV-0001')) === 0);

// the phone deletes DV-0002: tombstone on the computer, row kept flagged
await phone.db.run("UPDATE repairs SET deleted_at = '2026-12-17T10:00:00.000Z' WHERE device_code = 'DV-0002'");
await both();
check('a phone delete tombstones on the computer, row kept',
  (await live(pc, 'DV-0002')) === 0
  && (await count(pc.db, "SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0002'")) === 1);

// deliberate restore by the side that saw the tombstone
await pc.db.run("UPDATE repairs SET deleted_at = NULL, notes = 'رجعت قصدًا' WHERE device_code = 'DV-0002'");
await both();
check('a deliberate restore after seeing the tombstone brings it back on both',
  (await live(phone, 'DV-0002')) === 1
  && (await phone.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0002'"))?.notes === 'رجعت قصدًا');

// delivery arrives with its stamp; an older undelivery does not undo it
await pc.db.run("UPDATE repairs SET status = 'delivered', delivered_at = '2026-12-17T12:00:00.000Z' WHERE device_code = 'DV-0002'");
await both();
await phone.db.run("UPDATE repairs SET status = 'in_repair' WHERE device_code = 'DV-0002'");
await both();
check('delivery stands against a later undelivery attempt',
  (await pc.db.get<{ status: string }>("SELECT status FROM repairs WHERE device_code = 'DV-0002'"))?.status === 'delivered'
  && (await openReview(pc.db)).some((e) => e.reason === 'delivery-stands'));

// a repair part soft-deleted keeps its row, flagged, on the other device
await pc.db.run("UPDATE repair_items SET deleted_at = '2026-12-17T13:00:00.000Z'");
await both();
check('a soft-deleted part travels flagged, row kept',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_items WHERE deleted_at IS NOT NULL')) === 1);

await fake.close();
done();
