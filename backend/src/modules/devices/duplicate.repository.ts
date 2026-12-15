import type { ADb } from '../../core/database/adb';
import { nowIso } from '../../core/utils/dates';

/**
 * The pairs of repairs that are the same repair, entered on both devices (migration 037). Reading them is the sync
 * service's job; this is the part that acts on a pair he answered, so it runs inside the same transaction as the repair
 * it changes.
 */
export interface DuplicateRow { id: number; tbl: string; a_id: number; b_id: number; score: 'exact' | 'close'; decided_at: string | null; decision: 'left' | 'merged' | null }

export class DuplicateRepository {
  constructor(private readonly db: ADb) {}

  async get(id: number): Promise<DuplicateRow | undefined> {
    return await this.db.get<DuplicateRow>('SELECT id, tbl, a_id, b_id, score, decided_at, decision FROM sync_duplicate WHERE id = ?', id);
  }

  async openCount(): Promise<number> {
    return (await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_duplicate WHERE decided_at IS NULL'))?.n ?? 0;
  }

  async decide(id: number, decision: 'left' | 'merged'): Promise<void> {
    await this.db.run('UPDATE sync_duplicate SET decided_at = ?, decision = ? WHERE id = ? AND decided_at IS NULL', nowIso(), decision, id);
  }

  /**
   * The surviving customer takes the phone (and the notes) the other copy's customer has and it does not — the number he
   * typed must not disappear with the duplicate. Returns what was copied, for the report.
   */
  async copyMissingContact(toCustomerId: number, fromCustomerId: number): Promise<string[]> {
    const from = await this.db.get<{ phone: string | null; notes: string | null }>('SELECT phone, notes FROM customers WHERE id = ?', fromCustomerId);
    const to = await this.db.get<{ phone: string | null; notes: string | null }>('SELECT phone, notes FROM customers WHERE id = ?', toCustomerId);
    if (!from || !to) return [];
    const copied: string[] = [];
    for (const column of ['phone', 'notes'] as const) {
      const theirs = (from[column] ?? '').trim();
      const ours = (to[column] ?? '').trim();
      if (theirs && !ours) {
        await this.db.run(`UPDATE customers SET ${column} = ?, updated_at = ? WHERE id = ?`, theirs, nowIso(), toCustomerId);
        copied.push(column);
      }
    }
    return copied;
  }

  /** Parts and payments only the duplicate has: they belong to the repair, so they follow it. */
  async moveParts(ids: number[], toRepairId: number): Promise<number> {
    if (!ids.length) return 0;
    const r = await this.db.run(`UPDATE repair_items SET repair_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`, toRepairId, ...ids);
    return r.changes;
  }

  async movePayments(ids: number[], toRepairId: number): Promise<number> {
    if (!ids.length) return 0;
    const r = await this.db.run(`UPDATE repair_payments SET repair_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`, toRepairId, ...ids);
    return r.changes;
  }

  async moveHistory(ids: number[], toRepairId: number): Promise<number> {
    if (!ids.length) return 0;
    const r = await this.db.run(`UPDATE repair_status_history SET repair_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`, toRepairId, ...ids);
    return r.changes;
  }
}
