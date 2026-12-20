// Run: node --import tsx ../tests-android/empty-phone-proof.ts (from android/backend)
//
// Live, 20 Dec 2026, minutes after the pair came up: the computer walked him through a stream of windows, one per field,
// about his shop's own details. His words: «التطبيق كان فاضي المفروض ده ميرحش للكومبيوتر كتعارض» — the phone was empty,
// and its empty values travelled as edits.
//
// Two defects, both fixed at the source:
//  1. The startup sweep journaled a row it had never agreed AND that held nothing at all (the blank shop_profile row the
//     schema seeds on every install). Publishing that told the computer every blank field was a change to zero.
//  2. The merge wrote a review entry for every field where the arriving value replaced a local one, even when the local
//     value was nothing. A fresh phone adopting the shop's real details therefore filed three entries (name, phone,
//     address), and the home-screen popup shows one dialog per entry — the stream of windows he clicked through.
//
// What must be true instead: an empty phone pairs, publishes nothing, raises no question and no review entry; then one
// real edit on the phone crosses in exactly one change.
import { makeWorld, claim, checker } from './protocol-harness';
import { setFirestoreConfig } from '../backend/src/core/sync/firestoreConfig';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openConflicts } from '../backend/src/core/sync/conflicts';
import { sweepUnjournaled } from '../backend/src/core/sync/merge';
import { linkShop, linkedShopId, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';
import { withDeviceClient } from '../backend/src/core/sync/deviceAuth';
import { openReview } from '../backend/src/core/sync/merge';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
const cfg = { projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url, authBaseUrl: fake.url } as const;
setFirestoreConfig(cfg);
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = String(url);
  if (u.includes('identitytoolkit') || u.includes('securetoken')) {
    return new Response(JSON.stringify({
      localId: phone.uid, user_id: phone.uid, idToken: phone.uid, id_token: phone.uid,
      refreshToken: 'refresh-1', refresh_token: 'refresh-1', expiresIn: '3600', expires_in: '3600',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url as never, init);
}) as typeof fetch;

// The computer has a shop: its own details and a customer. The phone is a fresh install.
await pc.db.run("UPDATE shop_profile SET name = ?, phone = ?, address = ? WHERE id = 1", 'AHMED FIX PRO', '01000000001', 'اسيوط الفتح');
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل','01000000002')");
const phoneProfileBefore = await phone.db.get<{ name: string; phone: string; address: string }>('SELECT name, phone, address FROM shop_profile WHERE id = 1');
check('1 the phone starts with a blank shop row of its own', phoneProfileBefore?.name === '' && phoneProfileBefore?.phone === '' && phoneProfileBefore?.address === '');

// The startup sweep is what ran on that blank row before the pair.
const swept = await sweepUnjournaled(phone.db);
check('2 the sweep does not journal the blank shop row', swept.journaled === 0, JSON.stringify(swept));
const journaled = await phone.db.all<{ tbl: string }>('SELECT tbl FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL');
check('2 and the phone holds nothing to publish', journaled.length === 0, JSON.stringify(journaled.map((j) => j.tbl)));

// Pair and bootstrap.
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, code);
await firestoreExchange(pc.db, pc.ctx);
const shopId = await linkedShopId(pc.db);
const phoneTick = async () => withDeviceClient(phone.db, cfg as never, shopId!, async (client, identity) =>
  firestoreExchange(phone.db, { role: 'android', client, deviceUid: identity.uid } as never));
await phoneTick();
await firestoreExchange(pc.db, pc.ctx);
check('3 the phone is verified', (await localBootstrap(phone.db)).state === 'verified');

// The empty phone must not have sent anything, and the computer must have asked nothing.
const questions = await openConflicts(pc.db, 20);
check('4 a freshly paired empty phone raises no question on the computer', questions.length === 0, JSON.stringify(questions.map((c) => [c.tbl, c.reason, c.fields])));
const reviews = await openReview(pc.db, 20);
check('4 and files no review entry either', reviews.length === 0, JSON.stringify(reviews.map((r) => [r.tbl, r.column])));
const phoneReviews = await openReview(phone.db, 20);
check('4 nor on the phone', phoneReviews.length === 0, JSON.stringify(phoneReviews.map((r) => [r.tbl, r.column])));
const sentAfterPairing = await phone.db.all('SELECT tbl FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL');
check('4 the phone published nothing it does not hold', sentAfterPairing.length === 0, JSON.stringify(sentAfterPairing));
check('4 and it now holds the computer\'s shop details',
  JSON.stringify(await phone.db.get('SELECT name, phone, address FROM shop_profile WHERE id = 1'))
  === JSON.stringify({ name: 'AHMED FIX PRO', phone: '01000000001', address: 'اسيوط الفتح' }));

// One real edit on the phone crosses as exactly one change, and still asks nothing.
await phone.db.run("UPDATE shop_profile SET phone = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1", '01111111111');
const pending = await phone.db.all<{ tbl: string }>("SELECT tbl FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL");
check('5 one real edit on the phone makes exactly one change', pending.length === 1 && pending[0]!.tbl === 'shop_profile', JSON.stringify(pending));
await phoneTick();
await firestoreExchange(pc.db, pc.ctx);
check('5 the edit reaches the computer', (await pc.db.get<{ phone: string }>('SELECT phone FROM shop_profile WHERE id = 1'))?.phone === '01111111111');
check('5 and it is not a question', (await openConflicts(pc.db, 20)).length === 0);
check('5 and not a review entry', (await openReview(pc.db, 20)).length === 0);

// The rule in one place: a row this device never agreed and that holds nothing is not an edit.
await phone.db.run("INSERT INTO customers (name, phone, address, notes) VALUES ('', '', '', '')").catch(() => undefined);
const before = (await phone.db.all("SELECT seq FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL")).length;
await sweepUnjournaled(phone.db);
const after = (await phone.db.all("SELECT seq FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL")).length;
check('6 a blank row is still not an edit after the pair', after === before, JSON.stringify({ before, after }));
globalThis.fetch = realFetch;
await fake.stop?.();
done();
