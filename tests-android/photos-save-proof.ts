/**
 * Device photos: what happens to the FILE when the INDEX write fails.
 *
 * The rule: a picture that reached the disk is never thrown away because the index write failed — it stays, the reason is
 * reported, and the next open's re-index pass adopts it. A file that could not be written or verified (empty / partial) is
 * removed, because there is nothing of his in it.
 *
 * Drives lib/photoIndex.ts with a stubbed filesystem and a stubbed index, so no Capacitor, no database and no device.
 */
import { MAX_PHOTOS, PHOTO_NAME, photoName, reindexOrphanPhotosWith, repairIdOf, savePhotosWith } from '../frontend/src/lib/photoIndex';

let fail = 0;
const check = (name: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : (extra === undefined ? '' : JSON.stringify(extra)));
  if (!ok) fail++;
};

/** A filesystem in a Map: `size` can be forced to simulate a partial write. */
function fakeFiles(opts: { writeFails?: boolean; size?: number } = {}) {
  const files = new Map<string, string>();
  return {
    files,
    write: async (path: string, data: string) => { if (opts.writeFails) throw new Error('ENOSPC: no space left'); files.set(path, data); },
    statSize: async (path: string) => (files.has(path) ? (opts.size ?? Buffer.from(files.get(path)!, 'base64').length) : 0),
    delete: async (path: string) => { files.delete(path); },
  };
}

/** An index that can refuse the next N writes, with a message of its own. */
function fakeIndex(opts: { failTimes?: number; message?: string; rows?: Array<{ id: number; fileName: string }> } = {}) {
  const rows = opts.rows ?? [];
  let failuresLeft = opts.failTimes ?? 0;
  let calls = 0;
  return {
    rows,
    get calls() { return calls; },
    addPhoto: async (repairId: number, fileName: string) => {
      calls++;
      if (failuresLeft > 0) { failuresLeft--; throw new Error(opts.message ?? 'INTERNAL_ERROR: حدث خطأ غير متوقع'); }
      rows.push({ id: rows.length + 1, fileName });
      return { id: rows.length, repairId, fileName, createdAt: '2026-12-24T00:00:00.000Z' };
    },
    photos: async (repairId: number) => rows.filter((r) => repairIdOf(r.fileName) === repairId),
  };
}

const photo = 'A'.repeat(400);                 // stands in for the compressed JPEG's base64
const clock = () => 1766500000000;

// 1) happy path: the file is written, verified and indexed
{
  const file = fakeFiles(), index = fakeIndex();
  const r = await savePhotosWith(file, index, 192, [photo], clock);
  check('happy path: one photo saved, no failures', r.saved === 1 && r.failures.length === 0, r);
  check('happy path: the file is on disk', file.files.has(`photos/${photoName(192, clock(), 0)}`), [...file.files.keys()]);
  check('happy path: the index row is written', index.rows.length === 1 && index.calls === 1, index.rows);
}

// 2) the write itself fails: nothing of his exists, so nothing is kept, and the reason is reported
{
  const file = fakeFiles({ writeFails: true }), index = fakeIndex();
  const r = await savePhotosWith(file, index, 192, [photo], clock);
  check('write failure: reported as step "write"', r.saved === 0 && r.failures.length === 1 && r.failures[0]!.step === 'write', r);
  check('write failure: the server/bridge message is carried through', /no space left/.test(r.failures[0]!.message), r.failures[0]);
  check('write failure: no file and no row left behind', file.files.size === 0 && index.rows.length === 0);
}

// 3) the file comes back empty/partial: it is not a photo of his, so it is removed and reported
{
  const file = fakeFiles({ size: 50 }), index = fakeIndex();
  const r = await savePhotosWith(file, index, 192, [photo], clock);
  check('short file: reported as step "verify"', r.saved === 0 && r.failures[0]?.step === 'verify', r);
  check('short file: the empty file is removed', file.files.size === 0, [...file.files.keys()]);
}

// 4) the index write fails twice (with the retry): the FILE SURVIVES and the re-index pass adopts it on the next open
{
  const file = fakeFiles(), index = fakeIndex({ failTimes: 2, message: 'INTERNAL_ERROR: تعذّر إتمام العملية' });
  const r = await savePhotosWith(file, index, 192, [photo], clock);
  const name = photoName(192, clock(), 0);
  check('index failure: reported as step "index" with the server message', r.saved === 0 && r.failures[0]?.step === 'index' && /تعذّر/.test(r.failures[0]!.message), r);
  check('index failure: THE FILE IS KEPT on the phone', file.files.has(`photos/${name}`), [...file.files.keys()]);
  check('index failure: the index was retried once (2 calls)', index.calls === 2, index.calls);
  const adopted = await reindexOrphanPhotosWith({ list: async () => [...file.files.keys()].map((p) => p.slice('photos/'.length)), file }, index);
  check('re-index: the orphan file is adopted', adopted === 1 && index.rows.some((x) => x.fileName === name), { adopted, rows: index.rows });
  const again = await reindexOrphanPhotosWith({ list: async () => [name], file }, index);
  check('re-index: a file that already has its row is left alone', again === 0, again);
}

// 5) one transient index failure: the retry inside the save already fixed it, nothing is reported
{
  const file = fakeFiles(), index = fakeIndex({ failTimes: 1 });
  const r = await savePhotosWith(file, index, 192, [photo], clock);
  check('transient index failure: saved on the retry, no failure reported', r.saved === 1 && r.failures.length === 0 && index.calls === 2, { r, calls: index.calls });
}

