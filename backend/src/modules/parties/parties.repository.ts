import { AppError } from '../../core/errors';
import { ABaseRepository, mapRow, mapRows } from '../../core/database/abaseRepository';
import { nowIso } from '../../core/utils/dates';
import { assertPiastres } from '../../core/utils/money';
import { normalizeSearch } from '../../core/utils/search';
import type {
  Customer, CustomerWithStats, NewSupplierPurchase, NewSupplierReturn, PartyInput, Supplier, SupplierBalance, SupplierPayment,
  SupplierPaymentAllocation, SupplierPurchase, SupplierReturn, SupplierWithBalance,
} from './types';

const PARTY_COLUMNS = { name: 'name', phone: 'phone', notes: 'notes' };

/** Name search, or phone search when the text itself looks like a phone number. "%" and "_" are literal characters. */
const SEARCH_SQL = `(@q = '' OR name LIKE '%' || @qLike || '%' ESCAPE '\\'
  OR (@digits <> '' AND REPLACE(REPLACE(COALESCE(phone,''),' ',''),'-','') LIKE '%' || @digits || '%'))`;
function searchBinds(q: string): { q: string; qLike: string; digits: string } {
  const term = q.trim();
  return { q: term, qLike: term.replace(/[\\%_]/g, (c) => `\\${c}`), digits: /^[\d\s+\-().]+$/.test(term) ? term.replace(/\D/g, '') : '' };
}

/**
 * Money per customer for ALL customers (live repairs only): billed / paid / still owed.
 * PERFORMANCE: payments are summed once per repair with a plain GROUP BY and joined, instead of the correlated subqueries of
 * v_repair_financials (which cost ~35 ms per run at 20k repairs). Same numbers, ~40% cheaper, and it backs the covering
 * indexes of migration 013. Use it only when every customer is needed (summary, "owing only" filter); page lists use PAGE_STATS_SQL.
 */
const FIN_CTE = `WITH pay AS (SELECT repair_id, SUM(amount) AS paid FROM repair_payments WHERE deleted_at IS NULL GROUP BY repair_id),
  fin AS (SELECT r.customer_id, COUNT(*) AS n, SUM(r.total) AS billed, SUM(COALESCE(p.paid, 0)) AS paid,
                 SUM(MAX(r.total - COALESCE(p.paid, 0), 0)) AS owed
          FROM repairs r LEFT JOIN pay p ON p.repair_id = r.id WHERE r.deleted_at IS NULL GROUP BY r.customer_id)`;
/** Money for only the customers of the current page (`pg`): never touches the other customers' repairs. */
const PAGE_STATS_SQL = `LEFT JOIN (
    SELECT customer_id, COUNT(*) AS n, SUM(total) AS billed, SUM(paid_total) AS paid, SUM(MAX(remaining, 0)) AS owed
    FROM v_repair_financials WHERE deleted_at IS NULL AND customer_id IN (SELECT id FROM pg) GROUP BY customer_id) f ON f.customer_id = pg.id`;
const CUSTOMER_SELECT = `SELECT c.*, COALESCE(f.n, 0) AS repairs_count, COALESCE(f.billed, 0) AS total_billed,
  COALESCE(f.paid, 0) AS total_paid, COALESCE(f.owed, 0) AS remaining`;
const CUSTOMER_FROM = `FROM customers c LEFT JOIN fin f ON f.customer_id = c.id
  WHERE c.deleted_at IS NULL
    AND (@q = '' OR c.name LIKE '%' || @qLike || '%' ESCAPE '\\'
         OR (@digits <> '' AND REPLACE(REPLACE(COALESCE(c.phone,''),' ',''),'-','') LIKE '%' || @digits || '%'))
    AND (@owing = 0 OR COALESCE(f.owed, 0) > 0)`;

abstract class PartyRepository<T extends Customer | Supplier> extends ABaseRepository {
  protected abstract readonly table: 'customers' | 'suppliers';

