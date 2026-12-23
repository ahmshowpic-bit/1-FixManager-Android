/**
 * Android override for the settings module's backup endpoints. Mounted at /settings BEFORE the
 * container router: matched paths are answered here (AndroidBackupService over the Capacitor
 * Filesystem plugin); everything else falls through to the container's settings router unchanged.
 *
 * Kept deliberately thin: validation limits live in the service (Arabic AppErrors), the response
 * envelope matches the desktop ({ success, data }) so BackupCard works unchanged.
 */
import { MiniRouter, dispatch, type MiniRequest, type MiniResponse } from '../../../backend/src/bridge/miniexpress';
import { AppError } from '../../../backend/src/core/errors';
import type { AndroidBackupService } from './backupAndroid';
import { clearBackupRun, finishBackupRun, publishBackupProgress } from '../lib/backupRun';

interface BackupMeta { lastBackupAt: string | null }

const bodyOf = (req: { body: unknown }): Record<string, unknown> =>
  (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
const passwordOf = (req: { body: unknown }): string => {
  const p = bodyOf(req).password;
  if (typeof p !== 'string' || !p) throw new AppError('VALIDATION_ERROR', 'كلمة المرور مطلوبة', 422);
  return p;
};
const unb64 = (s: string): Uint8Array => { const bin = atob(s); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); return b; };

/** What the Settings screen needs from the pre-migration safety copies (see platform.ts). */
export interface SafetyCopyPort {
  list(): Promise<Array<{ name: string; size: number; createdAt: string }>>;
  restore(name: string): Promise<{ bytes: number }>;
}

const SAFETY_NAME = /^pre-migration-v\d+-to-v\d+-[0-9T-]+\.db$/;

export function createAndroidBackupRouter(service: AndroidBackupService, containerSettings: MiniRouter, safetyCopies?: SafetyCopyPort): MiniRouter {
  const r = new MiniRouter();
  const rooted = new MiniRouter();
  rooted.use('/settings', containerSettings as never);

  // GET /settings: the container answers shop settings but reports backup.available=false (no
  // BackupOptions on Android). Relay the container's response with the Android service's truth.
  r.get('/', async (req: MiniRequest, res: MiniResponse) => {
    const inner = await dispatch(rooted, 'GET', '/settings', undefined, { authorization: String(req.header?.('authorization') ?? ''), 'x-actor': String(req.header?.('x-actor') ?? '') });
    const body = inner.body as { data?: { backup?: unknown } } | null;
    if (inner.status === 200 && body && typeof body === 'object' && body.data) {
      let lastBackupAt: string | null = null;
      try { lastBackupAt = (await service.list())[0]?.createdAt ?? null; } catch { /* backup storage failure must never hide the lock state */ }
      body.data.backup = {
        available: true, canRestore: true, dir: null,
        lastBackupAt,
      };
    }
    res.status(inner.status).json(body);
  });
  r.get('/backups', async (_req: MiniRequest, res: MiniResponse) => { res.json({ success: true, data: await service.list() }); });
  // Pre-migration safety copies: the manager can see them and put one back without a computer.
  r.get('/safety-copies', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: safetyCopies ? await safetyCopies.list() : [] });
  });
  r.post('/safety-copies/restore', async (req: MiniRequest, res: MiniResponse) => {
    const name = bodyOf(req).name;
    if (typeof name !== 'string' || !SAFETY_NAME.test(name)) throw new AppError('VALIDATION_ERROR', 'اسم النسخة غير صالح', 422);
    if (!safetyCopies) throw new AppError('VALIDATION_ERROR', 'الاسترجاع غير متاح في هذا الوضع', 422);
    const out = await safetyCopies.restore(name);
    res.json({ success: true, data: { restored: true, ...out } });
  });
  r.post('/backups', async (req: MiniRequest, res: MiniResponse) => {
    // Every stage of this copy is drawn by the settings card (lib/backupRun.ts): one number from the export to
    // the verified file, so the press never looks stuck while the phone packs and compresses.
    let created;
    try {
      created = await service.create(passwordOf(req), undefined, publishBackupProgress);
    } catch (error) {
      clearBackupRun();
      throw error;
    }
    finishBackupRun();
    res.status(201).json({ success: true, data: created });
  });
  r.post('/backups/import', async (req: MiniRequest, res: MiniResponse) => {
    const b64 = bodyOf(req).fileBase64;
    if (typeof b64 !== 'string' || !b64) throw new AppError('VALIDATION_ERROR', 'ملف النسخة مطلوب', 422);
    res.status(201).json({ success: true, data: await service.importBytes(unb64(b64)) });
  });
  r.post('/backups/:name/restore', async (req: MiniRequest, res: MiniResponse) => {
    if (bodyOf(req).confirm !== true) throw new AppError('VALIDATION_ERROR', 'يجب تأكيد الاستعادة', 422);
    res.json({ success: true, data: await service.restore(String(req.params.name), passwordOf(req)) });
  });
  r.post('/backups/:name/verify', async (req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: await service.verify(String(req.params.name), passwordOf(req)) });
  });
  // Is the backup's data the same as the live data? Proves the password too; never changes anything.
  r.post('/backups/:name/same', async (req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: await service.sameContent(String(req.params.name), passwordOf(req)) });
  });
  r.get('/backups/:name/file', async (req: MiniRequest, res: MiniResponse) => {
    // The bridge download handler unwraps the TOP-LEVEL fileBase64 into bytes for the share sheet.
    const fileBase64 = await service.fileBase64(String(req.params.name));
    res.json({ success: true, data: { name: String(req.params.name) }, fileBase64 });
  });
  r.delete('/backups/:name', async (req: MiniRequest, res: MiniResponse) => {
    await service.remove(String(req.params.name));
    res.json({ success: true, data: { deleted: true } });
  });
  return r;
}

export type { BackupMeta };
