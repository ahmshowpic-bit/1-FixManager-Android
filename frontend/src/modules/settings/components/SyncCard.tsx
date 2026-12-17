import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CloudDownload, History, Loader2, TriangleAlert } from 'lucide-react';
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

/** A review-log value in his words: scalars as themselves, a whole row named by its table only. */
const reviewValue = (column: string | null, raw: string | null): string => {
  if (raw === null || raw === '') return 'فاضي';
  try {
    const v = JSON.parse(raw) as unknown;
    if (v !== null && typeof v === 'object') return 'قيمة كاملة محفوظة في السجل';
    return shownValue(column ?? '', v);
  } catch { return shownValue(column ?? '', raw); }
};
const authorWord = (a: string | null): string => (a === 'pc' ? 'الكومبيوتر' : a === 'android' ? 'الموبايل' : 'جهاز تاني');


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
  // five seconds while the card is open: the numbers and the listener line move by themselves, as on the computer.
  // While pairing/bootstrap is in flight, poll faster so the progress step and chunk count move visibly
  // instead of looking hung between polls.
  const status = useQuery({
    queryKey: ['sync', 'status'] as const, queryFn: syncApi.status,
    refetchInterval: (query) => {
      const state = query.state.data?.bootstrap?.state;
      return state && ['pairing', 'bootstrapping', 'verifying'].includes(state) ? 2_000 : 5_000;
    },
  });
  // What this screen last knew about the link. A status request that is still loading, or that failed, must never turn a
  // linked account back into a «ربط حساب Google» button: the toast, the listener and the session all say linked, and a card
  // that asks him to link again looks like the app lost his account.
  const [linkedKnown, setLinkedKnown] = useState<boolean | null>(null);
  useEffect(() => { if (status.data) setLinkedKnown(status.data.signedIn === true); }, [status.data]);
  const notices = useQuery({ queryKey: ['sync', 'notices'] as const, queryFn: syncApi.notices });
  const dropped = useQuery({ queryKey: ['sync', 'dropped'] as const, queryFn: syncApi.dropped });
  const recent = useQuery({ queryKey: ['sync', 'recent'] as const, queryFn: syncApi.recent });
  const [later, setLater] = useState<number[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const [pairCode, setPairCode] = useState('');
  const [pairing, setPairing] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const boot = status.data?.bootstrap ?? null;
  const review = useQuery({
    queryKey: ['sync', 'review'] as const, queryFn: syncApi.review,
    enabled: (status.data?.review ?? 0) > 0,
  });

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

  const submitCode = async (): Promise<void> => {
    await runPending(setPairing, async () => {
      try {
        const r = await syncApi.submitPairing(pairCode.trim());
        setPairCode('');
        toast.success(r.bootstrap.state === 'verified'
          ? 'تم الربط، وبيانات الكومبيوتر وصلت واتأكدت.'
          : 'اتبعت الكود. سيب الكومبيوتر مفتوح، وأول نقلة هتوصل لوحدها.');
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'تعذّر إرسال الكود');
      }
    }, () => {
      void qc.invalidateQueries({ queryKey: ['sync', 'status'] });
      void qc.invalidateQueries({ queryKey: key });
    });
  };

  /**
   * «استبدال بيانات الموبايل ببيانات الكومبيوتر»: two steps, never one tap. The first press only opens
   * the explanation; the erase runs from the confirm inside it, and the phone then pairs as empty.
   */
  const replaceData = async (): Promise<void> => {
    await runPending(setReplacing, async () => {
      try {
        await syncApi.replaceData();
        setConfirmReplace(false);
        toast.success('اتمسحت بيانات المحل من الموبايل. اربطه بكود من الكومبيوتر، وأول نقلة هتوصله كاملة.');
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'تعذّر استبدال بيانات الموبايل');
      }
    }, () => {
      void qc.invalidateQueries({ queryKey: ['sync', 'status'] });
      void qc.invalidateQueries({ queryKey: key });
    });
  };

  const reviewSeen = async (): Promise<void> => {    try {
      await syncApi.reviewSeen();
      void qc.invalidateQueries({ queryKey: ['sync', 'review'] });
      void qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'تعذّر قفل السجل');
    }
  };

  /**
   * The first transfer, in his words: read-only until it verifies, then everything works by itself.
   * In-flight states carry a step label and, once chunks are counted, a progress fraction — a bare
   * «جارٍ الربط…» with nothing moving read as a hang on the real device.
   */
  const bootLine = ((): { text: string; warn?: boolean; step?: string; progress?: number } | null => {
    if (!boot) return null;
    // Disconnected is a stopped state, said plainly: no spinner, no progress bar
    // pretending the transfer is running while the account is unlinked.
    if (linkedKnown === false && boot.state !== 'unpaired') {
      return { warn: true, text: 'الحساب مفصول، فالمزامنة واقفة ومش هتتحرك لوحدها. اربط حساب Google تاني عشان تكمل من مكان ما وقفت.' };
    }
    switch (boot.state) {
      case 'verified': return { text: 'الموبايل مربوط بالكومبيوتر، والبيانات متأكدة على الجهازين.' };
      case 'pairing': return boot.detail === 'pairing-rejected'
        ? { text: 'الكود ما اتقبلش: يا غلط يا انتهت مدته. اطلب كود جديد من الكومبيوتر واكتبه هنا. الموبايل للقراءة بس لحد ما الربط يخلص.', warn: true }
        : {
          step: 'مستنيين موافقة الكومبيوتر…',
          text: 'الكود وصل للكومبيوتر ومستنيين يوافق على الربط. سيبه مفتوح، والموبايل للقراءة بس لحد ما أول نقلة تخلص وتتأكد.',
        };
      case 'bootstrapping': {
        const currentSection = boot.sections?.find((s) => s.state === 'current');
        return {
          step: currentSection
            ? `بنستلم ${currentSection.label}…${boot.chunksTotal > 0 ? ` وصل ${boot.chunksDone} من ${boot.chunksTotal}` : ''}`
            : boot.chunksTotal > 0
              ? `بنستلم بيانات المحل من الكومبيوتر: وصل ${boot.chunksDone} من ${boot.chunksTotal}…`
              : 'بنستلم بيانات المحل من الكومبيوتر…',
          progress: boot.chunksTotal > 0 ? Math.min(1, boot.chunksDone / boot.chunksTotal) : undefined,
          text: 'أول نقلة من الكومبيوتر شغالة، والأقسام بتوصل بالترتيب: الرئيسية الأول، وبعدها المخزون، وبعدها العملاء، وبعدها باقي الأقسام. الموبايل للقراءة بس لحد ما تخلص وتتأكد، وبعدها هيفتح لوحده.',
        };
      }
      case 'verifying': return {
        step: 'بنراجع البيانات سجل بسجل…',
        progress: 1,
        text: 'النقلة وصلت ودلوقتي بنتأكد إن كل سجل مطابق للكومبيوتر. الموبايل للقراءة بس لحد ما المراجعة تخلص، وبعدها هيفتح لوحده.',
      };
      case 'verify-failed': return {
        warn: true,
        text: boot.detail === 'phone-has-data'
          ? 'الموبايل ده عليه بيانات من قبل، فما استبدلناهاش ببيانات الكومبيوتر لوحدنا. لو الكومبيوتر هو الصح، خد نسخة احتياطية الأول وبعدها دوس «استبدال بيانات الموبايل ببيانات الكومبيوتر» تحت.'
          : 'أول نقلة ما اتأكدتش، فالموبايل لسه للقراءة بس وبيانات الكومبيوتر زي ما هي. جرّب الربط من جديد بكود جديد من الكومبيوتر.',
      };
      case 'fenced': return { warn: true, text: 'الكومبيوتر ما عادش معترف بالموبايل ده، فهو للقراءة بس. اربطه من جديد بكود من شاشة الكومبيوتر.' };
      case 'unpaired': return linkedKnown === true
        ? { text: 'لسه ما اتربطش بالكومبيوتر. من الكومبيوتر اطلب كود ربط واكتبه هنا، وأول نقلة هتوصل لوحدها.' }
        : null;
      default: return null;
    }
  })();
  // phone-has-data has ONE action: replace. Showing the code input beside it looped the
  // owner through code -> refusal -> code; the code returns after replace (unpaired).
  const needsCode = !!boot && ['unpaired', 'pairing', 'fenced'].includes(boot.state) && linkedKnown === true
    || (!!boot && boot.state === 'verify-failed' && boot.detail !== 'phone-has-data' && linkedKnown === true);

  return (
    <Card className="p-4">
      <h2 className="flex items-center gap-2 text-lg font-bold"><CloudDownload size={18} aria-hidden="true" />المزامنة مع الكومبيوتر</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
        التغييرات اللي بتعملها على الموبايل بتروح للكومبيوتر، واللي بتتعمل على الكومبيوتر بترجع للموبايل — وهي مفتوحة على الجهازين، بتوصل لوحدها من غير ما تعمل حاجة. لو نفس الحاجة اتغيرت على الجهازين، اللي يوصل الأول هو اللي يثبت، والتانية بتتحفظ في سجل تحت عشان تشوفها.
      </p>
      {/* What the last exchange did, in the same words as the computer's card: what left, what arrived, and when. A failure
          still wins, because silence is exactly what he spent an afternoon on. */}
      {runLine ? <p className={`mt-2 text-xs leading-6 ${runLine.tone === 'warning' ? 'text-warning' : 'text-muted'}`}>{runLine.text}</p> : null}
      {listenerLine ? <p className={`mt-2 text-xs leading-6 ${listenerLine.tone === 'warn' ? 'text-warning' : 'text-muted'}`}>{listenerLine.text}</p> : null}
      {status.isError ? <p className="mt-2 text-xs leading-6 text-warning">تعذّرت قراءة حالة المزامنة من الجهاز. بنحاول تاني لوحدنا — مش محتاج تربط الحساب تاني.</p> : null}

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
              {linking
                ? <><Loader2 size={16} className="animate-spin" aria-hidden="true" />بنربط حساب Google…</>
                : 'ربط حساب Google'}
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

      {bootLine ? (
        <div className={`mt-3 rounded-xl border border-border p-3 text-xs leading-6 ${bootLine.warn ? 'text-warning' : 'text-muted'}`}>
          {bootLine.step ? (
            <p className="flex items-center gap-2 font-bold text-foreground">
              <Loader2 size={16} className="shrink-0 animate-spin text-primary" aria-hidden="true" />
              {bootLine.step}
            </p>
          ) : null}
          {bootLine.progress !== undefined ? (
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted/40" role="progressbar"
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(bootLine.progress * 100)}
              aria-label="تقدم أول نقلة من الكومبيوتر">
              <div className="h-full rounded-full bg-primary transition-all duration-500"
                style={{ width: `${Math.round(bootLine.progress * 100)}%` }} />
            </div>
          ) : null}
          {boot?.sections?.length && ['bootstrapping', 'verifying'].includes(boot.state) ? (
            <ul className="mt-2 space-y-1" aria-label="أقسام النقلة واللي باقي منها">
              {boot.sections.map((section) => (
                <li key={section.key} className="flex items-center gap-2">
                  {section.state === 'done' ? (
                    <span className="font-bold text-primary" aria-hidden="true">✓</span>
                  ) : section.state === 'current' ? (
                    <Loader2 size={14} className="animate-spin text-primary" aria-hidden="true" />
                  ) : (
                    <span className="inline-block h-3.5 w-3.5 rounded-full border border-border" aria-hidden="true" />
                  )}
                  <span className={section.state === 'pending' ? 'text-muted' : 'font-bold text-foreground'}>
                    {section.label}
                    {section.state === 'done' ? ' — وصلت' : section.state === 'current' ? ' — بتستلم دلوقتي' : ' — لسه جاية'}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <p className={bootLine.step ? 'mt-2' : undefined}>{bootLine.text}</p>
          {boot?.stalled ? (
            <div className="mt-2">
              <p className="text-warning">النقلة واقفة من شوية ومفيش تقدم جديد وصل. اتأكد إن الكومبيوتر مفتوح وعلى النت، وبعدها دوس إعادة المحاولة.</p>
              <Button size="sm" variant="outline" className="mt-2" onClick={() => {
                void syncApi.run().catch(() => undefined)
                  .finally(() => { void qc.invalidateQueries({ queryKey: key }); });
              }}>إعادة المحاولة</Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {needsCode ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input value={pairCode} onChange={(e) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric" maxLength={6} placeholder="الكود من الكومبيوتر" aria-label="كود الربط من الكومبيوتر"
            className="w-44 rounded-xl border border-border bg-background px-3 py-2 text-center text-lg tracking-[0.4em]" />
          <Button size="sm" disabled={pairing || pairCode.length !== 6} onClick={() => void submitCode()}>
            {pairing
              ? <><Loader2 size={16} className="animate-spin" aria-hidden="true" />بنبعت الكود للكومبيوتر…</>
              : 'اربط بالكومبيوتر'}
          </Button>
        </div>
      ) : null}
      {boot?.canReplace ? (
        <div className="mt-3 rounded-xl border border-border p-3">
          <p className="text-xs leading-6 text-muted">
            الموبايل ده عليه بيانات محل من قبل. لو بيانات الكومبيوتر هي الصح، تقدر تستبدل بيانات الموبايل بيها: بيانات المحل اللي هنا تتمسح، والموبايل يرتبط بالكومبيوتر كأنه فاضي وتوصله نسخة كاملة منه.
          </p>
          {confirmReplace ? (
            <>
              <p className="mt-2 text-xs leading-6 text-warning">
                تأكيد أخير: بيانات المحل على الموبايل ده هتتمسح ومش هترجع من التطبيق. اتأكد الأول إن عندك نسخة احتياطية منها، وإن الكومبيوتر عليه البيانات الصح. التفعيل وقفل التطبيق وربط Drive مش هيتأثروا.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" disabled={replacing} onClick={() => void replaceData()}>
                  {replacing ? 'جارٍ الاستبدال…' : 'أيوه، استبدل البيانات'}
                </Button>
                <Button size="sm" variant="outline" disabled={replacing} onClick={() => setConfirmReplace(false)}>إلغاء</Button>
              </div>
            </>
          ) : (
            <div className="mt-3">
              <Button size="sm" variant="outline" onClick={() => setConfirmReplace(true)}>
                استبدال بيانات الموبايل ببيانات الكومبيوتر
              </Button>
            </div>
          )}
        </div>
      ) : null}

      {(review.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><History size={16} aria-hidden="true" />حاجات اتغيرت على الجهازين</h3>
          <p className="mt-1 text-xs leading-6 text-muted">اللي وصل الأول ثبت، والتانية محفوظة هنا عشان تشوفها. مفيش حاجة واقفة عليها.</p>
          <ul className="mt-2 space-y-2">
            {(review.data ?? []).slice(0, 10).map((r) => (
              <li key={r.id} className="rounded-xl border border-border p-3 text-xs leading-6">
                <span className="font-bold">{TABLE_LABEL[r.tbl] ?? 'بيانات'}{r.column ? `: ${columnLabel(r.column)}` : ''}</span>
                <br /><span className="text-muted">اللي ثبت ({authorWord(r.keptAuthor)}):</span> {reviewValue(r.column, r.kept)}
                <br /><span className="text-muted">اللي اتحفظ هنا ({authorWord(r.lostAuthor)}):</span> {reviewValue(r.column, r.lost)}
              </li>
            ))}
          </ul>
          <div className="mt-2">
            <Button size="sm" variant="outline" onClick={() => void reviewSeen()}>شفتها، اقفل السجل</Button>
          </div>
        </div>
      ) : null}

      {q.isError ? <p className="mt-3 text-sm text-muted">تعذّرت قراءة قائمة الأسئلة.</p> : null}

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

      {(status.data?.waiting ?? 0) > 0 ? (
        <p className="mt-3 text-[11px] leading-6 text-muted">
          {(status.data?.waiting ?? 0) === 1 ? 'فيه حركة مستنية' : `فيه ${status.data?.waiting} حاجات مستنية`} لحد ما توصل الحاجة اللي بتشاور عليها — هتتنقل لوحدها، مفيش حاجة تتعمل.
        </p>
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
