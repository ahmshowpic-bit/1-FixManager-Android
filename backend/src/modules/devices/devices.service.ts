import { AppError } from '../../core/errors';
import type { AsyncTxManager } from '../../core/database/adb';
import { nowIso } from '../../core/utils/dates';
import { formatEgp, type Piastres } from '../../core/utils/money';
import type { RepairStatus } from '../../../../shared/types/enums';
import { deviceCodeCandidates, deviceCodeNumber, displayDeviceCode, latinDigits, LEGACY_PREFIX, type DeviceCodePrefix } from '../../../../shared/deviceCode';
import type { CustomerPort, InventoryPort, PartLine, TreasuryPort } from './devices.ports';
import type { ConvertQuickBody, CreateRepairBody, PartLineBody, QuickRepairBody, UpdateInfoBody, UpdatePricingBody } from './devices.schema';
import type {
  MergeDuplicateResult, RemoveRepairResult, RepairDetails, RepairItem, RepairItemLine, RepairListParams, RepairListRow, RepairSummary, Result, Warning,
} from './types';
import type {
  QuickRequestRepository, RepairItemRepository, RepairPaymentRepository, RepairRepository, RepairStatusHistoryRepository,
} from './devices.repository';
import type { DuplicateRepository } from './duplicate.repository';

export interface DevicesDeps {
  tx: AsyncTxManager;
  duplicates: DuplicateRepository;
  /** The prefix this platform stamps on NEW repairs (MB on Android, PC on Windows). */
  codePrefix: DeviceCodePrefix;
  repairs: RepairRepository; repairItems: RepairItemRepository;
  payments: RepairPaymentRepository; history: RepairStatusHistoryRepository; quickRequests: QuickRequestRepository;
  inventory: InventoryPort; treasury: TreasuryPort; customers: CustomerPort;
}

/** The customer of a «طياري» whose name was not given. */
export const QUICK_CUSTOMER_NAME = 'عميل طياري';

interface PreparedPart { itemId: number; itemName: string; quantity: number; priceAtTime: Piastres; costAtTime: Piastres }

export { latinDigits };

/** The device number a search text stands for ("25", "mb 25", "DV-0025"); undefined when it is not a code. */
export function codeNumberOf(q: string): number | undefined {
  return deviceCodeNumber(q) ?? undefined;
}

/**
 * Business logic of the repair workshop. Every public method that writes runs inside ONE transaction, so a repair,
 * its parts, the stock movements, the payments and the capital/profit rows either all exist or none do.
 * Other modules are reached only through ports (see devices.ports.ts).
 */
/** No price yet: no parts, no labor, no discount. Only such a job may hold a deposit above its (zero) total. */
const isUnpriced = (r: { partsTotal: number; laborCost: number; discount: number }): boolean => r.partsTotal === 0 && r.laborCost === 0 && r.discount === 0;

export class DevicesService {
  constructor(private readonly d: DevicesDeps) {}

  // =========================================================== reads
  async list(p: RepairListParams): Promise<{ rows: RepairListRow[]; total: number }>{
    const q = latinDigits((p.q ?? '').trim());
    const customerIds = q ? await this.d.customers.searchIds(q, 200) : undefined;
    const { rows, total } = await this.d.repairs.list({ ...p, q, customerIds, codeNumber: codeNumberOf(q) });
    const names = await this.d.customers.getMany([...new Set(rows.map((r) => r.customerId))]);
    return { rows: rows.map((r) => ({ ...r, customer: names.get(r.customerId) ?? null })), total };
  }

  async summary(): Promise<RepairSummary> {
    return { ...(await this.d.repairs.getStats()), byStatus: await this.d.repairs.countByStatus() };
  }

  async getDetails(id: number): Promise<RepairDetails>{ return await this.loadDetails(id); }

  async getByCode(code: string): Promise<RepairDetails> {
    // storage keeps the DV-#### shape, so a lookup tries that first and still accepts MB-/PC- rows from another device
    const candidates = deviceCodeCandidates(code, LEGACY_PREFIX);
    const normalized = displayDeviceCode(candidates[0] ?? '', this.d.codePrefix);
    const r = await this.d.repairs.getByDeviceCode(candidates);
    if (!r) {
      throw new AppError('NOT_FOUND', await this.d.repairs.isDeletedCode(candidates) ? `العملية ${normalized} محذوفة.` : `لا يوجد جهاز بالرقم ${normalized}.`, 404);
    }
    return await this.loadDetails(r.id);
  }

