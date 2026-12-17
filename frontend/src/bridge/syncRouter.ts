/**
 * The phone's side of the exchange with the computer, for the Settings screen and the app's own start.
 * Everything it does goes through the sync engine (build a packet from the journal, apply the other device's packet),
 * so the popup and the ledger rules apply exactly as they do in the proofs.
 */
import { MiniRouter, type MiniRequest, type MiniResponse } from '../../../backend/src/bridge/miniexpress';
import { AppError } from '../../../backend/src/core/errors';
import type { ADb } from '../../../backend/src/core/database/adb';
import { pendingCount } from '../../../backend/src/core/database/changeLog';
import { applyRemote, publishPending } from '../../../backend/src/core/sync/firestore';
import { dedupeLedger, tableCounts } from '../../../backend/src/core/sync/compare';
import { recentChanges } from '../../../backend/src/core/sync/recent';
import { detectDuplicates, openDuplicates } from '../../../backend/src/core/sync/duplicates';
import { dismissSuspect, droppedCount, openConflictCount, openConflicts, openDropped, openNoticeCount, openNotices, openSuspects, resolveConflict, resolveNotice, restoreDropped, suspectCount, waitingCount } from '../../../backend/src/core/sync/conflicts';
import { exchangeOnce, exchangeOverQueue, ensureQueueClient, hasQueueSession, otherPlatform, type SyncPlatform } from '../lib/syncExchange';
import { queueIdToken } from '../lib/firebaseAuth';
import { startRestFeed, type RestFeed } from '../lib/restFeed';
import { pruneQueue } from '../../../backend/src/core/sync/prune';
import { loadFirestoreConfig } from '../../../backend/src/core/sync/firestoreConfig';
import { PacketTooLargeError } from '../../../backend/src/core/sync/transport';
import { displayDeviceCode } from '../../../shared/deviceCode';

