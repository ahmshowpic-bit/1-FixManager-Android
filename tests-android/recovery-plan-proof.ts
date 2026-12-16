// Run: npx tsx ../tests-android/recovery-plan-proof.ts (from backend/) — the way back, decided without a panel.
// The panels are going away; this is what must not go with them: when the database will not open, the app chooses the way back
// itself — the pre-update safety copy if there is one (no code), else the newest backup (his four-digit code), else the truth.
import { planRecovery, codeLooksRight } from '../frontend/src/modules/recovery/recoveryPlan';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

check('a pre-update copy on the device wins: it needs nothing from him',
  JSON.stringify(planRecovery({ safetyCopyPath: '/data/safety/pre-v19.db', backups: [{ name: 'b1', at: '2026-12-16T09:00:00Z' }] })) === JSON.stringify({ kind: 'safety', path: '/data/safety/pre-v19.db' }));

check('with no copy, the NEWEST backup is chosen, not the first in the list',
  JSON.stringify(planRecovery({ safetyCopyPath: null, backups: [{ name: 'old', at: '2026-12-01T09:00:00Z' }, { name: 'new', at: '2026-12-16T09:00:00Z' }] })) === JSON.stringify({ kind: 'backup', name: 'new', needsCode: true }));

check('and it says plainly that it needs his code', planRecovery({ safetyCopyPath: null, backups: [{ name: 'x', at: '2026-12-16T09:00:00Z' }] }).kind === 'backup');
check('with nothing to go back to, it says that instead of offering a button that cannot work',
  planRecovery({ safetyCopyPath: null, backups: [] }).kind === 'none');
check('the code is four digits or nothing', codeLooksRight('1234') && !codeLooksRight('12a4') && !codeLooksRight('123'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
