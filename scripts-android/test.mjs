// Node-only regression suite. Not a native-device test.
//
// Every unit runs even when an earlier one fails, so one red does not hide the rest.
// The run then prints a single summary and exits non-zero if anything failed. Units
// that are already red on main are listed in known-red.mjs with the reason they are
// red, so a failure that is NOT on that list is visibly new.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { KNOWN_RED } from './known-red.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);

/** [file, cwd] — cwd is 'root' or 'backend'. */
const NODE_UNITS = [
  ['tests-android/request-queue-proof.ts', 'root'],
  ['tests-android/drawer-protection-proof.ts', 'root'],
  ['tests-android/capital-setting-proof.ts', 'root'],
  ['tests-android/inventory-pagination-proof.ts', 'root'],
  ['tests-android/repairs-search-index-proof.ts', 'root'],
  ['tests-android/license-startup-proof.ts', 'root'],
  ['tests-android/entitlements-proof.ts', 'root'],
  ['tests-android/no-trial-proof.ts', 'root'],
  ['tests-android/repair-reminder-snapshot.ts', 'root'],
  ['tests-android/backup-xfer-regression.ts', 'root'],
  ['tests-android/lifecycle-diagnostics-proof.ts', 'root'],
  ['tests-android/backup-diagnostics-proof.ts', 'root'],
  ['tests-android/sync-diagnostics-facts-proof.ts', 'root'],
  ['tests-android/sync-peer-feed-guard-proof.ts', 'root'],
  ['tests-android/crypto-web-proof.ts', 'root'],
  ['tests-android/sql-boundary-proof.ts', 'root'],
  ['tests-android/backup-router-proof.ts', 'root'],
  ['tests-android/safety-copy-api-proof.ts', 'root'],
  ['tests-android/backup-format-proof.ts', 'root'],
  ['tests-android/pc-pull-proof.ts', 'root'],
  ['tests-android/license-interop.ts', 'root'],
  ['tests-android/license-web-proof.ts', 'root'],
  ['tests-android/adb-proof.ts', 'root'],
  ['../tests-android/backup-v2-proof.ts', 'backend'],
  ['../tests-android/backup-v3-proof.ts', 'backend'],
  ['../tests-android/backup-progress-proof.ts', 'backend'],
  ['tests-android/backup-keepalive-proof.ts', 'root'],
  ['tests-android/photos-save-proof.ts', 'root'],
  ['tests-android/photos-by-code-integration-proof.ts', 'root'],
  ['tests-android/backup-partial-write-proof.ts', 'root'],
  ['tests-android/drive-resume-proof.ts', 'root'],
  ['tests-android/drive-failure-proof.ts', 'root'],
  ['../tests-android/ack-baseline-batch-proof.ts', 'backend'],
  ['../tests-android/waiting-retry-budget-proof.ts', 'backend'],
  ['../tests-android/sync-foundation-proof.ts', 'backend'],
  ['tests-android/compare-resend-proof.ts', 'root'],
  ['tests-android/compare-route-error-proof.ts', 'root'],
  ['tests-android/firestore-rules-proof.ts', 'root'],
  ['../tests-android/firestore-config-proof.ts', 'backend'],
  ['../tests-android/firebase-config-injection-proof.ts', 'backend'],
  ['../tests-android/safety-restore-proof.ts', 'backend'],
  ['../tests-android/safety-door-proof.ts', 'backend'],
  ['../tests-android/held-queue-proof.ts', 'backend'],
  ['../tests-android/reconcile-nudge-proof.ts', 'backend'],
  ['../tests-android/quota-backoff-proof.ts', 'backend'],
  ['../tests-android/updated-by-proof.ts', 'backend'],
  ['../tests-android/change-log-proof.ts', 'backend'],
  ['../tests-android/merge-proof.ts', 'backend'],
  ['../tests-android/conflict-proof.ts', 'backend'],
  ['../tests-android/ledger-proof.ts', 'backend'],
  ['../tests-android/transport-proof.ts', 'backend'],
  ['../tests-android/windows-fixtures.ts', 'backend'],
  ['../tests-android/split-proof.ts', 'backend'],
  ['../tests-android/restore-proof.ts', 'backend'],
  ['../tests-android/two-instance-proof.ts', 'backend'],
  ['../tests-android/sync-dropped-bridge.ts', 'backend'],
  ['../tests-android/adversarial-proof.ts', 'backend'],
  ['../tests-android/sync-baseline-proof.ts', 'backend'],
  ['../tests-android/sync-recent-proof.ts', 'backend'],
  ['../tests-android/sync-delete-proof.ts', 'backend'],
  ['../tests-android/outgoing-refs-proof.ts', 'backend'],
  ['../tests-android/queue-seed-proof.ts', 'backend'],
  ['../tests-android/sync-protocol2-proof.ts', 'backend'],
  ['../tests-android/sync-rules2-proof.ts', 'backend'],
  ['../tests-android/bootstrap-guard-proof.ts', 'backend'],
  ['../tests-android/replace-phone-proof.ts', 'backend'],
  ['../tests-android/pairing-deadlock-proof.ts', 'backend'],
  ['../tests-android/pairing-loop-proof.ts', 'backend'],
  ['../tests-android/bootstrap-stall-proof.ts', 'backend'],
  ['../tests-android/bootstrap-balance-proof.ts', 'backend'],
  ['../tests-android/disconnect-proof.ts', 'backend'],
  ['../tests-android/session-liveness-proof.ts', 'backend'],
  ['../tests-android/pairing-link-proof.ts', 'backend'],
  ['../tests-android/empty-phone-proof.ts', 'backend'],
  ['../tests-android/sync-truth-proof.ts', 'backend'],
  ['../tests-android/ledger-dedupe-proof.ts', 'backend'],
  ['../tests-android/sync-session-proof.ts', 'backend'],
  ['../tests-android/conflict-both-sides-proof.ts', 'backend'],
  ['../tests-android/delivery-event-proof.ts', 'backend'],
  ['../tests-android/delivery-undo-proof.ts', 'backend'],
  ['../tests-android/uid-identity-proof.ts', 'backend'],
  ['../tests-android/duplicate-identity-proof.ts', 'backend'],
  ['../tests-android/journal-repair-proof.ts', 'backend'],
  ['tests-android/sync-notification-proof.ts', 'root'],
  ['../tests-android/changes-only-proof.ts', 'backend'],
  ['../tests-android/loop-responsiveness-proof.ts', 'backend'],
  ['tests-android/connection-state-proof.ts', 'root'],
  ['../tests-android/snapshot-refusal-proof.ts', 'backend'],
  ['tests-android/migrations-frozen-proof.ts', 'root'],
  ['../tests-android/shift-summary-proof.ts', 'backend'],
  ['../tests-android/photos-proof.ts', 'backend'],
];

