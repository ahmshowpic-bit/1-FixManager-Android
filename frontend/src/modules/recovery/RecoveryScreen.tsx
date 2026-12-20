import { useEffect, useState } from 'react';
import { customerError } from '@/lib/customerMessage';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { codeLooksRight, planRecovery, type RecoveryPlan } from './recoveryPlan';

/**
 * The only screen that appears when the app cannot open his data. It is not a settings panel and it is not reachable by
 * browsing: the app shows it when the database is missing, corrupt or refuses to open, and it does one thing — put the data
 * back — then reloads.
 */
export function RecoveryScreen({ reason }: { reason: string }) {
  const [plan, setPlan] = useState<RecoveryPlan | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    void (async () => {
      const read = async <T,>(url: string): Promise<T | null> => {
        try { const r = await fetch(url); return r.ok ? (await r.json() as { data?: T }).data ?? null : null; } catch { return null; }
      };
      const [safety, backups] = await Promise.all([read<{ name: string; path: string }[]>('/settings/safety-copies'), read<{ name: string; createdAt: string }[]>('/settings/backups')]);
      setPlan(planRecovery({
        safetyCopyPath: (safety ?? [])[0]?.path ?? null,
        backups: (backups ?? []).map((b) => ({ name: b.name, at: b.createdAt })),
      }));
    })();
  }, []);

  const restore = async (): Promise<void> => {
    if (!plan) return;
    setBusy(true); setError(null);
    try {
      const res = plan.kind === 'safety'
        ? await fetch('/settings/safety-copies/restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: plan.path }) })
        : plan.kind === 'backup'
          ? await fetch(`/settings/backups/${encodeURIComponent(plan.name)}/restore`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: code.trim(), confirm: true }) })
          : null;
      if (!res) return;
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: { message?: string } };
        setError(customerError(body.error?.message, 'تعذّر استرجاع النسخة الاحتياطية.'));
        return;
      }
      setDone(true);
      setTimeout(() => window.location.reload(), 800);
    } catch (e) {
      setError(customerError(e, 'تعذّر استرجاع النسخة الاحتياطية.'));
    } finally { setBusy(false); }
  };

  return (
    <main className="grid min-h-full place-items-center bg-background p-4" dir="rtl">
      <Card className="w-full max-w-md p-5">
        <h1 className="text-lg font-bold">استعادة بياناتك</h1>
        <p className="mt-2 text-sm leading-7 text-muted">{reason}</p>
        <p className="mt-2 text-xs leading-6 text-muted">
          تُحفظ نسخة احتياطية تلقائيًا كل يوم، وآخر نسخة محفوظة على هذا الجهاز.
        </p>
        {plan?.kind === 'backup' ? (
          <label className="mt-4 block text-xs font-bold">
            أدخل الرقم السري الذي أُنشئت به النسخة (٤ أرقام)
            <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" maxLength={4}
              className="mt-2 w-full rounded-xl border border-border bg-card px-3 py-2 text-center text-lg tracking-[0.5em]" />
          </label>
        ) : null}
        {plan?.kind === 'none' ? <p className="mt-4 text-sm text-warning">لا توجد نسخة احتياطية على هذا الجهاز لاستعادتها.</p> : null}
        {error ? <p className="mt-3 text-sm text-warning">{error}</p> : null}
        {done ? <p className="mt-3 text-sm">تمت الاستعادة. سيُعاد فتح التطبيق الآن.</p> : null}
        {plan && plan.kind !== 'none' && !done ? (
          <Button className="mt-4 w-full" disabled={busy || (plan.kind === 'backup' && !codeLooksRight(code))} onClick={() => void restore()}>
            {busy ? 'جارٍ الاستعادة…' : 'استعادة آخر نسخة احتياطية'}
          </Button>
        ) : null}
      </Card>
    </main>
  );
}
