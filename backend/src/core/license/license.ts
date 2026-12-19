import crypto from 'node:crypto';
import type { LicenseStatus } from '../../../../shared/types/license';

export interface PublicJwk { kty: 'EC'; crv: 'P-256'; x: string; y: string }
/** The 11 independently licensable features, exactly as the license tool issues them. */
export const ALL_FEATURES = [
  'sync', 'reports', 'shortages', 'inventory', 'customers', 'suppliers',
  'repairs', 'treasury', 'backup', 'whatsapp', 'export',
] as const;
/** Features an old `f` list (no `fv`) was able to gate; the other eight stay open. */
export const LEGACY_GATED_FEATURES = ['sync', 'reports', 'shortages'] as const;
/** Lifetime sentinel expiry date the tool issues (pl:'lifetime' iff e is this). */
export const LIFETIME_EXPIRY = '9999-12-31';
/**
 * Signed payload produced by the license tool (final spec):
 *  v1: {v:1,d,n,i,e,k} — LIC1 signature is ECDSA over UTF8(payloadSegment).
 *  v2: {v:2,d,n,i,e,k,t,x,nonce,p,pl[,hw],f,fv:2} — LIC2 signature is ECDSA over
 *      UTF8("LIC2."+payloadSegment) (domain separation from LIC1).
 *  f absent = all features. f without fv = legacy list: only sync/reports/shortages
 *  are gated by it, the other eight features stay open. f with fv:2 = exact subset
 *  of the 11 features. pl:'lifetime' carries e=LIFETIME_EXPIRY.
 */
export interface LicensePayload {
  v: number; d: string; n: string; i: string; e: string; k: number;
  t?: number; x?: number; nonce?: string; p?: number;
  pl?: 'lifetime' | 'term'; hw?: string; f?: string[]; fv?: number;
}

/** Effective entitled features for a verified payload; null = everything (no f). */
export function effectiveFeatures(p: LicensePayload): string[] | null {
  if (p.f === undefined) return null;
  if (p.fv === 2) return [...p.f];
  const gated = new Set<string>(LEGACY_GATED_FEATURES);
  return ALL_FEATURES.filter((f) => !gated.has(f) || p.f!.includes(f));
}

/** A user-facing licensing failure (wrong code, other device, ...). */
export class LicenseError extends Error {
  constructor(message: string) { super(message); this.name = 'LicenseError'; }
}

/** The clock may be this far behind the last time the app ran before we call it tampering (time-zone changes, DST). */
export const CLOCK_TOLERANCE_MS = 24 * 3600 * 1000;

export const normDevice = (s: string): string => s.replace(/\s+/g, '').toUpperCase();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LIC_RE = /LIC[12]\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;

