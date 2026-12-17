/**
 * The two devices, side by side.
 *
 * He looked at his phone and at his computer and read two different sets of money. Nothing on either screen could tell him
 * which table was short, so the only way to find out was to guess. This answers it: for every table the exchange carries, how
 * many rows this device holds, plus the five numbers the home screen shows for the month — the same five, computed by the same
 * service, so the comparison cannot itself disagree with the card.
 *
 * It compares this device with nothing: the numbers are this device's. Two screenshots, or two rows of the same table on the
 * two apps, are what makes a difference visible.
 */
import type { ADb } from '../database/adb';
import { LEDGER_IDENTITY, MERGE_ORDER } from './merge';

export interface CompareMoney {
  /** profit of the shown month, as the home screen shows it */
  profit: number;
  /** the drawer balance right now */
  drawer: number;
  /** value of what is on the shelves */
  stockValue: number;
  /** what customers still owe */
  customerRemaining: number;
  /** what the shop still owes suppliers */
  supplierDue: number;
}

export interface CompareTable {
  tbl: string; rows: number; deleted: number;
  /** groups of rows that say the same thing more than once — the shape a re-applied echo leaves behind */
  duplicates: number;
}

export interface DeviceCompare {
  device: string;
  at: string;
  month: string;
  money: CompareMoney;
  tables: CompareTable[];
  queue: { pending: number; conflicts: number; notices: number; dropped: number; rejected: number };
}

/** Every table the exchange carries, with how many rows this device holds and how many of them are tombstones. */
export async function tableCounts(db: ADb): Promise<CompareTable[]> {
  const out: CompareTable[] = [];
  for (const tbl of MERGE_ORDER) {
    const hasDeleted = (await db.all<{ name: string }>(`PRAGMA table_info(${JSON.stringify(tbl)})`)).some((c) => c.name === 'deleted_at');
    const rows = (await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${JSON.stringify(tbl)}`))?.n ?? 0;
    const deleted = hasDeleted
      ? (await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${JSON.stringify(tbl)} WHERE deleted_at IS NOT NULL`))?.n ?? 0
      : 0;
    out.push({ tbl, rows, deleted, duplicates: await duplicateGroups(db, tbl) });
  }
  return out;
}

/**
 * How many groups of rows say the same thing more than once.
 *
 * This is the difference between «a row never arrived» and «a row arrived twice», and those need opposite fixes: a missing row
 * is a queue or cursor problem, a doubled row is an apply that failed to recognise what it already had. The identity columns
 * are the same ones the merge uses to recognise a row it already holds; for stock movements, which deliberately have none
 * (two identical withdrawals are two real operations), the probe is the physical facts plus the moment they were recorded.
 */
const DUPLICATE_PROBE: Partial<Record<string, readonly string[]>> = {
  stock_movements: ['item_id', 'change_qty', 'reason', 'ref_type', 'ref_id', 'created_at'],
};

