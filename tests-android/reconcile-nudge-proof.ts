/**
 * The nudge that keeps the phone syncing with the screen off.
 *
 * Android suspends a background WebView's timers once the screen is off: the process stays alive under the foreground
 * service's banner and does nothing at all. The service wakes the page with a window event instead (SyncNudge.java), and
 * this is the other half — the page answering it by running the tick it already runs.
 *
 * What this proves:
 *   1. the event name the Java sends is the one the page listens for, and one bind registers exactly one listener;
 *   2. a second bind registers nothing, so a screen that mounts twice cannot double the tick;
 *   3. firing the event runs the timer's own tick — and the pass's five-minute gate still decides, so a nudge can never
 *      make the pass run twice;
 *   4. no window (a browser build, a proof) is not an error.
 *
 * Run from backend/: npx tsx ../tests-android/reconcile-nudge-proof.ts
 */
import { RECONCILE_NUDGE_EVENT, bindReconcileNudge, resetNudgeBindingForProof, startReconcileTimer } from '../frontend/src/lib/reconcileTimer';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

// ---------------------------------------------------------------- 1) one bind, one listener, the name the Java uses
const listeners = new Map<string, Array<() => void>>();
const win = { addEventListener: (name: string, fn: () => void): void => { listeners.set(name, [...(listeners.get(name) ?? []), fn]); } };
let ticks = 0;
const fakeTimer = { tick: async (): Promise<void> => { ticks += 1; } };

resetNudgeBindingForProof();
check('the event name is the one the service dispatches', RECONCILE_NUDGE_EVENT === 'syncNudge', RECONCILE_NUDGE_EVENT);
check('the first bind registers a listener', bindReconcileNudge(fakeTimer, win) === true);
check('it listens for that exact event', (listeners.get(RECONCILE_NUDGE_EVENT) ?? []).length === 1, [...listeners.keys()].join(','));
check('a second bind registers nothing', bindReconcileNudge(fakeTimer, win) === false && (listeners.get(RECONCILE_NUDGE_EVENT) ?? []).length === 1);

// ---------------------------------------------------------------- 2) the event runs the tick
for (const fn of listeners.get(RECONCILE_NUDGE_EVENT) ?? []) fn();
await new Promise((r) => setTimeout(r, 10));
check('the nudge runs the timer tick', ticks === 1, String(ticks));

// ---------------------------------------------------------------- 3) the pass keeps its own gate
let passes = 0;
const timer = startReconcileTimer({
  pass: () => { passes += 1; },
  due: () => false,                       // the pass ran inside its five minutes
  intervalMs: 60_000,
  schedule: () => 0,                      // nothing is left running after this proof
  cancel: () => undefined,
});
resetNudgeBindingForProof();
const listeners2 = new Map<string, Array<() => void>>();
bindReconcileNudge(timer, { addEventListener: (n, f) => { listeners2.set(n, [...(listeners2.get(n) ?? []), f]); } });
for (const fn of listeners2.get(RECONCILE_NUDGE_EVENT) ?? []) fn();
await new Promise((r) => setTimeout(r, 20));
check('a nudge cannot make the pass run when its own gate says not due', passes === 0, String(passes));
timer.stop();

// ---------------------------------------------------------------- 4) no window is not an error
resetNudgeBindingForProof();
check('without a window the bind is a quiet no', bindReconcileNudge(fakeTimer, null) === false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
