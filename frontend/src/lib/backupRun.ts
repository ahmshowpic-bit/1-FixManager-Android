import { useSyncExternalStore } from 'react';
import { overallPercent, type BackupPhase } from '../../../shared/backupProgress';

/**
 * The one copy in progress, as the settings card shows it.
 *
 * The phone builds a copy inside the in-process bridge (no server to poll, no job id), so the stages report to
 * this tiny store and the card subscribes to it. One number, one label, from the press to the saved file:
 * packing/compressing used to be completely silent, which is what he saw as a stuck button on 1.0.124.
 */
export type BackupRunState =
  | { phase: 'idle'; percent: 0; updatedAt: 0; startedAt: 0 }
  | { phase: BackupPhase; percent: number; updatedAt: number; startedAt: number }
  | { phase: 'done'; percent: 100; updatedAt: number; startedAt: number };

const IDLE: BackupRunState = { phase: 'idle', percent: 0, updatedAt: 0, startedAt: 0 };

let state: BackupRunState = IDLE;
const subs = new Set<() => void>();
const set = (s: BackupRunState): void => { state = s; subs.forEach((f) => f()); };

export const getBackupRun = (): BackupRunState => state;
export const subscribeBackupRun = (f: () => void): (() => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useBackupRun = (): BackupRunState => useSyncExternalStore(subscribeBackupRun, getBackupRun, getBackupRun);
export const backupRunActive = (): boolean => state.phase !== 'idle' && state.phase !== 'done';

/** The press that starts a copy. */
export function beginBackupRun(now = Date.now()): void {
  set({ phase: 'export', percent: 0, updatedAt: now, startedAt: now });
}

/** A stage of the copy that is running. Late events can never walk the bar backwards. */
export function publishBackupProgress(phase: BackupPhase, fraction: number, now = Date.now()): void {
  const startedAt = backupRunActive() ? state.startedAt : now;
  const percent = Math.max(backupRunActive() ? state.percent : 0, overallPercent(phase, fraction));
  set({ phase, percent, updatedAt: now, startedAt });
}

/** The copy finished (the caller still has its own success/failure words for him). */
export function finishBackupRun(now = Date.now()): void {
  set({ phase: 'done', percent: 100, updatedAt: now, startedAt: backupRunActive() ? state.startedAt : now });
}

export function clearBackupRun(): void { set(IDLE); }

/**
 * Dev-only handle: the phone proof (scripts-android/backup-progress-ui.cjs) drives the bar without a device.
 * `import.meta.env.DEV` is false in every release bundle, so this never ships.
 */
const devEnv = (import.meta as unknown as { env?: { DEV?: boolean } }).env;
if (devEnv?.DEV && typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__fmBackupRun = {
    begin: beginBackupRun, publish: publishBackupProgress, finish: finishBackupRun, clear: clearBackupRun,
  };
}
