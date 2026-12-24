/**
 * The in-process (Android) license guard. The Android app has no HTTP server: the UI calls the routers
 * through MiniRouter, so this runs the same rules there and lets the service verify with async WebCrypto.
 * Same allow-lists, same error codes and messages as the desktop build's guard.
 */
import { AppError } from '../core/errors';
import type { LicenseStatus } from '../../../shared/types/license';
import type { MiniHandler } from './miniexpress';
import { featureBlocked, featuresForRequest, FEATURE_LOCKED_MESSAGE, licenseKeyFingerprintAsync } from '../core/license/licenseWeb';
import { LICENSE_PUBLIC_KEY } from '../core/license/publicKey';

/** Expected fingerprint of the shipped verification key, embedded here independently of the
 *  services: swapping the key in publicKey.ts is caught at the guard even if a service is bypassed. */
const EXPECTED_KEY_FINGERPRINT = 'c3df458d27200f29aeb01d3ef0a20dada42d3bda9b7c12135a275eb2df5693d0';
let fingerprintOk: Promise<boolean> | null = null;
const keyIntact = (): Promise<boolean> =>
  (fingerprintOk ??= licenseKeyFingerprintAsync(LICENSE_PUBLIC_KEY).then((f) => f === EXPECTED_KEY_FINGERPRINT).catch(() => false));

const READ = new Set(['GET', 'HEAD', 'OPTIONS']);
const BACKUP_OK = /^\/settings\/backups(\/[^/]+\/verify)?$/;
const UNLOCK_OK = /^\/settings\/pin\/(verify|recover)$/;

export function licenseGuardAsync(service: {
  status(): Promise<LicenseStatus>;
  recheck?(force?: boolean): Promise<LicenseStatus>;
}): MiniHandler {
  return (req, _res, next) => {
    void (async () => {
      if (req.path === '/license' || req.path.startsWith('/license/')) return next();
      // distributed integrity check at the guard: forced before any mutation, throttled for reads
      let s = service.recheck ? await service.recheck(!READ.has(req.method)) : await service.status();
      if (!(await keyIntact()) && s.state === 'active') {
        s = { ...s, state: 'clock', message: 'تعذّر التحقق من سلامة البرنامج على هذا الجهاز. البرنامج في وضع العرض فقط. تواصل معنا.' };
      }
      if (s.state === 'active') {
        // signed feature gating (every feature independent); legacy licences include everything
        if (featureBlocked(s, featuresForRequest(req.path, (req as { query?: Record<string, string> }).query ?? {}, req.method, (req as { body?: unknown }).body))) {
          return next(new AppError('FEATURE_LOCKED', FEATURE_LOCKED_MESSAGE, 403));
        }
        return next();
      }
      if (s.state === 'expired' || s.state === 'clock') {
        if (READ.has(req.method) || (req.method === 'POST' && (BACKUP_OK.test(req.path) || UNLOCK_OK.test(req.path)))) return next();
        return next(new AppError('LICENSE_EXPIRED', s.message, 403));
      }
      next(new AppError('LICENSE_REQUIRED', s.message, 403));
    })().catch(next);
  };
}
