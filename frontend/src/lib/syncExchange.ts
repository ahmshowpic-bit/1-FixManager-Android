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

/**
 * The same exchange over the queue, when the build carries a Firebase config with the shop account. The Drive path above
 * stays exactly as it is: the switch is an injected config, not a flag, so one build can be tested both ways.
 */
export async function exchangeOverQueue(db: ADb, mine: SyncPlatform): Promise<{ sent: number; received: number; questions: number } | null> {
  const cfg = loadFirestoreConfig();
  if (!cfg?.email || !cfg.password) return null;
  const client = createFirestoreClient(cfg);
  await client.signIn(cfg.email, cfg.password);
  const summary = await firestoreExchange(db, client, mine);
  return { sent: summary.sent, received: summary.received, questions: summary.applied?.conflicts.length ?? 0 };
}