/** Local calendar date, same convention as the license tool. */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function daysBetween(a: string, b: string): number {
  const [y1, m1, d1] = a.split('-').map(Number) as [number, number, number];
  const [y2, m2, d2] = b.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/** Pulls the license out of whatever the customer pasted (the whole WhatsApp message is fine). */
export function extractLicense(text: string): string | null {
  const m = LIC_RE.exec(text.replace(/\s+/g, ''));
  return m ? m[0] : null;
}

export type VerifyResult = { ok: true; payload: LicensePayload; text: string } | { ok: false; reason: 'format' | 'signature' };

/**
 * Payload shape/consistency for a code whose signature already verified. `version` is the
 * LIC1/LIC2 prefix and must match payload v. v2 additionally requires issued/expiry instants
 * (t/x) whose local dates are exactly i/e, x after t, a nonce, and k > p >= 0 (p = previous
 * activation number). Expiry/clock/max-k decisions keep using e/k for both versions.
 */
export function validLicensePayload(o: Partial<LicensePayload>, version: 1 | 2): o is LicensePayload {
  if (o.v !== version || typeof o.d !== 'string' || typeof o.n !== 'string' || typeof o.k !== 'number'
    || typeof o.e !== 'string' || !DATE_RE.test(o.e) || typeof o.i !== 'string' || !DATE_RE.test(o.i)) return false;
  if (version === 1) return o.pl === undefined && o.f === undefined && o.fv === undefined && o.hw === undefined;
  if (o.pl !== undefined && o.pl !== 'lifetime' && o.pl !== 'term') return false;
  if ((o.pl === 'lifetime') !== (o.e === LIFETIME_EXPIRY)) return false;
  if (o.hw !== undefined && (typeof o.hw !== 'string' || o.hw.length < 1 || o.hw.length > 128)) return false;
  if (o.fv !== undefined && o.fv !== 2) return false;
  if (o.fv === 2 && o.f === undefined) return false;
  if (o.f !== undefined && (!Array.isArray(o.f) || o.f.length > 16
    || o.f.some((x) => typeof x !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(x))
    || new Set(o.f).size !== o.f.length)) return false;
  // fv:2 lists are exact subsets of the 11 known features — no unknown names
  if (o.fv === 2 && (o.f!.length > ALL_FEATURES.length
    || o.f!.some((x) => !(ALL_FEATURES as readonly string[]).includes(x)))) return false;
  return Number.isInteger(o.k) && (o.k as number) >= 1
    && Number.isInteger(o.t) && (o.t as number) > 0
    && Number.isInteger(o.x) && (o.x as number) > (o.t as number)
    && typeof o.nonce === 'string' && o.nonce.length >= 1 && o.nonce.length <= 128
    && Number.isInteger(o.p) && (o.p as number) >= 0 && (o.k as number) > (o.p as number)
    && localDate(new Date(o.t as number)) === o.i
    && localDate(new Date(o.x as number)) === o.e;
}

export function verifyLicenseText(input: string, pub: PublicJwk): VerifyResult {
  const text = extractLicense(input);
  if (!text) return { ok: false, reason: 'format' };
  const [prefix, p, s] = text.split('.') as [string, string, string];
  try {
    const sig = Buffer.from(s, 'base64url');
    if (sig.length !== 64) return { ok: false, reason: 'signature' };
    const key = crypto.createPublicKey({ key: pub, format: 'jwk' });
    // the license tool signs with WebCrypto: raw r||s (IEEE P1363), not DER.
    // LIC2 is domain-separated: the signed bytes are "LIC2."+payloadSegment.
    const signed = prefix === 'LIC2' ? `LIC2.${p}` : p;
    const good = crypto.verify('sha256', Buffer.from(signed, 'utf8'), { key, dsaEncoding: 'ieee-p1363' }, sig);
    if (!good) return { ok: false, reason: 'signature' };
    const o = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as Partial<LicensePayload>;
    if (!validLicensePayload(o, prefix === 'LIC2' ? 2 : 1)) return { ok: false, reason: 'format' };
    return { ok: true, payload: o, text };
  } catch {
    return { ok: false, reason: 'signature' };
  }
}

export interface EvalInput { licenseText: string | null; deviceId: string; now: Date; lastSeenMs: number | null; pub: PublicJwk; /** sealed last-use markers failed verification (see judgeMarkers) */ markerTamper?: boolean; /** highest activation number ever sealed in the markers (older-code rollback guard) */ maxActivationsSeen?: number }

/** Pure: turns (stored license, this device, the clock) into the status the app acts on. */
export function evaluateLicense(i: EvalInput): LicenseStatus {
  const base = { deviceId: i.deviceId, owner: null, expiresAt: null, daysLeft: null, activations: null } as const;
  if (!i.licenseText) return { ...base, state: 'none', message: 'البرنامج غير مفعّل على هذا الجهاز.' };
  const v = verifyLicenseText(i.licenseText, i.pub);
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
    return { ...known, daysLeft: lifetime ? null : Math.max(0, daysLeft), state: 'clock', message: 'تاريخ الجهاز أقدم من آخر استخدام للبرنامج. صحّح التاريخ والوقت في ويندوز. البرنامج في وضع العرض فقط.' };
  }
  if (lifetime) {
    return { ...known, daysLeft: null, state: 'active', message: 'الترخيص ساري مدى الحياة على هذا الجهاز.' };
  }
  if (daysLeft <= 0) {
    return { ...known, daysLeft: 0, state: 'expired', message: `انتهى الترخيص بتاريخ ${p.e}. البرنامج في وضع العرض فقط، أدخل كود التجديد من الإعدادات.` };
  }
  return { ...known, daysLeft, state: 'active', message: `الترخيص ساري حتى ${p.e}.` };
}