  // =========================================================== create
  async create(input: CreateRepairBody): Promise<Result<RepairDetails>> {
    return await this.d.tx.run(async () => {
      const warnings: Warning[] = [];
      const customer = await this.d.customers.resolve(input.customer);
      const parts = await this.prepareParts(input.parts);
      const partsTotal = parts.reduce((s, p) => s + p.priceAtTime * p.quantity, 0);

      // repairs.create validates discount <= parts + labor and allocates repair_number / DV code from sequences
      const { id } = await this.d.repairs.create({
        customerId: customer.id, deviceType: input.deviceType, deviceModel: input.deviceModel ?? null,
        problem: input.problem ?? null, partsTotal, laborCost: input.laborCost, discount: input.discount,
        notes: input.notes ?? null, receivedAt: input.receivedAt,
      });
      const total = partsTotal + input.laborCost - input.discount;
      // a deposit taken at intake: the price is not known yet (no parts, no labor), so only a priced intake is capped by its total
      if (input.paidNow > total && !(total === 0 && input.status === 'in_repair')) {
        throw new AppError('OVERPAYMENT', 'المدفوع الآن أكبر من السعر النهائي', 409, { total, paidNow: input.paidNow });
      }

      await this.d.history.append(id, null, 'in_repair', 'استلام الجهاز');
      await this.persistParts(id, parts);
      if (input.paidNow > 0) await this.d.payments.add(id, input.paidNow, 'عربون عند الاستلام', input.receivedAt ?? nowIso());
      await this.syncLedger(id, warnings);
      if (input.status !== 'in_repair') await this.applyStatus(id, input.status, null, warnings);
      return { data: await this.loadDetails(id), warnings };
    });
  }

  // =========================================================== «طياري» (walk-in jobs)
  /**
   * A job done on the spot: recorded and DELIVERED in one step, with the same money rules as any repair (rule 1:
   * collected money returns the part's cost first, the rest is profit; what is not paid stays as the customer's balance).
   * `price` is the value of the whole job before the discount. With a part: if price < part price the shortfall is booked
   * as a discount (so the profit is the real one); if price > part price the excess is labor. Without a part it is all labor.
   * A balance needs a real customer (name + phone), otherwise there is nobody to collect from.
   */
  async createQuick(input: QuickRepairBody): Promise<Result<RepairDetails>> {
    return await this.d.tx.run(async () => {
      const warnings: Warning[] = [];
      // Retry / double-submit of the same form returns the job already registered.
      if (input.clientRequestId) {
        const existingId = await this.d.quickRequests.findRepairId(input.clientRequestId);
        if (existingId) return { data: await this.loadDetails(existingId), warnings };
      }
      if (input.discount > input.price) throw new AppError('VALIDATION_ERROR', 'الخصم أكبر من السعر', 422, { max: input.price });
      const total = input.price - input.discount;
      if (input.paidNow > total) throw new AppError('OVERPAYMENT', 'المدفوع الآن أكبر من السعر بعد الخصم', 409, { total, paidNow: input.paidNow });
      const remaining = total - input.paidNow;

      const ref = input.customer && 'id' in input.customer
        ? { id: input.customer.id }
        : { name: (input.customer?.name ?? '').trim() || QUICK_CUSTOMER_NAME, phone: input.customer?.phone ?? null };
      const customer = await this.d.customers.resolve(ref);
      if (remaining > 0 && (customer.name === QUICK_CUSTOMER_NAME || !customer.phone)) {
        throw new AppError('VALIDATION_ERROR', 'يوجد مبلغ متبقٍ على العميل؛ يلزم اسمه ورقم هاتفه للتحصيل منه.', 422, { remaining });
      }

      const parts = input.itemId ? await this.prepareParts([{ itemId: input.itemId, quantity: input.quantity }]) : [];
      const partsPrice = parts.reduce((sum, p) => sum + p.priceAtTime * p.quantity, 0);
      const laborCost = Math.max(0, input.price - partsPrice);
      const discount = Math.max(0, partsPrice - input.price) + input.discount;

      const { id } = await this.d.repairs.create({
        customerId: customer.id, deviceType: input.deviceType, deviceModel: input.deviceModel ?? null, problem: input.work ?? null,
        partsTotal: partsPrice, laborCost, discount, notes: input.notes ?? null, receivedAt: input.receivedAt, isQuick: true,
      });
      await this.persistParts(id, parts);
      if (input.paidNow > 0) await this.d.payments.add(id, input.paidNow, 'دفعة عند البيع (طياري)', input.receivedAt ?? nowIso());
      await this.syncLedger(id, warnings);

      await this.d.repairs.changeStatus(id, 'delivered');
      await this.d.history.append(id, null, 'delivered', 'عملية طياري');
      if (remaining > 0) {
        warnings.push({ code: 'DELIVERED_WITH_BALANCE', message: `تم التسليم ويتبقى على العميل ${formatEgp(remaining)}`, amount: remaining });
      }
      if (input.clientRequestId) await this.d.quickRequests.remember(input.clientRequestId, id);
      return { data: await this.loadDetails(id), warnings };
    });
  }

