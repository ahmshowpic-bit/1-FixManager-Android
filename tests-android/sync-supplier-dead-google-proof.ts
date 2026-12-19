// Exact 19 Dec live shape: phone supplier purchase 1,780 + payment 1,000,
// PC listener claims live and REST drain ran moments ago, Google session dead
// (core exchange speaks only as authorised device identities here).
import { makeWorld, claim, pairAndBootstrap, count, checker } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { sessionActionNeeded, visibleSessionProblem } from '../backend/src/core/sync/sessionState';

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
check('starting totals match live PC', JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5704300, paid: 5254000 }));

await phone.db.run(`INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount)
  VALUES (1,'فاتورة هاتف',1,178000,178000,0)`);
await phone.db.run("INSERT INTO supplier_payments (supplier_id,amount,paid_at) VALUES (1,100000,'2026-12-19T13:00:00.000Z')");
await phone.db.run(`INSERT INTO supplier_payment_allocations (payment_id,purchase_id,amount)
  SELECT p.id, pu.id, 100000 FROM supplier_payments p, supplier_purchases pu
  WHERE p.amount=100000 AND pu.total_cost=178000 ORDER BY p.id DESC, pu.id DESC LIMIT 1`);
check('phone totals match live phone', JSON.stringify(await totals(phone)) === JSON.stringify({ purchases: 5882300, paid: 5354000 }));

const published = await firestoreExchange(phone.db, phone.ctx);
check('phone publishes supplier transaction', published.sent >= 3 && published.failed.length === 0, JSON.stringify(published.failed));

// PC presence says peer has pending work; listener health is live and a REST
// drain timestamp is fresh. Neither may strand the already-published change.
await pc.db.run(`INSERT INTO settings (key,value) VALUES ('sync_peer_pending','3')
  ON CONFLICT(key) DO UPDATE SET value='3'`);
await pc.db.run(`INSERT INTO settings (key,value) VALUES ('sync_last_rest_drain_at',?)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value`, String(Date.now()));
const received = await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
check('PC drains despite live listener + fresh drain stamp', received.read >= 3, `read=${received.read}`);
check('PC totals become phone totals exactly', JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5882300, paid: 5354000 }), JSON.stringify(await totals(pc)));
check('supplier due becomes 5,283 EGP', (await totals(pc)).purchases - (await totals(pc)).paid === 528300);

const again = await firestoreExchange(pc.db, { ...pc.ctx, listenerLive: true });
check('second PC exchange does not duplicate', JSON.stringify(await totals(pc)) === JSON.stringify({ purchases: 5882300, paid: 5354000 }) && again.received === 0);

const shot = { signedIn: false, bootstrapState: 'bootstrapping', peerOnline: true, reconciling: true, grantLinked: true, needsReauth: true };
check('dead Google + linked + syncing + phone connected: no action', sessionActionNeeded(shot) === false);
check('dead Google warning absent in that state', visibleSessionProblem({ message: 'انتهت جلسة حساب Google. أعد ربط الحساب من بطاقة المزامنة.' }, shot) === null);

await fake.close();
done();
