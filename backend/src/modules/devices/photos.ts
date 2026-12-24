import { z } from 'zod';
import type { ADb } from '../../core/database/adb';
import { AppError } from '../../core/errors';
import { ok } from '../../core/http/response';
import type { AppRouter } from '../../core/http/routerFactory';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { valid, validate } from '../../core/middleware/validate';

export const MAX_PHOTOS = 4;
/** Photos are deleted this many days after the device is delivered. */
export const PHOTO_KEEP_DAYS = 30;
/**
 * File names are made by the app and checked here, so nothing else can ever be read or deleted through this API.
 *   p-c<device number>-<clock>-<slot>.jpg   the device's own number (MB-0196 -> c196): exact, short, and the number the
 *                                           owner reads on the sticker. This is what the app writes now, because a row id
 *                                           is not safe to carry: this install's ids live in a per-device block above
 *                                           2^53, so an id is exact only as text (see core/database/idRange.ts).
 *   p-<row id>-<clock>-<slot>.jpg           older files, kept readable for ever; the id may be long.
 */
export const PHOTO_NAME = /^p-(?:c\d{1,9}|\d{1,20})-\d{10,14}-\d\.jpg$/;
export interface PhotoRow { id: number; repairId: number; fileName: string; createdAt: string }

const id = z.coerce.number({ error: 'معرّف غير صالح' }).int().positive();
/** The device's own number (MB-0196 -> 196): small by construction, so it is exact as a number and safe in a name. */
const deviceNumber = z.coerce.number({ error: 'رقم الجهاز غير صالح' }).int().positive().max(999_999_999);
const S = {
  repair: { params: z.strictObject({ id }) },
  add: { params: z.strictObject({ id }), body: z.strictObject({ fileName: z.string().regex(PHOTO_NAME, 'اسم الصورة غير صالح') }) },
  one: { params: z.strictObject({ photoId: id }) },
  byNumber: { params: z.strictObject({ number: deviceNumber }) },
  addByNumber: { params: z.strictObject({ number: deviceNumber }), body: z.strictObject({ fileName: z.string().regex(PHOTO_NAME, 'اسم الصورة غير صالح') }) },
};

/** Index of the device photos (files themselves are handled on the phone). */
export class PhotosService {
  constructor(private readonly db: ADb) {}
  private static map = (r: { id: number; repair_id: number; file_name: string; created_at: string }): PhotoRow => ({ id: r.id, repairId: r.repair_id, fileName: r.file_name, createdAt: r.created_at });

