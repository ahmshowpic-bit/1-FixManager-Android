/**
 * A one-line-per-table diagnostic the app writes by itself, for when two devices disagree and nobody can see why.
 *
 * It is a FILE, not a screen and not a button: it is written after every exchange to the app's own data folder as
 * `sync-diagnostic.txt`, and it is replaced each time. He can send it if he ever needs to; nothing about his day changes.
 *
 * What is in it, one line each: every table the exchange carries with its row count, its tombstones and its duplicate groups;
 * the queue (what is waiting, what the last exchange sent and received); and the five figures the home screen shows, so the
 * numbers on the two devices can be compared line by line instead of guessed at.
 */
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import type { ADb } from '../../../backend/src/core/database/adb';
import { tableCounts } from '../../../backend/src/core/sync/compare';

export const DIAGNOSTIC_FILE = 'sync-diagnostic.txt';

export async function writeSyncDiagnostic(a: {
  db: ADb;
  device: string;
  money: { profit: number; drawer: number; stockValue: number; customerRemaining: number; supplierDue: number } | null;
  sent: number;
  received: number;
  pending: number;
  /** contained step failures, raw detail for this local file only — never rendered */
  errors?: string[];
}): Promise<void> {
  try {
    const tables = await tableCounts(a.db);
    const lines: string[] = [
      `device: ${a.device}`,
      `at: ${new Date().toISOString()}`,
      `last exchange: sent ${a.sent}, received ${a.received}, still waiting ${a.pending}`,
      ...(a.errors?.length ? [`exchange errors: ${a.errors.join(' | ')}`] : []),
      a.money
        ? `money: profit ${a.money.profit}, drawer ${a.money.drawer}, stock ${a.money.stockValue}, customers ${a.money.customerRemaining}, suppliers ${a.money.supplierDue}`
        : 'money: unavailable',
      '',
      'table rows deleted duplicates',
      ...tables.map((t) => `${t.tbl} ${t.rows} ${t.deleted} ${t.duplicates}`),
    ];
    await Filesystem.writeFile({ path: DIAGNOSTIC_FILE, directory: Directory.Data, data: lines.join('\n'), encoding: Encoding.UTF8, recursive: true });
  } catch { /* a diagnostic that cannot be written must never break the exchange */ }
}
