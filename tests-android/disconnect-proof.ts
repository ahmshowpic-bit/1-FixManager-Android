// Run: node --import tsx ../tests-android/disconnect-proof.ts (from android/backend)
//
// Owner report 17 Dec 2026: he pressed «فصل الحساب» on the PC, had not installed
// the new Windows version, yet sync/bootstrap started on its own. On the phone the
// exchange used the STORED shop id (ensureLinked fallback) and never checked for a
// live Google session, so signing out changed nothing: the 5s feed kept downloading
// the bootstrap as the device identity. Explicit disconnect must stop sync and
// stay stopped until the owner reconnects.
import { makeWorld, claim, checker, SHOP, count } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { linkShop, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';
import { setFirestoreConfig } from '../backend/src/core/sync/firestoreConfig';
import { exchangeOverQueue, markExplicitDisconnect, setQueueSession, submitPairing } from '../frontend/src/lib/syncExchange';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل الكومبيوتر','01000000010')");
setFirestoreConfig({ projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url, authBaseUrl: fake.url });
// device-identity auth against the fake: anonymous sign-up/refresh returns the phone uid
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
await linkShop(phone.db, SHOP);

// Pair and let the PC publish the snapshot, but the phone is DISCONNECTED
// (no live Google session) before its first download tick.
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone.db, phone.client, phone.uid, code);
await firestoreExchange(pc.db, pc.ctx); // approve + publish
markExplicitDisconnect(); setQueueSession(null); // «فصل الحساب»
const stopped = await exchangeOverQueue(phone.db, 'android');
check('disconnected phone exchange does not run', stopped === null, JSON.stringify(stopped));
check('bootstrap did not start while disconnected',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 0
  && (await localBootstrap(phone.db)).state !== 'verified');
let pairingRefused = false;
try { await submitPairing(phone.db, '123456'); } catch { pairingRefused = true; }
check('pairing code refused while disconnected', pairingRefused);

// Reconnect: the same tick now downloads and verifies.
setQueueSession(phone.shopClient);
const resumed = await exchangeOverQueue(phone.db, 'android');
check('reconnected phone resumes and verifies', resumed?.state === 'verified', JSON.stringify(resumed));
check('shop data arrived after reconnect', (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 1);

// Disconnect again: later PC changes must not arrive until reconnect.
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل تاني','01000000011')");
await firestoreExchange(pc.db, pc.ctx);
markExplicitDisconnect(); setQueueSession(null);
const stoppedAgain = await exchangeOverQueue(phone.db, 'android');
check('disconnect stops later changes too', stoppedAgain === null
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 1);

done();
