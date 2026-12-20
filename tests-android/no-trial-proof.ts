// Proof that the Android app has no free trial: a device with no activation code is locked from the first run.
import fs from 'node:fs';
import { AsyncLicenseService, type AsyncLicenseStorage } from '../backend/src/core/license/licenseService.web';
import { LICENSE_PUBLIC_KEY } from '../backend/src/core/license/publicKey';

let pass = 0, fail = 0;
const check = (n: string, ok: boolean, d = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}${ok ? '' : ' ' + d}`); };
const DAY = 86_400_000;
const DEVICE = 'AAAA-BBBB-CCCC-DDDD-EEEE';

function mem() {
  const m = { lic: null as string | null, markers: { legacy: null as string | null, a: null as string | null, b: null as string | null } };
  const st: AsyncLicenseStorage = {
    readLicense: async () => m.lic,
    writeLicense: async (t) => { m.lic = t; },
    readMarkers: async () => m.markers,
    writeMarkers: async (v) => { m.markers = v; },
  };
  return { m, st };
}

const t0 = new Date(2026, 11, 5, 10, 0, 0).getTime();
(async () => {
  {
    const { st } = mem(); let now = t0;
    const open = () => AsyncLicenseService.open({ deviceId: DEVICE, storage: st, pub: LICENSE_PUBLIC_KEY, now: () => new Date(now) });
    const first = await (await open()).refresh();
    check('first run with no code: locked at once', first.state === 'none' && first.daysLeft === null, JSON.stringify(first));
    now = t0 + 8 * DAY;
    const later = await (await open()).refresh();
    check('eight days later: still locked', later.state === 'none' && later.daysLeft === null, JSON.stringify(later));
    now = t0;
    const back = await (await open()).refresh();
    check('clock set back: still locked, no days granted', back.state === 'none' && back.daysLeft === null, JSON.stringify(back));
  }
  {
    const { m, st } = mem(); m.lic = 'LIC1.bad.bad';
    const s = await (await AsyncLicenseService.open({ deviceId: DEVICE, storage: st, pub: LICENSE_PUBLIC_KEY, now: () => new Date(t0) })).status();
    check('stored bad code: tamper lock view-only, wiped, never free days', s.state === 'clock' && s.daysLeft === null && !m.lic, JSON.stringify(s));
  }
  {
    const src = ['backend/src/core/license/licenseService.web.ts', 'backend/src/core/middleware/licenseGuard.ts', 'backend/src/bridge/licenseGuardAsync.ts',
      'frontend/src/modules/license/lib/licenseNotice.ts', 'frontend/src/modules/license/components/LicenseBanner.tsx',
      'frontend/src/modules/license/components/LicenseCard.tsx', 'frontend/src/layouts/AppLayout.tsx', 'frontend/src/bridge/runtime.ts'];
    const hits = src.filter((p) => /trial|تجرب/i.test(fs.readFileSync(p, 'utf8')));
    check('no trial code left in the license path', hits.length === 0, hits.join(', '));
    const types = fs.readFileSync('shared/types/license.ts', 'utf8');
    check("license state has no 'trial'", !/'trial'/.test(types), types.split('\n')[0]);
  }
  console.log(`${pass} pass, ${fail} fail`); process.exit(fail ? 1 : 0);
})();