  async create(input: PartyInput): Promise<number> {
    return Number((await this.db.run(`INSERT INTO ${this.table} (name, phone, notes) VALUES (?, ?, ?)`, input.name.trim(), input.phone?.trim() || null, input.notes ?? null)).lastId);
  }
  async update(id: number, patch: Partial<PartyInput>): Promise<boolean> {
    return await this.patchRow(this.table, id, { ...patch, name: patch.name?.trim() }, PARTY_COLUMNS);
  }
  async getById(id: number): Promise<T | undefined> {
    const r = (await this.db.get(`SELECT * FROM ${this.table} WHERE id = ? AND deleted_at IS NULL`, id));
    return r ? mapRow<T>(r) : undefined;
  }
  /**
   * Search by name, or by phone when the text itself looks like a phone number (digits/spaces/dashes/+ only).
   * "a12" must NOT match a phone containing "12", and "%" / "_" are literal characters, not wildcards.
   */
  async list(q = '', limit = 100, offset = 0): Promise<T[]> {
    return mapRows<T>((await this.db.all(`SELECT * FROM ${this.table} WHERE deleted_at IS NULL AND ${SEARCH_SQL} ORDER BY name LIMIT @limit OFFSET @offset`, { ...searchBinds(q), limit: Math.min(limit, 500), offset })));
  }
  async softDelete(id: number): Promise<boolean> {
    await this.requireTx(`${this.table}.softDelete`);
    return (await this.db.run(`UPDATE ${this.table} SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`, nowIso(), nowIso(), id)).changes > 0;
  }
}

