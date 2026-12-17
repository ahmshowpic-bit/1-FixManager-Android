// Run: npx tsx tests-android/sync-held-payment-proof.ts (from the repo root; also works from backend/)
//
// SUPERSEDED mechanism, same shop case (DV-0167): money no longer waits behind an owner question,
// because there is no question. The computer delivers the repair and takes the money while the phone
// edits a different field (its note): the payment lands at once, the delivery is the first-accepted
// status, the phone's note survives (different field), and the money is counted exactly once.
import { makeWorld, claim, pairAndBootstrap, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openConflictCount } from '../backend/src/core/sync/conflicts';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at) VALUES (167,'DV-0167',167,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const shape = async (d: Device) => {
  const r = await d.db.get<{ status: string; delivered_at: string | null; notes: string | null }>(
    'SELECT status, delivered_at, notes FROM repairs WHERE id = 1');
  const f = await d.db.get<{ remaining: number }>('SELECT remaining FROM v_repair_financials WHERE repair_id = 1');
  const pays = (await d.db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM repair_payments WHERE repair_id = 1 AND deleted_at IS NULL'))?.n ?? -1;
  return { status: r?.status, deliveredAt: r?.delivered_at, notes: r?.notes, remaining: f?.remaining, pays };
};

check('both sides start in the workshop with the full amount owed',
  (await shape(phone)).remaining === 75000 && (await shape(pc)).remaining === 75000);

await phone.db.run("UPDATE repairs SET notes = 'اتصل قبل الظهر' WHERE id = 1");
await pc.db.run("UPDATE repairs SET status = 'delivered' WHERE id = 1");
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 25000, '2026-12-16T20:00:00.000Z')");
await tick(pc); await tick(phone); await tick(pc); await tick(phone);
const held = await shape(phone);
check('the delivery lands on the phone with no question holding it',
  held.status === 'delivered' && held.deliveredAt !== null && (await openConflictCount(phone.db)) === 0,
  JSON.stringify(held));
check('the payment lands with it instead of waiting', held.pays === 1 && held.remaining === 50000, JSON.stringify(held));
check('the phone note survives the delivery (different field)', held.notes === 'اتصل قبل الظهر', JSON.stringify(held));
check('the note also reached the computer', (await shape(pc)).notes === 'اتصل قبل الظهر');
check('nothing is left waiting afterwards',
  ((await phone.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_deferred'))?.n ?? -1) === 0);
await tick(phone); await tick(pc); await tick(phone);
check('the money is counted once, not twice', (await shape(phone)).pays === 1 && (await shape(pc)).pays === 1,
  `phone=${(await shape(phone)).pays} pc=${(await shape(pc)).pays}`);

await fake.close();
done();
