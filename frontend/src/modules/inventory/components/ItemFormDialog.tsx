import { ITEM_CONDITION_LABEL, ITEM_ORIGIN_LABEL, type ItemCondition, type ItemOrigin } from '@shared/types/enums';
import type { InventoryItem } from '@shared/types/inventory';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { inventoryApi } from '@/api/inventory';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { WizardShell, type WizardStep } from '@/components/WizardShell';
import { Field, Input, Textarea } from '@/components/ui/input';
import { formatEgp } from '@/lib/money';
import { useDebounced } from '@/modules/devices/hooks/useDebounced';
import { useBrands, useCategories, useInventoryWrite, useModelSuggestions } from '../hooks/useInventory';
import {
  addModel, emptyItemForm, findDuplicates, formFromItem, priceWithMargin, sameNameOtherBrands, SCREEN_TYPES, suggestName, toCreatePayload, toUpdatePayload, validateItemForm,
  type ItemFormErrors, type ItemFormState,
} from '../lib/itemForm';
import { BrandSelect } from './BrandSelect';
import { ChoiceChips, SuggestionChips } from './ChoiceChips';

const LAST_CATEGORY: { id: number | null } = { id: null };      // remembered while the app is open: the next new item starts in the same category

/** Create (item = null) or edit. The essentials come first; everything else sits under "more details". Quantity changes only by purchase / stocktaking. */
export function ItemFormDialog({ open, onOpenChange, item }: { open: boolean; onOpenChange: (o: boolean) => void; item: InventoryItem | null }) {
  return open ? <Inner key={item?.id ?? 'new'} onOpenChange={onOpenChange} item={item} /> : null;
}