// 6) never more than four photos per device
{
  const file = fakeFiles(), index = fakeIndex();
  const r = await savePhotosWith(file, index, 192, Array(6).fill(photo), clock);
  check('cap: only the first four are attempted', index.calls === MAX_PHOTOS && r.saved === MAX_PHOTOS, { calls: index.calls, saved: r.saved });
}

// 7) the re-index pass ignores anything that is not one of our photo files, and leaves files whose repair is gone
{
  const file = fakeFiles();
  const kept = 'p-192-1766500000000-0.jpg';
  file.files.set(`photos/${kept}`, photo);
  file.files.set('photos/notes.txt', 'x');
  file.files.set('photos/pre-migration-v1.db', 'x');
  const index = {
    rows: [] as Array<{ id: number; fileName: string }>,
    addPhoto: async (repairId: number, fileName: string) => {
      if (repairId === 777) throw new Error('NOT_FOUND: العملية غير موجودة');
      index.rows.push({ id: index.rows.length + 1, fileName });
      return {};
    },
    photos: async (repairId: number) => index.rows.filter((r) => repairIdOf(r.fileName) === repairId),
  };
  file.files.set('photos/p-777-1766500000000-0.jpg', photo);
  const adopted = await reindexOrphanPhotosWith({ list: async () => [...file.files.keys()].map((p) => p.slice('photos/'.length)), file }, index);
  check('re-index: only real photo files are adopted', adopted === 1 && index.rows.length === 1 && index.rows[0]!.fileName === kept, { adopted, rows: index.rows });
  check('re-index: a file whose device is gone stays on disk, unreported', file.files.has('photos/p-777-1766500000000-0.jpg'));
  check('name pattern: ours only', PHOTO_NAME.test(kept) && !PHOTO_NAME.test('notes.txt') && !PHOTO_NAME.test('../p-1-1766500000000-0.jpg'));
}

// 8) the re-index pass never throws when the folder or the index is unreachable
{
  const dead = { list: async () => { throw new Error('ENOENT'); }, file: fakeFiles() };
  check('re-index: an unreadable folder is not an error', (await reindexOrphanPhotosWith(dead, fakeIndex())) === 0);
  const index = { addPhoto: async () => { throw new Error('x'); }, photos: async () => { throw new Error('x'); } };
  const file = fakeFiles(); file.files.set('photos/p-192-1766500000000-0.jpg', photo);
  check('re-index: an index that refuses is not an error', (await reindexOrphanPhotosWith({ list: async () => ['p-192-1766500000000-0.jpg'], file }, index)) === 0);
}

// 9) the name is valid BY CONSTRUCTION, whatever the clock or the id does (135 refused a generated name)
{
  const normal = photoName(192, 1766500000000, 0);
  check('name: the ordinary case is unchanged', normal === 'p-192-1766500000000-0.jpg' && PHOTO_NAME.test(normal), normal);
  check('name: an old file on disk is still recognised', PHOTO_NAME.test('p-192-1766500000000-0.jpg') && repairIdOf('p-192-1766500000000-0.jpg') === 192);
  const micros = photoName(192, 1766500000000000, 0);
  check('name: a clock in microseconds is cut to milliseconds and accepted', PHOTO_NAME.test(micros) && repairIdOf(micros) === 192, micros);
  const seconds = photoName(192, 1766500000, 0);
  check('name: a clock in seconds is padded and accepted', PHOTO_NAME.test(seconds) && repairIdOf(seconds) === 192, seconds);
  const asText = photoName(192, '2026-12-24T20:13:45' as unknown as number, 0);
  check('name: a clock that arrives as text is reduced to digits', PHOTO_NAME.test(asText) && repairIdOf(asText) === 192, asText);
  const arabic = photoName(192, '١٧٦٦٥٧٥٠٠٠٠٠٠٠' as unknown as number, 0);
  check('name: non-Latin numerals cannot produce an invalid name', PHOTO_NAME.test(arabic), arabic);
  const broken = photoName(192, Number.NaN, 0);
  check('name: a NaN clock still yields an accepted name', PHOTO_NAME.test(broken), broken);
  const noId = photoName(Number.NaN, 1766500000000, 0);
  check('name: a missing id still yields an accepted name', PHOTO_NAME.test(noId), noId);
  for (const at of [1766500000000, 1766500000000000, 1766500000, Number.NaN]) {
    for (const idx of [0, 3]) {
      const n = photoName(192, at, idx);
      check(`name: accepted for clock ${String(at)} slot ${idx}`, PHOTO_NAME.test(n) && repairIdOf(n) === 192, n);
    }
  }
}

// 10) the round trip the sheet depends on: capture → write → index → the row the device sheet reads
{
  const file = fakeFiles(), index = fakeIndex();
  const r = await savePhotosWith(file, index, 192, [photo], () => 1766500000000000);
  const written = [...file.files.keys()][0] ?? '';
  const name = written.slice('photos/'.length);
  check('round trip: one photo saved with a microsecond clock', r.saved === 1 && r.failures.length === 0, r);
  check('round trip: the file on disk has an accepted name', PHOTO_NAME.test(name) && repairIdOf(name) === 192, name);
  const rows = await index.photos(192);
  check('round trip: the index row the device sheet reads is there', rows.length === 1 && rows[0]!.fileName === name, rows);
}

console.log(fail ? '\nFAILED' : '\nall passed');
process.exit(fail ? 1 : 0);
