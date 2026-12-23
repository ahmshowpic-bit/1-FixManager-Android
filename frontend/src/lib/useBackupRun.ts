import { useSyncExternalStore } from 'react';
import { getBackupRun, subscribeBackupRun, type BackupRunState } from './backupRun';

/**
 * The React view of lib/backupRun.ts.
 *
 * Kept out of that module on purpose: the Android backup router publishes to it, and the router is loaded by a Node
 * proof runner (tests-android/backup-router-proof.ts) where React and the '@/' alias do not exist.
 */
export const useBackupRun = (): BackupRunState => useSyncExternalStore(subscribeBackupRun, getBackupRun, getBackupRun);
