import { AppError } from '../../core/errors';
import type { AsyncTxManager } from '../../core/database/adb';
import type { Piastres } from '../../core/utils/money';
import type { FundSource } from '../../../../shared/types/treasury';
import type { TreasuryService } from '../treasury/treasury.service';
import type { CategoryRepository, DeviceModelRepository, ItemRepository, StockMovementRepository } from './inventory.repository';
import type {
  CashPurchaseInput, Category, CreateItemInput, DeviceModel, Item, ItemListParams, ItemSearchParams, ItemSearchResult,
  StockAlert, StockMovement, StockStats, ToolListParams, ToolRow, ToolStats, UpdateItemInput,
} from './types';
import { cairoMonthRange } from '../treasury/monthRange';

/** Item fields as the API receives them: compatible models arrive as NAMES (created on the fly), not ids. */
export type ItemApiInput = Omit<CreateItemInput, 'compatibleModelIds'> & { compatibleModels?: string[]; openingQuantity?: number };
export type ItemApiPatch = Omit<UpdateItemInput, 'compatibleModelIds'> & { compatibleModels?: string[] };

const NOT_FOUND = () => new AppError('NOT_FOUND', 'الصنف غير موجود', 404);

export class InventoryService {
  constructor(
    private readonly items: ItemRepository,
    private readonly stock: StockMovementRepository,
    private readonly categories: CategoryRepository,
    private readonly tx: AsyncTxManager,
    private readonly treasury: Pick<TreasuryService, 'postStockPurchase' | 'ensureDrawerCovers'>,
    private readonly models: DeviceModelRepository,
  ) {}

  // ---- used by the part picker (GET /inventory/items/search, /categories) -------------------------
  async search(p: ItemSearchParams): Promise<ItemSearchResult[]>{ return await this.items.search(p); }
  async listCategories(): Promise<Category[]>{ return await this.categories.listActive(); }

  // ---- items ---------------------------------------------------------------------------------------
  async list(p: ItemListParams): Promise<{ rows: Item[]; total: number }>{ return await this.items.list(p); }

  async getItem(id: number): Promise<Item> {
    const it = await this.items.getById(id);
    if (!it) throw NOT_FOUND();
    return it;
  }

  async create(input: ItemApiInput): Promise<Item> {
    const id = await this.tx.run(async () => {
      await this.assertCategory(input.categoryId);
      await this.assertCodeFree(input.internalCode);
      const { compatibleModels, openingQuantity, ...rest } = input;
      const itemId = await this.items.create({ ...rest, compatibleModelIds: await this.models.resolveMany(compatibleModels ?? []) });
      if (openingQuantity && openingQuantity > 0) {
        await this.stock.append({ itemId, changeQty: openingQuantity, reason: 'opening_balance', priceAtTime: input.purchasePrice, refType: null, refId: null, note: null });
      }
      return itemId;
    });
    return await this.getItem(id);
  }

  async update(id: number, patch: ItemApiPatch): Promise<Item> {
    await this.tx.run(async () => {
      if (!await this.items.getById(id, false)) throw NOT_FOUND();
      if (patch.categoryId !== undefined) await this.assertCategory(patch.categoryId);
      if (patch.internalCode) await this.assertCodeFree(patch.internalCode, id);
      const { compatibleModels, ...rest } = patch;
      await this.items.update(id, { ...rest, ...(compatibleModels ? { compatibleModelIds: await this.models.resolveMany(compatibleModels) } : {}) });
    });
    return await this.getItem(id);
  }

  async remove(id: number): Promise<void> {
    await this.tx.run(async () => {
      if (!await this.items.softDelete(id)) throw NOT_FOUND();
    });
  }

  /** Stocktaking: the user types the REAL quantity; the service books the difference as an 'adjustment' movement. */
  async adjust(id: number, a: { newQuantity: number; note?: string | null }): Promise<Item> {
    await this.tx.run(async () => {
      const it = await this.items.getById(id, false);
      if (!it) throw NOT_FOUND();
      const diff = a.newQuantity - it.quantity;
      if (diff === 0) throw new AppError('VALIDATION_ERROR', 'الكمية الجديدة مساوية للكمية الحالية', 422);
      // the row carries what he counted and what the book said when he counted it (migration 044): a count is absolute and
      // only means anything against that book, so the other device can tell whether it still holds
      await this.stock.append({ itemId: id, changeQty: diff, reason: 'adjustment', priceAtTime: it.purchasePrice, refType: null, refId: null, note: a.note ?? null, countedQty: a.newQuantity, bookQty: it.quantity });
    });
    return await this.getItem(id);
  }

