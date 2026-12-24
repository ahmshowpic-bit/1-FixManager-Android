/**
 * Device photos: the name is valid by construction, every legacy name stays parseable, and an index failure never drops a good file.
 * This is the pure file/index proof; the HTTP + real SQLite proof lives in photos-by-code-integration-proof.ts.
 */
import { MAX_PHOTOS, PHOTO_NAME, photoName, photoTargetOf, reindexOrphanPhotosWith, savePhotosWith, type PhotoTarget } from '../frontend/src/lib/photoIndex';

let fail = 0;
const check = (name: string, ok: boolean, extra?: unknown) => {
  console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : (extra === undefined ? '' : JSON.stringify(extra)));
  if (!ok) fail++;
};
const key = (target: PhotoTarget): string => `${target.kind}:${target.value}`;

function fakeFiles(opts: { writeFails?: boolean; size?: number } = {}) {
  const files = new Map<string, string>();
  return {
    files,
    write: async (path: string, base64: string) => { if (opts.writeFails) throw new Error('ENOSPC: no space left'); files.set(path, base64); },
    statSize: async (path: string) => files.has(path) ? (opts.size ?? Buffer.from(files.get(path)!, 'base64').length) : 0,
    delete: async (path: string) => { files.delete(path); },
  };
}
function fakeIndex(opts: { failTimes?: number; message?: string; rows?: Array<{ id: string; target: string; fileName: string }> } = {}) {
  const rows = opts.rows ?? [];
  let failuresLeft = opts.failTimes ?? 0;
  let calls = 0;
  return {
    rows,
    get calls() { return calls; },
    addPhoto: async (target: PhotoTarget, fileName: string) => {
      calls++;
      if (failuresLeft > 0) { failuresLeft--; throw new Error(opts.message ?? 'INTERNAL_ERROR: حدث خطأ غير متوقع'); }
      rows.push({ id: String(rows.length + 1), target: key(target), fileName });
      return { id: String(rows.length), fileName };
    },
    photos: async (target: PhotoTarget) => rows.filter((r) => r.target === key(target)).map((r) => ({ id: r.id, fileName: r.fileName })),
  };
}

const photo = 'A'.repeat(400);
const clock = () => 1766500000000;
const mb = 'MB-0196';

// 1) File write, verification and indexing work for the full sticker code.
{
  const file = fakeFiles(), index = fakeIndex();
  const r = await savePhotosWith(file, index, mb, [photo], clock);
  const expected = 'p-c-MB-0196-1766500000000-0.jpg';
  check('happy path: one photo saved without failures', r.saved === 1 && r.failures.length === 0, r);
  check('happy path: the complete sticker code is in the name', file.files.has(`photos/${expected}`), [...file.files.keys()]);
  check('happy path: the index uses the same full code', index.rows.length === 1 && index.rows[0]!.target === 'code:MB-0196' && index.rows[0]!.fileName === expected, index.rows);
}

// 2) A write failure is reported and leaves no file or index row.
{
  const file = fakeFiles({ writeFails: true }), index = fakeIndex();
  const r = await savePhotosWith(file, index, mb, [photo], clock);
  check('write failure: reported at the write step', r.saved === 0 && r.failures.length === 1 && r.failures[0]!.step === 'write', r);
  check('write failure: the bridge reason is carried through', /no space left/.test(r.failures[0]!.message), r.failures[0]);
  check('write failure: no file or row remains', file.files.size === 0 && index.rows.length === 0);
}

// 3) An empty or partial file is removed and reported.
{
  const file = fakeFiles({ size: 50 }), index = fakeIndex();
  const r = await savePhotosWith(file, index, mb, [photo], clock);
  check('short file: reported at the verify step', r.saved === 0 && r.failures[0]?.step === 'verify', r);
  check('short file: removed from disk', file.files.size === 0, [...file.files.keys()]);
}

