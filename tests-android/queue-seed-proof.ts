// Run: npx tsx tests-android/queue-seed-proof.ts (from the repo root)
//
// Protocol 2 replaced the queue seed: filling an empty phone is the bootstrap snapshot's job, with a
// manifest and verification. The seed must never publish and never overwrite — an unpaired or
// unverified phone sends nothing, not even its seed categories. (The full transfer itself is proven
// in sync-protocol2-proof.ts.)
import { makeWorld, claim, checker, count } from './protocol-harness';
import { firestoreExchange, publishPending, seedQueueOnce } from '../backend/src/core/sync/firestore';
import { linkShop, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';

const { check, done } = checker();
const { pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد مصطفى','01111245387')");
await pc.db.run("UPDATE change_log SET sent_at = '2026-12-01T00:00:00.000Z' WHERE sent_at IS NULL");

check('seedQueueOnce is a no-op now', (await seedQueueOnce(phone.db, 'android')) === 0);
check('seedQueueOnce queued nothing on the phone',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM change_log WHERE actor = 'seed'")) === 0);

// unpaired: the exchange does not even start, and nothing of the phone's reaches the computer
await linkShop(phone.db, 'shop-uid-1');
const unpaired = await firestoreExchange(phone.db, phone.ctx);
check('unpaired phone exchange sends nothing', unpaired.sent === 0 && unpaired.state === 'unpaired');
check('publishPending is gated before verification', (await publishPending(phone.db, phone.ctx, 1)) === 0);

// pairing started but not verified: still read-only, still publishes nothing
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, code);
check('phone is pairing, not verified', (await localBootstrap(phone.db)).state === 'pairing');
check('pairing phone publishes nothing (send gate)', (await publishPending(phone.db, phone.ctx, 2)) === 0);
check('computer data untouched by the phone seed',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM customers')) === 1);

done();
