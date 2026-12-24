import { AppError } from '../../core/errors';
import { ABaseRepository, mapRow, mapRows } from '../../core/database/abaseRepository';
import type { ADb } from '../../core/database/adb';
import { displayDeviceCode, LEGACY_PREFIX, type DeviceCodePrefix } from '../../../../shared/deviceCode';
import type { SequenceRepository } from '../../core/database/coreRepositories';
import { isFailedSql } from '../../core/database/repairSql';
import { nowIso } from '../../core/utils/dates';
import { assertPiastres } from '../../core/utils/money';
import { REPAIR_STATUSES, type RepairStatus } from '../../../../shared/types/enums';
import type {
  CustomerOutstanding, NewRepair, NewRepairItem, RepairAmountsPatch, RepairItem, RepairLedgerTarget,
  RepairListParams, RepairPayment, RepairStats, RepairStatusHistoryRow, RepairWithFinancials,
} from './types';

const FIN_SELECT = `SELECT r.*, f.paid_total, f.remaining, f.parts_cost, f.operation_profit, ${isFailedSql('r')} AS is_failed
                    FROM repairs r JOIN v_repair_financials f ON f.repair_id = r.id`;

const BOOLS = ['isQuick', 'isFailed'] as const;
/** The number a query stands for, only when it is written the way SQLite would print it ("25", not "025"). */
const canonicalInt = (q: string): number | null => (/^\d+$/.test(q) && String(Number(q)) === q ? Number(q) : null);
/** Reads carry the code as the owner sees it (MB-/PC-/legacy DV-), never the raw storage shape. */
const shown = <T extends { deviceCode?: string }>(row: T & { codePrefix?: string | null; codeNumber?: number | null }): T => {
  if (typeof row.deviceCode === 'string') row.deviceCode = displayDeviceCode(row.deviceCode, row.codePrefix, row.codeNumber);
  return row;
};

export class RepairRepository extends ABaseRepository {
  /** FTS5/trigram available in this runtime (probed at open): the search index may be used at all. */
  private ftsUsable: boolean;
  /** Whether repairs_fts is actually there. Asked once, then remembered: a database that has not been migrated yet, or
   *  one whose migration was skipped for lack of FTS5, simply keeps searching with LIKE. */
  private ftsPresent: boolean | null = null;
  constructor(
    db: ADb, private readonly sequences: SequenceRepository, private readonly codePrefix: DeviceCodePrefix = LEGACY_PREFIX,
    caps: { fts5Trigram: boolean } = { fts5Trigram: false },
  ) { super(db); this.ftsUsable = caps.fts5Trigram; }

  private async computeTotal(a: RepairAmountsPatch): Promise<number> {
    assertPiastres(a.partsTotal, 'partsTotal'); assertPiastres(a.laborCost, 'laborCost'); assertPiastres(a.discount, 'discount');
    const total = a.partsTotal + a.laborCost - a.discount;
    if (total < 0 || a.discount < 0) throw new AppError('VALIDATION_ERROR', 'الخصم أكبر من إجمالي الفاتورة', 422);
    return total;
  }

  /** Allocates repair_number + device_code from sequences: never reused, even after deletion.
   *  device_code keeps its DV-#### storage shape (that column's CHECK is part of the shipped schema); code_prefix
   *  records which platform wrote it, and the app shows MB-0001 / PC-0001. Older repairs have no prefix and keep
   *  showing their DV- code. */
  async create(input: NewRepair): Promise<{ id: number; repairNumber: number; deviceCode: string }>{
    await this.requireTx('repairs.create');
    const repairNumber = await this.sequences.next('repair_number');
    const codeNumber = await this.sequences.next('device_code');
    const deviceCode = `DV-${String(codeNumber).padStart(4, '0')}`;
    const codePrefix = this.codePrefix === LEGACY_PREFIX ? null : this.codePrefix;
    const total = await this.computeTotal(input);
    const id = Number((await this.db.run(`
      INSERT INTO repairs (repair_number, device_code, code_prefix, code_number, customer_id, device_type, device_model, problem,
                           parts_total, labor_cost, discount, total, status, received_at, notes, is_quick)
      VALUES (@repairNumber, @deviceCode, @codePrefix, @codeNumber, @customerId, @deviceType, @deviceModel, @problem,
              @partsTotal, @laborCost, @discount, @total, 'in_repair', @receivedAt, @notes, @isQuick)`, {
      repairNumber, deviceCode, codePrefix, codeNumber, customerId: input.customerId, deviceType: input.deviceType ?? 'موبايل',
      deviceModel: input.deviceModel ?? null, problem: input.problem ?? null, partsTotal: input.partsTotal,
      laborCost: input.laborCost, discount: input.discount, total, receivedAt: input.receivedAt ?? nowIso(), notes: input.notes ?? null, isQuick: input.isQuick ? 1 : 0,
    })).lastId);
    return { id, repairNumber, deviceCode: displayDeviceCode(deviceCode, codePrefix, codeNumber) };
  }

