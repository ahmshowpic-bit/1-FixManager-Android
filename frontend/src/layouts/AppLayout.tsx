import { CacheFreshness } from '@/components/CacheFreshness';
import { StartupSplash } from '@/components/StartupSplash';
import { DialogShell } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { reportsApi } from '@/api/reports';
import { runSyncOnOpen } from '@/lib/syncAutoRun';
import { primeFirebaseConfig } from '@/lib/firebaseConfigBoot';
import { ApiError } from '@/api/client';
import { OnboardingFlow } from '@/modules/onboarding/components/OnboardingFlow';
import { installRewardSounds } from '@/modules/feedback/lib/installRewardSounds';
import { PERSONAL_ANDROID, isPhoneBuild } from '@/lib/personalEdition';
import { SecurityAlert } from '@/modules/auth/components/SecurityAlert';
import { ShiftSummaryDialog } from '@/modules/auth/components/ShiftSummaryDialog';
import { ActorContext, isBlockedFor, MANAGER_ACTOR, ROLE_LABEL, RoleContext, TECHNICIAN_BLOCKED, type Role } from '@/modules/auth/role';
import { AlertsBell } from '@/modules/notifications/components/AlertsBell';
import { SmartAlertsPanel } from '@/modules/notifications/components/SmartAlertsPanel';
import { LicenseBanner } from '@/modules/license/components/LicenseBanner';
import { DriveNudge } from '@/modules/settings/components/DriveNudge';
import { DriveJobBar } from '@/components/DriveJobBar';
import { BackupPinPrompt } from '@/modules/settings/components/BackupPinPrompt';
import { backupPinNeeded, maybeAutoBackup } from '@/lib/autoBackup';
import { TONE_LIGHT, TONE_SHELL, useStatusBarTone } from '@/lib/statusBarTone';
import { recompressOldPhotos, sweepExpiredPhotos } from '@/lib/devicePhotos';
import { LockScreen } from '@/modules/settings/components/LockScreen';
import { useSettings } from '@/modules/settings/hooks/useSettings';
import { DEFAULT_SHOP_NAME } from '@/modules/settings/lib/pinForm';
import { FundShortfallHost } from '@/modules/treasury/components/FundShortfallHost';
import { GlobalHotkeys } from './GlobalHotkeys';
import { useSession } from './useSession';
import { MobileNav, Sidebar } from './Sidebar';
import { NAV } from './nav';
import { QuickActionsProvider } from './QuickActions';
import { ShortcutsDialog } from './ShortcutsDialog';

/** Warms the home numbers while the branded splash is still up, so the shell paints with them already in place
 *  and the figures cannot appear after it. Capped, so a slow bridge can never hold the splash. */
function useBootData(enabled: boolean): boolean {
  const qc = useQueryClient();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!enabled || ready) return;
    const done = () => setReady(true);
    const cap = window.setTimeout(done, 2500);
    void qc.prefetchQuery({ queryKey: ['dashboard', 'current'], queryFn: () => reportsApi.dashboard() }).catch(() => {}).finally(() => { window.clearTimeout(cap); done(); });
    return () => window.clearTimeout(cap);
  }, [enabled, ready, qc]);
  return ready;
}

/** Sidebar on the right (RTL), content on the left. Sections that are not built yet are visible but disabled. */
/**
 * The codes the local backend can fail with before the shop row loads, each with the one thing he should do. A code that
 * is not here still shows as-is: a screen that says UNKNOWN turns one bad minute into an evening of guessing.
 */
