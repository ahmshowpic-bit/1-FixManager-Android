/**
 * Android platform wiring for the bridge runtime: real implementations over Capacitor plugins.
 * The database is SQLCipher-encrypted (secret in the plugin's native store), migrations are read
 * from the bundled assets, the device code comes from the app-scoped Android ID (SSAID).
 */
import { PhoneFeatures } from '../lib/phoneFeatures';
import { Device } from '@capacitor/device';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { migrateAsync, parseMigrationFile, type AsyncMigrationFile } from '../../../backend/src/core/database/migrator.async';
import { makeDeviceIdAsync } from '../../../backend/src/core/license/licenseWeb';
import type { ADb } from '../../../backend/src/core/database/adb';
import { CapacitorADb } from './capacitorDb';
import { registerPlugin } from '@capacitor/core';
import { swapInSafetyCopy } from './safetyRestore';
import { markSyncInstanceReset } from '@/lib/syncInstanceReset';
import { inspectLiveDatabase, inspectSafetyCopy, safetyCopiesToPrune, takeSafetyCopy } from '../../../backend/src/core/database/safetyCopy';
import { configureBridge, handleApi, type BridgePlatform } from './runtime';

/** Loads the bundled migration files (public/migrations/, synced from backend/src/migrations at build time). */
async function loadMigrations(): Promise<AsyncMigrationFile[]> {
  const manifest = await (await fetch('migrations/manifest.json')).json() as { files: string[] };
  const out: AsyncMigrationFile[] = [];
  for (const file of manifest.files) {
    const sql = await (await fetch(`migrations/${file}`)).text();
    out.push(await parseMigrationFile(file, sql));
  }
  return out.sort((a, b) => a.version - b.version);
}

let dbPromise: Promise<CapacitorADb> | null = null;
const openDb = (): Promise<CapacitorADb> => (dbPromise ??= CapacitorADb.open().catch((e) => { dbPromise = null; throw e; }));

const SAFETY_DIR = 'premigration';
const DB_RECOVERY = registerPlugin<{
  replace(d: { dbPath: string; copyPath: string }): Promise<{ restored: boolean; bytes?: number }>;
  rollback(d: { dbPath: string }): Promise<{ rolledBack: boolean; bytes?: number }>;
}>('DatabaseRecovery');

