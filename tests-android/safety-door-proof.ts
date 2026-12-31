/**
 * The recovery door: a copy is offered and restored only after it has proved itself.
 *
 * What this proves, against a real encrypted database (not a fake):
 *   1. the gate that shipped before this change — the file name and a non-zero size — accepts a truncated copy;
 *   2. the swap that shipped before this change (read out of git, commit 5030945) puts that truncated copy in place;
 *   3. the new check refuses it: ATTACH with the device key, PRAGMA quick_check, user tables;
 *   4. the new swap refuses it BEFORE the live database is closed;
 *   5. a good copy passes the same check, and a database that came back damaged is rolled back;
 *   6. pruning keeps the newest SAFETY_COPY_KEEP copies, is not fooled by a stray file in the directory, and never
 *      returns the copy it was told to protect.
 *
 * Run from backend/: npx tsx ../tests-android/safety-door-proof.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { SAFETY_COPY_KEEP, inspectLiveDatabase, inspectSafetyCopy, safetyCopiesToPrune, takeSafetyCopy } from '../backend/src/core/database/safetyCopy';
import { swapInSafetyCopy, SafetySwapError } from '../frontend/src/bridge/safetyRestore';
import { swapInSafetyCopy as shippedSwapInSafetyCopy } from './fixtures/shipped-door-5030945';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-door-'));

// ---------------------------------------------------------------- a real encrypted database with user tables in it
const dbPath = path.join(tmp, 'shop.db');
const opened = openDatabase({ path: dbPath, key: crypto.randomBytes(32) });
opened.db.exec('CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT)');
opened.db.exec('CREATE TABLE repairs (id INTEGER PRIMARY KEY, device_code TEXT)');
opened.db.exec("INSERT INTO customers (name) VALUES ('أحمد')");
opened.db.exec("INSERT INTO repairs (device_code) VALUES ('DV-0001')");
const adb = new NodeADb(opened.db);

const dir = path.join(tmp, 'premigration');
fs.mkdirSync(dir);
const { name: goodName, path: goodPath } = await takeSafetyCopy(adb, { dir, from: 61, to: 62, now: new Date('2026-12-30T19:12:00Z') });
check('a real safety copy is written', fs.existsSync(goodPath) && fs.statSync(goodPath).size > 0, `${goodName} ${fs.statSync(goodPath).size} bytes`);

const good = await inspectSafetyCopy(adb, goodPath);
check('the good copy opens with the device key, says ok, and shows its tables', good.ok && good.tables === 2, `${good.reason} tables=${good.tables}`);

const live = await inspectLiveDatabase(adb);
check('the live database answers the same question', live.ok && live.tables === 2, `${live.reason} tables=${live.tables}`);

// ---------------------------------------------------------------- a truncated copy: what an interrupted VACUUM INTO leaves
const cutName = 'pre-migration-v61-to-v62-2026-12-30T19-34-00.db';
const cutPath = path.join(dir, cutName);
const full = fs.readFileSync(goodPath);
fs.writeFileSync(cutPath, full.subarray(0, Math.floor(full.length / 2)));
check('the truncated copy has the right name and a plausible size', /^pre-migration-v\d+-to-v\d+-[0-9T-]+\.db$/.test(cutName) && fs.statSync(cutPath).size > 0, `${fs.statSync(cutPath).size} bytes`);

// 1) the gate that shipped: name pattern + exists + non-zero length (platform.ts restoreSafetyCopy, before this change)
const shippedGateAccepts = /^pre-migration-v\d+-to-v\d+-[0-9T-]+\.db$/.test(cutName) && fs.existsSync(cutPath) && fs.statSync(cutPath).size > 0;
check('BEFORE: the shipped gate accepts the truncated copy', shippedGateAccepts === true);

// 2) the swap that shipped (verbatim, fixtures/shipped-door-5030945.ts): it puts that file in place and reports success
let shippedSwapped = false;
try {
  await shippedSwapInSafetyCopy({
    liveDbPath: async () => '/data/user/0/com.shop.maintenance/databases/fixmanager',
    copyExists: async () => true,
    closeDatabase: async () => undefined,
    replace: async () => { shippedSwapped = true; return { restored: true, bytes: 12345 }; },
    reopenDatabase: async () => undefined,
  }, cutPath);
} catch { /* the shipped swap was expected to succeed */ }
check('BEFORE: the shipped swap swaps the truncated copy in and calls it restored', shippedSwapped === true);

// 3) the new check refuses it
const cut = await inspectSafetyCopy(adb, cutPath);
check('AFTER: the truncated copy fails the check', cut.ok === false && cut.reason === 'bad', cut.detail);

// a file that is not a database at all
const junkPath = path.join(dir, 'pre-migration-v61-to-v62-2026-12-30T19-35-00.db');
fs.writeFileSync(junkPath, Buffer.alloc(4096, 7));
const junk = await inspectSafetyCopy(adb, junkPath);
check('AFTER: a file that is not a database fails the check', junk.ok === false && junk.reason === 'bad', junk.detail);