const START_HINT: Record<string, string> = {
  DB_TOO_NEW: 'قاعدة البيانات أحدث من النسخة دي من البرنامج. نزّل أحدث نسخة وسيب بياناتك زي ما هي.',
  MIGRATION_FAILED: 'تجهيز قاعدة البيانات مكملش. بياناتك ما اتلمستش: اقفل البرنامج وافتحه، ولو رجع ابعت الصورة دي.',
  DB_KEY_INVALID: 'البرنامج مش قادر يفتح قاعدة البيانات بمفتاحها. بياناتك لسه على الموبايل: متمسحش بيانات التطبيق، واسترجع من نسخة احتياطية.',
  KEY_MISSING: 'مفتاح قاعدة البيانات مش موجود على الجهاز. بياناتك لسه على الموبايل: متمسحش بيانات التطبيق، واسترجع من نسخة احتياطية.',
  KEY_UNAVAILABLE: 'مفتاح قاعدة البيانات مش متاح دلوقتي. اقفل البرنامج وافتحه، ولو رجع متمسحش بيانات التطبيق.',
  UNAUTHORIZED: 'الجلسة انتهت. اقفل البرنامج وافتحه تاني.',
  INTERNAL_ERROR: 'حصل خطأ داخلي قبل ما البيانات تتحمّل. اقفل البرنامج وافتحه تاني.',
  NETWORK_ERROR: 'خدمة البرنامج المحلية مش بترد. اقفل البرنامج وافتحه تاني.',
  BRIDGE_UNAVAILABLE: 'خدمة البرنامج المحلية ماقدرتش تبدأ. اقفل البرنامج وافتحه تاني، وبياناتك ما اتلمستش.',
  LICENSE_EXPIRED: 'الترخيص انتهى.',
};

function StartupBlocked({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const code = error instanceof ApiError ? error.code : 'UNKNOWN';
  const hint = START_HINT[code];
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 bg-background p-6 text-center">
      <p role="alert">تعذّر التحقق من حالة قفل البرنامج. لن تُعرض البيانات حتى يكتمل التحقق.</p>
      <p className="font-mono text-xs" dir="ltr">START-{code}</p>
      {hint ? <p className="max-w-xs text-xs leading-6 text-muted">{hint}</p> : null}
      <Button onClick={onRetry}>إعادة المحاولة</Button>
    </div>
  );
}

