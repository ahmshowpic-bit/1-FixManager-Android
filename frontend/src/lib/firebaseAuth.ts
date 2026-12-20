/**
 * The shop's sign-in: one Google consent that covers who he is and the Drive folder the backup goes to.
 *
 * Nothing here is needed for the app to work — it opens and runs fully local without it. Signing in names the shop
 * (its uid is stored as the shop id); the exchange itself speaks as this installation's own device identity, which
 * the computer authorises with a pairing code. Drive is backup only, never a sync fallback.
 *
 * The access token comes from the same consent the backup already asks for (Android: DriveBackupPlugin, Windows: the Google
 * OAuth flow), with the identity scopes added. Firebase accepts it directly, so there is no second screen and no password
 * kept anywhere on the device.
 *
 * One source of truth for «مرتبط بحساب Google»: the live Firebase session, validated here. The queue session handed to
 * syncExchange exists only while Firebase still honours this user. Before this, the session was a plain object set once
 * at link time: when the grant died (revoked, expired refresh, disabled user) nothing cleared it, so the card kept
 * showing «مرتبط» with «فصل الحساب» while every pairing attempt answered «اربط حساب Google أولًا» — and the one button
 * that could fix it, «ربط حساب Google», was nowhere on screen. Now a dead session clears itself, the status route
 * reports signedIn=false, and the card shows the link button again.
 */
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { browserLocalPersistence, getAuth, GoogleAuthProvider, onIdTokenChanged, setPersistence, signInWithCredential, signOut, type Auth, type User } from 'firebase/auth';
import type { FirestoreConfig } from '../../../backend/src/core/sync/firestoreConfig';
import { createFirestoreClient, type FirestoreClient } from '../../../backend/src/core/sync/firestoreClient';
import { hasQueueSession, markExplicitDisconnect, setQueueSession } from './syncExchange';

let app: FirebaseApp | null = null;
/** The app whose Auth holds the signed-in user, for the feed: it uses this app as it is, with no credential exchange. */
export const queueApp = (): FirebaseApp | null => app;
let auth: Auth | null = null;
/** The consent's id_token, kept beside the session: the listener signs in with it, and it is the only way in. */
let idToken: string | null = null;
export const queueIdToken = (): string | null => idToken;
/** The client currently handed to the exchange, so validation can refresh its token in place. */
let liveClient: FirestoreClient | null = null;
/**
 * Bumped on every auth event and every explicit clear. An async token fetch that started before a sign-out (or a
 * newer sign-in) must never resurrect the session it belonged to when it finally resolves.
 */
let sessionGen = 0;
/** The one permanent auth watcher. Signing in again must not stack another listener with a stale client closure. */
let watchedAuth: Auth | null = null;
let unwatch: (() => void) | null = null;
let lastValidatedAt = 0;
/** True only when Firebase itself refused the grant (dead session): the one state that asks for re-link.
 *  A transient token/network failure or a momentary null user never sets it. */
let needsReauth = false;
let needsReauthAt: string | null = null;
let needsReauthEvidence: string | null = null;
let tokenRenewedAt: string | null = null;
export const sessionNeedsReauth = (): boolean => needsReauth;
export const sessionReauthState = (): { needsReauth: boolean; needsReauthAt: string | null; needsReauthEvidence: string | null; tokenRenewedAt: string | null } => ({ needsReauth, needsReauthAt, needsReauthEvidence, tokenRenewedAt });
const markNeedsReauth = (evidence: string): void => { needsReauth = true; needsReauthAt = new Date().toISOString(); needsReauthEvidence = evidence; };
const markTokenRenewed = (): void => { tokenRenewedAt = new Date().toISOString(); needsReauth = false; needsReauthAt = null; needsReauthEvidence = null; };
/** Proof the session/exchange works: a stale dead-grant flag must not keep warning. */
export const clearSessionNeedsReauth = (): void => { markTokenRenewed(); };
let lastLinkedAt = 0;
/** Durable persistence explicitly: default WebView persistence can be in-memory,
 *  which made a just-linked session vanish minutes later / on process recycle. */
async function ensurePersistence(a: Auth): Promise<void> {
  await setPersistence(a, browserLocalPersistence).catch(() => undefined);
}

const appFor = (cfg: FirestoreConfig): FirebaseApp => {
  if (app) return app;
  app = getApps().length ? getApps()[0]! : initializeApp({ projectId: cfg.projectId, apiKey: cfg.apiKey, authDomain: cfg.authDomain, appId: cfg.appId }, 'fixmanager-auth');
  return app;
};

