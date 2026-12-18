import { syncApi, type SyncRunResult } from '@/api/sync';
import { customerError } from '@/lib/customerMessage';
import { loadFirestoreConfig } from '../../../backend/src/core/sync/firestoreConfig';
import { restoreQueueSession } from './firebaseAuth';
import { syncBackgroundStart, syncBackgroundStop } from './syncBackground';

/**
 * The one moment the phone talks to the computer: when the app opens. He chose that, so there is no button and no run
 * after a save. The outcome is kept for this session only, so the Settings card can tell him what the last exchange did.
 */
let ran = false;
let last: SyncRunResult | null = null;
let lastError: string | null = null;
let lastAt: string | null = null;
let inFlight: Promise<SyncRunResult | null> | null = null;

export const lastSyncResult = (): SyncRunResult | null => last;
/** When that exchange finished, so the card can put a time on it. */
export const lastSyncAt = (): string | null => lastAt;
/** Why the exchange at launch failed, in his words, or null. A silent failure is not acceptable: the card says it. */
export const lastSyncError = (): string | null => lastError;

/** Runs once per launch; later calls return the same promise. Never throws: a failed exchange must not break startup. */
export function runSyncOnOpen(): Promise<SyncRunResult | null> {
  if (inFlight) return inFlight;
  if (ran) return Promise.resolve(last);
  ran = true;
  inFlight = (async (): Promise<SyncRunResult | null> => {
    // the session comes back before anything asks for it: no tap from him after a restart
    const cfg = loadFirestoreConfig();
    if (cfg) await restoreQueueSession(cfg).catch(() => null);
    watchWithTheApp();
    return null;
  })().then(() => syncApi
    .run()
    .then((r) => { last = r; lastError = null; lastAt = new Date().toISOString(); return r; })
    .catch((e: unknown) => { lastError = customerError(e, 'تعذّرت المزامنة مع الكمبيوتر.'); return null; })
    .finally(() => { inFlight = null; }));
  return inFlight;
}

let watching = false;
/**
 * Sync continues in the background (owner direction): backgrounding never stops the watch;
 * while a pairing/first transfer is in flight a foreground-service notification shows its
 * progress and keeps the process alive, and it is released the moment the transfer verifies
 * (or there is nothing in flight). Read-only until verified is unchanged.
 */
export function watchWithTheApp(): void {
  if (watching || typeof document === 'undefined') return;
  watching = true;
  const sync = (on: boolean): void => { void syncApi.watch(on).catch(() => undefined); };
  document.addEventListener('visibilitychange', () => { sync(true); void updateBackgroundService(); });
  sync(true);
  void updateBackgroundService();
  setInterval(() => { void updateBackgroundService(); }, 5000);
}

async function updateBackgroundService(): Promise<void> {
  try {
    const status = await syncApi.status();
    const boot = status.bootstrap;
    const inFlight = !!boot && ['pairing', 'bootstrapping', 'verifying'].includes(boot.state);
    if (!inFlight || !status.signedIn) { await syncBackgroundStop(); return; }
    const pct = boot.chunksTotal > 0 ? Math.round((boot.chunksDone / boot.chunksTotal) * 100) : -1;
    const text = pct >= 0
      ? `اكتمل ${pct}٪ من النقل الأول، ويستكمل في الخلفية. يمكنك متابعة عملك.`
      : 'يستكمل النقل في الخلفية، ويمكنك متابعة عملك.';
    await syncBackgroundStart(pct, text);
  } catch { /* the next poll retries; never break the app for the notification */ }
}