  async updateInfo(id: number, patch: { customerId?: number; deviceType?: string; deviceModel?: string | null; problem?: string | null; notes?: string | null; warrantyDays?: number }): Promise<boolean> {
    return await this.patchRow('repairs', id, patch, {
      customerId: 'customer_id', deviceType: 'device_type', deviceModel: 'device_model', problem: 'problem', notes: 'notes', warrantyDays: 'warranty_days',
    });
  }

  /** «طياري» flag. Cleared when a quick job is converted to a regular repair. */
  async setQuick(id: number, isQuick: boolean): Promise<boolean> {
    await this.requireTx('repairs.setQuick');
    return (await this.db.run('UPDATE repairs SET is_quick = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', isQuick ? 1 : 0, nowIso(), id)).changes > 0;
  }

  async updateAmounts(id: number, a: RepairAmountsPatch): Promise<boolean> {
    await this.requireTx('repairs.updateAmounts');
    return (await this.db.run(`UPDATE repairs SET parts_total = ?, labor_cost = ?, discount = ?, total = ?, updated_at = ?
                      WHERE id = ? AND deleted_at IS NULL`, a.partsTotal, a.laborCost, a.discount, await this.computeTotal(a), nowIso(), id)).changes > 0;
  }

  /** Returns null when unchanged. delivered_at is stamped by the DB trigger on the first 'delivered'. */
  async changeStatus(id: number, to: RepairStatus): Promise<{ from: RepairStatus; to: RepairStatus } | null>{
    await this.requireTx('repairs.changeStatus');
    if (!REPAIR_STATUSES.includes(to)) throw new AppError('VALIDATION_ERROR', 'حالة غير صالحة', 422);
    const cur = (await this.db.get('SELECT status FROM repairs WHERE id = ? AND deleted_at IS NULL', id)) as { status: RepairStatus } | undefined;
    if (!cur) throw new AppError('NOT_FOUND', 'عملية الصيانة غير موجودة', 404);
    if (cur.status === to) return null;
    (await this.db.run('UPDATE repairs SET status = ?, updated_at = ? WHERE id = ?', to, nowIso(), id));
    return { from: cur.status, to };
  }

  async softDelete(id: number): Promise<boolean> {
    await this.requireTx('repairs.softDelete');
    return (await this.db.run('UPDATE repairs SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', nowIso(), nowIso(), id)).changes > 0;
  }

  async getById(id: number): Promise<RepairWithFinancials | undefined> {
    const r = (await this.db.get(`${FIN_SELECT} WHERE r.id = ? AND r.deleted_at IS NULL`, id));
    return r ? shown(mapRow<RepairWithFinancials & { codePrefix?: string | null; codeNumber?: number | null }>(r, BOOLS)) : undefined;
  }
  /** Looks up every stored shape of the code (MB-/PC-/DV-), so a number typed on either platform finds the repair. */
  async getByDeviceCode(codes: string[]): Promise<RepairWithFinancials | undefined> {
    const list = codes.map((c) => c.trim().toUpperCase()).filter((c) => c.length > 0);
    if (!list.length) return undefined;
    const r = (await this.db.get(`${FIN_SELECT} WHERE r.device_code IN (SELECT value FROM json_each(?)) AND r.deleted_at IS NULL`, JSON.stringify(list)));
    return r ? shown(mapRow<RepairWithFinancials & { codePrefix?: string | null; codeNumber?: number | null }>(r, BOOLS)) : undefined;
  }

  /** True when a repair with this code existed but was deleted (so "not found" can say so). */
  async isDeletedCode(codes: string[]): Promise<boolean> {
    const list = codes.map((c) => c.trim().toUpperCase()).filter((c) => c.length > 0);
    if (!list.length) return false;
    return (await this.db.get(`SELECT 1 AS x FROM repairs WHERE device_code IN (SELECT value FROM json_each(?)) AND deleted_at IS NOT NULL`, JSON.stringify(list))) !== undefined;
  }