  /**
   * The customer came back / the device needs more work: the «طياري» becomes a regular repair in «تحت الصيانة» with the SAME
   * DV code. Only the flag and the status change: the part stays consumed once, what was paid stays as a payment (an advance),
   * so the ledgers are not touched and nothing is charged twice. delivered_at keeps its first value (the DB freezes it).
   */
  async convertQuick(id: number, patch: ConvertQuickBody): Promise<Result<RepairDetails>> {
    return await this.d.tx.run(async () => {
      const r = await this.mustGet(id);
      if (!r.isQuick) throw new AppError('CONFLICT', 'هذه ليست عملية طياري', 409);
      const customerId = patch.customer ? (await this.d.customers.resolve(patch.customer)).id : undefined;
      await this.d.repairs.updateInfo(id, { customerId, deviceModel: patch.deviceModel, problem: patch.problem });
      await this.d.repairs.setQuick(id, false);
      const change = await this.d.repairs.changeStatus(id, 'in_repair');
      if (change) await this.d.history.append(id, change.from, change.to, patch.note ?? 'اتحولت من طياري');
      return { data: await this.loadDetails(id), warnings: [] };
    });
  }

  // =========================================================== edit
  async updateInfo(id: number, patch: UpdateInfoBody): Promise<Result<RepairDetails>> {
    return await this.d.tx.run(async () => {
      await this.mustGet(id);
      const customerId = patch.customer ? (await this.d.customers.resolve(patch.customer)).id : undefined;
      await this.d.repairs.updateInfo(id, {
        customerId, deviceType: patch.deviceType, deviceModel: patch.deviceModel, problem: patch.problem, notes: patch.notes, warrantyDays: patch.warrantyDays,
      });
      return { data: await this.loadDetails(id), warnings: [] };
    });
  }

  /** Labor / discount / "final price agreed with the customer". Never lets total drop below what was already paid. */
  async updatePricing(id: number, patch: UpdatePricingBody): Promise<Result<RepairDetails>> {
    return await this.d.tx.run(async () => {
      const r = await this.mustGet(id);
      const laborCost = patch.laborCost ?? r.laborCost;
      let discount = patch.discount ?? r.discount;
      if (patch.finalPrice !== undefined) {
        const base = r.partsTotal + laborCost;
        if (patch.finalPrice > base) {
          throw new AppError('VALIDATION_ERROR', 'السعر النهائي أكبر من (القطع + الأجرة)؛ ارفع أجرة اليد بدلاً من ذلك', 422, { max: base });
        }
        discount = base - patch.finalPrice;
      }
      await this.d.repairs.updateAmounts(id, { partsTotal: r.partsTotal, laborCost, discount });
      await this.assertNotOverpaid(id);   // ledger targets don't depend on price, so no resync is needed
      return { data: await this.loadDetails(id), warnings: [] };
    });
  }

  /** in_repair / ready / delivered, any direction (the owner may reopen a repair). delivered_at is stamped once by the DB. */
  async changeStatus(id: number, to: RepairStatus, note: string | null | undefined): Promise<Result<RepairDetails>> {
    return await this.d.tx.run(async () => {
      const warnings: Warning[] = [];
      await this.applyStatus(id, to, note ?? null, warnings);
      return { data: await this.loadDetails(id), warnings };
    });
  }

