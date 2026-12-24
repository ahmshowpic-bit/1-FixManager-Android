import { sharedAttempts } from './backupGuard';
import { backupRecordCounts } from './backupCounts';
import type { BackupRecordCount, BackupVerification } from '../../../shared/types/settings';
import { isBackupPin } from '../../../shared/backupPin';
/**
 * Android backup service over the Capacitor Filesystem plugin + the live SQLCipher connection.
 *
 * SECURITY DESIGN (reviewed): the device's database key NEVER leaves the plugin's native secret
 * store and is never persisted to the settings table (that would leak it into every .msbak),
 * an API response, or a plain file. Android-created backups are therefore v2: the database image
 * is copied (plain-SQL ATTACH) into a NEW file keyed by scrypt(backup password) — the password alone
 * restores it, on any Android device. Desktop (v1) backups are restored by unwrapping their key
 * from the password and ATTACHing with it. Android-created v2 files need a v2-aware reader to
 * open on desktop (additive desktop change, not assumed here).
 */
import { lifecycleCode, type DiagnosticState } from './lifecycleDiagnostics';
import { copyFailureId } from './backupDiagnostics';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { markSyncInstanceReset } from '@/lib/syncInstanceReset';
import { resetBootstrapAfterRestore } from '../../../backend/src/bridge/bootstrapGuardAsync';
import { AppError } from '../../../backend/src/core/errors';
import {
  packBackupV2, checkBackupV2, readBackupHeaderAny, deriveKeyHex, extractBackupBytes, makeV2Kdf,
  packBackupV3, openBackupV3,
} from '../../../backend/src/modules/settings/backupFormat.async';
import type { BackupHeaderV2, BackupHeaderV3 } from '../../../backend/src/modules/settings/backupFormat.async';
import { canWriteV3 } from '../../../shared/backupWriter';
import type { BackupPhase } from '../../../shared/backupProgress';
import { b64Async, unb64Async, sliceRanges } from '../../../shared/backupBase64';
import { BACKUP_NAME, isPartialName } from '../../../shared/backupName';
import { ensureIdRange } from '../../../backend/src/core/database/idRange';
import type { ADb } from '../../../backend/src/core/database/adb';
import { userTables, backupTables, prefixCreate, copyTablesInto, copyIndexesAndTriggersInto, replaceMainFrom, q } from '../../../backend/src/modules/settings/backupCopy';

const DIR = 'backups';
export { BACKUP_NAME };


export interface BackupInfo { name: string; size: number; createdAt: string; platform?: 'android' | 'pc'; schemaVersion?: number }

/** Small side file so the list can label each backup without reading every (large) .msbak. Losing it only costs one re-read. */
const INDEX = `${DIR}/index.json`;
type Meta = { platform: 'android' | 'pc'; schemaVersion?: number };
async function readIndex(): Promise<Record<string, Meta>> {
  try { const r = await Filesystem.readFile({ path: INDEX, directory: Directory.Data, encoding: Encoding.UTF8 }); const j = JSON.parse(typeof r.data === 'string' ? r.data : await (r.data as Blob).text()) as unknown; return j && typeof j === 'object' ? j as Record<string, Meta> : {}; } catch { return {}; }
}
async function writeIndex(i: Record<string, Meta>): Promise<void> {
  try { await Filesystem.writeFile({ path: INDEX, directory: Directory.Data, encoding: Encoding.UTF8, data: JSON.stringify(i) }); } catch { /* label only: never blocks a backup */ }
}
const metaOf = (h: { v: number; platform?: 'android' | 'pc'; schemaVersion?: number }): Meta => ({ platform: h.platform ?? (h.v === 1 ? 'pc' : 'android'), ...(h.schemaVersion !== undefined ? { schemaVersion: h.schemaVersion } : {}) });

const b64 = (b: Uint8Array): string => { let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!); return btoa(s); };

async function ensureDir(): Promise<void> {
  try { await Filesystem.mkdir({ path: DIR, directory: Directory.Data, recursive: true }); }
  catch {
    // Only accept an existing readable directory, not a permission/disk failure.
    await Filesystem.readdir({ path: DIR, directory: Directory.Data });
  }
}

/**
 * Writes a file in base64 slices, appending each one.
 *
 * The plugin takes ONE base64 string, so writing a whole image meant building it and joining its pieces: at 79.8 MB
 * that was a single 736 ms block, measured (tests-android/backup-progress-proof.ts). Appending 3 MB at a time keeps
 * every string small and every block short, and it is what lets the copy be written as .part and renamed only once
 * it has been read back and verified.
 */
