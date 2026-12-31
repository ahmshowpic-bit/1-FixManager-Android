/**
 * «المصالحة التلقائية» gets its own timer.
 *
 * The pass used to run only from inside the exchange tick's drain, and the exchange tick only starts from the watch — which
 * starts from the sync card's routes or from a save publishing through the instant path. A phone that opens the app and sits
 * on the home screen never started either, so the pass never ran, its digest was never published, and the computer reported
 * the phone offline for ever. Being findable cannot depend on the other side, and it cannot depend on the owner visiting a
 * screen: this timer starts when the app comes to the front and the device is verified, and it is the only thing that wakes
 * the pass.
 *
 * The pass keeps its own five-minute gate (autoReconcile), so this timer never re-enters it: `due` is asked before every
 * wake-up, and a pass that already ran inside the interval is left alone. The timer only decides *when to ask*, never what
 * the pass does.
 */
export interface ReconcileTimerOptions {
  /** One pass. Never called while the previous one is still running. */
  pass: () => Promise<unknown> | unknown;
  /** True when the pass's own interval has elapsed (the pass writes its attempt time even when it stops at a gate). */
  due: () => Promise<boolean> | boolean;
  intervalMs?: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  /** Called when a pass throws. A pass that cannot run changes nothing; the next wake-up tries again. */
  onError?: (error: unknown) => void;
}

export interface ReconcileTimer {
  stop(): void;
  running(): boolean;
  tick(): Promise<void>;
  /** How many times the pass was actually entered, for the proof and the diagnostics export. */
  passes(): number;
}

/** One wake-up a minute: the pass runs at most once per five minutes, and its digest has to stay inside the ten-minute
 *  window the other device accepts. */
export const RECONCILE_TICK_MS = 60_000;

/** Proofs run on a faster clock; the app never sets this. */
const tickFromEnv = (): number => {
  const raw = Number(process.env.FM_RECONCILE_TICK_MS ?? 0);
  return Number.isFinite(raw) && raw >= 20 ? raw : RECONCILE_TICK_MS;
};

/** The window event the native foreground service dispatches (SyncNudge.java). One name, used on both sides. */
export const RECONCILE_NUDGE_EVENT = 'syncNudge';

/**
 * Binds the native nudge to the timer's own tick.
 *
 * With the screen off Android suspends the page's timers, so the pass stops — the process is alive and nothing happens.
 * The service wakes the page with a window event instead, and this answers it by running the same tick the timer runs,
 * gate and all: the pass still decides for itself whether it is due, so a nudge can never make it run twice.
 * Idempotent: a second call binds nothing, so a screen that mounts twice cannot double the tick.
 */
export function bindReconcileNudge(
  timer: Pick<ReconcileTimer, 'tick'>,
  win: { addEventListener(name: string, fn: () => void): void } | null = typeof window === 'undefined' ? null : window,
): boolean {
  if (!win) return false;
  if (boundNudge) return false;
  boundNudge = true;
  win.addEventListener(RECONCILE_NUDGE_EVENT, () => { void timer.tick(); });
  return true;
}
let boundNudge = false;

/** Proofs bind more than once; the app never does. */
export const resetNudgeBindingForProof = (): void => { boundNudge = false; };

export function startReconcileTimer(o: ReconcileTimerOptions): ReconcileTimer {
  const interval = o.intervalMs ?? tickFromEnv();
  const schedule = o.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = o.cancel ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let stopped = false;
  let handle: unknown = null;
  let inFlight = false;
  let entered = 0;

  const loop = (): void => {
    if (stopped) return;
    handle = schedule(() => { void tick(); }, interval);
  };

  const tick = async (): Promise<void> => {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      if (await o.due()) {
        entered += 1;
        await o.pass();
      }
    } catch (e) {
      try { o.onError?.(e); } catch { /* a reporting failure never stops the timer */ }
    } finally {
      inFlight = false;
      loop();
    }
  };

  // the first wake-up is now, not after a minute: an app that was closed for a day publishes its digest and heals as soon
  // as it comes to the front, which is the whole point of the timer.
  void tick();

  return {
    stop(): void { stopped = true; if (handle !== null) { cancel(handle); handle = null; } },
    running: () => !stopped,
    tick,
    passes: () => entered,
  };
}
