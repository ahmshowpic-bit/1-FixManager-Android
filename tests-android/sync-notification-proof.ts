/**
 * He reported a banner in the shade: «جار المزامنة مع الكمبيوتر — تستكمل المزامنة في الخلفية», sitting there from 18:39
 * with nothing happening. A permanent banner is the spinner that never ends, in the notification bar.
 *
 * The rule now, proved here through the one function the app uses to decide:
 *   - while an exchange is genuinely running, there IS a notification;
 *   - the moment it ends — success, failure or timeout — there is NOTHING;
 *   - a state that really persists (a transfer stopped because the computer is off) has its own name and its own
 *     sentence, and never borrows «جارٍ المزامنة».
 * Run from the repo root: node --import tsx ../tests-android/sync-notification-proof.ts
 */
import { isSyncExchangeActive, syncNotificationFor, type SyncActivityStatus } from '../frontend/src/lib/syncActivity';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const status = (boot: SyncActivityStatus['bootstrap'], pending = 0, signedIn = true): SyncActivityStatus => ({ signedIn, pending, bootstrap: boot });
const RUNNING = 'جارٍ';

// ── 1. it exists while an exchange is running ──────────────────────────────────────────────────────────────────────
const running = syncNotificationFor(status({ state: 'bootstrapping', peerOnline: true, chunksDone: 3, chunksTotal: 4 }, 0), 'hidden');
check('an exchange in flight has a notification', !!running && running.title.includes(RUNNING), JSON.stringify(running));
check('and it says how far the transfer got', !!running && running.progress === 75, JSON.stringify(running));
const exchanging = syncNotificationFor(status({ state: 'verified', peerOnline: true }, 3), 'hidden');
check('a real change exchange has one too', !!exchanging && exchanging.title.includes(RUNNING), JSON.stringify(exchanging));
check('with no fake percentage when there is nothing to count', !!exchanging && exchanging.progress === -1, JSON.stringify(exchanging));

// ── 2. it is gone the moment the exchange ends: success ────────────────────────────────────────────────────────────
check('finished, nothing pending: no notification at all',
  syncNotificationFor(status({ state: 'verified', peerOnline: true }, 0), 'hidden') === null);
check('and nothing is left behind by the previous frame', syncNotificationFor(status({ state: 'verified' }, 0), 'hidden') === null);

// ── 3. gone after a failure or a timeout, never a banner that outlives it ──────────────────────────────────────────
for (const [name, s] of [
  ['verification failed', status({ state: 'verify-failed', peerOnline: true }, 2)],
  ['the exchange threw', status({ state: 'verified', peerOnline: true }, 0)],
  ['timed out waiting for the computer', status({ state: 'verified', peerOnline: false }, 4)],
  ['peer never answered', status({ state: 'verified', peerOnline: null }, 4)],
  ['the account is disconnected', status({ state: 'verified', peerOnline: true }, 2, false)],
] as Array<[string, SyncActivityStatus]>) {
  check(`after ${name}: nothing remains`, syncNotificationFor(s, 'hidden') === null && isSyncExchangeActive(s) === false);
}

// ── 4. a state that really persists has its own name, not an endless «جارٍ» ────────────────────────────────────────
const stalled = syncNotificationFor(status({ state: 'bootstrapping', peerOnline: false, transferPaused: true, chunksDone: 1, chunksTotal: 4 }), 'hidden');
check('a stalled transfer does say so', !!stalled, JSON.stringify(stalled));
check('but never with the words «جارٍ المزامنة»', !!stalled && !stalled.title.includes(RUNNING) && !stalled.text.includes(RUNNING), JSON.stringify(stalled));
check('and it says what will happen next', !!stalled && /الكمبيوتر/.test(stalled.text), JSON.stringify(stalled));
const retry = syncNotificationFor(status({ state: 'bootstrapping', peerOnline: true, detail: 'retry-requested' }), 'hidden');
check('a transfer asked to retry is a named state too', !!retry && !retry.title.includes(RUNNING), JSON.stringify(retry));

// ── 5. the phrase he saw can never be shown again ─────────────────────────────────────────────────────────────────
const every = [
  syncNotificationFor(status({ state: 'bootstrapping', peerOnline: true }, 0), 'hidden'),
  syncNotificationFor(status({ state: 'verifying', peerOnline: false, detail: 'applying:10/100' }, 0), 'hidden'),
  stalled, retry, exchanging, running,
].filter((n): n is NonNullable<typeof n> => !!n);
check('no notification ever says «تستكمل المزامنة في الخلفية»',
  every.every((n) => !n.text.includes('تستكمل المزامنة في الخلفية') && !n.title.includes('تستكمل المزامنة في الخلفية')),
  JSON.stringify(every.map((n) => n.text)));

// ── 6. his refinement, verbatim: «الاشعار الخارجي يظهر بس لو التطبيق في الخلفيه» ────────────────────────────────────
// The system notification belongs to the background ONLY. Open, the sync card is the one indicator, even mid-exchange.
const foregroundCases: Array<[string, SyncActivityStatus]> = [
  ['exchanging changes', status({ state: 'verified', peerOnline: true }, 5)],
  ['transferring the shop data', status({ state: 'bootstrapping', peerOnline: true, chunksDone: 1, chunksTotal: 4 })],
  ['applying a batch', status({ state: 'verifying', peerOnline: false, detail: 'applying:10/100' })],
  ['a stalled transfer', status({ state: 'bootstrapping', peerOnline: false, transferPaused: true })],
  ['idle', status({ state: 'verified', peerOnline: true }, 0)],
];
for (const [name, s] of foregroundCases) {
  check(`in the foreground, ${name}: no system notification`, syncNotificationFor(s, 'visible') === null);
  check(`and nothing is hidden behind it either`, syncNotificationFor(s, '') === null);
}
check('the same stalled transfer DOES show in the background (it is the one persistent state)',
  syncNotificationFor(status({ state: 'bootstrapping', peerOnline: false, transferPaused: true }), 'hidden') !== null);
check('and a backgrounded app that is idle shows nothing',
  syncNotificationFor(status({ state: 'verified', peerOnline: true }, 0), 'hidden') === null);
check('and neither does a backgrounded app that is not signed in',
  syncNotificationFor(status({ state: 'verified', peerOnline: true }, 5, false), 'hidden') === null);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
