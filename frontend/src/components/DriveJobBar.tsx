import { CloudUpload, X } from 'lucide-react';
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { installAutoBackup } from '@/lib/autoBackup';
import { dismissDriveJob, resumeDriveBackup, useDriveJob } from '@/lib/driveJob';
import { useBackupRun } from '@/lib/useBackupRun';

/** Small non-blocking strip with the progress of a Drive backup (mounted once, in the app layout). */
export function DriveJobBar() {
  const job = useDriveJob();
  /** the local copy being built (export/pack/seal/save/verify): the same number the settings card shows */
  const run = useBackupRun();
  const building = run.phase !== 'idle' && run.phase !== 'done' ? run.percent : null;
  const qc = useQueryClient();
  useEffect(() => { installAutoBackup(() => { void qc.invalidateQueries({ queryKey: ['drive-backup'] }); }); }, []);   // daily-if-changed: timer + resume + background triggers
  useEffect(() => { void resumeDriveBackup(() => { void qc.invalidateQueries({ queryKey: ['drive-backup'] }); }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  // Drive is backup only: a computer backup is never pulled or applied automatically (protocol 2 sync is Firestore).
  if (job.phase === 'idle') return null;
  // Automatic background backup is silent; manual progress and errors surface.
  if ((job.phase === 'creating' || job.phase === 'uploading') && job.auto) return null;
  const busy = job.phase === 'creating' || job.phase === 'uploading';
  const pct = job.phase === 'uploading' ? job.percent : null;
  return (
    <div data-drive-job role="status" className={`fixed inset-x-3 top-[calc(env(safe-area-inset-top)+6px)] z-[60] mx-auto flex max-w-md items-center gap-2 rounded-xl px-3 py-2 text-xs font-bold shadow-lg ${job.phase === 'error' ? 'bg-danger text-white' : 'bg-foreground text-background'}`}>
      <CloudUpload size={16} aria-hidden className={busy ? 'animate-pulse' : ''} />
      <div className="min-w-0 flex-1">
        <div className="leading-5">{job.phase === 'creating' ? `جاري تجهيز النسخة…${building !== null ? ` ${building}%` : ''}` : job.phase === 'uploading' ? `جاري رفع النسخة ${pct}%` : job.message}</div>
        {busy && <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/25"><div className="h-full rounded-full bg-white transition-all" style={{ width: `${pct ?? building ?? 8}%` }} /></div>}
      </div>
      {!busy && <button type="button" aria-label="إخفاء" onClick={dismissDriveJob}><X size={16} /></button>}
    </div>
  );
}
