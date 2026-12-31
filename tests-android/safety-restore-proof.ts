/**
 * Order and guards of the phone's safety-copy swap (frontend/src/bridge/safetyRestore.ts): the connection must be
 * closed before the native file swap, must be reopened if the swap fails, and a missing copy must never touch the
 * live file. The native step itself is Java (DatabaseRecoveryPlugin); this proves the JavaScript side around it.
 * Run from backend/: npx tsx ../tests-android/safety-restore-proof.ts
 */
import { swapInSafetyCopy, SafetySwapError } from '../frontend/src/bridge/safetyRestore';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const DB = '/data/user/0/com.shop.maintenance/databases/fixmanager';
const COPY = '/data/user/0/com.shop.maintenance/files/premigration/pre-migration-v18-to-v19-2026-12-13T18-00-00.db';

function deps(over: Partial<Parameters<typeof swapInSafetyCopy>[0]> = {}, calls: string[] = []) {
  const base = {
    liveDbPath: async () => { calls.push('path'); return DB; },
    copyExists: async () => { calls.push('exists'); return true; },
    verifyCopy: async () => { calls.push('verifyCopy'); return { ok: true, tables: 40 }; },
    closeDatabase: async () => { calls.push('close'); },
    replace: async (a: { dbPath: string; copyPath: string }) => { calls.push(`replace:${a.dbPath}:${a.copyPath}`); return { restored: true, bytes: 4096 }; },
    reopenDatabase: async () => { calls.push('reopen'); },
    verifyLive: async () => { calls.push('verifyLive'); return { ok: true, tables: 40 }; },
    rollback: async () => { calls.push('rollback'); },
  };
  return { ...base, ...over };
}

const order: string[] = [];
const ok = await swapInSafetyCopy(deps({}, order), COPY);
check('the swap happens in order: prove the copy, find the file, close, replace, reopen, prove what came back',
  order.join('|') === `exists|verifyCopy|path|close|replace:${DB}:${COPY}|reopen|verifyLive`, order.join('|'));
check('it reports the restored size', ok.bytes === 4096);

const missing: string[] = [];
let notFound: string | null = null;
try { await swapInSafetyCopy(deps({ copyExists: async () => false }, missing), COPY); } catch (e) { notFound = (e as SafetySwapError).code; }
check('a missing copy is refused before the database is closed', notFound === 'NOT_FOUND' && !missing.includes('close'), missing.join('|'));

// the copy that does not prove itself is refused BEFORE the live file is touched: this is the hole the door had.
const badCopy: string[] = [];
let badCopyCode: string | null = null;
try {
  await swapInSafetyCopy(deps({ verifyCopy: async () => { badCopy.push('verifyCopy'); return { ok: false, tables: 0, reason: 'bad' as const, detail: 'quick_check: malformed' }; } }, badCopy), COPY);
} catch (e) { badCopyCode = (e as SafetySwapError).code; }
check('a copy that fails its check is refused, and the database is never closed', badCopyCode === 'COPY_BAD' && badCopy.join('|') === 'exists|verifyCopy', badCopy.join('|'));

// a copy that throws while being checked is refused the same way
const threw: string[] = [];
let threwCode: string | null = null;
try {
  await swapInSafetyCopy(deps({ verifyCopy: async () => { threw.push('verifyCopy'); throw new Error('file is not a database'); } }, threw), COPY);
} catch (e) { threwCode = (e as SafetySwapError).code; }
check('a check that cannot answer is a refusal, not a pass', threwCode === 'COPY_BAD' && !threw.includes('close'), threw.join('|'));

// what came back does not answer: the previous file goes back, and the database is reopened
const restoredBad: string[] = [];
let restoredBadCode: string | null = null;
try {
  await swapInSafetyCopy(deps({ verifyLive: async () => { restoredBad.push('verifyLive'); return { ok: false, tables: 0, reason: 'bad' as const, detail: 'no user tables' }; } }, restoredBad), COPY);
} catch (e) { restoredBadCode = (e as SafetySwapError).code; }
check('a restored file that fails its check is rolled back and the connection reopened',
  restoredBadCode === 'RESTORED_BAD' && restoredBad.join('|').endsWith('reopen|verifyLive|rollback|reopen'), restoredBad.join('|'));

// the rollback itself fails: the message must never claim nothing changed
const keptBad: string[] = [];
let keptCode: string | null = null;
try {
  await swapInSafetyCopy(deps({
    verifyLive: async () => ({ ok: false, tables: 0, reason: 'bad' as const }),
    rollback: async () => { keptBad.push('rollback'); throw new Error('تعذّر رجوع البيانات القديمة'); },
  }, keptBad), COPY);
} catch (e) { keptCode = (e as SafetySwapError).code; }
check('a failed rollback says the old file is kept, not that nothing changed', keptCode === 'RESTORED_BAD_KEPT' && keptBad.includes('rollback'));

const failed: string[] = [];
let failedCode: string | null = null;
try {
  await swapInSafetyCopy(deps({ replace: async () => { failed.push('replace'); throw new Error('تعذّر استبدال الملف'); } }, failed), COPY);
} catch (e) { failedCode = (e as SafetySwapError).code; }
check('a failed native swap reopens the database it closed', failedCode === 'FAILED' && failed.join('|') === 'exists|verifyCopy|path|close|replace|reopen', failed.join('|'));

const refused: string[] = [];
let noPath: string | null = null;
try { await swapInSafetyCopy(deps({ liveDbPath: async () => '' }, refused), COPY); } catch (e) { noPath = (e as SafetySwapError).code; }
check('without a database path nothing is closed', noPath === 'NO_PATH' && !refused.includes('close'));

const notRestored: string[] = [];
let failed2: string | null = null;
try { await swapInSafetyCopy(deps({ replace: async () => { notRestored.push('replace'); return { restored: false }; } }, notRestored), COPY); } catch (e) { failed2 = (e as SafetySwapError).code; }
check('a native answer of restored=false is an error, and the database is reopened', failed2 === 'FAILED' && notRestored.join('|').endsWith('reopen'));

const badPath: string[] = [];
let bad: string | null = null;
try { await swapInSafetyCopy(deps({}, badPath), 'premigration/x.db'); } catch (e) { bad = (e as SafetySwapError).code; }
check('a relative path is refused outright', bad === 'NO_PATH' && badPath.length === 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
