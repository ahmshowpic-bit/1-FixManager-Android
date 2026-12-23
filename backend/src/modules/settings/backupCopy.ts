/**
 * Platform-free SQL plan for Android backup snapshot/restore: ATTACH a SQLCipher database with a
 * different key and copy user tables across with plain SQL. No sqlcipher_export (absent from some
 * SQLCipher builds), no fs, no Capacitor imports — so the Node test harness runs this exact code.
 *
 * Semantics:
 * - FTS5 virtual tables are external-content indexes: on EXPORT their rows are copied WITH rowid
 *   (the rowid links to the parent table's id); on RESTORE they are rebuilt ('rebuild' command)
 *   after the parent rows land, instead of being copied.
 * - Restore drops triggers (immutable-ledger guards, FTS maintenance) inside the transaction and
 *   recreates them from their recorded SQL; DDL is transactional in SQLite, so a ROLLBACK also
 *   restores the triggers. foreign_keys is switched OFF around the transaction (a no-op inside
 *   one) so parent tables can be replaced before children; the image's own consistency governs.
 */
import type { ADb } from '../../core/database/adb';
import { AppError } from '../../core/errors';
import { BACKUP_EXCLUDED_TABLES, isBackupExcludedTable } from '../../core/database/backupSlim';

export interface UserTable { name: string; sql: string }

const FTS_SHADOW = /(_data|_idx|_content|_docsize|_config)$/;
const isVirtual = (t: UserTable): boolean => /^CREATE\s+VIRTUAL/i.test(t.sql);

/** User tables incl. FTS5 virtual tables, excluding SQLite internals and FTS5 shadow tables. */
export async function userTables(db: ADb, schema = 'main'): Promise<UserTable[]> {
  const rows = await db.all<UserTable>(
    `SELECT name, sql FROM ${schema}.sqlite_master WHERE type = 'table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name`);
  return rows.filter((r) => !FTS_SHADOW.test(r.name));
}

/**
 * The tables a backup image carries: the shop, not the sync bookkeeping (backupSlim.ts).
 *
 * The journal and the display logs are re-derived — the exchange publishes whatever has no agreed baseline — while
 * identity, baselines, provenance and the queue position stay in the live database (a restore empties the excluded
 * tables instead, see replaceMainFrom).
 */
export function backupTables(tables: UserTable[]): UserTable[] {
  return tables.filter((t) => !isBackupExcludedTable(t.name));
}

