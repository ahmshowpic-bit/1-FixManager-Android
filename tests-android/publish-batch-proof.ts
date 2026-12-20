// Run: npx tsx tests-android/publish-batch-proof.ts (from the repo root; also works from backend/)
//
// Publishing a batch under protocol 2. The old version had the phone publishing its own pre-link
// shop; that is exactly what the send gate + phone-has-data refusal now forbid, so the batch
// proven here is a verified phone's post-bootstrap work. A refused entry is named and kept, and
// later entries wait behind it: publishing past the hole would let the peer cursor jump it and
// strand the retry behind the cursor forever.
import { makeWorld, claim, pairAndBootstrap, count, checker, SHOP, type Device } from './protocol-harness';
import { firestoreExchange, publishPending } from '../backend/src/core/sync/firestore';
import { pendingChanges } from '../backend/src/core/database/changeLog';
import { linkShop, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';

const { check, done } = checker();
const { fake, pc, phone, freshPhone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','0100')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair')");
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);

// a phone with its own shop data before pairing publishes nothing and is refused at pairing
const stray = freshPhone('phone-uid-stray');
await stray.db.run("INSERT INTO customers (name) VALUES ('عميل الموبايل القديم')");
await linkShop(stray.db, SHOP);
const gated = await publishPending(stray.db, stray.ctx, 2);
check('an unverified phone publishes nothing, however much is queued', gated === 0);
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(stray.db, stray.client, stray.uid, code);
await tick(pc);
const refused = await tick(stray);
check('and a phone with its own data is refused the snapshot, not merged into the shop',
  refused.state === 'verify-failed' && refused.detail === 'phone-has-data'
  && (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل الموبايل القديم'")) === 0,
  `${refused.state}/${refused.detail}`);

// a verified phone's batch goes cleanly, and the next empty batch sends nothing
await pairAndBootstrap(pc, phone);
await phone.db.run("UPDATE repairs SET notes = 'من الموبايل' WHERE device_code = 'DV-0001'");
await phone.db.run("INSERT INTO customers (name) VALUES ('عميلة جديدة')");
const first = await tick(phone);
await tick(pc);
check('a verified phone publishes its batch',
  first.sent >= 2
  && (await pc.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0001'"))?.notes === 'من الموبايل'
  && (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميلة جديدة'")) === 1);
const second = await tick(phone);
check('the next batch, with nothing new, sends nothing and leaves nothing pending',
  second.sent === 0 && (await pendingChanges(phone.db, 200)).filter((e) => e.tbl !== 'settings').length === 0);

// one refused table does not hold the rest
await phone.db.run("UPDATE repairs SET notes = 'تعديل هيترفض' WHERE device_code = 'DV-0001'");
await phone.db.run("INSERT INTO customers (name) VALUES ('عميل بعد الرفض')");
const refusing = { ...phone.client, publish: async (doc: never) => {
  const d = doc as { tbl?: string; batch?: string };
  if (d.tbl === 'repairs' || (d.batch && d.batch.includes('"tbl":"repairs"'))) throw new Error('refused by the service');
  return phone.client.publish(doc);
} };
const failed: Array<{ tbl: string; why: string }> = [];
const sent = await publishPending(phone.db, { ...phone.ctx, client: refusing as never }, (await localBootstrap(phone.db)).generation, 8000, failed);
await tick(pc);
check('a refused entry is named and kept, later entries wait behind it',
  failed.some((f) => f.tbl === 'repairs')
  && (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل بعد الرفض'")) === 0
  && (await pc.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0001'"))?.notes === 'من الموبايل'
  && (await pendingChanges(phone.db, 200)).some((e) => e.tbl === 'repairs')
  && (await pendingChanges(phone.db, 200)).some((e) => e.tbl === 'customers'),
  `sent=${sent} failed=${JSON.stringify(failed)}`);
await tick(phone);
await tick(pc);
check('the next tick lands the kept entry and the waiting one exactly once',
  (await pc.db.get<{ notes: string }>("SELECT notes FROM repairs WHERE device_code = 'DV-0001'"))?.notes === 'تعديل هيترفض'
  && (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل بعد الرفض'")) === 1
  && (await pendingChanges(phone.db, 200)).length === 0);

await fake.close();
done();
