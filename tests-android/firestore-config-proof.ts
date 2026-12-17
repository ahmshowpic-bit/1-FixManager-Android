// Run: npx tsx tests-android/firestore-config-proof.ts (from the repo root; also works from backend/)
// — the Firebase config is injected, never committed. The Android repository is public, so a
// project id in the code is a project id published. This proves the loader reads an injected
// config and that the config itself is nowhere in the tracked files. In a local copy that is
// not a git checkout there are no branches to grep, so the working tree is scanned instead and
// the check says so — it does not claim branch proof it did not do.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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

// and the config is not in the files: no api key, no app id, no firebase host, and — when the
// real config is injected for this run — not the real project id either (never printed)
const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const real = loadFirestoreConfig();
const patternSources = ['AIza[0-9A-Za-z_-]{10,}', 'firebasestorage\\.app', '[0-9]{12}:web:', '\\.firebaseapp\\.com'];
if (real?.projectId) patternSources.push(real.projectId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const hits: string[] = [];
let scope = 'working tree (not a git checkout: no branch proof claimed)';

const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8', cwd: ROOT }).trim();
let branches: string[] = [];
try {
  branches = git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n')
    .filter((b) => ['sync-only', 'sync', 'onboarding', 'firebase-sync'].includes(b));
} catch { branches = []; }

if (branches.length) {
  scope = `branches ${branches.join(', ')}`;
  for (const p of patternSources) {
    for (const branch of branches) {
      try {
        const out = git('grep', '-I', '-l', '-E', p, branch, '--', '.', ':!*.lock', ':!package-lock.json');
        if (out) hits.push(`${branch}: ${out.split('\n').slice(0, 3).join(' ')}`);
      } catch { /* no match in that branch */ }
    }
  }
} else {
  const patterns = patternSources.map((p) => new RegExp(p));
  const skipDirs = new Set(['node_modules', '.git', 'shots', 'dist', 'build', '.gradle']);
  const skipExt = new Set(['.lock', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.db', '.sqlite', '.keystore', '.apk', '.aab', '.zip', '.woff', '.woff2', '.ttf']);
  const self = path.join(ROOT, 'tests-android', 'firestore-config-proof.ts');
  const walk = (d: string): void => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) { if (!skipDirs.has(entry.name)) walk(full); continue; }
      if (!entry.isFile() || full === self || skipExt.has(path.extname(entry.name))) continue;
      if (entry.name === 'package-lock.json') continue;
      let text: string;
      try {
        if (fs.statSync(full).size > 2_000_000) continue;
        text = fs.readFileSync(full, 'utf8');
      } catch { continue; }
      if (text.includes('\0')) continue;
      if (patterns.some((p) => p.test(text))) hits.push(path.relative(ROOT, full));
    }
  };
  walk(ROOT);
}
check(`no api key, app id or firebase host in the ${scope}${real?.projectId ? ' (the real project id checked too)' : ' (no real config in this run: shapes only)'}`,
  hits.length === 0, hits.slice(0, 5).join(' | ') || 'none');

done();
