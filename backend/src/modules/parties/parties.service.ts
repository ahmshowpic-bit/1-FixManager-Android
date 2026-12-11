import { AppError } from '../../core/errors';
import { PIN_LIMIT } from '../../../../shared/types/parties';
import type { AsyncTxManager } from '../../core/database/adb';
import type { CustomerRepository } from './parties.repository';
import type { CustomerWithStats, PartyInput } from './types';

export interface CustomerSummary { id: number; name: string; phone: string | null }

/**
 * STEP 3 SCOPE: what the repair form needs (find-or-create a customer, display names, search). Step 5 (parties section)
 * adds the customers/suppliers screens, supplier purchases and payments to this file.
 */
export class CustomerService {
  constructor(private readonly customers: CustomerRepository, private readonly tx?: AsyncTxManager) {}

  /** By id; or by phone (preferred) / name-only → reuse the match, otherwise create. Name-only never merges when a phone is given. */
  async resolve(ref: { id: number } | { name: string; phone?: string | null }): Promise<CustomerSummary> {
    if ('id' in ref) {
      const c = await this.customers.getById(ref.id);
      if (!c) throw new AppError('NOT_FOUND', 'العميل غير موجود', 404);
      return { id: c.id, name: c.name, phone: c.phone };
    }
    const name = ref.name.trim();
    const phone = ref.phone?.trim() || null;
    const existing = phone ? await this.customers.findByPhone(phone) : await this.customers.findByNameNorm(name);
    if (existing) return { id: existing.id, name: existing.name, phone: existing.phone };
    return { id: await this.customers.create({ name, phone }), name, phone };
  }

  async getMany(ids: number[]): Promise<Map<number, CustomerSummary>> {
    return new Map((await this.customers.findManyByIds(ids)).map((c) => [c.id, { id: c.id, name: c.name, phone: c.phone }]));
  }

  async searchIds(q: string, limit = 200): Promise<number[]> {
    return (await this.customers.list(q, limit)).map((c) => c.id);
  }

  // ---- customers section (CRUD + money) ---------------------------------------------------------------

  private async run<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.tx) throw new Error('CustomerService needs a AsyncTxManager for writes');
    return this.tx.run(fn);
  }

  async list(p: { q?: string; owingOnly?: boolean; limit: number; offset: number }): Promise<{ rows: CustomerWithStats[]; total: number }>{ return await this.customers.listWithStats(p); }
  async summary(): Promise<{ count: number; owingCount: number; totalRemaining: number }>{ return await this.customers.summary(); }

  async get(id: number): Promise<CustomerWithStats> {
    const c = await this.customers.getWithStats(id);
    if (!c) throw new AppError('NOT_FOUND', 'العميل غير موجود', 404);
    return c;
  }

  /** Pin (تثبيت) or unpin. At most PIN_LIMIT pinned at once: the owner unpins one first. */
  async setPinned(id: number, pinned: boolean): Promise<CustomerWithStats> {
    await this.run(async () => {
      const c = await this.customers.getWithStats(id);
      if (!c) throw new AppError('NOT_FOUND', 'العميل غير موجود', 404);
      if (pinned && c.pinnedAt === null && await this.customers.pinnedCount() >= PIN_LIMIT) {
        throw new AppError('CONFLICT', `أقصى عدد للعملاء المثبّتين ${PIN_LIMIT}: شيل تثبيت عميل الأول`, 409, { max: PIN_LIMIT });
      }
      await this.customers.setPinned(id, pinned);
    });
    return await this.get(id);
  }

  async create(input: PartyInput): Promise<CustomerWithStats> {
    const id = await this.run(async () => {
      if (input.phone && await this.customers.phoneTaken(input.phone)) throw new AppError('CONFLICT', 'رقم الهاتف مسجل لعميل آخر', 409);
      return await this.customers.create(input);
    });
    return await this.get(id);
  }

  async update(id: number, patch: Partial<PartyInput>): Promise<CustomerWithStats> {
    await this.run(async () => {
      if (!await this.customers.getById(id)) throw new AppError('NOT_FOUND', 'العميل غير موجود', 404);
      if (patch.phone && await this.customers.phoneTaken(patch.phone, id)) throw new AppError('CONFLICT', 'رقم الهاتف مسجل لعميل آخر', 409);
      await this.customers.update(id, patch);
    });
    return await this.get(id);
  }

  /** Soft delete. A customer who still owes money cannot be deleted. Old repairs keep showing the name (findManyByIds includes deleted). */
  async remove(id: number): Promise<void> {
    await this.run(async () => {
      const c = await this.customers.getWithStats(id);
      if (!c) throw new AppError('NOT_FOUND', 'العميل غير موجود', 404);
      if (c.remaining > 0) throw new AppError('CONFLICT', 'لا يمكن حذف عميل عليه مبالغ متبقية', 409);
      await this.customers.softDelete(id);
    });
  }
}
