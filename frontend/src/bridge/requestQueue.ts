/**
 * The one queue every bridge request goes through, with a slot it cannot hold for ever.
 *
 * Everything runs on a single SQLite connection, so requests are serialized: two dispatches at once could interleave
 * statements inside an open transaction. That is why this queue exists.
 *
 * It is also why one stuck request used to freeze the app. A request that never settled held the queue, and every
 * read behind it waited indefinitely — the sheet that says «جار التحميل…» and never loads while the network is up.
 * Now a request holds its slot until it settles OR until `slotMs` passes, whichever comes first. A request that
 * overruns is named to `onOverrun` with its label and how long it had been running, and the queue moves on: one
 * stuck request can no longer block the next one, and the record says which request it was.
 */
export interface RequestQueueOptions {
  /** How long one request may hold the queue before the next one is let through. */
  slotMs: number;
  /** Called for a request that overran its slot: label, milliseconds it had been running, whether it has settled since, and the prior queued label. */
  onOverrun?: (label: string, ms: number, settled: boolean, previousLabel: string | null) => void;
  /** Injectable clock and timer, so a proof does not have to wait in real time. */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export function createRequestQueue(o: RequestQueueOptions): <T>(label: string, op: () => Promise<T>) => Promise<T> {
  // A duration must not come from a wall clock that can jump (an NTP correction once made a 40 ms timer
  // look like 29 ms): the monotonic clock when there is one, rounded to whole milliseconds.
  const now = o.now ?? ((): number => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const setTimer = o.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let tail: Promise<unknown> = Promise.resolve();
  let active: { token: object; label: string } | null = null;
  const queued: Array<{ token: object; label: string }> = [];

  return <T>(label: string, op: () => Promise<T>): Promise<T> => {
    const token = {};
    const previousLabel = active?.label ?? queued[queued.length - 1]?.label ?? null;
    queued.push({ token, label });
    const startedAt = now();
    const run = tail.then(async () => {
      const index = queued.findIndex((item) => item.token === token);
      if (index >= 0) queued.splice(index, 1);
      active = { token, label };
      try { return await op(); }
      finally { if (active?.token === token) active = null; }
    });
    const settled = run.then(() => undefined, () => undefined);
    let overran = false;
    let handle: unknown = null;
    const overrun = new Promise<void>((resolve) => {
      handle = setTimer(() => {
        overran = true;
        try { o.onOverrun?.(label, Math.round(now() - startedAt), false, previousLabel); } catch { /* a record must never break a request */ }
        resolve();
      }, o.slotMs);
    });
    tail = Promise.race([settled, overrun]);
    void settled.then(() => {
      if (handle !== null) clearTimer(handle);
      if (!overran) return;
      // It did finish in the end: record the real duration so the log says how long, not just that it overran.
      try { o.onOverrun?.(label, Math.round(now() - startedAt), true, previousLabel); } catch { /* ignore */ }
    });
    return run;
  };
}