/** The row a question is about, in his words: «جهاز PC-0001», «عميل: محمد». */
const labelOf = (tbl: string, row: Record<string, unknown> | null): string => {
  if (!row) return '';
  if (tbl === 'repairs' && typeof row.device_code === 'string') {
    return displayDeviceCode(row.device_code, (row.code_prefix as string | null) ?? null, (row.code_number as number | null) ?? null);
  }
  for (const k of ['name', 'device_model', 'code']) {
    const v = row[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
};

const bodyOf = (req: { body: unknown }): Record<string, unknown> =>
  (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;

/** Drive's own refusals already carry an Arabic sentence the owner can act on; anything else stays generic. */
const arabicOr = (e: unknown, fallback: string): string => {
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === 'string' && /[\u0600-\u06FF]/.test(m) ? m : fallback;
};

/** Records a payment exactly as one he types (ledger and journal follow it). The container's devices service provides it. */
export interface PaymentWriter {
  add(repairId: number, a: { amount: number; note: string | null; paidAt: string }): Promise<unknown> | unknown;
}

export interface CompareMoneySource {
  (month?: string): Promise<{ profit: number; drawer: number; stockValue: number; customerRemaining: number; supplierDue: number }>;
}

export function createSyncRouter(db: ADb, mine: SyncPlatform, payments?: PaymentWriter, moneySource?: CompareMoneySource): MiniRouter {
  const r = new MiniRouter();
  /**
   * The queue watched while the app is open. Not in the background: the screen tells this router when the app comes and
   * goes, and a resumed watch catches up from the cursor in one read.
   */
  let watch: RestFeed | null = null;
  /** Why there is no feed, in a word the card can turn into his language. Null when there is one. */
  let watchWhy: 'no-config' | 'no-session' | 'no-token' | 'sdk' | null = null;
  const startWatch = async (): Promise<boolean> => {
    if (watch?.running()) return true;
    const cfg = loadFirestoreConfig();
    if (!cfg) { watchWhy = 'no-config'; return false; }   // no config: the run-on-open path is all there is
    const client = await ensureQueueClient();
    if (!client) { watchWhy = 'no-session'; return false; }
    // The feed is the SAME drain the launch exchange runs, on a five-second timer while the app is in front: the SDK listener
    // cannot attach on this build (two copies of the Firebase SDK), and this path is proven by the run-on-open exchange.
    watch = startRestFeed({
      drain: async () => {
        // Both directions on the same tick: our own edits leave now instead of waiting for the next launch, and the other
        // device's journal is read from where the cursor is. A short publish budget keeps the tick near its interval; the
        // feed never runs two ticks at once, so a slow one delays the next rather than piling up.
        await publishPending(db, client, mine, 3000);
        const r = await applyRemote(db, client, otherPlatform(mine));   // the OTHER device's journal: `mine` is our own name
        const ins = r.applied ? Object.values(r.applied.inserted).reduce((s, n) => s + n, 0) : 0;
        const upd = r.applied ? Object.values(r.applied.updated).reduce((s, n) => s + n, 0) : 0;
        return ins + upd;
      },
    });
    watchWhy = null; lastWatchError = null;
    return true;
  };
  const stopWatch = (): void => { watch?.stop(); watch = null; };
  let lastWatchError: string | null = null;
  /**
   * Why the feed is not running, worked out from the state itself and not only from a failed attempt: the card asks for it
   * before anything has tried to watch, and "not started yet" is not an answer he can act on.
   */
  const whyNoListener = (): typeof watchWhy => {
    if (watch?.running()) return null;
    if (!loadFirestoreConfig()) return 'no-config';
    if (!hasQueueSession()) return 'no-session';
    if (!queueIdToken()) return 'no-token';
    // The reason an EARLIER attempt failed is not the state now. A session that arrived after that attempt (an upgrade
    // restoring it, a link completing) used to leave «الحساب مش مربوط» on the card next to «مربوط بحساب Google» — the two
    // surfaces disagreed because one read a stale string. Only the SDK's own refusal is worth keeping.
    return watchWhy === 'sdk' ? 'sdk' : null;
  };

  r.get('/', async (_req: MiniRequest, res: MiniResponse) => {
    // The feed starts itself the moment the pieces are there. The card polls this route, so a session restored after an
    // upgrade (or a link that completed a second ago) brings the feed up within one poll, with nothing pressed.
    if (!watch?.running() && hasQueueSession() && queueIdToken()) void startWatch().catch(() => undefined);
    res.json({ success: true, data: {
      pending: await pendingCount(db), conflicts: await openConflictCount(db), notices: await openNoticeCount(db),
      // rows held because the row they point at has not arrived yet: they apply by themselves, nothing to answer
      waiting: await waitingCount(db),
      dropped: await droppedCount(db) + await suspectCount(db),
      // the listener, so a dead feed can never look alive: state, how many changes it delivered, and why it stopped
      listener: watch?.health() ?? null,
      listenerWhy: whyNoListener(),
      listenerError: lastWatchError,
      signedIn: hasQueueSession(),
      // «اتشال N نسخة مكررة»: what the silent cleanup removed on this device, so the answer exists if he ever asks. It is a
      // muted line, not an announcement.
      deduped: await (async () => {
        const row = await db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'last_dedupe'");
        if (!row) return null;
        try { return JSON.parse(row.value) as { removed: number; at: string; groups: number }; } catch { return null; }
      })(),
    } });
  });

  /**
   * «مقارنة الجهازين»: this device's own numbers, table by table, next to the five figures the home screen shows.
   *
   * He read two different sets of money off his two screens and nothing could tell him which table was short. This is that
   * answer: every table the exchange carries with its row count, how many of those are tombstones, and how many rows say the
   * same thing twice — the last one being what separates «never arrived» from «arrived twice».
   */
  r.get('/compare', async (_req: MiniRequest, res: MiniResponse) => {
    const month = String((_req.query as Record<string, string> | undefined)?.month ?? '');
    const tables = await tableCounts(db);
    const queue = {
      pending: await pendingCount(db), conflicts: await openConflictCount(db), notices: await openNoticeCount(db),
      dropped: await droppedCount(db) + await suspectCount(db),
      rejected: (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL AND reason = 'rejected'"))?.n ?? 0,
    };
    const figures = moneySource ? await moneySource(month || undefined).catch(() => null) : null;
    res.json({ success: true, data: {
      device: mine, at: new Date().toISOString(), month: month || 'current', tables, queue,
      money: figures ?? { profit: 0, drawer: 0, stockValue: 0, customerRemaining: 0, supplierDue: 0 },
    } });
  });

  /** The duplicate money rows, reported only. Nothing is deleted here. */
  r.get('/duplicates/ledger', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: await dedupeLedger(db, false) });
  });
  /** …and the deletion, only when he says so: { confirm: true }. Keeps the oldest copy of each group. */
  r.post('/duplicates/ledger', async (req: MiniRequest, res: MiniResponse) => {
    const body = (req.body ?? {}) as { confirm?: unknown };
    if (body.confirm !== true) throw new AppError('VALIDATION_ERROR', 'لازم تأكيد قبل الحذف', 422);
    res.json({ success: true, data: await dedupeLedger(db, true) });
  });

  r.post('/run', async (_req: MiniRequest, res: MiniResponse) => {
    let summary;
    try {
      // The queue first, exactly as the computer does it: a config plus a session means the queue, and Drive only when one
      // of the two is missing. Not a second switch in a file — the transport follows what the build actually has.
      const queued = await exchangeOverQueue(db, mine);
      if (queued) {
        void detectDuplicates(db).catch(() => undefined);   // L9: the scan runs once per exchange, not on every read
        void startWatch();                            // now that the queue works, listen while the app is in front
        void pruneQueue(db).catch(() => undefined);   // history he will never read is not free on his plan
        res.json({
          success: true,
          data: {
            sent: queued.sent,
            acknowledged: 0,
            received: queued.received,
            updated: 0,
            failed: queued.failed,
            questions: queued.questions,
            pending: await pendingCount(db),
            conflicts: await openConflictCount(db),
            notices: await openNoticeCount(db),
            skipped: [],
          },
        });
        return;
      }
      // No queue session and no Drive link: the Drive fallback's own sentence talks about «كارت النسخ الاحتياطي», which is the
      // computer's screen. On the phone the button is on THIS card, so say that instead — the same words the card uses.
      summary = await exchangeOnce(db, mine).catch((e: unknown) => {
        const m = (e as { message?: string } | null)?.message ?? '';
        if (!hasQueueSession() && /مش مربوط بحساب Google/.test(m)) {
          throw new AppError('CONFLICT', 'مفيش ربط بحساب Google على الموبايل. اضغط «ربط حساب Google» في كارت المزامنة ده، وبعدها التغييرات هتوصل لوحدها.', 409);
        }
        throw e;
      });
    } catch (e) {
      if (e instanceof PacketTooLargeError) {
        // a row that can never fit: say so plainly, and say that nothing was sent
        throw new AppError('INTERNAL_ERROR',
          'فيه حاجة واحدة في البيانات أكبر من الحد المسموح للمزامنة، فمفيش حاجة اتبعتت النهاردة. بياناتك زي ما هي.', 422);
      }
      throw new AppError('INTERNAL_ERROR', arabicOr(e, 'تعذّرت المزامنة مع الكومبيوتر. بياناتك على الجهاز لم تتغير.'), 422);
    }
    const applied = summary.applied;
    if (applied) void detectDuplicates(db).catch(() => undefined);   // L9: once per exchange, whichever transport carried it
    res.json({
      success: true,
      data: {
        sent: summary.sent,
        acknowledged: summary.acknowledged,
        received: applied ? Object.values(applied.inserted).reduce((s, n) => s + n, 0) : 0,
        updated: applied ? Object.values(applied.updated).reduce((s, n) => s + n, 0) : 0,
        questions: applied ? applied.conflicts.length : 0,
        pending: await pendingCount(db),
        conflicts: await openConflictCount(db),
        notices: await openNoticeCount(db),
        // nothing the other device did may arrive invisibly: rows it deleted or could not apply are reported here
        skipped: applied ? applied.skipped : [],
      },
    });
  });

  /** The app came to the front (start watching, and catch up from the cursor) or went to the background (stop). */
  r.post('/watch', async (req: MiniRequest, res: MiniResponse) => {
    const b = bodyOf(req);
    if (b.on === false) { stopWatch(); res.json({ success: true, data: { watching: false } }); return; }
    const started = await startWatch();
    if (started) await applyRemote(db, (await ensureQueueClient())!, otherPlatform(mine)).catch(() => undefined);   // catch up from the cursor
    res.json({ success: true, data: { watching: started } });
  });

  /** What moved between the phone and the computer lately, newest first: "is sync actually working?" */
  r.get('/recent', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: await recentChanges(db) });
  });

  /** The same repair entered on both devices: found on every read, answered pairs never raised again. */
  /** L9: the scan runs with the exchange now; reading the list only reads what it found (the card polls this). */
  r.get('/duplicates', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: await openDuplicates(db) });
  });

  /** Payments the exchange recognised as the same one and did not count twice: shown, never thrown away. */
  r.get('/dropped', async (_req: MiniRequest, res: MiniResponse) => {
    const rows = await openDropped(db);
    const out = [];
    for (const d of rows) {
      const parent = d.tbl === 'repair_payments'
        ? await db.get<Record<string, unknown>>('SELECT device_code, code_prefix, code_number FROM repairs WHERE id = ?', Number(d.row.repair_id ?? 0))
        : await db.get<Record<string, unknown>>('SELECT name FROM suppliers WHERE id = ?', Number(d.row.supplier_id ?? 0));
      out.push({
        id: d.id, kind: 'folded', tbl: d.tbl, at: d.at, amount: Number(d.row.amount ?? 0),
        label: labelOf(d.tbl === 'repair_payments' ? 'repairs' : 'suppliers', parent ?? null),
        note: typeof d.row.note === 'string' ? d.row.note : null,
      });
    }
    // two payments that MIGHT be one: information only, both times, nothing changed
    for (const s2 of await openSuspects(db)) {
      const parent = s2.tbl === 'repair_payments'
        ? await db.get<Record<string, unknown>>('SELECT device_code, code_prefix, code_number FROM repairs WHERE id = (SELECT repair_id FROM repair_payments WHERE id = ?)', s2.localId)
        : await db.get<Record<string, unknown>>('SELECT name FROM suppliers WHERE id = (SELECT supplier_id FROM supplier_payments WHERE id = ?)', s2.localId);
      out.push({
        id: s2.id, kind: 'suspect', tbl: s2.tbl, at: s2.at, amount: s2.amount,
        label: labelOf(s2.tbl === 'repair_payments' ? 'repairs' : 'suppliers', parent ?? null),
        note: null, aAt: s2.aAt, bAt: s2.bAt,
      });
    }
    res.json({ success: true, data: out });
  });

  /** «دي دفعتين»: the note closes and nothing else happens — no payment touched, no total moved. */
  r.post('/dropped/dismiss', async (req: MiniRequest, res: MiniResponse) => {
    const b = bodyOf(req);
    const id = Number(b.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError('VALIDATION_ERROR', 'التنبيه مش موجود', 422);
    try {
      res.json({ success: true, data: await dismissSuspect(db, id) });
    } catch {
      throw new AppError('VALIDATION_ERROR', 'التنبيه ده اتقفل قبل كده', 422);
    }
  });

  /** «دي كانت دفعة تانية»: recorded again as its own payment, through the same path a typed payment takes. */
  r.post('/dropped/restore', async (req: MiniRequest, res: MiniResponse) => {
    const b = bodyOf(req);
    const id = Number(b.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError('VALIDATION_ERROR', 'الدفعة مش موجودة', 422);
    if (!payments) throw new AppError('INTERNAL_ERROR', 'مش متاح على النسخة دي', 422);
    try {
      res.json({ success: true, data: await restoreDropped(db, id, async (a) => {
        if (a.tbl !== 'repair_payments') return null;      // a supplier payment goes through its own screen
        const paidAt = new Date().toISOString();
        await payments.add(a.repairId, { amount: a.amount, note: a.note, paidAt });
        const row = await db.get<{ id: number }>('SELECT id FROM repair_payments WHERE repair_id = ? AND paid_at = ? ORDER BY id DESC LIMIT 1', a.repairId, paidAt);
        return row?.id ?? null;
      }) });
    } catch (e) {
      const code = String((e as Error).message);
      if (code === 'ALREADY_RESTORED') throw new AppError('VALIDATION_ERROR', 'الدفعة دي اتسجلت قبل كده', 422);
      if (code === 'DROPPED_NOT_FOUND') throw new AppError('VALIDATION_ERROR', 'الدفعة دي مش موجودة', 422);
      throw e;
    }
  });

  r.get('/conflicts', async (_req: MiniRequest, res: MiniResponse) => {
    const rows = await openConflicts(db);
    res.json({ success: true, data: rows.map((c) => ({ ...c, label: labelOf(c.tbl, c.localRow) })) });
  });

  /** What the other device deleted: reported for him to decide, never applied here. */
  r.get('/notices', async (_req: MiniRequest, res: MiniResponse) => {
    const rows = await openNotices(db);
    const out = [];
    for (const n of rows) {
      const row = n.localId === null ? null : await db.get<Record<string, unknown>>(`SELECT * FROM "${n.tbl}" WHERE id = ?`, n.localId);
      out.push({ ...n, label: labelOf(n.tbl, row ?? null) });
    }
    res.json({ success: true, data: out });
  });

  r.post('/notices/resolve', async (req: MiniRequest, res: MiniResponse) => {
    const b = bodyOf(req);
    const id = Number(b.id);
    const choice = b.choice;
    if (!Number.isInteger(id) || id <= 0) throw new AppError('VALIDATION_ERROR', 'التنبيه غير موجود', 422);
    if (choice !== 'deleted-here' && choice !== 'kept') throw new AppError('VALIDATION_ERROR', 'اختيار غير صالح', 422);
    try {
      res.json({ success: true, data: await resolveNotice(db, id, choice) });
    } catch (e) {
      const code = String((e as Error).message);
      if (code === 'ALREADY_RESOLVED') throw new AppError('VALIDATION_ERROR', 'التنبيه ده اتجاوب قبل كده', 422);
      if (code === 'NOTICE_NOT_FOUND') throw new AppError('VALIDATION_ERROR', 'التنبيه ده مش موجود', 422);
      throw e;
    }
  });

  r.post('/conflicts/resolve', async (req: MiniRequest, res: MiniResponse) => {
    const b = bodyOf(req);
    const id = Number(b.id);
    const choice = b.choice;
    if (!Number.isInteger(id) || id <= 0) throw new AppError('VALIDATION_ERROR', 'السؤال غير موجود', 422);
    if (choice !== 'local' && choice !== 'remote' && choice !== 'dropped') throw new AppError('VALIDATION_ERROR', 'اختيار غير صالح', 422);
    try {
      res.json({ success: true, data: await resolveConflict(db, id, choice) });
    } catch (e) {
      const code = String((e as Error).message);
      // «خلص» on a question that is already answered IS answered: it must leave his screen, not answer back with an error.
      if (code === 'ALREADY_RESOLVED') { res.json({ success: true, data: { resolved: true, already: true } }); return; }
      if (code === 'CONFLICT_NOT_FOUND') throw new AppError('VALIDATION_ERROR', 'السؤال ده مش موجود', 422);
      if (code === 'DELIVERED_ELSEWHERE') throw new AppError('CONFLICT', 'الكومبيوتر سلّم الفاتورة ومسجل الفلوس. اختار «خد قيمة الكومبيوتر».', 409);
      if (code === 'DELIVERY_STANDS') throw new AppError('CONFLICT', 'التسليم مش بيترجع. الفاتورة مسلّمة على الكومبيوتر وفلوسها متسجلة.', 409);
      throw e;
    }
  });

  return r;
}
