// Entitlements proof: every feature independent under the license-tool final spec.
//  LIC2 signature = ECDSA over UTF8("LIC2."+payloadSegment); LIC1 over the segment only.
//  v2 payload {v:2,d,n,i,e,k,t,x,nonce,p,pl[,hw],f,fv:2}; f exact subset of the 11.
//  Legacy: no f = all; f without fv = only sync/reports/shortages gated, other 8 open;
//  f+fv:2 = exact. Lifetime e = 9999-12-31 sentinel.
// Throwaway signing key only; the "tool" signer below mirrors the tool core exactly.
import crypto from 'node:crypto';
import {
  ALL_FEATURES, FREE_PROMO_FEATURES, effectiveFeatures, featureBlocked, featuresForRequest,
  localDate, verifyLicenseText, type PublicJwk,
} from '../backend/src/core/license/license';
import { verifyLicenseTextAsync } from '../backend/src/core/license/licenseWeb';
import { AsyncLicenseService, type AsyncLicenseStorage } from '../backend/src/core/license/licenseService.web';
import { licenseGuardAsync } from '../backend/src/bridge/licenseGuardAsync';
import type { LicenseStatus } from '../shared/types/license';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, detail = '') => { cond ? pass++ : fail++; if (!cond) console.log(`FAIL ${name} ${detail}`); };

const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pub = kp.publicKey.export({ format: 'jwk' }) as unknown as PublicJwk;
const DEV = 'AAAA-BBBB-CCCC-DDDD-EEEE';
const T0 = new Date('2026-12-10T12:00:00').getTime();
const t = new Date('2026-11-01T10:00:00').getTime();
const x = new Date('2027-12-01T10:00:00').getTime();
let nonceSeq = 0;
const base2 = () => ({
  v: 2, d: DEV, n: 'Fixture', i: localDate(new Date(t)), e: localDate(new Date(x)),
  k: 20, t, x, nonce: `nonce-${++nonceSeq}`, p: 19, pl: 'term' as const,
});
/** Tool-core mirror: segment = b64url(JSON); LIC2 signs "LIC2."+segment, LIC1 the segment. */
function toolSign(payload: object, prefix: 'LIC1' | 'LIC2'): string {
  const seg = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signed = prefix === 'LIC2' ? `LIC2.${seg}` : seg;
  const sig = crypto.sign('sha256', Buffer.from(signed, 'utf8'), { key: kp.privateKey, dsaEncoding: 'ieee-p1363' });
  return `${prefix}.${seg}.${sig.toString('base64url')}`;
}
const lic2 = (extra: object) => toolSign({ ...base2(), ...extra }, 'LIC2');
const lic1 = (extra: object = {}) => toolSign({ v: 1, d: DEV, n: 'Fixture', i: '2026-11-01', e: '2027-12-01', k: 1, ...extra }, 'LIC1');

/** One representative backend request per feature (whatsapp has none: UI choke point). */
const REQUEST: Record<string, { method: string; path: string; query?: Record<string, string>; body?: unknown }> = {
  sync: { method: 'GET', path: '/sync' },
  reports: { method: 'GET', path: '/reports/summary' },
  shortages: { method: 'GET', path: '/inventory/alerts' },
  inventory: { method: 'GET', path: '/inventory/items', query: { status: 'ok' } },
  customers: { method: 'GET', path: '/customers' },
  suppliers: { method: 'GET', path: '/suppliers' },
  repairs: { method: 'GET', path: '/repairs' },
  treasury: { method: 'GET', path: '/treasury/summary' },
  backup: { method: 'POST', path: '/settings/backups' },
  export: { method: 'GET', path: '/export' },
};
const statusWith = (features: string[] | null): LicenseStatus => ({
  state: 'active', message: '', deviceId: DEV, owner: 'Fixture',
  expiresAt: '2027-12-01', daysLeft: 300, activations: 20, plan: 'term', features,
});
const guardFor = (features: string[] | null) => {
  const svc = { status: async () => statusWith(features) };
  return (method: string, path: string, query: Record<string, string> = {}, body?: unknown) =>
    new Promise<{ code?: string } | undefined>((resolve) =>
      licenseGuardAsync(svc)({ method, path, query, body } as never, {} as never,
        (e?: unknown) => resolve(e as { code?: string } | undefined)));
};
const allowed = async (features: string[] | null, r: { method: string; path: string; query?: Record<string, string>; body?: unknown }) =>
  (await guardFor(features)(r.method, r.path, r.query ?? {}, r.body)) === undefined;

