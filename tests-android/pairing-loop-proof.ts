// Run: node --import tsx ../tests-android/pairing-loop-proof.ts (from android/backend)
//
// The verify-failed/phone-has-data loop seen on the real device, 17 Dec 2026 evening:
// replace succeeded (seed-only) -> the v77 adoption tick started downloading the previously
// staged bootstrap (chunk 1 of 2 landed) -> the owner ALSO did manual pairing with a new code
// from the PC (startPairing clears the phone authorisation, approval bumps the generation) ->
// the new generation's download saw the partial snapshot data, counted it as "the phone's own
// data", and refused phone-has-data. Replace again, repeat. In between, chunk reads under the
// cleared authorisation returned 403, which the card misreported as an expired Google session
// («الحساب محتاج أعد ربط حساب Google») although the device token refreshes itself and the shop
// session only names the shop.
//
// Required behaviour: exactly one path proceeds. Partial data that came from the PC's own
// snapshot (bootstrap chunk markers, never verified, read-only throughout) is wiped and the
// new generation restarts clean — no second replace, no refusal. A 403 mid-bootstrap means
// "the computer has not (or no longer) authorised this phone", surfaced as waiting-for-approval,
// never as a Google re-link. Genuine owner data with no snapshot markers still refuses.
import { makeWorld, claim, count, checker, SHOP } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import {
  adoptAuthorisedBootstrap, bootstrapStatus, BOOTSTRAP_SECTIONS, downloadBootstrap, isSeedOnly,
  linkShop, localBootstrap, readManifest, replacePhoneDataWithPcSnapshot, startPairing,
  submitPairingRequest,
} from '../backend/src/core/sync/protocol';
import { failureText } from '../backend/src/core/sync/failureText';
import { shopDigest } from '../backend/src/core/sync/canonical';

const { check, done } = checker();
const { pc, phone, freshPhone } = await makeWorld();
await claim(pc);
// enough PC rows that the snapshot spans at least two chunks, like the real shop (2 chunks)
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل الكومبيوتر','01000000010')");
const filler = 'x'.repeat(600);
for (let i = 0; i < 1600; i++) {
  await pc.db.run('INSERT INTO customers (name, phone, notes) VALUES (?, ?, ?)',
    `عميل ${i}`, `011${String(10000000 + i)}`, filler);
}
await pc.db.run("UPDATE shop_profile SET name = 'المتخصص', phone = '01145194588' WHERE id = 1");

// the phone holds its own divergent data
await phone.db.run("INSERT INTO customers (name, phone) VALUES ('عميل الموبايل القديم','01000000099')");
await phone.db.run("INSERT INTO capital_transactions (amount, kind) VALUES (100000, 'deposit')");
await linkShop(phone.db, SHOP);

// 1) owner typed the code before replacing; PC authorised + staged the snapshot
const first = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, first.code);
await firestoreExchange(pc.db, pc.ctx);

// 2) owner confirms replace: seed-only, unpaired
await replacePhoneDataWithPcSnapshot(phone.db);
check('replace left the phone seed-only', await isSeedOnly(phone.db));

// 3) adoption tick starts the staged download and is interrupted after chunk 1 of 2+
//    (net cut / app closed / authorisation cleared underneath it — same partial state)
const adopted = await adoptAuthorisedBootstrap(phone.db, phone.client, phone.uid);
check('adoption tick adopted the staged bootstrap', adopted === true);
const partial = await downloadBootstrap(phone.db, phone.client, phone.uid, { maxChunks: 1 });
check('partial bootstrap applied chunk 1 only',
  partial.state === 'bootstrapping' && partial.chunksDone === 1 && partial.chunksTotal >= 2,
  JSON.stringify(partial));
// Batch apply (owner direction): a partial download is staged only — live data is
// untouched until the complete snapshot applies in one transaction.
check('partial download staged, live data untouched', await isSeedOnly(phone.db));
const midStatus = await bootstrapStatus(phone.db, 'android');
check('replace is not offered mid-transfer (one path only)', midStatus.canReplace === false,
  JSON.stringify(midStatus));

