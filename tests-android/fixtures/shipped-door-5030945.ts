/**
 * VERBATIM COPY of frontend/src/bridge/safetyRestore.ts as it shipped in commit 5030945 (Android 1.0.163 / 171),
 * before the recovery door verified anything. Kept here so the proof can run the code that shipped against a
 * truncated copy and show what it did, without depending on the runner's git history.
 * Do not edit: it is evidence, not code under maintenance.
 */
/**
 * Swapping the live database file with a pre-migration safety copy, in the right order:
 * close the connection, then let the native side move the files, then reload so the app opens the restored data.
 * Pure over injected dependencies so the order and the guards are provable in Node.
 */
export interface SafetySwapDeps {
  /** Absolute path of the live database file (PRAGMA database_list on the open connection). */
  liveDbPath(): Promise<string>;
  /** Absolute path of the copy on the device. */
  copyExists(copyPath: string): Promise<boolean>;
  closeDatabase(): Promise<void>;
  replace(a: { dbPath: string; copyPath: string }): Promise<{ restored: boolean; bytes?: number }>;
  reopenDatabase(): Promise<void>;
}

export class SafetySwapError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'NO_PATH' | 'FAILED', message: string) { super(message); this.name = 'SafetySwapError'; }
}

/** Returns the swapped-in size. On any failure the database is reopened as it was: nothing is left closed. */
export async function swapInSafetyCopy(d: SafetySwapDeps, copyPath: string): Promise<{ bytes: number }> {
  if (!copyPath || !copyPath.startsWith('/')) throw new SafetySwapError('NO_PATH', 'مسار النسخة غير صالح');
  if (!(await d.copyExists(copyPath))) throw new SafetySwapError('NOT_FOUND', 'النسخة الاحتياطية غير موجودة');
  const dbPath = await d.liveDbPath();
  if (!dbPath || !dbPath.startsWith('/')) throw new SafetySwapError('NO_PATH', 'تعذّر تحديد ملف قاعدة البيانات');
  await d.closeDatabase();
  let result: { restored: boolean; bytes?: number };
  try {
    result = await d.replace({ dbPath, copyPath });
  } catch (e) {
    await d.reopenDatabase().catch(() => undefined);      // the old file is still in place: just carry on
    throw new SafetySwapError('FAILED', (e as Error)?.message ?? 'تعذّر استرجاع النسخة الاحتياطية');
  }
  await d.reopenDatabase();
  if (!result?.restored) throw new SafetySwapError('FAILED', 'تعذّر استرجاع النسخة الاحتياطية');
  return { bytes: result.bytes ?? 0 };
}
