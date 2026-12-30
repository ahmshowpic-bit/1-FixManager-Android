/**
 * Android bridge runtime (@bridge/runtime). Runs the REAL backend container in-process inside the WebView:
 * mini-Express dispatch over the async services/repositories, backed by the Capacitor SQLCipher adapter.
 * No HTTP server, no localhost port — the UI calls handleApi() directly (see api/transport.bridge.ts).
 *
 * Platform pieces are injected (platform.ts in the Android bundle) so this file stays testable in Node:
 *   openDb        - Capacitor SQLCipher adapter returning an ADb with encryption already keyed
 *   migrate       - async migrations runner (mirrors core/database/migrator.ts)
 *   fts5Trigram   - result of the runtime FTS5 trigram probe on the device
 *   deviceId      - stable app-scoped device code (SSAID via @capacitor/device, hashed like desktop)
 *   licenseStore  - license text + last-seen marker persistence (settings table or Preferences)
 *   backupIO      - export/import of the backup file via the Android share sheet / file picker
 */
import { repairReminderSnapshot, type RepairReminderRow } from './repairReminders';
import { buildContainer, type Container } from '../../../backend/src/container';
import { MiniRouter, dispatch } from '../../../backend/src/bridge/miniexpress';
import { sessionTokenGuard } from '../../../backend/src/core/middleware/auth';
import { createErrorHandler, notFoundHandler } from '../../../backend/src/core/errors/errorHandler';
import { createLicenseRouter } from '../../../backend/src/modules/license/license.routes';
import { licenseGuardAsync } from '../../../backend/src/bridge/licenseGuardAsync';
import { bootstrapGuardAsync, resetBootstrapAfterRestore } from '../../../backend/src/bridge/bootstrapGuardAsync';
import { isStartupPath } from '../../../backend/src/bridge/startupPaths';
import { AsyncLicenseService, type AsyncLicenseStorage } from '../../../backend/src/core/license/licenseService.web';
import { LICENSE_PUBLIC_KEY } from '../../../backend/src/core/license/publicKey';
import { txFor, type ADb } from '../../../backend/src/core/database/adb';
import { MARKER_KEYS } from '../../../backend/src/core/license/license';
import { forgetDeviceToken } from '../../../backend/src/core/sync/deviceAuth';
import { AndroidBackupService } from './backupAndroid';
import { ensureIdRange, idBaseFromDevice } from '../../../backend/src/core/database/idRange';
import { PREFIX_ANDROID } from '../../../shared/deviceCode';
import { createAndroidBackupRouter } from './backupRouter';
import { createSyncRouter } from './syncRouter';
import { isFinancialMutation, isSyncWorthyMutation, nudgeInstantSync } from '../../../backend/src/core/sync/instantSync';
import { bootstrapApplyGate, recoverInterruptedApply } from '../../../backend/src/core/sync/protocol';
import { resetJournalWindow, rotateInstance } from '../../../backend/src/core/sync/instance';
import { sweepUnjournaled } from '../../../backend/src/core/sync/merge';
import { journalWindow } from '../../../backend/src/core/database/changeLog';
import { consumeSyncInstanceReset } from '../lib/syncInstanceReset';
import type { LicenseService } from '../../../backend/src/core/license/licenseService';

export interface BridgePlatform {
  openDb(): Promise<ADb>;
  syncRepairReminders?(repairs:RepairReminderRow[]):Promise<void>;
  invalidateReminders?():Promise<void>;
  migrate(db: ADb): Promise<void>;
  probeFts5Trigram(db: ADb): Promise<boolean>;
  deviceId(): Promise<string>;
  nowIso(): string;
  /** Absolute filesystem path of the app cache dir (no file:// prefix): scratch space for backup ATTACH. */
  cacheDirPath(): Promise<string>;
  /** Pre-migration safety copies on this device (Settings screen): list them, put one back. */
  safetyCopies?: { list(): Promise<Array<{ name: string; size: number; createdAt: string }>>; restore(name: string): Promise<{ bytes: number }> };
}