  /**
   * Filters: status, customer, free text (device code / repair number / model / problem / matching customers),
   * owingOnly (remaining > 0) and a received_at range [from, to). The model match ignores spaces/dashes/case
   * ("a12" finds "A 12"). COUNT and rows use the same WHERE (both join v_repair_financials).
   */
  async list(p: RepairListParams): Promise<{ rows: RepairWithFinancials[]; total: number }>{
    const q = (p.q ?? '').trim();
    const esc = (v: string): string => v.replace(/[\\%_]/g, (c) => `\\${c}`);
    const search = await this.searchClause(q, p.codeNumber ?? null);
    const filters = `r.deleted_at IS NULL
      AND (@status IS NULL OR r.status = @status)
      AND (@customerId IS NULL OR r.customer_id = @customerId)
      AND (@quickOnly = 0 OR r.is_quick = 1)
      AND (@from IS NULL OR r.received_at >= @from)
      AND (@to IS NULL OR r.received_at < @to)${search.sql}`;
    const named = {
      status: p.status ?? null, customerId: p.customerId ?? null, quickOnly: p.quickOnly ? 1 : 0,
      from: p.receivedFrom ?? null, to: p.receivedTo ?? null,
      q, qLike: esc(q), qCompactLike: esc(q.replace(/[\s-]+/g, '') || q), customerIdsJson: JSON.stringify(p.customerIds ?? []),
      codeNumber: p.codeNumber ?? null, qInt: canonicalInt(q),
      ...search.params,
    };
    // The count no longer walks the financials view: only "owing" needs it, so an ordinary search counts the
    // repairs that matched and nothing else. With the index serving the text, this is a count over a handful of
    // ids instead of a scan of every repair.
    const total = ((await this.db.get(
      p.owingOnly
        ? `SELECT COUNT(*) AS n FROM repairs r JOIN v_repair_financials f ON f.repair_id = r.id WHERE ${filters} AND f.remaining > 0`
        : `SELECT COUNT(*) AS n FROM repairs r WHERE ${filters}`,
      named)) as { n: number }).n;
    // a query that is just a number ("25", "mb25") puts repair 25 first, ahead of 0125 / 0250 which merely contain it
    const rows = (await this.db.all(`${FIN_SELECT} WHERE ${filters}${p.owingOnly ? ' AND f.remaining > 0' : ''}
      ORDER BY (@codeNumber IS NOT NULL AND CAST(substr(r.device_code, 4) AS INTEGER) = @codeNumber) DESC, r.received_at DESC, r.id DESC LIMIT @limit OFFSET @offset`,
      { ...named, limit: Math.min(p.limit ?? 50, 500), offset: p.offset ?? 0 }));
    return { rows: mapRows<RepairWithFinancials & { codePrefix?: string | null; codeNumber?: number | null }>(rows, BOOLS).map(shown), total };
  }

  /**
   * The free-text part of the filter, in the same three fields it has always searched, with the same meaning:
   * device code, fault text, and the model with spaces/dashes removed. Numbers are compared as numbers (the code
   * number and the repair number are indexed columns; the old CAST/substr form is kept for rows that predate the
   * column), and matching customers still come in as ids.
   *
   * The text uses the trigram index when the runtime has one, matched as a quoted phrase so it stays a substring
   * search; anything the index cannot answer — a token shorter than three characters, or an index that is missing
   * or broken — falls back to the LIKE it replaced, so a search can never come back empty because of the index.
   */
  private async searchClause(q: string, codeNumber: number | null): Promise<{ sql: string; params: Record<string, unknown> }> {
    if (!q) return { sql: '', params: {} };
    const parts: string[] = [];
    const params: Record<string, unknown> = {};
    if (codeNumber !== null) {
      parts.push('(r.code_number = @codeNumber OR (r.code_number IS NULL AND CAST(substr(r.device_code, 4) AS INTEGER) = @codeNumber))');
    }
    if (canonicalInt(q) !== null) parts.push('r.repair_number = @qInt');
    const raw = [...q].length >= 3;
    const compactQuery = q.replace(/[\s-]+/g, '') || q;
    const compact = [...compactQuery].length >= 3;
    const phrase = (v: string): string => `"${v.replace(/"/g, '""')}"`;
    if ((raw || compact) && await this.indexReady()) {
      const clauses: string[] = [];
      // one clause per field, never one over both: FTS5 lets a phrase run across columns inside a column set, and the
      // LIKE it replaces could not match across the gap between the code and the fault text.
      if (raw) clauses.push('device_code : ' + phrase(q), 'problem : ' + phrase(q));
      if (compact) clauses.push('model_compact : ' + phrase(compactQuery));
      params.ftsMatch = clauses.join(' OR ');
      try {
        await this.db.get('SELECT 1 AS ok FROM repairs_fts WHERE repairs_fts MATCH @ftsMatch LIMIT 1', { ftsMatch: params.ftsMatch });
        parts.push('r.id IN (SELECT rowid FROM repairs_fts WHERE repairs_fts MATCH @ftsMatch)');
      } catch { this.ftsUsable = false; }   // index missing or broken: stay on LIKE for the rest of this session
    }
    if (!this.ftsUsable || !raw) parts.push(`r.device_code LIKE '%' || @qLike || '%' ESCAPE '\\'`, `r.problem LIKE '%' || @qLike || '%' ESCAPE '\\'`);
    if (!this.ftsUsable || !compact) parts.push(`REPLACE(REPLACE(r.device_model, ' ', ''), '-', '') LIKE '%' || @qCompactLike || '%' ESCAPE '\\'`);
    parts.push('r.customer_id IN (SELECT value FROM json_each(@customerIdsJson))');
    return { sql: ` AND (${parts.join(' OR ')})`, params };
  }

