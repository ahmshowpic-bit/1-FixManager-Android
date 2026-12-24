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
 * Names written now include the full sticker code, including the MB/PC/DV prefix. Old files with just c<number> or a
 * bare row id remain accepted so a previously written file can still be indexed and read. Row ids are kept as text;
 * they can be larger than JavaScript's exact integer range on an existing install.
 *
 * New:    p-c-MB-0196-<clock>-<slot>.jpg
 * Older:  p-c196-<clock>-<slot>.jpg
 * Oldest: p-<row-id>-<clock>-<slot>.jpg
 */
export const PHOTO_NAME = /^p-(?:c-(?:DV|MB|PC)-\d{1,9}|c\d{1,9}|\d{1,20})-\d{10,14}-\d\.jpg$/;
export interface PhotoRow { id: string; repairId: string; fileName: string; createdAt: string }

type DevicePrefix = 'DV' | 'MB' | 'PC';
type RepairLookup = { where: string; params: Array<string | number> };
type RawPhotoRow = { id: string; repair_id: string; file_name: string; created_at: string };

const rowIdText = z.string().regex(/^\d{1,20}$/, 'معرّف غير صالح');
const deviceCode = z.string().regex(/^(?:DV|MB|PC)-\d{1,9}$/i, 'رقم الجهاز غير صالح');
const legacyNumber = z.coerce.number({ error: 'رقم الجهاز غير صالح' }).int().positive().max(999_999_999);
const photoName = z.string().regex(PHOTO_NAME, 'اسم الصورة غير صالح');
const S = {
  repair: { params: z.strictObject({ id: rowIdText }) },
  add: { params: z.strictObject({ id: rowIdText }), body: z.strictObject({ fileName: photoName }) },
  one: { params: z.strictObject({ photoId: rowIdText }) },
  fileName: { params: z.strictObject({ fileName: photoName }) },
  byCode: { params: z.strictObject({ deviceCode }) },
  addByCode: { params: z.strictObject({ deviceCode }), body: z.strictObject({ fileName: photoName }) },
  byLegacyNumber: { params: z.strictObject({ number: legacyNumber }) },
  addByLegacyNumber: { params: z.strictObject({ number: legacyNumber }), body: z.strictObject({ fileName: photoName }) },
};

const PHOTO_COLUMNS = 'CAST(p.id AS TEXT) AS id, CAST(p.repair_id AS TEXT) AS repair_id, p.file_name, p.created_at';
const PHOTO_COLUMNS_UNQUALIFIED = 'CAST(id AS TEXT) AS id, CAST(repair_id AS TEXT) AS repair_id, file_name, created_at';
const mapPhoto = (r: RawPhotoRow): PhotoRow => ({ id: String(r.id), repairId: String(r.repair_id), fileName: r.file_name, createdAt: r.created_at });

function codeLookup(raw: string): RepairLookup {
  const match = /^(DV|MB|PC)-(\d{1,9})$/i.exec(raw.trim());
  if (!match) throw new AppError('VALIDATION_ERROR', 'رقم الجهاز غير صالح', 422);
  const prefix = match[1]!.toUpperCase() as DevicePrefix;
  const digits = match[2]!;
  const number = Number(digits); // sticker numbers are limited to nine digits and are safe in JavaScript
  if (!Number.isSafeInteger(number) || number <= 0) throw new AppError('VALIDATION_ERROR', 'رقم الجهاز غير صالح', 422);
  if (prefix === 'DV') return { where: 'r.device_code = ?', params: [`DV-${digits}`] };
  // MB and PC counters can contain the same number. Keep the prefix in the lookup so the two records never cross.
  return {
    where: 'r.code_prefix = ? AND COALESCE(r.code_number, CAST(substr(r.device_code, 4) AS INTEGER)) = ?',
    params: [prefix, number],
  };
}
const rowIdLookup = (idText: string): RepairLookup => ({ where: 'CAST(r.id AS TEXT) = ?', params: [idText] });
const legacyNumberLookup = (number: number): RepairLookup => ({
  // p-c<number> names did not record a prefix. Use them only when that number identifies one repair in this database.
  where: 'COALESCE(r.code_number, CAST(substr(r.device_code, 4) AS INTEGER)) = ?', params: [number],
});

/** Index of device photos. File bytes stay on the phone; every identifier crossing JS is text or the small sticker code. */
export class PhotosService {
  constructor(private readonly db: ADb) {}