// ---------- sealed last-use markers (layered offline tamper evidence) ----------
// The last time the app ran is kept in three places: the legacy plain value
// (license_last_seen_ms) plus two sealed JSON slots {ms, counter, licenseHash, checksum}.
// checksum = SHA-256 over a domain string + deviceId + ms + counter + licenseHash, so editing
// any field (or copying slots from another device / another licence) breaks verification.
// counter only ever increases, one step per marker persist. This is tamper-EVIDENT, not a
// secret: it defeats clock rollback, marker deletion and casual editing offline; a determined
// attacker who re-seals every slot consistently is out of scope for offline protection.

/** Settings keys for the three marker slots (device-bound: never carried by a backup or sync). */
export const MARKER_KEYS = { legacy: 'license_last_seen_ms', a: 'license_marker_a', b: 'license_marker_b' } as const;
export interface MarkerSlot { ms: number; counter: number; licenseHash: string; /** highest activation number (payload k) seen on this device */ k: number; checksum: string }
/** Raw stored values; null = the row/file is absent. */
export interface RawMarkerSlots { legacy: string | null; a: string | null; b: string | null }

export type MarkerVerdict =
  | { kind: 'none'; maxMs: null; maxCounter: 0; maxK: 0 }
  | { kind: 'legacy'; maxMs: number; maxCounter: 0; maxK: 0 }
  | { kind: 'ok'; maxMs: number; maxCounter: number; maxK: number }
  | { kind: 'tamper'; maxMs: number | null; maxCounter: number; maxK: number };

const sha256Hex = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
/** Fingerprint of the shipped licence verification key. The expected value is embedded
 *  independently in several modules (both services, the guard) so swapping the key in
 *  publicKey.ts alone is detected as tampering everywhere. */
export const licenseKeyFingerprint = (pub: PublicJwk): string => sha256Hex(`${pub.x}.${pub.y}`);
export const licenseHashOf = (licenseText: string): string => sha256Hex(licenseText);
export const markerChecksum = (deviceId: string, ms: number, counter: number, licenseHash: string, k: number): string =>
  sha256Hex(`FixManager.license-marker.v1|${normDevice(deviceId)}|${ms}|${counter}|${licenseHash}|${k}`);
export function sealMarker(deviceId: string, ms: number, counter: number, licenseText: string, k: number): MarkerSlot {
  const licenseHash = licenseHashOf(licenseText);
  return { ms, counter, licenseHash, k, checksum: markerChecksum(deviceId, ms, counter, licenseHash, k) };
}
export const serializeMarker = (slot: MarkerSlot): string => JSON.stringify(slot);
/** All three stored values for one persist step (legacy stays a plain number for older builds). */
export function markerSlotValues(deviceId: string, ms: number, counter: number, licenseText: string, k: number): { legacy: string; a: string; b: string } {
  const sealed = serializeMarker(sealMarker(deviceId, ms, counter, licenseText, k));
  return { legacy: String(ms), a: sealed, b: sealed };
}

type ParsedSlot = { state: 'missing' } | { state: 'corrupt' } | { state: 'parsed'; slot: MarkerSlot };
export function parseMarkerSlot(raw: string | null): ParsedSlot {
  if (raw === null || raw === '') return { state: 'missing' };
  try {
    const o = JSON.parse(raw) as Partial<MarkerSlot>;
    if (!Number.isFinite(o.ms) || (o.ms as number) <= 0 || !Number.isInteger(o.counter) || (o.counter as number) < 1
      || !Number.isInteger(o.k) || (o.k as number) < 0
      || typeof o.licenseHash !== 'string' || !/^[0-9a-f]{64}$/.test(o.licenseHash)
      || typeof o.checksum !== 'string' || !/^[0-9a-f]{64}$/.test(o.checksum)) return { state: 'corrupt' };
    return { state: 'parsed', slot: o as MarkerSlot };
  } catch { return { state: 'corrupt' }; }
}

/**
 * Judges the three slots against the licence actually stored. `checksumOk` is injected so the
 * WebCrypto twin can verify asynchronously; the decision tree itself is shared.
 *  - nothing stored: 'none' (fresh install; with a licence present the service treats it as tamper)
 *  - legacy only: pre-sealing install, seed the sealed slots on the first refresh
 *  - any sealed slot corrupt / bad checksum / bound to another licence, a slot missing while
 *    others exist, sealed slots disagreeing beyond one interrupted persist (counter step of 1
 *    with ms moving the same way), or the legacy value rolled back below both sealed slots:
 *    'tamper'. The legacy value ahead of the sealed slots is one interrupted persist (it is
 *    written first), so it simply raises maxMs.
 */
