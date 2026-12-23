/**
 * The phone's «إنشاء نسخة» button must never look stuck again — proved on a database of HIS size.
 *
 * What he saw on 1.0.124: press, then nothing at all for tens of seconds while the phone exported, gzipped,
 * sealed, saved and verified a 77.6 MB shop database. The copy finished (the Drive upload reached 100%), so this
 * is not a deadlock — it is a silent stretch. The fix has two halves, both proved here:
 *
 *   1. The work yields: base64 in 3-byte-aligned slices and gzip in 2 MB slices, so the WebView's only JS thread
 *      comes back often enough to paint. Measured as the longest gap between 10 ms ticks while the work runs,
 *      against the pre-fix primitives measured the same way.
 *   2. The card has a number to draw: packBackupV3/openBackupV3 report (stage, done, total), and
 *      shared/backupProgress.ts turns those into one monotonic 0..100 over the five stages.
 *
 * The container is untouched: same "MSBAK001" | len | header | AES-GCM(gzip(image)) layout, same header fields,
 * and a file written by this build opens with the same reader (byte-identical plaintext image).
 *
 * Device-native steps (Capacitor Filesystem base64 transfer, native SQLCipher) stay on the on-device checklist.
 * Run from backend/: npx tsx ../tests-android/backup-progress-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { packBackupV3, checkBackupV3, openBackupV3, makeV2Kdf, type PackStage } from '../backend/src/modules/settings/backupFormat.async';
import { userTables, prefixCreate, copyTablesInto } from '../backend/src/modules/settings/backupCopy';
import { b64Async, unb64Async, B64_SLICE } from '../shared/backupBase64';
import { BACKUP_PHASES, overallPercent, phaseLabel } from '../shared/backupProgress';
import { yieldStats } from '../shared/backupYield';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'msbak-progress-'));
const message = (e: unknown) => (e as { message?: string }).message ?? '';
const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;

/** His database: the 0.5.225/1.0.124 copy of the shop was 77.6 MB. */
const TARGET_BYTES = Number(process.env.BACKUP_PROGRESS_BYTES ?? 77_600_000);
/** A pack that takes longer than this on the proof machine is a regression, not a slow day. */
const PACK_BUDGET_MS = 90_000;
/** The JS thread must come back at least this often for the card to keep painting. */
const MAX_GAP_MS = 250;

/**
 * The longest stretch the event loop was blocked, measured by a 10 ms heartbeat: exactly what the WebView's paint
 * needs. `work` is the only thing running, so a gap is time the card could not have redrawn itself.
 */
async function heartbeat<T>(work: () => Promise<T>): Promise<{ result: T; ticks: number; maxGapMs: number; ms: number }> {
  let last = Date.now(), ticks = 0, maxGap = 0;
  const started = Date.now();
  const iv = setInterval(() => { const now = Date.now(); maxGap = Math.max(maxGap, now - last); last = now; ticks++; }, 10);
  try {
    const result = await work();
    // The last block ends when the work returns: its length is the freeze that no tick could interrupt.
    maxGap = Math.max(maxGap, Date.now() - last);
    return { result, ticks, maxGapMs: maxGap, ms: Date.now() - started };
  } finally { clearInterval(iv); }
}

// ---- 0) The progress model itself: monotonic, ordered, and never "100%" before the last stage ends.
{
  let prev = -1, monotonic = true;
  for (const p of BACKUP_PHASES) {
    for (const f of [0, 0.25, 0.5, 0.99, 1]) {
      const pct = overallPercent(p.phase, f);
      if (pct < prev) monotonic = false;
      prev = pct;
    }
  }
  check('the five stages give one monotonic 0..100', monotonic);
  check('every stage has its own words for the card', BACKUP_PHASES.every((p) => phaseLabel(p.phase).length > 4 && phaseLabel(p.phase).includes('النسخة')));
  check('the bar cannot read 100% before the file is verified', overallPercent('save', 1) < 100 && overallPercent('verify', 0.9) < 100 && overallPercent('verify', 1) === 100);
  check('a nonsense fraction cannot push the bar backwards', overallPercent('pack', Number.NaN) === overallPercent('pack', 0) && overallPercent('pack', 7) === overallPercent('pack', 1));
}

