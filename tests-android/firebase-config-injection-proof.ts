// Run: npx tsx ../tests-android/firebase-config-injection-proof.ts (from backend/).
// Android reads the committed client config copied into its web bundle. This proves bundle loading and fail-closed behavior.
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

// The public client config is committed at the build input path, with required keys and no ignore rule.
const repoRoot = path.join(process.cwd(), '..');
const configPath = path.join(repoRoot, 'frontend/public/firebase.config.json');
let realConfig: Record<string, unknown> = {};
try { realConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Record<string, unknown>; } catch { /* fail below */ }
const ignore = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8');
check('the committed client config exists and has the required fields',
  typeof realConfig.projectId === 'string' && !!realConfig.projectId && typeof realConfig.apiKey === 'string' && !!realConfig.apiKey);
check('the config keeps its web client id for Android sign-in', typeof realConfig.webClientId === 'string' && !!realConfig.webClientId);
setFirestoreConfig(null);
const liveCfg = await primeFirebaseConfig(reply(200, realConfig));
check('the committed config loads at runtime, so the sync card is not left unconfigured',
  !!liveCfg?.projectId && !!loadFirestoreConfig({} as never)?.apiKey);
check('the config path is not ignored', !ignore.split(/\r?\n/).some((line) => line.trim() === 'frontend/public/firebase.config.json'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