export function judgeMarkers(raw: RawMarkerSlots, licenseText: string | null, checksumOk: (slot: MarkerSlot) => boolean, licenseHash: string | null): MarkerVerdict {
  const legacyMs = raw.legacy !== null && raw.legacy !== '' && Number.isFinite(Number(raw.legacy)) && Number(raw.legacy) > 0 ? Number(raw.legacy) : null;
  const legacyCorrupt = raw.legacy !== null && raw.legacy !== '' && legacyMs === null;
  const pa = parseMarkerSlot(raw.a);
  const pb = parseMarkerSlot(raw.b);
  const sealed = [pa, pb].filter((x): x is { state: 'parsed'; slot: MarkerSlot } => x.state === 'parsed').map((x) => x.slot);
  const maxCounter = sealed.reduce((m, s) => Math.max(m, s.counter), 0);
  const maxK = sealed.reduce((m, s) => Math.max(m, s.k), 0);
  const maxMs = Math.max(legacyMs ?? 0, ...sealed.map((s) => s.ms)) || null;
  const tamper: MarkerVerdict = { kind: 'tamper', maxMs, maxCounter, maxK };
  if (legacyCorrupt) return tamper;
  if (pa.state === 'corrupt' || pb.state === 'corrupt') return tamper;
  if (sealed.length === 0) {
    if (legacyMs === null) return { kind: 'none', maxMs: null, maxCounter: 0, maxK: 0 };
    return { kind: 'legacy', maxMs: legacyMs, maxCounter: 0, maxK: 0 };
  }
  // a sealed slot exists: every slot must exist (deleting one is the classic bypass)
  if (sealed.length < 2 || legacyMs === null) return tamper;
  for (const s of sealed) {
    if (!checksumOk(s)) return tamper;
    if (licenseText !== null && licenseHash !== null && s.licenseHash !== licenseHash) return tamper;
  }
  const [x, y] = sealed as [MarkerSlot, MarkerSlot];
  if (x.counter === y.counter) { if (x.ms !== y.ms || x.k !== y.k || x.licenseHash !== y.licenseHash) return tamper; }
  else {
    const [lo, hi] = x.counter < y.counter ? [x, y] : [y, x];
    if (hi.counter - lo.counter > 1 || hi.ms < lo.ms || hi.k < lo.k || x.licenseHash !== y.licenseHash) return tamper;
  }
  if (legacyMs < Math.min(x.ms, y.ms)) return tamper;
  return { kind: 'ok', maxMs: maxMs as number, maxCounter, maxK };
}

/** Node checksum verification for judgeMarkers. */
export const markerChecksumOk = (deviceId: string) => (slot: MarkerSlot): boolean =>
  slot.checksum === markerChecksum(deviceId, slot.ms, slot.counter, slot.licenseHash, slot.k);

// ---------- feature gating ----------
/** Every independently licensable feature. The signed payload list `f` is the whole
 *  entitlement: a feature works iff it is listed (legacy / no-`f` licences list
 *  everything by absence). Locking one feature must never break another, so each
 *  request maps to only its own feature(s) below — cross-feature work inside the
 *  services (a repair payment moving the drawer, sync applying a snapshot) never
 *  passes through this guard and is unaffected by the other feature's lock. */
export const KNOWN_FEATURES = ALL_FEATURES;
export type KnownFeature = (typeof KNOWN_FEATURES)[number];
/** The free limited promo subset an issuer puts in `f` for a promo licence: the core
 *  shop day (repairs + customers + inventory) plus backup, so promo data is never
 *  held hostage. Everything else (sync/reports/shortages/suppliers/treasury/
 *  whatsapp/export) stays locked behind the upgrade banner. There is still no
 *  unlicensed free tier: no code at all remains locked from the first run. */
export const FREE_PROMO_FEATURES = ['repairs', 'customers', 'inventory', 'backup'] as const;
export const FEATURE_LOCKED_MESSAGE = 'هذه الميزة غير متاحة في خطتك الحالية. تواصل معنا لترقية خطتك وتفعيلها على هذا الجهاز.';

/** What a request needs: every feature in `all`, plus at least one of `any`
 *  (empty = no requirement). `any` is only for housekeeping another entitled
 *  feature owns (sync duplicate merge) and the phone-number fix inside repairs. */
export interface FeatureRequirement { all: string[]; any: string[] }
const req = (all: string[] = [], any: string[] = []): FeatureRequirement => ({ all, any });
const NONE = req();

