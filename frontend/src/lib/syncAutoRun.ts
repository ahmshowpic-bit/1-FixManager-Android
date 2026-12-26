import { syncApi, type SyncRunResult } from '@/api/sync';
import { customerError } from '@/lib/customerMessage';
import { loadFirestoreConfig } from '../../../backend/src/core/sync/firestoreConfig';
import { clearSessionNeedsReauth, restoreQueueSession } from './firebaseAuth';
import { recordSyncDiag } from '../../../backend/src/core/sync/diagnostics';
import { syncBackgroundStart, syncBackgroundStop } from './syncBackground';
import { syncNotificationFor } from './syncActivity';
import { featureEntitledNow } from '@/modules/license/lib/entitlement';

/**
 * The one moment the phone talks to the computer: when the app opens. He chose that, so there is no button and no run
 * after a save. The outcome is kept for this session only, so the Settings card can tell him what the last exchange did.
 */
let ran = false;
let last: SyncRunResult | null = null;
let lastError: string | null = null;
let lastErrorAt: string | null = null;
let inFlight: Promise<SyncRunResult | null> | null = null;

export const lastSyncResult = (): SyncRunResult | null => last;
/** Why the exchange at launch failed, in his words, or null. A silent failure is not acceptable: the card says it. */
export const lastSyncError = (): string | null => lastError;
/** A later successful exchange clears the stale launch error from the card. */
export function noteSyncSuccess(): void { lastError = null; lastErrorAt = null; }
/**
 * A successful link answers the launch error and nothing else did.
 *
 * The launch exchange on a phone that was not linked yet fails with «لا يوجد حساب Google مرتبط بهذا الهاتف». That
 * sentence stayed on the card beside a live «تم ربط حساب Google» toast, because only a successful exchange clears
 * it and the launch run happens once. Clearing it here, and allowing one more run, is what lets the card report the
 * real outcome of the link — the pairing state — instead of the reason it failed before the link existed.
 */
export function noteSyncLinked(): void {
  lastError = null; lastErrorAt = null;
  ran = false;                 // the next runSyncOnOpen() performs a real exchange with the session he just made
}
export const lastSyncErrorAt = (): string | null => lastErrorAt;
/** True only while an exchange attempt is genuinely in flight: the one thing that may make the card say it is trying. */
export const syncInFlight = (): boolean => inFlight !== null;
let lastAttemptAt: string | null = null;
export const lastSyncAttemptAt = (): string | null => lastAttemptAt;

/** Runs once per launch; later calls return the same promise. Never throws: a failed exchange must not break startup. */
export function runSyncOnOpen(): Promise<SyncRunResult | null> {
  if (inFlight) return inFlight;
  if (ran) return Promise.resolve(last);
  ran = true;
  inFlight = (async (): Promise<SyncRunResult | null> => {
    if (!(await featureEntitledNow('sync', true))) return null; // locked: no session restore, no watch, no run
    // the session comes back before anything asks for it: no tap from him after a restart
    const cfg = loadFirestoreConfig();
    if (cfg) await restoreQueueSession(cfg).catch(() => null);
    watchWithTheApp();
    return null;
  })().then(async (early) => {
    if (early === null && !(await featureEntitledNow('sync', true))) return null;
    lastAttemptAt = new Date().toISOString();
    const startedAt = performance.now();
    const elapsedMs = (): number => Math.round(performance.now() - startedAt);
    return syncApi.run()
    .then((r) => {
      recordSyncDiag({ gate: 'exchange', outcome: r && (r.failed ?? 0) > 0 ? 'failed' : 'ok', sent: r?.sent, received: r?.received, ms: elapsedMs(), bootstrap: r?.state, detail: r?.detail });
      last = r; lastError = r && (r.failed ?? 0) > 0 ? 'تعذّرت المزامنة مع الكمبيوتر.' : null; lastErrorAt = lastError ? new Date().toISOString() : null; if (r && (r.failed ?? 0) === 0) clearSessionNeedsReauth(); return r; }) // successful exchange proof // lastAt is never an attempt: card reads persisted lastExchangeAt
      .catch((e: unknown) => {
        recordSyncDiag({ gate: 'exchange', outcome: 'blocked', error: String((e as Error)?.message ?? e), ms: elapsedMs() });
        lastError = customerError(e, 'تعذّرت المزامنة مع الكمبيوتر.'); lastErrorAt = new Date().toISOString(); return null;
      })
      .finally(() => { inFlight = null; void hideSyncNotification(); });
  });
  return inFlight;
}

let watching = false;
// Starts true so a notification left by an older build is dismissed on first check.
let notificationShown = true;
let notificationKey = '';

async function hideSyncNotification(): Promise<void> {
  if (!notificationShown) return;
  notificationShown = false;
  notificationKey = '';
  await syncBackgroundStop();
}

/**
 * Sync continues in the background (owner direction), but its notification is
 * shown only while the app is backgrounded AND an exchange is actually
 * running. Foreground, waiting for an offline computer, and finished sync
 * all dismiss it at once; the computer is offline most of the time, so no
 * persistent waiting notification ever sits in the shade.
 */
export function watchWithTheApp(): void {
  if (watching || typeof document === 'undefined') return;
  watching = true;
  const sync = (on: boolean): void => { void syncApi.watch(on).catch(() => undefined); };
  document.addEventListener('visibilitychange', () => {
    sync(document.visibilityState !== 'hidden');
    if (document.visibilityState !== 'hidden') void hideSyncNotification();
    else void updateBackgroundService();
  });
  sync(document.visibilityState !== 'hidden');
  void updateBackgroundService();
  setInterval(() => { void updateBackgroundService(); }, 2000);
}

async function updateBackgroundService(): Promise<void> {
  if (document.visibilityState !== 'hidden') { await hideSyncNotification(); return; }
  if (!(await featureEntitledNow('sync', true))) { await hideSyncNotification(); return; }
  try {
    const status = await syncApi.status();
    if (lastErrorAt && status.bootstrap?.lastExchangeAt && status.bootstrap.lastExchangeAt > lastErrorAt) noteSyncSuccess();
    // One decision, made where it can be proved: null means there is nothing to show, and the service is released.
    const wanted = syncNotificationFor(status, document.visibilityState);
    if (!wanted) {
      await hideSyncNotification();
      return;
    }
    const { title, text, progress: pct } = wanted;
    const key = `${title}|${pct}|${text}`;
    if (notificationShown && key === notificationKey) return;
    notificationShown = true;
    notificationKey = key;
    await syncBackgroundStart(pct, text, title);
  } catch { /* the next poll retries; never break the app for the notification */ }
}
