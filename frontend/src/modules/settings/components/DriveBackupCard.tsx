import { Cloud, CloudUpload, RotateCcw, Unlink } from 'lucide-react';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { settingsApi } from '@/api/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { formatDateTime } from '@/lib/dates';
import { SecretStore } from '@/lib/secretStore';
import { loadNudge, saveNudge } from '@/lib/driveNudge';
import { isBackupPin, backupPinDigits } from '../../../../../shared/backupPin';
import { Input } from '@/components/ui/input';
import { DriveBackup, type DriveFile, driveErrorMessage, driveNeedsReconnect, readDownloaded } from '@/lib/driveBackup';
import { formatBytes } from '../lib/backupForm';
import { platformLabel } from '../lib/backupLabel';
import { BackupActionDialog, type BackupAction } from './BackupActionDialog';
import { DriveProgress } from './DriveProgress';
import { useDriveJob } from '@/lib/driveJob';
import { disablePull, enablePull, loadPull, pcPullBusy, pullNow, pullPinStored, usePcPull } from '@/lib/pcPullJob';
import type { PullEvent } from '@/lib/pcPull';
import { setKeys, useBackups } from '../hooks/useSettings';

/** What the owner reads after a pull attempt. */
function pullText(e: PullEvent | null): string | null {
  if (!e) return null;
  if (e.kind === 'applied') return `اتطبقت نسخة الكمبيوتر على بياناتك. نسخة أمان من بياناتك القديمة محفوظة في القايمة باسم ${e.safetyCopy}، تقدر ترجّعها من هنا.`;
  if (e.kind === 'added') return 'نزلت نسخة الكمبيوتر للقايمة. ما اتطبقتش لأن فيه شغل بدأ على التطبيق؛ هتتطبق أول ما تفتحه.';
  if (e.kind === 'kept') return `نزلت للقايمة بس ما اتطبقتش، وبياناتك زي ما هي. ${e.message}`;
  if (e.kind === 'exists') return 'أحدث نسخة من الكمبيوتر موجودة عندك بالفعل.';
  if (e.kind === 'cancelled') return 'اتوقف جلب نسخة الكمبيوتر، وما اتغيّرش أي بيانات.';
  if (e.kind === 'failed') return e.message;
  return e.reason === 'no-pc' ? 'مفيش نسخ من الكمبيوتر على Drive دلوقتي.' : 'مفيش نسخة أحدث من الكمبيوتر عندك.';
}

const key = ['drive-backup'] as const;