// ---------- combination matrix: single-feature and all-but-one, exact fv:2 ----------
for (const only of ALL_FEATURES) {
  const feats = [only];
  for (const other of ALL_FEATURES) {
    const req = REQUEST[other];
    if (req) check(`matrix only-${only}: ${other} ${other === only ? 'allowed' : 'blocked'}`,
      (await allowed(feats, req)) === (other === only));
  }
  check(`matrix only-${only}: whatsapp entitled=${only === 'whatsapp'}`,
    !featureBlocked(statusWith(feats), 'whatsapp') === (only === 'whatsapp'));
}
for (const missing of ALL_FEATURES) {
  const feats = ALL_FEATURES.filter((f) => f !== missing);
  for (const other of ALL_FEATURES) {
    const req = REQUEST[other];
    if (req) check(`matrix all-but-${missing}: ${other} ${other === missing ? 'blocked' : 'allowed'}`,
      (await allowed(feats, req)) === (other !== missing));
  }
}
for (const [name, feats] of [['empty f', []], ['full f', [...ALL_FEATURES]], ['promo subset', [...FREE_PROMO_FEATURES]]] as const) {
  for (const other of ALL_FEATURES) {
    const req = REQUEST[other];
    if (req) check(`matrix ${name}: ${other}`, (await allowed([...feats], req)) === feats.includes(other as never));
  }
}
// core stays open under every lock (home, settings, licence, lookups, recovery)
for (const [method, path] of [['GET', '/dashboard'], ['GET', '/settings'], ['GET', '/license/status'],
  ['GET', '/customers/search'], ['GET', '/inventory/items/search'], ['GET', '/inventory/categories'],
  ['GET', '/settings/safety-copies'], ['POST', '/settings/pin/verify']] as const) {
  check(`core open with empty f: ${method} ${path}`, await allowed([], { method, path }));
}

// ---------- independence scenarios (locking one never breaks another) ----------
check('sync-only: POST /sync/run allowed', await allowed(['sync'], { method: 'POST', path: '/sync/run' }));
check('sync-only: duplicate merge allowed (sync housekeeping)', await allowed(['sync'], { method: 'POST', path: '/repairs/duplicates/7/merge' }));
check('sync-only: backup blocked', !(await allowed(['sync'], REQUEST.backup!)));
check('repairs-only: customer phone lookup allowed', await allowed(['repairs'], { method: 'GET', path: '/customers/search', query: { q: '01145194588' } }));
check('repairs-only: part search + categories allowed',
  await allowed(['repairs'], { method: 'GET', path: '/inventory/items/search' })
  && await allowed(['repairs'], { method: 'GET', path: '/inventory/categories' }));
check('repairs-only: phone-only customer patch allowed', await allowed(['repairs'], { method: 'PATCH', path: '/customers/3', body: { phone: '0111' } }));
check('repairs-only: customer rename blocked', !(await allowed(['repairs'], { method: 'PATCH', path: '/customers/3', body: { name: 'x' } })));
check('repairs-only: treasury blocked', !(await allowed(['repairs'], REQUEST.treasury!)));
check('suppliers-only: item get allowed, inventory list blocked',
  await allowed(['suppliers'], { method: 'GET', path: '/inventory/items/5' })
  && !(await allowed(['suppliers'], REQUEST.inventory!)));
check('inventory-only: shortages blocked, ordinary list allowed',
  !(await allowed(['inventory'], REQUEST.shortages!)) && await allowed(['inventory'], REQUEST.inventory!));
check('shortages-only: alerts + low list allowed, ordinary inventory blocked',
  await allowed(['shortages'], REQUEST.shortages!)
  && await allowed(['shortages'], { method: 'GET', path: '/inventory/items', query: { status: 'low' } })
  && !(await allowed(['shortages'], REQUEST.inventory!))
  && !(await allowed(['shortages'], { method: 'GET', path: '/inventory/stats' })));
check('treasury-only: profits/earned allowed, reports blocked',
  await allowed(['treasury'], { method: 'GET', path: '/treasury/profits/earned', query: { from: '2026-11-01', to: '2026-11-30' } })
  && !(await allowed(['treasury'], REQUEST.reports!)));
check('reports-only: summary allowed, report export blocked (needs export too)',
  await allowed(['reports'], REQUEST.reports!)
  && !(await allowed(['reports'], { method: 'GET', path: '/reports/export' })));
check('export-only: /export allowed, /reports/export blocked (needs reports too)',
  await allowed(['export'], REQUEST.export!)
  && !(await allowed(['export'], { method: 'GET', path: '/reports/export' })));
check('reports+export: report export allowed', await allowed(['reports', 'export'], { method: 'GET', path: '/reports/export' }));
check('customers-only: repairs list blocked (details dialog degrades, customers work)',
  await allowed(['customers'], REQUEST.customers!) && !(await allowed(['customers'], REQUEST.repairs!)));
check('backup-only: backups allowed, sync blocked',
  await allowed(['backup'], REQUEST.backup!) && !(await allowed(['backup'], REQUEST.sync!)));
check('featuresForRequest: whatsapp has no backend endpoint', featuresForRequest('/settings').all.length === 0);

