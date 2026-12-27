import type { ADb } from '../../../backend/src/core/database/adb';
import type { FirestoreClient, HeadlineFigures } from '../../../backend/src/core/sync/firestoreClient';
import { loadFirestoreConfig } from '../../../backend/src/core/sync/firestoreConfig';
import { withDeviceClient } from '../../../backend/src/core/sync/deviceAuth';
import { firestoreExchange, type FirestoreRunSummary } from '../../../backend/src/core/sync/firestore';
import { refreshPeerPresence } from '../../../backend/src/core/sync/presence';
import { linkShop, linkedShopId, localBootstrap, requestBootstrapRetry, submitPairingRequest, withSyncOperationLock } from '../../../backend/src/core/sync/protocol';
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
/** Only the owner's explicit «فصل الحساب» stops sync. A Google session that merely
 *  expired minutes after re-link must not strand an authorised transfer: the device
 *  identity (not the Google session) is the data-plane credential, and the stored
 *  shop id only names the shop. Persisted so explicit disconnect survives restart. */
const DISCONNECTED_KEY = 'fixmanager-sync-explicit-disconnect';
let explicitDisconnect = (() => { try { return globalThis.localStorage?.getItem(DISCONNECTED_KEY) === '1'; } catch { return false; } })();
export const isExplicitlyDisconnected = (): boolean => explicitDisconnect;
export function markExplicitDisconnect(): void {
  explicitDisconnect = true;
  try { globalThis.localStorage?.setItem(DISCONNECTED_KEY, '1'); } catch { /* in-memory flag still applies */ }
}

/** The sign-in screen hands the signed-in shop client here; only its uid (the shop id) is taken from it. */
export function setQueueSession(client: FirestoreClient | null): void {
  session = client;
  if (client) {
    explicitDisconnect = false;
    try { globalThis.localStorage?.removeItem(DISCONNECTED_KEY); } catch { /* ignore */ }
  }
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
  const stored = await linkedShopId(db).catch(() => null);
  if (stored) return stored;
  const local = await localBootstrap(db).catch(() => null);
  if (local?.shop_id) { await linkShop(db, local.shop_id).catch(() => undefined); return local.shop_id; }
  return null;
}

export interface QueueExchangeResult {
  sent: number; received: number; acknowledged: number; questions: number; failed: number;
  /** contained step failures (raw, local log/diagnostic only — never rendered) */
  errors: string[];
  state: FirestoreRunSummary['state']; detail: string | null;
}

export async function refreshPeerPresenceOverQueue(db: ADb, mine: SyncPlatform, peerInstance: string | null, nowMs = Date.now()): Promise<void> {
  const cfg = loadFirestoreConfig();
  if (!cfg || isExplicitlyDisconnected()) return;
  const shopId = await ensureLinked(db);
  if (!shopId) return;
  await withDeviceClient(db, cfg, shopId, (client) => refreshPeerPresence(db, client, mine, peerInstance, nowMs));
}

/**
 * One exchange tick as this phone's device identity: pairing approval, bootstrap download/verify, then
 * publish/apply/ack. Returns null only when there is nothing to talk to (no Firebase config in this
 * build, or no shop linked yet) — the caller says that in his words instead of falling back to Drive.
 * An unpaired phone publishes nothing, not even its seed rows: its tick only checks whether the
 * computer already authorised this identity and staged a snapshot before a confirmed replace reset
 * the local state (adoptAuthorisedBootstrap), and otherwise stays silent.
 */
let listenerLive = false;
export function setSyncListenerLive(v: boolean): void { listenerLive = v; }
let exchangeInFlight: Promise<QueueExchangeResult | null> | null = null;
let exchangeQueued: Promise<QueueExchangeResult | null> | null = null;
/** Single-flight coalescing scheduler for every caller (instant nudge, REST
 *  feed, supervisor, card run): one exchange in flight, at most one shared
 *  rerun queued for callers who arrive during it — never stacked ticks. */