export interface BridgeReply { status: number; body: unknown; headers: Record<string, string> }
export interface BridgeDownloadReply { status: number; bytes: Uint8Array; body?: unknown; headers: Record<string, string> }

export class BridgeError extends Error {
  constructor(public readonly status: number, public readonly body: unknown) {
    super(typeof body === 'object' && body !== null && 'error' in body
      ? String((body as { error: { message?: unknown } }).error?.message ?? 'bridge error')
      : 'bridge error');
    this.name = 'BridgeError';
  }
}
let bootStage = 'START';
/**
 * A platform call that never answers must not become an endless splash. Every call the bridge makes into the shell is
 * given a deadline: if the plugin never settles, the startup fails with a name instead of spinning for ever, and the app
 * shows its recovery screen with a code to report (28 Dec 2026: a phone sat on the branded splash with nothing to send).
 */
function withDeadline<T>(label: string, promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not answer within ${ms} ms`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => { if (timer !== undefined) clearTimeout(timer); });
}
/**
 * How long each startup stage took, in the app's own log. The 1.0.153 build sat on «تعذّر التحقق من حالة قفل التطبيق»
 * on the owner's phone while a fresh install opened instantly, and nothing anywhere said WHICH stage was slow: the splash
 * turned into the lock-check screen after 25 seconds and the log had no timing at all. One line per stage answers it.
 */
const bootTimings: Array<{ stage: string; ms: number }> = [];
async function timed<T>(stage: string, run: () => Promise<T>): Promise<T> {
  bootStage = stage;
  const t0 = Date.now();
  try { return await run(); }
  finally {
    const ms = Date.now() - t0;
    bootTimings.push({ stage, ms });
    try { setBootStage({ stage, ms }); } catch { /* the screen must never break the boot */ }
    console.info(`[bridge] ${stage} took ${ms}ms`);
    try { recordSyncDiag({ gate: 'startup', outcome: ms > 5_000 ? 'slow' : 'ok', ms, detail: stage }); } catch { /* never into the boot */ }
  }
}

/** What stopped the app from opening its data, if anything did. The recovery screen is the only reader. */
import { setBootFailure, setBootStage } from './bootState';
import { createRequestQueue } from './requestQueue';
import { recordSyncDiag } from '../../../backend/src/core/sync/diagnostics';
let platform: BridgePlatform | null = null;
let initPromise: Promise<{ app: MiniRouter; container: Container }> | null = null;

/** Called once by the Android shell entry before the UI loads. */
export function configureBridge(p: BridgePlatform): void {
  platform = p;
}

async function init(): Promise<{ app: MiniRouter; container: Container }> {
  try {
    return await initOnce();
  } catch (e) {
    // kept, not swallowed: the app shows the recovery screen instead of an empty shell
    setBootFailure({ stage: bootStage, message: String((e as Error)?.message ?? e).slice(0, 200) });
    throw e;
  }
}

async function initOnce(): Promise<{ app: MiniRouter; container: Container }> {
  if (!platform) throw new Error('bridge not configured');
  // captured once: the closures below run inside promises, where a module-level `let` is not narrowed to non-null
  const plat = platform;
  const db = await timed('DB_OPEN', () => withDeadline('DB_OPEN', plat.openDb(), 30_000));
  await timed('MIGRATIONS', () => withDeadline('MIGRATIONS', plat.migrate(db), 120_000));
  // A restore replaced the database: its journal is a new one, so the old id (and any ack written for it) must not be
  // able to mark this journal's work as delivered.
  if (consumeSyncInstanceReset()) {
    await rotateInstance(db);
    // A restored database must never inherit another installation's verified pairing or device identity:
    // back to unpaired, and syncing again means pairing again with a code from the computer.
    await resetBootstrapAfterRestore(db);
  }
  // a run cut off by the app being closed leaves the journal window open; it is closed here, before any work is done.
  // Its heartbeat says how long it had been up, so a stuck flag is a recorded fact rather than a guess.
  const openWindow = await timed('JOURNAL_WINDOW', async () => journalWindow(db).catch(() => ({ applying: false, since: null as string | null })));
  await resetJournalWindow(db);
  if (openWindow.applying) console.warn('[bridge] the journal was left paused by an earlier run; cleared and swept', openWindow);
  const fts5Trigram = await timed('FTS_PROBE', () => withDeadline('FTS_PROBE', plat.probeFts5Trigram(db), 20_000));
  const container = buildContainer({ db, androidShopName: true, strictDrawer: true, codePrefix: PREFIX_ANDROID, capabilities: { fts5Trigram } });
  // Pin this device's row-id block so a merge with the computer can never allocate the same id twice. A device id
  // that cannot be read is already a licence-level failure; ids then stay as they are and the next start pins them.
  let idBase: number | undefined;
  try { idBase = await idBaseFromDevice(await platform.deviceId()); await ensureIdRange(db, idBase); } catch { idBase = undefined; }

  // The session token is in-process only: it never crosses a socket on Android, but the same
  // guard code runs so behavior matches the desktop (a random value per launch).
  const tokenBytes = new Uint8Array(24);
  globalThis.crypto.getRandomValues(tokenBytes);
  const token = Array.from(tokenBytes, (b) => b.toString(16).padStart(2, '0')).join('');

  bootStage = 'LICENSE';
  const licenseService = await buildLicenseService(platform, db);
  bootStage = 'CACHE';
  const app = new MiniRouter();
  const api = new MiniRouter();
  api.use(sessionTokenGuard(token) as never);
  api.use(licenseGuardAsync(licenseService as unknown as AsyncLicenseService) as never);
  // Read-only from pairing start until the first transfer verifies; standalone use is untouched.
  api.use(bootstrapGuardAsync(db) as never);
  // All-or-nothing visibility: while the complete first-transfer batch applies in its
  // transaction, shop reads on this same connection would see the half-applied shop
  // (customers in, drawer still zero, supplier total wrong). Hold them until the batch
  // commits or rolls back; sync status stays readable so the stage line keeps moving.
  api.use(((req: { method: string; path: string }, _res: unknown, next: (e?: unknown) => void) => {
    const gate = bootstrapApplyGate();
    // Startup reads (lock state, licence, sync status) must NEVER wait on the apply
    // gate: live v86 after an update mid-transfer, the lock-status read queued behind
    // the gate/chain and the app dead-ended on the lock-check screen with a dead retry.
    if (!gate || isStartupPath(req.method, req.path)) return next();
    void Promise.race([gate, new Promise((r) => setTimeout(r, 120_000))]).then(() => next(), next);
  }) as never);
  api.use('/license', createLicenseRouter(licenseService) as never);
  // Android backup endpoints shadow the container's file-based ones (mounted first; unmatched
  // /settings paths fall through to the container router unchanged).
  const backupService = new AndroidBackupService(db, await platform.cacheDirPath(), idBase);
  const settingsRouter = container.routers['/settings'] as unknown as MiniRouter;
  api.use('/settings', container.staffGuard as never);
  api.use('/settings', createAndroidBackupRouter(backupService, settingsRouter, platform.safetyCopies) as never);
  // The exchange with the computer: its own small router, so nothing in the container has to know about it.
  // The comparison reads the SAME five numbers the home screen shows, from the same service: a comparison that computed them
  // its own way would be a third opinion, and the whole point is to agree with the card.
  const compareMoney = async (month?: string) => {
    const d = await container.services.reports.dashboard(new Date(), month);
    return { profit: d.treasury.monthProfit, drawer: d.treasury.capital, stockValue: d.stock.inventoryValue, customerRemaining: d.repairs.outstanding, supplierDue: d.suppliers.outstanding };
  };
  const headlineSource = async () => {
    const d = await container.services.reports.dashboard(new Date());
    return { profit: d.treasury.profit, drawer: d.treasury.capital, stockValue: d.stock.inventoryValue, customerRemaining: d.repairs.outstanding, supplierDue: d.suppliers.outstanding };
  };
  api.use('/sync', createSyncRouter(db, 'android', { add: (id, a) => container.services.devices.addPayment(id, a) }, compareMoney,
    () => (licenseService as unknown as AsyncLicenseService).entitled('sync'), undefined, headlineSource) as never);
  for (const [prefix, router] of Object.entries(container.routers)) api.use(prefix, router as never);
  api.use(notFoundHandler as never);
  app.use('/api', api);
  app.use(createErrorHandler({ error: (o, m) => console.error('[bridge]', m, o) }) as never);

  // handleApi injects the token itself; stash it where the dispatcher path can reach it.
  bridgeDb = db;
  bridgeToken = token;
  // These two used to run BEFORE the router existed, so the whole API — including the lock-state read the first screen
  // waits for — was unavailable until they finished. On a 1.0.150 database upgraded on his phone that was long enough for
  // the 25s watchdog to give up and show «تعذّر التحقق من حالة قفل التطبيق» with a retry that could never win. Nothing on
  // screen depends on either of them: the sweep only journals rows that were recorded while the window was open, and the
  // exchange on open re-applies a staged batch anyway. They run after the app can answer, and their own time is logged.
  void (async () => {
    await timed('SWEEP_UNJOURNALED', async () => { await sweepUnjournaled(db).catch(() => ({ journaled: 0, scanned: 0 })); });
    await timed('RECOVER_INTERRUPTED_APPLY', async () => { await recoverInterruptedApply(db); });
  })().catch((e) => console.warn('[bridge] background startup work failed', String((e as Error)?.message ?? e)));
  return { app, container };
}

let bridgeToken = '';
let bridgeDb:ADb|null=null;
async function syncRepairState():Promise<void>{if(platform?.syncRepairReminders&&bridgeDb){try{await platform.syncRepairReminders(await repairReminderSnapshot(bridgeDb));}catch{await platform.invalidateReminders?.().catch(()=>{});}}}
/**
 * The same reminder sync, off the request's critical path. One run pending is enough: it reads the
 * table when it runs, so a second change before it starts is already included.
 */
let repairStatePending = false;
function scheduleRepairState(): void {
  if (repairStatePending) return;
  repairStatePending = true;
  setTimeout(() => { repairStatePending = false; void syncRepairState(); }, 0);
}
/** Rejects a read that overruns, naming the route, so the screen can say what failed instead of spinning. */
function withReadDeadline<T>(p: Promise<T>, label: string): Promise<T> {
  let handle: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    handle = setTimeout(() => reject(new BridgeError(504, { success: false, error: { code: 'BRIDGE_TIMEOUT', message: `تعذّر تحميل هذه الشاشة في الوقت المناسب (${label}). أغلق التطبيق ثم افتحه مرة أخرى.` } })), READ_DEADLINE_MS);
  });
  return Promise.race([p, deadline]).finally(() => clearTimeout(handle));
}

async function ready(): Promise<{ app: MiniRouter }> {
  if (!initPromise) initPromise = init();
  try {
    const { app } = await initPromise;
    return { app };
  } catch (e) {
    // A failed boot (e.g. native SQLCipher plugin unavailable) must not poison every later
    // request: reset so the next one retries, and surface the REAL reason, not a network error.
    initPromise = null;
    console.error('[bridge] init failed', e);
    const substage = e && typeof e === 'object' && 'bootCode' in e && typeof e.bootCode === 'string' && /^[A-Z_]+$/.test(e.bootCode) ? `/${e.bootCode}` : ''; 
    throw new BridgeError(503, { success: false, error: { code: 'BRIDGE_UNAVAILABLE', message: `تعذّر بدء التطبيق (${bootStage}${substage}). بياناتك لم تُمسح. احتفظ بصورة الرسالة وتواصل معنا، ولا تمسح بيانات التطبيق.` } });
  }
}

// One request at a time: everything runs on a single SQLite connection (like the desktop), so
// concurrent dispatches would interleave statements inside open transactions. The UI never waits
// on more than a queued request — and no request may hold the queue for ever: a slot that overruns
// is let go and named in the diagnostic log he can open from «تشخيص المزامنة» (lib/requestQueue).
const REQUEST_SLOT_MS = 5_000;
/** A read that has not answered by now is reported as a failure instead of leaving the screen spinning. */
const READ_DEADLINE_MS = 15_000;
const requestQueue = createRequestQueue({
  slotMs: REQUEST_SLOT_MS,
  onOverrun: (label, ms, settled, previousLabel) => recordSyncDiag({
    gate: `request ${label}`,
    outcome: settled ? 'ok' : 'slow',
    ms,
    ...(!settled ? { error: `still running after ${ms} ms${previousLabel ? `; waited behind ${previousLabel}` : '; no earlier request'}; the queue moved on` } : {}),
  }),
});

export async function handleApi(method: string, path: string, body: unknown, headers: Record<string, string>): Promise<BridgeReply> {
  const { app } = await ready();
  if (path.includes('/export') || path.includes('/print')) return { status: 403, headers: {}, body: { success: false, error: { code: 'PERSONAL_EDITION', message: 'التصدير والطباعة غير متاحين في نسخة الهاتف.' } } };
  if (/^\/settings\/(staff(?:\/|$)|auth\/guest$)/.test(path) || (path === '/settings/auth/login' && (body as { who?: unknown })?.who !== 'manager')) return { status: 403, headers: {}, body: { success: false, error: { code: 'PERSONAL_EDITION', message: 'نسخة الهاتف شخصية؛ دخول الفنيين غير متاح.' } } };
  // Sync status and the startup reads must stay readable while a shop read waits on
  // the apply gate / behind a long exchange in the serialized chain, otherwise the
  // stage line freezes and the lock check dead-ends exactly when it matters.
  if (isStartupPath(method, path)) {
    return dispatch(app, method, `/api${path}`, body, { ...headers, authorization: `Bearer ${bridgeToken}`, 'content-type': 'application/json' });
  }
  const work = requestQueue(`${method} ${path.split('?')[0]}`, async () => {
    const changesRepairs=method!=='GET'&&(/^\/repairs(?:\/|$)/.test(path)||/\/backups\/.*\/restore/.test(path));
    if(changesRepairs)await platform?.invalidateReminders?.().catch(()=>{});
    try{const reply = await dispatch(app, method, `/api${path}`, body, { ...headers, authorization: `Bearer ${bridgeToken}`, 'content-type': 'application/json' });
      // A committed local change leaves for the computer at once (~200ms debounce),
      // not on the next 5-second tick.
      if (reply.status < 400 && isSyncWorthyMutation(method, path)) nudgeInstantSync(isFinancialMutation(method, path));
      return reply;}
    // The reminder sync is write-side work and grows with his data: it runs after the answer, never before it.
    finally{if(changesRepairs||method==='GET')scheduleRepairState();}
  });
  // A read is idempotent, so a read that has not answered in time is reported rather than left pending:
  // the screen shows «تعذّر تحميل العملية» and he can act, instead of a sheet that spins for ever.
  if (method !== 'GET') return work;
  return withReadDeadline(work, `${method} ${path.split('?')[0]}`);
}

/** Backup export: dispatcher writes the file bytes out through the platform layer (share sheet). */
export async function handleApiDownload(path: string, headers: Record<string, string>): Promise<BridgeDownloadReply> {
  const r = await handleApi('GET', path, undefined, headers);
  if (r.status >= 400) return { status: r.status, bytes: new Uint8Array(), body: r.body, headers: r.headers };
  // The settings module's file endpoint streams from disk on desktop; on Android the backup adapter
  // answers with { fileBase64 } through the platform layer instead (wired in the backup adapter step).
  const b64 = (r.body as { fileBase64?: string } | undefined)?.fileBase64;
  if (!b64) return { status: 501, bytes: new Uint8Array(), body: { success: false, error: { code: 'NOT_IMPLEMENTED', message: 'تنزيل النسخة الاحتياطية غير جاهز بعد على أندرويد' } }, headers: r.headers };
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { status: 200, bytes, headers: r.headers };
}

/** Backup import: raw file bytes into the dispatcher (restore flow, wired in the backup adapter step). */
export async function handleApiUpload(path: string, bytes: Uint8Array, headers: Record<string, string>): Promise<BridgeReply> {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return handleApi('POST', path, { fileBase64: btoa(bin) }, headers);
}

/** License state lives in the (encrypted) settings table: survives restarts, rides along with backups.
 *  The last-use marker is sealed in three slots (legacy plain value + two checksummed JSON slots);
 *  all three are written in one transaction so an interrupted write cannot split them. */
const LICENSE_KEY = 'license_text';

function licenseStorage(db: ADb): AsyncLicenseStorage {
  const get = async (key: string): Promise<string | null> =>
    ((await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key))?.value) ?? null;
  const put = async (key: string, value: string): Promise<void> => {
    await db.run(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
                  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      key, value, new Date().toISOString());
  };
  return {
    readLicense: () => get(LICENSE_KEY),
    writeLicense: (text) => put(LICENSE_KEY, text),
    readMarkers: async () => ({
      legacy: await get(MARKER_KEYS.legacy),
      a: await get(MARKER_KEYS.a),
      b: await get(MARKER_KEYS.b),
    }),
    // Fail-closed wipe on tamper: licence + sync session identity only. Shop data, the sealed
    // markers (evidence), the app PIN and backup settings are deliberately left untouched, so
    // the owner keeps view-only access and can take a backup, then re-activate and re-pair.
    wipeLicenceAndSession: async () => {
      await txFor(db).run(async () => {
        await db.run(`DELETE FROM settings WHERE key IN (
          'license_text', 'sync_shop_id', 'sync_device_uid', 'sync_device_refresh',
          'sync_pairing_code', 'sync_pairing_expires', 'sync_pairing_attempts',
          'sync_bootstrap_chunks_total', 'sync_recovery_once')`);
        await db.run(`UPDATE sync_bootstrap
                      SET state = 'unpaired', generation = 0, shop_id = NULL, device_uid = NULL,
                          peer_uid = NULL, peer_instance = NULL, cutoff_seq = NULL,
                          manifest_digest = NULL, detail = 'tamper-lock',
                          at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                      WHERE id = 1`).catch(() => undefined);
      });
      forgetDeviceToken();
    },
    writeMarkers: async (values) => {
      await txFor(db).run(async () => {
        await put(MARKER_KEYS.legacy, values.legacy);
        await put(MARKER_KEYS.a, values.a);
        await put(MARKER_KEYS.b, values.b);
      });
    },
  };
}

/** The license router expects the synchronous desktop service TYPE, but its handlers await every call,
 *  so the async WebCrypto service drops in at runtime (the cast documents the intentional substitution). */
async function buildLicenseService(p: BridgePlatform, db: ADb): Promise<LicenseService> {
  const deviceId = await withDeadline('DEVICE_ID', p.deviceId(), 20_000);
  const svc = await AsyncLicenseService.open({ deviceId, storage: licenseStorage(db), pub: LICENSE_PUBLIC_KEY });
  return svc as unknown as LicenseService;
}