  async list(repairId: number): Promise<PhotoRow[]> {
    return ((await this.db.all('SELECT id, repair_id, file_name, created_at FROM repair_photos WHERE repair_id = ? ORDER BY id', repairId)) as Array<Parameters<typeof PhotosService.map>[0]>).map(PhotosService.map);
  }
  async add(repairId: number, fileName: string): Promise<PhotoRow> {
    const repair = await this.db.get('SELECT id FROM repairs WHERE id = ? AND deleted_at IS NULL', repairId);
    if (!repair) throw new AppError('NOT_FOUND', 'العملية غير موجودة', 404);
    const n = ((await this.db.get('SELECT count(*) AS n FROM repair_photos WHERE repair_id = ?', repairId)) as { n: number }).n;
    if (n >= MAX_PHOTOS) throw new AppError('VALIDATION_ERROR', `الحد الأقصى ${MAX_PHOTOS} صور للجهاز`, 422);
    try { await this.db.run('INSERT INTO repair_photos (repair_id, file_name) VALUES (?, ?)', repairId, fileName); }
    catch { throw new AppError('CONFLICT', 'الصورة مسجلة بالفعل', 409); }
    await this.syncCount(repairId);
    return (await this.list(repairId)).find((p) => p.fileName === fileName)!;
  }
  async remove(photoId: number): Promise<PhotoRow | null> {
    const row = ((await this.db.all('SELECT id, repair_id, file_name, created_at FROM repair_photos WHERE id = ?', photoId)) as Array<Parameters<typeof PhotosService.map>[0]>)[0];
    if (!row) return null;
    await this.db.run('DELETE FROM repair_photos WHERE id = ?', photoId);
    await this.syncCount(row.repair_id);
    return PhotosService.map(row);
  }
  /**
   * The count is what the OTHER device can know: the files stay here (his decision), so the repair row carries how many there
   * are. Written through the ordinary journal, so it travels with the same updated_at clock as every other edit and an older
   * copy arriving late cannot put a removed photo back.
   */
  private async syncCount(repairId: number): Promise<void> {
    await this.db.run('UPDATE repairs SET photo_count = (SELECT COUNT(*) FROM repair_photos WHERE repair_id = ?) WHERE id = ?', repairId, repairId);
  }
  /** The repair a device number belongs to (MB-0196 -> 196). Null when that device is not on this phone. */
  private async repairIdByNumber(number: number): Promise<number | null> {
    const row = await this.db.get<{ id: number }>('SELECT id FROM repairs WHERE code_number = ? AND deleted_at IS NULL', number);
    return row ? Number(row.id) : null;
  }
  async listByNumber(number: number): Promise<PhotoRow[]> {
    const repairId = await this.repairIdByNumber(number);
    return repairId === null ? [] : await this.list(repairId);
  }
  async addByNumber(number: number, fileName: string): Promise<PhotoRow> {
    const repairId = await this.repairIdByNumber(number);
    if (repairId === null) throw new AppError('NOT_FOUND', 'العملية غير موجودة', 404);
    return await this.add(repairId, fileName);
  }
  async all(): Promise<PhotoRow[]> {
    return ((await this.db.all('SELECT id, repair_id, file_name, created_at FROM repair_photos ORDER BY id')) as Array<Parameters<typeof PhotosService.map>[0]>).map(PhotosService.map);
  }
  /**
   * His rule, exactly: a picture is removed 30 days after the DELIVERY date — not after the intake, not after the last edit.
   *   - a device that was never delivered keeps its pictures, whatever its age;
   *   - a delivery time in the FUTURE is a wrong clock, not a reason to delete: skipped;
   *   - nothing else (a deleted repair, an index row a restore left behind) is a reason to delete either: the rule is the
   *     delivery date, and anything else would be us deciding to lose his pictures.
   * The comparison is a plain "older than", so a phone opened on day 40 cleans just as a phone opened on day 31 does.
   */
  async expired(now: Date = new Date()): Promise<PhotoRow[]> {
    const cutoff = new Date(now.getTime() - PHOTO_KEEP_DAYS * 86_400_000).toISOString();
    const current = now.toISOString();
    return ((await this.db.all(
      `SELECT p.id, p.repair_id, p.file_name, p.created_at FROM repair_photos p
       LEFT JOIN repairs r ON r.id = p.repair_id
       WHERE (r.delivered_at IS NOT NULL AND r.delivered_at <= ? AND r.delivered_at < ?)
          -- …or the device the picture belongs to is not on this phone at all any more (a restore brought a data set
          -- without it). That is not a clock and not a delivery date: the record it hangs off no longer exists, so the
          -- file can never be shown again and nothing of his is being decided.
          OR r.id IS NULL`, current, cutoff)) as Array<Parameters<typeof PhotosService.map>[0]>).map(PhotosService.map);
  }
}

/** Mounted under /api/repairs BEFORE the "/:id" routes. */
export function addPhotoRoutes(r: AppRouter, svc: PhotosService): void {
  r.get('/photos/all', h(async (_q, res) => { ok(res, await svc.all()); }));
  r.get('/photos/expired', h(async (_q, res) => { ok(res, await svc.expired()); }));
  r.delete('/photos/:photoId', validate(S.one), h(async (_q, res) => { ok(res, await svc.remove(valid<typeof S.one>(res).params.photoId)); }));
  // by the device's own number, not its row id: this install's ids are above 2^53, so an id is exact only as text
  r.get('/by-number/:number/photos', validate(S.byNumber), h(async (_q, res) => { ok(res, await svc.listByNumber(valid<typeof S.byNumber>(res).params.number)); }));
  r.post('/by-number/:number/photos', validate(S.addByNumber), h(async (_q, res) => { const v = valid<typeof S.addByNumber>(res); ok(res, await svc.addByNumber(v.params.number, v.body.fileName)); }));
  r.get('/:id/photos', validate(S.repair), h(async (_q, res) => { ok(res, await svc.list(valid<typeof S.repair>(res).params.id)); }));
  r.post('/:id/photos', validate(S.add), h(async (_q, res) => { const v = valid<typeof S.add>(res); ok(res, await svc.add(v.params.id, v.body.fileName)); }));
}
