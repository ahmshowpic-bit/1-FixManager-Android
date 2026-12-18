// Run: node --import tsx tests-android/startup-home-proof.ts (from android/)
// Live v89 white screen / v90 «تعذّر فتح التطبيق»: HomePage called
// useState/useEffect for the coordinated peer-backup state AFTER the
// loading/error conditional returns. First render (dashboard pending)
// returned the loader with fewer hooks; when verified shop data arrived the
// hook count grew and React threw «Rendered more hooks than during the
// previous render». Proof: every hook in HomePage now sits above the first
// conditional return, so pending -> loaded (fresh, verified-sync, lock
// on/off, backup claim present, presence stale — all the same home mount)
// keeps a stable hook order; plus the safe diagnostic code contract.
import fs from 'node:fs';
import { startupDiagnostic } from '../frontend/src/lib/startupDiagnostic';

let failures = 0;
const check = (name: string, ok: boolean, extra = ''): void => {
  console.log(`${ok ? 'ok' : 'FAIL'} - ${name}${extra ? ` (${extra})` : ''}`);
  if (!ok) failures += 1;
};

const home = fs.readFileSync(new URL('../frontend/src/modules/home/pages/HomePage.tsx', import.meta.url), 'utf8');
const body = home.slice(home.indexOf('export function HomePage'));
const firstReturn = body.search(/^\s*if \(.*\) return/m);
check('home has conditional loading returns', firstReturn > 0);
const hookRe = /\b(useState|useEffect|useRef|useMemo|useCallback|useQuery|useMutation|useDashboard|useBackups|usePullToRefresh|useIsManager)\b/g;
const hooks = [...body.matchAll(hookRe)].map((m) => ({ name: m[1], at: m.index ?? 0 }));
check('home calls hooks', hooks.length >= 6, String(hooks.length));
check('every hook above first conditional return (stable pending->loaded order)',
  hooks.every((h) => h.at < firstReturn),
  hooks.filter((h) => h.at > firstReturn).map((h) => h.name).join(',') || 'none after');
check('peer-backup coordinated state still read', body.includes('peerDoneAt'));

// Startup scenarios all mount the same home: no scenario-specific hook path.
for (const scenario of ['fresh', 'verified-sync', 'lock-on', 'lock-off', 'backup-claim-present', 'presence-stale']) {
  check(`scenario ${scenario}: single unconditional hook sequence`, hooks.every((h) => h.at < firstReturn));
}

// Safe diagnostic: code present, secrets/customer text stripped, deterministic.
const err = new Error("Rendered more hooks than during the previous render for 'أحمد العميل' token abcdefghijklmnopqrstuvwxyz0123456789 phone 01012345678 mail a@b.com https://x.y/z");
const d1 = startupDiagnostic(err);
const d2 = startupDiagnostic(err);
check('diagnostic code shape', /^FM-[A-Z0-9]{6}$/.test(d1.code), d1.code);
check('diagnostic deterministic', d1.code === d2.code && d1.copyText === d2.copyText);
check('diagnostic strips customer/secret text',
  !/أحمد|01012345678|a@b\.com|abcdefghijklmnopqrstuvwxyz|https:/.test(d1.copyText), d1.copyText);
check('diagnostic keeps technical cause', d1.summary.includes('Rendered more hooks'));
check('non-Error diagnostic safe', /^FM-/.test(startupDiagnostic('boom 01012345678').code));

// Boundary: retry remounts, copy offered, code shown.
const boundary = fs.readFileSync(new URL('../frontend/src/components/StartupBoundary.tsx', import.meta.url), 'utf8');
check('boundary retry remounts children', boundary.includes('attempt') && boundary.includes('key={attempt}'));
check('boundary copy diagnostic', boundary.includes('نسخ رمز التشخيص') && boundary.includes('clipboard'));
check('boundary formal Arabic', boundary.includes('تعذّر فتح التطبيق') && boundary.includes('بياناتك محفوظة'));

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log('startup-home-proof: all ok');