async function writeInSlices(path: string, directory: Directory, bytes: Uint8Array, onProgress?: (done: number, total: number) => void): Promise<void> {
  await Filesystem.deleteFile({ path, directory }).catch(() => undefined);
  let wrote = false;
  for (const [at, end] of sliceRanges(bytes.length)) {
    const part = await b64Async(bytes.subarray(at, end));
    if (wrote) await Filesystem.appendFile({ path, directory, data: part });
    else { await Filesystem.writeFile({ path, directory, data: part }); wrote = true; }
    onProgress?.(end, bytes.length);
  }
  if (!wrote) await Filesystem.writeFile({ path, directory, data: '' });
}

/** Bytes of a file in the app's backups directory. The name is checked by the callers that take one from outside. */
async function readBackupBytes(name: string): Promise<Uint8Array> {
  const r = await Filesystem.readFile({ path: `${DIR}/${name}`, directory: Directory.Data });
  return await unb64Async(typeof r.data === 'string' ? r.data : await (r.data as Blob).text());
}

async function readBackupFile(name: string): Promise<Uint8Array> {
  if (!BACKUP_NAME.test(name)) throw new AppError('NOT_FOUND', 'النسخة غير موجودة', 404);
  try {
    const r = await Filesystem.readFile({ path: `${DIR}/${name}`, directory: Directory.Data });
    return await unb64Async(typeof r.data === 'string' ? r.data : await (r.data as Blob).text());
  } catch { throw new AppError('NOT_FOUND', 'النسخة غير موجودة', 404); }
}

export class AndroidBackupService {
  /**
   * `idBase` is this device's row-id block (backend/src/core/database/idRange.ts). After a restore or a pulled
   * computer backup the imported rows carry another device's ids, which would drag this device's AUTOINCREMENT
   * counter into that device's range; the counter is re-pinned here and again at every start.
   */
  constructor(private readonly db: ADb, private readonly cachePath: string, private readonly idBase?: number) {}

  private async diagnosticState(): Promise<DiagnosticState> {
    const db = this.db as ADb & {backupDiagnosticState?: () => Promise<DiagnosticState>};
    try { return db.backupDiagnosticState ? await db.backupDiagnosticState() : {transaction:null,exportAttached:null}; }
    catch { return {transaction:null,exportAttached:null}; }
  }