export function exchangeOverQueue(db: ADb, mine: SyncPlatform = 'android', headlineFigures?: () => Promise<HeadlineFigures>): Promise<QueueExchangeResult | null> {
  if (!exchangeInFlight) {
    exchangeInFlight = exchangeOverQueueOnce(db, mine, headlineFigures).finally(() => { exchangeInFlight = null; });
    return exchangeInFlight;
  }
  exchangeQueued ??= exchangeInFlight.catch(() => null).then(() => {
    exchangeQueued = null;
    return exchangeOverQueue(db, mine, headlineFigures);
  });
  return exchangeQueued;
}
async function exchangeOverQueueOnce(db: ADb, _mine: SyncPlatform = 'android', headlineFigures?: () => Promise<HeadlineFigures>): Promise<QueueExchangeResult | null> {
  const cfg = loadFirestoreConfig();
  if (!cfg) return null;
  // Explicit disconnect («فصل الحساب») stops sync until the owner reconnects. The stored
  // shop id alone must never drive the exchange: it did, and a signed-out phone kept
  // downloading the bootstrap as its device identity while the card said disconnected.
  if (isExplicitlyDisconnected()) return null;
  const shopId = await ensureLinked(db);
  if (!shopId) return null;
  const local = await localBootstrap(db).catch(() => null);
  // No live Google session: an already-authorised transfer/verified sync continues
  // as the device identity (staged-batch apply is local and PC-version independent);
  // pairing a new phone still requires the Google link (submitPairing below).
  if (!hasQueueSession() && !(local && local.generation > 0
    && ['bootstrapping', 'verifying', 'verify-failed', 'verified'].includes(local.state))) return null;
  if (!local) {
    return { sent: 0, received: 0, acknowledged: 0, questions: 0, failed: 0, errors: [], state: 'unpaired', detail: null };
  }
  const summary = await withDeviceClient(db, cfg, shopId, (client, identity) =>
    firestoreExchange(db, { role: 'android', client, deviceUid: identity.uid, listenerLive, headlineFigures }));
  // the diagnostic file, written by the app itself after every exchange: the only way to see two devices' tables side by side
  // without him pressing anything. It never breaks the exchange (the writer swallows its own failures).
  // Persist the failure detail locally (settings + diagnostic file) so it
  // survives the next successful tick; raw detail never reaches the card.
  if (summary.failed.length || summary.errors.length) {
    const detail = [...summary.failed.map((f) => `publish ${f.tbl}#${f.rowId}: ${f.why}`), ...summary.errors].join(' | ');
    await db.run(`INSERT INTO settings (key, value) VALUES ('sync_last_exchange_error', ?)
                  ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      `${new Date().toISOString()} ${detail}`.slice(0, 2000)).catch(() => undefined);
  }
  try {
    const { pendingCount } = await import('../../../backend/src/core/database/changeLog');
    await writeSyncDiagnostic({ db, device: 'android', money: null, sent: summary.sent, received: summary.received, pending: await pendingCount(db),
      errors: [...summary.failed.map((f) => `publish ${f.tbl}#${f.rowId}: ${f.why}`), ...summary.errors] });
  } catch { /* diagnostics are never allowed to stop sync */ }
  return {
    sent: summary.sent, received: summary.received, acknowledged: summary.acknowledged,
    questions: summary.applied?.conflicts.length ?? 0,
    failed: summary.failed.length + summary.errors.length,
    errors: [...summary.failed.map((f) => `publish ${f.tbl}#${f.rowId}: ${f.why}`), ...summary.errors],
    state: summary.state, detail: summary.detail,
  };
}

/**
 * The phone presents the code from the computer's screen. Approval is the computer's write, never the
 * phone's; from this moment the phone is read-only (bootstrapGuardAsync) until the snapshot verifies.
 */
export async function submitPairing(db: ADb, code: string): Promise<void> {
  const cfg = loadFirestoreConfig();
  if (!cfg) throw new Error('المزامنة غير مهيأة في هذه النسخة من التطبيق.');
  if (!hasQueueSession()) throw new Error('اربط حساب Google أولًا، ثم أدخل الكود الظاهر على الكمبيوتر.');
  const shopId = await ensureLinked(db);
  if (!shopId) throw new Error('اربط حساب Google أولًا، ثم أدخل الكود الظاهر على الكمبيوتر.');
  await withDeviceClient(db, cfg, shopId, (client, identity) =>
    submitPairingRequest(db, client, identity.uid, code));
}

/** Manual retry = cancel everything completed/partial and request a fresh snapshot. */
export async function retryBootstrapOverQueue(db: ADb): Promise<boolean> {
  const cfg = loadFirestoreConfig();
  if (!cfg || isExplicitlyDisconnected()) return false;
  const shopId = await ensureLinked(db);
  if (!shopId) return false;
  return withDeviceClient(db, cfg, shopId, (client, identity) =>
    withSyncOperationLock(() => requestBootstrapRetry(db, client, identity.uid)));
}
