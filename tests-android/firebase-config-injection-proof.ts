// Run: npx tsx ../tests-android/firebase-config-injection-proof.ts (from backend/) — the phone actually has a config.
// The defect this covers: on Android nothing ever provided one. The loader looked in an environment variable, FM_DATA_DIR and
// the home folder — none of which exist on a phone — so every APK had no projectId and no apiKey, and sign-in could not work.
import fs from 'node:fs';
import path from 'node:path';
import { loadFirestoreConfig, setFirestoreConfig, injectedFirestoreConfig } from '../backend/src/core/sync/firestoreConfig';
import { primeFirebaseConfig } from '../frontend/src/lib/firebaseConfigBoot';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const reply = (status: number, body: unknown) => (async () => ({ ok: status === 200, status, json: async () => body })) as unknown as typeof fetch;

setFirestoreConfig(null);
check('with nothing injected the loader finds no config, which is the state every APK was in', loadFirestoreConfig({} as never) === null);

// the build injects the file into the web bundle; the app reads it once at start-up
// Placeholder shapes only: no real project id, host or client id may sit in a test, or firestore-config-proof flags it.
const cfg = { projectId: 'demo-project', apiKey: 'k', authDomain: 'demo.firebase.test', appId: '1:2:android:3', webClientId: '1-demo.apps.googleusercontent.com' };
const got = await primeFirebaseConfig(reply(200, cfg));
check('the injected config is read from the bundle', got?.projectId === cfg.projectId && injectedFirestoreConfig()?.projectId === cfg.projectId, `${got?.projectId}`);
check('and the loader now returns it to every caller', loadFirestoreConfig({} as never)?.apiKey === 'k');
check('the web client id survives: Sign in with Google needs it', loadFirestoreConfig({} as never)?.webClientId?.endsWith('.apps.googleusercontent.com') === true);

// a build without the file must not pretend
setFirestoreConfig(null);
check('a build with no injected file stays unconfigured', (await primeFirebaseConfig(reply(404, {}))) === null && loadFirestoreConfig({} as never) === null);
// and a broken file is refused rather than half-used
setFirestoreConfig(null);
check('a config without an apiKey is refused, not half-used', (await primeFirebaseConfig(reply(200, { projectId: 'x' }))) === null && loadFirestoreConfig({} as never) === null);

// it must never be committed: this repository is public
const ignore = fs.readFileSync(path.join(process.cwd(), '..', '.gitignore'), 'utf8');
check('the injected file is git-ignored, so it cannot reach the public repo', ignore.includes('frontend/public/firebase.config.json'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
