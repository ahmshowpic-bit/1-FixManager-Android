import { useEffect, useRef, useState } from 'react';
import { customerError } from '@/lib/customerMessage';
import { toast } from 'sonner';
import { CloudDownload, CloudUpload, DatabaseBackup, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { settingsApi } from '@/api/settings';
import { backupPinDigits, isBackupPin } from '../../../../../shared/backupPin';
import { SecretStore } from '@/lib/secretStore';
import { clearBackupPinNeeded } from '@/lib/autoBackup';
import { takeOnce } from './backupTake';
import { beginBackupRun, clearBackupRun } from '@/lib/backupRun';
import { backupKeepAlive } from '@/lib/backupKeepAlive';
import { useBackupRun } from '@/lib/useBackupRun';
import { phaseLabel } from '../../../../../shared/backupProgress';
import { runPending } from '@/lib/pendingAction';
import { DriveBackup, readDownloaded, type DriveFile } from '@/lib/driveBackup';
import { startDriveBackup } from '@/lib/driveJob';
import { formatDateTime } from '@/lib/dates';
import { LockedFeature, useFeatureLocked } from '@/modules/license/components/FeatureLocked';

/**
 * Two buttons, nothing else.
 *
 * His instruction: no list, no dates, no history, no Drive panel. The daily copy runs by itself in the background, one copy,
 * the previous one replaced — and now that is true on the phone itself, not only when Drive is linked (lib/autoBackup.ts,
 * maybeLocalCopy). This card is only the manual pair he asked to keep: take one now, or put one back. The number that
 * protects the backups is asked here the first time and kept in the device keystore; it is also what the recovery screen
 * asks for if the data ever has to be restored without him opening this card.
 */
/**
 * A copy on a phone of his size takes tens of seconds before anything is uploaded: export, gzip, seal, save,
 * verify. The card showed only a disabled button, so he read the silence as a stuck button («زر النسخ حاسه معلق»).
 * This is the bound on that silence: past it the card stops pretending and says the copy is not moving.
 */
const BACKUP_STALL_MS = 90_000;

export function BackupActionsCard() {
  const backupLocked = useFeatureLocked('backup');
  const [busy, setBusy] = useState<'backup' | 'restore' | 'drive' | null>(null);
  /** the copy being built right now, stage by stage (lib/backupRun.ts is fed by the Android backup router) */
  const run = useBackupRun();
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (busy !== 'backup') { setStalled(false); return; }
    const tick = (): void => {
      const alive = run.phase !== 'idle' && run.phase !== 'done';
      setStalled(alive && Date.now() - (run.updatedAt || Date.now()) > BACKUP_STALL_MS);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [busy, run]);
  const [asking, setAsking] = useState<'backup' | 'restore' | 'drive-restore' | null>(null);
  /** Drive linked on this phone: then the daily copy runs by itself, and a manual one is one press. */
  const [driveOn, setDriveOn] = useState(false);
  const [driveFiles, setDriveFiles] = useState<DriveFile[] | null>(null);
  const [drivePick, setDrivePick] = useState<DriveFile | null>(null);
  useEffect(() => { void DriveBackup.status().then((r) => setDriveOn(r.connected && r.driveTokenOk === true)).catch(() => setDriveOn(false)); }, []);
  const [pin, setPin] = useState('');
  /** the file he saved through the system picker, so the card can say where the reachable copy is */
  const [savedName, setSavedName] = useState<string | null>(null);
  /** the question «which four digits?» is answered by the panel below, so the press can wait for it and then carry on */
  const askResolve = useRef<((value: string | null) => void) | null>(null);

  const askForPin = (): Promise<string | null> => new Promise((resolve) => {
    askResolve.current = resolve;
    setPin('');
    setAsking('backup');
  });
  const answer = (value: string | null): void => {
    const resolve = askResolve.current;
    askResolve.current = null;
    setAsking(null);
    setPin('');
    resolve?.(value);
  };

  /**
   * Take a copy, then hand him one he can actually reach.
   *
   * One press means one copy, including the very first press on a fresh install: the number is asked for, saved, and the
   * same press goes on to write the copy. It used to stop there, and Restore then answered «مفيش نسخة احتياطية».
   *
   * The copy the app writes lives inside the app's own storage, which no file manager can open — so on a phone that is lost the
   * copy is lost with it. After every manual copy the same file is offered to the system's own Save-to-Files picker (SAF: the
   * right way on Android 11+, no storage permission, no invisible app-specific folder), and the card then says where it went.
   */
  const take = async (): Promise<void> => {
    // «اعمل نسخة» and «استعادة» hold their pending state the same way the link button does: the flag belongs to the action
    // (copy, restore), never to a refresh that may not settle.
    await runPending(() => setBusy('backup'), async () => {
    try {
      const result = await takeOnce({
        storedPin: async () => {
          try { const stored = await SecretStore.get(); return isBackupPin(stored) ? stored : null; } catch { return null; }
        },
        askPin: askForPin,
        savePin: async (chosen) => { await SecretStore.set(chosen); clearBackupPinNeeded(); },
        // The service is held for exactly as long as the copy runs: leaving the app no longer ends the copy.
        create: async (withPin) => {
          beginBackupRun();
          await backupKeepAlive.begin();
          try { return await settingsApi.createBackup(withPin); } finally { await backupKeepAlive.end(); }
        },
        saveOut: (created) => settingsApi.download(created.name),
      });
      if (!result.made) {
        if (result.reason === 'failed') toast.error(customerError(result.error, 'تعذّر إنشاء النسخة الاحتياطية. حاول مرة أخرى.'));
        return;
      }
      setSavedName(result.saved ? result.name : null);
      toast.success(result.saved ? 'تم إنشاء النسخة الاحتياطية وحفظها في الملفات.' : 'تم إنشاء النسخة الاحتياطية.');
    } finally { setBusy(null); clearBackupRun(); }
    });
  };

  const restore = async (): Promise<void> => {
    if (!isBackupPin(pin)) return;
    await runPending(() => setBusy('restore'), async () => {
    try {
      const list = await settingsApi.backups();
      const newest = [...list].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))[0];
      if (!newest) { toast.error('لا توجد نسخة احتياطية على هذا الجهاز لاستعادتها.'); return; }
      await settingsApi.restore(newest.name, pin.trim());
      toast.success('تمت الاستعادة. سيُعاد فتح التطبيق الآن.');
      setTimeout(() => window.location.reload(), 800);
    } catch (e) {
      toast.error(customerError(e, 'تعذّرت الاستعادة. حاول مرة أخرى.'));
    } finally { setBusy(null); }
    });
  };

  const storedPin = async (): Promise<string | null> => {
    try { const stored = await SecretStore.get(); return isBackupPin(stored) ? stored : null; } catch { return null; }
  };

  /** One press: a copy on Drive now. The daily copy already runs by itself once Drive is linked. */
  const driveTake = async (): Promise<void> => {
    const pin = (await storedPin()) ?? (await askForPin());
    if (!pin) return;
    if (!(await storedPin())) { await SecretStore.set(pin); clearBackupPinNeeded(); }
    startDriveBackup(pin, () => undefined);   // the progress bar is the notice; a toast here duplicated it
  };

  const listDrive = async (): Promise<void> => {
    await runPending(() => setBusy('drive'), async () => {
      try {
        const files = (await DriveBackup.list()).files
          .filter((f) => f.localName.endsWith('.msbak'))
          .sort((a, b) => (a.createdTime < b.createdTime ? 1 : -1))
          .slice(0, 5);
        setDriveFiles(files);
        if (!files.length) toast.error('لا توجد نسخ احتياطية في Drive لاستعادتها.');
      } catch (e) {
        toast.error(customerError(e, 'تعذّر الوصول إلى نسخ Drive الاحتياطية.'));
      } finally { setBusy(null); }
    });
  };

  /**
   * Put a Drive copy back, by hand and only by hand: a safety copy of what is here now first (same
   * number), then the chosen file replaces the data and the program reopens. Nothing here is automatic.
   */
  const driveRestore = async (): Promise<void> => {
    if (!drivePick || pin.trim().length < 4) return;
    await runPending(() => setBusy('drive'), async () => {
      try {
        const password = pin.trim();
        await settingsApi.createBackup(password);            // the undo copy, before anything is replaced
        const d = await DriveBackup.download({ id: drivePick.id });
        const bytes = await readDownloaded(d.cachePath);
        let name = drivePick.localName;
        try {
          name = (await settingsApi.importFile(new File([bytes as BlobPart], drivePick.localName))).name;
        } catch {
          const local = await settingsApi.backups();
          if (!local.some((b) => b.name === name)) throw new Error('تعذّر تنزيل النسخة الاحتياطية إلى الجهاز.');
        }
        await settingsApi.restore(name, password);
        toast.success('تمت الاستعادة من Drive. سيُعاد فتح التطبيق الآن.');
        setTimeout(() => window.location.reload(), 800);
      } catch (e) {
        toast.error(customerError(e, 'تعذّرت الاستعادة من Drive. حاول مرة أخرى.'));
      } finally { setBusy(null); }
    });
  };

  return (
    <LockedFeature locked={backupLocked}>
    <Card className="p-4">
      <h2 className="text-lg font-bold">النسخة الاحتياطية</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy !== null} onClick={() => void take()}>
          <DatabaseBackup size={16} aria-hidden="true" />{busy === 'backup' ? 'جارٍ إنشاء النسخة…' : 'إنشاء نسخة'}
        </Button>
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => { setAsking('restore'); setPin(''); }}>
          <RotateCcw size={16} aria-hidden="true" />استعادة
        </Button>
      </div>
      {busy === 'backup' && run.phase !== 'idle' && run.phase !== 'done' ? (
        <div data-backup-progress role="status" aria-live="polite"
          className={`mt-3 rounded-xl border p-3 ${stalled ? 'border-danger' : 'border-border'}`}>
          <div className="flex items-center justify-between gap-2 text-xs font-bold">
            <span className="min-w-0">
              {stalled
                ? 'التقدم متوقف. إن استمر هذا، أغلق التطبيق وافتحه وأعد المحاولة.'
                : phaseLabel(run.phase)}
            </span>
            <span dir="ltr">{run.percent}%</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-border">
            <div className={`h-full rounded-full transition-all ${stalled ? 'bg-danger' : 'bg-primary'}`}
              style={{ width: `${Math.max(3, run.percent)}%` }} />
          </div>
        </div>
      ) : null}
      {driveOn ? (
        <div className="mt-3 border-t border-border pt-3">
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void driveTake()}>
              <CloudUpload size={16} aria-hidden="true" />رفع نسخة إلى Drive الآن
            </Button>
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void listDrive()}>
              <CloudDownload size={16} aria-hidden="true" />استعادة من Drive
            </Button>
          </div>
          {driveFiles?.length ? (
            <ul className="mt-2 space-y-2">
              {driveFiles.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-border p-3 text-xs leading-6">
                  <span className="min-w-0 flex-1">
                    {f.platform === 'pc' ? 'نسخة الكمبيوتر' : 'نسخة الهاتف'} · {formatDateTime(f.createdTime)}
                  </span>
                  <Button size="sm" variant="outline" disabled={busy !== null}
                    onClick={() => { setDrivePick(f); setAsking('drive-restore'); setPin(''); }}>
                    استعادة هذه النسخة
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {savedName ? (
        <p className="mt-2 text-xs leading-6 text-muted">
          آخر نسخة محفوظة في الملفات: <span dir="ltr">{savedName}</span> — تجدها في تطبيق «الملفات» على الهاتف.
        </p>
      ) : null}
      {asking ? (
        <div className="mt-3 rounded-xl border border-border p-3">
          <p className="text-xs leading-6 text-muted">
            {asking === 'backup'
              ? 'اختر ٤ أرقام لحماية النسخ الاحتياطية. ستُطلب عند الاستعادة.'
              : asking === 'drive-restore'
                ? 'أدخل الرقم أو كلمة المرور التي أُنشئت بها هذه النسخة. ستُحفظ أولًا نسخة أمان من بياناتك الحالية.'
                : 'أدخل الأرقام الأربعة التي أُنشئت بها النسخة.'}
          </p>
          <input value={pin} onChange={(e) => setPin(asking === 'drive-restore' ? e.target.value : backupPinDigits(e.target.value))}
            inputMode={asking === 'drive-restore' ? 'text' : 'numeric'} maxLength={asking === 'drive-restore' ? 64 : 4}
            className="mt-2 w-32 rounded-xl border border-border bg-background px-3 py-2 text-center text-lg tracking-[0.5em]" />
          <div className="mt-2 flex gap-2">
            <Button size="sm" disabled={asking === 'drive-restore' ? pin.trim().length < 4 : !isBackupPin(pin)}
              onClick={() => void (asking === 'backup' ? answer(pin) : asking === 'drive-restore' ? driveRestore() : restore())}>
              {asking === 'backup' ? 'إنشاء النسخة' : 'استعادة'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => (asking === 'backup' ? answer(null) : (setAsking(null), setPin('')))}>إلغاء</Button>
          </div>
        </div>
      ) : null}
    </Card>
    </LockedFeature>
  );
}
