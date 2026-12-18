// Run: node --import tsx ../tests-android/quick-register-proof.ts (from android/backend)
// Live: pressing «تسجيل وتسليم» on the طياري review (total 50, paid 50) failed with
// «القيمة موجودة مسبقًا». Root: replace resets numbering counters (outside sync scope)
// while the snapshot brings repairs numbered from 1, so the first local repair collided
// on repair_number/device_code UNIQUE. Proof: bootstrap with existing repairs + existing
// «عميل طياري», register quick twice with the same request id (retry), then a second
// distinct quick job; exactly two jobs, one quick customer, no duplicate error.
import { makeWorld, claim, count, checker, pairAndBootstrap } from './protocol-harness';
import { buildContainer } from '../backend/src/container';

const { check, done } = checker();
const { pc, phone } = await makeWorld();
await claim(pc);
// PC shop: existing quick customer + repairs numbered 1..3 (snapshot brings them)
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل طياري', NULL)");
for (let i = 1; i <= 3; i++) {
  await pc.db.run(
    "INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, is_quick) VALUES (?,?,?,?, 'طياري','تغيير سوكت',5000,5000,'delivered',1)",
    i, `DV-000${i}`, i, 1);
  await pc.db.run('INSERT INTO repair_payments (repair_id, amount) VALUES (?,5000)', i);
}
await pairAndBootstrap(pc, phone);
check('bootstrap brought repairs + quick customer',
  (await count(phone.db, 'SELECT COUNT(*) n FROM repairs')) === 3 &&
  (await count(phone.db, "SELECT COUNT(*) n FROM customers WHERE name='عميل طياري'")) === 1);
const seq = await phone.db.get<{ value: number }>("SELECT value FROM sequences WHERE name='device_code'");
check('counters advanced past snapshot numbers', (seq?.value ?? 0) >= 3, `device_code seq=${seq?.value}`);

const c = buildContainer({ db: phone.db, capabilities: { fts5Trigram: true }, codePrefix: 'MB' });
const input = {
  deviceType: 'موبايل', deviceModel: 'طياري', work: 'تغيير سوكت',
  price: 5000, discount: 0, paidNow: 5000, quantity: 1, clientRequestId: 'proof-request-0001',
};
const first = await c.services.devices.createQuick(input);
check('quick register succeeds after bootstrap (no duplicate error)', first.data.repair.total === 5000 && first.data.repair.remaining === 0,
  `code=${first.data.repair.deviceCode}`);
const retry = await c.services.devices.createQuick(input);
check('retry with same request id returns same job', retry.data.repair.id === first.data.repair.id);
check('exactly one new job after retry', (await count(phone.db, 'SELECT COUNT(*) n FROM repairs')) === 4);
check('existing quick customer reused, not duplicated',
  (await count(phone.db, "SELECT COUNT(*) n FROM customers WHERE name='عميل طياري'")) === 1 &&
  first.data.repair.customerId === (await count(phone.db, "SELECT id n FROM customers WHERE name='عميل طياري'")));

const second = await c.services.devices.createQuick({ ...input, clientRequestId: 'proof-request-0002' });
check('second distinct quick job registers', second.data.repair.id !== first.data.repair.id &&
  (await count(phone.db, 'SELECT COUNT(*) n FROM repairs')) === 5);

// Self-heal: counters forced behind existing numbers (owner DB before this fix)
await phone.db.run('UPDATE sequences SET value = 0');
const third = await c.services.devices.createQuick({ ...input, clientRequestId: 'proof-request-0003' });
check('stale counters skip taken numbers instead of colliding',
  third.data.repair.id !== second.data.repair.id && (await count(phone.db, 'SELECT COUNT(*) n FROM repairs')) === 6,
  `code=${third.data.repair.deviceCode}`);
done();
