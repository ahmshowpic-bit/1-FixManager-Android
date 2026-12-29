import { AppError } from '../../core/errors';
import { ABaseRepository, mapRow, mapRows } from '../../core/database/abaseRepository';
import type { DbCapabilities } from '../../core/database/connection';
import type { ADb } from '../../core/database/adb';
import type { ItemKind } from '../../../../shared/types/enums';
import { nowIso } from '../../core/utils/dates';
import { assertPiastres } from '../../core/utils/money';
import { buildSearchText, normalizeSearch, queryTokens } from '../../core/utils/search';
import type {
  Category, CreateItemInput, DeviceModel, Item, ItemListParams, ItemSearchParams, ItemSearchResult,
  NewStockMovement, StockAlert, StockMovement, StockStats, ToolListParams, ToolRow, ToolStats, UpdateItemInput,
} from './types';

const CAT_BOOLS = ['isScreen', 'isSystem', 'isActive'] as const;

export class CategoryRepository extends ABaseRepository {
  async listActive(): Promise<Category[]> {
    return mapRows<Category>((await this.db.all('SELECT * FROM categories WHERE is_active = 1 ORDER BY sort_order, name')), CAT_BOOLS);
  }
  async getById(id: number): Promise<Category | undefined> {
    const r = (await this.db.get('SELECT * FROM categories WHERE id = ?', id));
    return r ? mapRow<Category>(r, CAT_BOOLS) : undefined;
  }
  async create(name: string, isScreen = false): Promise<number> {
    const max = ((await this.db.get(`SELECT COALESCE(MAX(sort_order),0) AS m FROM categories WHERE sort_order < 999`)) as { m: number }).m;
    return Number((await this.db.run('INSERT INTO categories (name, is_screen, sort_order) VALUES (?, ?, ?)', name.trim(), isScreen ? 1 : 0, max + 10)).lastId);
  }
  /** Caller must run ItemRepository.rebuildAllSearchText() afterwards (category name is part of search_text). */
  async rename(id: number, name: string): Promise<boolean> {
    return (await this.db.run('UPDATE categories SET name = ? WHERE id = ?', name.trim(), id)).changes > 0;
  }
  async deactivate(id: number): Promise<boolean> {
    return (await this.db.run('UPDATE categories SET is_active = 0 WHERE id = ? AND is_system = 0', id)).changes > 0;
  }
  async existsByName(name: string, exceptId?: number): Promise<boolean> {
    return !!(await this.db.get('SELECT 1 FROM categories WHERE lower(name) = lower(?) AND (? IS NULL OR id <> ?)', name.trim(), exceptId ?? null, exceptId ?? null));
  }
  async countLiveItems(id: number): Promise<number> {
    return ((await this.db.get('SELECT COUNT(*) AS n FROM items WHERE category_id = ? AND deleted_at IS NULL', id)) as { n: number }).n;
  }
}

export class DeviceModelRepository extends ABaseRepository {
  /** "A 12" and "a12" resolve to the same row (unique name_norm). */
  async findOrCreate(name: string, brand: string | null = null): Promise<number> {
    await this.requireTx('deviceModels.findOrCreate');
    const norm = normalizeSearch(name);
    if (!norm) throw new AppError('VALIDATION_ERROR', 'Empty model name', 422);
    const row = (await this.db.get('SELECT id FROM device_models WHERE name_norm = ?', norm)) as { id: number } | undefined;
    if (row) return row.id;
    return Number((await this.db.run('INSERT INTO device_models (name, name_norm, brand) VALUES (?, ?, ?)', name.trim(), norm, brand)).lastId);
  }
  async resolveMany(names: string[]): Promise<number[]> {
    const out: number[] = []; for (const n of names) out.push(await this.findOrCreate(n)); return [...new Set(out)];
  }
  /** Autocomplete for the "compatible with" field. */
  async suggest(q: string, limit = 20): Promise<DeviceModel[]> {
    const t = normalizeSearch(q);
    return mapRows<DeviceModel>((await this.db.all(`SELECT * FROM device_models WHERE name_norm LIKE '%' || ? || '%' ORDER BY name_norm LIMIT ?`, t, limit)));
  }
  async getById(id: number): Promise<DeviceModel | undefined> {
    const r = (await this.db.get('SELECT * FROM device_models WHERE id = ?', id));
    return r ? mapRow<DeviceModel>(r) : undefined;
  }
  /** Renaming changes search_text of linked items: caller then runs ItemRepository.refreshSearchTextForModel(id). */
  async rename(id: number, name: string): Promise<void> {
    await this.requireTx('deviceModels.rename');
    (await this.db.run('UPDATE device_models SET name = ?, name_norm = ? WHERE id = ?', name.trim(), normalizeSearch(name), id));
  }
}