  // =========================================================== parts on an existing repair
  async addParts(id: number, lines: PartLineBody[]): Promise<Result<RepairDetails>> {
    return await this.d.tx.run(async () => {
      const warnings: Warning[] = [];
      await this.mustGet(id);
      await this.persistParts(id, await this.prepareParts(lines));
      await this.recomputeAmounts(id);
      await this.syncLedger(id, warnings);
      return { data: await this.loadDetails(id), warnings };
    });
  }

  /** The part was not used after all → by default it goes back to stock. Pass restoreStock=false if it was consumed. */
  async removePart(id: number, lineId: number, restoreStock: boolean): Promise<Result<RepairDetails>> {
    return await this.d.tx.run(async () => {
      const warnings: Warning[] = [];
      const r = await this.mustGet(id);
      const line = (await this.d.repairItems.listByRepair(id)).find((l) => l.id === lineId);
      if (!line) throw new AppError('NOT_FOUND', 'القطعة غير موجودة في هذه العملية', 404);
      await this.d.repairItems.remove(lineId);
      // A consumable is used up: it never goes back to the shelf, whatever the caller asked for.
      const kind = (await this.d.inventory.getPartsForRepair([line.itemId]))[0]?.kind ?? 'part';
      if (restoreStock && kind !== 'consumable') await this.d.inventory.returnFromRepair(id, [await this.toPartLine(line)], `إزالة قطعة من العملية ${r.deviceCode}`);
      await this.recomputeAmounts(id);
      await this.syncLedger(id, warnings);
      await this.assertNotOverpaid(id);
      return { data: await this.loadDetails(id), warnings };
    });
  }

  // =========================================================== customer payments (rule 1)
  async addPayment(id: number, a: { amount: Piastres; note?: string | null; paidAt?: string }): Promise<Result<RepairDetails>> {
    return await this.d.tx.run(async () => {
      const warnings: Warning[] = [];
      const r = await this.mustGet(id);
      // an unpriced job (no parts, no labor, no discount) takes any amount, any number of times: the price is not known yet.
      // A priced job refuses more than what is left (same rule as the desktop app).
      if (!isUnpriced(r) && a.amount > r.remaining) {
        throw new AppError('OVERPAYMENT', r.remaining === 0 ? 'العملية مسدّدة بالكامل' : 'المبلغ أكبر من المتبقي على العميل', 409, { remaining: r.remaining });
      }
      await this.d.payments.add(id, a.amount, a.note ?? null, a.paidAt ?? nowIso());
      await this.syncLedger(id, warnings);
      await this.assertNotOverpaid(id);
      return { data: await this.loadDetails(id), warnings };
    });
  }

  async updatePayment(id: number, paymentId: number, patch: { amount?: Piastres; note?: string | null; paidAt?: string }): Promise<Result<RepairDetails>> {
    return await this.d.tx.run(async () => {
      const warnings: Warning[] = [];
      const r = await this.mustGet(id);
      const pay = await this.mustGetPayment(id, paymentId);
      if (patch.amount !== undefined && !isUnpriced(r) && r.paidTotal - pay.amount + patch.amount > r.total) {
        throw new AppError('OVERPAYMENT', 'المبلغ الجديد يجعل المدفوع أكبر من السعر النهائي', 409, { maxAmount: r.total - (r.paidTotal - pay.amount) });
      }
      await this.d.payments.update(paymentId, patch);
      await this.syncLedger(id, warnings);
      await this.assertNotOverpaid(id);
      return { data: await this.loadDetails(id), warnings };
    });
  }

  async deletePayment(id: number, paymentId: number): Promise<Result<RepairDetails>> {
    return await this.d.tx.run(async () => {
      const warnings: Warning[] = [];
      await this.mustGet(id);
      await this.mustGetPayment(id, paymentId);
      await this.d.payments.softDelete(paymentId);
      await this.syncLedger(id, warnings);
      return { data: await this.loadDetails(id), warnings };
    });
  }