  private async step<T>(code: string, label: string, work: () => Promise<T> | T): Promise<T> {
    try { return await work(); }
    catch(error) {
      // Keep an already-classified inner diagnostic. Never display the raw exception message.
      if (error instanceof AppError && /^تعذر إنشاء النسخة:.*\(D2-/s.test(error.message)) throw error;
      const id = lifecycleCode(code, error, await this.diagnosticState());
      throw new AppError('INTERNAL_ERROR', `تعذر إنشاء النسخة: ${label} (${id}). بياناتك الحالية لم تُحذف. أرسل الكود فقط.`, 500);
    }
  }

  /** Restore-side twin of step(): real app errors pass through untouched; a raw native error becomes a fixed stage code (no native text, no paths, no keys). */
  private async restoreStep<T>(code: string, label: string, work: () => Promise<T> | T): Promise<T> {
    try { return await work(); }
    catch (error) {
      if (error instanceof AppError) throw error;
      const id = lifecycleCode(code, error, await this.diagnosticState());
      throw new AppError('INTERNAL_ERROR', `تعذر استرجاع النسخة: ${label} (${id}). بياناتك الحالية لم تتغير. أرسل الكود فقط.`, 500);
    }
  }

  async list(): Promise<BackupInfo[]> {
    await ensureDir();
    let names: string[] = [];
    try {
      const all = (await Filesystem.readdir({ path: DIR, directory: Directory.Data })).files.map((f) => f.name);
      // A copy killed mid-write leaves its .part behind; it is never a copy and is cleaned the next time the list is read.
      for (const n of all.filter(isPartialName)) await Filesystem.deleteFile({ path: `${DIR}/${n}`, directory: Directory.Data }).catch(() => undefined);
      names = all.filter((n) => BACKUP_NAME.test(n));
    } catch { return []; }
    const out: BackupInfo[] = [];
    const index = await readIndex(); let dirty = false;
    for (const name of names) {
      try {
        const st = await Filesystem.stat({ path: `${DIR}/${name}`, directory: Directory.Data });
        let m = index[name];
        if (!m) { try { m = metaOf(readBackupHeaderAny(await readBackupFile(name)).header); index[name] = m; dirty = true; } catch { /* unreadable header: listed without a label */ } }
        out.push({ name, size: st.size, createdAt: new Date(st.mtime).toISOString(), ...(m ?? {}) });
      } catch { /* vanished between readdir and stat */ }
    }
    if (dirty) await writeIndex(index);
    return out.sort((a, b) => b.name.localeCompare(a.name));
  }

  /**
   * Consistent image of the live db in a NEW file, built with plain SQL only (no sqlcipher_export — absent from
   * some SQLCipher builds): ATTACH the target, replay the user-table CREATE statements into it (name-prefixed),
   * copy rows table by table in one transaction. `keyHex` = null attaches an UNENCRYPTED target (v3 only: the
   * image is gzipped and encrypted afterwards, so the file itself carries no key).
   * FTS5 shadow tables (_data/_idx/_content/_docsize/_config) are skipped: inserting into the FTS5
   * virtual table rebuilds them. Indexes/triggers/views are not needed in a data-transport image.
   */
  private async exportDbImage(keyHex: string | null, onProgress?: (fraction: number) => void): Promise<Uint8Array> {
    const say = (f: number): void => { try { onProgress?.(f); } catch { /* progress never fails a copy */ } };
    say(0);
    const tmpName = `msbak-export-${Date.now()}.db`;
    const keyClause = keyHex === null ? "KEY ''" : `KEY "x'${keyHex}'"`;
    // Read through the live connection, not the main database file. Committed WAL rows are visible
    // without forcing a checkpoint (which can fail with a busy/active native cursor).
    try {
      await this.step('BK_ATTACH', keyHex === null ? 'فتح ملف النسخة' : 'فتح ملف النسخة المشفّر', () => this.db.exec(`ATTACH DATABASE '${this.cachePath.replace(/'/g, "''")}/${tmpName}' AS msbak_export ${keyClause}`));
      let copied = false;
      try {
        // Final image is one file; a separate target WAL must never be needed.
        await this.step('BK_IMAGE_JOURNAL', 'تجهيز ملف مستقل', async () => {
          const rows = await this.db.all<Record<string, unknown>>('PRAGMA msbak_export.journal_mode = DELETE');
          if (String(Object.values(rows[0] ?? {})[0]).toLowerCase() !== 'delete') throw new Error('standalone journal mode unavailable');
        });
        // The shop, not this device's sync bookkeeping (backupSlim.ts): the journal was most of the file.
        const tables = await this.step('BK_SCHEMA_READ', 'قراءة بنية البيانات', async () => backupTables(await userTables(this.db)));
        for (const t of tables) await this.step('BK_SCHEMA_CREATE', 'تجهيز جداول النسخة', () => this.db.exec(prefixCreate(t.sql, 'msbak_export')));
        await this.step('BK_COPY', 'نسخ السجلات', () => copyTablesInto(this.db, 'msbak_export', tables, async (operation, table, error) => { const id=lifecycleCode('BK_COPY',error,await this.diagnosticState()); throw new AppError('INTERNAL_ERROR', `تعذر إنشاء النسخة: نسخ السجلات (${id} / ${copyFailureId(operation,table,error)}). بياناتك الحالية لم تُحذف. أرسل الكود فقط.`, 500); }, (done, total) => say(total ? 0.7 * (done / total) : 0)));
        await this.step('BK_OBJECTS', 'فهارس ومحفزات الملف', () => copyIndexesAndTriggersInto(this.db, 'msbak_export', tables));
        copied = true;
      } finally {
        if (copied) await this.step('BK_DETACH', 'إغلاق ملف النسخة', () => this.db.exec('DETACH DATABASE msbak_export'));
        else await this.db.exec('DETACH DATABASE msbak_export').catch(() => undefined);
      }
      say(0.75);   // the image is on disk: the plugin now encodes it and we decode it in slices
      const r = await this.step('BK_IMAGE_READ', 'قراءة ملف النسخة', () => Filesystem.readFile({ path: tmpName, directory: Directory.Cache }));
      const text = typeof r.data === 'string' ? r.data : await (r.data as Blob).text();
      return await unb64Async(text, (done, total) => say(0.75 + 0.25 * (total ? done / total : 1)));
    } finally {
      await this.db.exec('DETACH DATABASE msbak_export').catch(() => undefined);
      const attached = await this.db.all<{name: string}>('PRAGMA database_list').catch(() => null);
      if (attached && !attached.some(x => x.name === 'msbak_export'))
        await Filesystem.deleteFile({ path: tmpName, directory: Directory.Cache }).catch(() => undefined);
    }
  }

  /** ATTACH a database image and prove it opens (wrong password -> not a database). `keyHex` null = unencrypted image (v3). */
  private async probeOpen(dbBytes: Uint8Array, keyHex: string | null, includeCounts = false, onProgress?: (fraction: number) => void): Promise<BackupRecordCount[] | undefined> {
    const say = (f: number): void => { try { onProgress?.(f); } catch { /* progress never fails a copy */ } };
    say(0);
    const tmpName = `msbak-probe-${Date.now()}.db`;
    await writeInSlices(tmpName, Directory.Cache, dbBytes, (done, total) => say(0.4 * (total ? done / total : 1)));
    say(0.45);
    try {
      const keyClause = keyHex === null ? "KEY ''" : `KEY "x'${keyHex}'"`;
      await this.db.exec(`ATTACH DATABASE '${this.cachePath.replace(/'/g, "''")}/${tmpName}' AS msbak_probe ${keyClause}`);
      say(0.5);
      try {
        await this.db.all(`SELECT count(*) AS n FROM msbak_probe.sqlite_master`);
        const checks = await this.db.all<Record<string, unknown>>('PRAGMA msbak_probe.quick_check');
        if (checks.length !== 1 || Object.values(checks[0] ?? {})[0] !== 'ok') throw new Error('integrity check failed');
        say(0.85);
        if ((await this.db.all('PRAGMA msbak_probe.foreign_key_check')).length) throw new Error('relationship check failed');
        say(0.95);
        if(includeCounts){const counts = await backupRecordCounts(this.db,'msbak_probe'); say(1); return counts;}
      }
      finally { await this.db.exec(`DETACH DATABASE msbak_probe`).catch(() => undefined); }
    } catch {
      throw new AppError('VALIDATION_ERROR', 'كلمة مرور النسخة الاحتياطية غير صحيحة', 422);
    } finally {
      await Filesystem.deleteFile({ path: tmpName, directory: Directory.Cache }).catch(() => undefined);
    }
  }

  /**
   * Replace the live database content with the image's, table by table in ONE transaction
   * (delete + reinsert from the attached image; a failure rolls back to the pre-restore state).
   */
  private async importIntoLive(dbBytes: Uint8Array, keyHex: string | null, keepPhoneLock = false): Promise<void> {
    const tmpName = `msbak-restore-${Date.now()}.db`;
    const keyClause = keyHex === null ? "KEY ''" : `KEY "x'${keyHex}'"`;
    // Slices, like the backup side: a 77 MB image in one pass freezes the WebView's only JS thread during a restore too.
    await this.restoreStep('BK_RESTORE_WRITE', 'كتابة ملف النسخة المؤقت', () => writeInSlices(tmpName, Directory.Cache, dbBytes));
    try {
      await this.restoreStep('BK_RESTORE_ATTACH', 'فتح ملف النسخة بالمفتاح', () => this.db.exec(`ATTACH DATABASE '${this.cachePath.replace(/'/g, "''")}/${tmpName}' AS msbak_restore ${keyClause}`));
      try {
        const tables = await userTables(this.db, 'msbak_restore');
        await replaceMainFrom(this.db, 'msbak_restore', tables, { keepPhoneLock });
      } catch (e) {
        if (e instanceof AppError) throw e;
        throw new AppError('VALIDATION_ERROR', 'تعذر الاستيراد: النسخة من إصدار غير متوافق أو تالفة، ولم تتغير بياناتك', 422);
      } finally { await this.db.exec(`DETACH DATABASE msbak_restore`).catch(() => undefined); }
    } finally {
      await Filesystem.deleteFile({ path: tmpName, directory: Directory.Cache }).catch(() => undefined);
    }
    // The imported rows carry the other device's ids, which would drag this device's AUTOINCREMENT counter into that
    // device's block. Re-pin it here, and again at every start (self-healing, so a failure here never fails a good restore).
    if (this.idBase !== undefined) await ensureIdRange(this.db, this.idBase).catch(() => undefined);
  }

  /**
   * Is the data inside this backup the same as the live data? Opened read-only with the backup's own password (so a wrong
   * password throws before anything moves), then compared table by table inside SQLite: equal row counts and empty set
   * differences both ways. The `settings` table is skipped: the phone keeps its own app lock and device keys by design.
   * No row is ever copied into the live database here.
   */
  async sameContent(name: string, password: string): Promise<{ same: boolean; tables: number }> {
    const bytes = await readBackupFile(name);
    const { header } = readBackupHeaderAny(bytes);
    let dbBytes: Uint8Array; let keyHex: string | null;
    if (header.v === 3) { const o = await openBackupV3(bytes, password); dbBytes = o.plainDbBytes; keyHex = null; }
    else if (header.v === 2) { dbBytes = checkBackupV2(bytes).dbBytes; keyHex = deriveKeyHex(password, header.kdf); }
    else {
      const x = await extractBackupBytes(bytes, password);
      dbBytes = x.dbBytes; keyHex = [...x.key].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    const tmpName = `msbak-same-${Date.now()}.db`;
    await writeInSlices(tmpName, Directory.Cache, dbBytes);
    // v3 carries a PLAINTEXT image (keyHex === null), so the attached copy is opened with an empty key — the same
    // clause probeOpen/importIntoLive use. Without this the ATTACH asked for the key "x'null'" and the engine refused
    // it, which surfaced as «كلمة مرور النسخة الاحتياطية غير صحيحة» for a perfectly good v3 file.
    const keyClause = keyHex === null ? "KEY ''" : `KEY "x'${keyHex}'"`;
    try {
      try {
        await this.db.exec(`ATTACH DATABASE '${this.cachePath.replace(/'/g, "''")}/${tmpName}' AS msbak_same ${keyClause}`);
        await this.db.all('SELECT count(*) AS n FROM msbak_same.sqlite_master');
      } catch {
        // the engine refuses the key: same words the verify path uses, and nothing was changed
        throw new AppError('VALIDATION_ERROR', 'كلمة مرور النسخة الاحتياطية غير صحيحة', 422);
      }
      try {
        const tables = (await userTables(this.db, 'msbak_same')).filter((t) => t.name !== 'settings');
        let compared = 0;
        for (const t of tables) {
          try {
            const live = await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM main."${q(t.name)}"`);
            const back = await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM msbak_same."${q(t.name)}"`);
            if (Number(live?.n) !== Number(back?.n)) return { same: false, tables: compared };
            const extra = await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM (SELECT * FROM main."${q(t.name)}" EXCEPT SELECT * FROM msbak_same."${q(t.name)}")`);
            if (Number(extra?.n) !== 0) return { same: false, tables: compared };
            const missing = await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM (SELECT * FROM msbak_same."${q(t.name)}" EXCEPT SELECT * FROM main."${q(t.name)}")`);
            if (Number(missing?.n) !== 0) return { same: false, tables: compared };
            compared++;
          } catch { return { same: false, tables: compared }; }   // a table this build cannot line up (older schema): treat as different
        }
        return { same: true, tables: compared };
      } finally { await this.db.exec('DETACH DATABASE msbak_same').catch(() => undefined); }
    } finally { await Filesystem.deleteFile({ path: tmpName, directory: Directory.Cache }).catch(() => undefined); }
  }

