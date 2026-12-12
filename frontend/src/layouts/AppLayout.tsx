import { CacheFreshness } from '@/components/CacheFreshness';
import { StartupSplash } from '@/components/StartupSplash';
import { DialogShell } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

import type { LoginResult } from '@shared/types/staff';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { settingsApi } from '@/api/settings';
import { reportsApi } from '@/api/reports';
import { ApiError } from '@/api/client';
import { OnboardingFlow } from '@/modules/onboarding/components/OnboardingFlow';
import { onSessionLost } from '@/api/client';
import { installRewardSounds } from '@/modules/feedback/lib/installRewardSounds';
import { PERSONAL_ANDROID } from '@/lib/personalEdition';
import { SecurityAlert } from '@/modules/auth/components/SecurityAlert';
import { ShiftSummaryDialog } from '@/modules/auth/components/ShiftSummaryDialog';
import { ActorContext, isBlockedFor, MANAGER_ACTOR, ROLE_LABEL, RoleContext, TECHNICIAN_BLOCKED, type Actor, type Role } from '@/modules/auth/role';
import { useIdleLock } from '@/modules/auth/useIdleLock';
import { AlertsBell } from '@/modules/notifications/components/AlertsBell';
import { SmartAlertsPanel } from '@/modules/notifications/components/SmartAlertsPanel';
import { LicenseBanner } from '@/modules/license/components/LicenseBanner';
import { DriveNudge } from '@/modules/settings/components/DriveNudge';
import { DriveJobBar } from '@/components/DriveJobBar';
import { isAndroidApp } from '@/lib/isAndroid';
import { TONE_LIGHT, TONE_SHELL, useStatusBarTone } from '@/lib/statusBarTone';
import { recompressOldPhotos, sweepExpiredPhotos } from '@/lib/devicePhotos';
import { LockScreen } from '@/modules/settings/components/LockScreen';
import { useSettings } from '@/modules/settings/hooks/useSettings';
import { DEFAULT_SHOP_NAME } from '@/modules/settings/lib/pinForm';
import { FundShortfallHost } from '@/modules/treasury/components/FundShortfallHost';
import { GlobalHotkeys } from './GlobalHotkeys';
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
export function AppLayout() {
  const shop = useSettings();
  // Only when the app opens straight into the shell (no PIN): the lock screen has its own screen and must not wait.
  const bootReady = useBootData(!!shop.data && !(shop.data.pinEnabled ?? false));
  // A child query can re-subscribe to settings during navigation. After a failed
  // first boot, never unmount the entire shell again for that background retry.
  const startupSettled = useRef(false);
  if (shop.data || shop.isError) startupSettled.current = true;
  const shopName = shop.data?.shopName || (PERSONAL_ANDROID ? '' : DEFAULT_SHOP_NAME);
  const pinEnabled = shop.data?.pinEnabled ?? false;
  // role for this session: null = locked. 'manager' enters with the PIN, 'technician' enters without it (restricted).
  // While the lock is off everyone is a manager, so turning it on in Settings does not lock you out mid-work.
  const qc = useQueryClient();
  const [actor, setActor] = useState<Actor | null>(null);
  const [alert, setAlert] = useState<LoginResult['alert']>(null);        // wrong-PIN attempts since the manager's last login (shown once)
  const [summaryOpen, setSummaryOpen] = useState(false);
  const role: Role | null = actor?.role ?? null;
  const [helpOpen, setHelpOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => { if (shop.data && !shop.data.pinEnabled) setActor((a) => a ?? MANAGER_ACTOR); }, [shop.data]);

  /** Ends the session on the server, forgets what the last person saw, and shows the lock screen. */
  const doLock = useCallback(async () => {
    if (!pinEnabled) return;
    setSummaryOpen(false);
    try { await settingsApi.logout(); } catch { /* locking must work even if the local service is unreachable */ }
    setActor(null); setAlert(null);
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'settings' });
  }, [qc, pinEnabled]);
  const requestLock = useCallback(() => setSummaryOpen(true), []);           // a short «today» summary first, then the lock
  useEffect(() => onSessionLost(() => { setActor(null); setAlert(null); void qc.invalidateQueries({queryKey:['settings']}); }), []);   // program restarted / PIN changed / technician switched off
  useIdleLock(shop.data?.autoLockMinutes ?? 0, !PERSONAL_ANDROID && pinEnabled && actor !== null, () => { void doLock(); });
  useEffect(() => installRewardSounds(), []);
  // once per opening: remove device photos 30 days after delivery (and the leftovers of deleted devices / restores)
  const photosSwept = useRef(false);
  useEffect(() => { if (!shop.data || photosSwept.current || !(PERSONAL_ANDROID || isAndroidApp())) return; photosSwept.current = true; void sweepExpiredPhotos().then(() => recompressOldPhotos()); }, [shop.data]);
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
  if (!shop.data) return <div className="flex h-full flex-col items-center justify-center gap-4 bg-background p-6 text-center"><p role="alert">تعذّر التحقق من حالة قفل البرنامج. لن تُعرض البيانات حتى يكتمل التحقق.</p><p className="font-mono text-xs" dir="ltr">{shop.error instanceof ApiError && ['BRIDGE_UNAVAILABLE','NETWORK_ERROR','LICENSE_EXPIRED','INTERNAL_ERROR'].includes(shop.error.code) ? `START-${shop.error.code}` : 'START-UNKNOWN'}</p><Button onClick={() => void shop.refetch()}>إعادة المحاولة</Button></div>;
  if (pinEnabled && role === null) return <LockScreen shopName={shopName} onUnlock={(a, al) => { setActor(a); setAlert(al); }} allowGuest />;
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
      {(PERSONAL_ANDROID || isAndroidApp()) && current === 'manager' && <DriveNudge />}
      {(PERSONAL_ANDROID || isAndroidApp()) && current === 'manager' && <DriveJobBar />}
    </div>
    </QuickActionsProvider>
    </ActorContext.Provider>
    </RoleContext.Provider>
  );
}
