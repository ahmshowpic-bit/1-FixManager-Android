// Run: npx tsx ../tests-android/rest-feed-proof.ts (from backend/) — the feed over REST: a change lands on the next tick, and a
// hidden app makes no calls at all.
import { startRestFeed, FEED_INTERVAL_MS } from '../frontend/src/lib/restFeed';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

/** A hand-driven timer: nothing fires unless the proof says so. */
const manual = () => {
  const queue: (() => void)[] = [];
  let cancelled = 0;
  return {
    schedule: (fn: () => void) => { queue.push(fn); return queue.length; },
    cancel: () => { cancelled++; },
    fire: async () => { const fn = queue.shift(); if (fn) await fn(); await new Promise((r) => setImmediate(r)); },
    pending: () => queue.length,
    cancelled: () => cancelled,
  };
};

// 1. a remote change appears on the next tick, and the count and the time of arrival are the card's
const t = manual();
let calls = 0;
const feed = startRestFeed({ drain: async () => { calls++; return calls === 1 ? 0 : 2; }, schedule: t.schedule, cancel: t.cancel, iso: () => '2026-12-16T20:00:00Z' });
await new Promise((r) => setImmediate(r));
check('the first read happens immediately, not after the first interval', calls === 1);
check('an empty first read is still a live feed, with nothing delivered', feed.health().state === 'live' && feed.health().delivered === 0);
await t.fire();
check('the change that arrived on the next tick is counted', feed.health().delivered === 2, JSON.stringify(feed.health()));
check('and the card can say when it arrived', feed.health().lastAt === '2026-12-16T20:00:00Z');
check('it keeps scheduling while it runs', t.pending() === 1);

// 2. hidden: no calls at all
const t2 = manual();
let hiddenCalls = 0;
const feed2 = startRestFeed({ drain: async () => { hiddenCalls++; return 0; }, schedule: t2.schedule, cancel: t2.cancel });
await new Promise((r) => setImmediate(r));
const before = hiddenCalls;
feed2.stop();
await t2.fire(); await t2.fire();
check('a hidden app makes no calls after it stops', hiddenCalls === before && feed2.running() === false, `${before} -> ${hiddenCalls}`);
check('and the pending timer is cancelled, not left running', t2.cancelled() === 1);

// 3. a failing drain says so instead of looking alive
const t3 = manual();
const feed3 = startRestFeed({ drain: async () => { throw new Error('firestore GET 503: unavailable'); }, schedule: t3.schedule, cancel: t3.cancel });
await new Promise((r) => setImmediate(r));
check('a failing read is an error with its reason, never a silent "live"', feed3.health().state === 'error' && /503/.test(feed3.health().reason ?? ''), JSON.stringify(feed3.health()));
feed3.stop();

check('the interval is five seconds', FEED_INTERVAL_MS === 5000);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
