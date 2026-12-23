import { phaseLabel } from '../../../shared/backupProgress';
import { createBackupKeepAlive, type KeepAlivePort } from '../../../shared/backupKeepAlive';
import { getBackupRun, subscribeBackupRun } from './backupRun';
import { DriveBackup } from './driveBackup';

/**
 * The Android side of shared/backupKeepAlive.ts: the foreground service this app already ships
 * (DriveKeepAliveService, dataSync, with its own low-importance notification), now held for every copy.
 */
const nativePort: KeepAlivePort = {
  start: async () => { await DriveBackup.keepAlive?.(); },
  stop: async () => { await DriveBackup.releaseKeepAlive?.(); },
  stage: async (stage, percent) => { await DriveBackup.backupProgress?.({ title: 'جارٍ إنشاء النسخة الاحتياطية', text: phaseLabel(stage), percent }); },
};

export const backupKeepAlive = createBackupKeepAlive(nativePort);

/**
 * One subscription for the whole app: whichever copy is running (the card's or the Drive job's), the service's
 * notification follows its stage. Wired here rather than in a component so a background copy keeps updating while
 * no screen is mounted.
 */
subscribeBackupRun(() => {
  const run = getBackupRun();
  if (run.phase === 'idle' || run.phase === 'done') return;
  void backupKeepAlive.observe(run.phase, run.percent);
});