  /** Is the index there and usable? Asked once per session; the first failure turns the index off for good. */
  private async indexReady(): Promise<boolean> {
    if (!this.ftsUsable) return false;
    if (this.ftsPresent === null) {
      try {
        this.ftsPresent = !!(await this.db.get("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'repairs_fts'"));
      } catch { this.ftsPresent = false; }
      if (!this.ftsPresent) this.ftsUsable = false;
    }
    return this.ftsPresent;
  }

  /** Rule 1 targets. The service diffs these against treasury sums for ref ('repair', id) and posts the difference. */
  async getLedgerTarget(id: number): Promise<RepairLedgerTarget | undefined> {
    const r = (await this.db.get(`SELECT repair_id, paid_total, parts_cost, target_capital, target_profit FROM v_repair_financials WHERE repair_id = ?`, id));
    return r ? mapRow<RepairLedgerTarget>(r) : undefined;
  }

  // ---- dashboard numbers (devices part) ------------------------------------------------------
  async getStats(): Promise<RepairStats> {
    return mapRow<RepairStats>((await this.db.get(`
      SELECT COUNT(*)                          AS repairs_count,
             COALESCE(SUM(total), 0)           AS total_sales,
             COALESCE(SUM(operation_profit),0) AS operations_profit,
             COALESCE(SUM(MAX(remaining, 0)), 0) AS outstanding_total
      FROM v_repair_financials WHERE deleted_at IS NULL`)));
  }
  async countByStatus(): Promise<Record<RepairStatus, number>> {
    const out: Record<RepairStatus, number> = { in_repair: 0, ready: 0, delivered: 0 };
    for (const r of (await this.db.all('SELECT status, COUNT(*) AS n FROM repairs WHERE deleted_at IS NULL GROUP BY status')) as Array<{ status: RepairStatus; n: number }>) out[r.status] = r.n;
    return out;
  }
  /** متبقي عند كل عميل (names are joined by the parties service, not here). */
  async outstandingByCustomer(onlyOwing = true): Promise<CustomerOutstanding[]> {
    return mapRows<CustomerOutstanding>((await this.db.all(`
      SELECT customer_id, SUM(MAX(remaining, 0)) AS outstanding, COUNT(*) AS repairs_count
      FROM v_repair_financials WHERE deleted_at IS NULL
      GROUP BY customer_id HAVING (@onlyOwing = 0 OR SUM(MAX(remaining, 0)) > 0) ORDER BY outstanding DESC`, { onlyOwing: onlyOwing ? 1 : 0 })));
  }
}

