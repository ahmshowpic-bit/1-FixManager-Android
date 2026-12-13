import { syncApi, type SyncRunResult } from '@/api/sync';

/**
 * The one moment the phone talks to the computer: when the app opens. He chose that, so there is no button and no run
 * after a save. The outcome is kept for this session only, so the Settings card can tell him what the last exchange did.
 */
let ran = false;
let last: SyncRunResult | null = null;
let lastError: string | null = null;
let inFlight: Promise<SyncRunResult | null> | null = null;

export const lastSyncResult = (): SyncRunResult | null => last;
/** Why the exchange at launch failed, in his words, or null. A silent failure is not acceptable: the card says it. */
export const lastSyncError = (): string | null => lastError;

/** Runs once per launch; later calls return the same promise. Never throws: a failed exchange must not break startup. */
export function runSyncOnOpen(): Promise<SyncRunResult | null> {
  if (inFlight) return inFlight;
  if (ran) return Promise.resolve(last);
  ran = true;
  inFlight = syncApi
    .run()
    .then((r) => { last = r; lastError = null; return r; })
    .catch((e: unknown) => { lastError = e instanceof Error ? e.message : 'تعذّرت المزامنة مع الكومبيوتر'; return null; })
    .finally(() => { inFlight = null; });
  return inFlight;
}