const ITEM_COLUMNS: Record<string, string> = {
  categoryId: 'category_id', kind: 'kind', brand: 'brand', internalCode: 'internal_code', minQuantity: 'min_quantity',
  purchasePrice: 'purchase_price', sellPrice: 'sell_price', condition: 'condition', origin: 'origin',
  screenType: 'screen_type', hasFrame: 'has_frame', notes: 'notes',
  // name/name_norm handled explicitly; quantity is deliberately NOT updatable here.
};

export class ItemRepository extends ABaseRepository {
  constructor(db: ADb, private readonly caps: Pick<DbCapabilities, 'fts5Trigram'>) { super(db); }

  /** The row a cash purchase or a new invoice line should go onto: the same name and kind is the same item. */
  async findByNameAndKind(name: string, kind: ItemKind): Promise<{ id: number; purchasePrice: number } | undefined> {
    const r = (await this.db.get(`SELECT id, purchase_price AS purchasePrice FROM items
                                  WHERE name_norm = ? AND kind = ? AND deleted_at IS NULL ORDER BY id LIMIT 1`, normalizeSearch(name), kind));
    return r ? mapRow<{ id: number; purchasePrice: number }>(r) : undefined;
  }
  async create(input: CreateItemInput): Promise<number> {
    await this.requireTx('items.create');
    assertPiastres(input.purchasePrice, 'purchasePrice'); assertPiastres(input.sellPrice, 'sellPrice');
    const now = nowIso();
    const info = (await this.db.run(`
      INSERT INTO items (name, name_norm, category_id, kind, brand, internal_code, min_quantity, purchase_price, sell_price,
                         condition, origin, screen_type, has_frame, notes, created_at, updated_at)
      VALUES (@name, @nameNorm, @categoryId, @kind, @brand, @internalCode, @minQuantity, @purchasePrice, @sellPrice,
              @condition, @origin, @screenType, @hasFrame, @notes, @now, @now)`, {
      name: input.name.trim(), nameNorm: normalizeSearch(input.name), categoryId: input.categoryId, kind: input.kind ?? 'part',
      brand: input.brand?.trim() || null, internalCode: input.internalCode?.trim() || null,
      minQuantity: input.minQuantity ?? 1, purchasePrice: input.purchasePrice, sellPrice: input.sellPrice,
      condition: input.condition ?? 'new', origin: input.origin ?? null, screenType: input.screenType ?? null,
      hasFrame: input.hasFrame == null ? null : input.hasFrame ? 1 : 0, notes: input.notes ?? null, now,
    }));
    const id = Number(info.lastId);
    await this.setCompatibleModels(id, input.compatibleModelIds ?? []);
    await this.refreshSearchText(id);
    return id;
  }

  async update(id: number, patch: UpdateItemInput): Promise<boolean> {
    await this.requireTx('items.update');
    if (patch.purchasePrice !== undefined) assertPiastres(patch.purchasePrice, 'purchasePrice');
    if (patch.sellPrice !== undefined) assertPiastres(patch.sellPrice, 'sellPrice');
    const cols = { ...ITEM_COLUMNS, ...(patch.name !== undefined ? { name: 'name', nameNorm: 'name_norm' } : {}) };
    const changed = await this.patchRow('items', id, {
      ...patch,
      name: patch.name?.trim(),
      nameNorm: patch.name !== undefined ? normalizeSearch(patch.name) : undefined,
    }, cols);
    if (patch.compatibleModelIds) await this.setCompatibleModels(id, patch.compatibleModelIds);
    if (changed || patch.compatibleModelIds) await this.refreshSearchText(id);
    return changed;
  }

