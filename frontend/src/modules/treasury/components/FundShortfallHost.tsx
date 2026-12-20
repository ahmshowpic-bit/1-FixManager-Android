import type { DrawerShortDetails, FundSource } from '@shared/types/treasury';
import { Banknote, Landmark } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { formatEgp } from '@/lib/money';
import { setFundingPresenter } from '../lib/drawerFunding';

/**
 * «الدرج ناقص»: shown when a purchase or a supplier payment needs more than the drawer holds. The owner decides where the rest comes
 * from; nothing moves until he does. Mounted once (app layout); the spending mutations reach it through lib/drawerFunding.
 */
export function FundShortfallHost() {
  const [short, setShort] = useState<DrawerShortDetails | null>(null);
  const answer = useRef<((s: FundSource | null) => void) | null>(null);

  useEffect(() => {
    setFundingPresenter((d) => new Promise<FundSource | null>((resolve) => { answer.current = resolve; setShort(d); }));
    return () => setFundingPresenter(null);
  }, []);

  const close = (choice: FundSource | null) => { answer.current?.(choice); answer.current = null; setShort(null); };
  useEffect(() => { if (short) (document.activeElement as HTMLElement | null)?.blur(); }, [short]);
  const profitCovers = !!short && short.profit >= short.shortfall;

  return (
    <DialogShell
      open={short !== null} foreground onOpenChange={(o) => { if (!o) close(null); }} size="md"
      title="الدرج ناقص"
      description="اختر مصدر الفرق، أو ألغِ للرجوع دون تسجيل العملية."
      footer={<Button variant="outline" onClick={() => close(null)}>إلغاء</Button>}
    >
      {short && (
        <div className="space-y-3">
          <p role="alert" className="rounded-xl border-2 border-amber-600 bg-amber-50 p-3 text-sm font-bold leading-7 text-amber-950">الرصيد غير كافٍ. في الدرج {formatEgp(Math.max(short.drawer, 0))} وناقص {formatEgp(short.shortfall)}. لم يتم تسجيل العملية.</p>
          <button type="button" onClick={() => close('external')} className="flex w-full items-start gap-3 rounded-xl border border-border bg-card p-4 text-start transition-colors hover:border-primary hover:bg-primary-soft/40">
            <Banknote size={22} className="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
            <span>
              <span className="block font-bold">مبلغ من خارج الدرج</span>
              <span className="block text-sm text-muted">بيتسجل إيداع {formatEgp(short.shortfall)} بعنوان «تمويل من خارج الدرج» وتكمل العملية. (من جيبك أو قرض)</span>
            </span>
          </button>
          <button
            type="button" disabled={!profitCovers} onClick={() => close('profit')}
            className="flex w-full items-start gap-3 rounded-xl border border-border bg-card p-4 text-start transition-colors enabled:hover:border-primary enabled:hover:bg-primary-soft/40 disabled:cursor-not-allowed disabled:border-slate-300 disabled:bg-slate-100 disabled:text-slate-700"
          >
            <Landmark size={22} className={`mt-0.5 shrink-0 ${profitCovers ? 'text-success' : 'text-slate-600'}`} aria-hidden="true" />
            <span>
              <span className="block font-bold">من الأرباح{!profitCovers && <span className="ms-2 inline-block rounded border border-slate-400 bg-white px-2 text-xs text-slate-700">غير متاح</span>}</span>
              <span className={`block text-sm ${profitCovers ? 'text-muted' : 'text-slate-700'}`}>
                {profitCovers
                  ? `بيتحوّل ${formatEgp(short.shortfall)} من الأرباح للدرج. متاح في الأرباح ${formatEgp(short.profit)}.`
                  : `الأرباح (${formatEgp(Math.max(short.profit, 0))}) غير كافية لتغطية الفرق.`}
              </span>
            </span>
          </button>
        </div>
      )}
    </DialogShell>
  );
}