  /**
   * One copy, reporting every stage as it runs.
   *
   * `report` is what the settings card draws: export -> pack (gzip) -> seal (AES) -> save -> verify. Without it the
   * card has only a disabled button, and on a 77.6 MB shop database the packing alone is tens of seconds of nothing
   * (his «زر النسخ حاسه معلق» on 1.0.124). The report is advisory: a throwing listener can never fail a copy.
   */
  async create(password: string, now: Date = new Date(), report?: (phase: BackupPhase, fraction: number) => void): Promise<BackupInfo> {
    const say = (phase: BackupPhase, fraction: number): void => { try { report?.(phase, fraction); } catch { /* progress never fails a copy */ } };
    // The phone's own backups use a 4-digit number; the safety copy taken before a pulled computer backup uses that
    // backup's own password, so the same password opens both. Anything shorter than 6 characters that is not 4 digits is refused.
    if (!isBackupPin(password) && password.length < 6) throw new AppError('VALIDATION_ERROR', 'أدخل ٤ أرقام أو كلمة مرور من ٦ أحرف على الأقل للنسخة الجديدة', 422);
    const name = `backup-${now.toISOString().slice(0, 19).replace(/:/g, '-')}.msbak`;
    say('export', 0);
    await this.step('BK_DIRECTORY', 'الوصول لمجلد النسخ', ensureDir);
    if ((await this.list()).some((b) => b.name === name)) throw new AppError('CONFLICT', 'تم أخذ نسخة في نفس الثانية. أعد المحاولة بعد لحظة.', 409);
    const kdf = await this.step('BK_RANDOM', 'تجهيز التشفير', makeV2Kdf);
    const schemaVersion = (await this.db.all<{ v: number }>('SELECT COALESCE(MAX(version),0) AS v FROM main.schema_migrations').catch(() => []))[0]?.v;
    // v3 (gzip before encryption) is what this build writes; shared/backupWriter.ts decides, and it falls back to v2
    // only when the runtime has no gzip (an old WebView). Under v3 the image is exported unencrypted, gzipped, and
    // only then sealed, so the stored file is about a quarter of v2.
    const writeV3 = canWriteV3();
    const keyHex = writeV3 ? null : await this.step('BK_KEY', 'اشتقاق مفتاح النسخة', () => deriveKeyHex(password, kdf));
    const image = await this.exportDbImage(keyHex, (f) => say('export', f));
    say('export', 1);
    const pack = async (): Promise<{ bytes: Uint8Array; header: BackupHeaderV2 | BackupHeaderV3 }> => writeV3
      ? packBackupV3({
        plainDbBytes: image, password, kdf, now, ...(schemaVersion !== undefined ? { schemaVersion } : {}),
        onProgress: (stage, done, total) => say(stage, total ? done / total : 1),
      })
      : packBackupV2({ encryptedDbBytes: image, password, kdf, now, ...(schemaVersion !== undefined ? { schemaVersion } : {}) });
    const { bytes, header } = await this.step('BK_PACK', 'تجهيز الملف النهائي', async () => {
      if (!writeV3) say('pack', 0);   // v2 has no compression stage; its sha256 pass is the whole of it
      const packed = await pack();
      say('pack', 1); say('seal', 1);
      return packed;
    });
    // Written as .part and renamed only after it has been read back and verified: a copy killed mid-write must never
    // appear in the list as a whole one, and the name is the only thing the list trusts.
    const partName = `${name}.part`;
    try {
      await this.step('BK_WRITE', 'حفظ ملف النسخة', async () => {
        say('save', 0);
        await writeInSlices(`${DIR}/${partName}`, Directory.Data, bytes, (done, total) => say('save', 0.8 * (total ? done / total : 1)));
        say('save', 1);
      });
      await this.step('BK_READBACK', 'قراءة النسخة المحفوظة', async () => {
        try {
          const stored = await readBackupBytes(partName);
          say('verify', 0.15);
          if (writeV3) {
            const { plainDbBytes } = await openBackupV3(stored, password, (stage, done, total) => {
              const f = total ? done / total : 1;
              say('verify', stage === 'open' ? 0.15 + 0.2 * f : 0.35 + 0.2 * f);
            });
            await this.probeOpen(plainDbBytes, null, false, (f) => say('verify', 0.55 + 0.45 * f));
          } else {
            const { dbBytes } = checkBackupV2(stored);
            await this.probeOpen(dbBytes, keyHex, false, (f) => say('verify', 0.15 + 0.85 * f));
          }
          say('verify', 1);
        } catch { throw new Error('saved image verification failed'); }
      });
      await this.step('BK_RENAME', 'إتمام ملف النسخة', () => Filesystem.rename({ from: `${DIR}/${partName}`, to: `${DIR}/${name}`, directory: Directory.Data }));
    } catch (error) {
      // Never leave a file presented as a successful backup if read-back verification failed.
      await Filesystem.deleteFile({ path: `${DIR}/${partName}`, directory: Directory.Data }).catch(() => undefined);
      await Filesystem.deleteFile({ path: `${DIR}/${name}`, directory: Directory.Data }).catch(() => undefined);
      throw error;
    }
    await readIndex().then((i) => { i[name] = metaOf(header); return writeIndex(i); });
    return { name, size: bytes.length, createdAt: header.createdAt, ...metaOf(header) };
  }