  async softDelete(id: number): Promise<boolean> {
    await this.requireTx('items.softDelete');
    return (await this.db.run('UPDATE items SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', nowIso(), nowIso(), id)).changes > 0;
  }

  async getById(id: number, withModels = true): Promise<Item | undefined> {
    const r = (await this.db.get(`SELECT i.*, c.name AS category_name FROM items i JOIN categories c ON c.id = i.category_id
                         WHERE i.id = ? AND i.deleted_at IS NULL`, id));
    if (!r) return undefined;
    const item = mapRow<Item>(r, ['hasFrame']);
    if (withModels) {
      item.compatibleModels = mapRows<DeviceModel>((await this.db.all(`
        SELECT m.* FROM item_compatible_models l JOIN device_models m ON m.id = l.device_model_id
        WHERE l.item_id = ? ORDER BY m.name`, id)));
    }
    return item;
  }

  async setCompatibleModels(itemId: number, modelIds: number[]): Promise<void> {
    await this.requireTx('items.setCompatibleModels');
    // The links he removed become tombstones with the time they were removed (the row stays, flagged), so the other device
    // can order them against its own copy instead of seeing them vanish.
    await this.db.run('UPDATE item_compatible_models SET deleted_at = ?, updated_at = ? WHERE item_id = ? AND deleted_at IS NULL', nowIso(), nowIso(), itemId);
    for (const m of modelIds) await this.db.run(`INSERT INTO item_compatible_models (item_id, device_model_id, deleted_at) VALUES (?, ?, NULL)
      ON CONFLICT(item_id, device_model_id) DO UPDATE SET deleted_at = NULL, updated_at = ?`, itemId, m, nowIso());
  }

  /** Rebuilds search_text (name + brand + category + code + compatible models) and name_norm. */
  async refreshSearchText(id: number): Promise<void> {
    const row = (await this.db.get(`SELECT i.name, i.brand, i.internal_code, c.name AS category_name
                           FROM items i JOIN categories c ON c.id = i.category_id WHERE i.id = ?`, id)) as
      { name: string; brand: string | null; internal_code: string | null; category_name: string } | undefined;
    if (!row) return;
    const models = (await this.db.all(`SELECT m.name FROM item_compatible_models l JOIN device_models m ON m.id = l.device_model_id
                              WHERE l.item_id = ?`, id)) as Array<{ name: string }>;
    const text = buildSearchText([row.name, row.brand, row.category_name, row.internal_code, ...models.map((m) => m.name)]);
    (await this.db.run('UPDATE items SET search_text = ?, name_norm = ? WHERE id = ?', text, normalizeSearch(row.name), id));
  }
  async refreshSearchTextForModel(modelId: number): Promise<void> {
    const ids = (await this.db.all('SELECT item_id FROM item_compatible_models WHERE device_model_id = ?', modelId)) as Array<{ item_id: number }>;
    for (const r of ids) await this.refreshSearchText(r.item_id);
  }
  /** After category rename, normalisation changes, or an import. */
  async rebuildAllSearchText(): Promise<number> {
    await this.requireTx('items.rebuildAllSearchText');
    const ids = (await this.db.all('SELECT id FROM items')) as Array<{ id: number }>;
    for (const r of ids) await this.refreshSearchText(r.id);
    return ids.length;
  }

  // ---- search -------------------------------------------------------------------------------

