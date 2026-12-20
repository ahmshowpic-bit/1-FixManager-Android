// Run: npx tsx ../tests-android/listener-identity-proof.ts (from backend/) — the feed never hands a Firebase token to Google.
// His phone showed «Invalid id_token in IdP response» on the second launch: restoreQueueSession had put a FIREBASE id token in
// the variable the listener fed to GoogleAuthProvider.credential(), which only accepts a GOOGLE id token.
import { queueIdentity } from '../backend/src/core/sync/firestoreListen';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

check('a restored session uses the app it already has: no credential exchange at all',
  queueIdentity({ app: { name: 'signed-in' }, idToken: 'a-firebase-token' }) === 'app');
check('and that is true even though a token is also in hand', queueIdentity({ app: {}, idToken: 'anything' }) === 'app');
check('the Windows consent, with no SDK user yet, exchanges its GOOGLE id token once',
  queueIdentity({ idToken: 'a-google-id-token' }) === 'credential');
check('with neither, the feed refuses instead of guessing', queueIdentity({}) === 'none' && queueIdentity({ idToken: null }) === 'none');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
