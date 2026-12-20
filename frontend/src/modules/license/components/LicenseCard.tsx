import { Copy, MessageCircle, ShieldCheck, KeyRound } from 'lucide-react';
import { customerError } from '@/lib/customerMessage';
import { useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, Textarea } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { copyText } from '@/lib/clipboard';
import { useActivate, useLicense } from '../hooks/useLicense';
import { openActivationSupport } from '../lib/activationSupport';
import { stateLabel } from '../lib/licenseNotice';

const TONE = { ok: 'bg-success-soft text-success', warn: 'bg-warning-soft text-warning', bad: 'bg-danger-soft text-danger' } as const;

/** Settings → license: who it belongs to, when it ends, this PC's device code, and a box to paste a renewal code.
 *  `standalone` is the activation screen; `embedded` drops its own title header when the first-launch intro already shows one. */
export function LicenseCard({ standalone = false, embedded = false }: { standalone?: boolean; embedded?: boolean }) {
  const q = useLicense();
  const activate = useActivate();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const s = q.data;

  const copyId = async () => {
    if (!s) return;
    if (await copyText(s.deviceId)) toast.success('تم نسخ كود الجهاز');
    else toast.error('تعذّر النسخ. انسخ الكود يدويًا.');
  };
  const submit = () => {
    setError('');
    if (!code.trim()) return setError('الصق كود التفعيل أولًا');
    activate.mutate(code, {
      onSuccess: () => { setCode(''); toast.success('تم تحديث الترخيص'); },
      onError: (e) => setError(customerError(e, 'تعذّر التفعيل. حاول مرة أخرى.')),
    });
  };

  if (standalone) return (
    <section className="overflow-hidden rounded-3xl border border-border bg-card shadow-lg" aria-label="تفعيل FixManager">
      {!embedded && <header className="border-b border-border bg-primary-soft/50 px-5 py-6 text-center">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary text-white"><ShieldCheck size={26} aria-hidden="true" /></div>
        <p className="mb-1 text-sm font-semibold text-primary" dir="ltr">FixManager</p>
        <h1 className="text-xl font-extrabold">تفعيل التطبيق</h1>
        <p className="mt-2 text-sm leading-6 text-muted" data-activation-sub>خطوتان لبدء استخدام برنامجك بأمان</p>
      </header>}
      <div className={cn('space-y-6 p-5', embedded && 'space-y-5 p-4')}>
        {q.isError ? <div role="alert" className="space-y-3"><p className="text-sm text-danger">تعذّر تحميل كود الجهاز. أعد المحاولة.</p><Button variant="outline" className="min-h-12 w-full whitespace-normal" onClick={() => void q.refetch()}>إعادة المحاولة</Button></div>
        : !s ? <p role="status" className="text-sm text-muted">جارٍ تحميل كود الجهاز…</p> : <>
          <div className="space-y-3">
            <h2 className="flex items-center gap-2 text-base font-bold"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-sm text-primary">١</span>أرسل كود جهازك</h2>
            <p className="text-sm leading-6 text-muted">هذا الكود خاص بجهازك. أرسله للدعم للحصول على كود التفعيل.</p>
            <div className="rounded-2xl border border-border bg-background p-4" style={{containerType:'inline-size'}}>
              <label htmlFor="lic-device" className="mb-2 block text-xs font-semibold text-muted">كود الجهاز</label>
              <output id="lic-device" dir="ltr" data-device-code className="block w-full select-all whitespace-nowrap text-center font-mono font-semibold leading-8" style={{unicodeBidi:'isolate',fontSize:'clamp(9px, calc(100cqw / 15.6), 17px)'}}>{s.deviceId.split('-').map((part, i, a) => <span key={i} className="inline-block whitespace-nowrap">{part}{i < a.length - 1 ? '-' : ''}</span>)}</output>
              <Button variant="outline" className="mt-3 min-h-12 w-full whitespace-normal" onClick={() => void copyId()}><Copy size={17} className="shrink-0" />نسخ كود الجهاز</Button>
            </div>
            <Button id="lic-whatsapp" variant="success" className="min-h-12 h-auto w-full whitespace-normal py-3" onClick={() => void openActivationSupport(s.deviceId).catch(() => toast.error('تعذّر فتح واتساب. انسخ الكود وأرسله للرقم الموضح.'))}><MessageCircle size={19} className="shrink-0" />إرسال الكود عبر واتساب</Button>
            <p className="text-center text-xs leading-5 text-muted">الدعم: <bdi dir="ltr" className="font-semibold">01014013034</bdi><br />يفتح واتساب بالكود، وأنت تضغط إرسال.</p>
          </div>
          <div className="space-y-3 border-t border-border pt-5">
            <h2 className="flex items-center gap-2 text-base font-bold"><span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-sm text-primary">٢</span>أدخل كود التفعيل</h2>
            <Field label="الصق الكود الذي وصلك من الدعم" htmlFor="lic-code" error={error || undefined}>
              <Textarea id="lic-code" dir="ltr" rows={3} className="min-h-24 resize-y font-mono text-sm" value={code} onChange={(e) => setCode(e.target.value)} placeholder="LIC1...." autoCapitalize="off" autoCorrect="off" spellCheck={false} />
            </Field>
            <Button className="min-h-12 h-auto w-full whitespace-normal py-3" disabled={activate.isPending || !code.trim()} onClick={submit}><KeyRound size={18} className="shrink-0" />{activate.isPending ? 'جارٍ التفعيل…' : 'تفعيل وفتح التطبيق'}</Button>
            <p className="text-center text-xs leading-5 text-muted">لا تُفتح بيانات التطبيق قبل التفعيل الصحيح.</p>
          </div>
        </>}
      </div>
    </section>
  );

  return (
    <Card data-license-settings className="space-y-2.5 p-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-bold">الترخيص</h2>
        {s && <Badge className={cn(TONE[stateLabel[s.state].tone])}>{stateLabel[s.state].text}</Badge>}
      </div>
      {q.isError ? <p role="alert" className="text-danger">تعذّر تحميل حالة الترخيص: {q.error.message}</p>
        : !s ? <p className="text-muted">جارٍ التحميل…</p>
        : (
          <>
            <Field label="كود الجهاز للتفعيل" htmlFor="lic-device">
              <div className="flex items-center gap-2">
                <output id="lic-device" dir="ltr" className="min-w-0 flex-1 break-words rounded-lg border border-border bg-background px-2 py-2 font-mono text-xs select-all" style={{overflowWrap:'anywhere'}}>{s.deviceId}</output>
                <Button variant="outline" size="sm" className="h-11 min-w-11" onClick={() => void copyId()}><Copy size={15} />نسخ</Button>
              </div>
            </Field>

            {s.state === 'active' && s.plan === 'lifetime'
              ? <p className="text-[11px] text-muted" data-license-message>الترخيص ساري مدى الحياة على هذا الجهاز.</p>
              : s.state !== 'active' && <p className="text-[11px] text-muted" data-license-message>{s.message}</p>}
            <Field label="كود التفعيل / التجديد" htmlFor="lic-code" error={error || undefined}>
              <div className="flex flex-wrap gap-2">
                <Textarea id="lic-code" dir="ltr" rows={2} className="h-11 min-h-11 min-w-0 flex-1 resize-none font-mono text-xs" value={code} onChange={(e) => setCode(e.target.value)} placeholder="LIC1...." />
                <Button className="h-11" disabled={activate.isPending || !code.trim()} onClick={submit}>{activate.isPending ? 'جارٍ التفعيل…' : 'تفعيل / تجديد'}</Button>
              </div>
            </Field>
          </>
        )}
    </Card>
  );
}
