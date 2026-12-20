import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { DriveBackup, driveErrorMessage } from '@/lib/driveBackup';
import { linkGoogleAccount } from '@/lib/linkAccount';
import { afterLinkDismissed, afterNever, afterWeekly, daysAgo, decideNudge, loadNudge, saveNudge } from '@/lib/driveNudge';

/**
 * Runs once each time the app is opened (after unlock): the Drive link suggestion, the weekly
 * «last backup» reminder, and (only if the owner turned it on) the automatic backup.
 * Everything is best effort: a failure here never blocks the app and never touches the data.
 */
export function DriveNudge() {
  const navigate = useNavigate();
  const ran = useRef(false);
  const [mode, setMode] = useState<null | { kind: 'link' } | { kind: 'weekly'; days: number | null }>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (ran.current) return; ran.current = true;
    void (async () => {
      try {
        const now = Date.now();
        const s = loadNudge();
        const { connected } = await DriveBackup.status();
        let last: number | null = null;
        if (connected) {
          try { const f = (await DriveBackup.list()).files[0]; last = f ? Date.parse(f.createdTime) : null; } catch { return; } // offline / expired: stay quiet
        }
        const n = decideNudge(s, now, connected, last);
        if (n === 'link') setMode({ kind: 'link' });
        else if (n === 'weekly') setMode({ kind: 'weekly', days: last === null ? null : daysAgo(last, now) });
      } catch { /* never block the app */ }
    })();
  }, []);

  const close = (next: (s: ReturnType<typeof loadNudge>) => ReturnType<typeof loadNudge>) => { saveNudge(next(loadNudge())); setMode(null); };

  const linkNow = async () => {
    setBusy(true);
    try {
      // the SAME link the sync card makes: identity for the queue and the Drive scope in one consent. Before this the prompt
      // linked only the backup and still said «تم ربط حساب Google», while the sync card rightly said the account was not linked.
      const r = await linkGoogleAccount();
      if (r.ok) { toast.success('تم ربط حساب Google. المزامنة تعمل الآن.'); setMode(null); }
    } catch (e) {
      if ((e as Error)?.message === 'cancelled') { toast('لم يتم ربط الحساب. سنذكّرك لاحقًا.'); return; }
      toast.error(driveErrorMessage(e));
    }
    finally { setBusy(false); if (!(await DriveBackup.status().catch(() => ({ connected: false }))).connected) close((s) => afterLinkDismissed(s, Date.now())); }
  };

  if (!mode) return null;
  if (mode.kind === 'link') {
    return (
      <DialogShell open onOpenChange={(o) => { if (!o && !busy) close((s) => afterLinkDismissed(s, Date.now())); }} size="md" title="احفظ بياناتك على Google Drive"
        description="إذا فُقد الهاتف أو حُذفت بياناته، تبقى نسختك محفوظة."
        footer={<>
          <Button disabled={busy} onClick={() => void linkNow()}>{busy ? 'جارٍ الفتح…' : 'ربط حساب Google'}</Button>
          <Button variant="outline" disabled={busy} onClick={() => close((s) => afterLinkDismissed(s, Date.now()))}>لاحقًا</Button>
        </>}>
        <div className="space-y-3 text-sm leading-7">
          <p>يحفظ ربط حساب Google نسخة مشفّرة من بيانات المحل في مساحة التطبيق الخاصة على Drive، ويمكنك استعادتها عند تغيير الهاتف أو حذف التطبيق.</p>
          <p className="text-muted">الخطوة اختيارية، ولن يطّلع أحد على بياناتك.</p>
          <button type="button" className="text-xs font-semibold text-muted underline" disabled={busy} onClick={() => close(afterNever)}>لا تذكرني مرة أخرى</button>
        </div>
      </DialogShell>
    );
  }
  return (
    <DialogShell open onOpenChange={(o) => { if (!o) close((s) => afterWeekly(s, Date.now())); }} size="md" title="حان وقت النسخة الاحتياطية"
      footer={<>
        <Button onClick={() => { close((s) => afterWeekly(s, Date.now())); navigate('/settings'); }}>احفظ نسخة الآن</Button>
        <Button variant="outline" onClick={() => close((s) => afterWeekly(s, Date.now()))}>لاحقًا</Button>
      </>}>
      <p className="text-sm leading-7">{mode.days === null ? 'لم تحفظ نسخة على Google Drive حتى الآن.' : mode.days === 0 ? 'آخر نسخة على Google Drive كانت اليوم.' : `آخر نسخة على Google Drive كانت قبل ${mode.days} يوم.`} احفظ نسخة جديدة لحماية بياناتك.</p>
    </DialogShell>
  );
}
