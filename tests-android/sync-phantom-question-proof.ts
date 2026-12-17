// Run: npx tsx tests-android/sync-phantom-question-proof.ts (from the repo root; also works from backend/)
//
// A phantom disagreement must produce nothing: both devices touch the same customer without changing
// anything he can see (only who/when), and no question and no review entry appears. A real
// different-field difference (phone number here, notes there) then BOTH apply — the old proof
// expected an owner question naming the columns; that mechanism is superseded.
import { makeWorld, claim, pairAndBootstrap, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openReview } from '../backend/src/core/sync/merge';
import { openConflictCount } from '../backend/src/core/sync/conflicts';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };

await phone.db.run("UPDATE customers SET updated_by = 'فني', updated_at = '2026-12-16T21:00:00.000Z' WHERE id = 1");
await pc.db.run("UPDATE customers SET updated_by = 'المدير', updated_at = '2026-12-16T21:30:00.000Z' WHERE id = 1");
await both();
check('the phone asks nothing about two identical versions', (await openConflictCount(phone.db)) === 0);
check('and the computer asks nothing either', (await openConflictCount(pc.db)) === 0);
check('and no loser is logged for a non-difference',
  (await openReview(phone.db)).length === 0 && (await openReview(pc.db)).length === 0);
const cust = await pc.db.get<{ name: string; phone: string }>('SELECT name, phone FROM customers WHERE id = 1');
check('the customer is still one row with the same details on both', cust?.name === 'محمد مصطفى', JSON.stringify(cust));
await both();
check('further exchanges keep it quiet', (await openConflictCount(phone.db)) === 0 && (await openConflictCount(pc.db)) === 0);

// a REAL difference, in different fields: both apply on both devices
await phone.db.run("UPDATE customers SET phone = '01000000009' WHERE id = 1");
await pc.db.run("UPDATE customers SET notes = 'يفضل الاتصال بعد الظهر' WHERE id = 1");
await both();
const onPc = await pc.db.get<{ phone: string; notes: string }>('SELECT phone, notes FROM customers WHERE id = 1');
const onPhone = await phone.db.get<{ phone: string; notes: string }>('SELECT phone, notes FROM customers WHERE id = 1');
check('a real different-field disagreement applies both ways, no question',
  onPc?.phone === '01000000009' && onPc?.notes === 'يفضل الاتصال بعد الظهر'
  && onPhone?.phone === '01000000009' && onPhone?.notes === 'يفضل الاتصال بعد الظهر'
  && (await openConflictCount(pc.db)) === 0 && (await openConflictCount(phone.db)) === 0,
  JSON.stringify({ onPc, onPhone }));

await fake.close();
done();
