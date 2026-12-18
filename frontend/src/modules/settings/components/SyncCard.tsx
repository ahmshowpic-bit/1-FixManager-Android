import { useQuery, useQueryClient } from '@tanstack/react-query';
import { customerError } from '@/lib/customerMessage';
import { CloudDownload, History, Loader2, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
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
import { effectiveLinked, needsPairingCode } from '@/lib/syncLinkState';

const key = ['sync', 'conflicts'] as const;

/** Money is stored in piastres; everything else is shown as it is. */
const MONEY = new Set(['amount', 'total', 'parts_total', 'labor_cost', 'discount', 'price', 'cost_price', 'sale_price', 'paid', 'remaining']);
const COLUMN_LABEL: Record<string, string> = {
  name: 'الاسم', phone: 'الهاتف', address: 'العنوان', notes: 'ملاحظات', note: 'ملاحظة',
  problem: 'العيب', device_model: 'الموديل', device_type: 'النوع', status: 'الحالة', to_status: 'الحالة الجديدة',
  labor_cost: 'المصنعية', parts_total: 'قيمة القطع', discount: 'الخصم', total: 'الإجمالي',
  amount: 'المبلغ', quantity: 'الكمية', min_quantity: 'أقل كمية', price: 'السعر',
  cost_price: 'سعر الشراء', sale_price: 'سعر البيع', reason: 'السبب', kind: 'النوع',
  code_prefix: 'بادئة الكود', code_number: 'رقم الكود',
};
/** Which way a change went, in the words of the device he is holding. */
const RECENT_DIRECTION: Record<SyncRecent['direction'], string> = { in: 'من الكمبيوتر', out: 'إلى الكمبيوتر' };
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
  n === 1 ? 'تغيّر عنصر واحد على الجهازين' : n === 2 ? 'تغيّر عنصران على الجهازين' : `تغيّرت ${n} عناصر على الجهازين`;

const money = (v: unknown): string => (typeof v === 'number' ? formatEgp(v) : String(v ?? ''));

/** Something that looks like a stored timestamp, so a raw ISO string never reaches the screen. */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/** What he reads instead of a column name. An unknown column never shows its own name. */
export const columnLabel = (column: string): string => COLUMN_LABEL[column] ?? 'قيمة';

/** What he reads instead of a raw stored value: money as money, a status as its name, a date as a date. */
export const shownValue = (column: string, value: unknown): string => {
  if (column === 'deleted_at') return value ? 'محذوف' : 'موجود';
  if (value === null || value === undefined || value === '') return 'فارغ';
  if (column === 'status' || column === 'to_status') return REPAIR_STATUS_LABEL[value as RepairStatus] ?? String(value);
  if (MONEY.has(column)) return money(value);
  if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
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
  if (raw === null || raw === '') return 'فارغ';
  try {
    const v = JSON.parse(raw) as unknown;
    if (v !== null && typeof v === 'object') return 'قيمة كاملة محفوظة في السجل';
    return shownValue(column ?? '', v);
  } catch { return shownValue(column ?? '', raw); }
};
const authorWord = (a: string | null): string => (a === 'pc' ? 'الكمبيوتر' : a === 'android' ? 'الهاتف' : 'جهاز آخر');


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
  // While pairing or the first transfer is in flight, poll every two seconds so the
  // section progress moves visibly instead of looking hung. Once settled, ten seconds
  // is enough: the card only needs to notice new questions, and polling faster was
  // re-reading the whole status (counts, bootstrap, review) for no visible change.
  const status = useQuery({
    queryKey: ['sync', 'status'] as const, queryFn: syncApi.status,
    refetchInterval: (query) => {
      const state = query.state.data?.bootstrap?.state;
      return query.state.data?.bootstrap?.reconciling || (state && ['pairing', 'bootstrapping', 'verifying'].includes(state)) ? 2_000 : 10_000;
    },
  });
  // What this screen last knew about the link. A status request that is still loading, or that failed, must never turn a
  // linked account back into a «ربط حساب Google» button: the toast, the listener and the session all say linked, and a card
  // that asks him to link again looks like the app lost his account.
  const [linkedKnown, setLinkedKnown] = useState<boolean | null>(null);
  // When he last pressed link/disconnect himself. A status answer older than that press predates it and must
  // not flip the card back; every fresher answer rules, including one that says the session died.
  const linkActionAt = useRef(0);
  useEffect(() => {
    if (status.data && status.dataUpdatedAt > linkActionAt.current) setLinkedKnown(status.data.signedIn === true);
  }, [status.data, status.dataUpdatedAt]);
  // The question/notice/payment lists have no poll of their own, so a change that
  // arrived while this card was open used to stay invisible until the screen was
  // reopened. The status poll already carries their counts: when a count moves,
  // refresh exactly that list — no extra polling, no stale questions.
  const seenCounts = useRef<string | null>(null);
  useEffect(() => {
    const d = status.data;
    if (!d) return;
    const counts = `${d.conflicts}|${d.notices}|${d.dropped ?? 0}|${d.review ?? 0}`;
    if (seenCounts.current === null) { seenCounts.current = counts; return; }
    if (seenCounts.current === counts) return;
    seenCounts.current = counts;
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['sync', 'notices'] });
    void qc.invalidateQueries({ queryKey: ['sync', 'dropped'] });
    void qc.invalidateQueries({ queryKey: ['sync', 'review'] });
    void qc.invalidateQueries({ queryKey: ['sync', 'duplicates'] });
  }, [status.data, qc]);
  const notices = useQuery({ queryKey: ['sync', 'notices'] as const, queryFn: syncApi.notices });
  const dropped = useQuery({ queryKey: ['sync', 'dropped'] as const, queryFn: syncApi.dropped });
  const recent = useQuery({ queryKey: ['sync', 'recent'] as const, queryFn: syncApi.recent });
  const [compareOpen, setCompareOpen] = useState(false);
  const compare = useQuery({ queryKey: ['sync', 'compare'] as const, queryFn: () => syncApi.compare(), enabled: compareOpen, refetchInterval: compareOpen ? 10_000 : false });
  const [later, setLater] = useState<number[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const [pairCode, setPairCode] = useState('');
  const [pairing, setPairing] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const boot = status.data?.bootstrap ?? null;
  const review = useQuery({
    queryKey: ['sync', 'review'] as const, queryFn: syncApi.review,
    enabled: (status.data?.review ?? 0) > 0,
  });

  const open = questions.filter((c) => !later.includes(c.id));
  const errorLine = lastSyncError();
  const runLine = syncRunLine({ last: lastSyncResult(), at: lastSyncAt(), error: errorLine }, formatDateTime);
  /**
   * One calm line about whether changes arrive by themselves. The mechanism and its
   * counters are programmer detail and never reach the screen; only the state the
   * customer can act on is shown, in formal Arabic.
   */
  const lh = status.data?.listener;
  const why = status.data?.listenerWhy;
  // One truth: a fresh status that says the session is gone beats any remembered «مرتبط» flag, so the card
  // shows «ربط حساب Google» — never «مرتبط» beside an error asking him to link (lib/syncLinkState).
  const linked = effectiveLinked({ linkedKnown, listenerWhy: why, statusFresh: status.dataUpdatedAt > linkActionAt.current });
  const syncStateLine = ((): { text: string; tone: 'ok' | 'warn' } | null => {
    if (lh?.state === 'live') return { text: 'المزامنة تعمل. تصل التغييرات تلقائيًا بين الهاتف والكمبيوتر.', tone: 'ok' };
    if (lh?.state === 'attaching') return { text: 'جارٍ الاتصال بالمزامنة…', tone: 'ok' };
    if (lh?.state === 'error') return { text: 'توقفت المزامنة مؤقتًا. عملك محفوظ، وستصل التغييرات عند فتح التطبيق مرة أخرى.', tone: 'warn' };
    if (why === 'no-session') return { text: 'المزامنة متوقفة لأن الحساب غير مرتبط. اربط حساب Google أدناه لتصل التغييرات تلقائيًا.', tone: 'warn' };
    if (why === 'no-token') return { text: 'المزامنة متوقفة لانتهاء تصريح الحساب. افصل الحساب ثم اربطه مرة أخرى.', tone: 'warn' };
    if (why === 'no-config') return { text: 'المزامنة غير مهيأة في هذه النسخة.', tone: 'warn' };
    if (why === 'sdk') return { text: 'تعذّر الاتصال بالمزامنة. عملك محفوظ، وستصل التغييرات عند فتح التطبيق مرة أخرى.', tone: 'warn' };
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
        await linkGoogleAccount();
        linkActionAt.current = Date.now();
        setLinkedKnown(true);                 // the session is live now; the card must not wait for the next poll to say so
        toast.success('تم ربط حساب Google. المزامنة تعمل الآن.');
      } catch (e) {
        const m = (e as Error)?.message ?? '';
        if (m === 'cancelled') toast('تم إلغاء الربط. يمكنك المحاولة مرة أخرى في أي وقت.');
        else toast.error(customerError(e, 'تعذّر ربط الحساب. حاول مرة أخرى.'));
      }
    }, () => {
      void qc.invalidateQueries({ queryKey: ['sync'] });
      void qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    });
  };

  const signOut = async (): Promise<void> => {
    await runPending(setLinking, async () => {
      await signOutQueue();
      linkActionAt.current = Date.now();
      setLinkedKnown(false);
      toast.success('تم فصل الحساب. يعمل التطبيق الآن على هذا الجهاز فقط.');
    }, () => void qc.invalidateQueries({ queryKey: ['sync', 'status'] }));
  };

  const answerNotice = async (id: number, choice: 'deleted-here' | 'kept'): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.resolveNotice(id, choice);
      toast.success(choice === 'deleted-here' ? 'تم حذفه من هذا الهاتف أيضًا.' : 'تم الاحتفاظ به كما هو.');
      void qc.invalidateQueries({ queryKey: ['sync', 'notices'] });
    } catch (e) {
      toast.error(customerError(e, 'تعذّر تسجيل الاختيار'));
    } finally {
      setBusy(null);
    }
  };

  const restore = async (id: number): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.restoreDropped(id);
      toast.success('تم تسجيلها دفعة مستقلة.');
      void qc.invalidateQueries({ queryKey: ['sync', 'dropped'] });
    } catch (e) {
      toast.error(customerError(e, 'تعذّر تسجيل الدفعة'));
    } finally {
      setBusy(null);
    }
  };

  const dismiss = async (id: number): Promise<void> => {
    setBusy(id);
    try {
      await syncApi.dismissSuspect(id);
      toast.success('تم التأكيد: هما دفعتان مستقلتان.');
      void qc.invalidateQueries({ queryKey: ['sync', 'dropped'] });
    } catch (e) {
      toast.error(customerError(e, 'تعذّر تسجيل الاختيار'));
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
      toast.success(choice === 'remote' ? 'تم استخدام قيمة الكمبيوتر.' : 'تم الاحتفاظ بقيمة الهاتف.');
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    } catch (e) {
      toast.error(customerError(e, 'تعذّر تسجيل الاختيار'));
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
          ? 'تم الربط، ووصلت بيانات الكمبيوتر وتم التحقق منها.'
          : 'تم إرسال الكود. اترك الكمبيوتر مفتوحًا، وسيصل النقل الأول تلقائيًا.');
      } catch (e) {
        // The session died under a card that said «مرتبط»: flip to the link button at once, in the same
        // words the error uses, instead of leaving the contradiction on screen until the next poll.
        if (/اربط حساب Google|لا يوجد حساب Google/.test((e as Error)?.message ?? '')) {
          linkActionAt.current = Date.now();
          setLinkedKnown(false);
        }
        toast.error(customerError(e, 'تعذّر إرسال الكود'));
      }
    }, () => {
      void qc.invalidateQueries({ queryKey: ['sync', 'status'] });
      void qc.invalidateQueries({ queryKey: key });
    });
  };

  /**
   * «استبدال بيانات الهاتف ببيانات الكمبيوتر»: two steps, never one tap. The first press only opens
   * the explanation; the erase runs from the confirm inside it, and the phone then pairs as empty.
   */
  const replaceData = async (): Promise<void> => {
    await runPending(setReplacing, async () => {
      try {
        await syncApi.replaceData();
        setConfirmReplace(false);
        toast.success('تم حذف بيانات المحل من الهاتف. سيصل النقل الأول من الكمبيوتر تلقائيًا دون أي خطوة أخرى.');
      } catch (e) {
        toast.error(customerError(e, 'تعذّر استبدال بيانات الهاتف.'));
      }
    }, () => {
      void qc.invalidateQueries({ queryKey: ['sync', 'status'] });
      void qc.invalidateQueries({ queryKey: key });
    });
  };

  const retryNow = async (): Promise<void> => {
    await runPending(setRetrying, async () => {
      try {
        await syncApi.retry();
        toast.success('أُلغي العمل السابق، وبدأ نقل جديد من الكمبيوتر تلقائيًا دون أي خطوة أخرى.');
      } catch (e) {
        toast.error(customerError(e, 'تعذّرت إعادة المحاولة. ستُعاد تلقائيًا في الخلفية.'));
      }
    }, () => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ['sync', 'status'] }); });
  };

  const reviewSeen = async (): Promise<void> => {    try {
      await syncApi.reviewSeen();
      void qc.invalidateQueries({ queryKey: ['sync', 'review'] });
      void qc.invalidateQueries({ queryKey: ['sync', 'status'] });
    } catch (e) {
      toast.error(customerError(e, 'تعذّر إغلاق السجل.'));
    }
  };

  /**
   * The first transfer, in his words: read-only until it verifies, then everything works by itself.
   * In-flight states carry a step label and, once chunks are counted, a progress fraction — a bare
   * «جارٍ الربط…» with nothing moving read as a hang on the real device.
   */
  const bootLine = ((): { text: string; warn?: boolean; step?: string; progress?: number; paused?: boolean } | null => {
    if (!boot) return null;
    // Disconnected is a stopped state, said plainly: no spinner, no progress bar
    // pretending the transfer is running while the account is unlinked.
    if (linked === false && boot.state !== 'unpaired') {
      return { warn: true, text: 'الحساب مفصول، والمزامنة متوقفة. أعد ربط حساب Google لتستكمل من حيث توقفت.' };
    }
    // Computer closed mid-transfer: paused and waiting, never a receiving
    // spinner aimed at a shut PC. Resumes by itself when the computer reopens.
    if (boot.transferPaused) {
      return {
        paused: true,
        step: 'النقل في الانتظار — الكمبيوتر غير متصل',
        progress: boot.chunksTotal > 0 ? Math.min(1, boot.chunksDone / boot.chunksTotal) : undefined,
        text: 'النقل الأول متوقف مؤقتًا لأن الكمبيوتر غير متصل. افتح البرنامج على الكمبيوتر وسيستكمل النقل تلقائيًا من حيث توقف، دون أي خطوة أخرى. يبقى الهاتف للقراءة فقط حتى يكتمل النقل ويتم التحقق منه.',
      };
    }
    if (boot.reconciling) return {
      step: 'جارٍ مطابقة البيانات…',
      progress: boot.state === 'bootstrapping' && boot.chunksTotal > 0 ? Math.min(1, boot.chunksDone / boot.chunksTotal) : undefined,
      text: 'وُجد اختلاف بين بيانات الجهازين، وتتم مطابقته تلقائيًا على بيانات الكمبيوتر. أبقِ الجهازين مفتوحين حتى تنتهي المطابقة.',
    };
    switch (boot.state) {
      case 'verified': return { text: 'الهاتف مرتبط بالكمبيوتر، والبيانات مؤكدة على الجهازين.' };
      case 'pairing': return boot.detail === 'pairing-rejected'
        ? { text: 'لم يُقبل الكود؛ فقد يكون غير صحيح أو منتهيًا. اطلب كودًا جديدًا من الكمبيوتر وأدخله هنا. يبقى الهاتف للقراءة فقط حتى يكتمل الربط.', warn: true }
        : {
          step: 'في انتظار موافقة الكمبيوتر…',
          text: 'وصل الكود إلى الكمبيوتر، وننتظر موافقته على الربط. اتركه مفتوحًا. يبقى الهاتف للقراءة فقط حتى يكتمل النقل الأول ويتم التحقق منه.',
        };
      case 'bootstrapping': {
        const currentSection = boot.sections?.find((s) => s.state === 'current');
        return {
          step: currentSection
            ? `جارٍ استلام ${currentSection.label}…${boot.chunksTotal > 0 ? ` اكتمل ${Math.round((boot.chunksDone / boot.chunksTotal) * 100)}٪` : ''}`
            : boot.chunksTotal > 0
              ? `جارٍ استلام بيانات المحل من الكمبيوتر: اكتمل ${Math.round((boot.chunksDone / boot.chunksTotal) * 100)}٪…`
              : 'جارٍ استلام بيانات المحل من الكمبيوتر…',
          progress: boot.chunksTotal > 0 ? Math.min(1, boot.chunksDone / boot.chunksTotal) : undefined,
          text: 'النقل الأول من الكمبيوتر جارٍ، وتصل الأقسام بالترتيب: الرئيسية، ثم المخزون، ثم العملاء، ثم بقية الأقسام. يبقى الهاتف للقراءة فقط حتى يكتمل النقل ويتم التحقق منه، ثم يفتح تلقائيًا.',
        };
      }
      case 'verifying': {
        const m = /^(applying|verifying):(\d+)\/(\d+)$/.exec(boot.detail ?? '');
        const doneRows = m ? Number(m[2]) : 0;
        const totalRows = m ? Number(m[3]) : 0;
        const applying = m?.[1] === 'applying';
        return {
          step: applying
            ? `جارٍ تطبيق بيانات المحل دفعة واحدة: ${doneRows.toLocaleString('ar-EG')} من ${totalRows.toLocaleString('ar-EG')} سجل…`
            : 'جارٍ التحقق من البيانات سجلًا بسجل…',
          progress: applying && totalRows > 0 ? Math.min(1, doneRows / totalRows) : 1,
          text: 'وصل النقل كاملًا، ويُطبَّق الآن دفعة واحدة ثم يتم التحقق من مطابقة كل سجل للكمبيوتر. لن تظهر بيانات ناقصة؛ يبقى الهاتف للقراءة فقط حتى ينتهي التحقق، ثم يفتح تلقائيًا.',
        };
      }
      case 'verify-failed': return {
        warn: true,
        text: boot.detail === 'phone-has-data' && boot.canReplace
          ? 'يحتوي هذا الهاتف على بيانات سابقة، لذلك لم تُستبدل تلقائيًا. إذا كانت بيانات الكمبيوتر هي الصحيحة، احفظ نسخة احتياطية أولًا، ثم اضغط «استبدال بيانات الهاتف ببيانات الكمبيوتر» أدناه.'
          : 'النقل الأول لم يكتمل بعد، وسيستكمل تلقائيًا من الكمبيوتر دون أي خطوة أخرى. اترك الجهازين مفتوحين؛ يبقى الهاتف للقراءة فقط حتى يتم التحقق من البيانات.',
      };
      case 'fenced': return { warn: true, text: 'لم يعد الكمبيوتر يعترف بهذا الهاتف، لذلك فهو للقراءة فقط. اربطه من جديد بكود من شاشة الكمبيوتر.' };
      case 'unpaired': return boot.detail === 'replaced'
        ? { step: 'جارٍ الارتباط بالكمبيوتر تلقائيًا…', text: 'تم استبدال بيانات الهاتف كما أكدت. اترك الجهازين مفتوحين، وسيصل النقل الأول كاملًا ويتم التحقق منه دون أي خطوة أخرى.' }
        : linked === true
          ? { text: 'لم يتم الربط بالكمبيوتر بعد. اطلب كود ربط من الكمبيوتر وأدخله هنا، وسيصل النقل الأول تلقائيًا.' }
          : null;
      default: return null;
    }
  })();
  // phone-has-data has ONE action: replace. Showing the code input beside it looped the
  // owner through code -> refusal -> code; the code returns after replace (unpaired).
  const needsCode = needsPairingCode(boot, linked);

  return (
    <Card className="p-4">
      <h2 className="flex items-center gap-2 text-lg font-bold"><CloudDownload size={18} aria-hidden="true" />المزامنة مع الكمبيوتر</h2>
      <p className="mt-1 text-xs leading-6 text-muted">
        تصل تغييرات الهاتف إلى الكمبيوتر، وتعود تغييرات الكمبيوتر إلى الهاتف تلقائيًا أثناء فتح التطبيق على الجهازين. إذا تغيّر العنصر نفسه على الجهازين، يُعتمد ما يصل أولًا، ويُحفظ الآخر في السجل أدناه للمراجعة.
      </p>
      {/* What the last exchange did, in the same words as the computer's card: what left, what arrived, and when. A failure
          still wins, because silence is exactly what he spent an afternoon on. */}
      {boot?.peerOnline === true ? <p className="mt-2 text-xs leading-6 text-muted">الكمبيوتر متصل الآن.</p>
        : boot?.peerOnline === false && boot.peerLastSeenAt ? <p className="mt-2 text-xs leading-6 text-warning">الكمبيوتر غير متصل — آخر ظهور: {new Date(boot.peerLastSeenAt).toLocaleString('ar-EG')}.</p> : null}
      {boot?.backup ? <p className="mt-2 text-xs leading-6 text-muted">{boot.backup.peerDoneAt && (!boot.backup.ownDoneAt || boot.backup.peerDoneAt > boot.backup.ownDoneAt)
        ? `آخر نسخة احتياطية رفعها الكمبيوتر: ${new Date(boot.backup.peerDoneAt).toLocaleString('ar-EG')}. نسخة واحدة يوميًا للجهازين.`
        : boot.backup.ownDoneAt ? `آخر نسخة احتياطية رفعها الهاتف: ${new Date(boot.backup.ownDoneAt).toLocaleString('ar-EG')}. نسخة واحدة يوميًا للجهازين.`
        : 'النسخة الاحتياطية اليومية واحدة للجهازين: يرفعها الكمبيوتر، والهاتف يرفعها مكانه إذا غاب.'}</p> : null}
      {runLine ? <p className={`mt-2 text-xs leading-6 ${runLine.tone === 'warning' ? 'text-warning' : 'text-muted'}`}>{runLine.text}</p> : null}
      {syncStateLine ? <p className={`mt-2 text-xs leading-6 ${syncStateLine.tone === 'warn' ? 'text-warning' : 'text-muted'}`}>{syncStateLine.text}</p> : null}
      {status.isError ? <p className="mt-2 text-xs leading-6 text-warning">تعذّرت قراءة حالة المزامنة. ستتم المحاولة تلقائيًا؛ لا حاجة إلى ربط الحساب مرة أخرى.</p> : null}

      {/* The link, here, always visible. It was only in the first-run onboarding, so a man who had passed that screen had no
          way to sign in at all — and this card told him to press a button «فوق» that did not exist. */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {linked === true ? (
          <>
            <span className="text-xs leading-6 text-muted">مرتبط بحساب Google</span>
            <Button size="sm" variant="outline" disabled={linking} onClick={() => void signOut()}>فصل الحساب</Button>
          </>
        ) : linked === false ? (
          <>
            <Button size="sm" disabled={linking} onClick={() => void linkNow()}>
              {linking
                ? <><Loader2 size={16} className="animate-spin" aria-hidden="true" />جارٍ ربط حساب Google…</>
                : 'ربط حساب Google'}
            </Button>
            <span className="text-[11px] leading-6 text-muted">
              {why === 'no-session' || why === 'no-token'
                ? 'انتهت جلسة حساب Google على هذا الهاتف، فتوقفت المزامنة. أعد ربط الحساب لتستكمل من حيث توقفت؛ بياناتك على الهاتف كما هي.'
                : 'موافقة واحدة من Google للتحقق من الحساب وحفظ النسخة الاحتياطية في Drive. دون ربط، يعمل التطبيق على هذا الجهاز فقط.'}
            </span>
          </>
        ) : (
          // Neither yet: the state has not been read once. Offering «ربط» here is what told a linked man to link again.
          <span className="text-xs leading-6 text-muted">'جارٍ قراءة حالة الحساب…'</span>
        )}
      </div>

      {bootLine ? (
        <div className={`mt-3 rounded-xl border border-border p-3 text-xs leading-6 ${bootLine.warn ? 'text-warning' : 'text-muted'}`}>
          {bootLine.step ? (
            <p className="flex items-center gap-2 font-bold text-foreground">
              {bootLine.paused
                ? <span className="inline-block h-3.5 w-3.5 shrink-0 rounded-full border border-border" aria-hidden="true" />
                : <Loader2 size={16} className="shrink-0 animate-spin text-primary" aria-hidden="true" />}
              {bootLine.step}
            </p>
          ) : null}
          {bootLine.progress !== undefined ? (
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted/40" role="progressbar"
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(bootLine.progress * 100)}
              aria-label="تقدم النقل الأول من الكمبيوتر">
              <div className="h-full rounded-full bg-primary transition-all duration-500"
                style={{ width: `${Math.round(bootLine.progress * 100)}%` }} />
            </div>
          ) : null}
          {boot?.sections?.length && ['bootstrapping', 'verifying'].includes(boot.state) ? (
            <ul className="mt-2 space-y-1" aria-label="أقسام النقل الأول">
              {boot.sections.map((section) => (
                <li key={section.key} className="flex items-center gap-2">
                  {section.state === 'done' ? (
                    <span className="font-bold text-primary" aria-hidden="true">✓</span>
                  ) : section.state === 'current' && !boot.transferPaused ? (
                    <Loader2 size={14} className="animate-spin text-primary" aria-hidden="true" />
                  ) : (
                    <span className="inline-block h-3.5 w-3.5 rounded-full border border-border" aria-hidden="true" />
                  )}
                  <span className={section.state === 'pending' ? 'text-muted' : 'font-bold text-foreground'}>
                    {section.label}
                    {section.state === 'done' ? ' — وصل، بانتظار التطبيق والتحقق' : section.state === 'current' && !boot.transferPaused ? ' — جارٍ الاستلام' : ' — في الانتظار'}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <p className={bootLine.step ? 'mt-2' : undefined}>{bootLine.text}</p>
          {boot?.stalled ? (
            <div className="mt-2">
              <p className="text-warning">توقف النقل منذ فترة دون تقدم جديد. ستُلغى المحاولة الحالية ويبدأ نقل جديد من الكمبيوتر تلقائيًا؛ تأكد فقط من أنه مفتوح ومتصل بالإنترنت.</p>
              <Button size="sm" variant="outline" className="mt-2" disabled={retrying} onClick={() => void retryNow()}>
                {retrying ? <><Loader2 size={16} className="animate-spin" aria-hidden="true" />جارٍ إعادة المحاولة…</> : 'إعادة المحاولة'}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {needsCode ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input value={pairCode} onChange={(e) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric" maxLength={6} placeholder="الكود من الكمبيوتر" aria-label="كود الربط من الكمبيوتر"
            className="w-44 rounded-xl border border-border bg-background px-3 py-2 text-center text-lg tracking-[0.4em]" />
          <Button size="sm" disabled={pairing || pairCode.length !== 6} onClick={() => void submitCode()}>
            {pairing
              ? <><Loader2 size={16} className="animate-spin" aria-hidden="true" />جارٍ إرسال الكود إلى الكمبيوتر…</>
              : 'الربط بالكمبيوتر'}
          </Button>
        </div>
      ) : null}
      {boot?.canReplace ? (
        <div className="mt-3 rounded-xl border border-border p-3">
          <p className="text-xs leading-6 text-muted">
            يحتوي هذا الهاتف على بيانات محل سابقة. إذا كانت بيانات الكمبيوتر هي الصحيحة، يمكنك استبدال بيانات الهاتف بها: تُحذف بيانات المحل الحالية، ثم يرتبط الهاتف بالكمبيوتر ويستلم نسخة كاملة منه.
          </p>
          {confirmReplace ? (
            <>
              <p className="mt-2 text-xs leading-6 text-warning">
                تأكيد أخير: ستُحذف بيانات المحل من هذا الهاتف ولا يمكن استعادتها من التطبيق. تأكد أولًا من وجود نسخة احتياطية، ومن أن الكمبيوتر يحتوي على البيانات الصحيحة. لن يتأثر التفعيل أو قفل التطبيق أو ربط Drive.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" disabled={replacing} onClick={() => void replaceData()}>
                  {replacing ? 'جارٍ الاستبدال…' : 'نعم، استبدال البيانات'}
                </Button>
                <Button size="sm" variant="outline" disabled={replacing} onClick={() => setConfirmReplace(false)}>إلغاء</Button>
              </div>
            </>
          ) : (
            <div className="mt-3">
              <Button size="sm" variant="outline" onClick={() => setConfirmReplace(true)}>
                استبدال بيانات الهاتف ببيانات الكمبيوتر
              </Button>
            </div>
          )}
        </div>
      ) : null}

      {(review.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><History size={16} aria-hidden="true" />عناصر تغيّرت على الجهازين</h3>
          <p className="mt-1 text-xs leading-6 text-muted">اعتُمد ما وصل أولًا، وحُفظ الآخر هنا للمراجعة. لا يتوقف أي عمل على هذا السجل.</p>
          <ul className="mt-2 space-y-2">
            {(review.data ?? []).slice(0, 10).map((r) => (
              <li key={r.id} className="rounded-xl border border-border p-3 text-xs leading-6">
                <span className="font-bold">{TABLE_LABEL[r.tbl] ?? 'بيانات'}{r.column ? `: ${columnLabel(r.column)}` : ''}</span>
                <br /><span className="text-muted">المعتمد ({authorWord(r.keptAuthor)}):</span> {reviewValue(r.column, r.kept)}
                <br /><span className="text-muted">المحفوظ للمراجعة ({authorWord(r.lostAuthor)}):</span> {reviewValue(r.column, r.lost)}
              </li>
            ))}
          </ul>
          <div className="mt-2">
            <Button size="sm" variant="outline" onClick={() => void reviewSeen()}>تمت المراجعة، إغلاق السجل</Button>
          </div>
        </div>
      ) : null}

      <div className="mt-3">
        <Button size="sm" variant="outline" onClick={() => setCompareOpen((v) => !v)}>{compareOpen ? 'إخفاء مقارنة الجهازين' : 'مقارنة الجهازين'}</Button>
        {compareOpen && (
          <div className="mt-2 rounded-lg border border-border p-3 text-xs leading-6">
            {compare.isError ? <p className="text-warning">تعذّرت قراءة أرقام الجهاز. حاول مرة أخرى بعد قليل.</p> : null}
            {compare.data && (
              <>
                <p className="text-muted">أرقام هذا الجهاز فقط. افتح الشاشة نفسها على الكمبيوتر وقارن سطرًا بسطر.</p>
                <table className="mt-2 w-full text-start"><tbody>
                  {[['الأرباح', compare.data.money.profit], ['الدرج', compare.data.money.drawer], ['قيمة المخزون', compare.data.money.stockValue], ['المتبقي عند العملاء', compare.data.money.customerRemaining], ['مستحقات الموردين', compare.data.money.supplierDue]].map(([label, value]) => (
                    <tr key={String(label)}><td className="py-0.5 text-muted">{label}</td><td className="py-0.5 font-semibold">{formatEgp(Number(value))}</td></tr>
                  ))}
                </tbody></table>
                {(compare.data.owing ?? []).length ? (
                  <table className="mt-3 w-full text-start">
                    <thead><tr className="text-muted"><th className="py-0.5">عميل عليه مبلغ</th><th className="py-0.5">الأجهزة</th><th className="py-0.5">المتبقي</th></tr></thead>
                    <tbody>{(compare.data.owing ?? []).map((o) => (
                      <tr key={o.uid ?? o.name}><td className="py-0.5">{o.name}</td><td className="py-0.5">{o.repairs}</td><td className="py-0.5 font-semibold">{formatEgp(o.owed)}</td></tr>
                    ))}</tbody>
                  </table>
                ) : null}
                <p className="mt-2 text-muted">إذا اختلفت قائمة العملاء المدينين بين الجهازين، تُصحح تلقائيًا من الكمبيوتر عند استقرار المزامنة.</p>
              </>
            )}
          </div>
        )}
      </div>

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
                      توجد دفعة أخرى بالمبلغ نفسه على الجهاز نفسه: {d.aAt ? formatDateTime(d.aAt) : ''} و{d.bAt ? formatDateTime(d.bAt) : ''}. كلتاهما محسوبة كما هي. إذا كانتا دفعة واحدة، يمكنك حذف إحداهما من الجهاز.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={busy === d.id} onClick={() => void dismiss(d.id)}>هما دفعتان</Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="mt-1 text-xs leading-6 text-muted">
                      هذه الدفعة مطابقة لدفعة أخرى بالمبلغ والوقت نفسيهما، لذلك حُسبت مرة واحدة. إذا كانت دفعة مستقلة، سجّلها مرة أخرى.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={busy === d.id} onClick={() => void restore(d.id)}>تسجيلها دفعة مستقلة</Button>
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
          <h3 className="flex items-center gap-2 text-sm font-bold"><TriangleAlert size={16} aria-hidden="true" />حذف من الكمبيوتر</h3>
          <ul className="mt-2 space-y-3">
            {(notices.data ?? []).map((n) => (
              <li key={`n${n.id}`} className="rounded-xl border border-border p-3">
                <p className="text-sm font-bold">{TABLE_LABEL[n.tbl] ?? 'بيانات'}{n.label ? `: ${n.label}` : ''}</p>
                <p className="mt-1 text-xs leading-6 text-muted">حذف الكمبيوتر هذا العنصر. ما زال موجودًا على الهاتف، ويمكنك اختيار حذفه أو الاحتفاظ به.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy === n.id} onClick={() => void answerNotice(n.id, 'deleted-here')}>حذفه من الهاتف أيضًا</Button>
                  <Button size="sm" variant="outline" disabled={busy === n.id} onClick={() => void answerNotice(n.id, 'kept')}>الاحتفاظ به</Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {(status.data?.waiting ?? 0) > 0 ? (
        <p className="mt-3 text-[11px] leading-6 text-muted">
          {(status.data?.waiting ?? 0) === 1 ? 'يوجد تغيير واحد في الانتظار' : `توجد ${status.data?.waiting} تغييرات في الانتظار`} حتى يصل العنصر المرتبط بها. ستتم مزامنتها تلقائيًا، ولا يلزم أي إجراء.
        </p>
      ) : null}

      {open.length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><TriangleAlert size={16} aria-hidden="true" />{changed(open.length)}</h3>
          {(status.data?.conflicts ?? 0) > open.length ? (
            <p className="mt-1 text-[11px] leading-6 text-muted">
              وتوجد {(status.data?.conflicts ?? 0) - open.length} أخرى. تُعرض الأحدث فقط، وجميعها محفوظة ويمكن الرد عليها تباعًا.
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
                        <span className="text-muted">على الهاتف:</span> {shownValue(f.column, f.local)}
                        <br />
                        <span className="text-muted">على الكمبيوتر:</span> {shownValue(f.column, f.remote)}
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
                    لا يوجد فرق ظاهر بين الجهازين في هذه البيانات.
                  </p>
                ) : null}
                {deliveredThere(c) ? (
                  <p className="mt-3 rounded-lg bg-muted/40 p-2 text-xs leading-6">
                    سلّم الكمبيوتر الفاتورة وسجّل المبلغ. لا يمكن التراجع عن التسليم، لذلك لا يوجد خيار آخر هنا.
                  </p>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  {c.fields.length === 0 ? (
                    <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'local')}>إغلاق</Button>
                  ) : (
                    <>
                      {deliveredThere(c) ? null : <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'local')}>الاحتفاظ بقيمة الهاتف</Button>}
                      <Button size="sm" variant="outline" disabled={busy === c.id} onClick={() => void answer(c, 'remote')}>استخدام قيمة الكمبيوتر</Button>
                    </>
                  )}
                </div>
                <div className="mt-1">
                  <Button size="sm" variant="ghost" disabled={busy === c.id} onClick={() => setLater((x) => [...x, c.id])}>لاحقًا</Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <DuplicateNotice />

      {(recent.data ?? []).length ? (
        <div className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-bold"><History size={16} aria-hidden="true" />أحدث التغييرات بين الجهازين</h3>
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