// ---------- legacy semantics ----------
check('legacy LIC1 (no f): all features', effectiveFeatures(verifyLicenseText(lic1(), pub).ok
  ? (verifyLicenseText(lic1(), pub) as { payload: never }).payload : ({} as never)) === null);
{
  const v = verifyLicenseText(lic2({}), pub);
  check('LIC2 no f: verifies, all features', v.ok && effectiveFeatures(v.payload) === null);
  const legacy = verifyLicenseText(lic2({ f: ['reports'] }), pub);
  const eff = legacy.ok ? effectiveFeatures(legacy.payload) : null;
  check('legacy f=[reports] (no fv): reports + other 8 open, sync/shortages gated',
    !!eff && eff.includes('reports') && eff.includes('inventory') && eff.includes('whatsapp')
    && eff.includes('export') && !eff.includes('sync') && !eff.includes('shortages'), JSON.stringify(eff));
  const legacyEmpty = verifyLicenseText(lic2({ f: [] }), pub);
  const eff2 = legacyEmpty.ok ? effectiveFeatures(legacyEmpty.payload) : null;
  check('legacy f=[] (no fv): only sync/reports/shortages gated',
    !!eff2 && eff2.length === 8 && !eff2.includes('sync') && eff2.includes('repairs'), JSON.stringify(eff2));
  const exact = verifyLicenseText(lic2({ f: ['sync'], fv: 2 }), pub);
  check('f=[sync] fv:2: exact, nothing else', exact.ok && JSON.stringify(effectiveFeatures(exact.payload)) === '["sync"]');
}

// ---------- tool vector: WebCrypto-signed exactly like the tool, hw + fv:2 + lifetime ----------
{
  const webKp = await globalThis.crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const webPub = await globalThis.crypto.subtle.exportKey('jwk', webKp.publicKey) as unknown as PublicJwk;
  const payload = { ...base2(), hw: 'hw-fixture-1', f: [...FREE_PROMO_FEATURES], fv: 2 };
  const seg = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = await globalThis.crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, webKp.privateKey,
    new TextEncoder().encode(`LIC2.${seg}`));
  const code = `LIC2.${seg}.${Buffer.from(sig).toString('base64url')}`;
  const vn = verifyLicenseText(code, webPub);
  const vw = await verifyLicenseTextAsync(code, webPub);
  check('tool vector (WebCrypto, LIC2. domain): node+web verify', vn.ok && vw.ok);
  check('tool vector: promo features exact', vn.ok && JSON.stringify(effectiveFeatures(vn.payload)) === JSON.stringify([...FREE_PROMO_FEATURES]));

  const lifeX = new Date('9999-12-31T10:00:00').getTime();
  const life = lic2({ pl: 'lifetime', e: '9999-12-31', x: lifeX, f: [...ALL_FEATURES], fv: 2 });
  const lv = verifyLicenseText(life, pub);
  check('lifetime sentinel vector verifies', lv.ok && lv.payload.pl === 'lifetime' && lv.payload.e === '9999-12-31');
}

