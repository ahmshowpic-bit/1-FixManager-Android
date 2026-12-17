// Run: npx tsx tests-android/sync-undeliver-proof.ts (from the repo root; also works from backend/)
//
// A delivery is never undone by sync (protocol 2): there is no owner question whose «keep mine»
// answer could clear it. The computer delivers and takes the money while the phone edits a
// different field — delivery, money and note all land — and a later undelivery attempt arriving
// by sync is refused into the review log (delivery-stands), never applied, never an exchange failure.
import { makeWorld, claim, pairAndBootstrap, checker, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { applyMergeBundle, openReview } from '../backend/src/core/sync/merge';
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

await phone.db.run("UPDATE repairs SET notes = 'اتصل قبل الظهر' WHERE id = 1");
await pc.db.run("UPDATE repairs SET status = 'delivered' WHERE id = 1");
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 75000, '2026-12-16T20:00:00.000Z')");
await tick(pc); await tick(phone); await tick(pc); await tick(phone);
const s = await shape(phone);
check('the delivery and its money land on the phone, no question to answer',
  s.status === 'delivered' && s.deliveredAt !== null && s.pays === 1 && s.remaining === 0
  && (await openConflictCount(phone.db)) === 0, JSON.stringify(s));
check('and the phone note survives it (different field)', s.notes === 'اتصل قبل الظهر', JSON.stringify(s));

// an undelivery arriving by sync (an older build, or a hand-made bundle) does not fail the exchange
const mine = await pc.db.get<Record<string, unknown>>('SELECT * FROM repairs WHERE id = 1');
const uid = (await pc.db.get<{ uid: string }>("SELECT uid FROM sync_uid WHERE tbl = 'repairs' AND local_id = 1"))?.uid;
let threw = '';
let res: Awaited<ReturnType<typeof applyMergeBundle>> | null = null;
try {
  res = await applyMergeBundle(pc.db, {
    from: 'old-phone',
    rows: { repairs: [{ ...mine, status: 'in_repair', delivered_at: null, __uid: uid,
      __author: 'android', __changed: ['status', 'delivered_at'],
      __base: { fields: { status: 'in_repair', delivered_at: null }, deleted: false } }] },
  } as never);
} catch (e) { threw = String((e as Error).message); }
check('an undelivery from an older phone does not fail the exchange', threw === '', threw);
const after = await shape(pc);
check('the computer is still delivered with its money',
  after.status === 'delivered' && after.deliveredAt !== null && after.pays === 1, JSON.stringify(after));
check('and the refused undelivery is in the review log, not applied',
  (res?.reviewed ?? 0) > 0 && (await openReview(pc.db)).some((e) => e.reason === 'delivery-stands'),
  JSON.stringify({ reviewed: res?.reviewed, reasons: (await openReview(pc.db)).map((e) => e.reason) }));

await fake.close();
done();