/** Google Drive backup (Android). Google's own consent screen; the app never sees a password. */
export function DriveBackupCard() {
  const qc = useQueryClient();
  const [action, setAction] = useState<BackupAction | null>(null);
  const [busy, setBusy] = useState<null | 'connect' | 'restore'>(null);
  const [error, setError] = useState<string | null>(null);
  /** download stage: real bytes while the file comes down, then a labelled step (no size known) while it is read and handed to the restore */
  const [dl, setDl] = useState<null | { received: number; total: number } | { prep: true }>(null);
  const job = useDriveJob();
  const [notice, setNotice] = useState<string | null>(null);
  const [autoOn, setAutoOn] = useState(() => loadNudge().autoOn);
  const [pullOn, setPullOn] = useState(() => loadPull().on);
  const [pullNotice, setPullNotice] = useState<string | null>(null);
  const [pullAsk, setPullAsk] = useState<null | { pc: string; pin: string; confirm: string; needsPin: boolean; err: string | null }>(null);
  const pulling = usePcPull();
  const local = useBackups();
  const localNames = new Set((local.data ?? []).map((b) => b.name));
  const [autoAsk, setAutoAsk] = useState<null | { pin: string; confirm: string; err: string | null }>(null);
  const [choose, setChoose] = useState<DriveFile[] | null>(null);
  const q = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { connected } = await DriveBackup.status();
      if (!connected) return { connected: false as const, files: [] };
      try { return { connected: true as const, files: (await DriveBackup.list()).files, listError: null as string | null, reconnect: false }; }
      catch (e) { return { connected: !driveNeedsReconnect(e), files: [], listError: driveErrorMessage(e), reconnect: driveNeedsReconnect(e) }; }
    },
    staleTime: 0,
  });
  const enableAuto = async () => {
    if (!autoAsk) return;
    if (!isBackupPin(autoAsk.pin)) { setAutoAsk({ ...autoAsk, err: 'أدخل ٤ أرقام بالضبط' }); return; }
    if (autoAsk.pin !== autoAsk.confirm) { setAutoAsk({ ...autoAsk, err: 'الرقمان غير متطابقين' }); return; }
    try { await SecretStore.set(autoAsk.pin); } catch (e) { setAutoAsk({ ...autoAsk, err: (e as { message?: string }).message ?? 'تعذّر حفظ الرقم' }); return; }
    saveNudge({ ...loadNudge(), autoOn: true, lastAutoTry: 0 }); setAutoOn(true); setAutoAsk(null);
    toast.success('تم تفعيل النسخ التلقائي. احفظ هذا الرقم، هتحتاجه عند الاستعادة.');
  };
  const disableAuto = async () => { saveNudge({ ...loadNudge(), autoOn: false }); setAutoOn(false); await SecretStore.clear().catch(() => undefined); toast.success('تم إيقاف النسخ التلقائي ومسح الرقم من التليفون'); };
  const refresh = () => { void qc.invalidateQueries({ queryKey: key }); };
  const refreshWithList = () => { refresh(); void qc.invalidateQueries({ queryKey: setKeys.backups }); void qc.invalidateQueries({ queryKey: setKeys.settings }); };
  const togglePull = async () => {
    setPullNotice(null);
    if (pullOn) { await disablePull(); setPullOn(false); toast.success('تم إيقاف جلب نسخة الكمبيوتر ومسح كلمة مرورها من التليفون'); return; }
    setPullAsk({ pc: '', pin: '', confirm: '', needsPin: !(await pullPinStored()), err: null });
  };
  const submitPullAsk = async () => {
    if (!pullAsk) return;
    const pc = pullAsk.pc.trim();
    if (pc.length < 6) { setPullAsk({ ...pullAsk, err: 'كلمة مرور نسخة الكمبيوتر ٦ أحرف على الأقل' }); return; }
    if (pullAsk.needsPin && !isBackupPin(pullAsk.pin)) { setPullAsk({ ...pullAsk, err: 'أدخل ٤ أرقام بالضبط' }); return; }
    if (pullAsk.needsPin && pullAsk.pin !== pullAsk.confirm) { setPullAsk({ ...pullAsk, err: 'الرقمان غير متطابقين' }); return; }
    try { await enablePull({ pcPassword: pc, ...(pullAsk.needsPin ? { pin: pullAsk.pin } : {}) }); }
    catch (e) { setPullAsk({ ...pullAsk, err: (e as { message?: string }).message ?? 'تعذّر حفظ كلمة المرور على التليفون' }); return; }
    setPullOn(true); setPullAsk(null);
    toast.success('تم تفعيل جلب نسخة الكمبيوتر');
    setPullNotice(pullText(await pullNow(refreshWithList, { announce: true })));
  };
  const data = q.data;
  const connected = !!data?.connected;
  const reconnect = !!(data && 'reconnect' in data && data.reconnect);
  const latest = data?.files[0];

  const connect = async () => {
    setBusy('connect'); setError(null); setNotice(null);
    try { const r = await DriveBackup.connect(); if (!r.connected) setNotice('لم يتم ربط الحساب.'); else toast.success('تم ربط حساب Google'); refresh(); }
    catch (e) { setError(driveErrorMessage(e)); }
    finally { setBusy(null); }
  };
  const disconnect = async () => { setError(null); setNotice('تم فصل الحساب من التطبيق. يمكنك أيضًا إزالة صلاحية التطبيق من صفحة أمان حساب Google.'); try { await DriveBackup.disconnect(); } finally { refresh(); } };
  const restore = async () => {
    setBusy('restore'); setError(null); setNotice(null);
    try {
      const files = (await DriveBackup.list()).files;
      if (files.length === 0) { setNotice('لا توجد نسخة محفوظة في هذا الحساب بعد. اضغط «احفظ نسخة الآن» أولًا.'); return; }
      setChoose(files);
    } catch (e) { setError(driveErrorMessage(e)); }
    finally { setBusy(null); }
  };
  const restoreFile = async (f: DriveFile) => {
    if (pcPullBusy()) { setNotice('جارٍ تنزيل نسخة الكمبيوتر، استنى لحظة وجرّب تاني.'); return; }
    setChoose(null); setBusy('restore'); setError(null); setNotice(null);
    try {
      setDl({ received: 0, total: f.size });
      const sub = await DriveBackup.addListener('downloadProgress', (p) => { if (p.id === f.id) setDl({ received: p.received, total: p.total }); }).catch(() => null);
      let d: Awaited<ReturnType<typeof DriveBackup.download>>;
      try { d = await DriveBackup.download({ id: f.id }); } finally { void sub?.remove().catch(() => undefined); }
      setDl({ prep: true });
      const bytes = await readDownloaded(d.cachePath);
      let name = f.localName;
      try { name = (await settingsApi.importFile(new File([bytes as BlobPart], f.localName))).name; }
      catch (e) { if (!/موجودة بالفعل/.test((e as { message?: string }).message ?? '')) throw e; }
      setAction({ kind: 'restore', name, platform: f.platform });
    } catch (e) { setError(driveNeedsReconnect(e) ? driveErrorMessage(e) : (e as { message?: string })?.message && /[\u0600-\u06FF]/.test((e as { message?: string }).message ?? '') ? (e as { message: string }).message : driveErrorMessage(e)); }
    finally { setBusy(null); setDl(null); refresh(); }
  };

  return (
    <Card className="space-y-2.5 p-3" data-drive-backup>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold"><Cloud size={18} className="text-primary" />النسخ الاحتياطي على Google Drive</h2>
        <span data-drive-status className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${connected && !reconnect ? 'bg-success-soft text-success' : 'bg-warning-soft text-warning'}`}>{q.isPending ? '…' : reconnect ? 'مرتبط، يلزم تأكيد الصلاحية' : connected ? 'متصل' : 'غير متصل'}</span>
      </div>
      {!connected || reconnect ? (
        <>
          <p className="text-sm leading-7 text-muted">{reconnect ? 'حسابك لسه مرتبط بالتطبيق، لكن Google يطلب تأكيد الصلاحية من جديد. اضغط الزر وأكّد، ونسخك التلقائي يكمل بعدها.' : 'احفظ نسخة مشفّرة من بياناتك في حسابك على Google Drive، واستعدها عند تغيير الهاتف أو حذف التطبيق. هذه الميزة اختيارية.'}</p>
          <Button className="w-full" disabled={busy !== null} onClick={() => void connect()}>{busy === 'connect' ? 'جارٍ فتح Google…' : reconnect ? 'تأكيد الصلاحية' : 'ربط حساب Google'}</Button>
        </>
      ) : (
        <>
          <div className="divide-y divide-dashed divide-border text-sm">
            <div className="flex justify-between py-1.5"><span className="text-muted">الحساب</span><span>مرتبط</span></div>
            <div className="flex justify-between py-1.5"><span className="text-muted">آخر نسخة (الأحدث)</span><span data-drive-last>{latest ? formatDateTime(latest.createdTime) : 'لا توجد نسخة'}{latest && platformLabel(latest.platform) ? ` · ${platformLabel(latest.platform)}` : ''}</span></div>
            {latest && <div className="flex justify-between py-1.5"><span className="text-muted">حجم النسخة</span><span dir="rtl">{formatBytes(latest.size)}</span></div>}
          </div>
          <Button className="w-full" disabled={busy !== null} onClick={() => setAction({ kind: 'create', drive: true })}><CloudUpload size={16} />احفظ نسخة الآن</Button>
          {job.phase === 'creating' && <DriveProgress title="جارٍ تجهيز النسخة…" />}
          {job.phase === 'uploading' && (job.percent >= 100
            ? <DriveProgress title="جارٍ التأكد من الحفظ على Drive…" />
            : <DriveProgress title="جارٍ رفع النسخة إلى Drive…" value={job.percent} {...(job.sent !== undefined ? { done: job.sent } : {})} {...(job.total !== undefined ? { total: job.total } : {})} />)}
          <Button className="w-full" variant="outline" disabled={busy !== null} onClick={() => void restore()}><RotateCcw size={16} />{busy === 'restore' ? (dl ? 'جارٍ الاستعادة…' : 'جارٍ جلب القائمة…') : 'استعادة من Drive'}</Button>
          {dl && ('prep' in dl
            ? <DriveProgress title="تم التنزيل. جارٍ تجهيز الملف…" />
            : dl.total > 0 ? <DriveProgress title="جارٍ تنزيل النسخة من Drive…" value={(dl.received / dl.total) * 100} done={dl.received} total={dl.total} /> : <DriveProgress title="جارٍ تنزيل النسخة من Drive…" />)}
          <div data-drive-auto className="space-y-2 rounded-lg bg-background p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-bold">نسخ تلقائي يومي عند وجود تغيير</span>
              <button type="button" role="switch" aria-checked={autoOn} aria-label="النسخ التلقائي" onClick={() => autoOn ? void disableAuto() : setAutoAsk({ pin: '', confirm: '', err: null })}
                className={`relative h-7 w-12 rounded-full transition-colors ${autoOn ? 'bg-primary' : 'bg-border'}`}><span className={`absolute top-0.5 size-6 rounded-full bg-white shadow transition-all ${autoOn ? 'end-0.5' : 'start-0.5'}`} /></button>
            </div>
            <p className="text-xs leading-6 text-muted">{autoOn ? 'مفعّل. مرة كل يوم لو فيه تغيير في البيانات، حتى لو التطبيق شغّال في الخلفية. لو النظام قفل التطبيق، النسخة تتم عند فتحه. بدون تغيير لا يُرفع شيء.' : 'متوقف. لو فعّلته، التطبيق يرفع نسخة لوحده مرة كل يوم لو فيه تغيير، وتحتفظ بآخر ٧ أيام وآخر ٤ أسابيع.'}</p>
            {autoAsk && (
              <div className="space-y-2">
                <p className="rounded-lg bg-warning-soft p-2 text-xs leading-6 text-warning">لما تفعله، التطبيق يحفظ الـPIN على التليفون عشان يرفع النسخة لوحده. لو حد فتح تليفونك وهو مفتوح يقدر يعمل نسخة، والـPIN نفسه بسيط (4 أرقام). مناسب لو بياناتك مش حساسة جدًا.</p>
                <Input type="password" inputMode="numeric" autoComplete="off" dir="ltr" maxLength={4} placeholder="رقم النسخة (٤ أرقام)" aria-label="رقم النسخة" enterKeyHint="next" value={autoAsk.pin} onChange={(e) => setAutoAsk({ ...autoAsk, pin: backupPinDigits(e.target.value), err: null })} />
                <Input type="password" inputMode="numeric" autoComplete="off" dir="ltr" maxLength={4} placeholder="تأكيد الرقم" aria-label="تأكيد الرقم" enterKeyHint="done" value={autoAsk.confirm} onChange={(e) => setAutoAsk({ ...autoAsk, confirm: backupPinDigits(e.target.value), err: null })} />
                {autoAsk.err && <p role="alert" className="text-xs text-danger">{autoAsk.err}</p>}
                <div className="flex gap-2"><Button size="sm" onClick={() => void enableAuto()}>تفعيل</Button><Button size="sm" variant="outline" onClick={() => setAutoAsk(null)}>إلغاء</Button></div>
              </div>
            )}
          </div>
          <div data-drive-pull className="space-y-2 rounded-lg bg-background p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-bold">جلب أحدث نسخة من الكمبيوتر تلقائيًا</span>
              <button type="button" role="switch" aria-checked={pullOn} aria-label="جلب نسخة الكمبيوتر تلقائيًا" onClick={() => void togglePull()}
                className={`relative h-7 w-12 rounded-full transition-colors ${pullOn ? 'bg-primary' : 'bg-border'}`}><span className={`absolute top-0.5 size-6 rounded-full bg-white shadow transition-all ${pullOn ? 'end-0.5' : 'start-0.5'}`} /></button>
            </div>
            <p className="text-xs leading-6 text-muted">{pullOn ? 'مفعّل. أول ما تفتح التطبيق ويلاقي نسخة أحدث من الكمبيوتر: ينزّلها، ياخد نسخة أمان من بياناتك الحالية، وبعدها يبدّل بياناتك بالنسخة. نسخة الأمان تفضل في القايمة تحت تقدر ترجّعها. مش بيشتغل وأنت في نص شغل أو عملية حفظ.' : 'متوقف. لو فعّلته، التطبيق ينزّل أحدث نسخة من الكمبيوتر ويطبّقها على بياناتك أول ما تفتحه، بعد ما ياخد نسخة أمان من بياناتك الحالية تقدر ترجّعها من نفس القايمة.'}</p>
            {pullAsk && (
              <div className="space-y-2" data-pull-ask>
                <p className="rounded-lg bg-warning-soft p-2 text-xs leading-6 text-warning">لما تفعّله، التطبيق يحفظ كلمة مرور نسخة الكمبيوتر على التليفون عشان ينزّلها ويطبّقها لوحده. ولو مفيش رقم نسخة محفوظ على التليفون، بياخد رقم ٤ أرقام لنسخة الأمان اللي بتترجع منها.</p>
                <Input type="password" autoComplete="off" placeholder="كلمة مرور نسخة الكمبيوتر" aria-label="كلمة مرور نسخة الكمبيوتر" enterKeyHint={pullAsk.needsPin ? 'next' : 'done'} value={pullAsk.pc} onChange={(e) => setPullAsk({ ...pullAsk, pc: e.target.value, err: null })} />
                {pullAsk.needsPin && (<>
                  <Input type="password" inputMode="numeric" autoComplete="off" dir="ltr" maxLength={4} placeholder="رقم نسخة الأمان (٤ أرقام)" aria-label="رقم نسخة الأمان" enterKeyHint="next" value={pullAsk.pin} onChange={(e) => setPullAsk({ ...pullAsk, pin: backupPinDigits(e.target.value), err: null })} />
                  <Input type="password" inputMode="numeric" autoComplete="off" dir="ltr" maxLength={4} placeholder="تأكيد الرقم" aria-label="تأكيد رقم نسخة الأمان" enterKeyHint="done" value={pullAsk.confirm} onChange={(e) => setPullAsk({ ...pullAsk, confirm: backupPinDigits(e.target.value), err: null })} />
                </>)}
                {pullAsk.err && <p role="alert" className="text-xs text-danger">{pullAsk.err}</p>}
                <div className="flex gap-2"><Button size="sm" onClick={() => void submitPullAsk()}>تفعيل</Button><Button size="sm" variant="outline" onClick={() => setPullAsk(null)}>إلغاء</Button></div>
              </div>
            )}
            {pulling && <DriveProgress title="جارٍ تنزيل نسخة الكمبيوتر…" />}
            {pullNotice && <p role="status" data-pull-notice className="text-xs leading-6 text-muted">{pullNotice}</p>}
          </div>
          {choose && (
            <div data-drive-choose className="space-y-1.5 rounded-lg border border-border p-2">
              <div className="text-sm font-bold">اختر النسخة التي تريد استعادتها</div>
              {([['android', 'نسخ الموبايل'], ['pc', 'نسخ الكمبيوتر']] as const).map(([pl, title]) => {
                const list = choose.filter((f) => (f.platform === 'pc' ? 'pc' : 'android') === pl).sort((x, y) => Date.parse(y.createdTime) - Date.parse(x.createdTime)).slice(0, 2);
                return (
                  <div key={pl} data-drive-group={pl} className="space-y-1.5 rounded-lg border border-border p-2">
                    <div className="flex items-center justify-between text-sm font-bold"><span>{title}</span><span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${pl === 'pc' ? 'bg-warning-soft text-warning' : 'bg-primary/10 text-primary'}`}>{pl === 'pc' ? 'كمبيوتر' : 'موبايل'}</span></div>
                    {list.length === 0 ? <p className="px-1 text-xs text-muted">لا توجد نسخ</p> : (
                      <ul className="space-y-1.5">
                        {list.map((f, i) => (
                          <li key={f.id}>
                            <button type="button" data-drive-pick className="flex w-full items-center justify-between gap-2 rounded-lg bg-background px-3 py-2 text-start text-sm active:bg-primary/10 disabled:opacity-60" onClick={() => void restoreFile(f)}>
                              <span className="font-semibold">{formatDateTime(f.createdTime)}{i === 0 && <span data-drive-newest className="ms-2 rounded-full bg-success-soft px-2 py-0.5 text-[11px] font-bold text-success">الأحدث</span>}
                                {localNames.has(f.localName) && <span data-drive-downloaded className="ms-2 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-bold text-primary">تم تنزيلها</span>}
                                <span className="block text-[11px] font-normal text-muted"><bdi>{formatBytes(f.size)}</bdi>{pl === 'pc' ? ' · كلمة مرور نسخة الكمبيوتر الخاصة بها (قد تكون أطول من ٤ أرقام)' : ''}</span></span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
              <Button size="sm" variant="ghost" onClick={() => setChoose(null)}>إلغاء</Button>
            </div>
          )}
          <Button className="w-full" variant="ghost" size="sm" disabled={busy !== null} onClick={() => void disconnect()}><Unlink size={14} />فصل الحساب</Button>
          <p className="text-xs leading-6 text-muted">النسخة مشفّرة بالرقم الذي تختاره، وتُحفظ في مساحة التطبيق الخاصة في حسابك على Drive، ولا يمكن للمطوّر الاطلاع عليها.</p>
        </>
      )}
      {(error || (data && 'listError' in data && data.listError && !reconnect)) && <p role="alert" data-drive-error className="rounded-lg border border-danger/30 bg-danger-soft p-3 text-sm leading-7 text-danger">{error ?? ('listError' in (data ?? {}) ? (data as { listError: string }).listError : '')}</p>}
      {notice && <p role="status" className="rounded-lg bg-background p-3 text-sm leading-7 text-muted">{notice}</p>}
      <BackupActionDialog action={action} onClose={() => { setAction(null); refresh(); }} />
    </Card>
  );
}
