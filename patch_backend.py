import io
p = 'backend/src/modules/devices/photos.ts'
s = open(p, encoding='utf-8').read()

old_name = "/** File names are made by the app and checked here, so nothing else can ever be read or deleted through this API. */\nexport const PHOTO_NAME = /^p-\\d{1,9}-\\d{10,14}-\\d\\.jpg$/;"
new_name = """/**
 * File names are made by the app and checked here, so nothing else can ever be read or deleted through this API.
 *   p-c<device number>-<clock>-<slot>.jpg   the device's own number (MB-0196 -> c196): exact, short, and the number the
 *                                           owner reads on the sticker. This is what the app writes now, because a row id
 *                                           is not safe to carry: this install's ids live in a per-device block above
 *                                           2^53, so an id is exact only as text (see core/database/idRange.ts).
 *   p-<row id>-<clock>-<slot>.jpg           older files, kept readable for ever; the id may be long.
 */
export const PHOTO_NAME = /^p-(?:c\\d{1,9}|\\d{1,20})-\\d{10,14}-\\d\\.jpg$/;"""
assert old_name in s, 'name anchor missing'
s = s.replace(old_name, new_name, 1)

old_id = "const id = z.coerce.number({ error: 'معرّف غير صالح' }).int().positive();"
new_id = old_id + "\n/** The device's own number (MB-0196 -> 196): small by construction, so it is exact as a number and safe in a name. */\nconst deviceNumber = z.coerce.number({ error: 'رقم الجهاز غير صالح' }).int().positive().max(999_999_999);"
assert old_id in s
s = s.replace(old_id, new_id, 1)

old_s = "  one: { params: z.strictObject({ photoId: id }) },"
new_s = old_s + "\n  byNumber: { params: z.strictObject({ number: deviceNumber }) },\n  addByNumber: { params: z.strictObject({ number: deviceNumber }), body: z.strictObject({ fileName: z.string().regex(PHOTO_NAME, 'اسم الصورة غير صالح') }) },"
assert old_s in s
s = s.replace(old_s, new_s, 1)

old_all = "  async all(): Promise<PhotoRow[]> {"
new_all = """  /** The repair a device number belongs to (MB-0196 -> 196). Null when that device is not on this phone. */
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
  async all(): Promise<PhotoRow[]> {"""
assert old_all in s
s = s.replace(old_all, new_all, 1)

old_route = "  r.get('/:id/photos', validate(S.repair), h(async (_q, res) => { ok(res, await svc.list(valid<typeof S.repair>(res).params.id)); }));"
new_route = """  // by the device's own number, not its row id: this install's ids are above 2^53, so an id is exact only as text
  r.get('/by-number/:number/photos', validate(S.byNumber), h(async (_q, res) => { ok(res, await svc.listByNumber(valid<typeof S.byNumber>(res).params.number)); }));
  r.post('/by-number/:number/photos', validate(S.addByNumber), h(async (_q, res) => { const v = valid<typeof S.addByNumber>(res); ok(res, await svc.addByNumber(v.params.number, v.body.fileName)); }));
""" + old_route
assert old_route in s
s = s.replace(old_route, new_route, 1)

open(p, 'w', encoding='utf-8').write(s)
print('backend patched ok')
