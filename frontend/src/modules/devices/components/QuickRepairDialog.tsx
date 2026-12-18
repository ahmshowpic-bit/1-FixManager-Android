import { useQuery } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { customersApi } from '@/api/customers';
import { MoneyInput } from '@/components/MoneyInput';
import { WizardShell, type WizardStep } from '@/components/WizardShell';
import { Field, Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { itemLabel } from '@/lib/itemName';
import { formatEgp } from '@/lib/money';
import { useIsManager } from '@/modules/auth/role';
import { useDebounced } from '../hooks/useDebounced';
import { useCreateQuick } from '../hooks/useRepairs';
import {
  clearPart, emptyQuick, MIN_PHONE_DIGITS, paidChosen, phoneDigits, QUICK_CUSTOMER_NAME, pickPart, newQuickRequestId, quickPaymentSummary, quickTotals, setQuantity, toQuickPayload, validateQuick, type QuickFormState,
} from '../lib/quickForm';
import { PartPicker } from './PartPicker';

/**
 * «طياري»: a customer who does not leave the device (or buys a part) and walks out. Everything optional except the price;
 * the job is recorded AND delivered in one step. Ctrl+Enter saves. The part list stays closed until the owner types, so the dialog is small.
 */
export function QuickRepairDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const isManager = useIsManager();
  const [f, setF] = useState<QuickFormState>(emptyQuick);
  const [showErrors, setShowErrors] = useState(false);
  const [step, setStep] = useState(0);
  /** the name in the box was filled by the phone lookup (so it may be taken back when the phone changes) */
  const [autoName, setAutoName] = useState<string | null>(null);
  /** One id per form: retry/double-tap returns the same registered job. */
  const [requestId, setRequestId] = useState(() => newQuickRequestId());

  const reset = () => { setF(emptyQuick()); setAutoName(null); setShowErrors(false); setStep(0); setRequestId(newQuickRequestId()); };
  const create = useCreateQuick((d) => {
    toast.success(`تم تسجيل العملية السريعة ${d.repair.deviceCode} · ${formatEgp(d.repair.total)}`);
    onOpenChange(false);
  });
  // a dialog closed without saving leaves nothing behind for the next customer
  useEffect(() => { if (!open) reset(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open]);

  const digits = phoneDigits(f.customerPhone);
  const debouncedDigits = useDebounced(digits, 250);
  const lookup = useQuery({
    queryKey: ['customers', 'phone-lookup', debouncedDigits],
    queryFn: () => customersApi.list({ q: debouncedDigits, pageSize: 10 }),
    enabled: open && debouncedDigits.length >= 8,
  });
  // only a customer whose WHOLE number equals the typed one counts (a partial number must never link anybody)
  const match = digits.length >= 8 && digits === debouncedDigits
    ? lookup.data?.rows.find((c) => phoneDigits(c.phone ?? '') === digits) ?? null
    : null;
  useEffect(() => {
    if (match) {
      if (f.customerName !== match.name) { setAutoName(match.name); setF((p) => ({ ...p, customerName: match.name })); }
    } else if (autoName !== null) {
      setF((p) => (p.customerName === autoName ? { ...p, customerName: '' } : p));
      setAutoName(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [match?.id]);

  const t = quickTotals(f);
  const errors = validateQuick(f);
  const shown = (k: string): string | undefined => (showErrors ? errors[k] : undefined);
  const owing = t.remaining > 0;
  const set = (patch: Partial<QuickFormState>) => setF((p) => ({ ...p, ...patch }));

  const submit = () => {
    if (create.isPending) return;
    setShowErrors(true);
    const first = Object.values(errors)[0];
    if (first) {
      toast.error(first);
      setStep(errors.price || errors.discount || errors.paidNow ? 1 : errors.customerName || errors.customerPhone ? 2 : 0);
      return;
    }
    if (digits.length >= 8 && (digits !== debouncedDigits || lookup.isFetching)) { toast.info('جارٍ البحث عن رقم الهاتف…'); return; }
    create.mutate(toQuickPayload(f, match?.id ?? null, requestId));
  };

  const chip = (on: boolean) => cn('min-h-11 flex-1 rounded-full border px-3 text-sm font-bold', on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background');
  const chosen = paidChosen(f);
  const paySummary = quickPaymentSummary(t);
  const remainingBar = (
    <div role="status" data-quick-remaining className={cn('flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-3 py-2', !chosen ? 'bg-background text-muted' : owing ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success')}>
      <span className="text-sm font-bold">{!chosen ? 'اختر طريقة الدفع' : paySummary.status}</span>
      {chosen && (
        <span className="flex flex-wrap gap-x-3 text-sm font-bold">
          <span>{paySummary.paidText}</span>
          <span>{paySummary.remainingText}</span>
        </span>
      )}
    </div>
  );
  const nameLabel = f.deviceModel.trim() || (f.part ? itemLabel(f.part.name, f.part.brand) : 'طياري');

  const steps: WizardStep[] = [
    {
      id: 'part', label: 'القطعة والجهاز', heading: 'القطعة والجهاز', hint: 'ابحث عن القطعة، أو كمّل بدونها لو شغل يد فقط', enterHint: 'next',
      body: (
        <div className="space-y-4">
          <section aria-label="القطعة">
            {f.part ? (
              <div className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary-soft/50 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold">{itemLabel(f.part.name, f.part.brand)}</div>
                  <div className={shown('quantity') ? 'text-xs text-danger' : 'text-xs text-muted'}>
                    {shown('quantity') ?? `المتاح ${f.part.quantity} · سعرها ${formatEgp(f.part.sellPrice)}${isManager ? ` · تكلفتها ${formatEgp(f.part.purchasePrice)}` : ''}`}
                  </div>
                </div>
                <Input type="number" inputMode="numeric" min={1} max={f.part.quantity} aria-label="الكمية" title="الكمية" className="h-10 w-16 text-center" value={f.quantity}
                  onChange={(e) => setF((p) => setQuantity(p, Math.floor(Number(e.target.value)) || 0))} />
                <button type="button" aria-label="شيل القطعة" title="شيل القطعة (شغل يد بس)" onClick={() => setF((p) => clearPart(p))} className="rounded-md p-2 text-muted hover:bg-danger-soft hover:text-danger"><Trash2 size={18} /></button>
              </div>
            ) : (
              <PartPicker autoFocus openOnFocus={false} compact onPick={(item) => setF((p) => pickPart(p, item))} placeholder="القطعة (اختياري): اكتب الموديل أو النوع… مثال: a14 شاشة" />
            )}
          </section>
          <Field label="اسم الجهاز" htmlFor="qk-model">
            <Input id="qk-model" enterKeyHint="next" placeholder={f.part ? '' : 'مثال: SAM A14'} value={f.deviceModel} onChange={(e) => set({ deviceModel: e.target.value, modelEdited: e.target.value.trim() !== '' })} />
          </Field>
          <Field label="وصف الشغل" htmlFor="qk-work">
            <Input id="qk-work" enterKeyHint="next" placeholder="مثال: تغيير سوكت" value={f.work} onChange={(e) => set({ work: e.target.value, workEdited: e.target.value.trim() !== '' })} />
          </Field>
        </div>
      ),
    },
    {
      id: 'price', label: 'السعر والدفع', heading: 'السعر والمدفوع', hint: 'أدخل السعر، ثم اختر الدفع الكامل أو عدم الدفع بعد أو أدخل المبلغ.', enterHint: 'next',
      canNext: !!f.price && f.price > 0 && chosen && !errors.discount && !errors.paidNow,
      blockedNote: !f.price ? 'أدخل السعر للمتابعة.' : !chosen ? 'اختر طريقة الدفع للمتابعة.' : (errors.discount ?? errors.paidNow ?? undefined),
      pinned: <div className="space-y-1.5">{remainingBar}</div>,
      body: (
        <div className="space-y-4">
          <Field label="السعر" htmlFor="qk-price" required error={shown('price')}>
            <MoneyInput id="qk-price" value={f.price} onChange={(v) => set({ price: v, priceEdited: v !== null })} aria-label="السعر" />
          </Field>
          <Field label="الخصم (اختياري)" htmlFor="qk-discount" error={shown('discount')}>
            <MoneyInput id="qk-discount" value={f.discount} onChange={(v) => set({ discount: v })} aria-label="الخصم" />
          </Field>
          <div className="space-y-2">
            <div className="text-sm font-semibold">المدفوع الآن <span className="text-danger">*</span></div>
            <div className="flex gap-2">
              <button type="button" data-paid-full aria-pressed={f.paidMode === 'full'} className={chip(f.paidMode === 'full')} onClick={() => set({ paidMode: 'full', paidNow: null })}>دفع كامل</button>
              <button type="button" data-paid-none aria-pressed={f.paidMode === 'none'} className={chip(f.paidMode === 'none')} onClick={() => set({ paidMode: 'none', paidNow: null })}>لم يدفع بعد</button>
            </div>
            <Field label="أو أدخل المبلغ المدفوع" htmlFor="qk-paid" error={shown('paidNow')}>
              <MoneyInput id="qk-paid" value={f.paidMode === 'amount' ? f.paidNow : null} aria-label="المدفوع الآن"
                onChange={(v) => set(v === null ? { paidMode: null, paidNow: null } : { paidMode: 'amount', paidNow: v })} />
            </Field>
          </div>
          {(t.autoDiscount > 0 || (f.part && t.labor > 0) || (isManager && f.price !== null)) && (
            <div className="space-y-0.5 text-xs">
              {t.autoDiscount > 0 && <p className="text-muted">السعر أقل من سعر القطعة ({formatEgp(t.partsPrice)}): الفرق {formatEgp(t.autoDiscount)} بيتسجل خصم.</p>}
              {f.part && t.labor > 0 && <p className="text-muted">الزيادة عن سعر القطعة ({formatEgp(t.labor)}) بتتسجل أجرة يد.</p>}
              {isManager && f.price !== null && (
                <p className={t.profit < 0 ? 'font-bold text-danger' : 'font-semibold text-success'}>
                  {t.profit < 0 ? `⚠ السعر أقل من التكلفة — خسارة ${formatEgp(-t.profit)}` : `الربح: ${formatEgp(t.profit)}`}
                </p>
              )}
            </div>
          )}
        </div>
      ),
    },
    {
      id: 'customer', label: 'العميل', heading: 'العميل', enterHint: 'next',
      hint: owing ? `المتبقي عليه ${formatEgp(t.remaining)}: الاسم والرقم مطلوبان (الرقم ${MIN_PHONE_DIGITS} أرقام على الأقل).` : 'اختياري: إذا تركته فارغًا سيُسجل «عميل طياري».',
      validate: () => { setShowErrors(true); return !errors.customerName && !errors.customerPhone; },
      skip: owing ? undefined : { label: 'تخطي بدون عميل ›', run: () => { setAutoName(null); set({ customerName: '', customerPhone: '' }); } },
      body: (
        <div className="space-y-4">
          <Field label="رقم الهاتف" htmlFor="qk-phone" required={owing} error={shown('customerPhone')}>
            <Input id="qk-phone" dir="ltr" inputMode="tel" enterKeyHint="next" className="text-right" aria-invalid={!!shown('customerPhone')} value={f.customerPhone} onChange={(e) => set({ customerPhone: e.target.value })} />
            {match && <p role="status" className="text-xs font-semibold text-success">✓ عميل مسجَّل — هيتربط بيه</p>}
          </Field>
          <Field label="اسم العميل" htmlFor="qk-name" required={owing} error={shown('customerName')}>
            <Input id="qk-name" enterKeyHint="next" placeholder={owing ? '' : 'إذا تُرك فارغًا: عميل طياري'} aria-invalid={!!shown('customerName')} readOnly={!!match} value={f.customerName} onChange={(e) => set({ customerName: e.target.value })} />
          </Field>
        </div>
      ),
    },
    {
      id: 'review', label: 'المراجعة', heading: 'مراجعة وتسجيل', hint: 'راجع ثم اضغط تسجيل. الشغل بيتسجل ويتسلّم فوراً', finish: true, finishLabel: 'تسجيل وتسليم',
      body: (
        <div className="space-y-3">
          <dl className="divide-y divide-border rounded-lg border border-border text-sm">
            {([
              ['الجهاز', nameLabel], ['القطعة', f.part ? `${itemLabel(f.part.name, f.part.brand)} × ${f.quantity}` : 'بدون قطعة'], ['الشغل', f.work.trim()],
              ['السعر', formatEgp(t.price)], ['الخصم', t.extraDiscount > 0 ? formatEgp(t.extraDiscount) : ''], ['الإجمالي', formatEgp(t.total)], ['المدفوع', formatEgp(t.paid)],
              ['العميل', [f.customerName.trim(), f.customerPhone.trim()].filter(Boolean).join(' · ') || QUICK_CUSTOMER_NAME],
            ] as Array<[string, string]>).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3 px-3 py-2"><dt className="text-muted">{k}</dt><dd className="font-semibold" dir="auto">{v || '—'}</dd></div>
            ))}
          </dl>
          {remainingBar}
        </div>
      ),
    },
  ];
  return <WizardShell open={open} onClose={() => onOpenChange(false)} title="طياري" steps={steps} step={step} onStepChange={setStep} onFinish={submit} pending={create.isPending} />;
}