  private async matchingRepairs(lookup: RepairLookup): Promise<number> {
    const row = await this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM repairs r WHERE ${lookup.where} AND r.deleted_at IS NULL`,
      ...lookup.params,
    );
    return Number(row?.n ?? 0);
  }

  private async listFor(lookup: RepairLookup): Promise<PhotoRow[]> {
    const matches = await this.matchingRepairs(lookup);
    if (matches > 1) throw new AppError('CONFLICT', 'رقم الجهاز غير محدد', 409);
    if (matches === 0) return [];
    const rows = await this.db.all<RawPhotoRow>(
      `SELECT ${PHOTO_COLUMNS} FROM repair_photos p
       JOIN repairs r ON r.id = p.repair_id
       WHERE ${lookup.where} AND r.deleted_at IS NULL
       ORDER BY p.id`,
      ...lookup.params,
    );
    return rows.map(mapPhoto);
  }

  private async addFor(lookup: RepairLookup, fileName: string): Promise<PhotoRow> {
    const matches = await this.matchingRepairs(lookup);
    if (matches === 0) throw new AppError('NOT_FOUND', 'العملية غير موجودة', 404);
    if (matches > 1) throw new AppError('CONFLICT', 'رقم الجهاز غير محدد', 409);
    const count = await this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM repair_photos p
       JOIN repairs r ON r.id = p.repair_id
       WHERE ${lookup.where} AND r.deleted_at IS NULL`,
      ...lookup.params,
    );
    if ((count?.n ?? 0) >= MAX_PHOTOS) throw new AppError('VALIDATION_ERROR', `الحد الأقصى ${MAX_PHOTOS} صور للجهاز`, 422);
    let inserted: { changes: number };
    try {
      // Resolve the 64-bit row id inside SQLite. Never select it into JS and never bind it back as a Number.
      inserted = await this.db.run(
        `INSERT INTO repair_photos (repair_id, file_name)
         SELECT r.id, ? FROM repairs r WHERE ${lookup.where} AND r.deleted_at IS NULL`,
        fileName, ...lookup.params,
      );
    } catch {
      throw new AppError('CONFLICT', 'الصورة مسجلة بالفعل', 409);
    }
    if (inserted.changes !== 1) throw new AppError('NOT_FOUND', 'العملية غير موجودة', 404);
    await this.db.run(
      `UPDATE repairs SET photo_count = (SELECT COUNT(*) FROM repair_photos p WHERE p.repair_id = repairs.id)
       WHERE id IN (SELECT r.id FROM repairs r WHERE ${lookup.where} AND r.deleted_at IS NULL)`,
      ...lookup.params,
    );
    const saved = (await this.listFor(lookup)).find((p) => p.fileName === fileName);
    if (!saved) throw new AppError('INTERNAL_ERROR', 'تعذّر قراءة فهرس الصورة', 500);
    return saved;
  }

  /** The whole sticker code is the identity: MB-0196 and PC-0196 may share code_number 196. */
  listByCode(code: string): Promise<PhotoRow[]> { return this.listFor(codeLookup(code)); }
  addByCode(code: string, fileName: string): Promise<PhotoRow> { return this.addFor(codeLookup(code), fileName); }

  /** Old p-c<number> filenames did not carry a prefix. Refuse ambiguity rather than attach a file to the wrong repair. */
  listByLegacyNumber(number: number): Promise<PhotoRow[]> { return this.listFor(legacyNumberLookup(number)); }
  addByLegacyNumber(number: number, fileName: string): Promise<PhotoRow> { return this.addFor(legacyNumberLookup(number), fileName); }

  /** Old bare-row-id filenames are retained as text and resolved by an exact SQLite text comparison. */
  listByIdText(idText: string): Promise<PhotoRow[]> { return this.listFor(rowIdLookup(idText)); }
  addByIdText(idText: string, fileName: string): Promise<PhotoRow> { return this.addFor(rowIdLookup(idText), fileName); }

  async all(): Promise<PhotoRow[]> {
    const rows = await this.db.all<RawPhotoRow>(`SELECT ${PHOTO_COLUMNS_UNQUALIFIED} FROM repair_photos ORDER BY id`);
    return rows.map(mapPhoto);
  }

  /** Delete by the unique filename, not the large AUTOINCREMENT photo-row id. */
  async removeByFileName(fileName: string): Promise<{ removed: number }> {
    const row = await this.db.get<{ file_name: string }>('SELECT file_name FROM repair_photos WHERE file_name = ?', fileName);
    if (!row) return { removed: 0 };
    await this.db.run(
      `UPDATE repairs SET photo_count = (
         SELECT COUNT(*) FROM repair_photos p WHERE p.repair_id = repairs.id AND p.file_name <> ?
       ) WHERE id IN (SELECT repair_id FROM repair_photos WHERE file_name = ?)`,
      fileName, fileName,
    );
    const result = await this.db.run('DELETE FROM repair_photos WHERE file_name = ?', fileName);
    return { removed: result.changes };
  }

  /** Text-safe compatibility route for older clients which used the photo-row id. */
  async removeByIdText(idText: string): Promise<PhotoRow | null> {
    const row = (await this.db.all<RawPhotoRow>(
      `SELECT ${PHOTO_COLUMNS_UNQUALIFIED} FROM repair_photos WHERE CAST(id AS TEXT) = ?`, idText,
    ))[0];
    if (!row) return null;
    await this.db.run(
      `UPDATE repairs SET photo_count = (
         SELECT COUNT(*) FROM repair_photos p WHERE p.repair_id = repairs.id AND CAST(p.id AS TEXT) <> ?
       ) WHERE id IN (SELECT repair_id FROM repair_photos WHERE CAST(id AS TEXT) = ?)`,
      idText, idText,
    );
    await this.db.run('DELETE FROM repair_photos WHERE CAST(id AS TEXT) = ?', idText);
    return mapPhoto(row);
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
    const rows = await this.db.all<RawPhotoRow>(
      `SELECT CAST(p.id AS TEXT) AS id, CAST(p.repair_id AS TEXT) AS repair_id, p.file_name, p.created_at
       FROM repair_photos p
       LEFT JOIN repairs r ON r.id = p.repair_id
       WHERE (r.delivered_at IS NOT NULL AND r.delivered_at <= ? AND r.delivered_at < ?)
          OR r.id IS NULL`,
      current, cutoff,
    );
    return rows.map(mapPhoto);
  }
}