  // =========================================================== delete (two independent options)
  /**
   * restoreStock: every part line goes back to stock ('repair_return').
   * reverseMoney: capital/profit rows equal to −(what this repair posted) are appended ('repair_reversal').
   * With neither, only the record disappears from lists (money and stock stay as they are).
   */
  async remove(id: number, opts: { restoreStock: boolean; reverseMoney: boolean }): Promise<Result<RemoveRepairResult>> {
    return await this.d.tx.run(async () => {
      const warnings: Warning[] = [];
      const r = await this.mustGet(id);
      const lines = await this.d.repairItems.listByRepair(id);

      if (opts.restoreStock && lines.length) {
        await this.d.inventory.returnFromRepair(id, await Promise.all(lines.map(async (l) => this.toPartLine(l))), `إرجاع من عملية محذوفة ${r.deviceCode}`);
      }

      let reversed: RemoveRepairResult['reversed'] = null;
      if (opts.reverseMoney) {
        const posted = await this.d.treasury.postedForRepair(id);
        if (posted.capital !== 0 || posted.profit !== 0) {
          await this.d.treasury.postRepairDelta({ repairId: id, capital: -posted.capital, profit: -posted.profit, mode: 'reversal', note: `عكس عملية محذوفة ${r.deviceCode}` });
          reversed = { capital: -posted.capital, profit: -posted.profit };
          await this.pushNegativeBalanceWarnings(warnings, -posted.capital, -posted.profit);
        }
      }

      await this.d.repairs.softDelete(id);
      return {
        data: {
          deleted: true as const, repairId: id, deviceCode: r.deviceCode, reversed,
          restoredStock: opts.restoreStock ? lines.map((l) => ({ itemId: l.itemId, itemName: l.itemName, quantity: l.quantity })) : [],
        },
        warnings,
      };
    });
  }

  // =========================================================== two copies of one repair
  /**
   * «ادمجهم»: the same repair entered on both devices becomes one.
   *
   * The copy he made first survives (the earlier received day, then the smaller id), because that is the one the customer
   * was told about. Everything that belongs to the repair but only the duplicate has — parts, payments, status history —
   * moves to the survivor, so nothing is left pointing at a row that goes. A part or a payment that is the SAME on both
   * copies counts once: an identical amount at an identical time is one payment, not two. The surviving customer takes the
   * phone number the duplicate's customer had. Then the duplicate is removed the same way the delete button removes one:
   * its remaining parts go back to stock and its money is reversed, so the book keeps one of everything.
   */
  async mergeDuplicate(pairId: number): Promise<Result<MergeDuplicateResult>> {
    return await this.d.tx.run(async () => {
      const warnings: Warning[] = [];
      const pair = await this.d.duplicates.get(pairId);
      if (!pair) throw new AppError('NOT_FOUND', 'هذا التكرار غير موجود.', 404);
      if (pair.decided_at) throw new AppError('CONFLICT', 'سبق البت في هذا التكرار.', 409);
      const a = await this.mustGet(pair.a_id);
      const b = await this.mustGet(pair.b_id);
      // the old copy keeps its number: DV-0009 survives, the newer duplicate (DV-0172) is removed and reversed
      const [survivor, other] = a.repairNumber < b.repairNumber || (a.repairNumber === b.repairNumber && a.id < b.id) ? [a, b] : [b, a];

      const copied = survivor.customerId && other.customerId && survivor.customerId !== other.customerId
        ? await this.d.duplicates.copyMissingContact(survivor.customerId, other.customerId) : [];

      const sParts = await this.d.repairItems.listByRepair(survivor.id);
      const oParts = await this.d.repairItems.listByRepair(other.id);
      const partIds: number[] = [];
      let droppedParts = 0;
      for (const p of oParts) {
        if (sParts.some((s) => s.itemId === p.itemId && s.quantity === p.quantity)) droppedParts++;
        else partIds.push(p.id);
      }
      const sPays = (await this.d.payments.listByRepair(survivor.id)).filter((p) => !p.deletedAt);
      const oPays = (await this.d.payments.listByRepair(other.id)).filter((p) => !p.deletedAt);
      const payIds: number[] = [];
      let droppedPayments = 0;
      for (const p of oPays) {
        if (sPays.some((s) => s.amount === p.amount && s.paidAt === p.paidAt)) droppedPayments++;
        else payIds.push(p.id);
      }
      const sHist = await this.d.history.listByRepair(survivor.id);
      const histIds = (await this.d.history.listByRepair(other.id))
        .filter((h) => !sHist.some((s) => s.toStatus === h.toStatus && s.changedAt === h.changedAt))
        .map((h) => h.id);

      const movedParts = await this.d.duplicates.moveParts(partIds, survivor.id);
      const movedPayments = await this.d.duplicates.movePayments(payIds, survivor.id);
      const movedHistory = await this.d.duplicates.copyHistory(histIds, survivor.id);

      const sums = await this.d.repairItems.sumTotals(survivor.id);
      await this.d.repairs.updateAmounts(survivor.id, { partsTotal: sums.partsTotal, laborCost: survivor.laborCost, discount: survivor.discount });
      await this.syncLedger(survivor.id, warnings);

      const removed = await this.remove(other.id, { restoreStock: true, reverseMoney: true });
      warnings.push(...removed.warnings);
      await this.d.duplicates.decide(pairId, 'merged');

      return {
        data: {
          survivorId: survivor.id, survivorCode: survivor.deviceCode,
          removedId: other.id, removedCode: other.deviceCode,
          movedParts, movedPayments, movedHistory, droppedParts, droppedPayments, copied,
          reversed: removed.data.reversed,
        },
        warnings,
      };
    });
  }