  /** Proves the file is intact and the password right, without touching the live database. */
  private readonly attempts = sharedAttempts;

  async verify(name: string, password: string): Promise<BackupVerification> {
    return this.attempts.run(() => this.verifyNow(name, password));
  }

  private async verifyNow(name: string, password: string): Promise<BackupVerification> {
    const bytes = await readBackupFile(name);
    const { header } = readBackupHeaderAny(bytes);
    if (header.v === 3) {
      const { plainDbBytes } = await openBackupV3(bytes, password);
      const counts = await this.probeOpen(plainDbBytes, null, true);
      return { createdAt: header.createdAt, dbBytes: header.dbBytes, counts };
    }
    if (header.v === 2) {
      const { dbBytes } = checkBackupV2(bytes);
      const counts=await this.probeOpen(dbBytes, deriveKeyHex(password, header.kdf), true);
      return { createdAt: header.createdAt, dbBytes: header.dbBytes, counts };
    }
    const x = await extractBackupBytes(bytes, password);
    const counts=await this.probeOpen(x.dbBytes,[...x.key].map(b=>b.toString(16).padStart(2,'0')).join(''),true);
    return { createdAt: x.header.createdAt, dbBytes: x.header.dbBytes, counts };
  }

  async remove(name: string): Promise<void> {
    if (!BACKUP_NAME.test(name)) throw new AppError('NOT_FOUND', 'النسخة غير موجودة', 404);
    await Filesystem.deleteFile({ path: `${DIR}/${name}`, directory: Directory.Data });
    await readIndex().then((i) => { delete i[name]; return writeIndex(i); });
  }