  /** WHERE fragment + params for a free-text query (AND of tokens, any order, case/space/dash-insensitive). */
  private async searchClause(q: string): Promise<{ sql: string; params: unknown[] }>{
    const tokens = queryTokens(q);
    if (!tokens.length) return { sql: '', params: [] };
    const sql: string[] = []; const params: unknown[] = [];
    const long = this.caps.fts5Trigram ? tokens.filter((t) => [...t].length >= 3) : [];
    if (long.length) {   // trigram index handles substrings of >= 3 chars
      sql.push('i.id IN (SELECT rowid FROM items_fts WHERE items_fts MATCH ?)');
      params.push(long.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND '));
    }
    for (const t of tokens.filter((t) => !long.includes(t))) {   // LIKE fallback (short tokens, or no FTS5)
      sql.push(`i.search_text LIKE '%' || ? || '%'`); params.push(t);
    }
    return { sql: ' AND ' + sql.join(' AND '), params };
  }

  /** GET /inventory/items/search — relevance first, then most used, then name. */
  async search(p: ItemSearchParams): Promise<ItemSearchResult[]> {
    const { sql, params } = await this.searchClause(p.q);
    const whole = normalizeSearch(p.q);
    const rows = (await this.db.all(`
      SELECT i.id, i.name, i.category_id, c.name AS category_name, i.kind, i.brand, i.internal_code, i.quantity, i.min_quantity,
             i.sell_price, i.purchase_price, i.screen_type, i.has_frame,
             CASE WHEN i.quantity = 0 THEN 'out' WHEN i.quantity <= i.min_quantity THEN 'low' ELSE 'ok' END AS stock_status
      FROM items i JOIN categories c ON c.id = i.category_id
      WHERE i.deleted_at IS NULL
        AND (@categoryId IS NULL OR i.category_id = @categoryId)
        AND (@inStockOnly = 0 OR i.quantity > 0)
        AND (@kinds IS NULL OR i.kind IN (SELECT value FROM json_each(@kinds)))${sql}
      ORDER BY CASE WHEN i.name_norm = @whole THEN 0
                    WHEN i.name_norm LIKE @whole || '%' THEN 1
                    WHEN i.name_norm LIKE '%' || @whole || '%' THEN 2
                    ELSE 3 END,
               i.usage_count DESC, i.name_norm
      LIMIT @limit`, { categoryId: p.categoryId ?? null, inStockOnly: p.inStockOnly ? 1 : 0, whole,
        kinds: p.kinds?.length ? JSON.stringify(p.kinds) : null, limit: Math.min(p.limit ?? 20, 100) },
      ...params,));
    const found = mapRows<ItemSearchResult>(rows, ['hasFrame']);
    const models = await this.modelsByItem(found.map((i) => i.id));
    for (const it of found) it.compatibleModels = (models.get(it.id) ?? []).map((m) => m.name);
    return found;
  }

  /** Compatible model names per item, for a whole page of items in one query. */
  private async modelsByItem(ids: number[]): Promise<Map<number, DeviceModel[]>> {
    const out = new Map<number, DeviceModel[]>();
    if (!ids.length) return out;
    const rows = (await this.db.all(`SELECT l.item_id AS itemId, m.* FROM item_compatible_models l JOIN device_models m ON m.id = l.device_model_id
                            WHERE l.item_id IN (${ids.map(() => '?').join(',')}) ORDER BY m.name`, ...ids)) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const { itemId, ...rest } = r;
      const m = mapRow<DeviceModel>(rest);
      const arr = out.get(Number(itemId)); if (arr) arr.push(m); else out.set(Number(itemId), [m]);
    }
    return out;
  }

