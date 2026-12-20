// Run: node --import tsx ../tests-android/session-liveness-proof.ts (from android/backend)
//
// Live contradiction, 18 Dec 2026: the card showed «مرتبط بحساب Google» + «فصل الحساب» while the error said
// there was no Google link on the phone and pairing failed asking him to link. Root cause: the queue session
// was an object set once at link time and never re-validated — when the Firebase grant died, nothing cleared
// it, so the card read the stale flag and pairing read the dead session. One source of truth now: the live,
// validated Firebase session (lib/firebaseAuth), and the card derives from it (lib/syncLinkState).
//
// This proof stands in fakes for Firebase: a stale linked flag + a user whose token Firebase refuses must
// clear the session, report signedIn=false / listenerWhy='no-session', and show the link action; re-linking
// then lets the pairing code through with no replace step.
import { makeWorld, claim, checker, SHOP } from './protocol-harness';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';
import { setFirestoreConfig } from '../backend/src/core/sync/firestoreConfig';
import { bootstrapStatus, localBootstrap, startPairing } from '../backend/src/core/sync/protocol';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';
import { hasQueueSession, setQueueSession, submitPairing, type SyncPlatform } from '../frontend/src/lib/syncExchange';
import { restoreQueueSession, validateQueueSession } from '../frontend/src/lib/firebaseAuth';
import { effectiveLinked, needsPairingCode } from '../frontend/src/lib/syncLinkState';

const { check, done } = checker();
const { fake, pc, phone } = await makeWorld();
await claim(pc);
setFirestoreConfig({ projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url, authBaseUrl: fake.url });
// device-identity auth against the fake, as in disconnect-proof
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

const cfg = { projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url, authBaseUrl: fake.url } as const;
// A fake Auth whose current user the proof controls; subscribe captures the watcher like the SDK would.
let currentUser: unknown = null;
let watcher: ((u: unknown) => void) | null = null;
const fakeAuth = { get currentUser() { return currentUser; } };
const deps = (user: unknown) => ({
  authFor: () => fakeAuth as never,
  clientFor: () => phone.shopClient as never,
  waitForUser: async () => user as never,
  subscribe: (_a: unknown, cb: (u: unknown) => void) => { watcher = cb; return () => { watcher = null; }; },
});
const deadUser = {
  uid: SHOP,
  getIdToken: async () => { throw Object.assign(new Error('Firebase: Error (auth/user-token-expired).'), { code: 'auth/user-token-expired' }); },
};
const liveUser = { uid: SHOP, getIdToken: async () => SHOP };

// 1. The stale state he was stuck in: linked flag/session object standing, Firebase grant dead.
setQueueSession(phone.shopClient);
currentUser = deadUser;
check('1 stale session stands before validation (the old «مرتبط» flag)', hasQueueSession() === true);
const restoredDead = await restoreQueueSession(cfg as never, deps(deadUser) as never);
check('1 dead session does not restore as linked', restoredDead === null);
check('1 and the stale session is cleared, not left standing', hasQueueSession() === false);

// 2. The status route and the card agree: not linked, link action shown, no code entry yet.
const router = new MiniRouter();
router.use('/sync', createSyncRouter(phone.db, 'android' as unknown as SyncPlatform) as never);
router.use(createErrorHandler({ error: () => undefined }) as never);
const st = await dispatch(router, 'GET', '/sync', {});
const data = (st.body as { data?: { signedIn?: boolean; listenerWhy?: string; bootstrap?: { state: string; canReplace: boolean } } }).data;
check('2 status reports signedIn=false with listenerWhy=no-session',
  data?.signedIn === false && data?.listenerWhy === 'no-session', JSON.stringify({ signedIn: data?.signedIn, why: data?.listenerWhy }));
check('2 stale linked flag + dead session shows the link action, not «مرتبط»',
  effectiveLinked({ linkedKnown: true, listenerWhy: 'no-session', statusFresh: true }) === false);
check('2 a status older than his own link press does not flip the card back',
  effectiveLinked({ linkedKnown: true, listenerWhy: 'no-session', statusFresh: false }) === true);
check('2 no pairing code entry while unlinked', needsPairingCode({ state: 'unpaired' }, false) === false);

// 3. Pairing refuses in the same words, and validation keeps the session cleared.
let pairingError = '';
try { await submitPairing(phone.db, '123456'); } catch (e) { pairingError = (e as Error).message; }
check('3 pairing asks him to link first', /اربط حساب Google أولًا/.test(pairingError), pairingError);
check('3 forced validation agrees the session is dead', (await validateQueueSession(true)) === false && !hasQueueSession());

// 4. A network failure is not a dead session: offline must never unlink a working account.
setQueueSession(phone.shopClient);
currentUser = { uid: SHOP, getIdToken: async () => { throw Object.assign(new Error('auth/network-request-failed'), { code: 'auth/network-request-failed' }); } };
await restoreQueueSession(cfg as never, deps(currentUser) as never);
check('4 offline token failure keeps the session', hasQueueSession() === true);
setQueueSession(null);

// 5. Re-link: live user restores the session, the code entry returns, pairing proceeds — no replace step.
currentUser = liveUser;
const restoredLive = await restoreQueueSession(cfg as never, deps(liveUser) as never);
check('5 re-link restores a live session', restoredLive?.uid === SHOP && hasQueueSession() === true);
check('5 card shows linked and the code entry', effectiveLinked({ linkedKnown: true, listenerWhy: null, statusFresh: true }) === true
  && needsPairingCode({ state: 'unpaired' }, true) === true);
const { code } = await startPairing(pc.db, pc.client);
await submitPairing(phone.db, code);
const boot = await localBootstrap(phone.db);
check('5 pairing code accepted after re-link, phone awaiting the computer', boot.state === 'pairing', boot.state);
const bootStatus = await bootstrapStatus(phone.db, 'android');
check('5 no replace step was needed or offered', bootStatus.canReplace === false && needsPairingCode(bootStatus, true) === true, JSON.stringify({ canReplace: bootStatus.canReplace, state: bootStatus.state }));

// 6. The watcher: Firebase later reporting nobody (revoked/disconnected) clears the session by itself.
currentUser = null;
watcher?.(null);
check('6 auth watcher clears the session when Firebase reports no user', hasQueueSession() === false);

await fake.close();
done();