// 4) the new swap refuses it before anything is closed
const calls: string[] = [];
let code: string | null = null;
try {
  await swapInSafetyCopy({
    liveDbPath: async () => { calls.push('path'); return '/data/user/0/com.shop.maintenance/databases/fixmanager'; },
    copyExists: async () => { calls.push('exists'); return true; },
    verifyCopy: async (p) => { calls.push(`verify:${path.basename(p)}`); return inspectSafetyCopy(adb, p); },
    closeDatabase: async () => { calls.push('close'); },
    replace: async () => { calls.push('replace'); return { restored: true }; },
    reopenDatabase: async () => { calls.push('reopen'); },
    verifyLive: async () => { calls.push('verifyLive'); return { ok: true, tables: 2 }; },
    rollback: async () => { calls.push('rollback'); },
  }, cutPath);
} catch (e) { code = (e as SafetySwapError).code; }
check('AFTER: the truncated copy is refused and the database is never closed', code === 'COPY_BAD' && !calls.includes('close') && !calls.includes('replace'), calls.join('|'));

// 5) a good copy goes in, is checked after the reopen, and the old file is untouched
const okCalls: string[] = [];
const out = await swapInSafetyCopy({
  liveDbPath: async () => { okCalls.push('path'); return '/data/user/0/com.shop.maintenance/databases/fixmanager'; },
  copyExists: async () => { okCalls.push('exists'); return true; },
  verifyCopy: async (p) => { okCalls.push('verify'); return inspectSafetyCopy(adb, p); },
  closeDatabase: async () => { okCalls.push('close'); },
  replace: async () => { okCalls.push('replace'); return { restored: true, bytes: 4096 }; },
  reopenDatabase: async () => { okCalls.push('reopen'); },
  verifyLive: async () => { okCalls.push('verifyLive'); return inspectLiveDatabase(adb); },
  rollback: async () => { okCalls.push('rollback'); },
}, goodPath);
check('AFTER: the good copy is proved, swapped, proved again, and nothing is rolled back',
  out.bytes === 4096 && okCalls.join('|') === 'exists|verify|path|close|replace|reopen|verifyLive', okCalls.join('|'));

// 6) a database that came back damaged: rolled back, and the connection left usable
const badCalls: string[] = [];
let badCode: string | null = null;
try {
  await swapInSafetyCopy({
    liveDbPath: async () => '/data/user/0/com.shop.maintenance/databases/fixmanager',
    copyExists: async () => true,
    verifyCopy: async () => ({ ok: true, tables: 2 }),
    closeDatabase: async () => { badCalls.push('close'); },
    replace: async () => { badCalls.push('replace'); return { restored: true, bytes: 10 }; },
    reopenDatabase: async () => { badCalls.push('reopen'); },
    verifyLive: async () => { badCalls.push('verifyLive'); return { ok: false, tables: 0, reason: 'bad' as const, detail: 'no user tables' }; },
    rollback: async () => { badCalls.push('rollback'); },
  }, goodPath);
} catch (e) { badCode = (e as SafetySwapError).code; }
check('AFTER: a restored file that fails the after-check is rolled back and the connection reopened',
  badCode === 'RESTORED_BAD' && badCalls.join('|') === 'close|replace|reopen|verifyLive|rollback|reopen', badCalls.join('|'));

// ---------------------------------------------------------------- pruning
const names = [
  'pre-migration-v60-to-v61-2026-12-30T18-32-00.db',
  'pre-migration-v60-to-v61-2026-12-30T19-08-00.db',
  'pre-migration-v61-to-v62-2026-12-30T19-12-00.db',
  'pre-migration-v61-to-v62-2026-12-30T19-34-00.db',
  'pre-migration-v61-to-v62-2026-12-30T20-14-00.db',
  'backup-2026-12-30.msbak', 'notes.txt',
];
// five copies, keep three: the two oldest go, and the stray file is not counted as a copy
const prune = safetyCopiesToPrune(names);
check(`pruning keeps the newest ${SAFETY_COPY_KEEP} copies and only those`,
  prune.join(',') === names.slice(0, 2).join(','), prune.join(','));
// the oldest is protected (it is the one on screen): only the second oldest may go
const protectedPrune = safetyCopiesToPrune(names, SAFETY_COPY_KEEP, [names[0]]);
check('pruning never returns the copy it was told to protect',
  !protectedPrune.includes(names[0]) && protectedPrune.join(',') === names[1], protectedPrune.join(','));
check('pruning leaves a directory alone when it holds no more than the keep count',
  safetyCopiesToPrune(names.slice(2, 5)).length === 0, safetyCopiesToPrune(names.slice(2, 5)).join(','));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
