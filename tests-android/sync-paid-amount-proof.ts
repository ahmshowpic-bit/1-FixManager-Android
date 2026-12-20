// Run: npx tsx tests-android/sync-paid-amount-proof.ts (from the repo root; also works from backend/)
//
// paid_amount is the local trigger's business, never the sender's number. Under protocol 2 the
// supplier purchase, its payment and the allocations arrive in the bootstrap snapshot; the phone
// must recompute paid_amount from the allocations it received — not double it by also taking
// the computer's cached value — and later edits must not move it.
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO suppliers (name, phone) VALUES ('مورد الشاشات','0111')");
await pc.db.run("INSERT INTO supplier_purchases (supplier_id, item_name, quantity, unit_cost, total_cost, paid_amount) VALUES (1,'شاشة A12',10,10000,100000,0)");
await pc.db.run("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (1,6000,'2026-12-13T10:00:00.000Z')");
await pc.db.run("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (1,4000,'2026-12-13T11:00:00.000Z')");
await pc.db.run('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (1,1,6000)');
await pc.db.run('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (2,1,4000)');
const pcPaid = (await pc.db.get<{ paid_amount: number }>('SELECT paid_amount FROM supplier_purchases'))?.paid_amount;
check('the computer’s cached paid_amount is the allocation sum', pcPaid === 10000, String(pcPaid));

await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const paidOf = async (d: Device) =>
  (await d.db.get<{ paid_amount: number }>('SELECT paid_amount FROM supplier_purchases'))?.paid_amount;
const allocSum = async (d: Device) =>
  count(d.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM supplier_payment_allocations');

check('the phone received both allocations', (await allocSum(phone)) === 10000);
check('its paid_amount is the allocation sum, not doubled', (await paidOf(phone)) === 10000, String(await paidOf(phone)));
check('and equals the computer’s', (await paidOf(phone)) === (await paidOf(pc)));

// a later computer edit to the purchase travels without moving the cached sum
await pc.db.run("UPDATE supplier_purchases SET item_name = 'شاشة A12 أصلية'");
await tick(pc); await tick(phone); await tick(pc); await tick(phone);
check('a later purchase edit arrives and paid_amount is unchanged on both',
  (await phone.db.get<{ item_name: string }>('SELECT item_name FROM supplier_purchases'))?.item_name === 'شاشة A12 أصلية'
  && (await paidOf(phone)) === 10000 && (await paidOf(pc)) === 10000);

// a new allocation on the phone moves both cached sums exactly once
await phone.db.run("INSERT INTO supplier_payments (supplier_id, amount, paid_at) VALUES (1,5000,'2026-12-14T10:00:00.000Z')");
await phone.db.run(`INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount)
  SELECT p.id, pu.id, 5000 FROM supplier_payments p, supplier_purchases pu
  WHERE p.amount = 5000 ORDER BY p.id DESC LIMIT 1`);
await tick(phone); await tick(pc); await tick(phone);
check('a phone allocation moves the computer’s paid_amount exactly once',
  (await paidOf(pc)) === 15000 && (await paidOf(phone)) === 15000 && (await allocSum(pc)) === 15000,
  `pc=${await paidOf(pc)} phone=${await paidOf(phone)}`);

await fake.close();
done();
