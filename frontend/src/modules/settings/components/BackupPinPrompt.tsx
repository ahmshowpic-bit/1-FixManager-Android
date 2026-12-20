import { useState } from 'react';
import { customerError } from '@/lib/customerMessage';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { backupPinDigits, isBackupPin } from '../../../../../shared/backupPin';
import { SecretStore } from '@/lib/secretStore';
import { clearBackupPinNeeded, maybeAutoBackup, maybeLocalCopy } from '@/lib/autoBackup';

/**
 * The one question the daily backup still asks: a four-digit number to protect it with. It appears by itself, once, the first
 * time a backup is due — there is no backup panel any more, so this is where the number is chosen, and the number is what the
 * recovery screen asks for if the data ever has to be put back.
 */
export function BackupPinPrompt({ onDone }: { onDone: () => void }) {
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    if (!isBackupPin(pin) || pin !== again) return;
    setBusy(true);
    try {
      await SecretStore.set(pin);
      clearBackupPinNeeded();
      toast.success('تم الحفظ. ستُحفظ النسخة الاحتياطية تلقائيًا كل يوم.');
      onDone();
      void maybeLocalCopy();          // the copy the prompt promised is taken now, with or without Drive
      void maybeAutoBackup();
    } catch (e) {
      toast.error(customerError(e, 'تعذّر حفظ الرقم. حاول مرة أخرى.'));
    } finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" dir="rtl" role="dialog" aria-modal="true">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-5">
        <h2 className="text-lg font-bold">رقم سري للنسخة الاحتياطية</h2>
        <p className="mt-2 text-xs leading-6 text-muted">
          تُحفظ النسخة الاحتياطية تلقائيًا كل يوم. اختر ٤ أرقام لحمايتها؛ ستُطلب عند استعادة بياناتك.
        </p>
        <input value={pin} onChange={(e) => setPin(backupPinDigits(e.target.value))} inputMode="numeric" maxLength={4} placeholder="٤ أرقام"
          className="mt-3 w-full rounded-xl border border-border bg-background px-3 py-2 text-center text-lg tracking-[0.5em]" />
        <input value={again} onChange={(e) => setAgain(backupPinDigits(e.target.value))} inputMode="numeric" maxLength={4} placeholder="تأكيد الرقم"
          className="mt-2 w-full rounded-xl border border-border bg-background px-3 py-2 text-center text-lg tracking-[0.5em]" />
        <Button className="mt-3 w-full" disabled={busy || !isBackupPin(pin) || pin !== again} onClick={() => void save()}>
          {busy ? 'جارٍ الحفظ…' : 'حفظ الرقم'}
        </Button>
      </div>
    </div>
  );
}
