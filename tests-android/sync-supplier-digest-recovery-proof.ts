// Pre-111 acked trapped state + digest mismatch + reconciling, WITHOUT a
// fresh snapshot: snapshot generation already consumed, reconcile cooldown
// recent, control bootstrapping. Digest mismatch alone must queue recovery,
// heartbeat pending must reopen verified sync, PC lands 5,283 exactly once.
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { readControl, writeControl } from '../backend/src/core/sync/protocol';
import { recordHeartbeat } from '../backend/src/core/sync/presence';
import { syncDigest } from '../backend/src/core/sync/compare';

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
await firestoreExchange(phone.db, phone.ctx);
await phone.db.run("UPDATE change_log SET acked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE acked_at IS NULL");
check('pre-111 trapped: phone 5,283 due, PC 4,503, queue acked',
  (await totals(phone)).purchases - (await totals(phone)).paid === 528300
  && (await totals(pc)).purchases - (await totals(pc)).paid === 450300
  && await count(phone.db, 'SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL') === 0);

// Reconciling live shape: control bootstrapping at the SAME generation the
// phone already verified (snapshot consumed), PC detail owing-reconcile,
// reconcile cooldown stamped just now for the current digest pair.
const control = await readControl(pc.client);
if (!control) throw new Error('no control');
await writeControl(pc.client, { ...control, phoneState: 'bootstrapping' });
await pc.db.run("UPDATE sync_bootstrap SET state='bootstrapping', detail='owing-reconcile' WHERE id=1");
await phone.db.run("UPDATE sync_bootstrap SET state='bootstrapping', detail='waiting-phone-changes' WHERE id=1");
const pair = `${await syncDigest(pc.db)}|${await syncDigest(phone.db)}`;
await pc.db.run(`INSERT INTO settings (key,value) VALUES ('sync_owing_reconcile_at',?),('sync_owing_reconcile_pair',?)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value`, new Date().toISOString(), pair);
await pc.db.run(`INSERT INTO settings (key,value) VALUES ('sync_reconcile_state','waiting')
  ON CONFLICT(key) DO UPDATE SET value=excluded.value`);

// The phone's own heartbeat now says the truth — nothing pending after the false confirmation — so the computer has no
// reason to reopen the exchange for it. The digest mismatch is then the only thing that can bring the money back.
await recordHeartbeat(phone.db, phone.client, 'android');
// PC heartbeat publishes its (old) digest; phone exchange must queue recovery
// from mismatch alone — no snapshot download in this proof.
await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
await firestoreExchange(phone.db, phone.ctx);
check('digest mismatch queued recovery pending work',
  await count(phone.db, "SELECT COUNT(*) AS n FROM change_log WHERE actor='sync-recovery' AND acked_at IS NULL AND superseded_at IS NULL") >= 3);
check('phone data intact before reopen', (await totals(phone)).purchases === 5882300);

// PC sees pending -> reopens verified; phone publishes; PC drains once.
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
await fake.close();
done();
