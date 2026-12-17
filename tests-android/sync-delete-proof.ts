// Run: npx tsx tests-android/sync-delete-proof.ts (from the repo root; also works from backend/)
//
// A delete is a versioned tombstone (protocol 2): it wins over a concurrent edit (that edit goes to
// the review log, never resurrects the row), an old copy never brings it back, only a deliberate
// restore by someone who had seen the tombstone does, and no question/notice is ever filed.
// Device clocks are never consulted: the stamps below are deliberately misleading.
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openReview } from '../backend/src/core/sync/merge';
import { openConflictCount, openNotices } from '../backend/src/core/sync/conflicts';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('جوزيف','0111')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, code_prefix, customer_id, labor_cost, total, status, problem) VALUES (1,'DV-0172',172,'MB',1,50000,50000,'in_repair','شاشة')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };
const alive = async (d: Device, tbl: string) =>
  (await d.db.get<{ deleted_at: string | null }>(`SELECT deleted_at FROM ${tbl} WHERE id = 1`))?.deleted_at === null;

// 1. concurrent delete vs edit: tombstone wins, edit is logged, nothing asked
await phone.db.run("UPDATE repairs SET notes = 'تعديل قبل الحذف' WHERE id = 1");
await pc.db.run("UPDATE repairs SET deleted_at = '2020-01-01T00:00:00.000Z' WHERE id = 1");  // old stamp on purpose
await both();
check('the tombstone wins on the computer', !(await alive(pc, 'repairs')));
check('and on the phone, despite the delete carrying an old device-clock stamp', !(await alive(phone, 'repairs')));
check('no question and no notice about the delete',
  (await openConflictCount(pc.db)) === 0 && (await openConflictCount(phone.db)) === 0
  && (await openNotices(pc.db)).length === 0 && (await openNotices(phone.db)).length === 0);
check('the concurrent edit is preserved in the review log',
  (await openReview(pc.db)).some((e) => e.reason === 'delete-vs-edit' || e.reason === 'edit-vs-delete')
  || (await openReview(phone.db)).some((e) => e.reason === 'delete-vs-edit' || e.reason === 'edit-vs-delete'),
  JSON.stringify([...(await openReview(pc.db)), ...(await openReview(phone.db))].map((e) => e.reason)));

// 2. an old live copy re-sent afterwards does not resurrect it
await both();
check('replaying exchanges does not resurrect the row', !(await alive(pc, 'repairs')) && !(await alive(phone, 'repairs')));

// 3. deliberate restore: an edit whose base shows the author had seen the tombstone brings it back
await phone.db.run("UPDATE repairs SET deleted_at = NULL, notes = 'رجعته قصدًا' WHERE id = 1");
await both();
check('a deliberate restore after seeing the tombstone brings the row back on both',
  (await alive(pc, 'repairs')) && (await alive(phone, 'repairs')));
check('with the restoring value',
  (await pc.db.get<{ notes: string }>('SELECT notes FROM repairs WHERE id = 1'))?.notes === 'رجعته قصدًا');

// 4. both deleted: nothing to say; and a different-field edit is still not a question
await phone.db.run("UPDATE repairs SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1");
await pc.db.run("UPDATE repairs SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1");
await both();
check('a row deleted on both devices raises no notice and no question',
  (await openNotices(phone.db)).length === 0 && (await openNotices(pc.db)).length === 0
  && (await openConflictCount(phone.db)) === 0 && (await openConflictCount(pc.db)) === 0);
check('no question ever carries deleted_at as a field',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM sync_conflict WHERE column_name = 'deleted_at' AND resolved_at IS NULL")) === 0);

await fake.close();

// 5. KNOWN GAP CHECK (owner spec): the DELETER restoring after a delete-vs-edit. The reviewed
// tombstone ack is excluded from baseline advance, so the restore's base does not show the
// tombstone and the phone keeps the row deleted — the devices diverge. Encoded as spec, not
// papered over: if this fails it is a core gap to fix, not a test to weaken.
{
  const w = await makeWorld();
  await claim(w.pc);
  await w.pc.db.run("INSERT INTO customers (name) VALUES ('عميل')");
  await w.pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,1000,1000,'in_repair')");
  await pairAndBootstrap(w.pc, w.phone);
  const t = async (d: Device) => firestoreExchange(d.db, d.ctx);
  const b = async () => { await t(w.phone); await t(w.pc); await t(w.phone); await t(w.pc); };
  await w.phone.db.run("UPDATE repairs SET notes = 'تعديل متزامن' WHERE id = 1");
  await w.pc.db.run("UPDATE repairs SET deleted_at = '2026-12-17T10:00:00.000Z' WHERE id = 1");
  await b();
  await w.pc.db.run("UPDATE repairs SET deleted_at = NULL, notes = 'رجعته قصدًا' WHERE id = 1");
  await b();
  const pcRow = await w.pc.db.get<{ deleted_at: string | null; notes: string }>('SELECT deleted_at, notes FROM repairs WHERE id = 1');
  const phRow = await w.phone.db.get<{ deleted_at: string | null; notes: string }>('SELECT deleted_at, notes FROM repairs WHERE id = 1');
  check('deleter deliberate restore after delete-vs-edit converges on both devices',
    pcRow?.deleted_at === null && phRow?.deleted_at === null && phRow?.notes === 'رجعته قصدًا',
    JSON.stringify({ pcRow, phRow }));
  await w.fake.close();
}
done();