  /** «سيبهم»: the pair is answered and never raised again. Nothing is changed. */
  async leaveDuplicate(pairId: number): Promise<Result<{ left: true }>> {
    return await this.d.tx.run(async () => {
      const pair = await this.d.duplicates.get(pairId);
      if (!pair) throw new AppError('NOT_FOUND', 'هذا التكرار غير موجود.', 404);
      if (pair.decided_at) throw new AppError('CONFLICT', 'سبق البت في هذا التكرار.', 409);
      await this.d.duplicates.decide(pairId, 'left');
      return { data: { left: true as const }, warnings: [] };
    });
  }

  // =========================================================== internals
  private async mustGet(id: number) {
    const r = await this.d.repairs.getById(id);
    if (!r) throw new AppError('NOT_FOUND', 'عملية الصيانة غير موجودة', 404);
    return r;
  }
  private async mustGetPayment(repairId: number, paymentId: number) {
    const p = await this.d.payments.getById(paymentId);
    if (!p || p.repairId !== repairId) throw new AppError('NOT_FOUND', 'الدفعة غير موجودة', 404);
    return p;
  }
  private async toPartLine(l: RepairItem): Promise<PartLine>{ return { itemId: l.itemId, quantity: l.quantity, costAtTime: l.costAtTime }; }

  /** Resolves items, checks stock for the AGGREGATE per item (the same part may appear on two lines), snapshots price/cost. */
  private async prepareParts(lines: PartLineBody[]): Promise<PreparedPart[]> {
    if (!lines.length) return [];
    const ids = [...new Set(lines.map((l) => l.itemId))];
    const found = new Map((await this.d.inventory.getPartsForRepair(ids)).map((p) => [p.id, p]));
    const missing = ids.filter((i) => !found.has(i));
    if (missing.length) throw new AppError('NOT_FOUND', 'قطعة غير موجودة أو محذوفة', 404, { itemIds: missing });

    const need = new Map<number, number>();
    for (const l of lines) need.set(l.itemId, (need.get(l.itemId) ?? 0) + l.quantity);
    const short = [...need]
      .map(([itemId, requested]) => ({ itemId, name: found.get(itemId)!.name, requested, available: found.get(itemId)!.quantity }))
      .filter((x) => x.requested > x.available);
    if (short.length) {
      const first = short[0]!;
      throw new AppError('INSUFFICIENT_STOCK',
        short.length === 1 ? `المتاح من "${first.name}" ${first.available} فقط (المطلوب ${first.requested})` : 'كمية بعض القطع غير كافية',
        409, { items: short });
    }
    return lines.map((l) => {
      const p = found.get(l.itemId)!;
      return { itemId: p.id, itemName: p.name, quantity: l.quantity, priceAtTime: l.unitPrice ?? p.sellPrice, costAtTime: p.purchasePrice };
    });
  }

  private async persistParts(repairId: number, parts: PreparedPart[]): Promise<void> {
    if (!parts.length) return;
    for (const p of parts) await this.d.repairItems.add({ repairId, ...p });
    await this.d.inventory.consumeForRepair(repairId, parts.map((p) => ({ itemId: p.itemId, quantity: p.quantity, costAtTime: p.costAtTime })));
  }

