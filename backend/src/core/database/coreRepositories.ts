import { AppError } from '../errors';
import { nowIso } from '../utils/dates';
import { ABaseRepository } from './abaseRepository';

/**
 * The shop's own details are the one part of `settings` that travels: they live in the `shop_profile` row (one row, synced),
 * not in a local-only key. These three names are read and written there so every caller stays exactly as it was.
 */
const PROFILE_COLUMNS: Record<string, 'name' | 'phone' | 'address'> = {
  shop_name: 'name', shop_phone: 'phone', shop_address: 'address',
};

export class SettingsRepository extends ABaseRepository {
  async get(key: string): Promise<string | undefined> {
    const col = PROFILE_COLUMNS[key];
    if (col) {
      const row = (await this.db.get(`SELECT ${col} AS v FROM shop_profile WHERE id = 1`)) as { v: string } | undefined;
      return row?.v ?? '';
    }
    return ((await this.db.get('SELECT value FROM settings WHERE key = ?', key)) as { value: string } | undefined)?.value;
  }
  async set(key: string, value: string): Promise<void> {
    const col = PROFILE_COLUMNS[key];
    if (col) {
      // the row's updated_at is what settles it with the other device: the last save wins, on either side
      await this.db.run(`UPDATE shop_profile SET ${col} = ?, updated_at = ? WHERE id = 1`, value, nowIso());
      return;
    }
    (await this.db.run(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, key, value, nowIso()));
  }
  async setMany(values: Record<string, string>): Promise<void> {
    await this.requireTx('settings.setMany');
    for (const [k, v] of Object.entries(values)) await this.set(k, v);
  }
  /** Everything except secrets (pin_*) and activation state (license_*), safe to send to the UI. The shop's details come from their synced row. */
  async allPublic(): Promise<Record<string, string>> {
    const rows = (await this.db.all(`SELECT key, value FROM settings WHERE key NOT LIKE 'pin\\_%' ESCAPE '\\' AND key NOT LIKE 'license\\_%' ESCAPE '\\'`)) as Array<{ key: string; value: string }>;
    const out = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    const profile = (await this.db.get('SELECT name, phone, address FROM shop_profile WHERE id = 1')) as { name: string; phone: string; address: string } | undefined;
    if (profile) for (const [key, col] of Object.entries(PROFILE_COLUMNS)) out[key] = profile[col];
    return out;
  }
}

export class SequenceRepository extends ABaseRepository {
  /** Atomically takes the next number. Numbers are never reused, even if the owning row is deleted.
   *  Self-healing: a snapshot/replace can leave the counter behind numbers already in repairs
   *  (sequences are outside sync scope), so taken values are skipped instead of colliding. */
  async next(name: 'repair_number' | 'device_code'): Promise<number> {
    await this.requireTx(`sequence.${name}`);
    for (let attempt = 0; attempt < 100000; attempt++) {
      const row = (await this.db.get('UPDATE sequences SET value = value + 1 WHERE name = ? RETURNING value', name)) as { value: number } | undefined;
      if (!row) throw new AppError('INTERNAL_ERROR', `Unknown sequence ${name}`, 500);
      const taken = name === 'repair_number'
        ? await this.db.get('SELECT 1 AS x FROM repairs WHERE repair_number = ?', row.value)
        : await this.db.get('SELECT 1 AS x FROM repairs WHERE device_code = ?', `DV-${String(row.value).padStart(4, '0')}`);
      if (!taken) return row.value;
    }
    throw new AppError('INTERNAL_ERROR', `No free ${name}`, 500);
  }
}
