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

export function initAndroidBridge(): void {
  const platform: BridgePlatform = {
    syncRepairReminders: (repairs) => PhoneFeatures.syncRepairReminders({repairs}),
    invalidateReminders: () => PhoneFeatures.invalidateReminders(),
    openDb: () => (dbPromise ??= CapacitorADb.open().catch((error) => { dbPromise = null; throw error; })),
    migrate: async (db: ADb) => {
      const files = await loadMigrations();
      const fts5Trigram = await CapacitorADb.probeFts5Trigram(db);
      await migrateAsync({ db, files, capabilities: { fts5: true, fts5Trigram } });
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
  configureBridge(platform);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void handleApi('GET','/settings',undefined,{}).catch(()=>{});});
}