// 4) An index failure keeps a sound image; reindex adopts it later.
{
  const file = fakeFiles(), index = fakeIndex({ failTimes: 2, message: 'تعذّر إتمام العملية' });
  const r = await savePhotosWith(file, index, mb, [photo], clock);
  const name = 'p-c-MB-0196-1766500000000-0.jpg';
  check('index failure: reported with the server reason', r.saved === 0 && r.failures[0]?.step === 'index' && /تعذّر/.test(r.failures[0]!.message), r);
  check('index failure: good file stays on the phone', file.files.has(`photos/${name}`), [...file.files.keys()]);
  check('index failure: one retry was made', index.calls === 2, index.calls);
  const adopted = await reindexOrphanPhotosWith({ list: async () => [...file.files.keys()].map((p) => p.slice('photos/'.length)), file }, index);
  check('reindex: the orphan is adopted', adopted === 1 && index.rows.some((x) => x.fileName === name), { adopted, rows: index.rows });
  check('reindex: a repeated pass leaves the indexed file alone', (await reindexOrphanPhotosWith({ list: async () => [name], file }, index)) === 0);
}

// 5) A transient index failure succeeds on the retry.
{
  const file = fakeFiles(), index = fakeIndex({ failTimes: 1 });
  const r = await savePhotosWith(file, index, mb, [photo], clock);
  check('transient index failure: retry succeeds without a reported failure', r.saved === 1 && r.failures.length === 0 && index.calls === 2, { r, calls: index.calls });
}

// 6) The cap remains four photos per device.
{
  const file = fakeFiles(), index = fakeIndex();
  const r = await savePhotosWith(file, index, mb, Array(6).fill(photo), clock);
  check('cap: only the first four are attempted', index.calls === MAX_PHOTOS && r.saved === MAX_PHOTOS, { calls: index.calls, saved: r.saved });
}

// 7) Reindex keeps every old spelling, and never guesses an ambiguous c<number> file's prefix.
{
  const file = fakeFiles();
  const current = 'p-c-MB-0196-1766500000000-0.jpg';
  const unprefixed = 'p-c196-1766500000000-1.jpg';
  const oldId = 'p-9007199254740993-1764000000000-2.jpg';
  file.files.set(`photos/${current}`, photo);
  file.files.set(`photos/${unprefixed}`, photo);
  file.files.set(`photos/${oldId}`, photo);
  file.files.set('photos/notes.txt', 'x');
  const index = fakeIndex();
  const adopted = await reindexOrphanPhotosWith({ list: async () => [...file.files.keys()].map((p) => p.slice('photos/'.length)), file }, index);
  check('reindex: current full-code file is adopted', index.rows.some((r) => r.fileName === current && r.target === 'code:MB-0196'), index.rows);
  check('reindex: old c<number> is routed as prefix-ambiguous legacy data', index.rows.some((r) => r.fileName === unprefixed && r.target === 'legacy-number:196'), index.rows);
  check('reindex: old bare row id stays text', index.rows.some((r) => r.fileName === oldId && r.target === 'id:9007199254740993'), index.rows);
  check('reindex: unrelated files are ignored', !index.rows.some((r) => r.fileName === 'notes.txt'));
  check('reindex: the expected legacy and current files were adopted', adopted === 3, { adopted, rows: index.rows });
}

// 8) An ambiguous legacy number or a missing target does not remove the file.
{
  const file = fakeFiles();
  const ambiguous = 'p-c196-1766500000000-0.jpg';
  const missing = 'p-c-PC-777-1766500000000-0.jpg';
  file.files.set(`photos/${ambiguous}`, photo);
  file.files.set(`photos/${missing}`, photo);
  const index = {
    addPhoto: async (target: PhotoTarget) => { if (target.kind === 'legacy-number' || target.value === 'PC-777') throw new Error('NOT_FOUND or AMBIGUOUS'); return {}; },
    photos: async () => [],
  };
  await reindexOrphanPhotosWith({ list: async () => [ambiguous, missing], file }, index);
  check('ambiguous old name stays on disk instead of choosing MB or PC', file.files.has(`photos/${ambiguous}`));
  check('missing device file stays on disk', file.files.has(`photos/${missing}`));
}