  /** Base64 of the .msbak for the share sheet (the runtime's download handler unwraps it). */
  async fileBase64(name: string): Promise<string> {
    return b64(await readBackupFile(name));
  }

  /** Import a .msbak copied from another device (v1 desktop or v2 Android). */
  async importBytes(bytes: Uint8Array): Promise<BackupInfo> {
    const { header, dataOffset } = readBackupHeaderAny(bytes); // throws if it is not a .msbak
    if (bytes.length !== dataOffset + header.dbBytes) throw new AppError('VALIDATION_ERROR', 'الملف ناقص أو تالف', 422);
    const name = `backup-${header.createdAt.slice(0, 19).replace(/:/g, '-')}.msbak`;
    if (!BACKUP_NAME.test(name)) throw new AppError('VALIDATION_ERROR', 'تاريخ النسخة غير صالح', 422);
    await ensureDir();
    if ((await this.list()).some((b) => b.name === name)) throw new AppError('CONFLICT', 'هذه النسخة موجودة بالفعل', 409);
    await Filesystem.writeFile({ path: `${DIR}/${name}`, directory: Directory.Data, data: b64(bytes) });
    await readIndex().then((i) => { i[name] = metaOf(header); return writeIndex(i); });
    return { name, size: bytes.length, createdAt: header.createdAt, ...metaOf(header) };
  }

