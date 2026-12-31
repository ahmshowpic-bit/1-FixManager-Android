/**
 * Swapping the live database file with a pre-migration safety copy, in the right order:
 * prove the copy, close the connection, let the native side move the files, reopen, prove what came back,
 * and put the old file back if it did not survive. Pure over injected dependencies so the order and the guards
 * are provable in Node.
 *
 * The copy is never trusted for its name or its size: an interrupted VACUUM INTO leaves a file with the right
 * name and a plausible size, and this is the only copy of the shop's data the owner can reach.
 */
export interface SafetyCheck { ok: boolean; tables: number; reason?: 'ok' | 'bad' | 'unknown'; detail?: string }

export interface SafetySwapDeps {
  /** Absolute path of the live database file (PRAGMA database_list on the open connection). */
  liveDbPath(): Promise<string>;
  /** Absolute path of the copy on the device. */
  copyExists(copyPath: string): Promise<boolean>;
  /** ATTACH the copy with this device's key, PRAGMA quick_check, count user tables. Runs before anything closes. */
  verifyCopy(copyPath: string): Promise<SafetyCheck>;
  closeDatabase(): Promise<void>;
  replace(a: { dbPath: string; copyPath: string }): Promise<{ restored: boolean; bytes?: number }>;
  reopenDatabase(): Promise<void>;
  /** The same question about the file that is now live. Runs after the reopen. */
  verifyLive(): Promise<SafetyCheck>;
  /** Put <db>.before-restore back as the live file (the native side kept it during the swap). */
  rollback(): Promise<void>;
}

export class SafetySwapError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'NO_PATH' | 'COPY_BAD' | 'FAILED' | 'RESTORED_BAD' | 'RESTORED_BAD_KEPT', message: string) { super(message); this.name = 'SafetySwapError'; }
}

const bad = (c: SafetyCheck | null): boolean => !c || c.ok !== true;

/** Returns the swapped-in size. On any failure the database is reopened as it was: nothing is left closed. */
export async function swapInSafetyCopy(d: SafetySwapDeps, copyPath: string): Promise<{ bytes: number }> {
  if (!copyPath || !copyPath.startsWith('/')) throw new SafetySwapError('NO_PATH', 'مسار النسخة غير صالح');
  if (!(await d.copyExists(copyPath))) throw new SafetySwapError('NOT_FOUND', 'النسخة الاحتياطية غير موجودة');

  // 1) the copy has to prove itself before the live file is touched.
  const copyCheck = await d.verifyCopy(copyPath).catch((): SafetyCheck => ({ ok: false, tables: 0, reason: 'bad' }));
  if (bad(copyCheck)) throw new SafetySwapError('COPY_BAD', 'النسخة دي ناقصة أو فيها خلل، فمش هنرجّع منها. بياناتك زي ما هي ومحصلش أي تغيير.');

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

  // 2) what came back has to prove itself too. If it does not, the file that was there goes back.
  const liveCheck = await d.verifyLive().catch((): SafetyCheck => ({ ok: false, tables: 0, reason: 'bad' }));
  if (bad(liveCheck)) {
    try {
      await d.rollback();
      await d.reopenDatabase();
    } catch {
      // the bad copy is live and the old file is still on the device: say exactly that, never "nothing changed".
      throw new SafetySwapError('RESTORED_BAD_KEPT', 'النسخة رجعت بس فيها خلل، وتعذّر رجوع البيانات القديمة لوحدها. البيانات القديمة محفوظة على الجهاز باسم .before-restore.');
    }
    throw new SafetySwapError('RESTORED_BAD', 'النسخة رجعت بس طلع فيها خلل، فرجّعنا البيانات اللي كانت قبلها. مفيش حاجة اتغيرت.');
  }
  return { bytes: result.bytes ?? 0 };
}
