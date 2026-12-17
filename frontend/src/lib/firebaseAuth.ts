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
 */
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onIdTokenChanged, signInWithCredential, signOut, type Auth, type User } from 'firebase/auth';
import type { FirestoreConfig } from '../../../backend/src/core/sync/firestoreConfig';
import { createFirestoreClient } from '../../../backend/src/core/sync/firestoreClient';
import { setQueueSession } from './syncExchange';

let app: FirebaseApp | null = null;
/** The app whose Auth holds the signed-in user, for the feed: it uses this app as it is, with no credential exchange. */
export const queueApp = (): FirebaseApp | null => app;
let auth: Auth | null = null;
/** The consent's id_token, kept beside the session: the listener signs in with it, and it is the only way in. */
let idToken: string | null = null;
export const queueIdToken = (): string | null => idToken;

const appFor = (cfg: FirestoreConfig): FirebaseApp => {
  if (app) return app;
  app = getApps().length ? getApps()[0]! : initializeApp({ projectId: cfg.projectId, apiKey: cfg.apiKey, authDomain: cfg.authDomain, appId: cfg.appId }, 'fixmanager-auth');
  return app;
};

/** Who is signed in, or null. The card reads this; nothing else needs to know. */
export const signedInUser = (): User | null => auth?.currentUser ?? null;

/**
 * Sign the queue in with the Google access token the consent returned. The REST client is handed the Firebase id token, so
 * the exchange and the listener share one identity; the token is refreshed by the SDK and re-handed each time it changes.
 */
export async function signInQueueWithGoogle(cfg: FirestoreConfig, accessToken: string): Promise<{ ok: true; uid: string }> {
  auth = getAuth(appFor(cfg));
  const cred = GoogleAuthProvider.credential(accessToken);
  const result = await signInWithCredential(auth, cred);
  const client = createFirestoreClient(cfg);
  const token = await result.user.getIdToken();
  idToken = token;
  client.useToken(token, result.user.uid);
  setQueueSession(client);
  // the SDK refreshes the token by itself; the queue client must follow it or the exchange starts failing quietly
  onIdTokenChanged(auth, async (u) => {
    if (!u) { idToken = null; setQueueSession(null); return; }
    idToken = await u.getIdToken();
    client.useToken(idToken, u.uid);
    setQueueSession(client);
  });
  return { ok: true, uid: result.user.uid };
}

/** The parts of the restore that a proof can stand in for, so the rule is testable without a Google account. */
export interface RestoreDeps {
  authFor?: (cfg: FirestoreConfig) => Auth;
  clientFor?: (cfg: FirestoreConfig) => ReturnType<typeof createFirestoreClient>;
  waitForUser?: (auth: Auth) => Promise<User | null>;
}

/** The SDK's own answer to "is somebody signed in": the first auth-state callback after launch, or null. */
const firstUser = (a: Auth, ms = 4000): Promise<User | null> => new Promise((resolve) => {
  let done = false;
  const timer = setTimeout(() => { if (!done) { done = true; unsub(); resolve(null); } }, ms);
  const unsub = onIdTokenChanged(a, (u) => { if (done) return; done = true; clearTimeout(timer); unsub(); resolve(u); });
});

/**
 * Bring the queue back after a restart, with no tap from him.
 *
 * The consent he gave is the permission, and the Firebase SDK keeps the signed-in user itself, so after a restart the first
 * auth-state callback IS the session. This mints a fresh id token from it, hands it to the queue client and starts the watch.
 * Before this existed the session lived only in memory: the queue came back only in the run where he pressed the button.
 */
export async function restoreQueueSession(cfg: FirestoreConfig, deps: RestoreDeps = {}): Promise<{ uid: string } | null> {
  const authFor = deps.authFor ?? ((c: FirestoreConfig) => getAuth(appFor(c)));
  const clientFor = deps.clientFor ?? ((c: FirestoreConfig) => createFirestoreClient(c));
  const a = authFor(cfg);
  auth = a;
  const user = await (deps.waitForUser ? deps.waitForUser(a) : firstUser(a));
  if (!user) { idToken = null; setQueueSession(null); return null; }
  const token = await user.getIdToken();
  const client = clientFor(cfg);
  client.useToken(token, user.uid);
  idToken = token;
  setQueueSession(client);
  onIdTokenChanged(a, async (u) => {
    if (!u) { idToken = null; setQueueSession(null); return; }
    idToken = await u.getIdToken();
    client.useToken(idToken, u.uid);
    setQueueSession(client);
  });
  return { uid: user.uid };
}

/**
 * The queue's sign-in from an **id_token**: what Sign in with Google returns on the phone, and what the Windows consent
 * returns. Firebase accepts it directly, so there is no access-token exchange and no second screen.
 */
export async function signInQueueWithGoogleIdToken(cfg: FirestoreConfig, token: string): Promise<{ ok: true; uid: string }> {
  auth = getAuth(appFor(cfg));
  const cred = await signInWithCredential(auth, GoogleAuthProvider.credential(token));
  const client = createFirestoreClient(cfg);
  idToken = await cred.user.getIdToken();
  client.useToken(idToken, cred.user.uid);
  setQueueSession(client);
  onIdTokenChanged(auth, async (u) => {
    if (!u) { idToken = null; setQueueSession(null); return; }
    idToken = await u.getIdToken();
    client.useToken(idToken, u.uid);
    setQueueSession(client);
  });
  return { ok: true, uid: cred.user.uid };
}

/** Signing out turns the queue off; the app keeps working locally, exactly as it did before signing in. */
export async function signOutQueue(): Promise<void> {
  if (auth) await signOut(auth).catch(() => undefined);
  idToken = null;
  setQueueSession(null);
}
