/**
 * Which failures keep the copy's debt and which drop it.
 *
 * The rule has to be the same in the app and in the background worker, or one of them retries forever and the other
 * silently forgets a copy. This proves the table the JS uses (shared/driveFailure.ts); the Java worker mirrors it and
 * is checked by the device checklist, because a Node proof cannot run a Worker.
 *
 * Run from the repo root: npx tsx tests-android/drive-failure-proof.ts
 */
import { classifyDriveFailure, clearsPending } from '../shared/driveFailure';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); cond ? pass++ : fail++; };

check('no network is worth another try', classifyDriveFailure('NETWORK') === 'transient');
check('a dropped connection is worth another try', classifyDriveFailure('FAILED') === 'transient');
check('an unknown code is treated as worth another try, never as a drop', classifyDriveFailure('SOMETHING_NEW') === 'transient');
check('no code at all is worth another try', classifyDriveFailure(undefined) === 'transient');
check('Google asking for consent is parked, not retried in the background', classifyDriveFailure('NEEDS_CONSENT') === 'consent');
check('an unlinked account is parked', classifyDriveFailure('NOT_CONNECTED') === 'consent');
check('a token that needs the app is parked', classifyDriveFailure('NO_ACTIVITY') === 'consent' && classifyDriveFailure('AUTH') === 'consent' && classifyDriveFailure('AUTH_TIMEOUT') === 'consent');
check('full Drive is permanent', classifyDriveFailure('QUOTA') === 'permanent');
check('Drive API switched off is permanent', classifyDriveFailure('API_DISABLED') === 'permanent');
check('a refused permission is permanent', classifyDriveFailure('DENIED') === 'permanent');
check('the code is case-insensitive', classifyDriveFailure('needs_consent') === 'consent' && classifyDriveFailure('quota') === 'permanent');
check('only a permanent failure clears the marker', clearsPending('QUOTA') && clearsPending('API_DISABLED') && clearsPending('DENIED'));
check('a transient failure never clears it', !clearsPending('NETWORK') && !clearsPending('FAILED') && !clearsPending(undefined));
check('consent never clears it', !clearsPending('NEEDS_CONSENT') && !clearsPending('NOT_CONNECTED'));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
