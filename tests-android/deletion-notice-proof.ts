// Run: npx tsx tests-android/deletion-notice-proof.ts (from the repo root; also works from backend/)
//
// Deletion notices are gone under protocol 2: a tombstone is simply the agreed state. A deleted
// row in the snapshot arrives tombstoned with no notice, a concurrent edit loses to the delete
// and is review-logged (the old «newer edit stands and travels back» clock rule is obsolete),
// and a deliberate restore after seeing the tombstone travels back normally.
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openReview } from '../backend/src/core/sync/merge';
import { openConflictCount, openNotices } from '../backend/src/core/sync/conflicts';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','0100')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, deleted_at) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair','2026-12-01T00:00:00.000Z')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (2,'DV-0002',2,1,30000,30000,'in_repair')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (3,'DV-0003',3,1,20000,20000,'in_repair')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };
const live = async (d: Device, code: string) =>
  count(d.db, `SELECT COUNT(*) AS n FROM repairs WHERE device_code = '${code}' AND deleted_at IS NULL`);
const quiet = async () =>
  (await openNotices(pc.db)).length + (await openNotices(phone.db)).length === 0
  && (await openConflictCount(pc.db)) + (await openConflictCount(phone.db)) === 0;

check('A: a repair deleted before pairing arrives tombstoned, not live, with no notice',
  (await live(phone, 'DV-0001')) === 0
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM repairs WHERE device_code = 'DV-0001'")) === 1
  && await quiet());

// B: untouched on the phone, deleted on the computer
await pc.db.run("UPDATE repairs SET deleted_at = '2026-12-17T10:00:00.000Z' WHERE device_code = 'DV-0002'");
await both();
check('B: an untouched row tombstones quietly', (await live(phone, 'DV-0002')) === 0 && await quiet());

// C: concurrent phone edit vs computer delete — delete wins, edit review-logged, nothing travels back live
await phone.db.run("UPDATE repairs SET notes = 'تعديل متزامن', updated_at = '2999-01-01T00:00:00.000Z' WHERE device_code = 'DV-0003'");
await pc.db.run("UPDATE repairs SET deleted_at = '2020-01-01T00:00:00.000Z' WHERE device_code = 'DV-0003'");
await both();
check('C: the tombstone wins over the concurrent edit on both devices',
  (await live(phone, 'DV-0003')) === 0 && (await live(pc, 'DV-0003')) === 0);
check('C: the edit is in the review log, no notice, no question',
  (await openReview(pc.db)).concat(await openReview(phone.db))
    .some((e) => e.reason === 'edit-vs-delete' || e.reason === 'delete-vs-edit')
  && await quiet());
await both();
check('D: replay resurrects nothing and notices nothing',
  (await live(phone, 'DV-0003')) === 0 && (await live(pc, 'DV-0003')) === 0 && await quiet());

// deliberate restore by the phone, which saw the tombstone
await phone.db.run("UPDATE repairs SET deleted_at = NULL, notes = 'رجعت قصدًا' WHERE device_code = 'DV-0003'");
await both();
check('a deliberate restore after seeing the tombstone travels back',
  (await live(pc, 'DV-0003')) === 1
  && (await pc.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0003'"))?.notes === 'رجعت قصدًا'
  && await quiet());

await fake.close();
done();
