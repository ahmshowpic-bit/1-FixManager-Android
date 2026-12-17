import type { ADb } from '../../../backend/src/core/database/adb';
import type { FirestoreClient } from '../../../backend/src/core/sync/firestoreClient';
import { loadFirestoreConfig } from '../../../backend/src/core/sync/firestoreConfig';
import { withDeviceClient } from '../../../backend/src/core/sync/deviceAuth';
import { firestoreExchange, type FirestoreRunSummary } from '../../../backend/src/core/sync/firestore';
import { linkShop, linkedShopId, localBootstrap, submitPairingRequest } from '../../../backend/src/core/sync/protocol';
import { writeSyncDiagnostic } from './syncDiagnostic';

/** The two devices by the same names the backup files use. */
export const SYNC_PLATFORMS = ['android', 'pc'] as const;
export type SyncPlatform = (typeof SYNC_PLATFORMS)[number];
export const otherPlatform = (mine: SyncPlatform): SyncPlatform => (mine === 'android' ? 'pc' : 'android');

/**
 * Protocol 2 on the phone. Sync is Firestore or nothing: Google Drive is backup only and there is no
 * Drive packet fallback any more (the packet library in core/sync/transport.ts is unreachable from
 * production; nothing here imports it).
 *
 * Two identities, kept apart:
 *  - the shop account (Google sign-in): it only names the shop. Its uid is stored locally at link time
 *    (`sync_shop_id`) so the exchange can find the shop after a restart.
 *  - this installation's own device identity (anonymous, core/sync/deviceAuth.ts): the computer
 *    authorises exactly this uid with a pairing code, and the Firestore rules reject every other writer.
 * The data plane always speaks as the device identity, never as the shop account.
 */
let session: FirestoreClient | null = null;

/** The sign-in screen hands the signed-in shop client here; only its uid (the shop id) is taken from it. */
export function setQueueSession(client: FirestoreClient | null): void {
  session = client;
}

export const hasQueueSession = (): boolean => session !== null;

/** The shop id from the live Google session, or null when nobody is signed in right now. */
export function queueShopId(): string | null {
  if (!session) return null;
  try { return session.shopId() || session.uid() || null; } catch { return session.uid() || null; }
}

/** The signed-in shop client, or null. Kept for the proofs; the exchange itself uses the device identity. */
export async function ensureQueueClient(): Promise<FirestoreClient | null> {
  return session;
}

/**
 * Store the shop id the moment a Google session exists, so pairing and the exchange survive restarts.
 * Returns the shop id this phone is linked to (live session first, then the stored one), or null.
 */
export async function ensureLinked(db: ADb): Promise<string | null> {
  const live = queueShopId();
  if (live) {
    if ((await linkedShopId(db).catch(() => null)) !== live) await linkShop(db, live).catch(() => undefined);
    return live;
  }
  return await linkedShopId(db).catch(() => null);
}

export interface QueueExchangeResult {
  sent: number; received: number; questions: number; failed: number;
  state: FirestoreRunSummary['state']; detail: string | null;
}

/**
 * One exchange tick as this phone's device identity: pairing approval, bootstrap download/verify, then
 * publish/apply/ack. Returns null only when there is nothing to talk to (no Firebase config in this
 * build, or no shop linked yet) — the caller says that in his words instead of falling back to Drive.
 * An unpaired phone publishes nothing, not even its seed rows: its tick only checks whether the
 * computer already authorised this identity and staged a snapshot before a confirmed replace reset
 * the local state (adoptAuthorisedBootstrap), and otherwise stays silent.
 */
export async function exchangeOverQueue(db: ADb, _mine: SyncPlatform = 'android'): Promise<QueueExchangeResult | null> {
  const cfg = loadFirestoreConfig();
  if (!cfg) return null;
  // Explicit disconnect («فصل الحساب») stops sync until the owner reconnects. The stored
  // shop id alone must never drive the exchange: it did, and a signed-out phone kept
  // downloading the bootstrap as its device identity while the card said disconnected.
  if (!hasQueueSession()) return null;
  const shopId = await ensureLinked(db);
  if (!shopId) return null;
  const local = await localBootstrap(db).catch(() => null);
  if (!local) {
    return { sent: 0, received: 0, questions: 0, failed: 0, state: 'unpaired', detail: null };
  }
  const summary = await withDeviceClient(db, cfg, shopId, (client, identity) =>
    firestoreExchange(db, { role: 'android', client, deviceUid: identity.uid }));
  // the diagnostic file, written by the app itself after every exchange: the only way to see two devices' tables side by side
  // without him pressing anything. It never breaks the exchange (the writer swallows its own failures).
  try {
    const { pendingCount } = await import('../../../backend/src/core/database/changeLog');
    await writeSyncDiagnostic({ db, device: 'android', money: null, sent: summary.sent, received: summary.received, pending: await pendingCount(db) });
  } catch { /* diagnostics are never allowed to stop sync */ }
  return {
    sent: summary.sent, received: summary.received,
    questions: summary.applied?.conflicts.length ?? 0, failed: summary.failed.length,
    state: summary.state, detail: summary.detail,
  };
}

/**
 * The phone presents the code from the computer's screen. Approval is the computer's write, never the
 * phone's; from this moment the phone is read-only (bootstrapGuardAsync) until the snapshot verifies.
 */
export async function submitPairing(db: ADb, code: string): Promise<void> {
  const cfg = loadFirestoreConfig();
  if (!cfg) throw new Error('النسخة دي مش متظبطة للمزامنة: مفيش إعدادات Firebase جوه التطبيق.');
  if (!hasQueueSession()) throw new Error('اربط حساب Google الأول، وبعدها اكتب الكود اللي ظاهر على الكومبيوتر.');
  const shopId = await ensureLinked(db);
  if (!shopId) throw new Error('اربط حساب Google الأول، وبعدها اكتب الكود اللي ظاهر على الكومبيوتر.');
  await withDeviceClient(db, cfg, shopId, (client, identity) =>
    submitPairingRequest(db, client, identity.uid, code));
}