export class CustomerRepository extends PartyRepository<Customer> {
  protected readonly table = 'customers' as const;
  /** Used by the repair form: reuse the customer when the phone already exists. */
  async findByPhone(phone: string): Promise<Customer | undefined> {
    const digits = phone.replace(/\D/g, '');
    if (!digits) return undefined;
    const r = (await this.db.get(`SELECT * FROM customers WHERE deleted_at IS NULL
                         AND REPLACE(REPLACE(COALESCE(phone,''),' ',''),'-','') = ? ORDER BY id LIMIT 1`, digits));
    return r ? mapRow<Customer>(r) : undefined;
  }
  /** For display next to historical records: includes soft-deleted customers (a deleted customer must not blank old repairs). */
  async findManyByIds(ids: number[]): Promise<Customer[]> {
    if (!ids.length) return [];
    return mapRows<Customer>((await this.db.all('SELECT * FROM customers WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(ids))));
  }
  /** Customer list with their repair money (live repairs only): billed / paid / still owed. */
  async listWithStats(p: { q?: string; owingOnly?: boolean; limit: number; offset: number }): Promise<{ rows: CustomerWithStats[]; total: number }>{
    const base = searchBinds(p.q ?? '');
    const limit = Math.min(p.limit, 500);
    if (p.owingOnly) {
      // "owing only" needs everyone's balance to know who qualifies: the full (flat) aggregate is unavoidable here.
      const binds = { ...base, owing: 1 };
      const total = ((await this.db.get(`${FIN_CTE} SELECT COUNT(*) AS n ${CUSTOMER_FROM}`, binds)) as { n: number }).n;
      const rows = mapRows<CustomerWithStats>((await this.db.all(`${FIN_CTE} ${CUSTOMER_SELECT} ${CUSTOMER_FROM} ORDER BY (c.pinned_at IS NULL), c.pinned_at DESC, c.name LIMIT @limit OFFSET @offset`, { ...binds, limit, offset: p.offset })));
      return { rows, total };
    }
    // Normal list: count from the customers table alone, pick the page FIRST, then compute money for those few customers only.
    const total = ((await this.db.get(`SELECT COUNT(*) AS n FROM customers c WHERE c.deleted_at IS NULL AND ${SEARCH_SQL}`, base)) as { n: number }).n;
    const rows = mapRows<CustomerWithStats>((await this.db.all(`
      WITH pg AS (SELECT c.* FROM customers c WHERE c.deleted_at IS NULL AND ${SEARCH_SQL}
                  ORDER BY (c.pinned_at IS NULL), c.pinned_at DESC, c.name LIMIT @limit OFFSET @offset)
      SELECT pg.*, COALESCE(f.n, 0) AS repairs_count, COALESCE(f.billed, 0) AS total_billed,
             COALESCE(f.paid, 0) AS total_paid, COALESCE(f.owed, 0) AS remaining
      FROM pg ${PAGE_STATS_SQL}
      ORDER BY (pg.pinned_at IS NULL), pg.pinned_at DESC, pg.name`, { ...base, limit, offset: p.offset })));
    return { rows, total };
  }
  /** How many live customers are pinned right now. */
  async pinnedCount(): Promise<number> {
    return ((await this.db.get('SELECT COUNT(*) AS n FROM customers WHERE deleted_at IS NULL AND pinned_at IS NOT NULL')) as { n: number }).n;
  }
  /** Pin / unpin. Pinning an already pinned customer keeps his original position. */
  async setPinned(id: number, pinned: boolean): Promise<boolean> {
    await this.requireTx('customers.setPinned');
    const now = nowIso();
    return (await this.db.run(pinned
      ? 'UPDATE customers SET pinned_at = COALESCE(pinned_at, ?), updated_at = ? WHERE id = ? AND deleted_at IS NULL'
      : 'UPDATE customers SET pinned_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NULL', ...(pinned ? [now, now, id] : [now, id]))).changes > 0;
  }
  async getWithStats(id: number): Promise<CustomerWithStats | undefined> {
    const r = (await this.db.get(`
      WITH pg AS (SELECT * FROM customers WHERE id = ? AND deleted_at IS NULL)
      SELECT pg.*, COALESCE(f.n, 0) AS repairs_count, COALESCE(f.billed, 0) AS total_billed,
             COALESCE(f.paid, 0) AS total_paid, COALESCE(f.owed, 0) AS remaining
      FROM pg ${PAGE_STATS_SQL}`, id));
    return r ? mapRow<CustomerWithStats>(r) : undefined;
  }
  async summary(): Promise<{ count: number; owingCount: number; totalRemaining: number }>{
    return mapRow((await this.db.get(`${FIN_CTE}
      SELECT COUNT(*) AS count, COALESCE(SUM(CASE WHEN COALESCE(f.owed,0) > 0 THEN 1 ELSE 0 END),0) AS owing_count,
             COALESCE(SUM(COALESCE(f.owed,0)),0) AS total_remaining
      FROM customers c LEFT JOIN fin f ON f.customer_id = c.id WHERE c.deleted_at IS NULL`)));
  }
  /** Phone already used by ANOTHER live customer (digits-only comparison, same as findByPhone). */
  async phoneTaken(phone: string, exceptId?: number): Promise<boolean> {
    const digits = phone.replace(/\D/g, '');
    if (!digits) return false;
    return !!(await this.db.get(`SELECT 1 FROM customers WHERE deleted_at IS NULL AND REPLACE(REPLACE(COALESCE(phone,''),' ',''),'-','') = ?
                        AND (? IS NULL OR id <> ?)`, digits, exceptId ?? null, exceptId ?? null));
  }
  async findByNameNorm(name: string): Promise<Customer | undefined> {
    const n = normalizeSearch(name);
    return ((await this.db.all('SELECT * FROM customers WHERE deleted_at IS NULL')) as Array<{ name: string }>)
      .map((r) => mapRow<Customer>(r)).find((c) => normalizeSearch(c.name) === n);
  }
}

export class SupplierRepository extends PartyRepository<Supplier> {
  protected readonly table = 'suppliers' as const;

  async getBalance(supplierId: number): Promise<SupplierBalance> {
    const r = (await this.db.get('SELECT * FROM v_supplier_balances WHERE supplier_id = ?', supplierId));
    return r ? mapRow<SupplierBalance>(r) : { supplierId, totalPurchases: 0, totalPaid: 0, outstanding: 0 };
  }
  async listWithBalances(q = '', owingOnly = false): Promise<SupplierWithBalance[]> {
    return mapRows<SupplierWithBalance>((await this.db.all(`
      SELECT s.*, b.total_purchases, b.total_paid, b.outstanding
      FROM suppliers s JOIN v_supplier_balances b ON b.supplier_id = s.id
      WHERE s.deleted_at IS NULL AND (@q = '' OR s.name LIKE '%' || @qLike || '%' ESCAPE '\\'
            OR (@digits <> '' AND REPLACE(REPLACE(COALESCE(s.phone,''),' ',''),'-','') LIKE '%' || @digits || '%'))
        AND (@owing = 0 OR b.outstanding > 0) ORDER BY s.name`, { ...searchBinds(q), owing: owingOnly ? 1 : 0 })));
  }
  async summary(): Promise<{ count: number; owingCount: number; totalPurchases: number; totalPaid: number; outstanding: number }>{
    return mapRow((await this.db.get(`
      SELECT COUNT(*) AS count, COALESCE(SUM(CASE WHEN b.outstanding > 0 THEN 1 ELSE 0 END),0) AS owing_count,
             COALESCE(SUM(b.total_purchases),0) AS total_purchases, COALESCE(SUM(b.total_paid),0) AS total_paid,
             COALESCE(SUM(b.outstanding),0) AS outstanding
      FROM suppliers s JOIN v_supplier_balances b ON b.supplier_id = s.id WHERE s.deleted_at IS NULL`)));
  }
  async getWithBalance(id: number): Promise<SupplierWithBalance | undefined> {
    const r = (await this.db.get(`SELECT s.*, b.total_purchases, b.total_paid, b.outstanding FROM suppliers s JOIN v_supplier_balances b ON b.supplier_id = s.id
                         WHERE s.id = ? AND s.deleted_at IS NULL`, id));
    return r ? mapRow<SupplierWithBalance>(r) : undefined;
  }
  /** Rule 4 helper: services call this before softDelete(). */
  async assertDeletable(supplierId: number): Promise<void> {
    if ((await this.getBalance(supplierId)).outstanding > 0) {
      throw new AppError('SUPPLIER_HAS_DEBT', 'لا يمكن حذف مورد عليه مديونية', 409);
    }
  }
  /** Dashboard: total owed to all suppliers (مستحقات الموردين). */
  async getTotalOutstanding(): Promise<number> {
    return ((await this.db.get(`SELECT COALESCE(SUM(b.outstanding),0) AS n FROM v_supplier_balances b
                       JOIN suppliers s ON s.id = b.supplier_id WHERE s.deleted_at IS NULL`)) as { n: number }).n;
  }
}

export class SupplierPurchaseRepository extends ABaseRepository {
  async create(p: NewSupplierPurchase): Promise<number> {
    await this.requireTx('supplierPurchases.create');
    assertPiastres(p.unitCost, 'unitCost');
    if (!Number.isSafeInteger(p.quantity) || p.quantity <= 0) throw new AppError('VALIDATION_ERROR', 'quantity must be > 0', 422);
    return Number((await this.db.run(`
      INSERT INTO supplier_purchases (supplier_id, item_id, item_name, quantity, unit_cost, total_cost, purchased_at, note)
      VALUES (@supplierId, @itemId, @itemName, @quantity, @unitCost, @total, @purchasedAt, @note)`, {
      supplierId: p.supplierId, itemId: p.itemId ?? null, itemName: p.itemName, quantity: p.quantity, unitCost: p.unitCost,
      total: p.quantity * p.unitCost, purchasedAt: p.purchasedAt ?? nowIso(), note: p.note ?? null,
    })).lastId);
  }
  async getById(id: number): Promise<SupplierPurchase | undefined> {
    const r = (await this.db.get(`SELECT p.*, p.deleted_at AS cancelled_at, p.total_cost - p.paid_amount - p.returned_qty * p.unit_cost AS remaining,
                                p.quantity - p.returned_qty AS returnable_qty, it.kind AS kind
                         FROM supplier_purchases p LEFT JOIN items it ON it.id = p.item_id
                         WHERE p.id = ? AND p.deleted_at IS NULL`, id));
    return r ? mapRow<SupplierPurchase>(r) : undefined;
  }
  /** The same line, cancelled or not: a cancelled line is still in the statement and can be brought back. */
  async getByIdIncludingCancelled(id: number): Promise<SupplierPurchase | undefined> {
    const r = (await this.db.get(`SELECT p.*, p.deleted_at AS cancelled_at, p.total_cost - p.paid_amount - p.returned_qty * p.unit_cost AS remaining,
                                p.quantity - p.returned_qty AS returnable_qty, it.kind AS kind
                         FROM supplier_purchases p LEFT JOIN items it ON it.id = p.item_id
                         WHERE p.id = ?`, id));
    return r ? mapRow<SupplierPurchase>(r) : undefined;
  }
  /** Bring a cancelled line back. Nothing is created: the same row loses its cancellation date. */
  async restore(id: number): Promise<boolean> {
    await this.requireTx('supplierPurchases.restore');
    return (await this.db.run('UPDATE supplier_purchases SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL', id)).changes > 0;
  }
  async softDelete(id: number): Promise<boolean> {
    await this.requireTx('supplierPurchases.softDelete');
    return (await this.db.run('UPDATE supplier_purchases SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL AND paid_amount = 0', nowIso(), id)).changes > 0;
  }
  /** Supplier account statement: every invoice. */
  async listBySupplier(supplierId: number): Promise<SupplierPurchase[]> {
    return mapRows<SupplierPurchase>((await this.db.all(`
      SELECT p.*, p.deleted_at AS cancelled_at, p.total_cost - p.paid_amount - p.returned_qty * p.unit_cost AS remaining,
             p.quantity - p.returned_qty AS returnable_qty, it.brand AS item_brand, it.kind AS kind
      FROM supplier_purchases p LEFT JOIN items it ON it.id = p.item_id
      WHERE p.supplier_id = ? ORDER BY substr(p.purchased_at, 1, 10) DESC, p.created_at DESC, p.id DESC`, supplierId)));
  }
  /** Rule 3: oldest unpaid first. */
  async listOpenOldestFirst(supplierId: number): Promise<SupplierPurchase[]> {
    return mapRows<SupplierPurchase>((await this.db.all(`
      SELECT *, total_cost - paid_amount - returned_qty * unit_cost AS remaining,
             quantity - returned_qty AS returnable_qty FROM supplier_purchases
      WHERE supplier_id = ? AND deleted_at IS NULL AND paid_amount + returned_qty * unit_cost < total_cost
      ORDER BY purchased_at, id`, supplierId)));
  }
}

export class SupplierPaymentRepository extends ABaseRepository {
  async create(supplierId: number, amount: number, note: string | null = null, paidAt: string = nowIso()): Promise<number> {
    await this.requireTx('supplierPayments.create');
    assertPiastres(amount, 'amount');
    return Number((await this.db.run('INSERT INTO supplier_payments (supplier_id, amount, paid_at, note) VALUES (?, ?, ?, ?)', supplierId, amount, paidAt, note)).lastId);
  }
  /** Trigger raises paid_amount; DB rejects anything above total_cost (OVERPAYMENT). */
  async allocate(paymentId: number, purchaseId: number, amount: number): Promise<void> {
    await this.requireTx('supplierPayments.allocate');
    assertPiastres(amount, 'amount');
    (await this.db.run('INSERT INTO supplier_payment_allocations (payment_id, purchase_id, amount) VALUES (?, ?, ?)', paymentId, purchaseId, amount));
  }
  async listBySupplier(supplierId: number): Promise<SupplierPayment[]> {
    return mapRows<SupplierPayment>((await this.db.all('SELECT * FROM supplier_payments WHERE supplier_id = ? ORDER BY substr(paid_at, 1, 10) DESC, created_at DESC, id DESC', supplierId)));
  }
  async listAllocations(paymentId: number): Promise<SupplierPaymentAllocation[]> {
    return mapRows<SupplierPaymentAllocation>((await this.db.all('SELECT * FROM supplier_payment_allocations WHERE payment_id = ?', paymentId)));
  }
}

/** Returns to the supplier (append-only, migration 061). Always tied to the invoice LINE it came from. */
export class SupplierReturnRepository extends ABaseRepository {
  async create(r: NewSupplierReturn): Promise<number> {
    await this.requireTx('supplierReturns.create');
    assertPiastres(r.unitCost, 'unitCost');
    if (!Number.isSafeInteger(r.quantity) || r.quantity <= 0) throw new AppError('VALIDATION_ERROR', 'quantity must be > 0', 422);
    return Number((await this.db.run(`
      INSERT INTO supplier_returns (supplier_id, purchase_id, item_id, item_name, quantity, unit_cost, total_cost, reason, returned_at, note)
      VALUES (@supplierId, @purchaseId, @itemId, @itemName, @quantity, @unitCost, @total, @reason, @returnedAt, @note)`, {
      supplierId: r.supplierId, purchaseId: r.purchaseId, itemId: r.itemId ?? null, itemName: r.itemName, quantity: r.quantity,
      unitCost: r.unitCost, total: r.quantity * r.unitCost, reason: r.reason, returnedAt: r.returnedAt ?? nowIso(), note: r.note ?? null,
    })).lastId);
  }
  async getById(id: number): Promise<SupplierReturn | undefined> {
    const r = (await this.db.get('SELECT * FROM supplier_returns WHERE id = ? AND deleted_at IS NULL', id));
    return r ? mapRow<SupplierReturn>(r) : undefined;
  }
  async listBySupplier(supplierId: number): Promise<SupplierReturn[]> {
    return mapRows<SupplierReturn>((await this.db.all('SELECT * FROM supplier_returns WHERE supplier_id = ? AND deleted_at IS NULL ORDER BY substr(returned_at, 1, 10) DESC, created_at DESC, id DESC', supplierId)));
  }
  async listByPurchase(purchaseId: number): Promise<SupplierReturn[]> {
    return mapRows<SupplierReturn>((await this.db.all('SELECT * FROM supplier_returns WHERE purchase_id = ? AND deleted_at IS NULL ORDER BY id', purchaseId)));
  }
  async countByPurchase(purchaseId: number): Promise<number> {
    return ((await this.db.get('SELECT COUNT(*) AS n FROM supplier_returns WHERE purchase_id = ? AND deleted_at IS NULL', purchaseId)) as { n: number }).n;
  }
}
