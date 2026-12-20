/**
 * Async twin of migrator.ts for the Android bridge (ADb instead of synchronous better-sqlite3).
 * Same rules: bootstrap table, checksum verification of applied migrations, one transaction per
 * migration (BEGIN IMMEDIATE), capability-gated optional migrations, foreign_key_check at the end.
 * Migration SQL texts are handed in by the caller (on Android they ship inside the app bundle and
 * are fetched as assets, not read from a filesystem).
 */
import { AppError } from '../errors';
import { APP_SCHEMA_MAX } from '../../../../shared/types/settings';

export { APP_SCHEMA_MAX };
import type { ADb } from './adb';

export interface AsyncMigrationFile {
  version: number;
  name: string;
  file: string;
  sql: string;                  // LF-normalised, exactly like the desktop loader produces
  checksum: string;             // sha256 hex of sql
  requires: string[];
}

export interface AsyncMigrateResult { applied: string[]; skipped: string[]; currentVersion: number }

const BOOTSTRAP = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  checksum   TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;`;

export async function sha256Hex(text: string): Promise<string> {
  const d = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Parses one NNN_name.sql text exactly like the desktop loader (requires header, checksum). */
export async function parseMigrationFile(file: string, rawSql: string): Promise<AsyncMigrationFile> {
  const m = /^(\d{3,})_([a-z0-9_]+)\.sql$/.exec(file);
  if (!m) throw new AppError('MIGRATION_FAILED', `Bad migration file name: ${file}`, 500);
  const sql = rawSql.replace(/\r\n/g, '\n');
  const requires = [...sql.matchAll(/^--\s*@requires:\s*(.+)$/gm)].flatMap((x) => x[1]!.trim().split(/[\s,]+/));
  return { version: Number(m[1]), name: m[2]!, file, sql, checksum: await sha256Hex(sql), requires };
}

const supports = (req: string, c: { fts5: boolean; fts5Trigram: boolean }): boolean =>
  req === 'fts5' ? c.fts5 : req === 'fts5-trigram' ? c.fts5Trigram : false;

export async function migrateAsync(opts: {
  db: ADb;
  files: AsyncMigrationFile[];
  capabilities: { fts5: boolean; fts5Trigram: boolean };
  /** Called once, only when there is something to apply to a NON-empty database (take a safety backup here). */
  beforeMigrate?: (pending: AsyncMigrationFile[]) => Promise<void>;
}): Promise<AsyncMigrateResult> {
  const { db, capabilities } = opts;
  await db.exec(BOOTSTRAP);

  const appliedRows = await db.all<{ version: number; name: string; checksum: string }>('SELECT version, name, checksum FROM schema_migrations ORDER BY version');
  const applied = new Map(appliedRows.map((r) => [r.version, r]));
  const known = new Map(opts.files.map((f) => [f.version, f]));

  const versions = opts.files.map((m) => m.version);
  if (new Set(versions).size !== versions.length) throw new AppError('MIGRATION_FAILED', 'Duplicate migration version numbers', 500);

  const tooNew = appliedRows.filter((r) => r.version > APP_SCHEMA_MAX);
  if (tooNew.length) throw new AppError('DB_TOO_NEW', `Database schema ${tooNew[tooNew.length - 1]!.version} is newer than this program (max ${APP_SCHEMA_MAX})`, 500);

  for (const row of appliedRows) {
    const f = known.get(row.version);
    if (!f) throw new AppError('DB_TOO_NEW', `Database has migration ${row.version}_${row.name} unknown to this app version`, 500);
    if (f.checksum !== row.checksum) {
      throw new AppError('MIGRATION_FAILED', `Migration ${f.file} was modified after being applied. Never edit applied migrations; add a new one.`, 500);
    }
  }

  const pending = opts.files.filter((f) => !applied.has(f.version));
  const runnable: AsyncMigrationFile[] = [];
  const skipped: string[] = [];
  for (const m of pending) {
    if (m.requires.every((r) => supports(r, capabilities))) runnable.push(m);
    else skipped.push(m.file);
  }

  const hasData = ((await db.get<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name <> 'schema_migrations'`))?.n ?? 0) > 0;
  if (runnable.length && hasData) await opts.beforeMigrate?.(runnable);

  const appliedNow: string[] = [];
  for (const m of runnable) {
    try {
      await db.exec('BEGIN IMMEDIATE');
      try {
        await db.exec(m.sql);
        await db.run('INSERT INTO schema_migrations (version, name, checksum) VALUES (?, ?, ?)', m.version, m.name, m.checksum);
        await db.exec('COMMIT');
      } catch (e) {
        await db.exec('ROLLBACK').catch(() => undefined);
        throw e;
      }
    } catch (e) {
      throw new AppError('MIGRATION_FAILED', `Migration ${m.file} failed: ${e instanceof Error ? e.message : String(e)}`, 500);
    }
    appliedNow.push(m.file);
  }

  const fk = await db.all('PRAGMA foreign_key_check');
  if (fk.length) throw new AppError('MIGRATION_FAILED', 'foreign_key_check reported violations after migration', 500, fk);

  const currentVersion = (await db.get<{ v: number }>('SELECT COALESCE(MAX(version),0) AS v FROM schema_migrations'))?.v ?? 0;
  if (currentVersion > APP_SCHEMA_MAX) throw new AppError('DB_TOO_NEW', `Database schema ${currentVersion} is newer than this program (max ${APP_SCHEMA_MAX})`, 500);
  await db.exec(`PRAGMA user_version = ${currentVersion}`);
  return { applied: appliedNow, skipped, currentVersion };
}