  /** parts_total follows the part lines; total = parts + labor − discount is recomputed (and re-validated) by the repository. */
  private async recomputeAmounts(id: number): Promise<void> {
    const r = await this.mustGet(id);
    await this.d.repairs.updateAmounts(id, { partsTotal: (await this.d.repairItems.sumTotals(id)).partsTotal, laborCost: r.laborCost, discount: r.discount });
  }

  private async assertNotOverpaid(id: number): Promise<void> {
    const r = await this.mustGet(id);
    if (!isUnpriced(r) && r.paidTotal > r.total) {
      throw new AppError('OVERPAYMENT', 'المدفوع أكبر من السعر النهائي؛ عدّل الدفعات أولاً', 409, { total: r.total, paidTotal: r.paidTotal });
    }
  }

  private async applyStatus(id: number, to: RepairStatus, note: string | null, warnings: Warning[]): Promise<void> {
    const change = await this.d.repairs.changeStatus(id, to);      // null = already in that status; 404 if missing
    if (!change) return;
    await this.d.history.append(id, change.from, change.to, note);
    if (to === 'delivered') {
      const r = await this.mustGet(id);
      if (r.remaining > 0) {
        warnings.push({ code: 'DELIVERED_WITH_BALANCE', message: `تم التسليم ويتبقى على العميل ${formatEgp(r.remaining)}`, amount: r.remaining });
      }
    }
  }

  /**
   * Rule 1, "target − existing": compare what the ledgers SHOULD hold for this repair (from the repairs view) with what they
   * DO hold (sum by ref) and append only the difference. Old rows are never touched. Must run inside the caller's transaction.
   */
  private async syncLedger(repairId: number, warnings: Warning[]): Promise<void> {
    const target = await this.d.repairs.getLedgerTarget(repairId);
    if (!target) throw new AppError('NOT_FOUND', 'عملية الصيانة غير موجودة', 404);
    const posted = await this.d.treasury.postedForRepair(repairId);
    const capital = target.targetCapital - posted.capital;
    const profit = target.targetProfit - posted.profit;
    if (capital === 0 && profit === 0) return;
    await this.d.treasury.postRepairDelta({ repairId, capital, profit, mode: 'sync', note: 'عملية صيانة ' + (await this.mustGet(repairId)).deviceCode });
    await this.pushNegativeBalanceWarnings(warnings, capital, profit);
  }

  /** Corrections that LOWER a balance may leave it negative (e.g. profit already withdrawn). Allowed, but the owner is told. */
  private async pushNegativeBalanceWarnings(warnings: Warning[], capitalDelta: Piastres, profitDelta: Piastres): Promise<void> {
    const bal = await this.d.treasury.balances();
    if (profitDelta < 0 && bal.profit < 0) {
      warnings.push({ code: 'PROFIT_NEGATIVE', message: `رصيد الأرباح أصبح سالباً (${formatEgp(bal.profit)}) لأن جزءاً منه سُحب سابقاً`, amount: bal.profit });
    }
    if (capitalDelta < 0 && bal.capital < 0) {
      warnings.push({ code: 'CAPITAL_NEGATIVE', message: `رأس المال أصبح سالباً (${formatEgp(bal.capital)})`, amount: bal.capital });
    }
  }

  private async loadDetails(id: number): Promise<RepairDetails> {
    const repair = await this.mustGet(id);
    const lines = await this.d.repairItems.listByRepair(id);
    const kinds = new Map((await this.d.inventory.getPartsForRepair([...new Set(lines.map((l) => l.itemId))])).map((p) => [p.id, p.kind ?? 'part']));
    const items: RepairItemLine[] = lines.map((i) => ({
      ...i, lineTotal: i.priceAtTime * i.quantity, lineCost: i.costAtTime * i.quantity, itemKind: kinds.get(i.itemId) ?? 'part',
    }));
    return {
      repair,
      customer: (await this.d.customers.getMany([repair.customerId])).get(repair.customerId) ?? null,
      items,
      payments: await this.d.payments.listByRepair(id),
      statusHistory: await this.d.history.listByRepair(id),
      ledger: await this.d.treasury.postedForRepair(id),
    };
  }
}
