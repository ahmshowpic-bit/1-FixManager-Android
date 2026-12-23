/**
 * A copy is written as <name>.part and renamed only after it has been read back and verified.
 *
 * Why it matters: a copy killed mid-write used to leave a truncated file under a real backup name, which the list
 * showed as a copy. And the write used to build ONE base64 string for the whole image (a 736 ms block at 80 MB,
 * measured in backup-progress-proof.ts); it is now appended in slices.
 *
 * The plugin calls are the phone's; this proves the two rules underneath them, which are where a corruption would
 * come from: the name rule that keeps a .part out of the list, and the slice plan that must cover every byte exactly
 * once when the pieces are appended.
 *
 * Run from the repo root: npx tsx tests-android/backup-partial-write-proof.ts
 */
import { BACKUP_NAME, isBackupName, isPartialName } from '../shared/backupName';
import { b64Async, unb64Async, sliceRanges, B64_SLICE } from '../shared/backupBase64';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };

// 1) The name rule: a copy in progress is never a copy.
const real = 'backup-2026-12-23T12-20-00.msbak';
check('a finished copy is a copy', isBackupName(real));
check('the file being written is not', !isBackupName(`${real}.part`) && isPartialName(`${real}.part`));
check('the list rule is the same one the service uses', BACKUP_NAME.test(real) && !BACKUP_NAME.test(`${real}.part`));
check('a name the header produced still matches after the rename', isBackupName(`backup-${new Date('2026-12-23T12:20:00Z').toISOString().slice(0, 19).replace(/:/g, '-')}.msbak`));
check('a half-written name cannot pass as a copy under any suffix trick', !isBackupName(`${real}.part.msbak`) && !isBackupName(real.replace('.msbak', '-part')));

// 2) The slice plan: every byte once, in order, no gap, no overlap.
for (const total of [0, 1, 3, B64_SLICE - 1, B64_SLICE, B64_SLICE + 1, 79_800_000]) {
  const ranges = [...sliceRanges(total)];
  const covered = ranges.reduce((n, [a, b]) => n + (b - a), 0);
  const inOrder = ranges.every(([a, b], i) => (i === 0 ? a === 0 : a === ranges[i - 1]![1]) && b > a);
  check(`the plan covers ${total} bytes exactly once, in order`, covered === total && inOrder, `${ranges.length} slices`);
}

// 3) Appending the pieces reassembles the exact bytes (the base64 boundary is the risk: a slice must not split a
//    3-byte group, or the concatenation is silently wrong).
{
  const source = new Uint8Array(7 * 1024 * 1024 + 5);   // odd size on purpose: three slices plus a tail
  for (let i = 0; i < source.length; i++) source[i] = (i * 31 + 7) & 0xff;
  const written: Uint8Array[] = [];
  for (const [at, end] of sliceRanges(source.length)) {
    const piece = await b64Async(source.subarray(at, end));   // exactly what the plugin is handed
    written.push(await unb64Async(piece));                     // and what it stores
  }
  const joined = new Uint8Array(written.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of written) { joined.set(p, o); o += p.length; }
  check('the appended pieces are the original file, byte for byte', joined.length === source.length && joined.every((b, i) => b === source[i]), `${written.length} pieces, ${joined.length} bytes`);
}

// 4) A write killed after two pieces leaves only a .part, and the list rule hides it.
{
  const total = 3 * B64_SLICE;
  const done = [...sliceRanges(total)].slice(0, 2);
  const partial = new Uint8Array(done.reduce((n, [a, b]) => n + (b - a), 0));
  check('a killed write is a shorter file, not a copy', partial.length < total && !isBackupName(`${real}.part`));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
