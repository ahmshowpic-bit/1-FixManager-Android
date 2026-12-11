import type { SettingsData } from '@shared/types/settings';
import { PERSONAL_ANDROID } from '@/lib/personalEdition';
import { isAndroidApp } from '@/lib/isAndroid';
import { Copy, Download, FolderInput, RotateCcw, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { copyText } from '@/lib/clipboard';
import { formatDateTime } from '@/lib/dates';
import { useBackups, useSettingsWrite, setKeys } from '../hooks/useSettings';
import { platformLabel } from '../lib/backupLabel';
import { backupIsStale, daysSince, formatBytes } from '../lib/backupForm';
import { useQueryClient } from '@tanstack/react-query';
import { BackupActionDialog, type BackupAction } from './BackupActionDialog';

const VISIBLE = 2;

export function BackupCard({ settings }: { settings: SettingsData }) {
  const qc = useQueryClient();
  const android = PERSONAL_ANDROID || isAndroidApp();
  const backups = useBackups();
  const [action, setAction] = useState<BackupAction | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const refresh = () => { void qc.invalidateQueries({ queryKey: setKeys.backups }); };
  const remove = useSettingsWrite((name: string) => settingsApi.remove(name), () => { toast.success('تم حذف النسخة'); setConfirmDelete(null); refresh(); });
  const download = useSettingsWrite((name: string) => settingsApi.download(name), (saved) => { if(saved)toast.success(android?'تم حفظ النسخة في الملفات والتحقق منها':'تم تجهيز الملف للحفظ');else toast('تم إلغاء الحفظ؛ النسخة داخل التطبيق ما زالت موجودة'); });
  const importer = useSettingsWrite((f: File) => settingsApi.importFile(f), (b) => { toast.success('الملف اتضاف للقائمة، البيانات لسه ما رجعتش', { duration: 12000, action: { label: 'استرجاع البيانات', onClick: () => setAction({ kind: 'restore', name: b.name, platform: b.platform }) } }); refresh(); });

  const { available, canRestore, dir, lastBackupAt } = settings.backup;
  const days = daysSince(lastBackupAt);
  const stale = backupIsStale(lastBackupAt);

  if (!available) return <Card className="p-4"><h2 className="text-lg font-bold">النسخ الاحتياطي</h2><p className="mt-2 text-sm text-muted">غير متاح في هذا الوضع.</p></Card>;

  const all = [...(backups.data ?? [])].sort((x, y) => y.createdAt.localeCompare(x.createdAt));
  const shown = showAll ? all : all.slice(0, VISIBLE);
  const copyDir = async () => { if (dir && await copyText(dir)) toast.success('تم نسخ المسار'); else toast.error('تعذّر النسخ، حدّد المسار وانسخه يدوياً'); };

  return (
    <Card className="space-y-2.5 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">النسخ الاحتياطي</h2>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => setAction({ kind: 'create' })}><ShieldCheck size={15} />نسخة الآن</Button>
          <Button size="sm" variant="outline" disabled={importer.isPending} onClick={() => fileInput.current?.click()}><Upload size={15} />{importer.isPending ? 'جارٍ الإضافة…' : 'إضافة ملف نسخة'}</Button>
          <input ref={fileInput} type="file" accept=".msbak" className="hidden" aria-label="اختيار ملف نسخة احتياطية"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) importer.mutate(f); e.target.value = ''; }} />
        </div>
      </div>

      <p className="text-xs text-muted">«إضافة ملف نسخة» تضيف الملف للقائمة فقط ولا ترجّع البيانات. للاسترجاع اضغط «استرجاع» بجوار النسخة.</p>

      <p className={`rounded-lg px-3 py-1.5 text-sm ${stale ? 'bg-warning-soft text-warning' : 'bg-success-soft text-success'}`}>
        {lastBackupAt === null ? 'لم تأخذ نسخة احتياطية بعد. خد واحدة الآن.' : days === 0 ? `آخر نسخة: اليوم (${formatDateTime(lastBackupAt)})` : `آخر نسخة منذ ${days} يوم (${formatDateTime(lastBackupAt)})`}
      </p>

      <details className="group rounded-lg bg-background px-3 py-1.5 text-xs leading-6 text-muted">
        <summary className="cursor-pointer text-sm font-semibold text-foreground">ليه كلمة مرور؟ وفين أحفظ النسخة؟</summary>
        {android ? <>
          <p className="mt-1"><strong className="text-foreground">مكان الحفظ:</strong> النسخة محفوظة داخل مساحة التطبيق الخاصة، وليست في مجلد التنزيلات. حذف التطبيق أو مسح بياناته قد يحذف النسخ الموجودة داخله.</p>
          <p><strong className="text-foreground">ليه كلمة مرور؟</strong> ملف النسخة مشفّر بكلمة المرور التي اخترتها. تحتاجها لفتح النسخة في إصدار متوافق، ولا يمكن استعادتها إذا نسيتها.</p>
          <p><strong className="text-foreground">احفظ نسخة خارج التطبيق:</strong> اضغط سهم التنزيل الصغير بجوار الملف لاختيار مجلد في تطبيق الملفات، ثم اضغط حفظ. ننشئ الاسم تلقائيًا ونتحقق من قراءة الملف بعد كتابته. إلغاء الاختيار لا يحفظ نسخة خارجية. احتفظ بنسخة على جهاز آخر أو سحابة.</p>
        </> : <>
          <p className="mt-1"><strong className="text-foreground">ليه كلمة مرور؟</strong> قاعدة بياناتك مشفّرة بمفتاح مربوط بحساب ويندوز على هذا الجهاز. لو الجهاز اتعطل أو اتعمل له تثبيت جديد، نسخة من الملف وحدها لا تُفتح. النسخة الاحتياطية هنا تحمل المفتاح معاها محمياً بكلمة المرور، فتقدر تسترجعها على أي جهاز.</p>
          <p><strong className="text-foreground">انسخ الملف بعيداً عن الجهاز</strong> (فلاشة أو سحابة) باستخدام زر التنزيل.</p>
        </>}
      </details>

      {backups.isPending ? <p className="text-sm text-muted">جارٍ التحميل…</p> : backups.isError ? <p role="alert" className="text-sm text-danger">{backups.error.message}</p>
        : all.length === 0 ? <p className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-muted">لا توجد نسخ محفوظة</p>
        : (
          <>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {shown.map((b) => (
                <li key={b.name} className="flex flex-col gap-1.5 px-3 py-1.5">
                  <div className="min-w-0"><div className="flex flex-wrap items-center gap-2 text-sm font-semibold">{formatDateTime(b.createdAt)}{platformLabel(b.platform) && <span data-backup-platform className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-bold text-primary">{platformLabel(b.platform)}</span>}</div><div className="ltr truncate text-start text-[11px] text-muted" title={b.name}>{b.name} · <span dir="rtl">{formatBytes(b.size)}</span></div></div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {canRestore && <Button size="sm" variant="primary" title="استرجاع" aria-label={`استرجاع النسخة ${b.name}`} onClick={() => setAction({ kind: 'restore', name: b.name })}><RotateCcw size={15} />استرجاع</Button>}
                    <Button size="sm" variant="outline" title="فحص النسخة" aria-label={`فحص النسخة ${b.name}`} onClick={() => setAction({ kind: 'verify', name: b.name, platform: b.platform })}><ShieldCheck size={15} />فحص</Button>
                    <Button size="sm" variant="outline" title="حفظ في الملفات" aria-label={`حفظ النسخة في الملفات ${b.name}`} disabled={download.isPending} onClick={() => download.mutate(b.name)}><Download size={15} />حفظ</Button>
                    <span className="ms-auto">
                      {confirmDelete === b.name
                        ? <Button size="sm" variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(b.name)}>تأكيد الحذف</Button>
                        : <Button size="sm" variant="ghost" className="text-danger" title="حذف" aria-label={`حذف النسخة ${b.name}`} onClick={() => setConfirmDelete(b.name)}><Trash2 size={15} />حذف</Button>}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
            {all.length > VISIBLE && (
              <button type="button" className="text-xs font-semibold text-primary hover:underline" onClick={() => setShowAll((v) => !v)}>
                {showAll ? 'إخفاء النسخ الأقدم' : `عرض كل النسخ (${all.length})`}
              </button>
            )}
          </>
        )}

      {dir && (
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-muted"><FolderInput size={14} />مكان النسخ على الجهاز</div>
          <div className="flex items-stretch gap-2">
            <code dir="ltr" className="min-w-0 flex-1 rounded-lg bg-background px-2 py-1 text-start text-[11px] leading-5 break-all select-all" title={dir}>{dir}</code>
            <Button size="sm" variant="outline" className="h-auto" onClick={() => void copyDir()}><Copy size={14} />نسخ</Button>
          </div>
        </div>
      )}
      <BackupActionDialog action={action} onClose={() => setAction(null)} />
    </Card>
  );
}