/** Who is signed in, or null. The card reads the status route, not this; kept for callers that need the user itself. */
export const signedInUser = (): User | null => auth?.currentUser ?? null;

/**
 * A session Firebase itself refuses: the grant is gone and only linking again fixes it. A network failure is NOT
 * this — offline must never unlink a working account — so anything unrecognised keeps the session as it is.
 */
const DEAD_SESSION = /auth\/(user-token-expired|invalid-user-token|user-disabled|user-not-found|requires-recent-login|invalid-credential)/;
export const isDeadSessionError = (e: unknown): boolean =>
  DEAD_SESSION.test(String((e as { code?: unknown })?.code ?? '')) || DEAD_SESSION.test(String((e as Error)?.message ?? ''));

type ClientFor = (cfg: FirestoreConfig) => FirestoreClient;
type Subscribe = (a: Auth, cb: (u: User | null) => void) => () => void;
const realSubscribe: Subscribe = (a, cb) => onIdTokenChanged(a, cb);

/** Drop the queue session everywhere at once: card, pairing and exchange all read the same flag. */
function clearSession(deadGrant = false): void {
  if (deadGrant) markNeedsReauth('dead-session');
  sessionGen += 1;
  idToken = null;
  liveClient = null;
  lastValidatedAt = 0;
  setQueueSession(null);
}

/**
 * Make the queue session match this Firebase user — or clear it. The token is fetched first: a user object whose
 * token Firebase refuses is a dead session, however linked the stored flags say he is.
 */
async function applyAuthUser(cfg: FirestoreConfig, user: User | null, clientFor: ClientFor): Promise<boolean> {
  const gen = ++sessionGen;
  if (!user) {
    // Transient null right after a successful link (watcher races sign-in) must not
    // unlink him again within minutes; a real sign-out goes through signOutQueue.
    if (Date.now() - lastLinkedAt < 5 * 60_000 && auth?.currentUser) return hasQueueSession();
    idToken = null;
    liveClient = null;
    setQueueSession(null);
    return false;
  }
  let token: string;
  try {
    token = await user.getIdToken();
  } catch (e) {
    if (gen === sessionGen && isDeadSessionError(e)) clearSession(true);
    return false;
  }
  if (gen !== sessionGen) return hasQueueSession(); // a newer event (or a sign-out) already decided
  const client = clientFor(cfg);
  client.useToken(token, user.uid);
  liveClient = client;
  idToken = token;
  lastValidatedAt = Date.now();
  lastLinkedAt = Date.now();
  markTokenRenewed();
  setQueueSession(client);
  return true;
}

/** Install the single permanent watcher for this Auth: refresh, revocation and late restore all land here. */
function watchSession(cfg: FirestoreConfig, a: Auth, clientFor: ClientFor, subscribe: Subscribe): void {
  if (watchedAuth === a) return;
  unwatch?.();
  watchedAuth = a;
  unwatch = subscribe(a, (u) => { void applyAuthUser(cfg, u, clientFor); });
}

/**
 * Re-check the live session before the card or pairing trusts it. Cheap while the token is fresh (the SDK answers
 * from cache); a refused token clears the session so every surface agrees the account needs linking again.
 * Throttled for the status poll; pairing forces it. Sessions not established through here (proofs) are left alone.
 */
export async function validateQueueSession(force = false): Promise<boolean> {
  if (!auth || !watchedAuth) return hasQueueSession();
  const user = auth.currentUser;
  if (!user) {
    if (hasQueueSession()) clearSession();
    return false;
  }
  if (!force && Date.now() - lastValidatedAt < 30_000) return hasQueueSession();
  try {
    const token = await Promise.race([user.getIdToken(force), new Promise<never>((_,rej)=>setTimeout(()=>rej(new Error('session-restore-timeout')),8_000))]); // pairing forces a real refresh: an expired token heals itself
    markTokenRenewed(); // token refresh proof
    lastValidatedAt = Date.now();
    if (token !== idToken && liveClient) {
      liveClient.useToken(token, user.uid);
      idToken = token;
    }
    return hasQueueSession();
  } catch (e) {
    if (isDeadSessionError(e)) {
      // One forced refresh before declaring death: a stale cached token must not
      // unlink a session linked minutes ago.
      try {
        const token = await Promise.race([user.getIdToken(true), new Promise<never>((_,rej)=>setTimeout(()=>rej(new Error('session-restore-timeout')),8_000))]);
        markTokenRenewed(); // forced refresh recovered: flag was stale
        lastValidatedAt = Date.now();
        if (liveClient) { liveClient.useToken(token, user.uid); idToken = token; }
        return hasQueueSession();
      } catch (e2) {
        if (isDeadSessionError(e2)) clearSession(true);
      }
    }
    return hasQueueSession();
  }
}

