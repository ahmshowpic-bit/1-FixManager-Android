import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudDownload, History, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { DuplicateNotice } from '@/modules/sync/components/DuplicateBanner';
import { syncApi, type SyncConflict, type SyncRecent } from '@/api/sync';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { REPAIR_STATUS_LABEL, type RepairStatus } from '@shared/types/enums';
import { formatEgp } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
import { lastSyncAt, lastSyncError, lastSyncResult } from '@/lib/syncAutoRun';
import { syncRunLine } from '@/lib/syncRunLine';
import { linkGoogleAccount } from '@/lib/linkAccount';
import { signOutQueue } from '@/lib/firebaseAuth';
import { runPending } from '@/lib/pendingAction';

const key = ['sync', 'conflicts'] as const;

/** Money is stored in piastres; everything else is shown as it is. */
const MONEY = new Set(['amount', 'total', 'parts_total', 'labor_cost', 'discount', 'price', 'cost_price', 'sale_price', 'paid', 'remaining']);
const COLUMN_LABEL: Record<string, string> = {
  name: 'الاسم', phone: 'التليفون', address: 'العنوان', notes: 'ملاحظات', note: 'ملاحظة',
  problem: 'العيب', device_model: 'الموديل', device_type: 'النوع', status: 'الحالة', to_status: 'الحالة الجديدة',
  labor_cost: 'المصنعية', parts_total: 'قيمة القطع', discount: 'الخصم', total: 'الإجمالي',
  amount: 'المبلغ', quantity: 'الكمية', min_quantity: 'أقل كمية', price: 'السعر',
  cost_price: 'سعر الشراء', sale_price: 'سعر البيع', reason: 'السبب', kind: 'النوع',
  code_prefix: 'بادئة الكود', code_number: 'رقم الكود',
};
/** Which way a change went, in the words of the device he is holding. */
const RECENT_DIRECTION: Record<SyncRecent['direction'], string> = { in: 'من الكومبيوتر', out: 'للكومبيوتر' };
/** One line of the "what moved lately" list: the row in his words. */
const recentLine = (r: SyncRecent): string => {
  const base = TABLE_LABEL[r.tbl] ?? 'بيانات';
  return r.label ? `${base}: ${r.label}` : base;
};

const TABLE_LABEL: Record<string, string> = {
  repairs: 'جهاز في الإصلاح', customers: 'عميل', items: 'صنف', suppliers: 'مورد', categories: 'قسم', device_models: 'موديل',
  technicians: 'فني', repair_items: 'قطعة في جهاز', repair_payments: 'دفعة على جهاز', repair_status_history: 'تغيير حالة',
  supplier_purchases: 'فاتورة مورد', supplier_payments: 'دفعة لمورد', supplier_payment_allocations: 'توزيع دفعة',
  stock_movements: 'حركة مخزون', capital_transactions: 'حركة خزنة', profit_transactions: 'حركة أرباح',
};

/** «حاجة واحدة اتغيرت», «حاجتين اتغيروا», «٥ حاجات اتغيروا»: he reads the count, not a number next to a singular. */
const changed = (n: number): string =>
  n === 1 ? 'فيه حاجة واحدة اتغيرت على الجهازين' : `فيه ${n === 2 ? 'حاجتين' : `${n} حاجات`} اتغيروا على الجهازين`;

const money = (v: unknown): string => (typeof v === 'number' ? formatEgp(v) : String(v ?? ''));

/** Something that looks like a stored timestamp, so a raw ISO string never reaches the screen. */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** What he reads instead of a column name. An unknown column never shows its own name. */
export const columnLabel = (column: string): string => COLUMN_LABEL[column] ?? 'قيمة';

/** What he reads instead of a raw stored value: money as money, a status as its name, a date as a date. */
export const shownValue = (column: string, value: unknown): string => {
  if (column === 'deleted_at') return value ? 'اتشال' : 'موجود';
  if (value === null || value === undefined || value === '') return 'فاضي';
  if (column === 'status' || column === 'to_status') return REPAIR_STATUS_LABEL[value as RepairStatus] ?? String(value);
  if (MONEY.has(column)) return money(value);
  if (typeof value === 'boolean') return value ? 'آه' : 'لأ';
  if (typeof value === 'string' && ISO.test(value)) return formatDateTime(value);
  return String(value);
};

/** Which row the question is about, in his words: «جهاز في الإصلاح: PC-0001», «عميل: محمد». */
/** The computer delivered this repair and the phone did not: that delivery stands, so only one answer is offered. */
const deliveredThere = (c: SyncConflict): boolean =>
  c.tbl === 'repairs' && c.fields.some((f) => f.column === 'status' && f.remote === 'delivered' && f.local !== 'delivered');

