import { AppError } from '../../core/errors';
import { ABaseRepository, mapRows } from '../../core/database/abaseRepository';
import type { ADb } from '../../core/database/adb';
import { nowIso } from '../../core/utils/dates';
import { assertPiastres } from '../../core/utils/money';
import type { CapitalKind, ProfitKind } from '../../../../shared/types/enums';
import type { LedgerEntry } from '../../../../shared/types/treasury';
import type {
  CapitalRefType, CapitalTransaction, LedgerListParams, NewLedgerEntry, ProfitRefType, ProfitTransaction,
} from './types';

/** Append-only ledger. There is deliberately no update() or delete(): corrections are new rows. */
abstract class LedgerRepository<K extends string, R extends string> extends ABaseRepository {
  protected abstract readonly table: 'capital_transactions' | 'profit_transactions';
  constructor(db: ADb) { super(db); }

  async append(e: NewLedgerEntry<K, R>): Promise<number> {
    await this.requireTx(`${this.table}.append`);
    assertPiastres(e.amount, 'amount');
    if (e.amount === 0) throw new AppError('VALIDATION_ERROR', 'amount must be non-zero', 422);
    return Number((await this.db.run(`INSERT INTO ${this.table} (amount, kind, note, ref_type, ref_id, created_at)
                             VALUES (@amount, @kind, @note, @refType, @refId, @createdAt)`, {
      amount: e.amount, kind: e.kind, note: e.note ?? null, refType: e.refType ?? null, refId: e.refId ?? null, createdAt: e.createdAt ?? nowIso(),
    })).lastId);
  }

  /** The balance IS the sum of the ledger. */
  async balance(): Promise<number> {
    return ((await this.db.get(`SELECT COALESCE(SUM(amount), 0) AS n FROM ${this.table}`)) as { n: number }).n;
  }

  /** Net amount already posted for one business object (e.g. everything posted for repair #7). */
  async sumByRef(refType: R, refId: number): Promise<number> {
    return ((await this.db.get(`SELECT COALESCE(SUM(amount), 0) AS n FROM ${this.table} WHERE ref_type = ? AND ref_id = ?`, refType, refId)) as { n: number }).n;
  }

  async sumByKind(kind: K, from?: string, to?: string): Promise<number> {
    return ((await this.db.get(`SELECT COALESCE(SUM(amount),0) AS n FROM ${this.table}
                       WHERE kind = @kind AND (@from IS NULL OR created_at >= @from) AND (@to IS NULL OR created_at < @to)`, { kind, from: from ?? null, to: to ?? null })) as { n: number }).n;
  }

  /**
   * One page of the ledger, newest first, with the running balance after each row and a readable label of what it refers to.
   * The running total is computed over the WHOLE ledger and only then filtered, so filters never change the balances shown.
   */
  async page(p: LedgerListParams = {}): Promise<{ rows: Array<LedgerEntry<K>>; total: number }>{
    const binds = { kind: p.kind ?? null, from: p.from ?? null, to: p.to ?? null };
    const inner = `SELECT t.*, SUM(t.amount) OVER (ORDER BY t.id) AS balance_after,
        CASE t.ref_type
          WHEN 'repair' THEN (SELECT CASE WHEN r.code_prefix IS NULL THEN r.device_code ELSE r.code_prefix || '-' || substr(r.device_code, 4) END FROM repairs r WHERE r.id = t.ref_id)
          WHEN 'supplier_payment' THEN (SELECT s.name FROM supplier_payments sp JOIN suppliers s ON s.id = sp.supplier_id WHERE sp.id = t.ref_id)
          WHEN 'stock_movement' THEN (SELECT i.name FROM stock_movements m JOIN items i ON i.id = m.item_id WHERE m.id = t.ref_id)
        END AS ref_label
      FROM ${this.table} t`;
    const where = `WHERE (@kind IS NULL OR kind = @kind) AND (@from IS NULL OR created_at >= @from) AND (@to IS NULL OR created_at < @to)`;
    const total = ((await this.db.get(`SELECT COUNT(*) AS n FROM (${inner}) ${where}`, binds)) as { n: number }).n;
    const rows = mapRows<LedgerEntry<K>>((await this.db.all(`SELECT * FROM (${inner}) ${where} ORDER BY id DESC LIMIT @limit OFFSET @offset`, { ...binds, limit: Math.min(p.limit ?? 50, 500), offset: p.offset ?? 0 })));
    return { rows, total };
  }

  async list(p: LedgerListParams = {}): Promise<Array<NewLedgerEntry<K, R> & { id: number; createdAt: string }>>{
    return mapRows((await this.db.all(`SELECT * FROM ${this.table}
      WHERE (@kind IS NULL OR kind = @kind) AND (@from IS NULL OR created_at >= @from) AND (@to IS NULL OR created_at < @to)
      ORDER BY id DESC LIMIT @limit OFFSET @offset`, {
      kind: p.kind ?? null, from: p.from ?? null, to: p.to ?? null, limit: Math.min(p.limit ?? 100, 1000), offset: p.offset ?? 0,
    })));
  }
}

export class CapitalRepository extends LedgerRepository<CapitalKind, CapitalRefType> {
  protected readonly table = 'capital_transactions' as const;
  override async list(p?: LedgerListParams): Promise<CapitalTransaction[]> { return (await super.list(p)) as unknown as CapitalTransaction[]; }
}

export class ProfitRepository extends LedgerRepository<ProfitKind, ProfitRefType> {
  protected readonly table = 'profit_transactions' as const;
  override async list(p?: LedgerListParams): Promise<ProfitTransaction[]> { return (await super.list(p)) as unknown as ProfitTransaction[]; }
}
