// Run: npx tsx tests-android/bootstrap-guard-proof.ts (from the repo root)
//
// The read-only phone: from pairing start until the snapshot verifies, shop mutations are refused
// (BOOTSTRAP_PENDING) while reads, pairing, sign-in, the app lock and taking a backup still work.
// Standalone (unpaired) and verified phones are untouched. Also: restore never inherits a verified
// state or a device identity, ledger dedupe reports and never deletes (distinct uids are distinct
// movements), and the daily Drive backup decision is default-on once Drive is linked.
import { makeWorld, checker, count } from './protocol-harness';
import { MiniRouter, dispatch } from '../backend/src/bridge/miniexpress';
import { bootstrapGuardAsync, resetBootstrapAfterRestore } from '../backend/src/bridge/bootstrapGuardAsync';
import { dedupeLedger, duplicateLedgerGroups } from '../backend/src/core/sync/compare';
import { shouldRunDailyDriveBackup } from '../frontend/src/lib/driveNudge';
import { createErrorHandler } from '../backend/src/core/errors/errorHandler';

const { check, done } = checker();
const { phone } = await makeWorld();
const db = phone.db;

const app = new MiniRouter();
app.use(bootstrapGuardAsync(db) as never);
const ok = (_req: unknown, res: { json: (b: unknown) => void }) => res.json({ success: true });
for (const [m, path] of [
  ['get', '/customers'], ['post', '/customers'], ['put', '/settings'], ['post', '/sync/run'],
  ['post', '/sync/watch'], ['post', '/sync/pairing/submit'], ['post', '/sync/review/seen'],
  ['post', '/sync/conflicts/resolve'], ['post', '/sync/notices/resolve'], ['post', '/sync/dropped/restore'],
  ['post', '/sync/dropped/dismiss'], ['post', '/sync/duplicates/ledger'],
  ['post', '/license/activate'], ['post', '/settings/auth/login'], ['post', '/settings/auth/logout'],
  ['post', '/settings/pin/verify'], ['post', '/settings/pin/recover'], ['put', '/settings/pin'],
  ['post', '/settings/pin/disable'], ['post', '/settings/backups'],
  ['post', '/settings/backups/x.msbak/verify'], ['post', '/settings/backups/x.msbak/same'],
  ['post', '/settings/backups/x.msbak/restore'], ['post', '/settings/backups/import'],
  ['delete', '/settings/backups/x.msbak'], ['post', '/settings/safety-copies/restore'],
] as const) (app as unknown as Record<string, (p: string, h: unknown) => void>)[m]!(path, ok);

app.use(createErrorHandler({ error: () => undefined }) as never);
const call = async (method: string, path: string) => dispatch(app, method, path, {}, {});
const setState = async (state: string) =>
  db.run('UPDATE sync_bootstrap SET state = ? WHERE id = 1', state);

// standalone before pairing: everything works, exactly as before protocol 2
await setState('unpaired');
check('unpaired phone can still work standalone', (await call('POST', '/customers')).status === 200);

for (const state of ['pairing', 'bootstrapping', 'verifying', 'verify-failed', 'fenced']) {
  await setState(state);
  const blocked = await call('POST', '/customers');
  check(`${state}: shop mutation refused with BOOTSTRAP_PENDING`, blocked.status === 403
    && (blocked.body as { error?: { code?: string } })?.error?.code === 'BOOTSTRAP_PENDING', String(blocked.status));
}
await setState('bootstrapping');
check('pending: reads pass', (await call('GET', '/customers')).status === 200);
check('pending: PUT /settings refused', (await call('PUT', '/settings')).status === 403);
for (const [m, path] of [
  ['POST', '/sync/run'], ['POST', '/sync/watch'], ['POST', '/sync/pairing/submit'], ['POST', '/sync/review/seen'],
  ['POST', '/license/activate'], ['POST', '/settings/auth/login'], ['POST', '/settings/auth/logout'],
  ['POST', '/settings/pin/verify'], ['POST', '/settings/pin/recover'], ['PUT', '/settings/pin'],
  ['POST', '/settings/pin/disable'], ['POST', '/settings/backups'],
  ['POST', '/settings/backups/x.msbak/verify'], ['POST', '/settings/backups/x.msbak/same'],
] as const) check(`pending: ${m} ${path} allowed`, (await call(m, path)).status === 200);
for (const [m, path] of [
  ['POST', '/sync/conflicts/resolve'], ['POST', '/sync/notices/resolve'], ['POST', '/sync/dropped/restore'],
  ['POST', '/sync/dropped/dismiss'], ['POST', '/sync/duplicates/ledger'],
  ['POST', '/settings/backups/x.msbak/restore'], ['POST', '/settings/backups/import'],
  ['DELETE', '/settings/backups/x.msbak'], ['POST', '/settings/safety-copies/restore'],
] as const) check(`pending: ${m} ${path} refused`, (await call(m, path)).status === 403);

await setState('verified');
check('verified: lock lifted by itself', (await call('POST', '/customers')).status === 200
  && (await call('PUT', '/settings')).status === 200);

// restore never inherits verified state or the device identity inside the backup
await db.run("INSERT INTO settings (key, value) VALUES ('sync_shop_id','shop-uid-1'),('sync_device_uid','old-uid'),('sync_device_refresh','old-refresh') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
await resetBootstrapAfterRestore(db);
const after = await db.get<{ state: string; device_uid: string | null }>('SELECT state, device_uid FROM sync_bootstrap WHERE id = 1');
check('restore resets to unpaired with no device identity', after?.state === 'unpaired' && after?.device_uid === null);
check('restore forgets shop/device settings',
  (await count(db, "SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'sync_%'")) === 0);

// ledger dedupe: report only, and identical movements with distinct uids are never grouped or deleted
await db.run(`INSERT INTO profit_transactions (amount, kind, ref_type, ref_id, created_at)
              VALUES (5000,'repair_collection','repair',1,'2026-12-14T10:00:00.000Z'),
                     (5000,'repair_collection','repair',1,'2026-12-14T10:00:00.000Z'),
                     (5000,'repair_collection','repair',1,'2026-12-14T10:00:00.000Z')`);
const ids = (await db.all<{ id: number }>('SELECT id FROM profit_transactions ORDER BY id')).map((r) => r.id);
await db.run("UPDATE sync_uid SET uid = 'uid-a' WHERE tbl = 'profit_transactions' AND local_id = ?", ids[0]);
await db.run("UPDATE sync_uid SET uid = 'uid-b' WHERE tbl = 'profit_transactions' AND local_id = ?", ids[1]);
const groups = await duplicateLedgerGroups(db);
check('distinct-uid identical movements are not grouped', groups.length === 0, JSON.stringify(groups));
const report = await dedupeLedger(db, true);
check('dedupe with remove=true deletes nothing', report.rowsBefore === report.rowsAfter
  && (await count(db, 'SELECT COUNT(*) AS n FROM profit_transactions')) === 3);

// daily Drive backup: default-on once linked, waits only for its day / verification
check('daily Drive backup runs when linked and due',
  shouldRunDailyDriveBackup({ connected: true, due: true, bootstrapPending: false }) === true);
check('daily Drive backup waits while bootstrap is pending',
  shouldRunDailyDriveBackup({ connected: true, due: true, bootstrapPending: true }) === false);
check('daily Drive backup does not run unlinked or not due',
  !shouldRunDailyDriveBackup({ connected: false, due: true, bootstrapPending: false })
  && !shouldRunDailyDriveBackup({ connected: true, due: false, bootstrapPending: false }));

done();
