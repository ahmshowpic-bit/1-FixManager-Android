/**
 * A copy whose upload never happened must finish by itself on the next open.
 *
 * The marker is written the moment a copy exists and cleared only when its upload is verified. What that marker means
 * on the next open is one small rule (shared/driveResume.ts); this proves every branch of it, including the two that
 * lose data if they are wrong: finishing a copy that never landed, and dropping the debt because Drive was unlinked.
 *
 * Run from the repo root: npx tsx tests-android/drive-resume-proof.ts
 */
import { planDriveResume, type DriveResumeState } from '../shared/driveResume';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };
const plan = (s: Partial<DriveResumeState>) => planDriveResume({ pending: null, busy: false, connected: true, found: false, ...s });

check('no marker, nothing owed', plan({}) === 'nothing');
check('no marker but an upload running: leave it alone', plan({ busy: true }) === 'busy');
check('a marker and an upload already running: do not start a second one', plan({ pending: 'backup-a.msbak', busy: true }) === 'busy');
check('a marker, Drive linked, file not there: upload it', plan({ pending: 'backup-a.msbak' }) === 'upload');
check('a marker, Drive linked, file already there: it landed, close it out', plan({ pending: 'backup-a.msbak', found: true }) === 'finish');
check('a marker and Drive unlinked: keep the debt, do not upload and do not drop it', plan({ pending: 'backup-a.msbak', connected: false }) === 'wait-for-drive');
check('unlinked wins over a found file: nothing can be verified without Drive', plan({ pending: 'backup-a.msbak', connected: false, found: true }) === 'wait-for-drive');
check('busy wins over everything', plan({ pending: 'backup-a.msbak', busy: true, connected: false, found: true }) === 'busy');

// The rule must never answer "finish" for a copy Drive does not have: that would drop the marker and lose the upload.
let badFinish = 0, badDrop = 0;
for (const pending of [null, 'backup-a.msbak'])
  for (const busy of [false, true])
    for (const connected of [false, true])
      for (const found of [false, true]) {
        const a = planDriveResume({ pending, busy, connected, found });
        if (a === 'finish' && !found) badFinish++;
        if (pending && !busy && connected && !found && a !== 'upload') badDrop++;
      }
check('finish is only ever answered for a file Drive really has', badFinish === 0);
check('a linked, idle, missing upload is always sent', badDrop === 0);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
