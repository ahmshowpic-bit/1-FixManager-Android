/**
 * Capacitor SQLCipher adapter: implements the backend's ADb over @capacitor-community/sqlite with
 * encryption ON (the database file is encrypted at rest, like the desktop's SQLCipher database).
 * The encryption secret is generated once on first launch and handed to the plugin's own native
 * secret store (EncryptedSharedPreferences on Android) — it is never written to the WebView bundle,
 * localStorage, or any chat/log.
 */
import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from '@capacitor-community/sqlite';
import { normalizeParams, type ADb, type RunResult } from '../../../backend/src/core/database/adb';

import { splitSqlStatements } from './sqlStatements';

const DB_NAME = 'fixmanager';

export class CapacitorADb implements ADb {
  txDepth = 0;
  private constructor(private readonly conn: SQLiteDBConnection) {}

  static async open(): Promise<CapacitorADb> {
    let stage = 'SECRET_CHECK';
    try {
      const sqlite = new SQLiteConnection(CapacitorSQLite);
      if (!(await sqlite.isSecretStored()).result) {
        const bytes = new Uint8Array(32);
        globalThis.crypto.getRandomValues(bytes);
        const secret = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
        stage = 'SECRET_SAVE';
        await sqlite.setEncryptionSecret(secret);
      }
      stage = 'CONNECTION_CHECK';
      await sqlite.checkConnectionsConsistency();
      stage = 'CONNECTION_CREATE';
      let conn: SQLiteDBConnection;
      try {
        conn = await sqlite.retrieveConnection(DB_NAME, false);
      } catch {
        conn = await sqlite.createConnection(DB_NAME, true, 'secret', 1, false);
      }
      stage = 'ENCRYPTED_OPEN';
      await conn.open();
      return new CapacitorADb(conn);
    } catch (cause) {
      const error = new Error('Native database initialization failed');
      Object.assign(error, { bootCode: stage, cause });
      throw error;
    }
  }

  /** Closes the native connection (the safety-copy swap needs the file free). The caller resets the open promise. */
  async close(): Promise<void> { await this.conn.close(); }

  async exec(sql: string): Promise<void> {
    // transaction: false — the AsyncTxManager owns transaction boundaries (BEGIN IMMEDIATE / SAVEPOINT)
    for (const statement of splitSqlStatements(sql)) {
      // Connection/transaction controls need native execSQL, not executeUpdateDelete.
      // Each is already split to one statement, avoiding the plugin's batch parser edge cases.
      if (/^\s*(ATTACH|DETACH|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(statement)) {
        await this.conn.execute(statement, false);
      } else {
        await this.conn.run(statement, [], false);
      }
    }
  }

  async run(sql: string, ...args: unknown[]): Promise<RunResult> {
    const n = normalizeParams(sql, args);
    const r = await this.conn.run(n.sql, n.values as never[], false);
    return { changes: r.changes?.changes ?? 0, lastId: r.changes?.lastId ?? 0 };
  }

  async get<T = unknown>(sql: string, ...args: unknown[]): Promise<T | undefined> {
    const n = normalizeParams(sql, args);
    const r = await this.conn.query(n.sql, n.values as never[]);
    return (r.values?.[0] as T | undefined) ?? undefined;
  }

  async all<T = unknown>(sql: string, ...args: unknown[]): Promise<T[]> {
    const n = normalizeParams(sql, args);
    const r = await this.conn.query(n.sql, n.values as never[]);
    return (r.values ?? []) as T[];
  }

  async pragma(s: string): Promise<void> {
    // Checkpoint/journal PRAGMAs return rows and must use the native query route.
    await this.conn.query(`PRAGMA ${s}`);
  }

  /** Read-only diagnostic, never returns any database path or row content. */
  async backupDiagnosticState(): Promise<{ transaction: boolean | null; exportAttached: boolean | null }> {
    const { collectDiagnosticState } = await import('./lifecycleDiagnostics');
    return collectDiagnosticState(
      async () => (await this.conn.isTransactionActive()).result === true,
      async () => (await this.all<{name: unknown}>('PRAGMA database_list')).map(row => ({name: row.name})),
    );
  }

  /** Runtime capability probe: does this device's SQLite build have FTS5 with the trigram tokenizer? */
  static async probeFts5Trigram(db: ADb): Promise<boolean> {
    try {
      await db.exec(`CREATE VIRTUAL TABLE temp._fts_probe USING fts5(x, tokenize='trigram'); DROP TABLE _fts_probe;`);
      return true;
    } catch {
      return false;
    }
  }
}