const subject = (c: SyncConflict): string => {
  const base = TABLE_LABEL[c.tbl] ?? 'بيانات';
  return c.label ? `${base}: ${c.label}` : base;
};

/**
 * Phone only: the two devices changed the same thing. Nothing was overwritten: the list shows both values and he picks.
 * «بعدين» leaves the question where it is and carries on with the rest of his day.
 */
export function SyncCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: key, queryFn: syncApi.conflicts });
  // A question is only drawn when the two sides really disagree on something he would see. The server closes equal ones on
  // read, but a card already on screen (or a cached page) must not show one even for a moment, so the rule is applied here
  // too: a refused row keeps its sentence, anything else needs at least one differing field.
  const questions = (q.data ?? []).filter((c) => c.reason === 'missing-reference' || (c.fields?.length ?? 0) > 0);
  // five seconds while the card is open: the numbers and the listener line move by themselves, as on the computer
  const status = useQuery({ queryKey: ['sync', 'status'] as const, queryFn: syncApi.status, refetchInterval: 5_000 });
  // «مقارنة الجهازين»: this device's own numbers. He reads the same block on the computer and the two are compared side by
  // side, which is the five-second check that replaces guessing which table is short.
  // What this screen last knew about the link. A status request that is still loading, or that failed, must never turn a
  // linked account back into a «ربط حساب Google» button: the toast, the listener and the session all say linked, and a card
  // that asks him to link again looks like the app lost his account.
  const [linkedKnown, setLinkedKnown] = useState<boolean | null>(null);
  useEffect(() => { if (status.data) setLinkedKnown(status.data.signedIn === true); }, [status.data]);
  const [compareOpen, setCompareOpen] = useState(false);
  const compare = useQuery({ queryKey: ['sync', 'compare'] as const, queryFn: () => syncApi.compare(), enabled: compareOpen, refetchInterval: compareOpen ? 10_000 : false });
  const notices = useQuery({ queryKey: ['sync', 'notices'] as const, queryFn: syncApi.notices });
  const dropped = useQuery({ queryKey: ['sync', 'dropped'] as const, queryFn: syncApi.dropped });
  const recent = useQuery({ queryKey: ['sync', 'recent'] as const, queryFn: syncApi.recent });
  const [later, setLater] = useState<number[]>([]);
  const [busy, setBusy] = useState<number | null>(null);

  const open = questions.filter((c) => !later.includes(c.id));
  const errorLine = lastSyncError();
  const runLine = syncRunLine({ last: lastSyncResult(), at: lastSyncAt(), error: errorLine }, formatDateTime);
  /**
   * The listener, in one line with one number he can read out: «المستمع» and how many changes it delivered since the app
   * opened. Zero with a live listener means nothing has changed yet; zero with a dead one means sync is not instant, and the
   * line says which of the reasons it is and what to do about it.
   */
  const lh = status.data?.listener;
  const why = status.data?.listenerWhy;
  const listenerLine = ((): { text: string; tone: 'ok' | 'warn' } | null => {
    if (lh?.state === 'live') return { text: `المستمع شغال — وصل ${lh.delivered} تغيير من غير ما تعمل حاجة`, tone: 'ok' };
    if (lh?.state === 'attaching') return { text: `المستمع بيوصل دلوقتي… (${lh.delivered} تغيير لحد الآن)`, tone: 'ok' };
    if (lh?.state === 'error') return { text: `المستمع واقف: ${lh.reason ?? 'خطأ'} — التغييرات هتوصل لما تفتح التطبيق تاني`, tone: 'warn' };
    if (why === 'no-session') return { text: 'المستمع واقف: الحساب مش مربوط. اربط من الزرار اللي تحت ده، والتغييرات هتوصل لوحدها.', tone: 'warn' };
    if (why === 'no-token') return { text: 'المستمع واقف: التصريح من جوجل مش موجود. افصل الحساب واربطه تاني.', tone: 'warn' };
    if (why === 'no-config') return { text: 'المستمع واقف: النسخة دي مش متظبطة للمزامنة.', tone: 'warn' };
    if (why === 'sdk') return { text: `المستمع واقف: ${status.data?.listenerError ?? 'تعذّر الاتصال'} — التغييرات هتوصل لما تفتح التطبيق تاني`, tone: 'warn' };
    return null;
  })();

  const [linking, setLinking] = useState(false);
  /**
   * One function for both (lib/linkAccount): the Google consent, the queue sign-in, and the backup scope. The success line is
   * shown only after Firebase has actually returned a user — the old toast came from the Drive-only call, which returned before
   * anything was signed in, and that is why it could say «تم ربط» while this card still said «مش مربوط».
   */
  const linkNow = async (): Promise<void> => {
    // The pending flag comes down when the LINK returns, not when the refresh does: it was left on «جارٍ الربط…» after a
    // link that had already succeeded, because the refetch it awaited had not settled (lib/pendingAction).
    await runPending(setLinking, async () => {
      try {
        const r = await linkGoogleAccount();
        setLinkedKnown(true);                 // the session is live now; the card must not wait for the next poll to say so
        toast.success(`تم ربط حساب Google. المزامنة شغالة. (${r.uid.slice(0, 6)})`);
      } catch (e) {
        const m = (e as Error)?.message ?? '';
        if (m === 'cancelled') toast('اتلغى الربط. تقدر تجرب تاني في أي وقت.');
        else toast.error(`ما قدرناش نربط الحساب. ${m}`);
      }
    }, () => {
      void qc.invalidateQueries({ queryKey: ['sync'] });
      void qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    });
  };

  const signOut = async (): Promise<void> => {
    await runPending(setLinking, async () => {
      await signOutQueue();
      setLinkedKnown(false);
      toast.success('تم فصل الحساب. البرنامج شغال على الجهاز لوحده.');
    }, () => void qc.invalidateQueries({ queryKey: ['sync', 'status'] }));
  };

  const answerNotice = async (id: number, choice: 'deleted-here' | 'kept'): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.resolveNotice(id, choice);
      toast.success(choice === 'deleted-here' ? 'تم شيله من عندك كمان' : 'سبناه زي ما هو');
      void qc.invalidateQueries({ queryKey: ['sync', 'notices'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر تسجيل الاختيار');
    } finally {
      setBusy(null);
    }
  };

  const restore = async (id: number): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.restoreDropped(id);
      toast.success('تم تسجيلها دفعة تانية');
      void qc.invalidateQueries({ queryKey: ['sync', 'dropped'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر تسجيل الدفعة');
    } finally {
      setBusy(null);
    }
  };

  const dismiss = async (id: number): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.dismissSuspect(id);
      toast.success('تمام، دي دفعتين');
      void qc.invalidateQueries({ queryKey: ['sync', 'dropped'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر تسجيل الاختيار');
    } finally {
      setBusy(null);
    }
  };

  const answer = async (c: SyncConflict, choice: 'local' | 'remote' | 'dropped'): Promise<void> => {
    setBusy(c.id);
    try {
      await syncApi.resolve(c.id, choice);
      // it leaves the list now, whatever the server says about it later: an answered question that stays on screen is the
      // thing that made him press «خلص» twice.
      setLater((prev) => [...prev, c.id]);
      toast.success(choice === 'remote' ? 'تم أخذ قيمة الكومبيوتر' : 'تم الاحتفاظ بقيمة الموبايل');
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر تسجيل الاختيار');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="p-4">
      <h2 className="flex items-center gap-2 text-lg font-bold"><CloudDownload size={18} aria-hidden="true" />المزامنة مع الكومبيوتر</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
        التغييرات اللي بتعملها على الموبايل بتروح للكومبيوتر، واللي بتتعمل على الكومبيوتر بترجع للموبايل — وهي مفتوحة على الجهازين، بتوصل لوحدها من غير ما تعمل حاجة. لو نفس الحاجة اتغيرت على الجهازين، مش بنختار عنك: بنسألك.
      </p>
      {/* What the last exchange did, in the same words as the computer's card: what left, what arrived, and when. A failure
          still wins, because silence is exactly what he spent an afternoon on. */}
      {runLine ? <p className={`mt-2 text-xs leading-6 ${runLine.tone === 'warning' ? 'text-warning' : 'text-muted'}`}>{runLine.text}</p> : null}
      {listenerLine ? <p className={`mt-2 text-xs leading-6 ${listenerLine.tone === 'warn' ? 'text-warning' : 'text-muted'}`}>{listenerLine.text}</p> : null}
      {status.isError ? <p className="mt-2 text-xs leading-6 text-warning">تعذّرت قراءة حالة المزامنة من الجهاز. بنحاول تاني لوحدنا — مش محتاج تربط الحساب تاني.</p> : null}

      {/* The two devices, side by side: the five numbers the home screen shows, then every table with how many rows it holds
          here and how many of those say the same thing twice. A difference in one number and a table with duplicates is the
          whole diagnosis; nothing here changes anything. */}
      <div className="mt-3">
        <Button size="sm" variant="outline" onClick={() => setCompareOpen((v) => !v)}>{compareOpen ? 'إخفاء مقارنة الجهازين' : 'مقارنة الجهازين'}</Button>
        {compareOpen && (
          <div className="mt-2 rounded-lg border border-border p-3 text-xs leading-6">
            {compare.isError ? <p className="text-warning">تعذّرت قراءة أرقام الجهاز. جرّب تاني بعد شوية.</p> : null}
            {compare.data && (
              <>
                <p className="text-muted">أرقام الجهاز ده لوحده. افتح نفس الشاشة على الكومبيوتر وقارن السطر بسطر.</p>
                <table className="mt-2 w-full text-start">
                  <tbody>
                    {[['الأرباح', compare.data.money.profit], ['الدرج', compare.data.money.drawer], ['قيمة المخزون', compare.data.money.stockValue], ['المتبقي عند العملاء', compare.data.money.customerRemaining], ['مستحقات الموردين', compare.data.money.supplierDue]].map(([label, value]) => (
                      <tr key={String(label)}><td className="py-0.5 text-muted">{label}</td><td className="py-0.5 font-semibold">{formatEgp(Number(value))}</td></tr>
                    ))}
                  </tbody>
                </table>
                <table className="mt-3 w-full text-start">
                  <thead><tr className="text-muted"><th className="py-0.5">الجدول</th><th className="py-0.5">صفوف</th><th className="py-0.5">مكرر</th></tr></thead>
                  <tbody>
                    {compare.data.tables.filter((t) => t.rows > 0 || t.duplicates > 0).map((t) => (
                      <tr key={t.tbl} className={t.duplicates > 0 ? 'text-warning' : undefined}>
                        <td className="py-0.5">{TABLE_LABEL[t.tbl] ?? t.tbl}</td>
                        <td className="py-0.5">{t.rows}</td>
                        <td className="py-0.5">{t.duplicates}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-muted">مكرر = صفوف بتقول نفس الحاجة أكتر من مرة. لو الرقم ده مش صفر على جهاز، المشكلة مش صف ناقص.</p>
              </>
            )}
          </div>
        )}
      </div>

      {/* The link, here, always visible. It was only in the first-run onboarding, so a man who had passed that screen had no
          way to sign in at all — and this card told him to press a button «فوق» that did not exist. */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {linkedKnown === true ? (
          <>
            <span className="text-xs leading-6 text-muted">مربوط بحساب Google</span>
            <Button size="sm" variant="outline" disabled={linking} onClick={() => void signOut()}>فصل الحساب</Button>
          </>
        ) : linkedKnown === false ? (
          <>
            <Button size="sm" disabled={linking} onClick={() => void linkNow()}>
              {linking ? 'جارٍ الربط…' : 'ربط حساب Google'}
            </Button>
            <span className="text-[11px] leading-6 text-muted">
              موافقة واحدة من جوجل: مين حضرتك، والنسخة على Drive. من غير ربط، البرنامج شغال على الجهاز ده لوحده.
            </span>
          </>
        ) : (
          // Neither yet: the state has not been read once. Offering «ربط» here is what told a linked man to link again.
          <span className="text-xs leading-6 text-muted">{status.isError ? 'بنجيب حالة الحساب…' : 'بنجيب حالة الحساب…'}</span>
        )}
      </div>

      {q.isError ? <p className="mt-3 text-sm text-muted">تعذّر قراءة قائمة الأسئلة.</p> : null}

      {(dropped.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><TriangleAlert size={16} aria-hidden="true" />دفعات متكررة</h3>
          <ul className="mt-2 space-y-3">
            {(dropped.data ?? []).map((d) => (
              <li key={`d${d.id}`} className="rounded-xl border border-border p-3">
                <p className="text-sm font-bold">{TABLE_LABEL[d.tbl] ?? 'دفعة'}{d.label ? `: ${d.label}` : ''} — {formatEgp(d.amount)}</p>
                {d.kind === 'suspect' ? (
                  <>
                    <p className="mt-1 text-xs leading-6 text-muted">
                      في دفعة تانية بنفس المبلغ على نفس الجهاز: {d.aAt ? formatDateTime(d.aAt) : ''} و{d.bAt ? formatDateTime(d.bAt) : ''}. الاتنين محسوبين زي ما هما، ولو دول دفعة واحدة تقدر تشيل واحدة من الجهاز.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={busy === d.id} onClick={() => void dismiss(d.id)}>دي دفعتين</Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="mt-1 text-xs leading-6 text-muted">
                      الدفعة دي طلعت نفس دفعة تانية بنفس المبلغ ونفس الوقت، فاتحسبت مرة واحدة. لو دي كانت دفعة حقيقية، سجّلها تاني.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={busy === d.id} onClick={() => void restore(d.id)}>دي كانت دفعة تانية</Button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {(notices.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><TriangleAlert size={16} aria-hidden="true" />الكومبيوتر شال</h3>
          <ul className="mt-2 space-y-3">
            {(notices.data ?? []).map((n) => (
              <li key={`n${n.id}`} className="rounded-xl border border-border p-3">
                <p className="text-sm font-bold">{TABLE_LABEL[n.tbl] ?? 'بيانات'}{n.label ? `: ${n.label}` : ''}</p>
                <p className="mt-1 text-xs leading-6 text-muted">الكومبيوتر شال الحاجة دي. لسه موجودة عندك زي ما هي، وانت اللي تقرر.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy === n.id} onClick={() => void answerNotice(n.id, 'deleted-here')}>شيلها من عندي كمان</Button>
                  <Button size="sm" variant="outline" disabled={busy === n.id} onClick={() => void answerNotice(n.id, 'kept')}>سيبها</Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {open.length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><TriangleAlert size={16} aria-hidden="true" />{changed(open.length)}</h3>
          {(status.data?.conflicts ?? 0) > open.length ? (
            <p className="mt-1 text-[11px] leading-6 text-muted">
              وفيه {(status.data?.conflicts ?? 0) - open.length} كمان — بنعرض الأحدث بس، وكلهم محفوظين وتقدر تجاوبهم واحد ورا التاني.
            </p>
          ) : null}
          <ul className="mt-2 space-y-3">
            {open.map((c) => (
              <li key={c.id} className="rounded-xl border border-border p-3">
                <p className="text-sm font-bold">{subject(c)}</p>
                <p className="mt-1 text-[11px] text-muted">{formatDateTime(c.at)}</p>
                <dl className="mt-2 space-y-2">
                  {c.fields.map((f) => (
                    <div key={f.column}>
                      <dt className="text-xs font-bold">{columnLabel(f.column)}</dt>
                      <dd className="mt-1 text-xs leading-6">
                        <span className="text-muted">على الموبايل:</span> {shownValue(f.column, f.local)}
                        <br />
                        <span className="text-muted">على الكومبيوتر:</span> {shownValue(f.column, f.remote)}
                      </dd>
                    </div>
                  ))}
                </dl>
                {/* the two real choices stay together; «بعدين» is always last and on its own. One exception: when the
                    computer already delivered this repair, keeping the phone's version would undo a delivery that cannot
                    be undone, so that choice is not offered — he gets the one direction that moves him forward and a
                    plain line saying why. */}
                {c.fields.length === 0 ? (
                  <p className="mt-3 rounded-lg bg-muted/40 p-2 text-xs leading-6">
                    مفيش فرق ظاهر بين الجهازين في البيانات دي — الاتنين شايفين نفس الحاجة.
                  </p>
                ) : null}
                {deliveredThere(c) ? (
                  <p className="mt-3 rounded-lg bg-muted/40 p-2 text-xs leading-6">
                    الكومبيوتر سلّم الفاتورة ومسجل الفلوس. التسليم مش بيترجع، فمفيش اختيار تاني هنا.
                  </p>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  {c.fields.length === 0 ? (
                    <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'local')}>خلاص</Button>
                  ) : (
                    <>
                      {deliveredThere(c) ? null : <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'local')}>احتفظ بقيمة الموبايل</Button>}
                      <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'remote')}>خد قيمة الكومبيوتر</Button>
                    </>
                  )}
                </div>
                <div className="mt-1">
                  <Button size="sm" variant="ghost" disabled={busy === c.id} onClick={() => setLater((x) => [...x, c.id])}>بعدين</Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <DuplicateNotice />

      {(recent.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><History size={16} aria-hidden="true" />آخر اللي اتحرك بين الجهازين</h3>
          <ul className="mt-2 space-y-1">
            {(recent.data ?? []).slice(0, 8).map((r) => (
              <li key={r.key} className="text-xs leading-6">
                <span className="block">{recentLine(r)}</span>
                <span className="block text-[11px] text-muted">{RECENT_DIRECTION[r.direction]} · {formatDateTime(r.at)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}