// 9) The filename round-trips the prefix and original zero-padding; equal numbers in different prefixes stay distinct.
{
  const name = photoName('MB-0196', 1798139732120, 0);
  const pc = photoName('PC-0196', 1798139732120, 0);
  check('name: MB-0196 is reversible from the filename', name === 'p-c-MB-0196-1798139732120-0.jpg' && JSON.stringify(photoTargetOf(name)) === JSON.stringify({ kind: 'code', value: 'MB-0196' }), { name, target: photoTargetOf(name) });
  check('name: PC-0196 does not collide with MB-0196', pc === 'p-c-PC-0196-1798139732120-0.jpg' && pc !== name && photoTargetOf(pc)?.value === 'PC-0196', { pc, mb: name });
  check('name: unshipped p-c196 still parses as ambiguous legacy', JSON.stringify(photoTargetOf('p-c196-1798139732120-0.jpg')) === JSON.stringify({ kind: 'legacy-number', value: 196 }));
  const largeId = (BigInt(Number.MAX_SAFE_INTEGER) + 2n).toString();
  const old = `p-${largeId}-1798139732120-0.jpg`;
  check('name: a large old row id stays exact text', PHOTO_NAME.test(old) && JSON.stringify(photoTargetOf(old)) === JSON.stringify({ kind: 'id', value: largeId }), photoTargetOf(old));
  check('name: malformed filenames are rejected', !PHOTO_NAME.test('notes.txt') && !PHOTO_NAME.test('../p-c-MB-196-1798139732120-0.jpg'));
}

// 10) Clock inputs remain safe and accepted, including the 136 clock fix.
{
  for (const at of [1766500000000, 1766500000000000, 1766500000, Number.NaN]) {
    for (const idx of [0, 3]) {
      const name = photoName('MB-0196', at, idx);
      check(`clock ${String(at)} slot ${idx}: accepted under the full code`, PHOTO_NAME.test(name) && photoTargetOf(name)?.value === 'MB-0196', name);
    }
  }
  const text = photoName('MB-0196', '2026-12-24T20:13:45' as unknown as number, 0);
  check('clock text is reduced to Latin digits', PHOTO_NAME.test(text), text);
  const arabic = photoName('MB-0196', '١٧٦٦٥٧٥٠٠٠٠٠٠٠' as unknown as number, 0);
  check('non-Latin clock numerals cannot make an invalid name', PHOTO_NAME.test(arabic), arabic);
  check('invalid device code fails closed at the name step', !PHOTO_NAME.test(photoName('not-a-code', 1766500000000, 0)));
}

// 11) capture -> write -> index -> a reader-visible row, with matching file bytes.
{
  const file = fakeFiles(), index = fakeIndex();
  const r = await savePhotosWith(file, index, 'MB-0196', [photo], () => 1766500000000000);
  const path = [...file.files.keys()][0] ?? '';
  const name = path.slice('photos/'.length);
  const rows = await index.photos({ kind: 'code', value: 'MB-0196' });
  check('round trip: one photo saved under a microsecond clock', r.saved === 1 && r.failures.length === 0, r);
  check('round trip: indexed filename is accepted and full-code reversible', PHOTO_NAME.test(name) && photoTargetOf(name)?.value === 'MB-0196', name);
  check('round trip: row the sheet reads has the same filename', rows.length === 1 && rows[0]!.fileName === name, rows);
  check('round trip: the local file bytes are still available by filename', Buffer.from(file.files.get(path)!, 'base64').length === Buffer.from(photo, 'base64').length);
}

console.log(fail ? '\nFAILED' : '\nall passed');
process.exit(fail ? 1 : 0);