// visible-first order: manifest chunks name their sections in section order, home first;
// progress state names what arrived, what is current, and what remains
const staged = await readManifest(pc.client, (await localBootstrap(phone.db)).generation);
const ranks = (staged?.chunks ?? []).map((c) => Math.min(
  ...(c.sections ?? []).map((k) => BOOTSTRAP_SECTIONS.findIndex((s) => s.key === k))));
check('manifest chunks are packed visible-first (home, inventory, customers, …)',
  !!staged && staged.chunks[0]?.sections?.includes('home') === true
  && ranks.every((r, i) => i === 0 || r >= ranks[i - 1]!),
  JSON.stringify(staged?.chunks.map((c) => c.sections)));
check('section progress names done/current/remaining after chunk 1',
  midStatus.sections.map((s) => s.key).join(',')
    === 'home,inventory,customers,repairs,suppliers'
  && midStatus.sections[0]?.state === 'done'
  && midStatus.sections.some((s) => s.state === 'current')
  && midStatus.sections.filter((s) => s.state === 'pending').length >= 1,
  JSON.stringify(midStatus.sections));

// 4) owner goes to the PC, presses «ربط موبايل جديد» — startPairing clears this phone's
//    authorisation. The next phone tick must not throw a session error or lose the partial
//    state; it waits for the code/approval.
const second = await startPairing(pc.db, pc.client);
let tickError: unknown = null;
let tick: Awaited<ReturnType<typeof firestoreExchange>> | null = null;
try {
  tick = await firestoreExchange(phone.db, phone.ctx);
} catch (e) {
  tickError = e;
}
check('tick under cleared authorisation does not throw', tickError === null,
  tickError instanceof Error ? tickError.message : '');
check('tick reports waiting for approval, not a session failure',
  tick?.state === 'pairing', JSON.stringify(tick));

// 5) owner types the new code; PC approves (generation bumps, fresh snapshot staged);
//    the phone must restart clean over its own partial snapshot data — no phone-has-data,
//    no second replace.
await submitPairingRequest(phone.db, phone.client, phone.uid, second.code);
await firestoreExchange(pc.db, pc.ctx);
const boot = await firestoreExchange(phone.db, phone.ctx);
check('manual pairing after partial adoption verifies (no phone-has-data loop)',
  boot.state === 'verified' && (await localBootstrap(phone.db)).state === 'verified',
  JSON.stringify(boot));
check('record-by-record digests match the PC', (await shopDigest(phone.db)) === (await shopDigest(pc.db)));
check('old phone data never came back',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000099'")) === 0
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM capital_transactions')) === 0);
const doneStatus = await bootstrapStatus(phone.db, 'android');
check('all sections done after verification',
  doneStatus.sections.length === 5 && doneStatus.sections.every((s) => s.state === 'done'),
  JSON.stringify(doneStatus.sections));

// 6) failure wording: a rules 403 is not an expired Google session; a real 401 still is.
check('403 wording does not demand Google re-link',
  !failureText(new Error('firestore 403 PERMISSION_DENIED')).includes('أعد ربط حساب Google'),
  failureText(new Error('firestore 403 PERMISSION_DENIED')));
check('401 wording still asks for Google re-link',
  failureText(new Error('firestore 401 UNAUTHENTICATED')).includes('أعد ربط حساب Google'),
  failureText(new Error('firestore 401 UNAUTHENTICATED')));

// 7) genuine owner data, no snapshot markers: still refused, data intact (fencing semantics kept)
const own = freshPhone('phone-uid-own-data');
await linkShop(own.db, SHOP);
await own.db.run("INSERT INTO customers (name, phone) VALUES ('عميل صاحب الموبايل','01000000077')");
await own.db.run("UPDATE sync_bootstrap SET device_uid = ? WHERE id = 1", own.uid);
const third = await startPairing(pc.db, pc.client);
await submitPairingRequest(own.db, own.client, own.uid, third.code);
await firestoreExchange(pc.db, pc.ctx);
const refused = await firestoreExchange(own.db, own.ctx);
check('genuine owner data still refuses phone-has-data',
  refused.state === 'verify-failed' && refused.detail === 'phone-has-data', JSON.stringify(refused));
check('genuine owner data intact after refusal',
  (await count(own.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000077'")) === 1);
const ownStatus = await bootstrapStatus(own.db, 'android');
check('replace offered as the way out for genuine owner data', ownStatus.canReplace === true,
  JSON.stringify(ownStatus));

done();
