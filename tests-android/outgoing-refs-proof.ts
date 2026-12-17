// Run: npx tsx tests-android/outgoing-refs-proof.ts (from the repo root; also works from backend/)
//
// A reference must travel as the uid the other device knows, or the money never lands. Protocol 2:
// references carry __refs uids, a movement whose parent has not arrived WAITS and auto-applies when
// the parent lands (never a question), and the old one-time queue seed is gone — a phone holding
// its own data is refused at bootstrap (phone-has-data) instead of silently seeding/merging.
import { makeWorld, claim, pairAndBootstrap, count, checker, SHOP, type Device } from './protocol-harness';
import { firestoreExchange, seedQueueOnce } from '../backend/src/core/sync/firestore';
import { applyMergeBundle, foreignKeys, POLYMORPHIC } from '../backend/src/core/sync/merge';
import { linkShop, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';
import { openConflictCount, waitingCount } from '../backend/src/core/sync/conflicts';

const { check, done } = checker();
const { fake, pc, phone, freshPhone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name) VALUES ('عميل')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0900',900,1,50000,50000,'in_repair')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };

// 1. a collection recorded on the phone against a computer-created repair reaches the computer,
//    pointing at the computer's own repair row
await phone.db.run("INSERT INTO profit_transactions (amount, kind, note, ref_type, ref_id) VALUES (20000,'repair_collection','دفعة','repair',1)");
await both();
const pcRef = await pc.db.get<{ ref_id: number; ref_type: string }>('SELECT ref_id, ref_type FROM profit_transactions WHERE amount = 20000');
check('a collection recorded on the phone reaches the computer', !!pcRef);
check('it arrived pointing at the computer’s own repair id', pcRef?.ref_id === 1 && pcRef?.ref_type === 'repair',
  JSON.stringify(pcRef));

// 2. the mirror: a collection the computer records reaches the phone pointing at its repair
await pc.db.run("INSERT INTO profit_transactions (amount, kind, note, ref_type, ref_id) VALUES (5000,'repair_collection','تحصيل','repair',1)");
await both();
check('a collection the computer records reaches the phone',
  (await count(phone.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM profit_transactions')) === 25000);
check('no question is left on either side',
  (await openConflictCount(phone.db)) === 0 && (await openConflictCount(pc.db)) === 0);

// 3. a pair that moves the drawer both ways lands whole on the phone
await pc.db.run("INSERT INTO capital_transactions (amount, kind, note, ref_type, ref_id) VALUES (30000,'repair_collection','تحصيل','repair',1)");
await pc.db.run("INSERT INTO capital_transactions (amount, kind, note, ref_type, ref_id) VALUES (-12000,'withdraw','سحب','repair',1)");
await both();
check('both rows of the pair land on the phone',
  (await count(phone.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions')) === 18000
  && (await count(pc.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM capital_transactions')) === 18000);

// 4. a movement whose parent has not arrived waits, then auto-applies when the parent lands.
//    Direct bundles, because the exchange always sends parents first; this is the waiting machinery.
const orphan = await applyMergeBundle(pc.db, {
  from: 'android',
  rows: { profit_transactions: [{ id: 777, amount: 9000, kind: 'repair_collection', note: 'دفعة مستنية',
    ref_type: 'repair', ref_id: 778, __uid: 'uid-waiting-profit', __refs: { ref_id: 'uid-waiting-repair' } }] },
} as never);
check('the money does not land while the repair it points at is missing',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM profit_transactions WHERE amount = 9000')) === 0);
check('it is held as waiting, not as a question',
  (await waitingCount(pc.db)) === 1 && (await openConflictCount(pc.db)) === 0, JSON.stringify(orphan.waiting));
await applyMergeBundle(pc.db, {
  from: 'android',
  rows: {
    customers: [{ id: 779, name: 'عميل مستني', __uid: 'uid-waiting-customer' }],
    repairs: [{ id: 778, repair_number: 90, device_code: 'DV-0777', code_number: 777, customer_id: 779,
      labor_cost: 15000, total: 15000, status: 'in_repair', __uid: 'uid-waiting-repair',
      __refs: { customer_id: 'uid-waiting-customer' } }],
  },
} as never);
check('the parent arrives and the waiting money goes in with it, once',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM profit_transactions WHERE amount = 9000')) === 1
  && (await waitingCount(pc.db)) === 0);

// 5. the seed is gone: a phone with its own data is refused, publishes nothing, PC untouched
const phone2 = freshPhone('phone-uid-refs');
await phone2.db.run("INSERT INTO customers (name) VALUES ('عميل الترقية')");
check('seedQueueOnce is a no-op and queues nothing', (await seedQueueOnce(phone2.db, 'android')) === 0);
await linkShop(phone2.db, SHOP);
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone2.db, phone2.client, phone2.uid, code);
await tick(pc); await tick(phone2);
const state = await localBootstrap(phone2.db);
check('a phone holding its own data is refused at bootstrap (phone-has-data), read-only',
  state.state === 'verify-failed' && state.detail === 'phone-has-data', JSON.stringify(state));
check('its rows never reached the computer',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل الترقية'")) === 0);

// 6. coverage is general, not a ledger special case
const withFks: string[] = [];
for (const t of ['repairs', 'repair_items', 'repair_payments', 'supplier_purchases', 'supplier_payments',
  'supplier_payment_allocations', 'stock_movements', 'capital_transactions', 'profit_transactions']) {
  if ((await foreignKeys(phone.db, t)).length) withFks.push(t);
}
check('the tables that carry references are covered', withFks.length >= 6, withFks.join(','));
check('and the two ledgers translate their ref_id through ref_type',
  !!POLYMORPHIC.capital_transactions && !!POLYMORPHIC.profit_transactions);

await fake.close();
done();