  async list(p: ItemListParams): Promise<{ rows: Item[]; total: number }>{
    const { sql, params } = await this.searchClause(p.q ?? '');
    const where = `i.deleted_at IS NULL AND (@categoryId IS NULL OR i.category_id = @categoryId)
      AND (@status IS NULL OR (CASE WHEN i.quantity = 0 THEN 'out' WHEN i.quantity <= i.min_quantity THEN 'low' ELSE 'ok' END) = @status)
      AND (@kind IS NULL OR (@kind = 'tools' AND i.kind IN ('tool','consumable')) OR i.kind = @kind)${sql}`;
    const named = { categoryId: p.categoryId ?? null, status: p.stockStatus ?? null, kind: p.kind ?? null };
    const total = ((await this.db.get(`SELECT COUNT(*) AS n FROM items i WHERE ${where}`, named, ...params)) as { n: number }).n;
    const rows = (await this.db.all(`SELECT i.*, c.name AS category_name FROM items i JOIN categories c ON c.id = i.category_id
                            WHERE ${where} ORDER BY i.name_norm, i.id LIMIT @limit OFFSET @offset`, { ...named, limit: Math.min(p.limit ?? 50, 500), offset: p.offset ?? 0 }, ...params));
    const items = mapRows<Item>(rows, ['hasFrame']);
    const models = await this.modelsByItem(items.map((i) => i.id));
    for (const it of items) it.compatibleModels = models.get(it.id) ?? [];
    return { rows: items, total };
  }

  async codeTaken(code: string, exceptId?: number): Promise<boolean> {
    return !!(await this.db.get('SELECT 1 FROM items WHERE internal_code = ? AND deleted_at IS NULL AND (? IS NULL OR id <> ?)', code.trim(), exceptId ?? null, exceptId ?? null));
  }

  async distinctBrands(): Promise<string[]> {
    return ((await this.db.all('SELECT DISTINCT brand FROM items WHERE deleted_at IS NULL AND brand IS NOT NULL ORDER BY brand')) as Array<{ brand: string }>).map((r) => r.brand);
  }

  // ---- dashboard numbers (inventory part) ----------------------------------------------------

  async getStockStats(): Promise<StockStats> {
    return mapRow<StockStats>((await this.db.get(`
      SELECT COUNT(*)                                                        AS distinct_items,
             COALESCE(SUM(i.quantity), 0)                                    AS total_pieces,
             COALESCE(SUM(i.quantity * i.purchase_price), 0)                 AS inventory_value,
             COALESCE(SUM(i.quantity = 0), 0)                                AS out_of_stock,
             COALESCE(SUM(i.quantity > 0 AND i.quantity <= i.min_quantity), 0) AS low_stock,
             COALESCE(SUM(CASE WHEN c.is_screen = 1 THEN i.quantity END), 0) AS screen_pieces,
             COALESCE(SUM(c.is_screen = 1), 0)                               AS screen_models
      FROM items i JOIN categories c ON c.id = i.category_id
      WHERE i.deleted_at IS NULL AND i.kind = 'part'`)));
  }

  async getStockAlerts(limit = 50): Promise<StockAlert[]> {
    return mapRows<StockAlert>((await this.db.all(`
      SELECT v.item_id, v.name, i.brand, v.quantity, v.min_quantity, v.stock_status FROM v_item_stock_status v JOIN items i ON i.id = v.item_id
      WHERE v.stock_status <> 'ok' AND i.kind = 'part' ORDER BY v.quantity, v.name LIMIT ?`, limit)));
  }

  // ---- «الأدوات» section (tools + consumables, with where each one came from) -----------------------

