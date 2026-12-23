import type { BackupPhase } from './backupProgress';

/**
 * The foreground service that keeps a copy alive, held for EVERY copy and not only the Drive one.
 *
 * Why: the pack (export, gzip, seal, verify) is WebView JavaScript. Once no activity is visible, Android may kill the
 * process at any point unless a foreground service is up; a Drive upload already had one, but the card's own
 * «إنشاء نسخة» held nothing, so leaving the app mid-copy lost the copy. The service also carries the stage in its
 * notification, which is the only thing he can see while the app is in the background.
 *
 * Ref-counted on purpose: the card's copy and a Drive job can overlap, and whichever ends first must not stop the
 * service out from under the other.
 *
 * Platform-free (a port is injected), so tests-android/backup-keepalive-proof.ts proves the counting without a phone.
 */
export interface KeepAlivePort {
  start(): Promise<unknown>;
  stop(): Promise<unknown>;
  /** The stage, as the system notification shows it. */
  stage(stage: BackupPhase, percent: number): Promise<unknown>;
}

export interface BackupKeepAlive {
  begin(): Promise<void>;
  end(): Promise<void>;
  held(): number;
  /** The running copy's stage: at most one notification update per stage change or 5 points. */
  observe(stage: BackupPhase, percent: number): Promise<void>;
}

export function createBackupKeepAlive(port: KeepAlivePort): BackupKeepAlive {
  let held = 0;
  let sent: { stage: BackupPhase | null; percent: number } = { stage: null, percent: -100 };
  return {
    async begin(): Promise<void> {
      held += 1;
      if (held === 1) {
        // A service that will not start is not a reason to refuse a copy: the copy runs, it just is not protected.
        try { await port.start(); } catch { /* ignore */ }
      }
    },
    async end(): Promise<void> {
      // Only the hold that takes the count to zero stops the service: a stray end() must not stop one this module is
      // not holding (another part of the app may be relying on it).
      if (held === 0) return;
      held -= 1;
      if (held === 0) {
        sent = { stage: null, percent: -100 };
        try { await port.stop(); } catch { /* ignore */ }
      }
    },
    held: () => held,
    async observe(stage: BackupPhase, percent: number): Promise<void> {
      if (held === 0) return;
      if (stage === sent.stage && Math.abs(percent - sent.percent) < 5) return;
      sent = { stage, percent };
      try { await port.stage(stage, percent); } catch { /* a notification must never fail a copy */ }
    },
  };
}