  /** Rule 2a: stock bought straight from capital (no supplier). One transaction: stock movement + capital row. */
  async purchaseFromCapital(id: number, a: { quantity: number; unitCost: Piastres; updatePurchasePrice: boolean; note?: string | null; fundFrom?: FundSource }): Promise<Item> {
    await this.tx.run(async () => {
      if (!await this.items.getById(id, false)) throw NOT_FOUND();
      const movementId = await this.stock.append({
        itemId: id, changeQty: a.quantity, reason: 'purchase_receipt', priceAtTime: a.unitCost, refType: null, refId: null, note: a.note ?? null,
      });
      const total = a.quantity * a.unitCost;
      if (total > 0) {
        await this.treasury.ensureDrawerCovers(total, a.fundFrom, 'شراء مخزون');
        await this.treasury.postStockPurchase({ stockMovementId: movementId, amount: total, note: a.note ?? null });
      }
      if (a.updatePurchasePrice) await this.items.update(id, { purchasePrice: a.unitCost });
    });
    return await this.getItem(id);
  }

  async movements(id: number, page: number, pageSize: number): Promise<{ rows: StockMovement[]; total: number }>{
    if (!await this.items.getById(id, false)) throw NOT_FOUND();
    return { rows: await this.stock.listByItem(id, pageSize, (page - 1) * pageSize), total: await this.stock.countByItem(id) };
  }

  async stats(): Promise<StockStats>{ return await this.items.getStockStats(); }

  // ---- «الأدوات» section (tools + consumables: they live beside the stock, never inside it) ----------
  async tools(p: ToolListParams): Promise<{ rows: ToolRow[]; total: number }> { return await this.items.toolsList(p); }
  async toolsStats(now: Date = new Date()): Promise<ToolStats> { return await this.items.toolsStats(cairoMonthRange(now).from); }
  async toolsValue(): Promise<number> { return await this.items.toolsValue(); }
  async toolsCategoryId(): Promise<number | null> { return await this.items.toolsCategoryId(); }
  /** The row with this name and kind, if the shop already has it (a cash purchase or an invoice line goes onto it). */
  async findByNameAndKind(name: string, kind: 'tool' | 'consumable' | 'part'): Promise<{ id: number; purchasePrice: number } | undefined> {
    return await this.items.findByNameAndKind(name, kind);
  }

  /** A tool or consumable bought from OUTSIDE the suppliers and paid out of the drawer: item + stock + drawer in one transaction. */
  async cashPurchase(a: CashPurchaseInput): Promise<Item> {
    const id = await this.tx.run(async () => {
      if (a.kind === 'part') throw new AppError('VALIDATION_ERROR', 'الشراء النقدي هنا للأدوات والمستلزمات فقط', 422);
      // The same name and kind is the same tool: the quantity goes onto that row instead of opening a second one.
      const existing = await this.items.findByNameAndKind(a.name, a.kind);
      const categoryId = existing ? null : (a.categoryId ?? await this.items.toolsCategoryId());
      if (!existing && !categoryId) throw new AppError('VALIDATION_ERROR', 'لا يوجد تصنيف متاح للأدوات', 422);
      const itemId = existing ? existing.id : await this.items.create({
        name: a.name, categoryId: categoryId as number, kind: a.kind, purchasePrice: a.unitCost, sellPrice: 0, minQuantity: a.minQuantity ?? 1,
        condition: 'new', notes: a.boughtFrom ? `اشتريت من: ${a.boughtFrom}` : null, compatibleModelIds: [],
      });
      // the price follows the latest purchase, so the row shows what he actually pays now
      if (existing && existing.purchasePrice !== a.unitCost) await this.items.update(itemId, { purchasePrice: a.unitCost });
      const movementId = await this.stock.append({
        itemId, changeQty: a.quantity, reason: 'purchase_receipt', priceAtTime: a.unitCost, refType: null, refId: null,
        note: a.note ?? (a.boughtFrom ? `شراء من ${a.boughtFrom}` : null), ...(a.purchasedAt ? { createdAt: a.purchasedAt } : {}),
      });
      const total = a.quantity * a.unitCost;
      if (total > 0) {
        await this.treasury.ensureDrawerCovers(total, a.fundFrom, 'شراء أدوات');
        await this.treasury.postStockPurchase({ stockMovementId: movementId, amount: total, note: a.boughtFrom ? `شراء ${a.name} من ${a.boughtFrom}` : `شراء ${a.name}` });
      }
      return itemId;
    });
    return await this.getItem(id);
  }

  /** A return to the supplier takes the quantity back off the shelf (the money side is supplier_returns). */
  async returnToSupplier(a: { itemId: number; quantity: number; unitCost: Piastres; purchaseId: number; note?: string | null }): Promise<number> {
    return await this.stock.append({
      itemId: a.itemId, changeQty: -a.quantity, reason: 'adjustment', priceAtTime: a.unitCost,
      refType: 'supplier_purchase', refId: a.purchaseId, note: a.note ?? 'مرتجع للمورد',
    });
  }
  async alerts(): Promise<StockAlert[]>{ return await this.items.getStockAlerts(); }
  async brands(): Promise<string[]>{ return await this.items.distinctBrands(); }
  async suggestModels(q: string, limit: number): Promise<DeviceModel[]>{ return await this.models.suggest(q, limit); }

