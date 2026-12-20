// Run: node --import tsx ../tests-android/pairing-deadlock-proof.ts (from android/backend)
//
// Pairing deadlock, seen on the real device: owner typed the pairing code, the PC authorised the
// phone identity and staged the bootstrap, and only then did he confirm replacing the phone's data —
// which reset the phone to unpaired while the PC sat in bootstrapping showing no new code. The sync
// run must adopt the already-authorised bootstrap (identity + current generation + staged manifest)
// and download/verify it. An identity the control record does not name adopts nothing.
import { makeWorld, claim, count, checker, SHOP } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import {
  isSeedOnly, linkShop, localBootstrap, readControl, replacePhoneDataWithPcSnapshot,
  startPairing, submitPairingRequest,
} from '../backend/src/core/sync/protocol';
import { shopDigest } from '../backend/src/core/sync/canonical';
import { ensureInstance } from '../backend/src/core/sync/instance';
import { BOOTSTRAP_PENDING_STATES } from '../backend/src/bridge/bootstrapGuardAsync';

const { check, done } = checker();
const { pc, phone, freshPhone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل الكومبيوتر','01000000010')");
await pc.db.run(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at)
                 VALUES (201,'DV-0201',201,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')`);
await pc.db.run("UPDATE shop_profile SET name = 'المتخصص', phone = '01000000013' WHERE id = 1");

// the phone holds its own divergent data, ledger rows included
await phone.db.run("INSERT INTO customers (name, phone) VALUES ('عميل الموبايل القديم','01000000099')");
await phone.db.run("INSERT INTO capital_transactions (amount, kind) VALUES (100000, 'deposit')");

// 1) owner types the code BEFORE replacing; 2) PC authorises this identity and stages the snapshot
await linkShop(phone.db, SHOP);
const authorisedInstance = await ensureInstance(phone.db);
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, code);
await firestoreExchange(pc.db, pc.ctx);
const control = await readControl(pc.client);
check('PC authorised this phone identity and is bootstrapping',
  control?.phoneUid === phone.uid && control?.phoneState === 'bootstrapping'
  && control?.phoneInstance === authorisedInstance, JSON.stringify(control));
check('adopted state is read-only until verified (bootstrapping is guard-pending)',
  BOOTSTRAP_PENDING_STATES.has('bootstrapping'));

// 3) only now does the owner confirm replace: local state resets to unpaired, instance rotates
await replacePhoneDataWithPcSnapshot(phone.db);
check('replace left the phone unpaired and seed-only',
  (await localBootstrap(phone.db)).state === 'unpaired' && await isSeedOnly(phone.db));
check('replace rotated the journal instance away from the authorised one',
  (await ensureInstance(phone.db)) !== authorisedInstance);

// 4) the next sync run adopts the authorised bootstrap instead of waiting for a code
const boot = await firestoreExchange(phone.db, phone.ctx);
check('sync run adopted the staged bootstrap and verified it',
  boot.state === 'verified' && (await localBootstrap(phone.db)).state === 'verified', JSON.stringify(boot));
check('journal instance restored to the authorised one',
  (await ensureInstance(phone.db)) === authorisedInstance);
check('PC customer and repair arrived',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000010'")) === 1
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 1);
check('old phone data absent after adoption',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000099'")) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM capital_transactions')) === 0);
check('record-by-record digests match the PC', (await shopDigest(phone.db)) === (await shopDigest(pc.db)));

// steady state after adoption: PC sees the ack, a phone edit publishes under the authorised
// instance/generation and lands on the PC exactly once
await firestoreExchange(pc.db, pc.ctx);
await phone.db.run("INSERT INTO customers (name, phone) VALUES ('عميل بعد الربط','01000000020')");
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('post-adoption phone edit reached the PC exactly once',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000020'")) === 1);
check('old phone customer never wrote back to the PC',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000099'")) === 0);

// negative: an identity the control record does not name gains nothing — even with a recorded
// device_uid (a replaced phone whose authorisation was superseded), it stays unpaired, downloads
// nothing, and still needs a pairing code
const stranger = freshPhone('phone-uid-stranger');
await linkShop(stranger.db, SHOP);
await stranger.db.run("UPDATE sync_bootstrap SET device_uid = ? WHERE id = 1", stranger.uid);
const strangerRun = await firestoreExchange(stranger.db, stranger.ctx);
check('unauthorised identity adopts nothing and stays unpaired',
  strangerRun.state === 'unpaired' && (await localBootstrap(stranger.db)).state === 'unpaired',
  JSON.stringify(strangerRun));
check('unauthorised identity downloaded nothing',
  await isSeedOnly(stranger.db)
  && (await count(stranger.db, 'SELECT COUNT(*) AS n FROM customers')) === 0);

done();