/**
 * Sign the queue in with the Google access token the consent returned. The REST client is handed the Firebase id token, so
 * the exchange and the listener share one identity; the token is refreshed by the SDK and re-handed each time it changes.
 */
export async function signInQueueWithGoogle(cfg: FirestoreConfig, accessToken: string): Promise<{ ok: true; uid: string }> {
  auth = getAuth(appFor(cfg));
  await ensurePersistence(auth);
  watchSession(cfg, auth, createFirestoreClient, realSubscribe);
  const result = await signInWithCredential(auth, GoogleAuthProvider.credential(accessToken));
  await applyAuthUser(cfg, result.user, createFirestoreClient);
  return { ok: true, uid: result.user.uid };
}

/** The parts of the restore that a proof can stand in for, so the rule is testable without a Google account. */
export interface RestoreDeps {
  authFor?: (cfg: FirestoreConfig) => Auth;
  clientFor?: ClientFor;
  waitForUser?: (auth: Auth) => Promise<User | null>;
  subscribe?: Subscribe;
}

/** The SDK's own answer to "is somebody signed in": the first auth-state callback after launch, or null. */
const firstUser = (a: Auth, subscribe: Subscribe, ms = 4000): Promise<User | null> => new Promise((resolve) => {
  let done = false;
  const timer = setTimeout(() => { if (!done) { done = true; unsub(); resolve(null); } }, ms);
  const unsub = subscribe(a, (u) => { if (done) return; done = true; clearTimeout(timer); unsub(); resolve(u); });
});

/**
 * Bring the queue back after a restart, with no tap from him.
 *
 * The consent he gave is the permission, and the Firebase SDK keeps the signed-in user itself, so after a restart the first
 * auth-state callback IS the session. This mints a fresh id token from it, hands it to the queue client and starts the watch.
 * Before this existed the session lived only in memory: the queue came back only in the run where he pressed the button.
 *
 * The permanent watcher is installed before waiting, so a user the SDK delivers after the wait times out still
 * restores the session instead of leaving the phone unlinked until he links by hand. A user whose token Firebase
 * refuses is a dead session: it is cleared, never left standing as «مرتبط».
 */
export async function restoreQueueSession(cfg: FirestoreConfig, deps: RestoreDeps = {}): Promise<{ uid: string } | null> {
  const authFor = deps.authFor ?? ((c: FirestoreConfig) => getAuth(appFor(c)));
  const clientFor = deps.clientFor ?? createFirestoreClient;
  const subscribe = deps.subscribe ?? realSubscribe;
  const a = authFor(cfg);
  auth = a;
  if (!deps.authFor) await ensurePersistence(a);
  watchSession(cfg, a, clientFor, subscribe);
  const user = await (deps.waitForUser ? deps.waitForUser(a) : firstUser(a, subscribe));
  if (!user) {
    // Nobody signed in (or the SDK is still waking up — the watcher above catches a late arrival).
    if (!a.currentUser) clearSession();
    return null;
  }
  const live = await applyAuthUser(cfg, user, clientFor);
  return live ? { uid: user.uid } : null;
}

/**
 * The queue's sign-in from an **id_token**: what Sign in with Google returns on the phone, and what the Windows consent
 * returns. Firebase accepts it directly, so there is no access-token exchange and no second screen.
 */
export async function signInQueueWithGoogleIdToken(cfg: FirestoreConfig, token: string): Promise<{ ok: true; uid: string }> {
  auth = getAuth(appFor(cfg));
  await ensurePersistence(auth);
  watchSession(cfg, auth, createFirestoreClient, realSubscribe);
  const cred = await signInWithCredential(auth, GoogleAuthProvider.credential(token));
  await applyAuthUser(cfg, cred.user, createFirestoreClient);
  return { ok: true, uid: cred.user.uid };
}

/** Signing out turns the queue off; the app keeps working locally, exactly as it did before signing in. */
export async function signOutQueue(): Promise<void> {
  markExplicitDisconnect();
  clearSession();
  if (auth) await signOut(auth).catch(() => undefined);
  clearSession();
}
