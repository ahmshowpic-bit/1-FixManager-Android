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
    closeDatabase: async () => { calls.push('close'); },
    replace: async (a: { dbPath: string; copyPath: string }) => { calls.push(`replace:${a.dbPath}:${a.copyPath}`); return { restored: true, bytes: 4096 }; },
    reopenDatabase: async () => { calls.push('reopen'); },
  };
  return { ...base, ...over };
}

const order: string[] = [];
const ok = await swapInSafetyCopy(deps({}, order), COPY);
check('the swap happens in order: check the copy, find the file, close, replace, reopen',
  order.join('|') === `exists|path|close|replace:${DB}:${COPY}|reopen`, order.join('|'));
check('it reports the restored size', ok.bytes === 4096);

const missing: string[] = [];
let notFound: string | null = null;
try { await swapInSafetyCopy(deps({ copyExists: async () => false }, missing), COPY); } catch (e) { notFound = (e as SafetySwapError).code; }
check('a missing copy is refused before the database is closed', notFound === 'NOT_FOUND' && !missing.includes('close'), missing.join('|'));

const failed: string[] = [];
let failedCode: string | null = null;
try {
  await swapInSafetyCopy(deps({ replace: async () => { failed.push('replace'); throw new Error('تعذّر استبدال الملف'); } }, failed), COPY);
} catch (e) { failedCode = (e as SafetySwapError).code; }
check('a failed native swap reopens the database it closed', failedCode === 'FAILED' && failed.join('|') === 'exists|path|close|replace|reopen', failed.join('|'));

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
