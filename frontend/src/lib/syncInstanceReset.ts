/**
 * A restore replaces the whole database, so the journal id must change with it. The restore paths run while the database
 * is closed, so they leave a flag here; the bridge rotates the id on the next start, before any exchange.
 * Kept in the web layer's storage on purpose: it must survive the reload, and it must not live in the database that was
 * just replaced.
 */
const KEY = 'fm.sync.instanceReset';

export function markSyncInstanceReset(): void {
  try { globalThis.localStorage?.setItem(KEY, '1'); } catch { /* storage unavailable: the next start simply keeps the old id */ }
}

/** True once per restore: reads and clears. */
export function consumeSyncInstanceReset(): boolean {
  try {
    const on = globalThis.localStorage?.getItem(KEY) === '1';
    if (on) globalThis.localStorage?.removeItem(KEY);
    return on;
  } catch { return false; }
}
