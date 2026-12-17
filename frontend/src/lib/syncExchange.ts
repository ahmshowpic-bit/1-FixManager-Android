import type { ADb } from '../../../backend/src/core/database/adb';
import { syncOnce, type SyncSummary } from '../../../backend/src/core/sync/transport';
import { createFirestoreClient } from '../../../backend/src/core/sync/firestoreClient';
import { dedupeLedger } from '../../../backend/src/core/sync/compare';
import { writeSyncDiagnostic } from './syncDiagnostic';
import { firestoreExchange } from '../../../backend/src/core/sync/firestore';
import { drivePacketStore } from './driveSync';

/** The two devices by the same names the backup files use. */
export const SYNC_PLATFORMS = ['android', 'pc'] as const;
export type SyncPlatform = (typeof SYNC_PLATFORMS)[number];
export const otherPlatform = (mine: SyncPlatform): SyncPlatform => (mine === 'android' ? 'pc' : 'android');

/**
 * One exchange with the other device: apply what it left for us, ack it, leave our own packet for it. Nothing here
 * touches his data directly; everything goes through the merge, so the popup and the ledger rules hold.
 */
export async function exchangeOnce(db: ADb, mine: SyncPlatform): Promise<SyncSummary> {
  return syncOnce(db, { device: mine, peer: otherPlatform(mine), store: drivePacketStore() });
}

/** A signed-in queue session, when the app already has one (the sign-in screen sets it). */
let session: ReturnType<typeof createFirestoreClient> | null = null;

/** The sign-in screen hands the signed-in client here; the exchange then uses it without asking again. */
export function setQueueSession(client: ReturnType<typeof createFirestoreClient> | null): void {
  session = client;
}

/**
 * The signed-in client to use for the queue, or null when this build has no config and no session. One client is shared by
 * the exchange and by the watch, so the app signs in once.
 */
export async function ensureQueueClient(): Promise<ReturnType<typeof createFirestoreClient> | null> {
  if (session) return session;
  // no session means no queue: a config can no longer sign the app in by itself, and no password exists in a build
  return session;
}

export const hasQueueSession = (): boolean => session !== null;

/**
 * The same exchange over the queue, when the build carries a Firebase config and there is a session. The Drive path above
 * stays exactly as it is. There is no second choice in a config file: if the config is here and there is a session, the
 * queue is used; if either is missing, this returns null and the caller falls back to Drive.
 */
export async function exchangeOverQueue(db: ADb, mine: SyncPlatform): Promise<{ sent: number; received: number; questions: number; failed: number } | null> {
  const client = await ensureQueueClient();
  if (!client) return null;
  const summary = await firestoreExchange(db, client, mine);
  // Silent, local, and only exact copies: the same money row written more than once on this device is one row. It runs after
  // every exchange, so the mess cannot rebuild itself, and it never leaves the device (see dedupeLedger: the deletes happen
  // with the journal paused, so no tombstone travels and nothing of his can be deleted on the computer).
  // A failure here must not be swallowed: a cleanup that could not delete would otherwise report money fixed that is not.
  let cleaned: Awaited<ReturnType<typeof dedupeLedger>> | null = null;
  try { cleaned = await dedupeLedger(db, true); } catch (e) { console.warn('dedupe failed', (e as Error).message); }
  if (cleaned && cleaned.rowsBefore > cleaned.rowsAfter) {
    await db.run(`INSERT INTO settings (key, value) VALUES ('last_dedupe', ?)
                  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      JSON.stringify({ removed: cleaned.rowsBefore - cleaned.rowsAfter, at: new Date().toISOString(), groups: cleaned.groups.length }));
  }
  // the diagnostic file, written by the app itself after every exchange: the only way to see two devices' tables side by side
  // without him pressing anything. It never breaks the exchange (the writer swallows its own failures).
  try {
    const { pendingCount } = await import('../../../backend/src/core/database/changeLog');
    await writeSyncDiagnostic({ db, device: mine, money: null, sent: summary.sent, received: summary.received, pending: await pendingCount(db) });
  } catch { /* diagnostics are never allowed to stop sync */ }
  return { sent: summary.sent, received: summary.received, questions: summary.applied?.conflicts.length ?? 0, failed: summary.failed.length };
}