// ---- 1) A real shop database of his size (real migrations, real FTS index, Arabic rows).
const livePath = path.join(tmp, 'live.db');
const liveKey = crypto.randomBytes(32);
const liveRaw = openDatabase({ path: livePath, key: liveKey });
migrate({ db: liveRaw.db, dir: path.join(process.cwd(), 'src/migrations'), capabilities: liveRaw.capabilities });
const live = new NodeADb(liveRaw.db);
// Checkpoint first: the image is built from the main file, so a big -wal would fake the size the loop is aiming at.
const sizeOf = (): number => { liveRaw.db.pragma('wal_checkpoint(TRUNCATE)'); return fs.statSync(livePath).size; };
liveRaw.db.prepare("INSERT INTO categories (name) VALUES ('قطع غيار')").run();
const addItem = liveRaw.db.prepare("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity, search_text) VALUES (?,?,1,?,?,?,?)");
const addMove = liveRaw.db.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time) VALUES (?,?,'opening_balance',?)");
const fillStart = Date.now();
let nextId = 1;
// The image leaves the sync journal out (backupSlim.ts): on this shop data it is ~58% of the live file, so the
// live database has to be filled past the target for the exported image to reach his size.
while (sizeOf() < TARGET_BYTES * 1.8) {
  liveRaw.db.transaction(() => {
    for (let i = 0; i < 3000; i++, nextId++) {
      const name = `شاشة سامسونج A${100 + nextId} أصلية ضمان سنة — دفعة ${nextId} من مورد الجملة`;
      addItem.run(name, name, 90000 + nextId, 60000 + nextId, 3, name);
    }
    for (let i = 0; i < 12000; i++) addMove.run(((nextId - 1) % 3000) + 1, 1, 60000 + i);
  })();
  if (nextId > 400_000) break;   // a guard: never spin forever on a machine where the size does not move
}
liveRaw.db.pragma('wal_checkpoint(TRUNCATE)');
const liveBytes = fs.statSync(livePath).size;
console.log(`  built a ${mb(liveBytes)} shop database (${nextId} items) in ${Date.now() - fillStart} ms`);

// ---- 2) Export the plaintext image exactly as AndroidBackupService.exportDbImage(null) does.
const imagePath = path.join(tmp, 'image.db');
await live.exec(`ATTACH DATABASE '${imagePath}' AS msbak_export KEY ''`);
await live.exec('PRAGMA msbak_export.journal_mode = DELETE');
const tables = await userTables(live);
for (const t of tables) await live.exec(prefixCreate(t.sql, 'msbak_export'));
let tablesDone = 0;
await copyTablesInto(live, 'msbak_export', tables, undefined, (done) => { tablesDone = done; });
await live.exec('DETACH DATABASE msbak_export');
const image = new Uint8Array(fs.readFileSync(imagePath));
check('the export reports every table it copies (the card moves during the copy)', tablesDone === tables.length, `${tablesDone}/${tables.length}`);
check('the image is a real plaintext SQLite file', Buffer.from(image.subarray(0, 15)).toString('utf8') === 'SQLite format 3');
check('the image is of his order of size (the 1.0.124 copy was 77.6 MB)', image.length > TARGET_BYTES * 0.85, mb(image.length));

