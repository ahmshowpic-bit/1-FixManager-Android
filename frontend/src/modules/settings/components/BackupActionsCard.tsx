import { useState } from 'react';
import { toast } from 'sonner';
import { DatabaseBackup, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { settingsApi } from '@/api/settings';
import { backupPinDigits, isBackupPin } from '../../../../../shared/backupPin';
import { SecretStore } from '@/lib/secretStore';
import { clearBackupPinNeeded, maybeAutoBackup } from '@/lib/autoBackup';

/**
 * Two buttons, nothing else.
 *
 * His instruction: no list, no dates, no history, no Drive panel. The daily copy runs by itself in the background, one copy,
 * the previous one replaced. This card is only the manual pair he asked to keep: take one now, or put one back. The number
 * that protects the backups is asked here the first time and kept in the device keystore; it is also what the recovery screen
 * asks for if the data ever has to be restored without him opening this card.
 */
export function BackupActionsCard() {
  const [busy, setBusy] = useState<'backup' | 'restore' | null>(null);
  const [asking, setAsking] = useState<'backup' | 'restore' | null>(null);
  const [pin, setPin] = useState('');

  const needPin = async (): Promise<string | null> => {
    try { const p = await SecretStore.get(); if (isBackupPin(p)) return p; } catch { /* fall through to asking */ }
    setAsking('backup'); setPin('');
    return null;
  };

  const take = async (): Promise<void> => {
    const stored = await needPin();
    if (!stored) return;
    setBusy('backup');
    try {
      await settingsApi.createBackup(stored);
      toast.success('تم عمل نسخة احتياطية.');
    } catch (e) {
      toast.error(`تعذّر عمل النسخة. ${(e as Error)?.message ?? ''}`);
    } finally { setBusy(null); }
  };

  const savePin = async (): Promise<void> => {
    if (!isBackupPin(pin)) return;
    await SecretStore.set(pin);
    clearBackupPinNeeded();
    setAsking(null);
    toast.success('تم حفظ الرقم. النسخة الاحتياطية هتتاخد لوحدها كل يوم.');
    void maybeAutoBackup();
  };

  const restore = async (): Promise<void> => {
    if (!isBackupPin(pin)) return;
    setBusy('restore');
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
  };

  return (
    <Card className="p-4">
      <h2 className="text-lg font-bold">النسخة الاحتياطية</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
        النسخة بتتاخد لوحدها كل يوم وتحل محل اللي قبلها. لو عايز نسخة دلوقتي، أو ترجّع اللي موجودة، الاتنين هنا.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy !== null} onClick={() => void take()}>
          <DatabaseBackup size={16} aria-hidden="true" />اعمل نسخة
        </Button>
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => { setAsking('restore'); setPin(''); }}>
          <RotateCcw size={16} aria-hidden="true" />استعادة
        </Button>
      </div>
      {asking ? (
        <div className="mt-3 rounded-xl border border-border p-3">
          <p className="text-xs leading-6 text-muted">
            {asking === 'backup' ? 'اختار ٤ أرقام تحمي بيهم النسخ (هنسألك عليهم عند الاستعادة).' : 'اكتب الـ ٤ أرقام اللي عملت بيهم النسخة.'}
          </p>
          <input value={pin} onChange={(e) => setPin(backupPinDigits(e.target.value))} inputMode="numeric" maxLength={4}
            className="mt-2 w-32 rounded-xl border border-border bg-background px-3 py-2 text-center text-lg tracking-[0.5em]" />
          <div className="mt-2 flex gap-2">
            <Button size="sm" disabled={!isBackupPin(pin)} onClick={() => void (asking === 'backup' ? savePin() : restore())}>
              {asking === 'backup' ? 'احفظ الرقم' : 'استرجع'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setAsking(null); setPin(''); }}>إلغاء</Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
