import type { ADb } from '../../../backend/src/core/database/adb';
import { syncOnce, type SyncSummary } from '../../../backend/src/core/sync/transport';
import { loadFirestoreConfig } from '../../../backend/src/core/sync/firestoreConfig';
import { createFirestoreClient } from '../../../backend/src/core/sync/firestoreClient';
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

export const hasQueueSession = (): boolean => session !== null;

/**
 * The same exchange over the queue, when the build carries a Firebase config and there is a session. The Drive path above
 * stays exactly as it is. There is no second choice in a config file: if the config is here and there is a session, the
 * queue is used; if either is missing, this returns null and the caller falls back to Drive.
 */
export async function exchangeOverQueue(db: ADb, mine: SyncPlatform): Promise<{ sent: number; received: number; questions: number } | null> {
  const cfg = loadFirestoreConfig();
  if (!cfg) return null;
  // a session from the sign-in screen wins; a build whose config carries the shop account signs in with it
  let client = session;
  if (!client) {
    if (!cfg.email || !cfg.password) return null;
    client = createFirestoreClient(cfg);
    await client.signIn(cfg.email, cfg.password);
  }
  const summary = await firestoreExchange(db, client, mine);
  return { sent: summary.sent, received: summary.received, questions: summary.applied?.conflicts.length ?? 0 };
}