// ---------- adversarial ----------
{
  const good = lic2({ f: ['sync'], fv: 2 });
  const [prefix, seg, sig] = good.split('.') as [string, string, string];
  const payload = JSON.parse(Buffer.from(seg, 'base64url').toString('utf8')) as Record<string, unknown>;
  const forge = (mut: Record<string, unknown>) =>
    `${prefix}.${Buffer.from(JSON.stringify({ ...payload, ...mut }), 'utf8').toString('base64url')}.${sig}`;
  for (const [name, mut] of [
    ['f widened to all', { f: [...ALL_FEATURES] }],
    ['fv removed (legacy widening)', { fv: undefined }],
    ['fv downgraded value', { fv: 1 }],
    ['pl term->lifetime', { pl: 'lifetime', e: '9999-12-31' }],
    ['expiry pushed', { e: '2099-01-01' }],
    ['device swapped', { d: 'ZZZZ-YYYY-XXXX-WWWW-VVVV' }],
  ] as Array<[string, Record<string, unknown>]>) {
    const forged = forge(mut);
    check(`tamper ${name}: rejected node+web`,
      !verifyLicenseText(forged, pub).ok && !(await verifyLicenseTextAsync(forged, pub)).ok);
  }
  // old-style LIC2 signature (payload segment only, no domain) must not verify
  const oldSeg = Buffer.from(JSON.stringify({ ...base2(), f: [...ALL_FEATURES], fv: 2 }), 'utf8').toString('base64url');
  const oldSig = crypto.sign('sha256', Buffer.from(oldSeg, 'utf8'), { key: kp.privateKey, dsaEncoding: 'ieee-p1363' });
  const oldCode = `LIC2.${oldSeg}.${oldSig.toString('base64url')}`;
  check('LIC2 signed without domain separation: rejected node+web',
    !verifyLicenseText(oldCode, pub).ok && !(await verifyLicenseTextAsync(oldCode, pub)).ok);
  // prefix swap both ways
  check('LIC2 code relabelled LIC1: rejected', !verifyLicenseText(good.replace(/^LIC2/, 'LIC1'), pub).ok);
  check('LIC1 code relabelled LIC2: rejected', !verifyLicenseText(lic1().replace(/^LIC1/, 'LIC2'), pub).ok);
  // re-signed but spec-invalid payloads -> format rejection
  for (const [name, extra] of [
    ['fv:2 unknown feature', { f: ['sync', 'teleport'], fv: 2 }],
    ['fv:2 duplicate feature', { f: ['sync', 'sync'], fv: 2 }],
    ['fv:2 without f', { fv: 2 }],
    ['fv:3', { f: ['sync'], fv: 3 }],
    ['lifetime without sentinel', { pl: 'lifetime' }],
    ['term with sentinel', { pl: 'term', e: '9999-12-31', x: new Date('9999-12-31T10:00:00').getTime() }],
    ['hw empty', { hw: '', f: ['sync'], fv: 2 }],
    ['hw on LIC1 shape (v2 fields in v1)', null],
  ] as Array<[string, Record<string, unknown> | null]>) {
    const code = extra === null ? toolSign({ v: 1, d: DEV, n: 'F', i: '2026-11-01', e: '2027-12-01', k: 1, hw: 'x' }, 'LIC1') : lic2(extra);
    const r1 = verifyLicenseText(code, pub); const r2 = await verifyLicenseTextAsync(code, pub);
    check(`spec-invalid ${name}: format rejection node+web`, !r1.ok && r1.reason === 'format' && !r2.ok && r2.reason === 'format');
  }
}

// ---------- real service: activation, entitled(), guard, expired semantics ----------
{
  const mem = { lic: null as string | null, markers: { legacy: null, a: null, b: null } as { legacy: string | null; a: string | null; b: string | null } };
  const storage: AsyncLicenseStorage = {
    readLicense: async () => mem.lic,
    writeLicense: async (t2) => { mem.lic = t2; },
    readMarkers: async () => ({ ...mem.markers }),
    writeMarkers: async (v) => { mem.markers = { ...v }; },
    wipeLicenceAndSession: async () => { mem.lic = null; },
  };
  const svc = await AsyncLicenseService.open({ deviceId: DEV, storage, pub, now: () => new Date(T0) });
  const s = await svc.activate(lic2({ f: ['sync'], fv: 2 }));
  check('sync-only licence activates, features exact', s.state === 'active' && JSON.stringify(s.features) === '["sync"]');
  check('sync-only: entitled sync, nothing else',
    await svc.entitled('sync') && !(await svc.entitled('repairs')) && !(await svc.entitled('whatsapp')) && !(await svc.entitled('backup')));
  const guard = guardFor(s.features);
  check('sync-only guard: /sync allowed, /customers FEATURE_LOCKED, /dashboard allowed',
    (await guard('POST', '/sync/run')) === undefined
    && (await guard('GET', '/customers'))?.code === 'FEATURE_LOCKED'
    && (await guard('GET', '/dashboard')) === undefined);
  // tampered stored licence (f widened) -> tamper lock, licence wiped
  const [pfx, seg2, sig2] = mem.lic!.split('.') as [string, string, string];
  const pl2 = JSON.parse(Buffer.from(seg2, 'base64url').toString('utf8')) as Record<string, unknown>;
  mem.lic = `${pfx}.${Buffer.from(JSON.stringify({ ...pl2, f: [...ALL_FEATURES] }), 'utf8').toString('base64url')}.${sig2}`;
  const svc2 = await AsyncLicenseService.open({ deviceId: DEV, storage, pub, now: () => new Date(T0) });
  const s2 = await svc2.status();
  check('stored f widened: tamper clock + wiped', s2.state === 'clock' && mem.lic === null, s2.state);
  // expired licence keeps view-only + backup-create semantics regardless of f
  const expiredSvc = { status: async (): Promise<LicenseStatus> => ({ ...statusWith(['sync']), state: 'expired', daysLeft: 0 }) };
  const eGuard = (method: string, path: string) => new Promise<{ code?: string } | undefined>((resolve) =>
    licenseGuardAsync(expiredSvc)({ method, path, query: {} } as never, {} as never, (e?: unknown) => resolve(e as { code?: string } | undefined)));
  check('expired: reads + backup create allowed, mutation LICENSE_EXPIRED',
    (await eGuard('GET', '/customers')) === undefined
    && (await eGuard('POST', '/settings/backups')) === undefined
    && (await eGuard('POST', '/customers'))?.code === 'LICENSE_EXPIRED');
}

console.log(`entitlements-proof: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
