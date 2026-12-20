// Run: npx tsx tests-android/transport-proof.ts (from the repo root; also works from backend/)
//
// REPLACED (protocol 2): this proof's sole subject was the Drive packet exchange (buildPacket/syncOnce),
// which no longer exists as a sync path — Drive is backup only and Firestore is the only transport.
// The intents that still matter are proven here over the real Firestore exchange with the
// rules-enforcing fake: both directions, acknowledgement/baseline advance, re-delivery applying
// exactly once, a same-field edit decided by acceptance order with the loser in the review log
// (no owner question), and a delete travelling as a tombstone that is applied, not decided.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openReview } from '../backend/src/core/sync/merge';
import { openConflictCount, openConflicts, resolveConflict } from '../backend/src/core/sync/conflicts';
import { pendingChanges } from '../backend/src/core/database/changeLog';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name) VALUES ('محمد')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,20000,20000,'in_repair')");
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1,20000,'2026-12-13T10:00:00.000Z')");
await pc.db.run("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (20000,'repair_collection','repair',1,'2026-12-13T10:00:00.000Z')");
await pairAndBootstrap(pc, phone);
check('bootstrap fills the phone: one repair, one payment, one cash row',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 1
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === 1
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM capital_transactions')) === 1);
check('the phone does not queue the snapshot back as its own changes',
  (await pendingChanges(phone.db)).length === 0);

// a change on the phone reaches the computer, and is acknowledged back
await phone.db.run("INSERT INTO customers (name) VALUES ('عميل الموبايل')");
const sent = await firestoreExchange(phone.db, phone.ctx);
check('the phone publishes its change', sent.sent >= 1, `sent=${sent.sent}`);
await firestoreExchange(pc.db, pc.ctx);
check('the computer takes it', (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل الموبايل'")) === 1);
await firestoreExchange(phone.db, phone.ctx);
check('with nothing new to say, the phone publishes nothing',
  (await firestoreExchange(phone.db, phone.ctx)).sent === 0 && (await pendingChanges(phone.db)).length === 0);

// re-delivery: rewind the cursor; applied-markers must stop a second apply
await pc.db.run("UPDATE sync_cursor SET seq = 0 WHERE peer = 'android'");
await firestoreExchange(pc.db, pc.ctx);
check('re-delivered documents insert nothing twice',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل الموبايل'")) === 1
  && (await count(pc.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === 1);

// a change on the computer comes back to the phone
await pc.db.run("UPDATE repairs SET labor_cost = 25000, total = 25000 WHERE id = 1");
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
check('the phone applies the computer edit, still one repair',
  (await phone.db.get<{ labor_cost: number }>('SELECT labor_cost FROM repairs WHERE id = 1'))?.labor_cost === 25000
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 1);

// same field on both sides: a question, never a silent replacement (DV-0156 — his edit vanished with no chooser)
await phone.db.run("UPDATE repairs SET notes = 'الشاشة اتغيرت' WHERE id = 1");
await pc.db.run("UPDATE repairs SET notes = 'الشاشة والبطارية' WHERE id = 1");
await firestoreExchange(pc.db, pc.ctx);      // computer accepted first
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
const phoneNotes = (await phone.db.get<{ notes: string }>('SELECT notes FROM repairs WHERE id = 1'))?.notes;
const pcNotes = (await pc.db.get<{ notes: string }>('SELECT notes FROM repairs WHERE id = 1'))?.notes;
check('neither device replaces the other side edit',
  phoneNotes === 'الشاشة اتغيرت' && pcNotes === 'الشاشة والبطارية', `phone=${phoneNotes} pc=${pcNotes}`);
const q = await openConflicts(phone.db);
check('a question is filed carrying both versions', q.length === 1
  && q[0].fields.some((f) => f.column === 'notes' && f.local === 'الشاشة اتغيرت' && f.remote === 'الشاشة والبطارية'),
  JSON.stringify(q.map((x) => x.fields)));
if (q[0]) await resolveConflict(phone.db, q[0].id, 'remote');   // he answers on the phone: take the computer's version
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('his answer puts one value on both devices',
  (await phone.db.get<{ notes: string }>('SELECT notes FROM repairs WHERE id = 1'))?.notes === 'الشاشة والبطارية'
  && (await pc.db.get<{ notes: string }>('SELECT notes FROM repairs WHERE id = 1'))?.notes === 'الشاشة والبطارية');
check('and no question is left open', (await openConflictCount(phone.db)) === 0 && (await openConflictCount(pc.db)) === 0);
check('nothing was silently overwritten behind his back',
  !(await openReview(phone.db)).some((e) => e.column === 'notes')
  && !(await openReview(pc.db)).some((e) => e.column === 'notes'));

// a real delete travels as a tombstone and is applied, not reported for a decision
await phone.db.run("INSERT INTO customers (name) VALUES ('عميل تجربة')");
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('the extra customer reached the computer',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل تجربة'")) === 1);
await phone.db.run("DELETE FROM customers WHERE name = 'عميل تجربة'");
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('the computer applies the tombstone: row kept, flagged deleted',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل تجربة' AND deleted_at IS NOT NULL")) === 1);
check('and asks nothing about the delete', (await openConflictCount(pc.db)) === 0);

await fake.close();
done();
