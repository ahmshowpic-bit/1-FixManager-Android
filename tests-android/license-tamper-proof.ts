// Adversarial proof for layered offline tamper protection (Android async service + node twin + PIN lockout).
// Test-only ephemeral signing key; no production licence, device or data is touched.
import crypto from 'node:crypto';
import { localDate, markerSlotValues, verifyLicenseText, type PublicJwk, type RawMarkerSlots } from '../backend/src/core/license/license';
import { verifyLicenseTextAsync } from '../backend/src/core/license/licenseWeb';
import { AsyncLicenseService, type AsyncLicenseStorage } from '../backend/src/core/license/licenseService.web';
import { LicenseService, type LicenseStorage } from '../backend/src/core/license/licenseService';
import { PinService, seal } from '../backend/src/modules/settings/pin.service';
import { StaffService } from '../backend/src/modules/settings/staff.service';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, detail = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : ' ' + detail}`); };

const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pub = kp.publicKey.export({ format: 'jwk' }) as unknown as PublicJwk;
const DEV = 'AAAA-BBBB-CCCC-DDDD-EEEE';
const OTHER = 'ZZZZ-YYYY-XXXX-WWWW-VVVV';
const DAY = 86_400_000;
const T0 = new Date('2026-12-10T12:00:00').getTime();

function sign(device: string, expiry: string, k = 1): string {
  const p = Buffer.from(JSON.stringify({ v: 1, d: device, n: 'Fixture', i: '2026-11-01', e: expiry, k }), 'utf8').toString('base64url');
  const sig = crypto.sign('sha256', Buffer.from(p, 'utf8'), { key: kp.privateKey, dsaEncoding: 'ieee-p1363' });
  return `LIC1.${p}.${sig.toString('base64url')}`;
}
const goodCode = sign(DEV, '2027-12-01');
const renewCode = sign(DEV, '2028-12-01', 2);
const expiredCode = sign(DEV, '2026-12-01');
const otherCode = sign(OTHER, '2027-12-01');

interface Mem { lic: string | null; markers: RawMarkerSlots; session: Record<string, string>; shop: Record<string, string> }
const freshMem = (): Mem => ({ lic: null, markers: { legacy: null, a: null, b: null }, session: { sync_device_uid: 'uid-1', sync_shop_id: 'shop-1' }, shop: { customers: 'row-1', drawer: '500' } });
const clone = (m: Mem): Mem => ({ lic: m.lic, markers: { ...m.markers }, session: { ...m.session }, shop: { ...m.shop } });
function asyncStorage(m: Mem): AsyncLicenseStorage {
  return {
    readLicense: async () => m.lic,
    writeLicense: async (t) => { m.lic = t; },
    readMarkers: async () => ({ ...m.markers }),
    writeMarkers: async (v) => { m.markers = { ...v }; },
    wipeLicenceAndSession: async () => { m.lic = null; m.session = {}; },
  };
}
let now = T0;
const openAsync = (m: Mem, device = DEV) =>
  AsyncLicenseService.open({ deviceId: device, storage: asyncStorage(m), pub, now: () => new Date(now) });
const stateOf = async (m: Mem, device = DEV) => (await (await openAsync(m, device)).status()).state;

// ---- fresh install: no licence, no markers -> locked, not tamper; refresh writes nothing
now = T0;
{
  const m = freshMem();
  const s = await (await openAsync(m)).refresh();
  check('fresh install: none (no trial, no tamper)', s.state === 'none');
  check('fresh install: refresh seals no markers', m.markers.legacy === null && m.markers.a === null && m.markers.b === null);
  let rejected = false;
  try { await (await openAsync(m)).activate(expiredCode); } catch { rejected = true; }
  check('expired code on fresh install rejected', rejected && m.lic === null);
  rejected = false;
  try { await (await openAsync(m)).activate(otherCode); } catch { rejected = true; }
  check('other-device code rejected', rejected && m.lic === null);
}

// ---- activation seals all three slots; counter starts at 1 and only moves forward
const base = freshMem();
{
  const svc = await openAsync(base);
  const s = await svc.activate(goodCode);
  check('valid activation: active', s.state === 'active');
  const a = JSON.parse(base.markers.a!) as { ms: number; counter: number };
  check('activation seals legacy+a+b, counter 1', base.markers.legacy === String(T0) && base.markers.a === base.markers.b && a.ms === T0 && a.counter === 1);
  now = T0 + DAY;
  await (await openAsync(base)).refresh();
  const a2 = JSON.parse(base.markers.a!) as { ms: number; counter: number };
  check('next-day refresh re-seals, counter 2', a2.ms === T0 + DAY && a2.counter === 2 && base.markers.legacy === String(T0 + DAY));
}
const sealed = clone(base); // licence + markers at T0+1d, counter 2
now = T0 + DAY;
check('sealed state reopens active', await stateOf(clone(sealed)) === 'active');
{
  const m = clone(sealed);
  check('copied licence+markers on other device: tamper clock, licence wiped', await stateOf(m, OTHER) === 'clock' && m.lic === null && Object.keys(m.session).length === 0);
}

// ---- edited licence text (expiry pushed out, signature now wrong)
{
  const m = clone(sealed);
  const [, p, sig] = m.lic!.split('.') as [string, string, string];
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as { e: string };
  payload.e = '2099-01-01';
  m.lic = `LIC1.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${sig}`;
  check('edited licence expiry: tamper clock, licence wiped, shop intact', await stateOf(m) === 'clock' && m.lic === null && m.shop.customers === 'row-1');
}

// ---- clock rollback: view-only clock state, refresh must not re-seal/launder
{
  const m = clone(sealed);
  now = T0 + DAY - 10 * DAY;
  const svc = await openAsync(m);
  const s = await svc.refresh();
  check('clock rolled back 10d: clock (view-only)', s.state === 'clock');
  check('rollback refresh leaves markers untouched', m.markers.a === sealed.markers.a && m.markers.legacy === sealed.markers.legacy);
  let rejected = false;
  try { await svc.activate(renewCode); } catch { rejected = true; }
  check('activation with rolled-back clock rejected (no laundering)', rejected);
  check('still clock after rejected activation', await stateOf(m) === 'clock');
  // opportunistic trusted time: server disagrees with the rolled clock -> nothing changes
  check('recoverClock: server disagrees -> stays clock', await svc.recoverClock(async () => T0 + DAY) === false && (await svc.status()).state === 'clock');
  check('recoverClock: offline -> stays clock', await svc.recoverClock(async () => null) === false);
  now = T0 + DAY;
  check('clock corrected: active again', await stateOf(m) === 'active');
}

// ---- trusted time agreeing with the device clock re-seals (marker was set forward wrongly)
{
  const m = clone(sealed);
  now = T0 + DAY - 10 * DAY;
  const svc = await openAsync(m);
  const ok = await svc.recoverClock(async () => now);
  const a = JSON.parse(m.markers.a!) as { ms: number; counter: number };
  check('recoverClock: trusted agrees -> re-sealed, counter still forward', ok && (await svc.status()).state === 'active' && a.ms === now && a.counter === 3);
  now = T0 + DAY;
}

// ---- delete / corrupt each marker slot -> tamper clock state (never a bypass)
for (const slot of ['legacy', 'a', 'b'] as const) {
  const m = clone(sealed); m.markers[slot] = null;
  const s = await (await openAsync(m)).status();
  check(`delete marker ${slot}: clock tamper`, s.state === 'clock' && s.message.includes('تعذّر التحقق'), s.state + ' ' + s.message);
}
{
  const m = clone(sealed); m.markers = { legacy: null, a: null, b: null };
  check('delete all markers with licence present: clock tamper', await stateOf(m) === 'clock');
}
for (const [name, mutate] of [
  ['legacy garbage', (m: Mem) => { m.markers.legacy = 'garbage'; }],
  ['a not json', (m: Mem) => { m.markers.a = 'not-json'; }],
  ['b checksum flipped', (m: Mem) => { const o = JSON.parse(m.markers.b!); o.checksum = '0'.repeat(64); m.markers.b = JSON.stringify(o); }],
  ['a ms edited down (checksum breaks)', (m: Mem) => { const o = JSON.parse(m.markers.a!); o.ms -= 30 * DAY; m.markers.a = JSON.stringify(o); }],
  ['a counter edited (checksum breaks)', (m: Mem) => { const o = JSON.parse(m.markers.a!); o.counter = 1; m.markers.a = JSON.stringify(o); }],
  ['a k lowered (checksum breaks)', (m: Mem) => { const o = JSON.parse(m.markers.a!); o.k = 0; m.markers.a = JSON.stringify(o); }],
  ['legacy rolled below sealed slots', (m: Mem) => { m.markers.legacy = String(T0 - 30 * DAY); }],
  ['sealed slots re-sealed with disagreeing ms, same counter', (m: Mem) => { m.markers.a = markerSlotValues(DEV, T0, 2, m.lic!, 1).a; }],
  ['counter jump between slots (re-sealed)', (m: Mem) => { m.markers.a = markerSlotValues(DEV, T0 + DAY, 9, m.lic!, 1).a; }],
  ['counter rollback vs ms order (re-sealed)', (m: Mem) => { m.markers.a = markerSlotValues(DEV, T0 + 5 * DAY, 1, m.lic!, 1).a; }],
  ['slots bound to another licence (re-sealed)', (m: Mem) => { const v = markerSlotValues(DEV, T0 + DAY, 2, renewCode, 2); m.markers.a = v.a; m.markers.b = v.b; }],
  ['slots copied from another device (re-sealed)', (m: Mem) => { const v = markerSlotValues(OTHER, T0 + DAY, 2, m.lic!, 1); m.markers.a = v.a; m.markers.b = v.b; }],
] as Array<[string, (m: Mem) => void]>) {
  const m = clone(sealed); mutate(m);
  check(`tamper: ${name} -> clock`, await stateOf(m) === 'clock');
}
// crash tolerance: one interrupted persist (counter step of 1, ms moving the same way) is not tamper
{
  const m = clone(sealed);
  m.markers.b = markerSlotValues(DEV, T0, 1, m.lic!, 1).b;
  check('crash tolerance: slots one persist apart -> active', await stateOf(m) === 'active');
  const m2 = clone(sealed);
  m2.markers.legacy = String(T0 + 2 * DAY); // legacy written first, crash before sealed slots
  now = T0 + 2 * DAY;
  check('crash tolerance: legacy ahead of sealed -> active', await stateOf(m2) === 'active');
  now = T0 + DAY;
}

// ---- tamper clears only via valid activation with a clock not behind the markers
{
  const m = clone(sealed); m.markers.a = null;
  now = T0 + DAY - 10 * DAY;
  let rejected = false;
  try { await (await openAsync(m)).activate(renewCode); } catch { rejected = true; }
  check('tamper + rolled-back clock: activation rejected', rejected && await stateOf(m) === 'clock');
  now = T0 + DAY;
  const s = await (await openAsync(m)).activate(renewCode);
  const a = JSON.parse(m.markers.a!) as { counter: number };
  check('tamper + correct clock + valid code: clears, counter forward', s.state === 'active' && a.counter === 4 && m.markers.a === m.markers.b);
}

// ---- legacy-only install: seeds sealed slots on first refresh; rolled-back legacy is not laundered
{
  const m: Mem = { lic: goodCode, markers: { legacy: String(T0), a: null, b: null } };
  now = T0;
  const s = await (await openAsync(m)).refresh();
  const a = m.markers.a ? JSON.parse(m.markers.a) as { counter: number } : null;
  check('legacy-only: active and sealed slots seeded counter 1', s.state === 'active' && a?.counter === 1 && m.markers.b === m.markers.a);
  const m2: Mem = { lic: goodCode, markers: { legacy: String(T0 + 10 * DAY), a: null, b: null } };
  const s2 = await (await openAsync(m2)).refresh();
  check('legacy-only rolled back: clock, not seeded', s2.state === 'clock' && m2.markers.a === null);
}

// ---- expired licence: view-only, markers keep moving, renewal restores; expired reinstall rejected
{
  const m: Mem = { lic: expiredCode, markers: markerSlotValues(DEV, T0, 4, expiredCode, 1) };
  now = T0;
  const svc = await openAsync(m);
  check('expired licence: expired (view-only)', (await svc.status()).state === 'expired');
  let rejected = false;
  try { await svc.activate(expiredCode); } catch { rejected = true; }
  check('re-entering the expired code rejected', rejected);
  const s = await svc.activate(renewCode);
  check('renewal after expiry: active', s.state === 'active');
}

// ---- older-code rollback: max k sealed in markers; lower k rejected, equal k reinstall ok
{
  const m = freshMem();
  now = T0;
  await (await openAsync(m)).activate(renewCode); // k=2 first
  const a = JSON.parse(m.markers.a!) as { k: number };
  check('activation seals max k in markers', a.k === 2);
  let rejected = false; let msg = '';
  try { await (await openAsync(m)).activate(goodCode); } catch (e) { rejected = true; msg = (e as Error).message; } // k=1, unexpired
  check('older code (k=1 after k=2) activation rejected', rejected && msg.includes('أقدم'), msg);
  check('still active on the newer code after rejection', await stateOf(m) === 'active' && m.lic === renewCode);
  const same = await (await openAsync(m)).activate(renewCode); // equal k, same code reinstall
  check('equal-k same code reinstall ok', same.state === 'active');
  const equalK = sign(DEV, '2029-01-01', 2); // equal k, reissued later expiry
  const reissued = await (await openAsync(m)).activate(equalK);
  check('equal-k reissued code ok', reissued.state === 'active');
  // stored-licence rollback: swap the stored text back to k=1 (markers stay bound to k=2 licence)
  const swapped: Mem = { lic: goodCode, markers: { ...m.markers } };
  check('stored older licence swapped in: clock view-only', await stateOf(swapped) === 'clock');
  // max k survives restart + refresh re-seal (never decreases)
  now = T0 + DAY;
  await (await openAsync(m)).refresh();
  const a2 = JSON.parse(m.markers.a!) as { k: number };
  check('max k persists across restart/refresh', a2.k === 2);
  let rejected2 = false;
  try { await (await openAsync(m)).activate(goodCode); } catch { rejected2 = true; }
  check('older code still rejected after restart', rejected2);
  now = T0 + DAY;
}

// ---- LIC2 v2 payloads: accepted alongside LIC1; every field tamper-evident; consistency enforced
{
  const t = new Date('2026-11-01T10:00:00').getTime();
  const x = new Date('2027-12-01T10:00:00').getTime();
  const v2 = { v: 2, d: DEV, n: 'Fixture', i: localDate(new Date(t)), e: localDate(new Date(x)), k: 3, t, x, nonce: 'nonce-abc-123', p: 2 };
  const signPayload = (payload: object, prefix: string): string => {
    const pp = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.sign('sha256', Buffer.from(prefix === 'LIC2' ? `LIC2.${pp}` : pp, 'utf8'), { key: kp.privateKey, dsaEncoding: 'ieee-p1363' });
    return `${prefix}.${pp}.${sig.toString('base64url')}`;
  };
  const code2 = signPayload(v2, 'LIC2');
  check('v2 code verifies (node)', verifyLicenseText(code2, pub).ok);
  check('v2 code verifies (web)', (await verifyLicenseTextAsync(code2, pub)).ok);
  check('v1 code still verifies (node+web)', verifyLicenseText(goodCode, pub).ok && (await verifyLicenseTextAsync(goodCode, pub)).ok);
  now = T0;
  const m = freshMem();
  const s = await (await openAsync(m)).activate(code2);
  const a = JSON.parse(m.markers.a!) as { k: number };
  check('v2 activation active, max k sealed = 3', s.state === 'active' && a.k === 3);
  let rejected = false;
  try { await (await openAsync(m)).activate(renewCode); } catch { rejected = true; } // v1 k=2 < 3
  check('v1 older code after v2 k=3 rejected (max-k across versions)', rejected);
  // tamper each v2 field without re-signing -> signature failure on both paths
  for (const [field, value] of [['d', OTHER], ['n', 'Mallory'], ['i', '2026-01-01'], ['e', '2099-01-01'], ['k', 99],
    ['t', t - DAY], ['x', x + 365 * DAY], ['nonce', 'forged'], ['p', 0]] as Array<[string, unknown]>) {
    const forged = signPayload(v2, 'LIC2').split('.');
    const payload = { ...v2, [field]: value };
    forged[1] = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const text = forged.join('.');
    check(`v2 tampered ${field}: rejected node+web`, !verifyLicenseText(text, pub).ok && !(await verifyLicenseTextAsync(text, pub)).ok);
  }
  // re-signed but inconsistent payloads -> format rejection
  for (const [name, payload, prefix] of [
    ['e != local date of x', { ...v2, e: '2027-12-02' }, 'LIC2'],
    ['i != local date of t', { ...v2, i: '2026-11-02' }, 'LIC2'],
    ['x <= t', { ...v2, x: t, e: localDate(new Date(t)) }, 'LIC2'],
    ['nonce missing', { ...v2, nonce: undefined }, 'LIC2'],
    ['nonce empty', { ...v2, nonce: '' }, 'LIC2'],
    ['k <= p', { ...v2, k: 2, p: 2 }, 'LIC2'],
    ['p negative', { ...v2, p: -1 }, 'LIC2'],
    ['LIC2 prefix with v1 payload', { v: 1, d: DEV, n: 'Fixture', i: v2.i, e: v2.e, k: 3 }, 'LIC2'],
    ['LIC1 prefix with v2 payload', v2, 'LIC1'],
  ] as Array<[string, object, string]>) {
    const text = signPayload(payload, prefix);
    const r1 = verifyLicenseText(text, pub); const r2 = await verifyLicenseTextAsync(text, pub);
    check(`v2 inconsistent (${name}): format rejection node+web`, !r1.ok && r1.reason === 'format' && !r2.ok && r2.reason === 'format');
  }
  // v2 expiry still by e: expired v2 rejected at activation
  const xt = new Date('2026-12-01T10:00:00').getTime();
  const expired2 = signPayload({ ...v2, x: xt, e: localDate(new Date(xt)), k: 4, p: 3 }, 'LIC2');
  let rejected2 = false;
  try { await (await openAsync(freshMem())).activate(expired2); } catch { rejected2 = true; }
  check('expired v2 code rejected', rejected2);
}

// ---- lifetime plan (v2 pl): مدى الحياة, no countdown, device-bound, reinstall same device ok
{
  const t = new Date('2026-11-01T10:00:00').getTime();
  const x = new Date('9999-12-31T10:00:00').getTime();
  const life = { v: 2, d: DEV, n: 'Fixture', i: localDate(new Date(t)), e: localDate(new Date(x)), k: 5, t, x, nonce: 'life-nonce-1', p: 4, pl: 'lifetime' };
  const signPayload = (payload: object, prefix: string): string => {
    const pp = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.sign('sha256', Buffer.from(prefix === 'LIC2' ? `LIC2.${pp}` : pp, 'utf8'), { key: kp.privateKey, dsaEncoding: 'ieee-p1363' });
    return `${prefix}.${pp}.${sig.toString('base64url')}`;
  };
  const lifeCode = signPayload(life, 'LIC2');
  now = T0;
  const m = freshMem();
  const s = await (await openAsync(m)).activate(lifeCode);
  check('lifetime activation: active مدى الحياة, no expiry/countdown',
    s.state === 'active' && s.plan === 'lifetime' && s.expiresAt === null && s.daysLeft === null && s.message.includes('مدى الحياة'), JSON.stringify(s));
  check('lifetime survives restart', (await (await openAsync(m)).status()).plan === 'lifetime');
  // reinstall same device (same signing key, equal k): ok
  const again = await (await openAsync(m)).activate(lifeCode);
  check('lifetime reinstall same device ok', again.state === 'active' && again.plan === 'lifetime');
  // far-future clock beyond e: still lifetime-active (markers move with refresh first)
  now = new Date('2100-06-01T12:00:00').getTime();
  const far = await (await openAsync(m)).refresh();
  check('lifetime beyond far-future e: still active, no countdown', far.state === 'active' && far.daysLeft === null);
  now = T0;
  // transfer to another device: rejected at activation; copied licence+markers: tamper lock wiped
  let rejected = false;
  try { await (await openAsync(freshMem(), OTHER)).activate(lifeCode); } catch { rejected = true; }
  check('lifetime transfer activation on other device rejected', rejected);
  const copied = clone(m);
  const cs = await (await openAsync(copied, OTHER)).status();
  check('lifetime copied to other device: tamper clock, wiped', cs.state === 'clock' && copied.lic === null);
  // edit plan term->lifetime without re-signing
  const term = { ...life, pl: 'term', k: 6, p: 5 };
  const termCode = signPayload(term, 'LIC2');
  const forgedParts = termCode.split('.');
  forgedParts[1] = Buffer.from(JSON.stringify({ ...term, pl: 'lifetime' }), 'utf8').toString('base64url');
  const forged = forgedParts.join('.');
  check('edited plan term->lifetime rejected node+web', !verifyLicenseText(forged, pub).ok && !(await verifyLicenseTextAsync(forged, pub)).ok);
  // invalid plan values / plan on v1: format rejection even when re-signed
  for (const [name, payload, prefix] of [
    ['pl unknown value', { ...life, pl: 'forever' }, 'LIC2'],
    ['pl on LIC1 v1', { v: 1, d: DEV, n: 'Fixture', i: life.i, e: life.e, k: 5, pl: 'lifetime' }, 'LIC1'],
  ] as Array<[string, object, string]>) {
    const text = signPayload(payload, prefix);
    const r1 = verifyLicenseText(text, pub); const r2 = await verifyLicenseTextAsync(text, pub);
    check(`plan invalid (${name}): format rejection node+web`, !r1.ok && r1.reason === 'format' && !r2.ok && r2.reason === 'format');
  }
  // term plan still shows expiry/countdown
  const m2 = freshMem();
  const ts = await (await openAsync(m2)).activate(signPayload({ ...life, pl: 'term', e: '2027-12-01', x: new Date('2027-12-01T10:00:00').getTime() }, 'LIC2'));
  check('term plan: expiry + countdown shown', ts.state === 'active' && ts.plan === 'term' && ts.expiresAt === '2027-12-01' && ts.daysLeft !== null);
}

// ---- feature gating: signed f, legacy = all, guard blocks sync/reports/shortages, tamper f rejected
{
  const { licenseGuardAsync } = await import('../backend/src/bridge/licenseGuardAsync');
  const t = new Date('2026-11-01T10:00:00').getTime();
  const x = new Date('2027-12-01T10:00:00').getTime();
  const base2 = { v: 2, d: DEV, n: 'Fixture', i: localDate(new Date(t)), e: localDate(new Date(x)), k: 7, t, x, nonce: 'feat-nonce', p: 6 };
  const signPayload = (payload: object, prefix: string): string => {
    const pp = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.sign('sha256', Buffer.from(prefix === 'LIC2' ? `LIC2.${pp}` : pp, 'utf8'), { key: kp.privateKey, dsaEncoding: 'ieee-p1363' });
    return `${prefix}.${pp}.${sig.toString('base64url')}`;
  };
  now = T0;
  const m = freshMem();
  const svc = await openAsync(m);
  const s = await svc.activate(signPayload({ ...base2, f: ['reports'] }, 'LIC2'));
  check('legacy f (no fv): effective = reports + the other eight open',
    s.state === 'active' && s.features !== null && s.features.includes('reports')
    && s.features.includes('inventory') && s.features.includes('customers') && s.features.includes('backup')
    && !s.features.includes('sync') && !s.features.includes('shortages'), JSON.stringify(s.features));
  check('entitled: reports/inventory yes, sync/shortages no',
    await svc.entitled('reports') && await svc.entitled('inventory') && !(await svc.entitled('sync')) && !(await svc.entitled('shortages')));
  const guard = (method: string, path: string, query: Record<string, string> = {}) =>
    new Promise<{ code?: string; message?: string } | undefined>((resolve) =>
      licenseGuardAsync(svc)({ method, path, query } as never, {} as never, (e?: unknown) => resolve(e as { code?: string; message?: string } | undefined)));
  check('guard: /reports allowed when entitled', await guard('GET', '/reports/summary') === undefined);
  const syncBlock = await guard('GET', '/sync');
  check('guard: /sync blocked FEATURE_LOCKED upsell', syncBlock?.code === 'FEATURE_LOCKED' && (syncBlock?.message ?? '').includes('غير متاحة في خطتك الحالية'));
  check('guard: /inventory/alerts (shortages) blocked', (await guard('GET', '/inventory/alerts'))?.code === 'FEATURE_LOCKED');
  check('guard: low-stock list (shortages) blocked', (await guard('GET', '/inventory/items', { status: 'low' }))?.code === 'FEATURE_LOCKED');
  check('guard: ordinary inventory/customers allowed (legacy f leaves them open)', await guard('GET', '/inventory/items', { status: 'ok' }) === undefined && await guard('GET', '/customers') === undefined);
  // legacy v1 and v2-without-f include everything
  const mLegacy = freshMem();
  const legacySvc = await openAsync(mLegacy);
  await legacySvc.activate(goodCode);
  check('legacy v1: all features entitled', await legacySvc.entitled('sync') && await legacySvc.entitled('reports') && await legacySvc.entitled('shortages'));
  const mNoF = freshMem();
  const noFSvc = await openAsync(mNoF);
  await noFSvc.activate(signPayload({ ...base2, k: 8, p: 7 }, 'LIC2'));
  check('v2 without f: all features entitled', await noFSvc.entitled('sync') && await noFSvc.entitled('shortages'));
  // unknown future feature is carried, known gating unchanged
  const mFuture = freshMem();
  const futureSvc = await openAsync(mFuture);
  const fs = await futureSvc.activate(signPayload({ ...base2, k: 9, p: 8, f: ['sync', 'future-thing'] }, 'LIC2'));
  check('unknown feature carried (extensible)', fs.state === 'active' && await futureSvc.entitled('sync') && !(await futureSvc.entitled('reports')));
  // tamper f: add sync without re-signing
  const forgedParts = signPayload({ ...base2, f: ['reports'] }, 'LIC2').split('.');
  forgedParts[1] = Buffer.from(JSON.stringify({ ...base2, f: ['reports', 'sync', 'shortages'] }), 'utf8').toString('base64url');
  const forged = forgedParts.join('.');
  check('tampered f rejected node+web', !verifyLicenseText(forged, pub).ok && !(await verifyLicenseTextAsync(forged, pub)).ok);
  let rejected = false;
  try { await (await openAsync(freshMem())).activate(forged); } catch { rejected = true; }
  check('tampered f activation rejected', rejected);
  for (const [name, payload, prefix] of [
    ['f not array', { ...base2, f: 'sync' }, 'LIC2'],
    ['f duplicate', { ...base2, f: ['sync', 'sync'] }, 'LIC2'],
    ['f bad name', { ...base2, f: ['Sync!'] }, 'LIC2'],
    ['f on LIC1 v1', { v: 1, d: DEV, n: 'Fixture', i: base2.i, e: base2.e, k: 7, f: ['sync'] }, 'LIC1'],
  ] as Array<[string, object, string]>) {
    const text = signPayload(payload, prefix);
    const r1 = verifyLicenseText(text, pub); const r2 = await verifyLicenseTextAsync(text, pub);
    check(`f invalid (${name}): format rejection node+web`, !r1.ok && r1.reason === 'format' && !r2.ok && r2.reason === 'format');
  }
}

// ---- node twin parity: same verdicts through the synchronous service
{
  const m = clone(sealed); m.markers.b = null;
  const storage: LicenseStorage = {
    readLicense: () => m.lic,
    writeLicense: (t) => { m.lic = t; },
    readMarkers: () => ({ ...m.markers }),
    writeMarkers: (v) => { m.markers = { ...v }; },
    wipeLicenceAndSession: () => { m.lic = null; m.session = {}; },
  };
  now = T0 + DAY;
  const svc = new LicenseService({ deviceId: DEV, storage, pub, now: () => new Date(now) });
  check('node twin: deleted slot -> clock tamper, licence+session wiped, shop intact', svc.status().state === 'clock' && m.lic === null && Object.keys(m.session).length === 0 && m.shop.drawer === '500');
  const s = svc.activate(renewCode);
  check('node twin: valid activation clears tamper', s.state === 'active');
  now = T0 + DAY - 10 * DAY;
  const rolled = new LicenseService({ deviceId: DEV, storage, pub, now: () => new Date(now) });
  check('node twin: rollback -> clock', rolled.status().state === 'clock');
  now = T0 + DAY;
}

// ---- fail-closed wipe: keys wiped, shop data intact, view-only + backup, guard recheck, restart lock
{
  const { licenseGuardAsync } = await import('../backend/src/bridge/licenseGuardAsync');
  now = T0 + DAY;
  const m = clone(sealed);
  m.markers.a = null; // tamper at startup
  const svc = await openAsync(m);
  const s = await svc.status();
  check('tamper startup: licence+session wiped', m.lic === null && Object.keys(m.session).length === 0);
  check('tamper startup: shop data intact', m.shop.customers === 'row-1' && m.shop.drawer === '500');
  check('tamper startup: view-only clock with backup wording', s.state === 'clock' && s.message.includes('نسخة احتياطية'));
  check('tamper startup: lock markers re-sealed (evidence kept)', m.markers.a !== null && m.markers.a === m.markers.b && m.markers.legacy !== null);
  check('tamper lock survives restart', await stateOf(m) === 'clock');
  const guard = (method: string, path: string) => new Promise<{ code?: string } | undefined>((resolve) =>
    licenseGuardAsync(svc)({ method, path } as never, {} as never, (e?: unknown) => resolve(e as { code?: string } | undefined)));
  check('guard: reads allowed view-only', await guard('GET', '/customers') === undefined);
  check('guard: backup allowed view-only', await guard('POST', '/settings/backups') === undefined);
  check('guard: PIN unlock allowed view-only', await guard('POST', '/settings/pin/verify') === undefined);
  check('guard: mutation blocked view-only', (await guard('POST', '/customers'))?.code === 'LICENSE_EXPIRED');
  const cleared = await svc.activate(renewCode);
  check('valid activation clears tamper lock', cleared.state === 'active' && m.lic === renewCode);
  // tamper during a running session: guard mutation recheck catches and wipes before allowing
  const m2 = clone(sealed);
  const svc2 = await openAsync(m2);
  check('running session starts active', (await svc2.status()).state === 'active');
  m2.markers.b = 'corrupt';
  const guard2 = (method: string, path: string) => new Promise<{ code?: string } | undefined>((resolve) =>
    licenseGuardAsync(svc2)({ method, path } as never, {} as never, (e?: unknown) => resolve(e as { code?: string } | undefined)));
  const blocked = await guard2('POST', '/customers');
  check('guard recheck: mid-session tamper blocks mutation and wipes keys',
    blocked?.code === 'LICENSE_EXPIRED' && m2.lic === null && Object.keys(m2.session).length === 0 && m2.shop.customers === 'row-1');
  // plain clock rollback is NOT tamper: licence/session stay, correcting the clock recovers
  const m3 = clone(sealed);
  now = T0 + DAY - 10 * DAY;
  const svc3 = await openAsync(m3);
  check('rollback: clock but licence+session kept', (await svc3.status()).state === 'clock' && m3.lic === sealed.lic && m3.session.sync_device_uid === 'uid-1');
  now = T0 + DAY;
}

// ---- PIN lockout: persisted, escalating 30s/2m/10m cap, survives restart (new service, same settings)
{
  const values = new Map<string, string>();
  const settings = {
    get: async (k: string) => values.get(k),
    set: async (k: string, v: string) => { values.set(k, v); },
  } as never;
  const statusOfErr = async (fn: () => Promise<unknown>): Promise<number> => {
    try { await fn(); return 0; } catch (e) { return (e as { status?: number }).status ?? -1; }
  };
  const expireWait = () => {
    const book = JSON.parse(values.get('pin_lockout_state')!) as Record<string, { blockedUntil: number }>;
    for (const st of Object.values(book)) st.blockedUntil = Date.now() - 1;
    values.set('pin_lockout_state', JSON.stringify(book));
  };
  const waitLeft = (who: string): number => {
    const book = JSON.parse(values.get('pin_lockout_state')!) as Record<string, { blockedUntil: number }>;
    return book[who]!.blockedUntil - Date.now();
  };
  const pin = new PinService(settings);
  await pin.set('1234');
  for (let i = 0; i < 5; i++) await statusOfErr(() => pin.verify('9999'));
  check('manager PIN: 5 misses -> ~30s wait persisted', waitLeft('manager') > 20_000 && waitLeft('manager') <= 30_000, String(waitLeft('manager')));
  const restarted = new PinService(settings);
  check('manager PIN: correct PIN still blocked after restart (429)', await statusOfErr(() => restarted.verify('1234')) === 429);
  expireWait();
  for (let i = 0; i < 5; i++) await statusOfErr(() => restarted.verify('9999'));
  check('manager PIN: second lockout escalates to ~2m', waitLeft('manager') > 100_000 && waitLeft('manager') <= 120_000, String(waitLeft('manager')));
  expireWait();
  for (let i = 0; i < 5; i++) await statusOfErr(() => restarted.verify('9999'));
  check('manager PIN: third lockout escalates to ~10m', waitLeft('manager') > 500_000 && waitLeft('manager') <= 600_000, String(waitLeft('manager')));
  expireWait();
  for (let i = 0; i < 5; i++) await statusOfErr(() => restarted.verify('9999'));
  check('manager PIN: lockout capped at 10m', waitLeft('manager') <= 600_000, String(waitLeft('manager')));
  expireWait();
  check('manager PIN: correct PIN after wait succeeds and clears lockout',
    await statusOfErr(() => restarted.verify('1234')) === 0 && !values.get('pin_lockout_state')!.includes('manager'));
  // fails below the threshold also persist across restart
  for (let i = 0; i < 4; i++) await statusOfErr(() => restarted.verify('9999'));
  const restarted2 = new PinService(settings);
  await statusOfErr(() => restarted2.verify('9999'));
  check('manager PIN: fail count survives restart (5th miss locks)', waitLeft('manager') > 0);
}

// ---- technician PIN lockout: same persisted escalation, survives restart
{
  const values = new Map<string, string>();
  const settings = {
    get: async (k: string) => values.get(k),
    set: async (k: string, v: string) => { values.set(k, v); },
  } as never;
  const techRow = { id: 7, name: 'فني', pin_hash: seal('4321'), active: 1, created_at: '2026-01-01' };
  const db = {
    get: async (sql: string) => (sql.includes('technicians') ? techRow : undefined),
    all: async () => [],
    run: async () => ({ changes: 1, lastId: 1 }),
    exec: async () => {},
    pragma: async () => {},
    txDepth: 0,
  } as never;
  const statusOfErr = async (fn: () => Promise<unknown>): Promise<number> => {
    try { await fn(); return 0; } catch (e) { return (e as { status?: number }).status ?? -1; }
  };
  const staff = new StaffService(db, settings, new PinService(settings));
  for (let i = 0; i < 5; i++) await statusOfErr(() => staff.login(7, '0000'));
  const restarted = new StaffService(db, settings, new PinService(settings));
  check('technician PIN: blocked after restart even with correct PIN (429)',
    await statusOfErr(() => restarted.login(7, '4321')) === 429);
  const book = JSON.parse(values.get('pin_lockout_state')!) as Record<string, { blockedUntil: number }>;
  check('technician PIN: ~30s wait persisted under tech key',
    book['tech:7']!.blockedUntil - Date.now() > 20_000 && book['tech:7']!.blockedUntil - Date.now() <= 30_000);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
