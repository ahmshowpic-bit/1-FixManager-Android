import type { BackupVerification } from '@shared/types/settings';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { formatDateTime } from '@/lib/dates';
import { useSettingsWrite, setKeys } from '../hooks/useSettings';
import { useQueryClient } from '@tanstack/react-query';
import { isAndroidApp } from '@/lib/isAndroid';
import { DriveBackup, driveErrorMessage } from '@/lib/driveBackup';
import { backupPinDigits, validateNewPassword } from '../lib/backupForm';
import { isBackupPin } from '../../../../../shared/backupPin';
import { startDriveBackup } from '@/lib/driveJob';

export type BackupAction = { kind: 'create'; drive?: boolean } | { kind: 'verify'; name: string; platform?: string } | { kind: 'restore'; name: string; platform?: string };

/** One dialog for the three password-protected actions: create a backup, check one, restore one. */
export function BackupActionDialog({ action, onClose }: { action: BackupAction | null; onClose: () => void }) {
  return action ? <Inner key={action.kind + ('name' in action ? action.name : '')} action={action} onClose={onClose} /> : null;
}

function Inner({ action, onClose }: { action: BackupAction; onClose: () => void }) {
  const qc = useQueryClient();
  // Creating a phone backup uses the 4-digit number. Restoring or checking one accepts any password, because a phone
  // backup can also be the safety copy taken before a pulled computer backup, and that one carries the computer password.
  const numericPin = action.kind === 'create' && isAndroidApp() && !('platform' in action && action.platform === 'pc');
  const confirmInput = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [errors, setErrors] = useState<{ password?: string; confirm?: string }>({});
  const [restarting, setRestarting] = useState(false);
  const [verification,setVerification]=useState<BackupVerification|null>(null);

  const refresh = () => { void qc.invalidateQueries({ queryKey: setKeys.backups }); };
  const toDrive = action.kind === 'create' && !!action.drive;
  const create = useSettingsWrite(async (p: string) => {const b=await settingsApi.createBackup(p);refresh();if(toDrive){try{await DriveBackup.backup({name:b.name});}catch(e){throw new Error('النسخة المشفّرة موجودة داخل التطبيق، لكن رفعها إلى Google Drive لم يكتمل. '+driveErrorMessage(e));}return{...b,saved:true};}if(isAndroidApp()){toast('تم إنشاء النسخة المشفّرة داخل التطبيق. اختر مكان حفظها في الملفات');try{const saved=await settingsApi.download(b.name);return{...b,saved};}catch(e){throw new Error('النسخة المشفّرة موجودة داخل التطبيق، لكن الحفظ الخارجي لم يكتمل. استخدم زر حفظ في الملفات لإعادة المحاولة.');}}return{...b,saved:true};}, (b) => { if(toDrive){toast.success('تم حفظ النسخة في Google Drive');refresh();onClose();return;} toast(isAndroidApp()?(b.saved?'تم حفظ النسخة والتحقق منها':'تم إلغاء الحفظ الخارجي؛ النسخة داخل التطبيق موجودة'):'تم إنشاء النسخة الاحتياطية'); refresh(); onClose(); });
  const verify = useSettingsWrite((p: string) => settingsApi.verify((action as { name: string }).name, p), (r) => { setPassword('');if(r.counts)setVerification(r);else {toast.success(`النسخة سليمة وكلمة المرور صحيحة (بتاريخ ${formatDateTime(r.createdAt)})`);onClose();} });
  const restore = useSettingsWrite((p: string) => settingsApi.restore((action as { name: string }).name, p), () => {
    setRestarting(true);
    // Android restores in place (no staged restart): reload the shell so every screen re-reads the swapped data.
    if (isAndroidApp()) setTimeout(() => window.location.reload(), 2500);
  });
  const pending = create.isPending || verify.isPending || restore.isPending;

  const submit = () => {
    if (action.kind === 'create') {
      const e = validateNewPassword(password, confirm, numericPin);
      setErrors(e);
      if (e.password || e.confirm) return;
      if (toDrive) { if (startDriveBackup(password, refresh)) { onClose(); } return; }   // Drive: the dialog closes at once, the upload runs in the background
      create.mutate(password);
    } else if (numericPin && !isBackupPin(password)) setErrors({ password: 'أدخل ٤ أرقام بالضبط' });
    else if (!password) setErrors({ password: 'كلمة المرور مطلوبة' });
    else if (action.kind === 'verify') verify.mutate(password);
    else if (understood) restore.mutate(password);
  };

  if(verification)return <DialogShell open onOpenChange={o=>!o&&onClose()} size="md" title="نتيجة فحص النسخة" footer={<Button onClick={onClose}>إغلاق</Button>}>
    <div className="space-y-3" data-backup-counts>
      <p className="text-sm text-success">النسخة سليمة وكلمة المرور صحيحة.</p>
      <p className="text-sm">تاريخ إنشاء النسخة: {formatDateTime(verification.createdAt)}</p>
      <p className="rounded-lg bg-background p-3 text-sm leading-7">فحص فقط، لم تُستعد النسخة ولم تتغير بيانات البرنامج. الأرقام عدد السجلات وليست أرصدة أو كميات قطع.</p>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 gap-y-2 text-sm" role="table" aria-label="أعداد سجلات النسخة والبرنامج">
        <b role="columnheader">السجلات</b><b role="columnheader">النسخة</b><b role="columnheader">الحالي</b>
        {verification.counts?.map(row=><div key={row.table} role="row" className="contents"><span role="cell" className="break-words">{row.label}</span><span role="cell" dir="ltr">{row.backup??'غير متاح'}</span><span role="cell" dir="ltr">{row.current??'غير متاح'}</span></div>)}
      </div>
      <p className="text-xs text-muted">هذه أعداد الأقسام الموضحة فقط، وليست حكمًا على كل محتوى النسخة. «غير متاح» لا يعني صفرًا. لا تحتاج لإرسال كلمة المرور.</p>
    </div>
  </DialogShell>;
  if (restarting) {
    return (
      <DialogShell open onOpenChange={() => undefined} size="md" title={isAndroidApp() ? 'تمت الاستعادة' : 'جارٍ إعادة تشغيل البرنامج'}>
        <p className="p-2 text-sm leading-7">{isAndroidApp()
          ? 'تمت استعادة النسخة الاحتياطية بنجاح. سيُعاد تحميل التطبيق الآن وستجد بيانات النسخة جاهزة.'
          : 'تم تجهيز الاسترجاع بنجاح. سيُغلق البرنامج ويُفتح من جديد خلال ثوانٍ، وستجد بيانات النسخة الاحتياطية جاهزة. لا تُغلق الجهاز الآن.'}</p>
      </DialogShell>
    );
  }

  const titles = { create: 'نسخة احتياطية جديدة', verify: 'فحص نسخة احتياطية', restore: 'استرجاع نسخة احتياطية' } as const;
  return (
    <DialogShell
      open onOpenChange={(o) => !o && !pending && onClose()} size="md" title={titles[action.kind]}
      description={action.kind === 'create' ? toDrive ? 'تُرفع نسخة مشفّرة برقم تختاره من ٤ أرقام إلى مساحة التطبيق الخاصة في Google Drive.' : numericPin ? 'تُحفظ بياناتك في ملف مشفّر برقم تختاره من ٤ أرقام.' : 'تُحفظ البيانات كلها داخل ملف واحد محمي بكلمة مرور تختارها.' : action.name}
      footer={<>
        <Button variant={action.kind === 'restore' ? 'danger' : 'primary'} disabled={pending || (action.kind === 'restore' && !understood)} onClick={submit}>
          {pending ? 'جارٍ التنفيذ…' : action.kind === 'create' ? 'إنشاء النسخة' : action.kind === 'verify' ? 'فحص' : 'استرجاع الآن'}
        </Button>
        <Button variant="outline" disabled={pending} onClick={onClose}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">

        {(create.error || verify.error || restore.error) && <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm leading-7 text-danger break-words">{((create.error || verify.error || restore.error)?.message ?? '').split(/(D2-[A-Z0-9_-]+|D1-[A-Z0-9_-]+)/g).map((part, i) => /^D[12]-/.test(part) ? <bdi key={i} dir="ltr" className="inline-block max-w-full break-all font-mono">{part}</bdi> : part)}</p>}
        {action.kind === 'create' && (
          <p className="rounded-lg bg-warning-soft p-3 text-sm leading-7 text-warning">
            <strong>{numericPin ? 'احفظ رقم النسخة في مكان آمن.' : 'احفظ كلمة المرور في مكان آمن.'}</strong> لو نسيته لا يمكن استرجاعه لك.{numericPin && ' ملف النسخة سرّي ورقمه ٤ أرقام فقط، وده أسهل في التخمين من كلمة مرور طويلة. احفظه في مكان آمن ولا ترسله لأي حد مكشوفًا.'}
          </p>
        )}
        {action.kind === 'restore' && (
          <div className="space-y-3">
            <p className="rounded-lg bg-danger-soft p-3 text-sm leading-7 text-danger">
              <strong>سيتم استبدال كل بيانات البرنامج الحالية</strong> ببيانات هذه النسخة، ويُعاد تشغيل البرنامج. {isAndroidApp() ? 'التطبيق لا يحفظ نسخة تلقائيًا قبل الاسترجاع. احفظ نسخة من بياناتك الحالية أولًا (يدويًا أو على Drive).' : 'بياناتك الحالية تُحفظ تلقائياً في مجلد النسخ باسم يبدأ بـ pre-restore فيمكن الرجوع لها.'}
            </p>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 size-4 accent-primary" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />أفهم أن البيانات الحالية ستُستبدل ببيانات النسخة</label>
          </div>
        )}
        <Field label={numericPin ? 'رقم النسخة (٤ أرقام)' : action.kind === 'create' ? 'كلمة المرور' : 'كلمة مرور النسخة'} htmlFor="bk-pw" required error={errors.password}>
          <Input id="bk-pw" type="password" autoFocus autoComplete="new-password" inputMode={numericPin ? "numeric" : undefined} maxLength={numericPin ? 4 : undefined} dir={numericPin ? "ltr" : undefined} value={password} onChange={(e) => { const next = numericPin ? backupPinDigits(e.target.value) : e.target.value; setPassword(next); setErrors({}); if(numericPin && next.length === 4 && password.length < 4) confirmInput.current?.focus(); }} onKeyDown={(e) => e.key === 'Enter' && action.kind !== 'create' && submit()} enterKeyHint={action.kind === 'create' ? 'next' : 'done'} />
        </Field>
        {action.kind === 'create' && (
          <Field label={numericPin ? "تأكيد رقم النسخة" : "تأكيد كلمة المرور"} htmlFor="bk-pw2" required error={errors.confirm}>
            <Input ref={confirmInput} id="bk-pw2" type="password" autoComplete="new-password" inputMode={numericPin ? "numeric" : undefined} maxLength={numericPin ? 4 : undefined} dir={numericPin ? "ltr" : undefined} value={confirm} onChange={(e) => { setConfirm(numericPin ? backupPinDigits(e.target.value) : e.target.value); setErrors({}); }} onKeyDown={(e) => { if(e.key === "Enter" && !numericPin) submit(); }} />
          </Field>
        )}
      </div>
    </DialogShell>
  );
}