  /** Restore v1 (desktop, unwrap key from password) or v2 (Android, derived key) into the live db. */
  async restore(name: string, password: string): Promise<{ staged: true; name: string }> {
    return this.attempts.run(() => this.restoreNow(name, password));
  }

  private async restoreNow(name: string, password: string): Promise<{ staged: true; name: string }> {
    const bytes = await readBackupFile(name);
    const { header } = readBackupHeaderAny(bytes);
    if (header.v === 3) {
      const { plainDbBytes } = await openBackupV3(bytes, password); // wrong password -> 422 before anything changes
      await this.probeOpen(plainDbBytes, null);
      await this.importIntoLive(plainDbBytes, null);
    } else if (header.v === 2) {
      const { dbBytes } = checkBackupV2(bytes);
      const keyHex = deriveKeyHex(password, header.kdf);
      await this.probeOpen(dbBytes, keyHex); // wrong password -> 422 before anything changes
      await this.importIntoLive(dbBytes, keyHex);
    } else {
      const x = await this.restoreStep('BK_RESTORE_UNWRAP', 'فك مفتاح النسخة', () => extractBackupBytes(bytes, password));
      const keyHex = [...x.key].map((b) => b.toString(16).padStart(2, '0')).join('');
      await this.importIntoLive(x.dbBytes, keyHex, true); // v1 = written by the PC: keep this phone's app lock
    }
    // The database was replaced: it must not inherit the pairing state or device identity inside the
    // backup (verified or not) — back to unpaired now, and the next start gives the journal a new id.
    await resetBootstrapAfterRestore(this.db).catch(() => undefined);
    markSyncInstanceReset();
    return { staged: true, name };
  }
}
