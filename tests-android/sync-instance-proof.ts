// Run: npx tsx tests-android/sync-instance-proof.ts (from the repo root; also works from backend/)
//
// The queue knows WHICH journal it is reading, and protocol 2 fences by device identity: a fresh
// install cannot publish into the shop or be read until it pairs with a code, pairing it fences
// the old installation (whose journal is then ignored), and a computer restore rotates the epoch
// so the phone is fenced until it pairs again. Nothing arrives «automatically» from a new
// journal any more, and nothing duplicates.
import { makeWorld, claim, pairAndBootstrap, count, checker, SHOP, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { linkShop, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';
import { rotateInstance } from '../backend/src/core/sync/instance';

const { check, done } = checker();
const { fake, pc, phone, freshPhone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name) VALUES ('محمد')");
await pairAndBootstrap(pc, phone);
const tick = async (d: Device) => firestoreExchange(d.db, d.ctx);
const both = async () => { await tick(phone); await tick(pc); await tick(phone); await tick(pc); };
await phone.db.run("INSERT INTO categories (name) VALUES ('جرابات')");
await pc.db.run("INSERT INTO categories (name) VALUES ('اسكرينات')");
await both();
check('baseline: categories exchanged both ways',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'جرابات'")) === 1
  && (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'اسكرينات'")) === 1);

// a fresh install with its own rows: it cannot publish into the shop before pairing
const phone2 = freshPhone('phone-uid-instance-2');
await linkShop(phone2.db, SHOP);
await phone2.db.run("INSERT INTO categories (name) VALUES ('قسم النسخة الجديدة')");
const strayTick = await tick(phone2);
await tick(pc);
check('a fresh install publishes nothing before pairing',
  strayTick.sent === 0
  && (await count(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم النسخة الجديدة'")) === 0,
  `${strayTick.state} sent=${strayTick.sent}`);

// it also has data, so pairing refuses the snapshot rather than merging two shops
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone2.db, phone2.client, phone2.uid, code);
await tick(pc);
const refused = await tick(phone2);
check('and a fresh install carrying its own data is refused, not merged',
  refused.state === 'verify-failed' && refused.detail === 'phone-has-data',
  `${refused.state}/${refused.detail}`);

// an empty fresh install pairs, bootstraps, and fences the old phone
const phone3 = freshPhone('phone-uid-instance-3');
await linkShop(phone3.db, SHOP);
const pairing2 = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone3.db, phone3.client, phone3.uid, pairing2.code);
await tick(pc);
await tick(phone3);
await tick(pc);
check('the empty fresh install verifies with the whole shop, once',
  (await localBootstrap(phone3.db)).state === 'verified'
  && (await count(phone3.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'محمد'")) === 1
  && (await count(phone3.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'جرابات'")) === 1);
await phone.db.run("INSERT INTO categories (name) VALUES ('قسم النسخة القديمة')");
const oldTick = await tick(phone);
await tick(pc);
check('the old installation is fenced and its journal is ignored',
  oldTick.state === 'fenced'
  && (await count(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'قسم النسخة القديمة'")) === 0,
  oldTick.state);

// computer restore: instance rotation writes a new epoch; the phone is fenced until re-pairing
await rotateInstance(pc.db);
const pcTick = await tick(pc);
await pc.db.run("INSERT INTO categories (name) VALUES ('بعد استعادة الكومبيوتر')");
await tick(pc);
const fencedTick = await tick(phone3);
check('after a computer restore the phone is fenced and receives nothing new',
  fencedTick.state === 'fenced'
  && (await count(phone3.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'بعد استعادة الكومبيوتر'")) === 0,
  `${pcTick.state}/${fencedTick.state}`);

// re-pairing a phone that already carries shop data is refused (no silent replace);
// a fresh empty install pairs and bootstraps the current shop, exactly once
const pairing3 = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone3.db, phone3.client, phone3.uid, pairing3.code);
await tick(pc);
const samePhone = await tick(phone3);
check('re-pairing a phone carrying shop data is refused, not silently replaced',
  samePhone.state === 'verify-failed' && samePhone.detail === 'phone-has-data',
  `${samePhone.state}/${samePhone.detail}`);
const phone4 = freshPhone('phone-uid-instance-4');
await linkShop(phone4.db, SHOP);
const pairing4 = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone4.db, phone4.client, phone4.uid, pairing4.code);
await tick(pc);
await tick(phone4);
await tick(pc);
check('a fresh install after the restore verifies and brings the current shop once',
  (await localBootstrap(phone4.db)).state === 'verified'
  && (await count(phone4.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'بعد استعادة الكومبيوتر'")) === 1
  && (await count(phone4.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'محمد'")) === 1
  && (await count(phone4.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'جرابات'")) === 1,
  (await localBootstrap(phone4.db)).state);

await fake.close();
done();
