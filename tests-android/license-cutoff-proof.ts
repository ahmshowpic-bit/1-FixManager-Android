import crypto from 'node:crypto';
import { evaluateLicense } from '../backend/src/core/license/license';
const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pub = publicKey.export({ format: 'jwk' }) as any;
const dev = 'AAAA-BBBB-CCCC-DDDD-EEEE';
const p = Buffer.from(JSON.stringify({ v: 1, d: dev, n: 'T', i: '2026-11-01', e: '2026-12-01', k: 1 })).toString('base64url');
const sig = crypto.sign('sha256', Buffer.from(p), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
const text = `LIC1.${p}.${sig}`;
const rows: [string, string][] = [
 ['2026-11-28T09:00:00', 'daysLeft 3 morning'], ['2026-11-28T23:59:59', '3 last second'],
 ['2026-11-29T00:00:00', '2 first second'], ['2026-11-29T23:59:59', '2 last second'],
 ['2026-11-30T00:00:00', '1 first second'], ['2026-11-30T23:59:59', '1 last second'],
 ['2026-12-01T00:00:00', 'expiry date 00:00'], ['2026-12-01T12:00:00', 'expiry date noon']];
console.log('TZ', process.env.TZ, 'license e=2026-12-01');
for (const [t, label] of rows) {
  const now = new Date(t); // parsed as local time of TZ
  const s = evaluateLicense({ licenseText: text, deviceId: dev, now, lastSeenMs: null, pub });
  console.log(label.padEnd(20), t, '->', s.state.padEnd(8), 'daysLeft', s.daysLeft);
}
