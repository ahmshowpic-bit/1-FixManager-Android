/**
 * The bridge request queue must never let one stuck request freeze the app.
 *
 * He lived this: with the network up, a repair's details sheet sat on «جار التحميل…» and never loaded, while the same
 * phone was fast with the network off. The queue every bridge request goes through held that request, and every read
 * behind it waited for ever. What is proven here:
 *   1. requests still run one at a time, in order;
 *   2. a request that never settles does NOT block the next one;
 *   3. the overrun is recorded with its label and duration, twice: when the queue moves on, and when it finally ends;
 *   4. the record lands in the diagnostic log he opens from «تشخيص المزامنة», with the route in it.
 * Run: npx tsx tests-android/request-queue-proof.ts
 */
import { createRequestQueue } from '../frontend/src/bridge/requestQueue';
import { recordSyncDiag, syncDiagTail, setSyncDiagEnabled } from '../backend/src/core/sync/diagnostics';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = ''): void => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  cond ? pass++ : fail++;
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// 1. one at a time, in order, results intact
{
  const q = createRequestQueue({ slotMs: 1_000 });
  const order: string[] = [];
  const a = q('a', async () => { await sleep(10); order.push('a'); return 'A'; });
  const b = q('b', async () => { order.push('b'); return 'B'; });
  check('both answers arrive', (await a) === 'A' && (await b) === 'B');
  check('the second waited for the first', order.join(',') === 'a,b', order.join(','));
}

// 2/3. a request that never settles releases its slot, is named, and the next read still answers.
// Nothing here measures a floor: a busy machine may let the timer fire late, and the assertions below are about
// what happened (which request was let through, while what was still running), not about how long it took.
{
  const seen: Array<{ label: string; ms: number; settled: boolean }> = [];
  const q = createRequestQueue({ slotMs: 40, onOverrun: (label, ms, settled) => seen.push({ label, ms, settled }) });
  let releaseStuck!: () => void;
  let stuckFinished = false;
  const stuck = q('GET /repairs/187', () => new Promise<string>((resolve) => {
    releaseStuck = () => { stuckFinished = true; resolve('late'); };
  }));

  const t0 = Date.now();
  const after = await q('GET /repairs?q=25', async () => 'answered');
  const waited = Date.now() - t0;
  check('the read behind a stuck request answers', after === 'answered');
  check('and it answered while the stuck request was still running', stuckFinished === false);
  check('so a correct implementation cannot have waited for the stuck one', waited < 2_000, `${waited} ms`);
  check('the stuck request is named while it is still stuck', seen.length === 1 && seen[0]!.label === 'GET /repairs/187' && seen[0]!.settled === false, JSON.stringify(seen));
  check('and the record carries a duration', seen.length === 1 && Number.isFinite(seen[0]!.ms) && seen[0]!.ms >= 0, JSON.stringify(seen[0]));

  releaseStuck();
  check('the stuck request still delivers its own answer', (await stuck) === 'late');
  await sleep(5);
  check('and its real duration is recorded when it ends', seen.length === 2 && seen[1]!.settled === true, JSON.stringify(seen));
  check('a later record is never shorter than an earlier one', seen.length === 2 && seen[1]!.ms >= seen[0]!.ms, JSON.stringify(seen));
}

// 4. the line he will actually see in «تشخيص المزامنة»
{
  setSyncDiagEnabled(true);
  const q = createRequestQueue({
    slotMs: 30,
    onOverrun: (label, ms, settled) => recordSyncDiag({
      gate: `request ${label}`,
      outcome: settled ? 'ok' : 'failed',
      ms,
      ...(settled ? {} : { error: `still running after ${ms} ms; the queue moved on` }),
    }),
  });
  const stuck = q('GET /repairs/187', () => new Promise<string>(() => { /* never settles */ }));
  await q('GET /repairs?q=25', async () => 'ok');
  await sleep(10);
  const line = syncDiagTail(5).find((l) => (l.gate ?? '').includes('GET /repairs/187'));
  check('the log names the route that overran', !!line, JSON.stringify(syncDiagTail(5).slice(-2)));
  check('with a duration in ms', !!line && typeof line.ms === 'number' && Number.isFinite(line.ms), JSON.stringify(line));
  check('and it is marked as failed while it is stuck', line?.outcome === 'failed');
  void stuck;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
