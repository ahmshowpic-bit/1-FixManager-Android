import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { DatabaseBackup, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { settingsApi } from '@/api/settings';
import { backupPinDigits, isBackupPin } from '../../../../../shared/backupPin';
import { SecretStore } from '@/lib/secretStore';
import { clearBackupPinNeeded } from '@/lib/autoBackup';
import { takeOnce } from './backupTake';
import { runPending } from '@/lib/pendingAction';

/**
 * Two buttons, nothing else.
 *
 * His instruction: no list, no dates, no history, no Drive panel. The daily copy runs by itself in the background, one copy,
 * the previous one replaced — and now that is true on the phone itself, not only when Drive is linked (lib/autoBackup.ts,
 * maybeLocalCopy). This card is only the manual pair he asked to keep: take one now, or put one back. The number that
 * protects the backups is asked here the first time and kept in the device keystore; it is also what the recovery screen
 * asks for if the data ever has to be restored without him opening this card.
 */
export function BackupActionsCard() {
  const [busy, setBusy] = useState<'backup' | 'restore' | null>(null);
  const [asking, setAsking] = useState<'backup' | 'restore' | null>(null);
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
        create: (withPin) => settingsApi.createBackup(withPin),
        saveOut: (created) => settingsApi.download(created.name),
      });
      if (!result.made) {
        if (result.reason === 'failed') toast.error(`تعذّر عمل النسخة. ${result.error?.message ?? ''}`);
        return;
      }
      toast.success('تم عمل نسخة احتياطية.');
      setSavedName(result.saved ? result.name : null);
      if (result.saved) toast.success('النسخة اتحفظت في الملفات كمان.');
    } finally { setBusy(null); }
    });
  };

  const restore = async (): Promise<void> => {
    if (!isBackupPin(pin)) return;
    await runPending(() => setBusy('restore'), async () => {
    try {
      const list = await settingsApi.backups();
      const newest = [...list].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))[0];
      if (!newest) { toast.error('مفيش نسخة احتياطية على الجهاز ترجع لها.'); return; }
      await settingsApi.restore(newest.name, pin.trim());
      toast.success('تم الاسترجاع. بنفتح البرنامج تاني…');
      setTimeout(() => window.location.reload(), 800);
    } catch (e) {
      toast.error(`تعذّر الاسترجاع. ${(e as Error)?.message ?? ''}`);
    } finally { setBusy(null); }
    });
  };

  return (
    <Card className="p-4">
      <h2 className="text-lg font-bold">النسخة الاحتياطية</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
        النسخة بتتاخد لوحدها كل يوم لما يكون فيه جديد، وبتاخد مكان اللي قبلها. لو عايز نسخة دلوقتي، أو ترجّع اللي موجودة، الاتنين هنا.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy !== null} onClick={() => void take()}>
          <DatabaseBackup size={16} aria-hidden="true" />اعمل نسخة
        </Button>
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => { setAsking('restore'); setPin(''); }}>
          <RotateCcw size={16} aria-hidden="true" />استعادة
        </Button>
      </div>
      {savedName ? (
        <p className="mt-2 text-xs leading-6 text-muted">
          آخر نسخة حفظتها في الملفات: <span dir="ltr">{savedName}</span> — تلاقيها من تطبيق «الملفات» على الموبايل.
        </p>
      ) : null}
      {asking ? (
        <div className="mt-3 rounded-xl border border-border p-3">
          <p className="text-xs leading-6 text-muted">
            {asking === 'backup' ? 'اختار ٤ أرقام تحمي بيهم النسخ (هنسألك عليهم عند الاستعادة).' : 'اكتب الـ ٤ أرقام اللي عملت بيهم النسخة.'}
          </p>
          <input value={pin} onChange={(e) => setPin(backupPinDigits(e.target.value))} inputMode="numeric" maxLength={4}
            className="mt-2 w-32 rounded-xl border border-border bg-background px-3 py-2 text-center text-lg tracking-[0.5em]" />
          <div className="mt-2 flex gap-2">
            <Button size="sm" disabled={!isBackupPin(pin)} onClick={() => void (asking === 'backup' ? answer(pin) : restore())}>
              {asking === 'backup' ? 'خد النسخة' : 'استرجع'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => (asking === 'backup' ? answer(null) : (setAsking(null), setPin('')))}>إلغاء</Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
