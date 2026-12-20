// Run: npx tsx tests-android/two-instance-proof.ts (from the repo root; also works from backend/)
//
// REPLACED (protocol 2): two real instances, but no Drive folder — Drive is backup only and the
// packet exchange this proof drove no longer exists. Same shop-hurting scenarios over the real
// Firestore exchange with the rules-enforcing fake: bootstrap, work while the other side is off,
// same-field acceptance order, identical payments both counting, suspect notes, tombstone deletes,
// a failed/offline tick losing nothing, re-delivery applying once, and a restored/reinstalled
// phone being fenced until it pairs again (its old journal is ignored).
import { makeWorld, claim, pairAndBootstrap, count, checker, SHOP, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openReview } from '../backend/src/core/sync/merge';
import { dismissSuspect, openConflictCount, openConflicts, openDropped, openNotices, openSuspects, resolveConflict } from '../backend/src/core/sync/conflicts';
import { linkShop, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';
import { rotateInstance } from '../backend/src/core/sync/instance';

const { check, done } = checker();
const { fake, pc, phone, freshPhone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','01000000001')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, notes) VALUES (1,'DV-0001',1,1,20000,20000,'in_repair','الأول')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };
const notes = async (d: Device) => (await d.db.get<{ notes: string }>('SELECT notes FROM customers WHERE id = 1'))?.notes;

check('the first pairing: both sides hold the customer and the repair once',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 1
  && (await count(pc.db, 'SELECT COUNT(*) AS n FROM repairs')) === 1);

// phone adds a repair while the computer is off: it publishes, the computer catches up later
await phone.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (2,'DV-0002',2,1,30000,30000,'in_repair')");
await tick(phone);
check('phone adds a repair while the computer is off: nothing lost, computer still behind',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM repairs')) === 1);
await tick(pc);
check('…and the computer catches up when it opens', (await count(pc.db, 'SELECT COUNT(*) AS n FROM repairs')) === 2);

// same field on both devices: a question, never a silent replacement
await phone.db.run("UPDATE customers SET notes = 'من الموبايل' WHERE id = 1");
await pc.db.run("UPDATE customers SET notes = 'من الكومبيوتر' WHERE id = 1");
await tick(phone); await tick(pc); await tick(phone);   // phone accepted first
check('the same customer edited on both devices asks instead of replacing his value',
  (await notes(phone)) === 'من الموبايل' && (await notes(pc)) === 'من الكومبيوتر'
  && (await openConflictCount(phone.db)) === 1 && (await openConflictCount(pc.db)) === 1,
  `phone=${await notes(phone)} pc=${await notes(pc)} questions=${await openConflictCount(phone.db)}/${await openConflictCount(pc.db)}`);
const qp = await openConflicts(pc.db);
check('nothing was silently overwritten behind his back', !(await openReview(pc.db)).some((e) => e.lost === 'من الكومبيوتر'));
if (qp[0]) await resolveConflict(pc.db, qp[0].id, 'remote');   // he answers on the computer: take the phone's version
await tick(pc); await tick(phone); await tick(pc);
check('his answer settles the value on both devices',
  (await notes(phone)) === 'من الموبايل' && (await notes(pc)) === 'من الموبايل'
  && (await openConflictCount(pc.db)) === 0,
  `phone=${await notes(phone)} pc=${await notes(pc)}`);

// the same payment typed on both devices (identical amount and moment, distinct uids): BOTH count
const at = '2026-12-13T10:00:00.000Z';
await phone.db.run('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,?)', at);
await phone.db.run("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',1,'2026-12-13T10:00:02.000Z')");
await pc.db.run('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,?)', at);
await pc.db.run("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',1,'2026-12-13T10:00:47.000Z')");
await both();
check('identical payments with distinct uids are two real movements on each side',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === 2
  && (await count(pc.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === 2
  && (await count(phone.db, "SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions WHERE kind='repair_collection'")) === 40000);
check('and nothing was dropped/folded silently', (await openDropped(phone.db)).length === 0);
check('the identical-timestamp pair is flagged as a suspect note (both still counted)',
  (await openSuspects(phone.db)).some((s) => s.amount === 20000 && s.aAt === at && s.bAt === at),
  JSON.stringify((await openSuspects(phone.db)).map((s) => [s.aAt, s.bAt])));

// a near-duplicate four minutes apart: both counted, one suspect note, dismissing changes nothing else
await phone.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,'2026-12-13T11:00:00.000Z')");
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,'2026-12-13T11:04:00.000Z')");
await both();
const suspects = await openSuspects(phone.db);
check('the same note typed four minutes apart is a suspect NOTE, both counted',
  suspects.some((s) => s.amount === 20000 && s.aAt === '2026-12-13T11:00:00.000Z' && s.bAt === '2026-12-13T11:04:00.000Z'),
  JSON.stringify(suspects.map((s) => [s.aAt, s.bAt])));
const paysBefore = await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments');
for (const s of suspects) await dismissSuspect(phone.db, s.id);
check('«دي دفعتين» only closes the note',
  (await openSuspects(phone.db)).length === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === paysBefore);

// a delete on the computer: tombstone on the phone, nothing asked, replay changes nothing
await pc.db.run("INSERT INTO customers (name) VALUES ('عميل قديم')");
await both();
await pc.db.run("DELETE FROM customers WHERE name = 'عميل قديم'");
await both(); await both();
check('a delete on the computer flags the row on the phone and asks nothing',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل قديم' AND deleted_at IS NOT NULL")) === 1
  && (await openNotices(phone.db)).length === 0);

// a failed tick (offline) loses nothing; the next tick lands it exactly once
await phone.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (3,'DV-0003',3,1,40000,40000,'in_repair')");
fake.failNext.value = true;
let threw = '';
try { await tick(phone); } catch (e) { threw = String((e as Error).message); }
// A failed tick (offline) loses nothing: whether it throws or reports a soft failure, the repair is still here and the
// next exchanges land it exactly once — the two checks below carry that guarantee.
check('an offline tick loses nothing: the repair is still on the phone',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM repairs WHERE repair_number = 3")) === 1,
  `threw=${JSON.stringify(threw)}`);
await both();
check('…and the next exchange catches up, nothing duplicated',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM repairs')) === 3
  && (await count(pc.db, 'SELECT COUNT(DISTINCT device_code) AS n FROM repairs')) === 3);

// re-delivery of the whole journal applies nothing twice (applied-markers)
await pc.db.run("UPDATE sync_cursor SET seq = 0 WHERE peer = 'android'");
await tick(pc);
check('re-reading the journal duplicates nothing',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM repairs')) === 3
  && (await count(pc.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === paysBefore);

// a restored phone (rotated journal instance, same identity) is fenced until it pairs again
await rotateInstance(phone.db);
const fenced = await tick(phone);
check('a restore on the phone fences it instead of speaking for the old journal',
  fenced.state === 'fenced', JSON.stringify({ state: fenced.state, detail: fenced.detail }));
check('and the computer data is untouched by it', (await count(pc.db, 'SELECT COUNT(*) AS n FROM repairs')) === 3);

// a fresh install pairs with a code and bootstraps the whole shop; the old phone stays fenced
const phone2 = freshPhone('phone-uid-two-instance');
await linkShop(phone2.db, SHOP);
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone2.db, phone2.client, phone2.uid, code);
await tick(pc); await tick(phone2); await tick(pc);
check('the fresh install bootstraps and verifies',
  (await localBootstrap(phone2.db)).state === 'verified'
  && (await count(phone2.db, 'SELECT COUNT(*) AS n FROM repairs')) === 3);
const oldTick = await tick(phone);
check('the old installation remains fenced after re-pairing', oldTick.state === 'fenced', oldTick.state);

await fake.close();
done();
