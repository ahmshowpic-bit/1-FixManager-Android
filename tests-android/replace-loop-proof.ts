// Run: node --import tsx ../tests-android/replace-loop-proof.ts (from android/backend)
//
// Live loop 18 Dec 2026 (Android v82): phone refused partial/previous data, owner confirmed
// «استبدال بيانات الهاتف ببيانات الكمبيوتر» once, old data was deleted, then the same replace
// message returned. After one confirmation the phone must proceed automatically into the
// already-authorised bootstrap — no second replace prompt, no new code — including when a
// stale exchange tick rewrote verify-failed/phone-has-data after the wipe, and across restart.
import { makeWorld, claim, count, checker, SHOP } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import {
  bootstrapStatus, isSeedOnly, localBootstrap, replacePhoneDataWithPcSnapshot,
  linkShop, startPairing, submitPairingRequest,
} from '../backend/src/core/sync/protocol';

const { check, done } = checker();
const { pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل الكومبيوتر','01000000010')");
await pc.db.run("UPDATE shop_profile SET name = 'المتخصص', phone = '01145194588' WHERE id = 1");

// phone holds previous/partial data of its own
await phone.db.run("INSERT INTO customers (name, phone) VALUES ('بيانات سابقة','01000000099')");
await linkShop(phone.db, SHOP);
const first = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, first.code);
await firestoreExchange(pc.db, pc.ctx); // PC approves + publishes, now bootstrapping, no new code shown
const refused = await firestoreExchange(phone.db, phone.ctx);
check('genuine previous data still requires one confirmation',
  refused.state === 'verify-failed' && refused.detail === 'phone-has-data', JSON.stringify(refused));
check('replace offered exactly once at refusal',
  (await bootstrapStatus(phone.db, 'android')).canReplace === true);

// owner confirms once
await replacePhoneDataWithPcSnapshot(phone.db);
check('after replace phone is seed-only or already receiving', await isSeedOnly(phone.db)
  || (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000099'")) === 0);
let status = await bootstrapStatus(phone.db, 'android');
check('no second replace prompt after confirmation',
  status.canReplace === false && !(status.state === 'verify-failed' && status.detail === 'phone-has-data'),
  JSON.stringify(status));

// simulate the stale tick that rewrote the refusal after the wipe in v82
if ((await localBootstrap(phone.db)).state !== 'verified') {
  await phone.db.run("UPDATE sync_bootstrap SET state = 'verify-failed', detail = 'phone-has-data', generation = 0 WHERE id = 1");
  status = await bootstrapStatus(phone.db, 'android');
  check('stale refusal over seed-only phone does not show replace again',
    status.canReplace === false && status.detail !== 'phone-has-data', JSON.stringify(status));
}

// restart mid-flow: a fresh exchange tick adopts the authorised bootstrap automatically
const boot = await firestoreExchange(phone.db, phone.ctx);
check('bootstrap proceeds automatically without new code or replace',
  boot.state === 'verified' || (await localBootstrap(phone.db)).state === 'verified', JSON.stringify(boot));
check('PC data arrived, old data gone',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000010'")) === 1
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000099'")) === 0);
status = await bootstrapStatus(phone.db, 'android');
check('verified phone never offered replace', status.canReplace === false && status.state === 'verified',
  JSON.stringify(status));
await firestoreExchange(pc.db, pc.ctx);
const again = await firestoreExchange(phone.db, phone.ctx);
check('further ticks stay verified, no loop', again.state === 'verified', JSON.stringify(again));

done();
