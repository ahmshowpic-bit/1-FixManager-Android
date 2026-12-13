import { registerPlugin } from '@capacitor/core';
import type { PacketStore } from '../../../backend/src/core/sync/transport';

/**
 * Two small files in the app's own Drive folder: one packet per device and one ack per device. They are not backups and
 * never appear in his backup list, so he cannot restore one by mistake.
 */
export interface DriveSyncPlugin {
  syncPut(data: { name: string; body: string }): Promise<{ name: string }>;
  syncGet(data: { name: string }): Promise<{ name: string; present: boolean; body: string }>;
}

// the same native plugin that talks to Drive for the backups: it already holds the token, JS never sees it
const native = registerPlugin<DriveSyncPlugin>('DriveBackup');
/** Test hook only: browser proofs may install a stand-in before the app loads. Never set in the shipped app. */
const impl = (): DriveSyncPlugin =>
  (typeof window !== 'undefined' && (window as unknown as { __FM_DRIVE_SYNC__?: DriveSyncPlugin }).__FM_DRIVE_SYNC__) || native;

/** The packet store the sync engine writes through, backed by the two sync files on Drive. */
export const drivePacketStore = (): PacketStore => ({
  async put(name, body) { await impl().syncPut({ name, body }); },
  async get(name) { const r = await impl().syncGet({ name }); return r.present ? r.body : null; },
});
