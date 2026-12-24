/**
 * Units that are already red on main, with the reason each one is red.
 *
 * The runner in test.mjs prints these separately from a NEW red, so a failure that
 * is not on this list stands out. Nothing here is accepted as fine: it is a list of
 * known work, and a unit that starts passing is reported so its entry can be removed.
 *
 * Measured on e93b862 (134 / 1.0.126) before the cleanup branch existed.
 */
export const KNOWN_RED = {
  '../tests-android/windows-fixtures.ts':
    'money movements: two identical payments typed on both devices collapse to one on the phone (phone=1 pc=2), plus 9 more checks in the same family',
    '../tests-android/session-liveness-proof.ts':
    'check 2: status reports signedIn=false with listenerWhy=no-session, but the status it returns carries why=null, so the card would show him signed out with no reason',
    '../tests-android/sync-recent-proof.ts':
    'the recent list names a repair by its device code instead of the customer name he knows (محمد vs DV-0001)',
  '../tests-android/sync-delete-proof.ts':
    'a deliberate restore after seeing the tombstone does not bring the row back on both devices',
  '../tests-android/sync-protocol2-proof.ts':
    'a transfer interrupted after one chunk is reported verified instead of read-only',
  '../tests-android/sync-rules2-proof.ts':
    'same-field edits on both devices: the first accepted edit does not win on both',
  '../tests-android/pairing-loop-proof.ts':
    'the 401 wording still asks him to re-link with Google instead of pairing with the computer',
  'scripts-android/lock-backup-proof.mjs':
    'backup finalize throws on the D2-UNKNOWN-OTHER-TX_NO-ALIAS_NO step (تعذر إنشاء النسخة: إتمام ملف النسخة)',
  'scripts-android/pc-pull-same-proof.mjs':
    'same backup finalize throw as lock-backup-proof',
  'scripts-android/sync-ui.cjs':
    'reads shots/sync-dropped-bridge.json, and nothing writes that file any more: the proof it came from no longer produces it, so this one has not run since 22356fd',
  'scripts-android/drawer-bridge-proof.mjs':
    "the bundled proof cannot resolve 'axios' from the repo root (it lives in frontend/node_modules)",
  'scripts-android/launch-reminder-proof.mjs':
    'the dev-server page throws: node:crypto is externalized for the browser build',
};
