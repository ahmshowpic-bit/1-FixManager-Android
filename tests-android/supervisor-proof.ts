// Run: npx tsx ../tests-android/supervisor-proof.ts (from backend/)
// In-app supervisor: recovers stalled queue, dead session, dead watch automatically.
import { createSyncSupervisor, supervise, supervisorBackoffMs, shouldTouchFirebase, SUPERVISOR_INTERVAL_MS, listenerRecovery, feedMayStart, LISTENER_DOWN_LINE, EXCHANGE_FAILED_PREFIX, type SupervisorSnapshot } from '../backend/src/core/sync/supervisor';
let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const base: SupervisorSnapshot = { watchRunning: true, sessionAlive: true, explicitlyDisconnected: false, pending: 0, pendingStuckMs: 0, peerOnline: true, conflicts: 0, duplicates: 0, reconcileNeeded: false };
check('healthy: no action, formal Arabic log', supervise(base).healthy && supervise(base).log[0]!.includes('المزامنة تعمل'));
check('explicit disconnect respected', supervise({ ...base, explicitlyDisconnected: true, watchRunning: false }).actions.join() === 'none');
check('backoff grows then caps', supervisorBackoffMs(0) === 5000 && supervisorBackoffMs(2) === 30000 && supervisorBackoffMs(9) === 60000);

// stalled queue + dead session + dead watch heal in one tick, then healthy
let state: SupervisorSnapshot = { ...base, watchRunning: false, sessionAlive: false, pending: 3, pendingStuckMs: 120_000 };
const healed: string[] = [];
const sup = createSyncSupervisor({
  intervalMs: 60_000,
  probe: async () => state,
  heal: async (actions) => { healed.push(...actions); state = { ...base }; },
  schedule: () => 0, cancel: () => undefined,
});
const v1 = await sup.tick();
check('stalled queue/session/watch detected', ['restore-session', 'start-watch', 'run-exchange'].every((a) => v1.actions.includes(a as never)), v1.actions.join(','));
check('heal ran automatically', healed.length === 3, healed.join(','));
const v2 = await sup.tick();
check('recovered: healthy next tick', v2.healthy);
check('dead listener object rebuilds + catch-up exchange', ['start-watch','run-exchange'].every((a) => supervise({ ...base, listenerHealthy: false }).actions.includes(a as never)));
check('conflict/duplicate surfaced for owner only', supervise({ ...base, conflicts: 1, duplicates: 1 }).actions.join() === 'show-conflict,show-duplicate');
check('reconcile triggered when peer online and queue empty', supervise({ ...base, reconcileNeeded: true }).actions.includes('trigger-reconcile'));
const idle = { verified: true, listenerLive: true, pending: 0, conflicts: 0, duplicates: 0, reconcileNeeded: false, backupDue: false, pairingOrTransfer: false };
let touches = 0;
for (let minute = 0; minute < 60; minute++) if (shouldTouchFirebase(idle)) touches++;
check('idle hour: zero Firebase reads/writes', touches === 0, `${touches} touches`);
check('local change touches Firebase exactly then', shouldTouchFirebase({ ...idle, pending: 1 }) === true);
check('dead listener heals with one catch-up', shouldTouchFirebase({ ...idle, listenerLive: false, listenerDeadCatchupDue: true }) === true);
check('a live listener still reads the journal on its own minute', shouldTouchFirebase({ ...idle, listenerDeadCatchupDue: true }) === true);
check('backup/reconcile only on due/change', shouldTouchFirebase({ ...idle, backupDue: true }) && shouldTouchFirebase({ ...idle, reconcileNeeded: true }));
sup.stop();
check('supervisor tick is 5s', SUPERVISOR_INTERVAL_MS === 5_000);
for (const st of ['unpaired','fenced','verify-failed','verified','bootstrapping'])
  check(`dead listener cleanup-restart in ${st}`, listenerRecovery(st, 'error') === 'cleanup-restart');
check('missing listener restarts in fenced', listenerRecovery('fenced', null) === 'restart');
check('live listener untouched', listenerRecovery('verified', 'live') === 'none');
check('wording distinguishes listener down from exchange failed', LISTENER_DOWN_LINE.includes('الاتصال المباشر') && !LISTENER_DOWN_LINE.includes('المزامنة متوقفة') && EXCHANGE_FAILED_PREFIX.includes('محاولة مزامنة'));
check('feed never starts before pairing', !feedMayStart({ state: 'unpaired', generation: 0, deviceUid: null, visible: true }));
check('feed never starts hidden', !feedMayStart({ state: 'verified', generation: 1, deviceUid: 'u', visible: false }));
check('fenced/verify-failed with identity may restart listener visible', feedMayStart({ state: 'fenced', generation: 2, deviceUid: 'u', visible: true }) && feedMayStart({ state: 'verify-failed', generation: 2, peerInstance: 'i', visible: true }));
check('fenced without identity may not', !feedMayStart({ state: 'fenced', generation: 0, visible: true }));
check('dead listener hidden/unpaired = cleanup only', listenerRecovery('verified', 'error', { visible: false }) === 'cleanup' && listenerRecovery('unpaired', 'error', { paired: false }) === 'cleanup');
check('hidden supervisor: cleanup only, no exchange/restore', supervise({ ...base, visible: false, listenerHealthy: false, sessionAlive: false, pending: 3, pendingStuckMs: 120000 }).actions.join() === 'start-watch');
check('pre-pairing supervisor: no Firebase actions', supervise({ ...base, paired: false, watchRunning: false, sessionAlive: false, pending: 3, pendingStuckMs: 120000 }).actions.join() === 'none');
check('fenced dead listener: restart passive, no idle exchange', supervise({ ...base, bootstrapState: 'fenced', listenerHealthy: false }).actions.join() === 'start-watch');
check('hidden/pre-pairing quota zero even with work', !shouldTouchFirebase({ ...idle, visible: false, pending: 5 }) && !shouldTouchFirebase({ ...idle, paired: false, pending: 5 }));
check('fenced/verify-failed idle quota zero', !shouldTouchFirebase({ ...idle, verified: false, listenerLive: false, pairingOrTransfer: true, bootstrapState: 'fenced' }) && !shouldTouchFirebase({ ...idle, verified: false, listenerLive: false, pairingOrTransfer: true, bootstrapState: 'verify-failed' }));
check('verified no peer yet idle quota zero', !shouldTouchFirebase({ ...idle, listenerLive: false, peerKnown: false }));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
