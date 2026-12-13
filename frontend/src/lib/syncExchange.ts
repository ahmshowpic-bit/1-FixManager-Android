import type { ADb } from '../../../backend/src/core/database/adb';
import { syncOnce, type SyncSummary } from '../../../backend/src/core/sync/transport';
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