  /** One row per tool/consumable with the source of its LAST purchase: a supplier invoice line, or a cash purchase from outside. */
  async toolsList(p: ToolListParams): Promise<{ rows: ToolRow[]; total: number }> {
    const { sql, params } = await this.searchClause(p.q);
    const where = `i.deleted_at IS NULL AND i.kind IN ('tool','consumable')
      AND (@type IS NULL
           OR (@type IN ('tool','consumable') AND i.kind = @type)
           OR (@type = 'low' AND i.quantity <= i.min_quantity))${sql}`;
    const named = { type: p.type === 'all' ? null : p.type };
    const total = ((await this.db.get(`SELECT COUNT(*) AS n FROM items i WHERE ${where}`, named, ...params)) as { n: number }).n;
    const rows = (await this.db.all(`
      WITH last_sup AS (
        SELECT p.item_id AS item_id, p.supplier_id, s.name AS supplier_name, p.purchased_at, p.quantity,
               ROW_NUMBER() OVER (PARTITION BY p.item_id ORDER BY p.purchased_at DESC, p.id DESC) AS rn
        FROM supplier_purchases p JOIN suppliers s ON s.id = p.supplier_id
        WHERE p.item_id IS NOT NULL AND p.deleted_at IS NULL),
      last_cash AS (
        SELECT m.item_id AS item_id, m.created_at AS purchased_at, m.change_qty AS quantity,
               ROW_NUMBER() OVER (PARTITION BY m.item_id ORDER BY m.created_at DESC, m.id DESC) AS rn
        FROM stock_movements m WHERE m.reason = 'purchase_receipt' AND m.ref_type IS NULL)
      SELECT i.id, i.name, i.kind, i.brand, i.category_id, c.name AS category_name, i.quantity, i.min_quantity,
             i.purchase_price, i.updated_at,
             ls.supplier_id AS last_supplier_id, ls.supplier_name AS last_supplier_name, ls.purchased_at AS sup_at, ls.quantity AS sup_qty,
             lc.purchased_at AS cash_at, lc.quantity AS cash_qty
      FROM items i JOIN categories c ON c.id = i.category_id
      LEFT JOIN last_sup ls ON ls.item_id = i.id AND ls.rn = 1
      LEFT JOIN last_cash lc ON lc.item_id = i.id AND lc.rn = 1
      WHERE ${where}
      ORDER BY i.name_norm LIMIT @limit OFFSET @offset`, { ...named, limit: Math.min(p.limit, 500), offset: p.offset }, ...params)) as Array<Record<string, unknown>>;
    return { rows: rows.map((r) => {
      const supAt = r.sup_at as string | null, cashAt = r.cash_at as string | null;
      const fromSupplier = supAt !== null && (cashAt === null || supAt >= cashAt);
      return {
        id: Number(r.id), name: String(r.name), kind: r.kind as ToolRow['kind'], brand: (r.brand as string | null) ?? null,
        categoryId: Number(r.category_id), categoryName: String(r.category_name), quantity: Number(r.quantity),
        minQuantity: Number(r.min_quantity), purchasePrice: Number(r.purchase_price), updatedAt: String(r.updated_at),
        lastSource: fromSupplier ? 'supplier' : cashAt !== null ? 'cash' : null,
        lastSupplierId: fromSupplier ? Number(r.last_supplier_id) : null,
        lastSupplierName: fromSupplier ? (r.last_supplier_name as string) : null,
        lastPurchaseAt: fromSupplier ? supAt : cashAt,
        lastPurchaseQty: fromSupplier ? Number(r.sup_qty) : cashAt !== null ? Math.abs(Number(r.cash_qty)) : null,
      } satisfies ToolRow;
    }), total };
  }

  /** The four counters of the tools screen; the month's purchases come from the invoice lines plus the cash movements. */
  async toolsStats(monthStart: string): Promise<ToolStats> {
    const counts = mapRow<ToolStats>((await this.db.get(`
      SELECT COALESCE(SUM(i.kind = 'tool'), 0)       AS tools_count,
             COALESCE(SUM(i.kind = 'consumable'), 0) AS consumables_count,
             COALESCE(SUM(i.quantity <= i.min_quantity), 0) AS running_low,
             COALESCE(SUM(i.quantity = 0), 0)        AS finished,
             COALESCE(SUM(i.quantity), 0)            AS total_pieces,
             COALESCE(SUM(i.quantity * i.purchase_price), 0) AS total_value
      FROM items i WHERE i.deleted_at IS NULL AND i.kind IN ('tool','consumable')`)));
    const spentSup = ((await this.db.get(`
      SELECT COALESCE(SUM(p.total_cost), 0) AS n FROM supplier_purchases p
      JOIN items i ON i.id = p.item_id
      WHERE p.deleted_at IS NULL AND i.deleted_at IS NULL AND i.kind IN ('tool','consumable') AND p.purchased_at >= ?`, monthStart)) as { n: number }).n;
    const spentCash = ((await this.db.get(`
      SELECT COALESCE(SUM(m.change_qty * COALESCE(m.price_at_time, 0)), 0) AS n FROM stock_movements m
      JOIN items i ON i.id = m.item_id
      WHERE m.reason = 'purchase_receipt' AND m.ref_type IS NULL AND m.change_qty > 0
        AND i.deleted_at IS NULL AND i.kind IN ('tool','consumable') AND m.created_at >= ?`, monthStart)) as { n: number }).n;
    return { ...counts, monthPurchases: spentSup + spentCash };
  }

