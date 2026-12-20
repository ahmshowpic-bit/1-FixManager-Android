/**
 * WebCrypto mirror of license.ts + deviceId.ts for the Android WebView (no node:crypto there).
 * The algorithms and formats are IDENTICAL to the desktop path (ECDSA P-256 / SHA-256, raw r||s
 * IEEE-P1363 signatures, LIC1.<payload>.<sig> codes, SHA-256 device codes) — the owner's existing
 * signing tool produces codes this verifies, unchanged.
 */
import type { LicenseStatus } from '../../../../shared/types/license';
import { LicenseError, daysBetween, extractLicense, judgeMarkers, localDate, normDevice, parseMarkerSlot, validLicensePayload, effectiveFeatures, featureBlocked, featureEntitled, featureForRequest, featuresForRequest, FEATURE_LOCKED_MESSAGE, KNOWN_FEATURES, FREE_PROMO_FEATURES, CLOCK_TOLERANCE_MS, type LicensePayload, type MarkerSlot, type MarkerVerdict, type PublicJwk, type RawMarkerSlots, type VerifyResult } from './license';

export { LicenseError, daysBetween, extractLicense, effectiveFeatures, featureBlocked, featureEntitled, featureForRequest, featuresForRequest, FEATURE_LOCKED_MESSAGE, KNOWN_FEATURES, FREE_PROMO_FEATURES, localDate, normDevice, CLOCK_TOLERANCE_MS };
export type { LicensePayload, MarkerSlot, MarkerVerdict, PublicJwk, RawMarkerSlots, VerifyResult };