/** Identifier from an attached (untrusted) file, safe between double quotes. */
export const q = (n: string): string => n.replace(/"/g, '""');

/** CREATE TABLE t (...) -> CREATE TABLE schema."t" (...) — only for our own migration-generated DDL. */
export function prefixCreate(sql: string, schema: string): string {
  return sql.replace(/^(CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?)"?(\w+)"?/i,
    (_m, head: string, name: string) => `${head}${schema}."${q(name)}"`);
}

/** Copy one table main -> attached schema, preserving rowid for FTS5 virtual tables. */
async function copyOne(db: ADb, targetSchema: string, t: UserTable): Promise<void> {
  if (isVirtual(t)) {
    const cols = (await db.all<{ name: string }>(`PRAGMA main.table_info("${q(t.name)}")`)).map((c) => `"${q(c.name)}"`).join(', ');
    await db.exec(`INSERT INTO ${targetSchema}."${q(t.name)}"(rowid, ${cols}) SELECT rowid, ${cols} FROM main."${q(t.name)}"`);
  } else {
    // WHERE 1 deliberately disables SQLite's raw b-tree transfer optimization. With identical
    // table DDL, that path can skip decrementing a deferred child->parent FK counter when the
    // parent arrives after its child. foreign_key_check then passes but COMMIT fails. Keep all
    // FK enforcement/checks enabled and use the normal row-insert path instead.
    await db.exec(`INSERT INTO ${targetSchema}."${q(t.name)}" SELECT * FROM main."${q(t.name)}" WHERE 1`);
  }
}

/** Same tables, referenced (parent) tables before the tables that point at them. Ties keep the alphabetical order. */
export async function parentsFirst(db: ADb, tables: UserTable[]): Promise<UserTable[]> {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const parents = new Map<string, string[]>();
  for (const t of tables) {
    if (isVirtual(t)) { parents.set(t.name, []); continue; }
    const fk = await db.all<{ table: string }>(`PRAGMA main.foreign_key_list("${q(t.name)}")`);
    parents.set(t.name, fk.map((r) => r.table).filter((n) => n !== t.name && byName.has(n)));
  }
  const done = new Set<string>(); const out: UserTable[] = [];
  const visit = (n: string, path: Set<string>): void => {
    if (done.has(n) || path.has(n)) return;
    path.add(n);
    for (const p of parents.get(n) ?? []) visit(p, path);
    path.delete(n); done.add(n); out.push(byName.get(n)!);
  };
  for (const t of tables) visit(t.name, new Set());
  return out;
}

/**
 * A backup file must be a complete database (the PC opens it as a live one): after the rows are copied, create the same
 * indexes, views (v_repair_financials etc., in creation order) and triggers as the live database. Indexes go in after the data (faster); triggers after the data so they do not fire during the copy.
 * FTS tables and their sync triggers come with the tables/triggers. Autoindexes (no sql) come from the table DDL.
 */
export async function copyIndexesAndTriggersInto(db: ADb, targetSchema: string, tables?: UserTable[]): Promise<void> {
  const objs = await db.all<{ type: string; name: string; sql: string; tbl_name: string }>(
    `SELECT type, name, sql, tbl_name FROM main.sqlite_master WHERE type IN ('index','view','trigger') AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'index' THEN 0 WHEN 'view' THEN 1 ELSE 2 END, rowid`);
  // An image that leaves a table out (backupSlim.ts) must leave that table's indexes and triggers out too, or the
  // file is not a valid database and every later read of it fails.
  const present = tables ? new Set(tables.map((t) => t.name)) : null;
  // A trigger's body is bound to the schema it is created in, so a journal trigger (AFTER INSERT ON items ...
  // INSERT INTO change_log) cannot be created in an image that has no change_log. Those triggers have nothing to do
  // there anyway: the image has no journal, and a restore recreates this database's own triggers from main.
  const excluded = new RegExp(`\\b(${BACKUP_EXCLUDED_TABLES.join('|')})\\b`);
  for (const o of objs) {
    if (present && !present.has(o.tbl_name)) continue;
    if (present && o.type === 'trigger' && excluded.test(o.sql)) continue;
    const re = o.type === 'index'
      ? /^(CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?)"?(\w+)"?/i
      : o.type === 'view'
        ? /^(CREATE\s+VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?)"?(\w+)"?/i
        : /^(CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?)"?(\w+)"?/i;
    const sql = o.sql.replace(re, (_m, head: string, name: string) => `${head}${targetSchema}."${q(name)}"`);
    if (sql === o.sql) throw new AppError('VALIDATION_ERROR', 'تعذر نسخ فهرس أو محفز إلى ملف النسخة. لم تتغير بياناتك.', 422);
    await db.exec(sql);
  }
}

/** main -> attached schema (the attached db must already hold the matching CREATE TABLEs). */
export async function copyTablesInto(db: ADb, targetSchema: string, tables: UserTable[], onFailure?: (operation: string, table: string | undefined, error: unknown) => never | Promise<never>, onTable?: (done: number, total: number) => void): Promise<void> {
  let operation = 'BEGIN', table: string | undefined;
  let begun = false;
  try {
    await db.exec('BEGIN IMMEDIATE'); begun = true;
    // Child tables may sort before their parents (e.g. item_compatible_models before items).
    // Defer constraints only for this transaction, then validate the complete snapshot explicitly.
    // SQLite resets defer_foreign_keys on both COMMIT and ROLLBACK.
    operation = 'DEFER';
    await db.exec('PRAGMA defer_foreign_keys = ON');
    // Parents before children. The backup file has no indexes while rows are copied, so a child copied first
    // makes every later parent row scan the whole child table (repair_items before repairs: 23 s at 20k devices).
    const ordered = await parentsFirst(db, tables);
    for (let i = 0; i < ordered.length; i++) {
      const t = ordered[i]!;
      operation = 'COPY'; table = t.name; await copyOne(db, targetSchema, t);
      onTable?.(i + 1, ordered.length);   // the phone's card shows the copy moving table by table
    }
    operation = 'CHECK'; table = undefined;
    const violations = await db.all<unknown>(`PRAGMA ${targetSchema}.foreign_key_check`);
    if (violations.length) throw new AppError('VALIDATION_ERROR', 'تعذر إنشاء نسخة متسقة. لم تتغير بياناتك.', 422);
    operation = 'COMMIT';
    await db.exec('COMMIT');
  } catch (e) {
    // Diagnostic reads observe failure state before rollback, but can never prevent rollback.
    let reported = e;
    if (onFailure) { try { await onFailure(operation, table, e); } catch (diagnostic) { reported = diagnostic; } }
    if (begun) await db.exec('ROLLBACK').catch(() => undefined);
    throw reported;
  }
}

interface ColInfo { name: string; notnull: number; dflt_value: string | null; pk: number }

async function columnsOf(db: ADb, schema: string, table: string): Promise<ColInfo[]> {
  return db.all<ColInfo>(`PRAGMA ${schema}.table_info("${q(table)}")`);
}

/**
 * Schema-compatibility gate (preflight, BEFORE anything changes): a restore must never succeed
 * lossily. Rejects when:
 *  - the image applied migrations the live db does not know (newer app version → 422), or
 *  - any shared table has a source column the live schema lacks (its data would be discarded), or
 *  - the live schema has a NOT NULL column without default that the source lacks (cannot be filled).
 * Older images whose only drift is newly-added NULLABLE/defaulted live columns restore fine.
 */
async function assertCompatible(db: ADb, sourceSchema: string, tables: UserTable[], mains: UserTable[]): Promise<void> {
  let srcV: number;
  try {
    srcV = (await db.all<{ v: number }>(`SELECT COALESCE(MAX(version),0) AS v FROM ${sourceSchema}.schema_migrations`))[0]?.v ?? 0;
  } catch {
    throw new AppError('VALIDATION_ERROR', 'النسخة ليست من هذا التطبيق أو تالفة (سجل الإصدارات غير موجود). لم تتغير بياناتك.', 422);
  }
  const dstV = (await db.all<{ v: number }>('SELECT COALESCE(MAX(version),0) AS v FROM main.schema_migrations'))[0]?.v ?? 0;
  if (srcV > dstV) throw new AppError('VALIDATION_ERROR', 'النسخة من إصدار أحدث من التطبيق. حدّث التطبيق أولًا.', 422);
  const mainByName = new Map(mains.map((t) => [t.name, t]));
  for (const t of tables) {
    if (isVirtual(t) || !mainByName.has(t.name)) continue;
    const src = await columnsOf(db, sourceSchema, t.name);
    const dst = await columnsOf(db, 'main', t.name);
    const dstNames = new Set(dst.map((c) => c.name));
    const extra = src.filter((c) => !dstNames.has(c.name)).map((c) => c.name);
    if (extra.length) {
      throw new AppError('VALIDATION_ERROR', `النسخة من إصدار غير متوافق (حقول غير معروفة في ${t.name}). لم تتغير بياناتك.`, 422);
    }
    const srcNames = new Set(src.map((c) => c.name));
    const missingRequired = dst.filter((c) => c.notnull === 1 && c.dflt_value === null && !srcNames.has(c.name) && c.pk !== 1)
      .map((c) => c.name);
    if (missingRequired.length) {
      throw new AppError('VALIDATION_ERROR', `النسخة قديمة جدًا أو ناقصة (${t.name}: ${missingRequired.join(', ')}). لم تتغير بياناتك.`, 422);
    }
  }
}

/**
 * attached schema -> main: replace content table by table in ONE transaction, after a compatibility
 * preflight. FTS5 virtual tables in main are rebuilt after the data lands; referential integrity is
 * verified (foreign_key_check) BEFORE commit; any failure ROLLBACKs to the exact pre-restore state
 * (triggers and data included — SQLite DDL is transactional).
 */
/** Settings rows bound to THIS device's activation. A restore must never swap in another install's license:
 *  the backup's license is bound to the device code of the install that made it, so after a signing-key or device change
 *  it would send the user back to the activation screen. The current device's rows survive (or stay absent); the backup's are always dropped. */
export const DEVICE_BOUND_SETTING_KEYS = ['license_text', 'license_last_seen_ms', 'license_marker_a', 'license_marker_b', 'trial_started_ms', 'trial_ended_ms'] as const;

/** Settings rows that make up the phone's app lock. Kept (not replaced) when the backup comes from another platform (PC), so a restore
 *  never swaps the phone's lock for the computer's. Same rule as the license rows: this device's value survives, or stays absent. */
export const PHONE_LOCK_SETTING_KEYS = ['pin_hash', 'pin_recovery_hash', 'pin_lockout_state', 'auto_lock_minutes', 'lock_teaser'] as const;

export async function replaceMainFrom(db: ADb, sourceSchema: string, tables: UserTable[], _opts: { keepPhoneLock?: boolean } = {}): Promise<void> {
  // Each app keeps its OWN login: the app lock, its recovery key and the lock settings are never taken from a backup (any platform, any version).
  const keepKeys: readonly string[] = [...DEVICE_BOUND_SETTING_KEYS, ...PHONE_LOCK_SETTING_KEYS];
  const mains = await userTables(db);
  const mainNames = new Set(mains.map((t) => t.name));
  await assertCompatible(db, sourceSchema, tables, mains);
  const triggers = await db.all<{ name: string; sql: string }>(
    `SELECT name, sql FROM main.sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL`);
  const fkRows = await db.all<{ foreign_keys: number }>('PRAGMA foreign_keys');
  const fkWas = fkRows[0]?.foreign_keys ?? 1;
  if (fkWas) await db.exec('PRAGMA foreign_keys = OFF'); // no-op inside a tx, so set it BEFORE BEGIN
  try {
    await db.exec('BEGIN IMMEDIATE');
    try {
      for (const tr of triggers) await db.exec(`DROP TRIGGER main."${q(tr.name)}"`);
      const keep = mainNames.has('settings')
        ? await db.all<{ key: string; value: string; updated_at: string | null }>(
          `SELECT key, value, updated_at FROM main.settings WHERE key IN (${keepKeys.map(() => '?').join(',')})`, ...keepKeys)
        : [];
      // Technicians' PINs belong to this device too: remember them before the table is replaced.
      const techs = mainNames.has('technicians')
        ? await db.all<TechRow>('SELECT id, name, pin_hash, active, created_at, updated_at FROM main.technicians')
        : [];
      for (const t of tables) {
        if (isVirtual(t)) continue; // rebuilt below
        if (!mainNames.has(t.name)) continue; // unknown table in the image: skip, never create schema here
        // The live db's own migration ledger is never replaced: copying an older image's (e.g. PC schema 17) would make the next start re-run 018 on a table that already exists.
        if (t.name === 'schema_migrations') continue; // never: this app's own ledger decides what ran here; a PC ledger (other names, other checksums) would make the next start refuse to open
        // Column intersection: a backup from an older/newer app version has a different column set.
        const srcCols = new Set((await db.all<{ name: string }>(`PRAGMA ${sourceSchema}.table_info("${q(t.name)}")`)).map((c) => c.name));
        const dstCols = (await db.all<{ name: string }>(`PRAGMA main.table_info("${q(t.name)}")`)).map((c) => c.name).filter((n) => srcCols.has(n));
        if (dstCols.length === 0) continue;
        const cols = dstCols.map((n) => `"${q(n)}"`).join(', ');
        await db.exec(`DELETE FROM main."${q(t.name)}"`);
        await db.exec(`INSERT INTO main."${q(t.name)}" (${cols}) SELECT ${cols} FROM ${sourceSchema}."${q(t.name)}"`);
      }
      // A restore replaces the rows, so every journal entry this device still held points at an id that now means a
      // different device (or at nothing). Keeping them is how a restore sends the wrong rows to the other side, so the
      // excluded tables are emptied here: the exchange re-publishes whatever has no agreed baseline, under the new
      // journal id this restore already rotates.
      for (const t of BACKUP_EXCLUDED_TABLES) {
        if (mainNames.has(t)) await db.exec(`DELETE FROM main."${q(t)}"`);
      }
      // A backup from an older app (PC, schema 17) has no repair_photos: the phone's rows would point at repair ids that now mean other devices.
      if (mainNames.has('repair_photos') && !tables.some((t) => t.name === 'repair_photos')) await db.exec('DELETE FROM main."repair_photos"');
      if (mainNames.has('settings')) {
        // A backup never carries activation: always drop the backup's rows for these keys, then put back exactly what this
        // device had (value and updated_at), or nothing if this device had no such row.
        for (const k of keepKeys) {
          await db.run('DELETE FROM main.settings WHERE key = ?', k);
          const mine = keep.find((r) => r.key === k);
          if (!mine) continue;
          if (mine.updated_at == null) await db.run('INSERT INTO main.settings (key, value) VALUES (?, ?)', mine.key, mine.value);
          else await db.run('INSERT INTO main.settings (key, value, updated_at) VALUES (?, ?, ?)', mine.key, mine.value, mine.updated_at);
        }
      }
      if (mainNames.has('technicians')) await mergeTechnicianPins(db, techs);
      for (const t of mains) {
        if (isVirtual(t)) await db.exec(`INSERT INTO main."${q(t.name)}"("${q(t.name)}") VALUES ('rebuild')`);
      }
      for (const tr of triggers) await db.exec(tr.sql);
      const violations = await db.all<unknown>('PRAGMA main.foreign_key_check');
      if (violations.length) throw new AppError('VALIDATION_ERROR', 'النسخة غير متسقة مرجعيًا. لم تتغير بياناتك.', 422);
      await db.exec('COMMIT');
    } catch (e) { await db.exec('ROLLBACK').catch(() => undefined); throw e; }
  } finally {
    if (fkWas) await db.exec('PRAGMA foreign_keys = ON').catch(() => undefined);
  }
}

export interface TechRow { id: number; name: string; pin_hash: string; active: number; created_at: string; updated_at: string }

/** Name key for matching technicians across devices: trim, collapse spaces, drop tashkeel/tatweel, أإآ=ا, ى=ي, ة=ه, Arabic digits -> ASCII. */
export function techKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

/**
 * Pure merge of this device's technicians with the backup's (same rules as the desktop app).
 * A backup technician matches ONE local technician: exact name first, then by normalized name, one-to-one, lowest id first.
 * Matched = the local row is kept whole (its PIN, name, state). Local-only rows are kept. Backup-only rows are added with the backup's PIN;
 * they keep their id unless a local row owns it (then max+1), and a name that collides with a different local technician gets " (من النسخة)".
 * `idMap` says which final id each backup id became (for activity_log.actor_id).
 */
export function mergeTechnicians(local: TechRow[], backup: TechRow[]): { rows: TechRow[]; idMap: Map<number, number> } {
  const L = [...local].sort((a, b) => a.id - b.id), B = [...backup].sort((a, b) => a.id - b.id);
  const usedLocal = new Set<number>(), idMap = new Map<number, number>(), unmatched: TechRow[] = [];
  const take = (b: TechRow, same: (l: TechRow) => boolean): boolean => {
    const l = L.find((x) => !usedLocal.has(x.id) && same(x));
    if (!l) return false;
    usedLocal.add(l.id); idMap.set(b.id, l.id); return true;
  };
  const rest: TechRow[] = [];
  for (const b of B) if (!take(b, (l) => l.name === b.name)) rest.push(b);
  for (const b of rest) if (!take(b, (l) => techKey(l.name) === techKey(b.name))) unmatched.push(b);
  const rows: TechRow[] = L.map((l) => ({ ...l }));
  const reserved = new Set(L.map((l) => l.id));
  const names = new Set(L.map((l) => l.name.toLowerCase()));
  let maxId = Math.max(0, ...L.map((l) => l.id), ...B.map((b) => b.id));
  for (const b of unmatched) {
    let name = b.name;
    while (names.has(name.toLowerCase())) name += ' (من النسخة)';
    names.add(name.toLowerCase());
    let id = b.id;
    if (reserved.has(id)) id = ++maxId;
    reserved.add(id);
    idMap.set(b.id, id);
    rows.push({ ...b, id, name });
  }
  return { rows, idMap };
}

/** Runs inside the restore transaction, right after the technicians table (and the activity log) came from the backup. */
export async function mergeTechnicianPins(db: ADb, local: TechRow[]): Promise<void> {
  const backup = await db.all<TechRow>('SELECT id, name, pin_hash, active, created_at, updated_at FROM main.technicians');
  const { rows, idMap } = mergeTechnicians(local, backup);
  await db.exec('DELETE FROM main.technicians');
  for (const r of rows) {
    await db.run('INSERT INTO main.technicians (id, name, pin_hash, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', r.id, r.name, r.pin_hash, r.active, r.created_at, r.updated_at);
  }
  const hasLog = (await db.all<{ name: string }>(`SELECT name FROM main.sqlite_master WHERE type = 'table' AND name = 'activity_log'`)).length > 0;
  if (hasLog) {
    // two steps through negative ids so a remap can never chain (backup 1 -> 2 while backup 2 -> 3)
    for (const [from, to] of idMap) await db.run('UPDATE main.activity_log SET actor_id = ? WHERE actor_id = ?', -to, from);
    await db.run('UPDATE main.activity_log SET actor_id = NULL WHERE actor_id IS NOT NULL AND actor_id > 0');
    await db.run('UPDATE main.activity_log SET actor_id = -actor_id WHERE actor_id < 0');
  }
}
