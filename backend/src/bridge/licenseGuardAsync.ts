/**
 * Async twin of core/middleware/licenseGuard.ts for the in-process bridge (the Android license
 * service verifies with async WebCrypto). Same allow-lists, same error codes and messages.
 */
import { AppError } from '../core/errors';
import type { LicenseStatus } from '../../../shared/types/license';
import type { MiniHandler } from './miniexpress';

const READ = new Set(['GET', 'HEAD', 'OPTIONS']);
const BACKUP_OK = /^\/settings\/backups(\/[^/]+\/verify)?$/;
const UNLOCK_OK = /^\/settings\/pin\/(verify|recover)$/;

export function licenseGuardAsync(service: { status(): Promise<LicenseStatus> }): MiniHandler {
  return (req, _res, next) => {
    void (async () => {
      if (req.path === '/license' || req.path.startsWith('/license/')) return next();
      const s = await service.status();
      if (s.state === 'active') return next();
      if (s.state === 'expired' || s.state === 'clock') {
        if (READ.has(req.method) || (req.method === 'POST' && (BACKUP_OK.test(req.path) || UNLOCK_OK.test(req.path)))) return next();
        return next(new AppError('LICENSE_EXPIRED', s.message, 403));
      }
      next(new AppError('LICENSE_REQUIRED', s.message, 403));
    })().catch(next);
  };
}