// ---- 3) BASELINE: the pre-fix primitives, measured the same way (one pass, no yield).
const syncB64 = (b: Uint8Array): string => { let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!); return btoa(s); };
const syncUnb64 = (s: string): Uint8Array => { const bin = atob(s); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); return b; };
// Measured on a 16 MB slice: the old single pass builds one rope string per byte, so the whole image through it needs
// gigabytes of heap — which is its own finding (a phone has no such headroom), and the freeze is the same per MB.
const probe = image.subarray(0, Math.min(image.length, 16 * 1024 * 1024));
const base = await heartbeat(async () => { const t = syncB64(probe); return syncUnb64(t).length; });
console.log(`  before: base64 of ${mb(probe.length)} in one pass — ${base.ms} ms, longest freeze ${base.maxGapMs} ms`);
check('the old single-pass conversion really did freeze the thread (that is the bug)', base.maxGapMs > MAX_GAP_MS, `${base.maxGapMs} ms`);
check('the old conversion was lossless (so the comparison is fair)', base.result === probe.length);

// ---- 4) THE FIX: the same conversion in slices, then the packer reporting its stages.
const slices = await heartbeat(() => b64Async(probe, () => undefined));
console.log(`  after:  base64 of ${mb(probe.length)} in ${B64_SLICE / 1024 / 1024} MB slices — ${slices.ms} ms, longest freeze ${slices.maxGapMs} ms`);
check('the sliced conversion keeps the thread (longest freeze under the paint budget)', slices.maxGapMs < MAX_GAP_MS, `${slices.maxGapMs} ms`);
const decoded = await unb64Async(slices.result);
check('the sliced conversion is byte-identical to the old one', decoded.length === probe.length && decoded.every((b, i) => b === probe[i]));
const wholeImage = await heartbeat(() => b64Async(image, () => undefined));
console.log(`  the whole ${mb(image.length)} image through the slices — ${wholeImage.ms} ms, longest freeze ${wholeImage.maxGapMs} ms`);
// One block survives on purpose: the plugin takes ONE base64 string, so the slices have to be joined at the end, and
// that join plus the GC of ~26 pieces is a single allocation (0.7-0.8 s here for 80 MB). It is bounded and far below
// the old single pass (2.5 s per 16 MB); removing it means writing the file in appended slices, which is the next
// stage (".part then verify then rename"), not this one.
check('the whole image converts with one bounded block, not a freeze per slice', wholeImage.maxGapMs < 1500, `${wholeImage.maxGapMs} ms`);

// The yields are what let the card paint; they must be macrotasks, because a HIDDEN WebView throttles timers and a
// background copy would then crawl instead of finishing.
check('the sliced conversion yielded on macrotasks, never on a timer', yieldStats.timer === 0 && yieldStats.macrotask > 0, JSON.stringify(yieldStats));

const password = 'backup-pass-123';
const kdf = makeV2Kdf();
const seen: Array<{ stage: PackStage; done: number; total: number; at: number }> = [];
const yieldsBefore = { ...yieldStats };
const packed = await heartbeat(() => packBackupV3({
  plainDbBytes: image, password, kdf, schemaVersion: 17,
  onProgress: (stage, done, total) => seen.push({ stage, done, total, at: Date.now() }),
}));
const { bytes, header } = packed.result;
console.log(`  pack+seal of ${mb(image.length)} — ${packed.ms} ms (longest freeze ${packed.maxGapMs} ms), ` +
  `file ${mb(bytes.length)} (${Math.round((bytes.length / image.length) * 100)}% of the image)`);