/**
 * Which signed feature(s) a request needs. Shortages has no own endpoint: it is the
 * low/out stock views (alerts + filtered item list) the shortages report is built
 * from, and it stands alone — shortages without inventory still shows the report,
 * inventory without shortages still lists ordinary stock.
 *
 * Deliberately ungated (core, so no lock can strand the owner or another feature):
 *  - /dashboard (home aggregate; each section page behind it is gated itself),
 *    /settings (shop details, PIN, lock), /license, safety-copy recovery;
 *  - narrow read-only lookups another entitled feature needs to function:
 *    customer phone lookup (repairs intake), item search/categories/models/brands
 *    (repair part picker, supplier invoice). The full modules — list, summary,
 *    create/edit/delete — stay gated.
 * WhatsApp has no backend endpoint (it opens the customer's own chat); it is
 * gated at the single frontend choke point (lib/whatsapp.ts sendWhatsApp), and
 * the activation-support chat is never gated. Export likewise gates the PDF/CSV/
 * print/share actions in the UI, plus any /export or /print endpoint here.
 */
export function featuresForRequest(
  path: string,
  query: Record<string, string> = {},
  method = 'GET',
  body?: unknown,
): FeatureRequirement {
  const m = method.toUpperCase();
  // an export/print of a module needs that module AND export; viewing it needs only the module
  if (/(^|\/)(export|print)(\/|$)/.test(path)) {
    const mod = /^\/(reports|inventory|customers|suppliers|repairs|treasury)(\/|$)/.exec(path)?.[1];
    return req(mod ? [mod, 'export'] : ['export']);
  }
  if (/^\/sync(\/|$)/.test(path)) return req(['sync']);
  if (/^\/reports(\/|$)/.test(path)) return req(['reports']);
  if (path === '/inventory/alerts') return req(['shortages']);
  if (path === '/inventory/items' && (query.status === 'out' || query.status === 'low')) return req(['shortages']);
  if (m === 'GET' && (path === '/inventory/items/search' || path === '/inventory/categories'
    || path === '/inventory/models' || path === '/inventory/brands')) return NONE;
  if (m === 'GET' && /^\/inventory\/items\/\d+$/.test(path)) return req([], ['inventory', 'suppliers']);
  if (/^\/inventory(\/|$)/.test(path)) return req(['inventory']);
  if (m === 'GET' && path === '/customers/search') return NONE;
  if (m === 'PATCH' && /^\/customers\/\d+$/.test(path)
    && typeof body === 'object' && body !== null
    && Object.keys(body as Record<string, unknown>).every((k) => k === 'phone')) {
    return req([], ['customers', 'repairs']); // adding a missing number from inside a repair
  }
  if (/^\/customers(\/|$)/.test(path)) return req(['customers']);
  if (/^\/suppliers(\/|$)/.test(path)) return req(['suppliers']);
  if (/^\/repairs\/duplicates\/\d+\/(merge|leave)$/.test(path)) return req([], ['sync', 'repairs']);
  if (/^\/repairs(\/|$)/.test(path)) return req(['repairs']);
  if (/^\/treasury(\/|$)/.test(path)) return req(['treasury']);
  if (/^\/settings\/backups(\/|$)/.test(path)) return req(['backup']);
  return NONE;
}
/** First required feature, for callers that only need a label. */
export function featureForRequest(path: string, query: Record<string, string> = {}, method = 'GET', body?: unknown): string | null {
  const r = featuresForRequest(path, query, method, body);
  return r.all[0] ?? r.any[0] ?? null;
}
/** Legacy licences (features null) include everything. Only an active licence is gated:
 *  expired/tamper view-only keeps read access to the owner's own data and backups. */
export function featureEntitled(status: LicenseStatus, feature: string): boolean {
  if (status.state !== 'active') return false;
  return status.features === null || status.features === undefined || status.features.includes(feature);
}
export function featureBlocked(
  status: LicenseStatus,
  feature: string | string[] | FeatureRequirement | null,
): boolean {
  if (feature === null || status.state !== 'active') return false;
  const r: FeatureRequirement = typeof feature === 'string'
    ? req([feature])
    : Array.isArray(feature) ? req(feature) : feature;
  if (r.all.some((f) => !featureEntitled(status, f))) return true;
  if (r.any.length > 0 && !r.any.some((f) => featureEntitled(status, f))) return true;
  return false;
}
