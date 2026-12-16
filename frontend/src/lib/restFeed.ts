/**
 * The feed over REST: the same drain the launch exchange uses, on a timer, while the app is in front.
 *
 * The SDK listener is not usable on the phone yet (two copies of the Firebase SDK in this repo mean the app and the Firestore
 * service live in different registries, and the SDK says «Service firestore is not available»). The REST client works, keeps
 * the same cursor, and applies through the same merge — so the feed is that drain, repeated. Nothing new is applied by a
 * second path: this is the run-on-open exchange, called every few seconds instead of once.
 *
 * Cost, on Google's own rule that a query is billed a minimum of one document read: 5 s = 720 reads an hour, well inside the
 * free tier for one shop. The timer only runs while the app is in front; hidden, it makes no calls at all.
 */
export interface FeedHealth { state: 'attaching' | 'live' | 'error'; delivered: number; lastAt: string | null; reason: string | null }

export interface RestFeedOptions {
  /** One drain: returns how many rows it applied (inserted + updated). */
  drain: () => Promise<number>;
  intervalMs?: number;
  now?: () => number;
  iso?: () => string;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

export interface RestFeed { stop(): void; health(): FeedHealth; tick(): Promise<void>; running(): boolean }

export const FEED_INTERVAL_MS = 5_000;

export function startRestFeed(o: RestFeedOptions): RestFeed {
  const interval = o.intervalMs ?? FEED_INTERVAL_MS;
  const iso = o.iso ?? (() => new Date().toISOString());
  const schedule = o.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = o.cancel ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const health: FeedHealth = { state: 'attaching', delivered: 0, lastAt: null, reason: null };
  let stopped = false;
  let handle: unknown = null;
  let inFlight = false;

  const loop = (): void => {
    if (stopped) return;
    handle = schedule(() => { void tick(); }, interval);
  };

  const tick = async (): Promise<void> => {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const n = await o.drain();
      health.state = 'live';
      health.reason = null;
      if (n > 0) { health.delivered += n; health.lastAt = iso(); }
    } catch (e) {
      health.state = 'error';
      health.reason = String((e as Error)?.message ?? e).slice(0, 160);
    } finally {
      inFlight = false;
      loop();
    }
  };

  // the first read happens now, not after the first interval: a resumed app catches up in one call
  void tick();

  return {
    stop(): void { stopped = true; if (handle !== null) { cancel(handle); handle = null; } },
    health: () => ({ ...health }),
    running: () => !stopped,
    tick,
  };
}