check('the packing finishes inside the stated budget', packed.ms < PACK_BUDGET_MS, `${packed.ms} ms < ${PACK_BUDGET_MS} ms`);
check('the packing keeps the thread: the card can paint while it runs', packed.maxGapMs < MAX_GAP_MS, `${packed.maxGapMs} ms`);
check('the packing yields on macrotasks too (a hidden WebView does not throttle those)', yieldStats.timer === yieldsBefore.timer && yieldStats.macrotask > yieldsBefore.macrotask, `${yieldStats.macrotask - yieldsBefore.macrotask} macrotask yields, ${yieldStats.timer - yieldsBefore.timer} timer yields`);
const packReports = seen.filter((r) => r.stage === 'pack');
const expectedReports = Math.max(1, Math.ceil(image.length / (2 * 1024 * 1024)));
check('the packing reports progress instead of silence (one report per 2 MB slice)', packReports.length >= expectedReports, `${packReports.length} reports for ${expectedReports} slices`);
check('the gzip stage is first and the seal is last', seen[0]?.stage === 'pack' && seen[seen.length - 1]?.stage === 'seal' && seen[seen.length - 1]?.done === 1);
check('the gzip stage counts up to the whole image', packReports[packReports.length - 1]!.done === image.length && packReports.every((r, i) => i === 0 || r.done >= packReports[i - 1]!.done));
check('every report lands inside its own stage bounds', seen.every((r) => r.total === 0 || (r.done >= 0 && r.done <= r.total)));
const spread = new Set(packReports.map((r) => overallPercent('pack', r.done / r.total)));
check('the card has more than a spinner: the number really moves', spread.size >= Math.min(5, expectedReports), `${spread.size} distinct percentages`);

// ---- 5) The container is untouched: same header, same reader, same plaintext image.
const read = checkBackupV3(bytes).header;
check('still a v3 container with the gzip codec', read.v === 3 && read.codec === 'gzip');
check('still the same header fields (rawBytes, dbBytes, sha256, platform, schema)', read.rawBytes === image.length && read.dbBytes === header.dbBytes && read.platform === 'android' && read.schemaVersion === 17 && read.dbSha256.length === 64);
const opened = await openBackupV3(bytes, password, () => undefined);
check('the reader opens it and returns the image byte for byte', opened.plainDbBytes.length === image.length && opened.plainDbBytes.every((b, i) => b === image[i]));
let wrong = false;
try { await openBackupV3(bytes, 'wrong-password'); } catch (e) { wrong = message(e) === 'كلمة مرور النسخة الاحتياطية غير صحيحة'; }
check('a wrong password is still refused with the app wording', wrong);
const openSeen: string[] = [];
const reopen = await heartbeat(() => openBackupV3(bytes, password, (stage) => openSeen.push(stage)));
check('the verify stage reports too (open, then inflate)', openSeen.includes('open') && openSeen.includes('inflate'));
check('the verify stage keeps the thread as well', reopen.maxGapMs < MAX_GAP_MS, `${reopen.maxGapMs} ms`);
console.log(`  verify (scrypt + decrypt + inflate ${mb(image.length)}) — ${reopen.ms} ms`);

// ---- 6) The one thing that must not change silently: slicing the write must not change the compressed bytes.
{
  const gzipIn = async (input: Uint8Array, chunk: number): Promise<Buffer> => {
    const s = new CompressionStream('gzip');
    const out: Uint8Array[] = [];
    const reader = s.readable.getReader();
    const draining = (async () => { for (;;) { const { done, value } = await reader.read(); if (done) break; out.push(value); } })();
    const w = s.writable.getWriter();
    for (let at = 0; at < input.length; at += chunk) await w.write(input.subarray(at, Math.min(at + chunk, input.length)));
    await w.close();
    await draining;
    return Buffer.concat(out.map((c) => Buffer.from(c)));
  };
  const oneShot = await gzipIn(image, image.length);              // what the old code did
  const sliced = await gzipIn(image, 2 * 1024 * 1024);            // what the fix does
  console.log(`  gzip: one write ${mb(oneShot.length)}, 2 MB slices ${mb(sliced.length)}`);
  check('slicing the write leaves the compressed stream byte-identical (the container is untouched)', Buffer.compare(oneShot, sliced) === 0);
  check('and that stream is the payload the header describes', oneShot.length === header.dbBytes, `${oneShot.length} vs ${header.dbBytes}`);
  const inflated = new Uint8Array(await new Response(new Blob([sliced]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  check('it inflates back to the image (what a v3 reader does before ATTACH)', inflated.length === image.length && inflated.every((b, i) => b === image[i]));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
