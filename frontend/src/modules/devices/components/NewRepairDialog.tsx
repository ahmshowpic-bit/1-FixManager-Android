import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Camera, ClipboardPaste, Image as ImageIcon, X } from 'lucide-react';
import { toast } from 'sonner';
import { customersApi } from '@/api/customers';
import { Button } from '@/components/ui/button';
import { WizardShell, type WizardStep } from '@/components/WizardShell';
import { compressImage, deviceNumberOf, MAX_PHOTOS, savePhotos } from '@/lib/devicePhotos';
import { isPhoneBuild } from '@/lib/personalEdition';
import { cn } from '@/lib/cn';
import { formatEgp } from '@/lib/money';
import { pasteText } from '@/lib/clipboard';
import { Field, Input, Textarea } from '@/components/ui/input';
import { MoneyInput } from '@/components/MoneyInput';
import type { Piastres } from '@/lib/money';
import type { CreateRepairInput, CustomerBrief } from '@shared/types/repairs';
import { useDebounced } from '../hooks/useDebounced';
import { useCreateRepair } from '../hooks/useRepairs';

/** Receiving a device: who, which device, what the customer says is wrong. Parts, labor and money are added later from the repair's details. */
interface IntakeForm { phone: string; name: string; deviceModel: string; problem: string; notes: string; deposit: Piastres | null }
const emptyIntake = (): IntakeForm => ({ phone: '', name: '', deviceModel: '', problem: '', notes: '', deposit: null });

/** "٠١١٤٥…" → "01145…" and keep digits only, the same way the server compares phones. */
const phoneDigits = (s: string): string => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '');
const MIN_LOOKUP_DIGITS = 8;

/** Ready-made faults: one tap adds it to the box, tapping again removes it. The box stays free text (several faults are joined with « + »). */
const COMMON_PROBLEMS = ['شاشة', 'بطارية', 'لا يشحن', 'منفذ الشحن', 'ميكروفون', 'سماعة المكالمات', 'الصوت', 'البرمجيات', 'إعادة ضبط', 'تعليق / بطء', 'ماء / رطوبة', 'كاميرا', 'شبكة / Wi-Fi', 'بصمة', 'لا يعمل'];
const SEP = ' + ';
const splitProblems = (s: string): string[] => s.split(/\s*[+،,]\s*/).map((x) => x.trim()).filter(Boolean);