const b64urlDecode = (s: string): Uint8Array => {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export async function verifyLicenseTextAsync(input: string, pub: PublicJwk): Promise<VerifyResult> {
  const text = extractLicense(input);
  if (!text) return { ok: false, reason: 'format' };
  const [prefix, p, s] = text.split('.') as [string, string, string];
  try {
    const sig = b64urlDecode(s);
    if (sig.length !== 64) return { ok: false, reason: 'signature' };
    const key = await globalThis.crypto.subtle.importKey('jwk', { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const subtle = globalThis.crypto.subtle as unknown as { verify(a: unknown, k: unknown, sig: Uint8Array, data: Uint8Array): Promise<boolean> };
    const signed = prefix === 'LIC2' ? `LIC2.${p}` : p; // LIC2 domain separation, as the tool signs
    const good = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, new TextEncoder().encode(signed));
    if (!good) return { ok: false, reason: 'signature' };
    const o = JSON.parse(new TextDecoder().decode(b64urlDecode(p))) as Partial<LicensePayload>;
    if (!validLicensePayload(o, prefix === 'LIC2' ? 2 : 1)) return { ok: false, reason: 'format' };
    return { ok: true, payload: o, text };
  } catch {
    return { ok: false, reason: 'signature' };
  }
}

export interface EvalInput { licenseText: string | null; deviceId: string; now: Date; lastSeenMs: number | null; pub: PublicJwk; markerTamper?: boolean; maxActivationsSeen?: number }

/** Async twin of evaluateLicense (same decision tree, same Arabic messages). */
export async function evaluateLicenseAsync(i: EvalInput): Promise<LicenseStatus> {
  const base = { deviceId: i.deviceId, owner: null, expiresAt: null, daysLeft: null, activations: null } as const;
  if (!i.licenseText) return { ...base, state: 'none', message: 'البرنامج غير مفعّل على هذا الجهاز.' };
  const v = await verifyLicenseTextAsync(i.licenseText, i.pub);
  if (!v.ok) return { ...base, state: 'invalid', message: 'كود التفعيل المحفوظ غير صالح. أدخل كود تفعيل جديد.' };
  const p = v.payload;
  const lifetime = p.pl === 'lifetime';
  const known = { deviceId: i.deviceId, owner: p.n, expiresAt: lifetime ? null : p.e, activations: p.k, plan: lifetime ? 'lifetime' as const : 'term' as const, features: effectiveFeatures(p) };
  if (normDevice(p.d) !== normDevice(i.deviceId)) {
    return { ...known, owner: null, expiresAt: null, activations: null, plan: null, features: null, daysLeft: null, state: 'mismatch', message: 'كود التفعيل هذا مخصص لجهاز آخر.' };
  }
  const daysLeft = daysBetween(localDate(i.now), p.e);
  if (i.maxActivationsSeen !== undefined && p.k < i.maxActivationsSeen) {
    return { ...known, daysLeft: lifetime ? null : Math.max(0, daysLeft), state: 'clock', message: 'كود التفعيل المحفوظ أقدم من آخر كود استُخدم على هذا الجهاز. البرنامج في وضع العرض فقط. أدخل أحدث كود تفعيل وصلك من الإعدادات.' };
  }
  if (i.markerTamper) {
    return { ...known, daysLeft: lifetime ? null : Math.max(0, daysLeft), state: 'clock', message: 'تعذّر التحقق من بيانات التفعيل على هذا الجهاز. البرنامج في وضع العرض فقط. صحّح تاريخ الجهاز ووقته، ثم أدخل كود تفعيل ساريًا من الإعدادات.' };
  }
  if (i.lastSeenMs !== null && i.now.getTime() < i.lastSeenMs - CLOCK_TOLERANCE_MS) {
    return { ...known, daysLeft: lifetime ? null : Math.max(0, daysLeft), state: 'clock', message: 'تاريخ الجهاز أقدم من آخر استخدام للبرنامج. صحّح التاريخ والوقت في الإعدادات. البرنامج في وضع العرض فقط.' };
  }
  if (lifetime) {
    return { ...known, daysLeft: null, state: 'active', message: 'الترخيص ساري مدى الحياة على هذا الجهاز.' };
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

// ---------- sealed last-use markers: WebCrypto twins of the license.ts helpers ----------
const sha256HexAsync = async (text: string): Promise<string> => {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
};
export const licenseHashOfAsync = (licenseText: string): Promise<string> => sha256HexAsync(licenseText);
export const licenseKeyFingerprintAsync = (pub: PublicJwk): Promise<string> => sha256HexAsync(`${pub.x}.${pub.y}`);
export const markerChecksumAsync = (deviceId: string, ms: number, counter: number, licenseHash: string, k: number): Promise<string> =>
  sha256HexAsync(`FixManager.license-marker.v1|${normDevice(deviceId)}|${ms}|${counter}|${licenseHash}|${k}`);
export async function markerSlotValuesAsync(deviceId: string, ms: number, counter: number, licenseText: string, k: number): Promise<{ legacy: string; a: string; b: string }> {
  const licenseHash = await licenseHashOfAsync(licenseText);
  const slot: MarkerSlot = { ms, counter, licenseHash, k, checksum: await markerChecksumAsync(deviceId, ms, counter, licenseHash, k) };
  const sealed = JSON.stringify(slot);
  return { legacy: String(ms), a: sealed, b: sealed };
}
/** Same decision tree as the desktop (judgeMarkers), with WebCrypto checksum verification. */
export async function judgeMarkersAsync(raw: RawMarkerSlots, licenseText: string | null, deviceId: string): Promise<MarkerVerdict> {
  const keyOf = (slot: MarkerSlot): string => `${slot.ms}|${slot.counter}|${slot.licenseHash}|${slot.k}|${slot.checksum}`;
  const ok = new Map<string, boolean>();
  for (const rawSlot of [raw.a, raw.b]) {
    const parsed = parseMarkerSlot(rawSlot);
    if (parsed.state === 'parsed') ok.set(keyOf(parsed.slot), parsed.slot.checksum === await markerChecksumAsync(deviceId, parsed.slot.ms, parsed.slot.counter, parsed.slot.licenseHash, parsed.slot.k));
  }
  const licenseHash = licenseText === null ? null : await licenseHashOfAsync(licenseText);
  return judgeMarkers(raw, licenseText, (slot) => ok.get(keyOf(slot)) === true, licenseHash);
}
