import { Download, Loader2, ShieldCheck } from 'lucide-react';
import { useEffect } from 'react';
import { cancelUpdate, installUpdateChecks, openInstallSettings, retryInstall, startUpdate, useUpdateState } from '@/lib/appUpdate';

/** Mandatory update screen: covers the app while a newer version exists. It only appears for a valid newer version on the owner's site. */
export function UpdateGate() {
  const u = useUpdateState();
  useEffect(() => installUpdateChecks(), []);
  if (u.phase === 'idle') return null;
  const mb = u.m.sizeBytes > 0 ? `${(u.m.sizeBytes / 1048576).toFixed(1)} ميجا` : '';
  return (
    <div data-update-gate role="alertdialog" aria-modal="true" aria-labelledby="ug-title" className="fixed inset-0 z-[200] flex flex-col justify-end bg-slate-900/90 pt-[env(safe-area-inset-top)]">
      <div className="mx-auto w-full max-w-md rounded-t-3xl bg-card px-4 pb-[calc(env(safe-area-inset-bottom)+16px)] pt-5">
        <div className="flex items-center justify-between gap-2">
          <h2 id="ug-title" className="text-lg font-extrabold">تحديث مطلوب</h2>
          <span className="rounded-full bg-warning-soft px-2.5 py-0.5 text-xs font-bold text-warning">{u.m.versionName || `رقم ${u.m.versionCode}`}</span>
        </div>
        <p className="mt-1 text-xs text-muted">إصدارك الحالي {u.installedName || '—'}{mb ? ` · الحجم ${mb}` : ''}</p>
        {u.m.notes.length > 0 && (
          <ul data-update-notes className="mt-3 space-y-1 rounded-xl border border-border bg-background p-3 text-sm leading-7">
            {u.m.notes.map((n, i) => <li key={i}>• {n}</li>)}
          </ul>
        )}
        {u.phase === 'prompt' && (
          <>
            {u.error && <p role="alert" data-update-error className="mt-3 rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm leading-7 text-danger">{u.error}</p>}
            <button type="button" data-update-start onClick={() => void startUpdate()} className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary font-extrabold text-white"><Download size={18} />{u.error ? 'إعادة المحاولة' : 'تحديث الآن'}</button>
            <p className="mt-2 text-center text-xs text-muted">بياناتك ومحلّك كما هي. التحديث يتركّب فوق التطبيق.</p>
          </>
        )}
        {u.phase === 'downloading' && (
          <>
            <p className="mt-4 text-sm font-bold">جارٍ تنزيل التحديث… {u.percent}%</p>
            <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-border"><div data-update-progress className="h-full rounded-full bg-primary transition-all" style={{ width: `${u.percent}%` }} /></div>
            <p className="mt-2 text-xs text-muted">لا تقفل التطبيق. بعد التنزيل نتأكد من سلامة الملف تلقائيًا.</p>
            <button type="button" onClick={() => void cancelUpdate()} className="mt-3 flex h-11 w-full items-center justify-center rounded-xl border border-border font-bold">إلغاء</button>
          </>
        )}
        {u.phase === 'permission' && (
          <>
            <p className="mt-4 text-sm leading-7">أول مرة فقط: أندرويد يطلب منك السماح لـ Fix Manager بتثبيت التحديثات. فعّل «السماح من هذا المصدر»، ثم عد بزر الرجوع وسيستمر التحديث تلقائيًا.</p>
            <button type="button" data-update-permission onClick={() => void openInstallSettings()} className="mt-4 flex h-12 w-full items-center justify-center rounded-xl bg-primary font-extrabold text-white">فتح إعدادات السماح</button>
          </>
        )}
        {u.phase === 'installing' && (
          <>
            <p className="mt-4 flex items-center gap-2 text-sm leading-7"><ShieldCheck size={18} className="text-success" />الملف سليم. اضغط "تحديث" في شاشة أندرويد. لو أغلقتها، اضغط الزر تحت.</p>
            <button type="button" data-update-retry onClick={() => void retryInstall()} className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary font-extrabold text-white"><Loader2 size={16} className="hidden" />فتح شاشة التثبيت</button>
          </>
        )}
      </div>
    </div>
  );
}