export function NewRepairDialog({ open, onOpenChange, onCreated, customer = null }: {
  /** a known customer to start from (the device fields stay empty) */ customer?: CustomerBrief | null;
  open: boolean; onOpenChange: (o: boolean) => void; onCreated: (repairId: number, deviceCode: string) => void;
}) {
  const [form, setForm] = useState<IntakeForm>(emptyIntake);
  const [showErrors, setShowErrors] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  /** The name currently in the box was filled by the phone lookup (so it may be replaced / cleared when the phone changes). */
  const [autoName, setAutoName] = useState<string | null>(null);
  /** The customer this form was started for («جهاز جديد لنفس العميل»). It stays linked by id until the owner changes the phone or the name. */
  const [linked, setLinked] = useState<CustomerBrief | null>(null);
  const [step, setStep] = useState(0);
  const [photos, setPhotos] = useState<string[]>([]);
  const [savingPhotos, setSavingPhotos] = useState(false);
  const cameraInput = useRef<HTMLInputElement>(null);
  const galleryInput = useRef<HTMLInputElement>(null);
  const photosOn = isPhoneBuild();

  const create = useCreateRepair((d) => {
    toast.success(`تم تسجيل استلام الجهاز ${d.repair.deviceCode}`);
    const finish = () => {
      setForm(emptyIntake()); setAutoName(null); setLinked(null); setShowErrors(false); setShowNotes(false); setPhotos([]); setStep(0); setSavingPhotos(false);
      onOpenChange(false);
      onCreated(d.repair.id, d.repair.deviceCode);
    };
    // the device is already saved; a photo problem never undoes it
    if (photos.length > 0) { setSavingPhotos(true); void savePhotos(deviceNumberOf(d.repair.deviceCode), photos).then((r) => {
      if (r.failures.length > 0) {
        const first = r.failures[0]!;
        // the reason is what he sends us when a picture does not appear: which step, which file, and the server's own words
        console.warn(`[photos] ${r.failures.length}/${photos.length} not saved · step=${first.step} · file=${first.fileName} · ${first.message}`);
        // the file name goes in the toast too: it is the one thing that says which name the server refused, and he can read it back to us
        toast.error(r.failures.length === photos.length ? `تعذّر حفظ الصور: ${first.message} (${first.fileName})` : `تعذّر حفظ بعض الصور: ${first.message} (${first.fileName})`, { duration: 12000 });
      }
      finish();
    }); }
    else finish();
  });

  // opening for a known customer fills who; opening normally after that starts from a clean form
  useEffect(() => {
    if (!open) return;
    setStep(customer ? 2 : 0); setPhotos([]);
    if (customer) { setForm({ ...emptyIntake(), phone: customer.phone ?? '', name: customer.name }); setLinked(customer); setAutoName(null); setShowErrors(false); setShowNotes(false); }
    else { setForm(emptyIntake()); setLinked(null); setAutoName(null); setShowErrors(false); setShowNotes(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const digits = phoneDigits(form.phone);
  const debouncedDigits = useDebounced(digits, 250);
  const lookup = useQuery({
    queryKey: ['customers', 'phone-lookup', debouncedDigits],
    queryFn: () => customersApi.search(debouncedDigits),
    enabled: open && debouncedDigits.length >= MIN_LOOKUP_DIGITS,
  });
  // only a customer whose WHOLE number equals the typed one counts (a partial number must never link anybody)
  const match = digits.length >= MIN_LOOKUP_DIGITS && digits === debouncedDigits
    ? lookup.data?.rows.find((c) => phoneDigits(c.phone ?? '') === digits) ?? null
    : null;

  const linkedIntact = !!linked && form.name === linked.name && digits === phoneDigits(linked.phone ?? '');
  const otherCustomer = () => { setLinked(null); setAutoName(null); setForm((f) => ({ ...f, phone: '', name: '' })); document.getElementById('nr-phone')?.focus(); };

  useEffect(() => {
    if (linkedIntact) return;
    if (match) {
      if (form.name !== match.name) { setAutoName(match.name); setForm((f) => ({ ...f, name: match.name })); }
    } else if (autoName !== null) {
      // the number no longer belongs to a known customer: take back the name we filled, keep anything the owner typed himself
      setForm((f) => (f.name === autoName ? { ...f, name: '' } : f));
      setAutoName(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [match?.id]);

  const pastePhone = async () => {
    const text = await pasteText();
    if (text === null) { toast.error('تعذّرت قراءة الحافظة. الصق النص يدويًا.'); return; }
    const pasted = phoneDigits(text);
    if (!pasted) { toast.info('لا تحتوي الحافظة على رقم.'); return; }
    setForm((f) => ({ ...f, phone: pasted }));
    document.getElementById('nr-phone')?.focus();
  };
  const toggleProblem = (p: string) => setForm((f) => {
    const parts = splitProblems(f.problem);
    const next = parts.includes(p) ? parts.filter((x) => x !== p) : [...parts, p];
    return { ...f, problem: next.join(SEP) };
  });
  const chosenProblems = splitProblems(form.problem);

  const set = <K extends keyof IntakeForm>(k: K, v: IntakeForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const nameError = showErrors && !form.name.trim() ? 'اسم العميل مطلوب' : undefined;

  const addPhotos = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const room = Math.max(0, MAX_PHOTOS - photos.length);
    const picked = Array.from(files);
    if (picked.length > room) {   // the system picker cannot cap the selection: say so plainly, add only what fits
      toast.error(room === 0 ? `الحد الأقصى ${MAX_PHOTOS} صور` : `الحد الأقصى ${MAX_PHOTOS} صور. تمت إضافة أول ${room} فقط`);
    }
    for (const f of picked.slice(0, room)) {
      try { const b64 = await compressImage(f); setPhotos((p) => (p.length >= MAX_PHOTOS ? p : [...p, b64])); }
      catch { toast.error('تعذّر قراءة الصورة'); }
    }
  };
  const nameOk = (): boolean => { setShowErrors(true); if (!form.name.trim()) { toast.error('اسم العميل مطلوب'); return false; } return true; };
  const submit = () => {
    setShowErrors(true);
    if (!form.name.trim()) { toast.error('اسم العميل مطلوب'); return; }
    if (digits.length >= MIN_LOOKUP_DIGITS && digits === debouncedDigits && lookup.isFetching) { toast.info('جارٍ البحث عن رقم الهاتف…'); return; }
    const phone = form.phone.trim() ? digits || form.phone.trim() : '';
    const payload: CreateRepairInput = {
      customer: linkedIntact && linked ? { id: linked.id } : match ? { id: match.id } : { name: form.name.trim(), ...(phone ? { phone } : {}) },
      deviceType: 'موبايل',
      deviceModel: form.deviceModel.trim() || null,
      problem: form.problem.trim() || null,
      status: 'in_repair',
      notes: form.notes.trim() || null,
      // optional deposit: empty means nothing was paid; the price is never used to fill it (there is no price at intake)
      ...(form.deposit && form.deposit > 0 ? { paidNow: form.deposit } : {}),
    };
    create.mutate(payload);
  };


  const registered = match ?? (linkedIntact ? linked : null);
  const steps: WizardStep[] = [
    {
      id: 'phone', label: 'رقم الهاتف', heading: 'رقم هاتف العميل', hint: 'أدخل الرقم أولًا؛ إذا كان العميل مسجلًا سيظهر اسمه تلقائيًا.',
      enterHint: 'next',
      body: (
        <div className="flex gap-2">
          <Input id="nr-phone" dir="ltr" inputMode="tel" autoComplete="off" className="text-right" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
          <Button type="button" variant="outline" onClick={pastePhone} title="لصق الرقم المنسوخ" aria-label="لصق الرقم المنسوخ" className="h-11 shrink-0 gap-1.5"><ClipboardPaste className="size-4" aria-hidden />لصق</Button>
        </div>
      ),
      pinned: registered
        ? <p data-registered className="rounded-lg bg-success-soft px-3 py-2 text-sm font-semibold text-success">✓ عميل مسجَّل: {registered.name}</p>
        : digits.length >= MIN_LOOKUP_DIGITS ? <p className="text-sm text-muted">{lookup.isFetching ? 'جارٍ البحث…' : 'العميل غير مسجل بهذا الرقم. أدخل اسمه في الخطوة التالية.'}</p> : undefined,
    },
    {
      id: 'name', label: 'اسم العميل', heading: 'اسم العميل', hint: registered ? 'العميل مسجل بهذا الرقم، لذلك تم تخطي إدخال الاسم.' : 'أدخل اسم العميل.',
      enterHint: 'next', validate: nameOk,
      body: (
        <div className="space-y-2">
          <Input id="nr-name" aria-label="اسم العميل" aria-invalid={!!nameError} readOnly={!!match || linkedIntact} value={form.name} onChange={(e) => set('name', e.target.value)} />
          {nameError && <p role="alert" className="text-xs text-danger">{nameError}</p>}
          {linkedIntact && <button type="button" onClick={() => { otherCustomer(); setStep(0); }} className="text-sm font-semibold text-primary">عميل آخر؟</button>}
          {form.phone.trim() && <p className="text-xs text-muted" dir="ltr">{digits || form.phone}</p>}
        </div>
      ),
    },
    {
      id: 'model', label: 'موديل الجهاز', heading: 'موديل الجهاز', hint: 'أدخل الموديل كما هو مكتوب على الجهاز (اختياري).', enterHint: 'next',
      body: <Input id="nr-model" dir="ltr" lang="en" autoCapitalize="words" autoComplete="off" aria-label="موديل الجهاز" className="text-start" inputMode="text" value={form.deviceModel} onChange={(e) => set('deviceModel', e.target.value)} />,
    },
    {
      id: 'problem', label: 'العطل', heading: 'ما العطل؟', hint: 'اختر من القائمة أو اكتبه بنفسك. يمكن تحديده بعد الفحص.', enterHint: 'done',
      body: (
        <div className="space-y-3">
          <div aria-label="أعطال شائعة" className="flex flex-wrap gap-1.5">
            {COMMON_PROBLEMS.map((p) => {
              const on = chosenProblems.includes(p);
              return (
                <button key={p} type="button" aria-pressed={on} onClick={() => toggleProblem(p)}
                  className={cn('rounded-full border px-3 py-1.5 text-sm font-semibold transition-colors', on ? 'border-primary bg-primary text-white' : 'border-border bg-card text-foreground')}>{p}</button>
              );
            })}
          </div>
          <Input id="nr-problem" aria-label="العطل" autoComplete="off" value={form.problem} onChange={(e) => set('problem', e.target.value)} placeholder="العطل (اكتب أو اختر)" />
        </div>
      ),
    },
    {
      id: 'deposit', label: 'العربون', heading: 'عربون مستلم الآن؟', enterHint: 'next', skip: { label: 'تخطّي', run: () => set('deposit', null) },
      hint: 'اختياري. إذا دفع العميل جزءًا مقدمًا فأدخله. السعر غير معروف بعد، وسيُخصم المبلغ من الحساب عند تجهيز الجهاز.',
      body: (
        <div className="space-y-3">
          <Field label="العربون (ج.م)" htmlFor="nr-deposit"><MoneyInput id="nr-deposit" value={form.deposit} onChange={(v) => set('deposit', v)} /></Field>
          <p className="text-xs text-muted">يُسجل كدفعة «عربون عند الاستلام» فور حفظ العملية. تُدخل المبلغ بنفسك دائمًا، ولا يوضع أي سعر تلقائيًا.</p>
        </div>
      ),
    },
    {
      id: 'review', label: photosOn ? 'الصور والمراجعة' : 'المراجعة', heading: photosOn ? 'صور الجهاز (اختياري)' : 'مراجعة', finish: true, finishLabel: 'حفظ العملية',
      hint: photosOn ? 'حتى ٤ صور اختيارية لحالة الجهاز عند الاستلام. لا تدخل في النسخة الاحتياطية وتُحذف بعد ٣٠ يومًا من التسليم' : undefined,
      body: (
        <div className="space-y-3">
          {photosOn && (
            <>
              <input ref={cameraInput} type="file" accept="image/*" capture="environment" className="hidden" aria-label="التقاط صورة" onChange={(e) => { void addPhotos(e.target.files); e.target.value = ''; }} />
              <input ref={galleryInput} type="file" accept="image/*" multiple className="hidden" aria-label="اختيار صورة من المعرض" onChange={(e) => { void addPhotos(e.target.files); e.target.value = ''; }} />
              <div className="grid grid-cols-2 gap-2">
                {photos.map((p, i) => (
                  <div key={i} data-photo-thumb className="relative aspect-[4/3] overflow-hidden rounded-lg border border-border">
                    <img src={`data:image/jpeg;base64,${p}`} alt={`صورة ${i + 1}`} className="size-full object-cover" />
                    <button type="button" aria-label="حذف الصورة" onClick={() => setPhotos((x) => x.filter((_, j) => j !== i))} className="absolute start-1 top-1 rounded-full bg-black/60 p-1 text-white"><X size={14} /></button>
                  </div>
                ))}
                {photos.length < MAX_PHOTOS && (
                  <>
                    <button type="button" data-photo-camera onClick={() => cameraInput.current?.click()} className="flex aspect-[4/3] flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-border text-sm font-semibold text-primary"><Camera size={22} />التقاط صورة</button>
                    <button type="button" data-photo-gallery onClick={() => galleryInput.current?.click()} className="flex aspect-[4/3] flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-border text-sm font-semibold text-primary"><ImageIcon size={22} />من المعرض</button>
                  </>
                )}
              </div>
            </>
          )}
          <dl className="divide-y divide-border rounded-lg border border-border text-sm">
            {([['العميل', form.name], ['الهاتف', form.phone ? (digits || form.phone) : ''], ['الجهاز', form.deviceModel], ['العطل', form.problem], ['العربون', form.deposit && form.deposit > 0 ? formatEgp(form.deposit) : '']] as const).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3 px-3 py-2"><dt className="text-muted">{k}</dt><dd className="font-semibold" dir="auto">{v || '—'}</dd></div>
            ))}
          </dl>
          {showNotes
            ? <Field label="ملاحظات" htmlFor="nr-notes"><Textarea id="nr-notes" rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
            : <button type="button" onClick={() => setShowNotes(true)} className="text-sm font-semibold text-primary">+ إضافة ملاحظة</button>}
        </div>
      ),
    },
  ];

  return (
    <WizardShell open={open} onClose={() => onOpenChange(false)} title="استلام جهاز جديد" steps={steps} step={step} onStepChange={setStep}
      onFinish={submit} pending={create.isPending || savingPhotos} />
  );
}