function Inner({ onOpenChange, item }: { onOpenChange: (o: boolean) => void; item: InventoryItem | null }) {
  const editing = item !== null;
  const cats = useCategories();
  const brands = useBrands();
  const [f, setF] = useState<ItemFormState>(() => (item ? formFromItem(item) : emptyItemForm(LAST_CATEGORY.id)));
  const [errors, setErrors] = useState<ItemFormErrors>({});
  const [more, setMore] = useState(editing);
  const [step, setStep] = useState(0);
  const [modelText, setModelText] = useState('');
  const modelInput = useRef<HTMLInputElement>(null);
  const modelComposing = useRef(false);
  const set = <K extends keyof ItemFormState>(k: K, v: ItemFormState[K]) => setF((p) => ({ ...p, [k]: v }));

  const categories = cats.data ?? [];
  const category = categories.find((c) => c.id === f.categoryId);
  const isScreen = category?.isScreen ?? false;

  // ready-made help: model suggestions while typing, a name built from the choices, and look-alikes already in stock
  const modelQ = useDebounced(modelText, 200);
  const modelSug = useModelSuggestions(modelQ);
  const nameSuggestion = suggestName(category?.name, f);
  const nameQ = useDebounced(f.name.trim(), 300);
  const similar = useQuery({
    queryKey: ['inventory', 'similar', nameQ, f.categoryId], enabled: !editing && nameQ.length >= 2 && f.categoryId !== null,
    queryFn: () => inventoryApi.searchItems({ q: nameQ, ...(f.categoryId !== null ? { categoryId: f.categoryId } : {}), limit: 30 }),
  });
  // a duplicate = same company + same category + same name. A17 of SAMSUNG is not A17 of OPPO.
  const duplicates = findDuplicates(similar.data ?? [], f);
  const otherBrands = f.brand.trim() ? [] : sameNameOtherBrands(similar.data ?? [], f);

  const save = useInventoryWrite(
    (v: { form: ItemFormState }) => (editing ? inventoryApi.update(item.id, toUpdatePayload(v.form, isScreen)) : inventoryApi.create(toCreatePayload(v.form, isScreen))),
    (r) => { toast.success(editing ? `تم تعديل «${r.name}»` : `تمت إضافة «${r.name}»`); onOpenChange(false); },
  );

  const commitModel = (raw = modelText) => {
    if (modelComposing.current) return;
    if (raw.trim()) { setF(p => ({ ...p, models: addModel(p.models, raw) })); setModelText(''); }
    requestAnimationFrame(() => modelInput.current?.focus({ preventScroll: true }));
  };
  const submit = () => {
    const form = modelText.trim() ? { ...f, models: addModel(f.models, modelText) } : f;
    const e = validateItemForm(form, editing ? 'edit' : 'create');
    setErrors(e);
    if (Object.keys(e).length) {
      if (e.minQuantity || e.openingQuantity) setMore(true);
      if (!editing) setStep(e.categoryId ? 0 : e.name ? 1 : e.purchasePrice || e.sellPrice || e.openingQuantity ? 2 : 3);
      return;
    }
    if (form.categoryId !== null) LAST_CATEGORY.id = form.categoryId;
    save.mutate({ form });
  };

  const margins = f.purchasePrice !== null && f.purchasePrice > 0;
  const modelChips = (modelSug.data ?? []).filter((m) => !f.models.some((x) => x.toLowerCase() === m.name.toLowerCase())).slice(0, 8);


  /** Shows only the errors of the fields on the current step (the later steps stay clean until the owner gets there). */
  const stepErrors = (keys: Array<keyof ItemFormErrors>): boolean => {
    const e = validateItemForm(f, 'create');
    const mine: ItemFormErrors = {};
    for (const k of keys) if (e[k]) (mine as Record<string, string>)[k] = e[k] as string;
    setErrors(mine);
    return Object.keys(mine).length === 0;
  };
  const nameField = (
    <Field label="اسم الصنف" htmlFor="it-name" required error={errors.name}>
      <Input id="it-name" data-autofocus autoFocus={editing} value={f.name} aria-invalid={!!errors.name} onChange={(e) => set('name', e.target.value)} placeholder="مثال: شاشة Honor X6A" />
      {!f.name.trim() && nameSuggestion && (
        <SuggestionChips label="اقتراح الاسم" items={[{ key: 's', label: nameSuggestion, hint: 'استخدمه' }]} onPick={() => set('name', nameSuggestion)} />
      )}
    </Field>
  );
  const brandField = (
    <Field label="الشركة" htmlFor="it-brand" hint="اختر الشركة ليتأكد البرنامج أنك لا تكرر صنفاً موجوداً">
      <BrandSelect id="it-brand" value={f.brand} onChange={(b) => set('brand', b)} stored={brands.data ?? []} />
    </Field>
  );
  const duplicateNotes = (
    <>
      {duplicates.length > 0 && (
        <p role="alert" data-item-duplicate className="rounded-lg bg-warning-soft px-3 py-2 text-xs leading-6 text-warning">
          ⚠ هذا الصنف موجود بالفعل بنفس الشركة والتصنيف: {duplicates.map((d) => `${d.name} (الكمية ${d.quantity})`).join(' ، ')}. لزيادة الكمية استخدم «شراء» بدل صنف جديد.
        </p>
      )}
      {otherBrands.length > 0 && (
        <p className="rounded-lg bg-background px-3 py-2 text-xs leading-6 text-muted">
          يوجد بنفس الاسم لشركات أخرى: {otherBrands.slice(0, 4).map((d) => `${d.brand ?? 'بدون شركة'}`).join(' ، ')}. اختر الشركة للتأكد من عدم التكرار.
        </p>
      )}
    </>
  );
  const marginChips = margins && (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">جملة +
      {[20, 30, 50].map((p) => (
        <button key={p} type="button" onClick={() => set('sellPrice', priceWithMargin(f.purchasePrice as number, p))} className="rounded-full border border-border px-3 py-1.5 font-semibold">{p}%</button>
      ))}
    </div>
  );
  const marginNote = f.purchasePrice !== null && f.sellPrice !== null && f.sellPrice > 0
    ? (() => { const m = f.sellPrice - (f.purchasePrice ?? 0); return <p data-item-margin className={`rounded-lg px-3 py-2 text-sm font-bold ${m >= 0 ? 'bg-success-soft text-success' : 'bg-danger-soft text-danger'}`}>هامش الربح: {formatEgp(m)}{f.purchasePrice ? ` (${Math.round((m / f.sellPrice) * 100)}%)` : ''}</p>; })()
    : undefined;
  const extras = (
    <div className="space-y-5">
      <Field label="الموديلات المتوافقة" htmlFor="it-models" hint="اكتب الموديل واضغط إضافة موديل. يمكنك إضافة أكثر من موديل بالتتابع.">
        {f.models.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {f.models.map((m) => (
              <span key={m} className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary">
                {m}<button type="button" aria-label={`إزالة ${m}`} onClick={() => set('models', f.models.filter((x) => x !== m))}><X size={12} /></button>
              </span>
            ))}
          </div>
        )}
        <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
          <Input ref={modelInput} id="it-models" enterKeyHint="enter" autoComplete="off" autoCapitalize="off" autoCorrect="off" value={modelText} onChange={(e) => setModelText(e.target.value)}
            onCompositionStart={() => { modelComposing.current = true; }} onCompositionEnd={() => { modelComposing.current = false; }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || modelComposing.current || e.keyCode === 229) return;
              if (e.key === 'Enter' && !modelText.trim()) return;   // nothing typed: let the wizard take Enter as «التالي»
              if (e.key === 'Enter' || e.key === ',' || e.key === '،' || (e.key === 'Tab' && !e.shiftKey && !!modelText.trim())) { e.preventDefault(); e.stopPropagation(); commitModel(); }
            }} placeholder="A12 ، Note 8 …" />
          <Button id="it-model-add" variant="soft" className="min-h-11 h-auto whitespace-normal py-2" disabled={!modelText.trim()} onPointerDown={e => e.preventDefault()} onClick={() => commitModel()}>إضافة موديل</Button>
        </div>
        <SuggestionChips label="موديلات مقترحة" onPick={(k) => commitModel(String(k))} items={modelChips.map((m) => ({ key: m.name, label: m.name }))} />
      </Field>

      {isScreen && (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5"><div className="text-sm font-semibold">نوع الشاشة</div>
            <ChoiceChips label="نوع الشاشة" clearable value={f.screenType || null} options={SCREEN_TYPES.map((t) => ({ value: t, label: t }))} onChange={(v) => set('screenType', v ?? '')} />
          </div>
          <div className="space-y-1.5"><div className="text-sm font-semibold">الإطار</div>
            <ChoiceChips label="الإطار" clearable value={f.hasFrame || null} options={[{ value: 'yes', label: 'بإطار' }, { value: 'no', label: 'بدون إطار' }]} onChange={(v) => set('hasFrame', v ?? '')} />
          </div>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5"><div className="text-sm font-semibold">الحالة</div>
          <ChoiceChips label="الحالة" value={f.condition} options={(Object.keys(ITEM_CONDITION_LABEL) as ItemCondition[]).map((c) => ({ value: c, label: ITEM_CONDITION_LABEL[c] }))} onChange={(v) => v && set('condition', v)} />
        </div>
        <div className="space-y-1.5"><div className="text-sm font-semibold">الأصل</div>
          <ChoiceChips label="الأصل" clearable value={f.origin || null} options={(Object.keys(ITEM_ORIGIN_LABEL) as ItemOrigin[]).map((o) => ({ value: o, label: ITEM_ORIGIN_LABEL[o] }))} onChange={(v) => set('origin', v ?? '')} />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="الحد الأدنى للتنبيه" htmlFor="it-min" error={errors.minQuantity} hint="يظهر «منخفض» عند هذه الكمية أو أقل">
          <Input id="it-min" inputMode="numeric" dir="ltr" className="text-right" value={f.minQuantity} onChange={(e) => set('minQuantity', e.target.value)} />
        </Field>
        <Field label="الكود الداخلي" htmlFor="it-code" hint="اختياري، ولا يتكرر"><Input id="it-code" dir="ltr" className="text-right" value={f.internalCode} onChange={(e) => set('internalCode', e.target.value)} /></Field>
      </div>
      <Field label="ملاحظات" htmlFor="it-notes"><Textarea id="it-notes" value={f.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
    </div>
  );

  if (!editing) {
    const brandName = f.brand.trim();
    const steps: WizardStep[] = [
      {
        id: 'category', label: 'التصنيف', heading: 'التصنيف', hint: 'اختر نوع الصنف', canNext: f.categoryId !== null, blockedNote: 'اختر التصنيف للمتابعة',
        body: <ChoiceChips label="التصنيف" value={f.categoryId} options={categories.map((c) => ({ value: c.id, label: c.name }))} onChange={(v) => set('categoryId', v)} />,
      },
      {
        id: 'name', label: 'الاسم والشركة', heading: 'اسم الصنف والشركة', hint: 'اختر الشركة أولاً ليتأكد البرنامج أنك لا تكرر صنفاً موجوداً', enterHint: 'next',
        validate: () => stepErrors(['name']),
        pinned: duplicates.length > 0 || otherBrands.length > 0 ? duplicateNotes : undefined,
        body: <div className="space-y-4">{brandField}{nameField}</div>,
      },
      {
        id: 'prices', label: 'الأسعار', heading: 'الأسعار', hint: 'سعر الجملة وسعر البيع مطلوبان. نسب الربح الجاهزة تظهر فوق سعر البيع', enterHint: 'next',
        validate: () => stepErrors(['purchasePrice', 'sellPrice', 'openingQuantity']),
        pinned: <div className="space-y-1.5">{marginChips}{marginNote}</div>,
        body: (
          <div className="space-y-4">
            <Field label="سعر الجملة (ج.م)" htmlFor="it-cost" required error={errors.purchasePrice}><MoneyInput id="it-cost" value={f.purchasePrice} onChange={(v) => set('purchasePrice', v)} /></Field>
            <Field label="الكمية الموجودة الآن" htmlFor="it-open" error={errors.openingQuantity} hint="رصيد افتتاحي، لا يُخصم من الدرج">
              <Input id="it-open" inputMode="numeric" dir="ltr" className="text-right" value={f.openingQuantity} onChange={(e) => set('openingQuantity', e.target.value)} placeholder="0" />
            </Field>
            <Field label="سعر البيع (ج.م)" htmlFor="it-sell" required error={errors.sellPrice}><MoneyInput id="it-sell" value={f.sellPrice} onChange={(v) => set('sellPrice', v)} /></Field>
          </div>
        ),
      },
      {
        id: 'extras', label: 'تفاصيل إضافية (اختيارية)', heading: 'تفاصيل إضافية', hint: 'كلها اختيارية. يمكنك تخطّيها وإضافتها لاحقًا بالتعديل', skip: { label: 'تخطي ›' }, enterHint: 'next',
        body: extras,
      },
      {
        id: 'review', label: 'المراجعة', heading: 'مراجعة وإضافة', hint: 'راجع البيانات ثم اضغط إضافة الصنف. للتعديل اضغط رجوع', finish: true, finishLabel: 'إضافة الصنف',
        body: (
          <dl className="divide-y divide-border rounded-lg border border-border text-sm">
            {([
              ['التصنيف', category?.name ?? ''], ['الاسم', f.name], ['الشركة', brandName], ['سعر الجملة', f.purchasePrice !== null ? formatEgp(f.purchasePrice) : ''], ['سعر البيع', f.sellPrice !== null ? formatEgp(f.sellPrice) : ''],
              ['الكمية الآن', f.openingQuantity || '0'], ['الموديلات', f.models.join(' ، ')], ...(isScreen ? [['نوع الشاشة', [f.screenType, f.hasFrame === 'yes' ? 'بإطار' : f.hasFrame === 'no' ? 'بدون إطار' : ''].filter(Boolean).join(' · ')] as [string, string]] : []),
            ] as Array<[string, string]>).map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3 px-3 py-2"><dt className="text-muted">{k}</dt><dd className="font-semibold" dir="auto">{v || '—'}</dd></div>
            ))}
          </dl>
        ),
      },
    ];
    return <WizardShell open onClose={() => onOpenChange(false)} title="صنف جديد" steps={steps} step={step} onStepChange={setStep} onFinish={submit} pending={save.isPending} />;
  }

  return (
    <DialogShell
      open onOpenChange={onOpenChange} size="lg" title={editing ? `تعديل: ${item.name}` : 'صنف جديد'}
      description={editing ? 'الكمية تتغير فقط بالشراء أو الجرد أو الصيانة' : 'اختر التصنيف والشركة، واكتب الاسم والأسعار، وهذا يكفي. الباقي اختياري.'}
      footer={<>
        <Button disabled={save.isPending} onClick={submit}>{save.isPending ? 'جارٍ الحفظ…' : editing ? 'حفظ التعديلات' : 'إضافة الصنف'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}
    >
      <div className="space-y-5">
        <div className="space-y-1.5">
          <div className="text-sm font-semibold">التصنيف <span className="text-danger">*</span></div>
          <ChoiceChips label="التصنيف" value={f.categoryId} options={categories.map((c) => ({ value: c.id, label: c.name }))} onChange={(v) => set('categoryId', v)} />
          {errors.categoryId && <p role="alert" className="text-xs text-danger">{errors.categoryId}</p>}
        </div>

        <Field label="اسم الصنف" htmlFor="it-name" required error={errors.name}>
          <Input id="it-name" autoFocus={editing} value={f.name} aria-invalid={!!errors.name} onChange={(e) => set('name', e.target.value)} placeholder="مثال: شاشة Honor X6A" />
          {!f.name.trim() && nameSuggestion && (
            <SuggestionChips label="اقتراح الاسم" items={[{ key: 's', label: nameSuggestion, hint: 'استخدمه' }]} onPick={() => set('name', nameSuggestion)} />
          )}
        </Field>

        <Field label="الشركة" htmlFor="it-brand" hint="اختر الشركة ليتأكد البرنامج أنك لا تكرر صنفاً موجوداً">
          <BrandSelect id="it-brand" value={f.brand} onChange={(b) => set('brand', b)} stored={brands.data ?? []} />
          {duplicates.length > 0 && (
            <p role="alert" className="rounded-lg bg-warning-soft px-3 py-2 text-xs text-warning">
              هذا الصنف موجود بالفعل بنفس الشركة والتصنيف: {duplicates.map((d) => `${d.name} (الكمية ${d.quantity})`).join(' ، ')} — لزيادة الكمية استخدم «شراء» بدل صنف جديد.
            </p>
          )}
          {otherBrands.length > 0 && (
            <p className="rounded-lg bg-background px-3 py-2 text-xs text-muted">
              يوجد بنفس الاسم لشركات أخرى: {otherBrands.slice(0, 4).map((d) => `${d.brand ?? 'بدون شركة'}`).join(' ، ')}. اختر الشركة للتأكد من عدم التكرار.
            </p>
          )}
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="سعر الجملة (ج.م)" htmlFor="it-cost" required error={errors.purchasePrice}>
            <MoneyInput id="it-cost" value={f.purchasePrice} onChange={(v) => set('purchasePrice', v)} />
          </Field>
          <Field label="سعر البيع (ج.م)" htmlFor="it-sell" required error={errors.sellPrice}>
            <MoneyInput id="it-sell" value={f.sellPrice} onChange={(v) => set('sellPrice', v)} />
            {margins && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">جملة +
                {[20, 30, 50].map((p) => (
                  <button key={p} type="button" onClick={() => set('sellPrice', priceWithMargin(f.purchasePrice as number, p))} className="rounded-full border border-border px-2 py-0.5 font-semibold hover:bg-primary-soft">{p}%</button>
                ))}
              </div>
            )}
          </Field>
          {!editing && (
            <Field label="الكمية الموجودة الآن" htmlFor="it-open" error={errors.openingQuantity} hint="رصيد افتتاحي، لا يُخصم من الدرج">
              <Input id="it-open" inputMode="numeric" dir="ltr" className="text-right" value={f.openingQuantity} onChange={(e) => set('openingQuantity', e.target.value)} placeholder="0" />
            </Field>
          )}
        </div>

        <button type="button" onClick={() => setMore((m) => !m)} className="flex w-full items-center justify-between rounded-lg border border-border px-3 py-2 text-sm font-bold hover:bg-background" aria-expanded={more}>
          تفاصيل إضافية (الموديلات المتوافقة، الحالة، الحد الأدنى…)
          {more ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </button>

        {more && (
          <div className="space-y-5">
            <Field label="الموديلات المتوافقة" htmlFor="it-models" hint="اكتب الموديل واضغط إضافة موديل. يمكنك إضافة أكثر من موديل بالتتابع.">
              {f.models.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {f.models.map((m) => (
                    <span key={m} className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary">
                      {m}<button type="button" aria-label={`إزالة ${m}`} onClick={() => set('models', f.models.filter((x) => x !== m))}><X size={12} /></button>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                <Input ref={modelInput} id="it-models" enterKeyHint="enter" autoComplete="off" autoCapitalize="off" autoCorrect="off" value={modelText} onChange={(e) => setModelText(e.target.value)}
                  onCompositionStart={() => { modelComposing.current = true; }} onCompositionEnd={() => { modelComposing.current = false; }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || modelComposing.current || e.keyCode === 229) return;
                    if (e.key === 'Enter' || e.key === ',' || e.key === '،' || (e.key === 'Tab' && !e.shiftKey && !!modelText.trim())) { e.preventDefault(); e.stopPropagation(); commitModel(); }
                  }} placeholder="A12 ، Note 8 …" />
                <Button id="it-model-add" variant="soft" className="min-h-11 h-auto whitespace-normal py-2" disabled={!modelText.trim()} onPointerDown={e => e.preventDefault()} onClick={() => commitModel()}>إضافة موديل</Button>
              </div>
              <SuggestionChips label="موديلات مقترحة" onPick={(k) => commitModel(String(k))} items={modelChips.map((m) => ({ key: m.name, label: m.name }))} />
            </Field>

            {isScreen && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5"><div className="text-sm font-semibold">نوع الشاشة</div>
                  <ChoiceChips label="نوع الشاشة" clearable value={f.screenType || null} options={SCREEN_TYPES.map((t) => ({ value: t, label: t }))} onChange={(v) => set('screenType', v ?? '')} />
                </div>
                <div className="space-y-1.5"><div className="text-sm font-semibold">الإطار</div>
                  <ChoiceChips label="الإطار" clearable value={f.hasFrame || null} options={[{ value: 'yes', label: 'بإطار' }, { value: 'no', label: 'بدون إطار' }]} onChange={(v) => set('hasFrame', v ?? '')} />
                </div>
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5"><div className="text-sm font-semibold">الحالة</div>
                <ChoiceChips label="الحالة" value={f.condition} options={(Object.keys(ITEM_CONDITION_LABEL) as ItemCondition[]).map((c) => ({ value: c, label: ITEM_CONDITION_LABEL[c] }))} onChange={(v) => v && set('condition', v)} />
              </div>
              <div className="space-y-1.5"><div className="text-sm font-semibold">الأصل</div>
                <ChoiceChips label="الأصل" clearable value={f.origin || null} options={(Object.keys(ITEM_ORIGIN_LABEL) as ItemOrigin[]).map((o) => ({ value: o, label: ITEM_ORIGIN_LABEL[o] }))} onChange={(v) => set('origin', v ?? '')} />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="الحد الأدنى للتنبيه" htmlFor="it-min" error={errors.minQuantity} hint="يظهر «منخفض» عند هذه الكمية أو أقل">
                <Input id="it-min" inputMode="numeric" dir="ltr" className="text-right" value={f.minQuantity} onChange={(e) => set('minQuantity', e.target.value)} />
              </Field>
              <Field label="الكود الداخلي" htmlFor="it-code" hint="اختياري، ولا يتكرر"><Input id="it-code" dir="ltr" className="text-right" value={f.internalCode} onChange={(e) => set('internalCode', e.target.value)} /></Field>
            </div>
            <Field label="ملاحظات" htmlFor="it-notes"><Textarea id="it-notes" value={f.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
          </div>
        )}
      </div>
    </DialogShell>
  );
}
