import { CloudUpload, X } from 'lucide-react';
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { installAutoBackup } from '@/lib/autoBackup';
import { dismissDriveJob, resumeDriveBackup, useDriveJob } from '@/lib/driveJob';
import { installPcPull } from '@/lib/pcPullJob';

/** Small non-blocking strip with the progress of a Drive backup (mounted once, in the app layout). */
export function DriveJobBar() {
  const job = useDriveJob();
  const qc = useQueryClient();
  useEffect(() => { installAutoBackup(() => { void qc.invalidateQueries({ queryKey: ['drive-backup'] }); }); }, []);   // daily-if-changed: timer + resume + background triggers
  useEffect(() => { void resumeDriveBackup(() => { void qc.invalidateQueries({ queryKey: ['drive-backup'] }); }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  useEffect(() => { installPcPull(() => { void qc.invalidateQueries({ queryKey: ['drive-backup'] }); void qc.invalidateQueries({ queryKey: ['settings'] }); }); }, []);   // a newer computer backup is pulled on open, added to the list, never restored
  if (job.phase === 'idle') return null;
  const busy = job.phase === 'creating' || job.phase === 'uploading';
  const pct = job.phase === 'uploading' ? job.percent : null;
  return (
    <div data-drive-job role="status" className={`fixed inset-x-3 top-[calc(env(safe-area-inset-top)+6px)] z-[60] mx-auto flex max-w-md items-center gap-2 rounded-xl px-3 py-2 text-xs font-bold shadow-lg ${job.phase === 'error' ? 'bg-danger text-white' : 'bg-foreground text-background'}`}>
      <CloudUpload size={16} aria-hidden className={busy ? 'animate-pulse' : ''} />
      <div className="min-w-0 flex-1">
        <div className="leading-5">{job.phase === 'creating' ? 'جاري تجهيز النسخة…' : job.phase === 'uploading' ? `جاري رفع النسخة ${pct}%` : job.message}</div>
        {busy && <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/25"><div className="h-full rounded-full bg-white transition-all" style={{ width: `${pct ?? 8}%` }} /></div>}
      </div>
      {!busy && <button type="button" aria-label="إخفاء" onClick={dismissDriveJob}><X size={16} /></button>}
    </div>
  );
}
