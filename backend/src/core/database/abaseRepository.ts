/**
 * Async counterpart of BaseRepository for the Android port.
 * Identical SQL and semantics; methods await the ADb layer instead of better-sqlite3's sync driver.
 * No statement cache: the SQLCipher plugin prepares per call, and shop-scale queries do not need it.
 */
import type { ADb } from './adb';
import { assertInAsyncTransaction } from './adb';
import { nowIso } from '../utils/dates';

const camel = (s: string): string => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** snake_case row -> camelCase object. `bools` lists camelCase keys stored as 0/1 (NULL stays null). */
export function mapRow<T>(row: unknown, bools: readonly string[] = []): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
    const key = camel(k);
    out[key] = bools.includes(key) && v !== null ? v === 1 : v;
  }
  return out as T;
}
export const mapRows = <T>(rows: unknown[], bools: readonly string[] = []): T[] => rows.map((r) => mapRow<T>(r, bools));

/** SQLite cannot bind booleans/undefined. */
export const toSql = (v: unknown): unknown => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);

export abstract class ABaseRepository {
  constructor(protected readonly db: ADb) {}

  protected requireTx(operation: string): void { assertInAsyncTransaction(this.db, operation); }

  /**
   * Partial UPDATE restricted to a whitelist (camelCase key -> column). Table/column names come only
   * from code constants, values are always bound parameters.
   */
  protected async patchRow(
    table: string, id: number, patch: object, columns: Record<string, string>,
    opts: { touch?: boolean; live?: boolean } = { touch: true, live: true },
  ): Promise<boolean> {
    const p = patch as Record<string, unknown>;
    const sets: string[] = [];
    const params: Record<string, unknown> = { id };
    for (const [key, col] of Object.entries(columns)) {
      if (p[key] !== undefined) { sets.push(`${col} = @${key}`); params[key] = toSql(p[key]); }
    }
    if (!sets.length) return false;
    if (opts.touch !== false) { sets.push('updated_at = @now_'); params.now_ = nowIso(); }
    const where = `id = @id${opts.live !== false ? ' AND deleted_at IS NULL' : ''}`;
    const r = await this.db.run(`UPDATE ${table} SET ${sets.join(', ')} WHERE ${where}`, params);
    return r.changes > 0;
  }
}