  // ---- categories ----------------------------------------------------------------------------------
  async createCategory(name: string, isScreen: boolean): Promise<Category> {
    return await this.tx.run(async () => {
      if (await this.categories.existsByName(name)) throw new AppError('CONFLICT', 'يوجد تصنيف بهذا الاسم', 409);
      return (await this.categories.getById(await this.categories.create(name, isScreen)))!;
    });
  }

  async renameCategory(id: number, name: string): Promise<Category> {
    return await this.tx.run(async () => {
      if (!await this.categories.getById(id)) throw new AppError('NOT_FOUND', 'التصنيف غير موجود', 404);
      if (await this.categories.existsByName(name, id)) throw new AppError('CONFLICT', 'يوجد تصنيف بهذا الاسم', 409);
      await this.categories.rename(id, name);
      await this.items.rebuildAllSearchText();   // the category name is part of every item's search text
      return (await this.categories.getById(id))!;
    });
  }

  async removeCategory(id: number): Promise<void> {
    await this.tx.run(async () => {
      const c = await this.categories.getById(id);
      if (!c) throw new AppError('NOT_FOUND', 'التصنيف غير موجود', 404);
      if (c.isSystem) throw new AppError('CONFLICT', 'لا يمكن حذف تصنيف أساسي', 409);
      const n = await this.categories.countLiveItems(id);
      if (n > 0) throw new AppError('CONFLICT', `لا يمكن حذف تصنيف يحتوي على ${n} صنف`, 409);
      await this.categories.deactivate(id);
    });
  }

  // ---- helpers -------------------------------------------------------------------------------------
  private async assertCategory(id: number): Promise<void> {
    const c = await this.categories.getById(id);
    if (!c || !c.isActive) throw new AppError('VALIDATION_ERROR', 'التصنيف غير موجود', 422);
  }
  private async assertCodeFree(code: string | null | undefined, exceptId?: number): Promise<void> {
    if (code && await this.items.codeTaken(code, exceptId)) throw new AppError('CONFLICT', 'الكود الداخلي مستخدم لصنف آخر', 409);
  }

  // ---- used by the repairs workflow (through DevicesService ports) --------------------------------

  async getPartsForRepair(itemIds: number[]): Promise<Array<{ id: number; name: string; quantity: number; sellPrice: Piastres; purchasePrice: Piastres; kind: 'part' | 'tool' | 'consumable' }>>{
    const out = [];
    for (const id of itemIds) {
      const it = await this.items.getById(id, false);            // live items only
      if (it) out.push({ id: it.id, name: it.name, quantity: it.quantity, sellPrice: it.sellPrice, purchasePrice: it.purchasePrice, kind: it.kind });
    }
    return out;
  }

  /** price_at_time on the movement = wholesale cost at that moment (the same snapshot stored on the repair line). */
  async consumeForRepair(repairId: number, lines: Array<{ itemId: number; quantity: number; costAtTime: Piastres }>): Promise<void> {
    for (const l of lines) {
      await this.stock.append({ itemId: l.itemId, changeQty: -l.quantity, reason: 'repair_usage', priceAtTime: l.costAtTime, refType: 'repair', refId: repairId, note: null });
    }
  }

  async returnFromRepair(repairId: number, lines: Array<{ itemId: number; quantity: number; costAtTime: Piastres }>, note?: string): Promise<void> {
    for (const l of lines) {
      await this.stock.append({ itemId: l.itemId, changeQty: l.quantity, reason: 'repair_return', priceAtTime: l.costAtTime, refType: 'repair', refId: repairId, note: note ?? null });
    }
  }

  /** Undo the stock of a deleted supplier invoice (negative 'adjustment' tied to the purchase). Fails with INSUFFICIENT_STOCK if it was already used. */
  async reversePurchase(a: { itemId: number; quantity: number; unitCost: Piastres; purchaseId: number }): Promise<number> {
    return await this.stock.append({
      itemId: a.itemId, changeQty: -a.quantity, reason: 'adjustment', priceAtTime: a.unitCost,
      refType: 'supplier_purchase', refId: a.purchaseId, note: 'إلغاء فاتورة مورد',
    });
  }

  // ---- FROZEN CONTRACT (used by the suppliers section; keep this signature) ----

  /** Stock arriving from a supplier purchase line. Must run inside a transaction. Returns the stock_movement id. */
  async receivePurchase(a: { itemId: number; quantity: number; unitCost: Piastres; purchaseId: number; note?: string | null }): Promise<number> {
    return await this.stock.append({
      itemId: a.itemId, changeQty: a.quantity, reason: 'purchase_receipt', priceAtTime: a.unitCost,
      refType: 'supplier_purchase', refId: a.purchaseId, note: a.note ?? null,
    });
  }
}
