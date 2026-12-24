// Node-only regression suite. Not a native-device test.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
function run(file, cwd = root) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', file], { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${file} failed with status ${result.status}`);
}
for (const test of ['request-queue-proof', 'drawer-protection-proof', 'capital-setting-proof', 'inventory-pagination-proof', 'license-startup-proof', 'entitlements-proof', 'no-trial-proof', 'repair-reminder-snapshot', 'backup-xfer-regression', 'lifecycle-diagnostics-proof', 'backup-diagnostics-proof', 'crypto-web-proof', 'sql-boundary-proof', 'backup-router-proof', 'safety-copy-api-proof', 'backup-format-proof', 'pc-pull-proof', 'license-interop', 'license-web-proof', 'adb-proof']) run(`tests-android/${test}.ts`);
run('../tests-android/backup-v2-proof.ts', root + 'backend');
run('../tests-android/backup-v3-proof.ts', root + 'backend');
run('../tests-android/backup-progress-proof.ts', root + 'backend');
run('tests-android/backup-keepalive-proof.ts', root);
run('tests-android/photos-save-proof.ts', root);
run('tests-android/backup-partial-write-proof.ts', root);
run('tests-android/drive-resume-proof.ts', root);
run('tests-android/drive-failure-proof.ts', root);
run('../tests-android/sync-foundation-proof.ts', root + 'backend');
run('../tests-android/firestore-config-proof.ts', root + 'backend');
run('../tests-android/firebase-config-injection-proof.ts', root + 'backend');
run('../tests-android/safety-restore-proof.ts', root + 'backend');
run('../tests-android/updated-by-proof.ts', root + 'backend');
run('../tests-android/change-log-proof.ts', root + 'backend');
run('../tests-android/merge-proof.ts', root + 'backend');
run('../tests-android/conflict-proof.ts', root + 'backend');
run('../tests-android/ledger-proof.ts', root + 'backend');
run('../tests-android/transport-proof.ts', root + 'backend');
run('../tests-android/windows-fixtures.ts', root + 'backend');
run('../tests-android/split-proof.ts', root + 'backend');
run('../tests-android/restore-proof.ts', root + 'backend');
run('../tests-android/two-instance-proof.ts', root + 'backend');
run('../tests-android/sync-dropped-bridge.ts', root + 'backend');
run('../tests-android/adversarial-proof.ts', root + 'backend');
run('../tests-android/sync-baseline-proof.ts', root + 'backend');
run('../tests-android/sync-recent-proof.ts', root + 'backend');
run('../tests-android/sync-delete-proof.ts', root + 'backend');
run('../tests-android/outgoing-refs-proof.ts', root + 'backend');
run('../tests-android/queue-seed-proof.ts', root + 'backend');
run('../tests-android/sync-protocol2-proof.ts', root + 'backend');
run('../tests-android/sync-rules2-proof.ts', root + 'backend');
run('../tests-android/bootstrap-guard-proof.ts', root + 'backend');
run('../tests-android/replace-phone-proof.ts', root + 'backend');
run('../tests-android/pairing-deadlock-proof.ts', root + 'backend');
run('../tests-android/pairing-loop-proof.ts', root + 'backend');
run('../tests-android/bootstrap-stall-proof.ts', root + 'backend');
run('../tests-android/bootstrap-balance-proof.ts', root + 'backend');
run('../tests-android/disconnect-proof.ts', root + 'backend');
run('../tests-android/session-liveness-proof.ts', root + 'backend');
run('../tests-android/pairing-link-proof.ts', root + 'backend');
run('../tests-android/empty-phone-proof.ts', root + 'backend');
run('../tests-android/sync-truth-proof.ts', root + 'backend');
run('../tests-android/ledger-dedupe-proof.ts', root + 'backend');
run('../tests-android/sync-session-proof.ts', root + 'backend');
run('../tests-android/conflict-both-sides-proof.ts', root + 'backend');
run('../tests-android/delivery-event-proof.ts', root + 'backend');
run('../tests-android/delivery-undo-proof.ts', root + 'backend');
run('../tests-android/uid-identity-proof.ts', root + 'backend');
run('../tests-android/duplicate-identity-proof.ts', root + 'backend');
run('../tests-android/journal-repair-proof.ts', root + 'backend');
run('../tests-android/sync-notification-proof.ts', root);
run('../tests-android/changes-only-proof.ts', root + 'backend');
run('../tests-android/loop-responsiveness-proof.ts', root + 'backend');
run('../tests-android/connection-state-proof.ts', root);
run('../tests-android/snapshot-refusal-proof.ts', root + 'backend');
run('../tests-android/migrations-frozen-proof.ts', root);
run('../tests-android/shift-summary-proof.ts', root + 'backend');
run('../tests-android/photos-proof.ts', root + 'backend');
const factory = root + 'backend/src/core/http/routerFactory.ts';
const original = fs.readFileSync(factory);
try {
  fs.copyFileSync(root + 'backend/src/core/http/routerFactory.mini.ts', factory);
  run('../tests-android/bridge-smoke.ts', root + 'backend');
} finally { fs.writeFileSync(factory, original); }

{ const r=spawnSync(process.execPath,['scripts-android/lock-backup-proof.mjs'],{cwd:root,stdio:'inherit'});if(r.status!==0)throw new Error('lock/backup flow failed'); }
{ const r=spawnSync(process.execPath,['scripts-android/drive-platform-check.mjs'],{cwd:root,stdio:'inherit'});if(r.status!==0)throw new Error('drive platform guard failed'); }

{ const r=spawnSync(process.execPath,['scripts-android/share-lifecycle-proof.mjs'],{cwd:root,stdio:'inherit'});if(r.status!==0)throw new Error('share lifecycle failed'); }

{ const r=spawnSync(process.execPath,['scripts-android/sync-ui.cjs'],{cwd:root,stdio:'inherit'});if(r.status!==0)throw new Error('sync screen failed'); }

{ const r=spawnSync(process.execPath,['scripts-android/drawer-bridge-proof.mjs'],{cwd:root,stdio:'inherit'});if(r.status!==0)throw new Error('drawer bridge regression failed'); }
{ const r=spawnSync(process.execPath,['scripts-android/launch-reminder-proof.mjs'],{cwd:root,stdio:'inherit'});if(r.status!==0)throw new Error('launch / reminder proof failed'); }

{ const r=spawnSync(process.execPath,['scripts-android/pc-pull-same-proof.mjs'],{cwd:root,stdio:'inherit'});if(r.status!==0)throw new Error('same-content proof failed'); }
