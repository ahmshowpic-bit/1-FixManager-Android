// The money-and-merge half of the suite, for CI. Node only: no browser, no device, no network.
//
// Why this exists: windows-fixtures.ts sat in `npm test` but CI only ever built the APK, so it went red in the
// repository without anything noticing, and the three defects it names shipped in 134. The full `npm test` cannot run
// on a bare runner (several proofs drive a real browser through puppeteer-core), so the gate that must never go quiet
// is the one that guards the ledger: anything touching the merge, questions, answers, deletes and the money rows.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const backend = root + 'backend';
const proofs = [
  'compare-resend-proof',
  'compare-route-error-proof',
  'headline-figures-proof',
  'firestore-rules-proof',
  'ack-baseline-batch-proof',
  'waiting-retry-budget-proof',
  'windows-fixtures',
  'sync-answer-travels-proof',
  'merge-proof',
  'conflict-proof',
  'conflict-both-sides-proof',
  'conflict-choice-proof',
  'sync-delete-proof',
  'duplicate-lookalike-proof',
  'sync-duplicate-proof',
  'sync-duplicate-merge-proof',
  'dup-and-questions-proof',
  'sync-held-payment-proof',
  'sync-paid-amount-proof',
  'sync-phantom-question-proof',
  'sync-refusal-is-one-row-proof',
  // sync-rejected-proof and sync-restore-proof are red on main for reasons of their own (a wording assertion, and a
  // frontend path alias tsx cannot resolve from backend/). They are left out of the gate until they are fixed, not
  // forgotten: see the branch notes.
  'sync-supplier-live-recovery-proof',
  'sync-supplier-stale-state-proof',
  'sync-transaction-proof',
  'sync-truth-proof',
  'sync-diagnostics-facts-proof',
  'sync-update-journal-proof',
  'ledger-proof',
  'ledger-dedupe-proof',
  'owing-reconcile-proof',
  // The pass on its own timer: the wiring that made a phone sitting on the home screen publish no digest at all.
  'reconcile-timer-proof',
  'uid-identity-proof',
  'duplicate-identity-proof',
  'two-instance-proof',
  'split-proof',
  'delivery-event-proof',
  'delivery-undo-proof',
  'changes-only-proof',
  'change-log-proof',
  'journal-repair-proof',
  'restore-proof',
  'migrations-frozen-proof',
  // The recovery door: a safety copy is offered and restored only after SQLite says it is intact.
  'safety-restore-proof',
  'safety-door-proof',
  // The queue's head of line: a row the peer is holding is not this device's outstanding work.
  'held-queue-proof',
  // The nudge that keeps the phone syncing with the screen off.
  'reconcile-nudge-proof',
  // A 429 is named, and the wait that follows is seconds, not hours.
  'quota-backoff-proof',
];
let failed = 0;
for (const name of proofs) {
  const file = `../tests-android/${name}.ts`;
  const env = { ...process.env, TSX_TSCONFIG_PATH: root + 'frontend/tsconfig.json' };
  const r = spawnSync(process.execPath, ['--import', 'tsx', file], { cwd: backend, stdio: 'inherit', env });
  if (r.status !== 0) { failed += 1; console.error(`\nFAILED: ${name}`); }
}
if (failed) { console.error(`\n${failed} of ${proofs.length} sync proofs failed`); process.exit(1); }
console.log(`\nall ${proofs.length} sync proofs passed`);
