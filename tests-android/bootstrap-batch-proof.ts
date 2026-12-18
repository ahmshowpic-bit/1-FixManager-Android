// Run: node --import tsx ../tests-android/bootstrap-batch-proof.ts (from android/backend)
// Owner directions: first transfer applies as ONE complete batch (stage all, verify, single
// transaction), and same-shop data that is partial/wrong/unordered is corrected against the
// PC reference automatically — never a stop, never a prompt.
import { makeWorld, claim, count, checker, SHOP } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import {
  downloadBootstrap, linkShop, localBootstrap, startPairing, submitPairingRequest,
} from '../backend/src/core/sync/protocol';
import { shopDigest } from '../backend/src/core/sync/canonical';

const { check, done } = checker();
const { pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل أ','01000000001'),('عميل ب','01000000002')");
await pc.db.run("UPDATE shop_profile SET name = 'المتخصص', phone = '01145194588' WHERE id = 1");
await linkShop(phone.db, SHOP);

// phone holds partial, wrong, unordered snapshot-derived data (markers, never verified)
await phone.db.run("INSERT INTO customers (name, phone) VALUES ('عميل ب غلط','999'),('عميل أ','01000000001')");
await phone.db.run("INSERT INTO sync_bootstrap_chunk (generation, chunk_id) VALUES (1, 'c0000')");
await phone.db.run("UPDATE sync_bootstrap SET state = 'verify-failed', detail = 'digest:customers', generation = 1 WHERE id = 1");

const first = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, first.code);
await firestoreExchange(pc.db, pc.ctx); // approve + publish complete snapshot

// interruption before apply: download nothing this run, live data untouched
const gen = (await localBootstrap(phone.db)).generation;
await phone.db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', generation = ? WHERE id = 1",
  gen > 0 ? gen : 2);
const interrupted = await downloadBootstrap(phone.db, phone.client, phone.uid, { maxChunks: 0 });
check('interrupted download applies nothing live',
  interrupted.state === 'bootstrapping'
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '999'")) === 1,
  JSON.stringify(interrupted));

// complete batch: auto-corrected to PC reference, no replace prompt, digests match
const boot = await firestoreExchange(phone.db, phone.ctx);
check('batch applies atomically and verifies without prompt',
  boot.state === 'verified' || (await localBootstrap(phone.db)).state === 'verified', JSON.stringify(boot));
check('wrong/partial rows corrected, PC rows complete',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 2
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '999'")) === 0
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone IN ('01000000001','01000000002')")) === 2);
check('record digests match PC exactly', (await shopDigest(phone.db)) === (await shopDigest(pc.db)));
check('staging cleared after apply',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM sync_bootstrap_stage')) === 0);
await firestoreExchange(pc.db, pc.ctx);
const again = await firestoreExchange(phone.db, phone.ctx);
check('steady state stays verified', again.state === 'verified', JSON.stringify(again));
done();
