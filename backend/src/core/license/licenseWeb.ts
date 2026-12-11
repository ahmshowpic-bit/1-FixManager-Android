/**
 * WebCrypto mirror of license.ts + deviceId.ts for the Android WebView (no node:crypto there).
 * The algorithms and formats are IDENTICAL to the desktop path (ECDSA P-256 / SHA-256, raw r||s
 * IEEE-P1363 signatures, LIC1.<payload>.<sig> codes, SHA-256 device codes) — the owner's existing
 * signing tool produces codes this verifies, unchanged.
 */
import type { LicenseStatus } from '../../../../shared/types/license';
import { LicenseError, daysBetween, extractLicense, localDate, normDevice, CLOCK_TOLERANCE_MS, type LicensePayload, type PublicJwk, type VerifyResult } from './license';

export { LicenseError, daysBetween, extractLicense, localDate, normDevice, CLOCK_TOLERANCE_MS };
export type { LicensePayload, PublicJwk, VerifyResult };

const b64urlDecode = (s: string): Uint8Array => {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function verifyLicenseTextAsync(input: string, pub: PublicJwk): Promise<VerifyResult> {
  const text = extractLicense(input);
  if (!text) return { ok: false, reason: 'format' };
  const [, p, s] = text.split('.') as [string, string, string];
  try {
    const sig = b64urlDecode(s);
    if (sig.length !== 64) return { ok: false, reason: 'signature' };
    const key = await globalThis.crypto.subtle.importKey('jwk', { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const subtle = globalThis.crypto.subtle as unknown as { verify(a: unknown, k: unknown, sig: Uint8Array, data: Uint8Array): Promise<boolean> };
    const good = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, new TextEncoder().encode(p));
    if (!good) return { ok: false, reason: 'signature' };
    const o = JSON.parse(new TextDecoder().decode(b64urlDecode(p))) as Partial<LicensePayload>;
    if (o.v !== 1 || typeof o.d !== 'string' || typeof o.n !== 'string' || typeof o.k !== 'number'
      || typeof o.e !== 'string' || !DATE_RE.test(o.e) || typeof o.i !== 'string' || !DATE_RE.test(o.i)) return { ok: false, reason: 'format' };
    return { ok: true, payload: o as LicensePayload, text };
  } catch {
    return { ok: false, reason: 'signature' };
  }
}

export interface EvalInput { licenseText: string | null; deviceId: string; now: Date; lastSeenMs: number | null; pub: PublicJwk }

/** Async twin of evaluateLicense (same decision tree, same Arabic messages). */
export async function evaluateLicenseAsync(i: EvalInput): Promise<LicenseStatus> {
  const base = { deviceId: i.deviceId, owner: null, expiresAt: null, daysLeft: null, activations: null } as const;
  if (!i.licenseText) return { ...base, state: 'none', message: 'البرنامج غير مفعّل على هذا الجهاز.' };
  const v = await verifyLicenseTextAsync(i.licenseText, i.pub);
  if (!v.ok) return { ...base, state: 'invalid', message: 'كود التفعيل المحفوظ غير صالح. أدخل كود تفعيل جديد.' };
  const p = v.payload;
  const known = { deviceId: i.deviceId, owner: p.n, expiresAt: p.e, activations: p.k };
  if (normDevice(p.d) !== normDevice(i.deviceId)) {
    return { ...known, owner: null, expiresAt: null, activations: null, daysLeft: null, state: 'mismatch', message: 'كود التفعيل هذا مخصص لجهاز آخر.' };
  }
  const daysLeft = daysBetween(localDate(i.now), p.e);
  if (i.lastSeenMs !== null && i.now.getTime() < i.lastSeenMs - CLOCK_TOLERANCE_MS) {
    return { ...known, daysLeft: Math.max(0, daysLeft), state: 'clock', message: 'تاريخ الجهاز أقدم من آخر استخدام للبرنامج. صحّح التاريخ والوقت في الإعدادات. البرنامج في وضع العرض فقط.' };
  }
  if (daysLeft <= 0) {
    return { ...known, daysLeft: 0, state: 'expired', message: `انتهى الترخيص بتاريخ ${p.e}. البرنامج في وضع العرض فقط، أدخل كود التجديد من الإعدادات.` };
  }
  return { ...known, daysLeft, state: 'active', message: `الترخيص ساري حتى ${p.e}.` };
}

/** Async twin of makeDeviceId: SHA-256 of the app-scoped raw id, 20 hex chars grouped 4-4-4-4-4. */
export async function makeDeviceIdAsync(rawMachineId: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`MaintenanceShop.device.v1|${rawMachineId}`));
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase().slice(0, 20);
  return hex.match(/.{4}/g)!.join('-');
}
