import { AppError } from '../errors';
import { nowIso } from '../utils/dates';
import { ABaseRepository } from './abaseRepository';

export class SettingsRepository extends ABaseRepository {
  async get(key: string): Promise<string | undefined> {
    return ((await this.db.get('SELECT value FROM settings WHERE key = ?', key)) as { value: string } | undefined)?.value;
  }
  async set(key: string, value: string): Promise<void> {
    (await this.db.run(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, key, value, nowIso()));
  }
  async setMany(values: Record<string, string>): Promise<void> {
    await this.requireTx('settings.setMany');
    for (const [k, v] of Object.entries(values)) await this.set(k, v);
  }
  /** Everything except secrets (pin_*), safe to send to the UI. */
  async allPublic(): Promise<Record<string, string>> {
    const rows = (await this.db.all(`SELECT key, value FROM settings WHERE key NOT LIKE 'pin\\_%' ESCAPE '\\'`)) as Array<{ key: string; value: string }>;
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }
}

export class SequenceRepository extends ABaseRepository {
  /** Atomically takes the next number. Numbers are never reused, even if the owning row is deleted. */
  async next(name: 'repair_number' | 'device_code'): Promise<number> {
    await this.requireTx(`sequence.${name}`);
    const row = (await this.db.get('UPDATE sequences SET value = value + 1 WHERE name = ? RETURNING value', name)) as { value: number } | undefined;
    if (!row) throw new AppError('INTERNAL_ERROR', `Unknown sequence ${name}`, 500);
    return row.value;
  }
}