  /** Value of the tools and consumables the shop holds, at cost (kept OUT of the stock value). */
  async toolsValue(): Promise<number> {
    return ((await this.db.get(`SELECT COALESCE(SUM(i.quantity * i.purchase_price), 0) AS n FROM items i
                       WHERE i.deleted_at IS NULL AND i.kind IN ('tool','consumable')`)) as { n: number }).n;
  }

  /** The category a new tool/consumable goes into when the caller does not name one. */
  async toolsCategoryId(): Promise<number | null> {
    const r = (await this.db.get(`SELECT id FROM categories WHERE is_active = 1 ORDER BY (name = 'أدوات ومستلزمات') DESC, sort_order DESC LIMIT 1`)) as { id: number } | undefined;
    return r ? r.id : null;
  }
}

export class StockMovementRepository extends ABaseRepository {
  /** Appends to the ledger. items.quantity is updated by trigger; negative stock aborts the transaction. */
  async append(m: NewStockMovement): Promise<number> {
    await this.requireTx('stockMovements.append');
    if (!Number.isSafeInteger(m.changeQty) || m.changeQty === 0) throw new AppError('VALIDATION_ERROR', 'changeQty must be a non-zero integer', 422);
    if (m.priceAtTime != null) assertPiastres(m.priceAtTime, 'priceAtTime');
    return Number((await this.db.run(`
      INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time, ref_type, ref_id, note, created_at, counted_qty, book_qty)
      VALUES (@itemId, @changeQty, @reason, @priceAtTime, @refType, @refId, @note, @createdAt, @countedQty, @bookQty)`, {
      itemId: m.itemId, changeQty: m.changeQty, reason: m.reason, priceAtTime: m.priceAtTime ?? null,
      refType: m.refType ?? null, refId: m.refId ?? null, note: m.note ?? null, createdAt: m.createdAt ?? nowIso(),
      countedQty: m.countedQty ?? null, bookQty: m.bookQty ?? null,
    })).lastId);
  }
  async countByItem(itemId: number): Promise<number> {
    return ((await this.db.get('SELECT COUNT(*) AS n FROM stock_movements WHERE item_id = ?', itemId)) as { n: number }).n;
  }
  async listByItem(itemId: number, limit = 100, offset = 0): Promise<StockMovement[]> {
    return mapRows<StockMovement>((await this.db.all('SELECT * FROM stock_movements WHERE item_id = ? ORDER BY id DESC LIMIT ? OFFSET ?', itemId, limit, offset)));
  }
  async listByRef(refType: string, refId: number): Promise<StockMovement[]> {
    return mapRows<StockMovement>((await this.db.all('SELECT * FROM stock_movements WHERE ref_type = ? AND ref_id = ? ORDER BY id', refType, refId)));
  }
  /** Integrity check: cached items.quantity must equal the ledger sum. Expected result: []. */
  async findDrift(): Promise<Array<{ itemId: number; cached: number; ledger: number }>>{
    return mapRows((await this.db.all(`
      SELECT i.id AS item_id, i.quantity AS cached, COALESCE(SUM(m.change_qty), 0) AS ledger
      FROM items i LEFT JOIN stock_movements m ON m.item_id = i.id
      GROUP BY i.id HAVING cached <> ledger`)));
  }
}