/** Standalone scripts that bundle a proof with esbuild and run it, or drive a browser. */
const SCRIPT_UNITS = [
  'lock-backup-proof.mjs',
  'drive-platform-check.mjs',
  'share-lifecycle-proof.mjs',
  'sync-ui.cjs',
  'drawer-bridge-proof.mjs',
  'launch-reminder-proof.mjs',
  'pc-pull-same-proof.mjs',
];

const results = [];
function record(name, status, ms) {
  results.push({ name, ok: status === 0, ms });
  if (status !== 0) console.log(`\n>>> FAILED: ${name}\n`);
}
function runNode(file, where) {
  const started = Date.now();
  const cwd = where === 'backend' ? root + 'backend' : root;
  // The proofs import frontend modules through the frontend's '@/' alias, which tsx only
  // resolves when it reads that tsconfig. Absolute, because cwd differs per unit.
  const env = { ...process.env, TSX_TSCONFIG_PATH: root + 'frontend/tsconfig.json' };
  const r = spawnSync(process.execPath, ['--import', 'tsx', file], { cwd, stdio: 'inherit', env });
  if (r.error) throw r.error;
  record(file, r.status ?? 1, Date.now() - started);
}

for (const [file, where] of NODE_UNITS) runNode(file, where);

// bridge-smoke runs the container over MiniRouter, so the mini factory has to replace
// the real one for its duration. The file is restored whatever the unit does.
{
  const factory = root + 'backend/src/core/http/routerFactory.ts';
  const original = fs.readFileSync(factory);
  const started = Date.now();
  try {
    fs.copyFileSync(root + 'backend/src/core/http/routerFactory.mini.ts', factory);
    runNode('../tests-android/bridge-smoke.ts', 'backend');
  } finally {
    fs.writeFileSync(factory, original);
  }
}

for (const script of SCRIPT_UNITS) {
  const started = Date.now();
  const r = spawnSync(process.execPath, ['scripts-android/' + script], { cwd: root, stdio: 'inherit' });
  record('scripts-android/' + script, r.status ?? 1, Date.now() - started);
}

const failed = results.filter((r) => !r.ok);
const newRed = failed.filter((r) => !(r.name in KNOWN_RED));
const known = failed.filter((r) => r.name in KNOWN_RED);
const fixed = results.filter((r) => r.ok && r.name in KNOWN_RED);

console.log('\n================ test summary ================');
console.log(`units: ${results.length}   passed: ${results.length - failed.length}   failed: ${failed.length}   (${Math.round(results.reduce((s, r) => s + r.ms, 0) / 1000)}s)`);
if (known.length) {
  console.log(`\nknown red (listed in known-red.mjs, ${known.length}):`);
  for (const r of known) console.log(`  - ${r.name}\n      ${KNOWN_RED[r.name]}`);
}
if (newRed.length) {
  console.log(`\nNEW RED — not in known-red.mjs (${newRed.length}):`);
  for (const r of newRed) console.log(`  - ${r.name}`);
}
if (fixed.length) {
  console.log(`\nnow passing — remove these from known-red.mjs (${fixed.length}):`);
  for (const r of fixed) console.log(`  - ${r.name}`);
}
if (!failed.length) console.log('\nall units passed');
console.log('==============================================');
process.exit(failed.length ? 1 : 0);