export class RepairItemRepository extends ABaseRepository {
  async add(i: NewRepairItem): Promise<number> {
    await this.requireTx('repairItems.add');
    assertPiastres(i.priceAtTime, 'priceAtTime'); assertPiastres(i.costAtTime, 'costAtTime');
    return Number((await this.db.run(`INSERT INTO repair_items (repair_id, item_id, item_name, quantity, price_at_time, cost_at_time)
                             VALUES (@repairId, @itemId, @itemName, @quantity, @priceAtTime, @costAtTime)`, { ...i })).lastId);
  }
  async remove(id: number): Promise<boolean> {
    await this.requireTx('repairItems.remove');
    // A tombstone, never a missing row: the other device must be able to tell "he removed this line" from "it never
    // arrived", and an older copy of the line must not put it back.
    return (await this.db.run('UPDATE repair_items SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', nowIso(), nowIso(), id)).changes > 0;
  }
  async listByRepair(repairId: number): Promise<RepairItem[]> {
    return mapRows<RepairItem>((await this.db.all(`SELECT ri.*, it.brand AS item_brand FROM repair_items ri LEFT JOIN items it ON it.id = ri.item_id
                                   WHERE ri.repair_id = ? ORDER BY ri.id`, repairId)));
  }
  async sumTotals(repairId: number): Promise<{ partsTotal: number; partsCost: number }>{
    // A removed part is not a cost: repair_items keeps a tombstone (047), so the sum has to skip it or a deleted line stays
    // on the books forever and the repair can be priced and paid against a part it no longer has.
    return mapRow((await this.db.get(`SELECT COALESCE(SUM(quantity*price_at_time),0) AS parts_total, COALESCE(SUM(quantity*cost_at_time),0) AS parts_cost
                             FROM repair_items WHERE repair_id = ? AND deleted_at IS NULL`, repairId)));
  }
}


/** Local idempotency for «طياري» submit (migration 054, never synced). */
export class QuickRequestRepository extends ABaseRepository {
  async findRepairId(requestId: string): Promise<number | undefined> {
    const r = (await this.db.get('SELECT repair_id FROM quick_request WHERE request_id = ?', requestId)) as { repair_id: number } | undefined;
    return r?.repair_id;
  }
  async remember(requestId: string, repairId: number): Promise<void> {
    await this.requireTx('quickRequest.remember');
    await this.db.run('INSERT INTO quick_request (request_id, repair_id) VALUES (?, ?) ON CONFLICT(request_id) DO NOTHING', requestId, repairId);
  }
}

export class RepairPaymentRepository extends ABaseRepository {
  async add(repairId: number, amount: number, note: string | null = null, paidAt: string = nowIso()): Promise<number> {
    await this.requireTx('repairPayments.add');
    assertPiastres(amount, 'amount');
    return Number((await this.db.run('INSERT INTO repair_payments (repair_id, amount, paid_at, note) VALUES (?, ?, ?, ?)', repairId, amount, paidAt, note)).lastId);
  }
  async update(id: number, patch: { amount?: number; paidAt?: string; note?: string | null }): Promise<boolean> {
    await this.requireTx('repairPayments.update');
    if (patch.amount !== undefined) assertPiastres(patch.amount, 'amount');
    return await this.patchRow('repair_payments', id, patch, { amount: 'amount', paidAt: 'paid_at', note: 'note' });
  }
  async softDelete(id: number): Promise<boolean> {
    await this.requireTx('repairPayments.softDelete');
    return (await this.db.run('UPDATE repair_payments SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', nowIso(), nowIso(), id)).changes > 0;
  }
  async getById(id: number): Promise<RepairPayment | undefined> {
    const r = (await this.db.get('SELECT * FROM repair_payments WHERE id = ? AND deleted_at IS NULL', id));
    return r ? mapRow<RepairPayment>(r) : undefined;
  }
  async listByRepair(repairId: number): Promise<RepairPayment[]> {
    return mapRows<RepairPayment>((await this.db.all('SELECT * FROM repair_payments WHERE repair_id = ? AND deleted_at IS NULL ORDER BY paid_at, id', repairId)));
  }
  async sumByRepair(repairId: number): Promise<number> {
    return ((await this.db.get('SELECT COALESCE(SUM(amount),0) AS n FROM repair_payments WHERE repair_id = ? AND deleted_at IS NULL', repairId)) as { n: number }).n;
  }
}

export class RepairStatusHistoryRepository extends ABaseRepository {
  async append(repairId: number, from: RepairStatus | null, to: RepairStatus, note: string | null = null): Promise<void> {
    await this.requireTx('repairStatusHistory.append');
    (await this.db.run('INSERT INTO repair_status_history (repair_id, from_status, to_status, note) VALUES (?, ?, ?, ?)', repairId, from, to, note));
  }
  async listByRepair(repairId: number): Promise<RepairStatusHistoryRow[]> {
    return mapRows<RepairStatusHistoryRow>((await this.db.all('SELECT * FROM repair_status_history WHERE repair_id = ? ORDER BY id', repairId)));
  }
}
