/**
 * The phone's side of the exchange with the computer, for the Settings screen and the app's own start.
 * Everything it does goes through the sync engine (build a packet from the journal, apply the other device's packet),
 * so the popup and the ledger rules apply exactly as they do in the proofs.
 */
import { MiniRouter, type MiniRequest, type MiniResponse } from '../../../backend/src/bridge/miniexpress';
import { AppError } from '../../../backend/src/core/errors';
import type { ADb } from '../../../backend/src/core/database/adb';
import { pendingCount } from '../../../backend/src/core/database/changeLog';
import { openConflictCount, openConflicts, openNoticeCount, openNotices, resolveConflict, resolveNotice } from '../../../backend/src/core/sync/conflicts';
import { exchangeOnce, type SyncPlatform } from '../lib/syncExchange';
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

export function createSyncRouter(db: ADb, mine: SyncPlatform): MiniRouter {
  const r = new MiniRouter();

  r.get('/', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: { pending: await pendingCount(db), conflicts: await openConflictCount(db), notices: await openNoticeCount(db) } });
  });

  r.post('/run', async (_req: MiniRequest, res: MiniResponse) => {
    let summary;
    try {
      summary = await exchangeOnce(db, mine);
    } catch (e) {
      if (e instanceof PacketTooLargeError) {
        // a row that can never fit: say so plainly, and say that nothing was sent
        throw new AppError('INTERNAL_ERROR',
          'فيه حاجة واحدة في البيانات أكبر من الحد المسموح للمزامنة، فمفيش حاجة اتبعتت النهاردة. بياناتك زي ما هي.', 422);
      }
      throw new AppError('INTERNAL_ERROR', arabicOr(e, 'تعذّرت المزامنة مع الكومبيوتر. بياناتك على الجهاز لم تتغير.'), 422);
    }
    const applied = summary.applied;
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
      if (code === 'ALREADY_RESOLVED') throw new AppError('VALIDATION_ERROR', 'السؤال ده اتجاوب قبل كده', 422);
      if (code === 'CONFLICT_NOT_FOUND') throw new AppError('VALIDATION_ERROR', 'السؤال ده مش موجود', 422);
      throw e;
    }
  });

  return r;
}
