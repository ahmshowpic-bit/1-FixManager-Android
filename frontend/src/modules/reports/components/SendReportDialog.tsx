import { PERSONAL_ANDROID } from '@/lib/personalEdition';
import { customerError } from '@/lib/customerMessage';
import { requireShopIdentity } from '@shared/shopName';
import type { ReportSummary } from '@shared/types/reports';
import { MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { isAndroidApp } from '@/lib/isAndroid';
import { outputPerformancePdf } from '../lib/androidReportPdf';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { waNumber } from '@/lib/whatsapp';
import { buildReportHtml, reportFileName, reportWhatsAppText, type ReportShop } from '../lib/reportHtml';
import { FeatureLockedBanner, useFeatureLocked } from '@/modules/license/components/FeatureLocked';
import { requireFeature } from '@/modules/license/lib/entitlement';

const PHONE_KEY = 'ms.reportWhatsAppPhone';
const remembered = (): string => { try { return window.localStorage.getItem(PHONE_KEY) ?? ''; } catch { return ''; } };

/**
 * Send the report on WhatsApp. The number is optional (empty = WhatsApp opens and the owner picks the chat). The program never sends
 * anything by itself: it saves the PDF, puts the file on the clipboard and opens the chat with a short message typed; the owner presses
 * Ctrl+V (attach) and send.
 */
export function SendReportDialog({ open, onOpenChange, report, shop }: { open: boolean; onOpenChange: (o: boolean) => void; report: ReportSummary; shop: ReportShop }) {
  const [phone, setPhone] = useState(remembered);
  const [busy, setBusy] = useState(false);
  const [showError, setShowError] = useState(false);
  const sendLocked = useFeatureLocked('whatsapp') || useFeatureLocked('export');
  const typed = phone.trim() !== '';
  const number = waNumber(phone);
  const invalid = typed && number === null;

  const send = async () => {
    if (busy) return;
    if(PERSONAL_ANDROID){try{requireShopIdentity(shop.name);}catch(e){toast.error((e as Error).message);return;}}
    if (invalid) { setShowError(true); return; }
    if (!window.shopShell && !isAndroidApp()) { toast.error('المشاركة غير متاحة في وضع التشغيل الحالي'); return; }
    setBusy(true);
    try {
      await requireFeature('whatsapp'); await requireFeature('export');
      if (isAndroidApp()) {
        toast('ستفتح قائمة المشاركة. اختر واتساب ثم المحادثة المطلوبة.', { duration: 6000 });
        await outputPerformancePdf(report,shop,'share');
        onOpenChange(false);
        return;
      }
      const r = await window.shopShell!.sendReportWhatsApp(buildReportHtml(report, shop), reportFileName(report), number, reportWhatsAppText(report, shop.name));
      try { if (typed) window.localStorage.setItem(PHONE_KEY, phone.trim()); } catch { /* remembering the number is a convenience only */ }
      toast.success(r.copied ? 'تم نسخ الملف. افتح المحادثة واضغط Ctrl+V ثم إرسال.' : 'تم حفظ الملف وفتح مكانه. اسحبه إلى محادثة واتساب.', { duration: 9000 });
      onOpenChange(false);
    } catch (e) {
      toast.error(customerError(e, 'تعذّر إرسال التقرير'));
    } finally { setBusy(false); }
  };

  return (
    <DialogShell
      open={open} onOpenChange={onOpenChange} size="md"
      title={<span className="flex items-center gap-2"><MessageCircle size={18} aria-hidden="true" />إرسال التقرير على واتساب</span>}
      description={isAndroidApp() ? "هيتجهّز ملف PDF وتفتح قائمة المشاركة لاختيار التطبيق والمحادثة" : "هيتجهّز ملف PDF ويتفتح واتساب والرسالة مكتوبة"}
      footer={<>
        <Button onClick={() => void send()} disabled={busy || sendLocked}>{busy ? 'جارٍ تجهيز التقرير…' : 'تجهيز وإرسال'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}
    >
      {sendLocked && <div className="mb-3 flex justify-center"><FeatureLockedBanner /></div>}
      <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); void send(); }}>
        {!isAndroidApp() && <Field label="رقم واتساب (اختياري)" htmlFor="rp-phone" error={showError && invalid ? 'الرقم غير صالح' : undefined} hint="اتركه فارغًا إذا أردت اختيار المحادثة بنفسك.">
          <Input id="rp-phone" autoFocus dir="ltr" inputMode="tel" className="text-right" placeholder="01xxxxxxxxx" aria-invalid={showError && invalid} value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>}
        <ol className="list-decimal space-y-1 rounded-lg bg-info-soft px-6 py-3 text-sm text-info">
          {isAndroidApp() ? <>
            <li>بنجهّز التقرير كملف PDF منظم. راجع بيانات الحسابات قبل المشاركة.</li>
            <li>اختر واتساب من قائمة المشاركة ثم المحادثة المطلوبة.</li>
            <li>راجع الملف وأكمل الإرسال بنفسك؛ إغلاق المشاركة لا يؤكد إرساله.</li>
          </> : <><li>بنحفظ التقرير PDF في «المستندات ← تقارير FixManager».</li>
          <li>سيفتح واتساب والرسالة جاهزة.</li>
          <li>اضغط <b dir="ltr">Ctrl+V</b> في المحادثة لإضافة الملف، ثم اضغط إرسال.</li></>}
        </ol>
      </form>
    </DialogShell>
  );
}