export async function duplicateGroups(db: ADb, tbl: string): Promise<number> {
  const cols: readonly string[] | undefined = LEDGER_IDENTITY[tbl as keyof typeof LEDGER_IDENTITY] ?? DUPLICATE_PROBE[tbl];
  if (!cols) return 0;
  const row = await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM (SELECT 1 FROM ${JSON.stringify(tbl)}
       GROUP BY ${cols.map((c: string) => JSON.stringify(c)).join(', ')} HAVING COUNT(*) > 1)`);
  return row?.n ?? 0;
}

/**
 * Copies of the same money row.
 *
 * After one upgrade his phone held the same 2:07 profit row a hundred times, each copy asking its own question. The copies are
 * identical in every value he would see, so they are one row that was written more than once. This reports them first — the
 * groups, how many copies each holds, and the totals before and after — and deletes only when it is told to, keeping the
 * OLDEST copy (lowest id) and never touching a row that differs in any value.
 */
export interface DuplicateGroup { tbl: string; ids: number[]; copies: number; total: number; createdAt: string }
export interface DuplicateReport {
  groups: DuplicateGroup[];
  rowsBefore: number;
  rowsAfter: number;
  /** the ledger total the money figures are built from, before and after: the two must be what he can check on the other device */
  totalBefore: number;
  totalAfter: number;
}

const LEDGER_TABLES = ['profit_transactions', 'capital_transactions'] as const;

/** Every column a row says something with — id is the only one that may differ between two copies of the same row. */
const ledgerColumns = async (db: ADb, tbl: string): Promise<string[]> =>
  (await db.all<{ name: string }>(`PRAGMA table_info(${JSON.stringify(tbl)})`)).map((c) => c.name).filter((c) => c !== 'id');

export async function duplicateLedgerGroups(db: ADb): Promise<DuplicateGroup[]> {
  const out: DuplicateGroup[] = [];
  for (const tbl of LEDGER_TABLES) {
    const cols = await ledgerColumns(db, tbl);
    const rows = await db.all<{ id: number; amount: number; created_at: string }>(
      // id is selected for the deletion that may follow; it is not part of the key (two copies differ only in their id)
      `SELECT id, ${cols.map((c) => JSON.stringify(c)).join(', ')} FROM ${JSON.stringify(tbl)} ORDER BY id`);
    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      // The key is the WHOLE row, not a chosen few columns: two rows that differ in note, reference or moment are two rows.
      const key = JSON.stringify(cols.map((c) => (r as unknown as Record<string, unknown>)[c] ?? null));
      const list = groups.get(key) ?? [];
      list.push(r);
      groups.set(key, list);
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      out.push({ tbl, ids: list.map((r) => r.id), copies: list.length, total: list.reduce((s, r) => s + r.amount, 0), createdAt: list[0]!.created_at });
    }
  }
  return out;
}

/** The report, and — only when `remove` is true — the deletion of every copy but the oldest. Idempotent. */
export async function dedupeLedger(db: ADb, remove: boolean): Promise<DuplicateReport> {
  const groups = await duplicateLedgerGroups(db);
  const rowsBefore = await ledgerRowCount(db);
  const totalBefore = await ledgerTotal(db);
  if (remove && groups.length) {
    // Two switches, both restored in a finally:
    //   deduping = 1 opens the ledger's delete trigger for exactly these statements (051);
    //   applying = 1 keeps the journal quiet, so no tombstone leaves this device and nothing of his can be deleted on the
    //   computer — he told us the computer is the reference.
    // If anything throws, both go back and the error goes up: a cleanup that fails must never report success.
    await db.run('UPDATE sync_state SET applying = 1, deduping = 1 WHERE id = 1');
    try {
      for (const g of groups) {
        const keep = Math.min(...g.ids);
        const drop = g.ids.filter((id) => id !== keep);
        if (drop.length) await db.run(`DELETE FROM ${JSON.stringify(g.tbl)} WHERE id IN (${drop.map(() => '?').join(',')})`, ...drop);
      }
    } finally {
      await db.run('UPDATE sync_state SET applying = 0, deduping = 0 WHERE id = 1');
    }
  }
  return { groups, rowsBefore, rowsAfter: await ledgerRowCount(db), totalBefore, totalAfter: await ledgerTotal(db) };
}

const ledgerRowCount = async (db: ADb): Promise<number> =>
  ((await db.get<{ n: number }>('SELECT (SELECT COUNT(*) FROM profit_transactions) + (SELECT COUNT(*) FROM capital_transactions) AS n'))?.n ?? 0);
const ledgerTotal = async (db: ADb): Promise<number> =>
  ((await db.get<{ n: number }>('SELECT (SELECT COALESCE(SUM(amount),0) FROM profit_transactions) + (SELECT COALESCE(SUM(amount),0) FROM capital_transactions) AS n'))?.n ?? 0);
