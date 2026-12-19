// Already-trapped live shape: phone supplier rows exist, queue falsely acked,
// PC totals old, reconcile snapshot (PC reference) in flight. The snapshot
// must not wipe phone rows; recovery republishes them and PC lands them once.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { publishBootstrap, readControl, writeControl } from '../backend/src/core/sync/protocol';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO suppliers (name, phone) VALUES ('مورد تجريبي أ','0000000000')");
await pc.db.run(`INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount)
  VALUES (1,'رصيد سابق',1,5704300,5704300,0)`);
await pc.db.run("INSERT INTO supplier_payments (supplier_id,amount,paid_at) VALUES (1,5254000,'2026-12-18T10:00:00.000Z')");
await pc.db.run('INSERT INTO supplier_payment_allocations (payment_id,purchase_id,amount) VALUES (1,1,5254000)');
await pairAndBootstrap(pc, phone);
const totals = async (d: typeof pc) => ({
  purchases: await count(d.db, 'SELECT COALESCE(SUM(total_cost),0) AS n FROM supplier_purchases'),
  paid: await count(d.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM supplier_payments'),
});

await phone.db.run(`INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount)
  VALUES (1,'فاتورة هاتف',1,178000,178000,0)`);
await phone.db.run("INSERT INTO supplier_payments (supplier_id,amount,paid_at) VALUES (1,100000,'2026-12-19T13:00:00.000Z')");
await phone.db.run(`INSERT INTO supplier_payment_allocations (payment_id,purchase_id,amount)
  SELECT p.id, pu.id, 100000 FROM supplier_payments p, supplier_purchases pu
  WHERE p.amount=100000 AND pu.total_cost=178000 ORDER BY p.id DESC, pu.id DESC LIMIT 1`);
// Simulate the old build: published, then acked/pruned without landing on PC.
await firestoreExchange(phone.db, phone.ctx);
await phone.db.run("UPDATE change_log SET acked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE acked_at IS NULL");
check('trapped: phone 58,823/53,540, PC 57,043/52,540, queue acked',
  JSON.stringify(await totals(phone)) === JSON.stringify({ purchases: 5882300, paid: 5354000 })
  && JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5704300, paid: 5254000 })
  && await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL') === 0);

// PC reconcile snapshot generation (owing-reconcile), as live.
const control = await readControl(pc.client);
if (!control) throw new Error('no control');
const generation = control.generation + 1;
await writeControl(pc.client, { ...control, generation, phoneState: 'bootstrapping' });
await pc.db.run("UPDATE sync_bootstrap SET state='bootstrapping', generation=?, detail='owing-reconcile' WHERE id=1", generation);
await publishBootstrap(pc.db, pc.client, generation, control.phoneInstance);

// Phone meets snapshot: must queue recovery, not wipe.
const meet = await firestoreExchange(phone.db, phone.ctx);
check('snapshot defers instead of wiping phone supplier rows',
  meet.detail === 'waiting-phone-changes' && JSON.stringify(await totals(phone)) === JSON.stringify({ purchases: 5882300, paid: 5354000 }),
  JSON.stringify(meet));
check('recovery queued as pending phone work',
  await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL') >= 3);

// Heartbeat pending -> PC reopens verified -> phone publishes -> PC drains.
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });

check('PC totals become phone totals exactly', JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5882300, paid: 5354000 }), JSON.stringify(await totals(pc)));
check('supplier due becomes 5,283 EGP', (await totals(pc)).purchases - (await totals(pc)).paid === 528300);
check('exactly one recovered purchase/payment/allocation',
  await count(pc.db, 'SELECT COUNT(*) AS n FROM supplier_purchases WHERE total_cost=178000') === 1
  && await count(pc.db, 'SELECT COUNT(*) AS n FROM supplier_payments WHERE amount=100000') === 1
  && await count(pc.db, 'SELECT COUNT(*) AS n FROM supplier_payment_allocations WHERE amount=100000') === 1);
check('phone data intact', JSON.stringify(await totals(phone)) === JSON.stringify({ purchases: 5882300, paid: 5354000 }));

await fake.close();
done();
