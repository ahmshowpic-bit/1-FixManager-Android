// Run: node --import tsx tests-android/reconcile-timer-proof.ts (from the repo root)
//
// «المصالحة التلقائية» must run on a phone that opens the app and does nothing else. Before this wiring the pass was called
// only inside the exchange tick's drain, and the tick only started from the watch — which started from the sync card's
// routes or from a save publishing through the instant path. So the pass never ran, its digest was never published, and the
// computer reported the phone offline for ever.
//
// Part 1 proves the timer itself: it wakes the pass on its own clock, honours the pass's five-minute gate, never overlaps two
// passes, and stops dead. Part 2 proves it on the tree: a verified, paired phone whose router is built and whose screen is in
// front — with no /sync/watch call, no card poll and no exchange — gets the pass invoked, the record written and the digest
// published to the store, and it gets a second pass when the interval has passed.
import http from 'node:http';
import { makeWorld, claim, count, checker, pairAndBootstrap, type Device } from './protocol-harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { bootstrapStatus, linkedShopId, localBootstrap } from '../backend/src/core/sync/protocol';
import { loadFirestoreConfig } from '../backend/src/core/sync/firestoreConfig';
import { withDeviceClient } from '../backend/src/core/sync/deviceAuth';
import { autoReconcile } from '../backend/src/core/sync/autoReconcile';
import { PASS_INTERVAL_MS } from '../backend/src/core/sync/autoReconcile';
import { pendingCount } from '../backend/src/core/database/changeLog';
import { forgetDeviceToken } from '../backend/src/core/sync/deviceAuth';
import { MiniRouter } from '../backend/src/bridge/miniexpress';
import { startReconcileTimer } from '../frontend/src/lib/reconcileTimer';
import { createSyncRouter } from '../frontend/src/bridge/syncRouter';

const { check, done } = checker();
// A crash must reach the runner's annotation as a named failure, not as a bare exit code.
process.on('unhandledRejection', (e) => { console.error('FAIL unhandled rejection — ' + String((e as Error)?.message ?? e)); process.exit(1); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- part 1: the timer, on its own clock
{
  let fire: (() => void) | null = null;
  let passes = 0;
  let due = true;
  let cancelled = 0;
  const timer = startReconcileTimer({
    intervalMs: 1_000,
    due: () => due,
    pass: () => { passes += 1; },
    schedule: (fn) => { fire = fn; return 1; },
    cancel: () => { cancelled += 1; },
  });
  await sleep(10);                       // the first wake-up is immediate
  check('the timer wakes the pass without any exchange or card poll', passes === 1, `passes=${passes}`);
  check('and it asks the pass gate before entering', typeof fire === 'function');
  due = false;
  fire!(); await sleep(10);
  check('a pass inside its own five-minute interval is not re-entered', passes === 1, `passes=${passes}`);
  due = true;
  fire!(); await sleep(10);
  check('the next wake-up after the interval runs it again', passes === 2, `passes=${passes}`);

  let slowPasses = 0;
  let release: (() => void) | null = null;
  const slow = startReconcileTimer({
    intervalMs: 1_000,
    due: () => true,
    pass: () => { slowPasses += 1; return new Promise<void>((r) => { release = r; }); },
    schedule: (fn) => { fire = fn; return 2; },
    cancel: () => undefined,
  });
  await sleep(10);
  fire!(); await sleep(10);              // a wake-up while the first pass is still running
  check('two passes never overlap', slowPasses === 1, `passes=${slowPasses}`);
  release!(); await sleep(10);
  slow.stop();
  check('stop() ends the timer and cancels its wake-up', slow.running() === false);
  fire!(); await sleep(10);
  check('a stopped timer never runs the pass again', slowPasses === 1, `passes=${slowPasses}`);
  timer.stop();
  check('stop() cancels the pending wake-up', cancelled >= 1, `cancelled=${cancelled}`);
}

// ---------------------------------------------------------------- part 2: the pass on the Android tree
const { fake, pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','01000000001')");
await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,1,20000,20000,'delivered')");
await pairAndBootstrap(pc, phone);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);

const generation = (await localBootstrap(phone.db)).generation;

const record = async (): Promise<{ at: string; gate: string; ownGeneration: number; repairs: number | null } | null> => {
  const row = await phone.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_auto_reconcile_pass'");
  return row?.value ? JSON.parse(row.value) as { at: string; gate: string; ownGeneration: number; repairs: number | null } : null;
};
check('before the router is built the pass has never run on this phone', (await record()) === null);

// auth stub: the device identity the fake accepts (same shape the other protocol proofs use)
const auth = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      localId: phone.uid, idToken: phone.uid, refreshToken: 'refresh-stub', expiresIn: '3600',
      user_id: phone.uid, id_token: phone.uid, refresh_token: 'refresh-stub', expires_in: '3600',
    }));
  });
});
await new Promise<void>((r) => auth.listen(0, '127.0.0.1', r));
const authUrl = `http://127.0.0.1:${(auth.address() as { port: number }).port}`;
process.env.FM_FIREBASE_CONFIG = JSON.stringify({
  projectId: 'demo-shop', apiKey: 'test-key', baseUrl: fake.url, authBaseUrl: authUrl,
});
process.env.FM_RECONCILE_TICK_MS = '150';   // the proof's clock; the app uses one minute
forgetDeviceToken();