/** Mounted under /api/repairs BEFORE the "/:id" routes. */
export function addPhotoRoutes(r: AppRouter, svc: PhotosService): void {
  r.get('/photos/all', h(async (_q, res) => { ok(res, await svc.all()); }));
  r.get('/photos/expired', h(async (_q, res) => { ok(res, await svc.expired()); }));
  r.delete('/photos/by-file-name/:fileName', validate(S.fileName), h(async (_q, res) => {
    ok(res, await svc.removeByFileName(valid<typeof S.fileName>(res).params.fileName));
  }));
  r.delete('/photos/:photoId', validate(S.one), h(async (_q, res) => {
    ok(res, await svc.removeByIdText(valid<typeof S.one>(res).params.photoId));
  }));
  r.get('/by-code/:deviceCode/photos', validate(S.byCode), h(async (_q, res) => {
    ok(res, await svc.listByCode(valid<typeof S.byCode>(res).params.deviceCode));
  }));
  r.post('/by-code/:deviceCode/photos', validate(S.addByCode), h(async (_q, res) => {
    const v = valid<typeof S.addByCode>(res);
    ok(res, await svc.addByCode(v.params.deviceCode, v.body.fileName));
  }));
  r.get('/by-legacy-number/:number/photos', validate(S.byLegacyNumber), h(async (_q, res) => {
    ok(res, await svc.listByLegacyNumber(valid<typeof S.byLegacyNumber>(res).params.number));
  }));
  r.post('/by-legacy-number/:number/photos', validate(S.addByLegacyNumber), h(async (_q, res) => {
    const v = valid<typeof S.addByLegacyNumber>(res);
    ok(res, await svc.addByLegacyNumber(v.params.number, v.body.fileName));
  }));
  r.get('/:id/photos', validate(S.repair), h(async (_q, res) => {
    ok(res, await svc.listByIdText(valid<typeof S.repair>(res).params.id));
  }));
  r.post('/:id/photos', validate(S.add), h(async (_q, res) => {
    const v = valid<typeof S.add>(res);
    ok(res, await svc.addByIdText(v.params.id, v.body.fileName));
  }));
}
