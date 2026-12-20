// Run: npx tsx tests-android/firestore-config-proof.ts (from the repo root; also works from backend/)
// — Android bundles the committed client config from frontend/public. This proves the loader's
// file and environment paths plus validation of the intended build input, without printing config values.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadFirestoreConfig, CONFIG_FILE } from '../backend/src/core/sync/firestoreConfig';
import { checker } from './protocol-harness';

const { check, done } = checker();

// a stand-in config with values that are obviously not the real project's
const FAKE = { projectId: 'demo-project-123', apiKey: 'demo-key-123', authDomain: 'demo.example.test', appId: '1:1:web:1' };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbconfig-'));
const file = path.join(dir, CONFIG_FILE);
fs.writeFileSync(file, JSON.stringify(FAKE));

check('no config anywhere means the transport is simply not configured',
  loadFirestoreConfig({}, () => { const e = new Error('nope') as NodeJS.ErrnoException; e.code = 'ENOENT'; throw e; }) === null);
const fromFile = loadFirestoreConfig({ FM_FIREBASE_CONFIG_FILE: file });
check('the injected file is read', fromFile?.projectId === FAKE.projectId && fromFile?.apiKey === FAKE.apiKey);
const fromEnv = loadFirestoreConfig({ FM_FIREBASE_CONFIG: JSON.stringify(FAKE) });
check('an injected environment value is read too, and wins', fromEnv?.projectId === FAKE.projectId);
let broken = '';
try { loadFirestoreConfig({ FM_FIREBASE_CONFIG: '{"projectId":"x"}' }); } catch (e) { broken = String((e as Error).message); }
check('a config without a key fails loudly instead of half-working', broken.includes('missing projectId or apiKey'), broken);
let junk = '';
try { loadFirestoreConfig({ FM_FIREBASE_CONFIG: 'not json' }); } catch (e) { junk = String((e as Error).message); }
check('a config that is not JSON fails loudly', junk.includes('not valid JSON'), junk);

// The Firebase web config is intentionally committed at this one build input path.
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const committedConfig = path.join(ROOT, 'frontend', 'public', CONFIG_FILE);
let clientConfig: Record<string, unknown> = {};
try { clientConfig = JSON.parse(fs.readFileSync(committedConfig, 'utf8')) as Record<string, unknown>; } catch { /* fail below */ }
check('the committed Android config has the required Firebase fields',
  typeof clientConfig.projectId === 'string' && !!clientConfig.projectId
  && typeof clientConfig.apiKey === 'string' && !!clientConfig.apiKey);
check('the committed Android config carries the Google web client id',
  typeof clientConfig.webClientId === 'string' && !!clientConfig.webClientId);

done();