/** Absolute path of the app's files directory (where the pre-migration copies live). */
async function dataDirPath(): Promise<string> {
  const { uri } = await Filesystem.getUri({ path: '', directory: Directory.Data });
  return decodeURIComponent(uri.replace(/^file:\/\//, ''));
}

/**
 * One encrypted copy of the live database before ANY schema migration runs on an install that already holds data,
 * kept on the device itself (newest SAFETY_COPY_KEEP). Same key as the database, so it needs no password, and it is
 * restored by swapping the file back (backend/src/core/database/safetyCopy.ts).
 *
 * The old copies are trimmed BEFORE the new copy is written, not after: a VACUUM INTO that is interrupted by the app
 * dying leaves its half-written file behind and never reaches any later line, which is how sixteen copies piled up on
 * a device that is meant to keep three.
 */
async function safetyCopyBeforeMigration(db: ADb, pending: AsyncMigrationFile[]): Promise<void> {
  const current = (await db.get<{ v: number }>('SELECT COALESCE(MAX(version),0) AS v FROM schema_migrations'))?.v ?? 0;
  const to = Math.max(...pending.map((m) => m.version));
  await Filesystem.mkdir({ path: SAFETY_DIR, directory: Directory.Data, recursive: true }).catch(() => undefined);
  const before = (await Filesystem.readdir({ path: SAFETY_DIR, directory: Directory.Data }).catch(() => ({ files: [] as { name: string }[] }))).files.map((f) => f.name);
  for (const name of safetyCopiesToPrune(before)) await Filesystem.deleteFile({ path: `${SAFETY_DIR}/${name}`, directory: Directory.Data }).catch(() => undefined);
  await takeSafetyCopy(db, { dir: `${await dataDirPath()}/${SAFETY_DIR}`, from: current, to });
}

export interface SafetyCopyInfo { name: string; size: number; createdAt: string }

/** What the door shows: the copies that proved themselves, how many were thrown away, and whether we could check. */
export interface SafetyDoorState { copies: SafetyCopyInfo[]; hidden: number; checked: boolean }

/** A check that never gets to hold the screen: the door must open even when a 1.4 GB leftover will not answer. */
const CHECK_BUDGET_MS = 8000;
const withBudget = <T>(work: Promise<T>, fallback: T): Promise<T> =>
  Promise.race([work.catch(() => fallback), new Promise<T>((resolve) => setTimeout(() => resolve(fallback), CHECK_BUDGET_MS))]);

/** Absolute path of one copy inside the app's files directory. */
const safetyCopyPath = async (name: string): Promise<string> => `${await dataDirPath()}/${SAFETY_DIR}/${name}`;

/** Every file that looks like a safety copy, newest first, with what the filesystem says about it. */
async function safetyCopyFiles(): Promise<SafetyCopyInfo[]> {
  const r = await Filesystem.readdir({ path: SAFETY_DIR, directory: Directory.Data }).catch(() => ({ files: [] as { name: string }[] }));
  const out: SafetyCopyInfo[] = [];
  for (const f of r.files) {
    if (!f.name.startsWith('pre-migration-') || !f.name.endsWith('.db')) continue;
    try {
      const st = await Filesystem.stat({ path: `${SAFETY_DIR}/${f.name}`, directory: Directory.Data });
      out.push({ name: f.name, size: st.size, createdAt: new Date(st.mtime).toISOString() });
    } catch { /* vanished between readdir and stat */ }
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

/**
 * The pre-migration safety copies on this device, newest first — only the ones that proved themselves.
 *
 * A copy is offered only after SQLite opened it with this device's key, said `ok` to PRAGMA quick_check, and showed
 * user tables. Anything else is removed: a half-written VACUUM INTO can never be restored from, and leaving it on the
 * device only makes the list longer. A copy that could not be checked in time is left alone and not offered.
 */
export async function listSafetyCopies(): Promise<SafetyCopyInfo[]> {
  return (await safetyDoorState()).copies;
}

export async function safetyDoorState(): Promise<SafetyDoorState> {
  const files = await safetyCopyFiles();
  if (files.length === 0) return { copies: [], hidden: 0, checked: true };
  let db: ADb;
  try { db = await withBudget(openDb(), null as unknown as ADb); } catch { db = null as unknown as ADb; }
  // no connection means no verdict about any copy: show nothing, delete nothing, and say so.
  if (!db) return { copies: [], hidden: 0, checked: false };
  const good: SafetyCopyInfo[] = [];
  const bad: string[] = [];
  for (const f of files) {
    const path = await safetyCopyPath(f.name);
    const v = await withBudget(inspectSafetyCopy(db, path), { ok: false, tables: 0, reason: 'unknown' as const, detail: 'timed out' });
    if (v.ok) good.push(f); else if (v.reason === 'bad') bad.push(f.name);
  }
  for (const name of bad) await Filesystem.deleteFile({ path: `${SAFETY_DIR}/${name}`, directory: Directory.Data }).catch(() => undefined);
  // the copies that are left are trimmed to the number the app keeps; nothing that just proved itself goes first.
  const prune = safetyCopiesToPrune(good.map((g) => g.name));
  for (const name of prune) await Filesystem.deleteFile({ path: `${SAFETY_DIR}/${name}`, directory: Directory.Data }).catch(() => undefined);
  return { copies: good.filter((g) => !prune.includes(g.name)), hidden: bad.length, checked: true };
}

/** Absolute path of the live database file (PRAGMA database_list on the open connection). */
async function liveDatabasePath(): Promise<string> {
  const db = await openDb();
  const rows = await db.all<{ name: string; file: string }>('PRAGMA database_list');
  return rows.find((r) => r.name === 'main')?.file ?? '';
}

/**
 * Puts a pre-migration safety copy back as the live database: prove the copy, close the connection, let the native
 * side swap the file (it carries this device's own key, so nothing is re-keyed), prove what came back, and put the
 * previous file back if the restored one does not answer. The caller reloads the app afterwards.
 */
export async function restoreSafetyCopy(name: string): Promise<{ bytes: number }> {
  if (!/^pre-migration-v\d+-to-v\d+-[0-9T-]+\.db$/.test(name)) throw new Error('BAD_NAME');
  const rel = `${SAFETY_DIR}/${name}`;
  const abs = await safetyCopyPath(name);
  let livePath = '';
  const out = await swapInSafetyCopy({
    liveDbPath: async () => { livePath = await liveDatabasePath(); return livePath; },
    copyExists: async () => (await Filesystem.stat({ path: rel, directory: Directory.Data }).catch(() => null)) !== null,
    verifyCopy: async (copyPath) => inspectSafetyCopy(await openDb(), copyPath),
    closeDatabase: async () => { const db = await openDb(); await db.close(); dbPromise = null; },
    replace: (a) => DB_RECOVERY.replace(a),
    reopenDatabase: async () => { await openDb(); },
    verifyLive: async () => inspectLiveDatabase(await openDb()),
    rollback: async () => {
      const db = await openDb(); await db.close(); dbPromise = null;
      await DB_RECOVERY.rollback({ dbPath: livePath });
    },
  }, abs);
  // the journal was replaced with the copy: the next start gives it a new id
  markSyncInstanceReset();
  return out;
}

export function initAndroidBridge(): void {
  const platform: BridgePlatform = {
    syncRepairReminders: (repairs) => PhoneFeatures.syncRepairReminders({repairs}),
    invalidateReminders: () => PhoneFeatures.invalidateReminders(),
    openDb,
    migrate: async (db: ADb) => {
      const files = await loadMigrations();
      const fts5Trigram = await CapacitorADb.probeFts5Trigram(db);
      await migrateAsync({ db, files, capabilities: { fts5: true, fts5Trigram }, beforeMigrate: (pending) => safetyCopyBeforeMigration(db, pending) });
    },
    probeFts5Trigram: (db: ADb) => CapacitorADb.probeFts5Trigram(db),
    deviceId: async () => {
      const { identifier } = await Device.getId();
      // SSAID is app-signing-key scoped: debug builds show a different device code than the final
      // signed release. Activation must happen against the FINAL signing setup (see BUILD-ANDROID.md).
      if (typeof identifier !== 'string' || !identifier.trim()) throw new Error('DEVICE_ID_UNAVAILABLE');
      return makeDeviceIdAsync(identifier);
    },
    nowIso: () => new Date().toISOString(),
    cacheDirPath: async () => {
      const { uri } = await Filesystem.getUri({ path: '', directory: Directory.Cache });
      return decodeURIComponent(uri.replace(/^file:\/\//, ''));
    },
  };
  platform.safetyCopies = { list: listSafetyCopies, restore: restoreSafetyCopy };
  // The blocked screen is rendered by code the frontend's typecheck owns, and this module is deliberately outside it (it
  // pulls the native database stack). So the door is handed over on the window instead of through an import: the screen
  // can offer it without dragging the whole bridge into the UI's program.
  (window as unknown as { shopSafetyDoor?: unknown }).shopSafetyDoor = {
    state: safetyDoorState,
    restore: restoreSafetyCopy,
  };
  configureBridge(platform);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void handleApi('GET','/settings',undefined,{}).catch(()=>{});});
}