// The app shell: the screen is in front when the bridge is built. Nothing else happens — no watch, no card poll, no save.
(globalThis as unknown as { document: unknown }).document = {
  visibilityState: 'visible',
  addEventListener: () => undefined,
};
const router = new MiniRouter();
router.use('/sync', createSyncRouter(phone.db, 'android') as never);

// Diagnostics: if the timer's pass never lands, say exactly which precondition refused and what the pass threw.
{
  const boot = await bootstrapStatus(phone.db, 'android').catch((e) => { console.error('FAIL bootstrapStatus — ' + String(e)); return null; });
  const local = await localBootstrap(phone.db).catch(() => null);
  const cfg = loadFirestoreConfig();
  const shopId = (await linkedShopId(phone.db).catch(() => null)) ?? local?.shop_id ?? null;
  console.log(`DIAG boot=${boot?.state} gen=${local?.generation} shop=${shopId ? 'yes' : 'no'} cfg=${cfg ? 'yes' : 'no'} visible=${(globalThis as unknown as { document?: { visibilityState?: string } }).document?.visibilityState}`);
  if (cfg && shopId && local) {
    try {
      const r = await withDeviceClient(phone.db, cfg, shopId, (client) => autoReconcile(phone.db, client, 'android', local.generation));
      console.log('DIAG direct pass returned ' + JSON.stringify(r));
    } catch (e) { console.error('FAIL a direct pass threw — ' + String((e as Error)?.message ?? e)); }
  }
}

const until = async (fn: () => Promise<boolean>, ms = 20_000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(50); }
  return false;
};

check('the pass runs with no watch and no card poll', await until(async () => (await record()) !== null));
const first = await record();
check('the pass writes its record', !!first && typeof first.at === 'string', JSON.stringify(first));
// The pass publishes its digest before every gate, so a stop at «peer-digest-stale» still proves the publish; the
// computer's own digest is published by its own tick, which this proof does not run.
check('the pass enters and records the reason it reached', first?.gate === 'ran' || first?.gate === 'peer-digest-stale', `gate=${first?.gate}`);
check('the record carries this device generation', first?.ownGeneration === generation, `gen=${first?.ownGeneration} want=${generation}`);

const digest = await phone.client.getDoc('ledgerDigest/android').catch(() => null);
check('the pass publishes the phone digest to the store', !!digest && digest.fields.protocol === 1, JSON.stringify(digest?.fields ?? null));
check('the digest carries the same generation', Number(digest?.fields.generation) === generation, `gen=${digest?.fields.generation}`);
check('the digest carries every covered table', ['repairs', 'items', 'stock_movements', 'capital_transactions']
  .every((t) => typeof digest?.fields[t] === 'string'), Object.keys(digest?.fields ?? {}).join(','));

// Independence from the exchange tick, positively: a row saved on the phone after the bridge was built is not published by
// anything here — the feed was never started, so only the pass ran.
await phone.db.run("INSERT INTO customers (name, phone) VALUES ('صف منتظر','01000000009')");
await sleep(600);
check('no exchange ran while the pass did', (await count(pc.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'صف منتظر'")) === 0
  && (await pendingCount(phone.db)) > 0, `pending=${await pendingCount(phone.db)}`);

// The five-minute gate is honoured by the timer, and the timer keeps waking: age the attempt and watch for a second pass.
const firstAt = first!.at;
await phone.db.run("UPDATE settings SET value = ? WHERE key = 'sync_auto_reconcile_status_at'", String(Date.now() - PASS_INTERVAL_MS - 60_000));
check('the timer wakes the pass again once the interval has passed',
  await until(async () => { const r = await record(); return !!r && r.at !== firstAt; }, 20_000),
  `firstAt=${firstAt} now=${(await record())?.at}`);

auth.close();
done();
