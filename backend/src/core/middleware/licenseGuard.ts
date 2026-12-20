import type { RequestHandler } from 'express';
import { AppError } from '../errors';
import type { LicenseService } from '../license/licenseService';
import { featureBlocked, featuresForRequest, FEATURE_LOCKED_MESSAGE, licenseKeyFingerprint } from '../license/license';
import { LICENSE_PUBLIC_KEY } from '../license/publicKey';

/** Expected fingerprint of the shipped verification key, embedded here independently of the services. */
const EXPECTED_KEY_FINGERPRINT = 'c3df458d27200f29aeb01d3ef0a20dada42d3bda9b7c12135a275eb2df5693d0';

const READ = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Still allowed when the license is expired: creating/verifying a backup, so the owner can always save the data. */
const BACKUP_OK = /^\/settings\/backups(\/[^/]+\/verify)?$/;
/** Also allowed: unlocking the app lock (PIN / recovery key). Otherwise an expired license plus a PIN would lock the owner out of his own data. */
const UNLOCK_OK = /^\/settings\/pin\/(verify|recover)$/;

/**
 * Runs after the session-token guard. Active license: everything passes. Expired license (or a clock set back):
 * read-only mode. No usable license at all: everything except /license is refused.
 */
export function licenseGuard(service: Pick<LicenseService, 'status' | 'recheck'>): RequestHandler {
  return (req, _res, next) => {
    if (req.path === '/license' || req.path.startsWith('/license/')) return next();
    // distributed integrity check at the guard: forced before any mutation, throttled for reads
    let s = service.recheck(!READ.has(req.method));
    if (licenseKeyFingerprint(LICENSE_PUBLIC_KEY) !== EXPECTED_KEY_FINGERPRINT && s.state === 'active') {
      s = { ...s, state: 'clock', message: 'تعذّر التحقق من سلامة البرنامج على هذا الجهاز. البرنامج في وضع العرض فقط. تواصل معنا.' };
    }
    if (s.state === 'active') {
      if (featureBlocked(s, featuresForRequest(req.path, (req.query ?? {}) as Record<string, string>, req.method, req.body))) {
        return next(new AppError('FEATURE_LOCKED', FEATURE_LOCKED_MESSAGE, 403));
      }
      return next();
    }
    if (s.state === 'expired' || s.state === 'clock') {
      if (READ.has(req.method) || (req.method === 'POST' && (BACKUP_OK.test(req.path) || UNLOCK_OK.test(req.path)))) return next();
      return next(new AppError('LICENSE_EXPIRED', s.message, 403));
    }
    next(new AppError('LICENSE_REQUIRED', s.message, 403));
  };
}