export function AppLayout() {
  const shop = useSettings();
  // Only when the app opens straight into the shell (no PIN): the lock screen has its own screen and must not wait.
  const bootReady = useBootData(!!shop.data && !(shop.data.pinEnabled ?? false));
  // A child query can re-subscribe to settings during navigation. After a failed
  // first boot, never unmount the entire shell again for that background retry.
  const startupSettled = useRef(false);
  if (shop.data || shop.isError) startupSettled.current = true;
  const shopName = shop.data?.shopName || (PERSONAL_ANDROID ? '' : DEFAULT_SHOP_NAME);
  const { pathname } = useLocation();
  const [helpOpen, setHelpOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  // the daily copy's four-digit number: asked once, by itself, when a backup is first due without one
  const [pinPromptOpen, setPinPromptOpen] = useState(false);
  const pinEnabled = shop.data?.pinEnabled ?? false;
  const { actor, alert, setAlert, summaryOpen, setSummaryOpen, role, doLock, requestLock, unlock } = useSession(pinEnabled, shop.data?.autoLockMinutes ?? 0);
  useEffect(() => installRewardSounds(), []);
  // once per opening: exchange changes with the computer. Silent on purpose: when Drive is not linked there is nothing
  // to tell him, and anything that needs his decision shows up in Settings as a question.
  const syncedOnce = useRef(false);
  useEffect(() => {
    if (!shop.data || syncedOnce.current || !isPhoneBuild()) return;
    syncedOnce.current = true;
    // the injected config first (on the phone it is the only way it exists), then the launch exchange and the watch
    void primeFirebaseConfig().then(() => runSyncOnOpen());
    // the daily copy asks for its four-digit number once, here, the first time it is due with none stored
    void maybeAutoBackup().then(() => { if (backupPinNeeded()) setPinPromptOpen(true); });
  }, [shop.data]);
  // Device photos go 30 days after DELIVERY (his rule): once when the app opens, and again every day while it stays open —
  // a shop that never closes the app must not keep a picture forever because day 30 fell on a day nobody restarted.
  // The sweep is idempotent and compares dates, so an app opened on day 40 cleans exactly like one opened on day 31.
  const photosSwept = useRef(false);
  useEffect(() => {
    if (!shop.data || !isPhoneBuild()) return;
    if (!photosSwept.current) { photosSwept.current = true; void sweepExpiredPhotos().then(() => recompressOldPhotos()); }
    const daily = setInterval(() => { void sweepExpiredPhotos(); }, 24 * 60 * 60 * 1000);
    return () => clearInterval(daily);
  }, [shop.data]);
  useEffect(() => { document.title = shopName || 'FIX MANAGER'; }, [shopName]);        // Electron shows the page title in the window's title bar

  // The strip behind the status bar follows the screen: the app's own page surface in the shell (the banner is gone, so
  // the top of every screen is the page background), and the light surface on the splash and the start-up error screen.
  // The first-run intro owns the strip itself (OnboardingFlow), so it gets null.
  const splashScreen = (!startupSettled.current && !shop.data && !shop.isError) || (!!shop.data && !(shop.data.pinEnabled ?? false) && !bootReady);
  const barTone = splashScreen ? TONE_LIGHT
    : !shop.data && shop.error instanceof ApiError && shop.error.code === 'LICENSE_REQUIRED' ? null
    : !shop.data ? TONE_LIGHT
    : TONE_SHELL;
  useStatusBarTone('app', barTone);

  if (!startupSettled.current && !shop.data && !shop.isError) return <StartupSplash />;
  // Numbers of the first screen are already fetched: keep the branded splash one beat longer instead of painting empty tiles first.
  if (shop.data && !(shop.data.pinEnabled ?? false) && !bootReady) return <StartupSplash />;
  if (!shop.data && shop.error instanceof ApiError && shop.error.code === 'LICENSE_REQUIRED') return <OnboardingFlow />;
  if (!shop.data) return <StartupBlocked error={shop.error} onRetry={() => void shop.refetch()} />;
  if (pinEnabled && role === null) return <LockScreen shopName={shopName} onUnlock={unlock} allowGuest />;
  const current: Role = role ?? 'manager';
  const modeLabel = current === 'manager' ? ROLE_LABEL.manager : actor && actor.name !== 'فني' ? `فني: ${actor.name}` : ROLE_LABEL.technician;
  if (isBlockedFor(current, pathname)) return <Navigate to="/" replace />;
  const nav = current === 'technician' ? NAV.filter((n) => !TECHNICIAN_BLOCKED.some((p) => p === n.to)) : NAV;

  return (
    <RoleContext.Provider value={current}>
    <ActorContext.Provider value={actor ?? MANAGER_ACTOR}>
    <QuickActionsProvider>
    <div className="relative flex h-full">
      <Sidebar nav={nav} pathname={pathname} shopName={shopName} modeLabel={modeLabel} current={current} pinEnabled={pinEnabled} onLock={requestLock} />
      <main className="relative mt-[calc(var(--status-bar-inset,0px)+1rem)] min-w-0 flex-1 overflow-y-auto p-3 pb-36 md:mt-0 md:p-6">{alert && current === 'manager' && <SecurityAlert alert={alert} onClose={() => setAlert(null)} />}<LicenseBanner /><CacheFreshness /><Outlet /></main>
      {/* No top banner: each screen starts with its own heading right below the status bar, and the sidebar (above md)
          carries the branding. The bell moved into the bottom bar, where it stays one tap away. */}
      <AlertsBell onOpen={() => setAlertsOpen(true)} />
      <MobileNav nav={nav} pathname={pathname} />
      <DialogShell open={alertsOpen} onOpenChange={setAlertsOpen} title="التنبيهات" description="تنبيهات العمل داخل التطبيق">
        <div className="rounded-xl bg-sidebar pb-3 text-white"><SmartAlertsPanel compact onNavigate={() => setAlertsOpen(false)} /></div>
      </DialogShell>
      <GlobalHotkeys paths={nav.map((n) => n.to)} canLock={pinEnabled} onLock={requestLock} onHelp={() => setHelpOpen(true)} />
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <ShiftSummaryDialog open={summaryOpen} onLock={() => void doLock()} onCancel={() => setSummaryOpen(false)} />
      <FundShortfallHost />
      {(isPhoneBuild()) && current === 'manager' && <DriveNudge />}
      {(isPhoneBuild()) && current === 'manager' && <DriveJobBar />}
      {isPhoneBuild() && pinPromptOpen ? <BackupPinPrompt onDone={() => setPinPromptOpen(false)} /> : null}
    </div>
    </QuickActionsProvider>
    </ActorContext.Provider>
    </RoleContext.Provider>
  );
}
