import { PERSONAL_ANDROID } from '@/lib/personalEdition';
import { customerError } from '@/lib/customerMessage';
import { requireShopIdentity } from '@shared/shopName';
import { MessageCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Share } from '@capacitor/share';
import { toast } from 'sonner';
import { isAndroidApp } from '@/lib/isAndroid';
import { shareShortagesPdf } from '@/lib/shortagesPdf';
import { isShareCancel } from '@/lib/shareHtml';
import { fetchAllShortages } from '@/api/inventory';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { waNumber } from '@/lib/whatsapp';
import { useSettings } from '@/modules/settings/hooks/useSettings';
import { useCategories } from '../hooks/useInventory';
import { buildShortagesHtml, groupShortages, shortagesFileName, shortagesPlainText, shortagesWhatsAppText } from '../lib/shortagesReport';
import { FeatureLockedBanner, useFeatureLocked } from '@/modules/license/components/FeatureLocked';
import { requireFeature } from '@/modules/license/lib/entitlement';

const PHONE_KEY = 'ms.reportWhatsAppPhone';   // the same remembered number as the monthly report
const remembered = (): string => { try { return window.localStorage.getItem(PHONE_KEY) ?? ''; } catch { return ''; } };

/** Same flow as the monthly report: optional number, PDF saved + copied, WhatsApp opens with a short message, the owner presses Ctrl+V and send. */
export function SendShortagesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [phone, setPhone] = useState(remembered);
  const [busy, setBusy] = useState(false);
  const [showError, setShowError] = useState(false);
  const settings = useSettings();
  const cats = useCategories();
  const exportLocked = useFeatureLocked('export');
  const whatsappLocked = useFeatureLocked('whatsapp');
  const typed = phone.trim() !== '';
  const number = waNumber(phone);
  const invalid = typed && number === null;
  // Android: the report is plain text (no PDF reader needed): shown here, copied or shared as text
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !isAndroidApp()) return;
    let live = true; setText(null);
    void fetchAllShortages().then((all) => {
      if (!live) return;
      const groups = groupShortages(all, cats.data ?? []);
      setText(groups.length ? shortagesPlainText(groups, settings.data?.shopName ?? '') : '');
    }).catch(() => { if (live) { toast.error('تعذّر تجهيز تقرير النواقص'); setText(''); } });
    return () => { live = false; };
  }, [open, cats.data, settings.data?.shopName]);
  const copyText = async () => {
    if (!text || exportLocked) return;
    try { await navigator.clipboard.writeText(text); toast.success('تم نسخ التقرير'); }
    catch { toast.error('تعذّر النسخ'); }
  };
  const shareText = async () => {
    if (!text || exportLocked) return;
    try { await Share.share({ text }); } catch (e) { if (!isShareCancel(e)) toast.error('تعذّرت المشاركة'); }
  };

  const send = async (mode:'save'|'share'='share') => {
    if (busy) return;
    if(PERSONAL_ANDROID){try{requireShopIdentity(settings.data?.shopName??'');}catch(e){toast.error((e as Error).message);return;}}
    if (invalid) { setShowError(true); return; }
    if (!window.shopShell && !isAndroidApp()) { toast.error('المشاركة غير متاحة في وضع التشغيل الحالي'); return; }
    setBusy(true);
    try {
      await requireFeature('export'); if (!isAndroidApp()) await requireFeature('whatsapp');
      const shop = { name: settings.data?.shopName ?? '', phone: settings.data?.shopPhone ?? '', address: settings.data?.shopAddress ?? '' };
      const groups = groupShortages(await fetchAllShortages(), cats.data ?? []);
      if (groups.length === 0) { toast.success('لا توجد نواقص في المخزون الآن.'); onOpenChange(false); return; }
      const now = new Date();
      if (isAndroidApp()) {
        if(mode==='share')toast('اختر التطبيق والمحادثة من قائمة المشاركة.');
        const saved=await shareShortagesPdf(groups, shop, now,mode);if(mode==='save')toast(saved?'تم حفظ تقرير النواقص والتحقق منه':'تم إلغاء الحفظ');
        onOpenChange(false);
        return;
      }
      const r = await window.shopShell!.sendReportWhatsApp(buildShortagesHtml(groups, shop, now), shortagesFileName(now), number, shortagesWhatsAppText(groups, shop.name));
      try { if (typed) window.localStorage.setItem(PHONE_KEY, phone.trim()); } catch { /* remembering the number is a convenience only */ }
      toast.success(r.copied ? 'تم نسخ الملف. افتح المحادثة واضغط Ctrl+V ثم إرسال.' : 'تم حفظ الملف وفتح مكانه. اسحبه إلى محادثة واتساب.', { duration: 9000 });
      onOpenChange(false);
    } catch (e) {
      toast.error(customerError(e, 'تعذّر إرسال تقرير النواقص'));
    } finally { setBusy(false); }
  };

  return (
    <DialogShell
      open={open} onOpenChange={onOpenChange} size="md"
      title={<span className="flex items-center gap-2"><MessageCircle size={18} aria-hidden="true" />{isAndroidApp() ? 'تقرير النواقص' : 'إرسال تقرير النواقص على واتساب'}</span>}
      description="النافد والمنخفض مقسّم حسب التصنيف (شاشات، فلاتات، بطاريات…)"
      footer={isAndroidApp() ? <>
        <Button onClick={() => void shareText()} disabled={!text || exportLocked}>مشاركة كنص</Button>
        <Button variant="outline" onClick={() => void copyText()} disabled={!text || exportLocked}>نسخ</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إغلاق</Button>
      </> : <>
        <Button onClick={() => void send()} disabled={busy || exportLocked || whatsappLocked}>{busy ? 'جارٍ تجهيز التقرير…' : 'تجهيز وإرسال'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}
    >
      {(exportLocked || whatsappLocked) && <div className="mb-3 flex justify-center"><FeatureLockedBanner /></div>}
      {isAndroidApp() ? (
        <div className="space-y-3">
          {text === null ? <p className="text-sm text-muted">جارٍ تجهيز التقرير…</p>
            : text === '' ? <p className="text-sm text-muted">لا توجد نواقص في المخزون الآن.</p>
            : <textarea readOnly aria-label="نص تقرير النواقص" data-shortages-text className="h-72 w-full rounded-lg border border-border bg-surface p-3 text-sm leading-6" value={text} />}
          <p className="text-xs text-muted">نص عادي جاهز للصق في واتساب: سطر لكل صنف بالكمية المطلوبة.</p>
        </div>
      ) : null}
      {isAndroidApp() ? null : (
      <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); void send(); }}>
        {!isAndroidApp() && <Field label="رقم واتساب (اختياري)" htmlFor="sh-phone" error={showError && invalid ? 'الرقم غير صالح' : undefined} hint="اتركه فارغًا إذا أردت اختيار المحادثة بنفسك.">
          <Input id="sh-phone" autoFocus dir="ltr" inputMode="tel" className="text-right" placeholder="01xxxxxxxxx" aria-invalid={showError && invalid} value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>}
        {PERSONAL_ANDROID&&!settings.data?.shopName.trim()&&<p role="alert" className="text-sm text-warning">أدخل اسم محلك في الإعدادات أولًا ليظهر على التقرير.</p>}
        <ol className="list-decimal space-y-1 rounded-lg bg-info-soft px-6 py-3 text-sm text-info">
          {isAndroidApp() ? <>
            <li>بنجهّز التقرير كملف PDF حقيقي قابل للفتح.</li>
            <li>اختر واتساب من قائمة المشاركة ثم المحادثة المطلوبة.</li>
            <li>راجع الملف وأكمل الإرسال بنفسك؛ إغلاق المشاركة لا يؤكد إرساله.</li>
          </> : <><li>بنحفظ التقرير PDF في «المستندات ← تقارير FixManager».</li>
          <li>سيفتح واتساب والرسالة جاهزة.</li>
          <li>اضغط <b dir="ltr">Ctrl+V</b> في المحادثة لإضافة الملف، ثم اضغط إرسال.</li></>}
        </ol>
      </form>)}
    </DialogShell>
  );
}
