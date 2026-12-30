import { CacheFreshness } from '@/components/CacheFreshness';
import { SafetyCopyDoor } from '@/modules/settings/components/SafetyCopyDoor';
import { StartupSplash } from '@/components/StartupSplash';
import { Button } from '@/components/ui/button';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { reportsApi } from '@/api/reports';
import { settingsApi } from '@/api/settings';
import { syncApi } from '@/api/sync';
import { runSyncOnOpen } from '@/lib/syncAutoRun';
import { shouldShowBootstrapBanner } from '@/lib/syncActivity';
import { primeFirebaseConfig } from '@/lib/firebaseConfigBoot';
import { ApiError } from '@/api/client';
import { OnboardingFlow } from '@/modules/onboarding/components/OnboardingFlow';
import { installRewardSounds } from '@/modules/feedback/lib/installRewardSounds';
import { PERSONAL_ANDROID, isPhoneBuild } from '@/lib/personalEdition';
import { SecurityAlert } from '@/modules/auth/components/SecurityAlert';
import { ShiftSummaryDialog } from '@/modules/auth/components/ShiftSummaryDialog';
import { ActorContext, isBlockedFor, MANAGER_ACTOR, ROLE_LABEL, RoleContext, TECHNICIAN_BLOCKED, type Role } from '@/modules/auth/role';
import { AlertsBell } from '@/modules/notifications/components/AlertsBell';
import { NotificationsOverlay } from '@/modules/notifications/components/NotificationsOverlay';
import { LicenseBanner } from '@/modules/license/components/LicenseBanner';
import { useFeatureLocked } from '@/modules/license/components/FeatureLocked';
import { DriveNudge } from '@/modules/settings/components/DriveNudge';
import { DriveJobBar } from '@/components/DriveJobBar';
import { BackupPinPrompt } from '@/modules/settings/components/BackupPinPrompt';
import { backupPinNeeded, maybeAutoBackup } from '@/lib/autoBackup';
import { TONE_LIGHT, TONE_SHELL, useStatusBarTone } from '@/lib/statusBarTone';
import { recompressOldPhotos, reindexOrphanPhotos, sweepExpiredPhotos } from '@/lib/devicePhotos';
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
import { ConflictBanner } from '@/modules/sync/components/ConflictBanner';

/** How long the first screen may wait for its numbers before it says so instead of spinning. */
const BOOT_WATCHDOG_MS = 20_000;
/** The same, for the very first answer from the local backend: a startup that never answers must never look like progress. */
/**
 * How long the splash may stay silent before the app says what it is doing. It is NOT a deadline for the database: a
 * phone with a shop's history can take minutes to open, and 25 seconds of silence was being turned into a failure
 * screen that told him his data would not be shown (30 Dec 2026 — the app had opened by itself while that screen was
 * up). Work in progress now gets a progress line and keeps waiting; only a real error reaches StartupBlocked.
 */
const STARTUP_WATCHDOG_MS = 8_000;

/** Warms the home numbers while the branded splash is still up, so the shell paints with them already in place
 *  and the figures cannot appear after it. Capped, so a slow bridge can never hold the splash. */
function useBootData(enabled: boolean): boolean {
  const qc = useQueryClient();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!enabled || ready) return;
    // A prefetch that never settles must not hold the shell: the screens show their own loading and error states, and a
    // shop that cannot open is worse than a screen that fills in a second late. Same rule as the queue's slot: nothing
    // holds the app for ever.
    const watchdog = setTimeout(() => setReady(true), BOOT_WATCHDOG_MS);
    void Promise.allSettled([
      qc.prefetchQuery({ queryKey: ['dashboard', 'current'], queryFn: () => reportsApi.dashboard() }),
      ...(PERSONAL_ANDROID ? [qc.prefetchQuery({ queryKey: ['settings', 'backups'], queryFn: settingsApi.backups })] : []),
    ]).then(() => setReady(true));
    return () => clearTimeout(watchdog);
  }, [enabled, ready, qc]);
  return ready;
}

/** Sidebar on the right (RTL), content on the left. Sections that are not built yet are visible but disabled. */
/**
 * The codes the local backend can fail with before the shop row loads, each with the one thing he should do. A code that
 * is not here still shows as-is: a screen that says UNKNOWN turns one bad minute into an evening of guessing.
 */
const START_HINT: Record<string, string> = {
  STARTUP_TIMEOUT: 'التطبيق اتأخر في فتح البيانات. اقفل التطبيق وافتحه تاني، ولو حصل كده تاني ابعت رمز التشخيص للدعم. بياناتك زي ما هي.',
  DB_TOO_NEW: 'بياناتك أحدث من هذه النسخة من التطبيق. حدّث التطبيق إلى أحدث نسخة، واترك بياناتك كما هي.',
  MIGRATION_FAILED: 'لم يكتمل تجهيز البيانات، ولم تتغير بياناتك. أغلق التطبيق ثم افتحه مرة أخرى.',
  DB_KEY_INVALID: 'تعذّر فتح بياناتك. ما زالت على الهاتف؛ لا تحذف بيانات التطبيق، واستعدها من نسخة احتياطية.',
  KEY_MISSING: 'تعذّر فتح بياناتك. ما زالت على الهاتف؛ لا تحذف بيانات التطبيق، واستعدها من نسخة احتياطية.',
  KEY_UNAVAILABLE: 'تعذّر فتح بياناتك الآن. أغلق التطبيق ثم افتحه مرة أخرى، ولا تحذف بيانات التطبيق.',
  UNAUTHORIZED: 'انتهت الجلسة. أغلق التطبيق ثم افتحه مرة أخرى.',
  INTERNAL_ERROR: 'حدث خطأ قبل تحميل البيانات. أغلق التطبيق ثم افتحه مرة أخرى.',
  NETWORK_ERROR: 'تعذّر إتمام العملية. أغلق التطبيق ثم افتحه مرة أخرى.',
  BRIDGE_UNAVAILABLE: 'تعذّر بدء التطبيق، ولم تتغير بياناتك. أغلقه ثم افتحه مرة أخرى.',
  LICENSE_EXPIRED: 'انتهى الترخيص.',
};

/** Work in progress is not a failure: say what it is doing, keep waiting, keep the door one tap away. */
/** After this the counter stops: a number that keeps climbing would be a promise the app cannot keep. */
const STARTUP_LONG_MS = 120_000;

function StartupWaiting() {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const t = setInterval(() => setElapsed(Date.now() - started), 1_000);
    return () => clearInterval(t);
  }, []);
  const long = elapsed >= STARTUP_LONG_MS;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 bg-background p-6 text-center">
      <p role="status" className="inline-flex items-center gap-2">
        <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-primary/30 border-t-primary" aria-hidden="true" />
        {long ? 'فتح البيانات بياخد وقت أطول من المفروض' : `جارٍ فتح بياناتك… ${Math.floor(elapsed / 1_000)} ث`}
      </p>
      <p className="max-w-xs text-xs leading-6 text-muted">
        {long
          ? 'التطبيق لسه بيحاول، ومفيش حاجة اتغيرت. لو مش عايز تستنى، فيه نسخ أمان على الجهاز تقدر ترجع لواحدة منها بنفسك.'
          : 'البيانات كبيرة والتطبيق بيفتحها. سيب التطبيق مفتوح — مفيش حاجة اتغيرت ومفيش حاجة بايظة.'}
      </p>
      <SafetyCopyDoor />
    </div>
  );
}

function StartupBlocked({ error, onRetry, retrying }: { error: unknown; onRetry: () => void; retrying: boolean }) {
  const code = error instanceof ApiError ? error.code : 'UNKNOWN';
  const hint = START_HINT[code];
  console.warn('[FixManager] startup blocked:', code);   // the code is for the log, never the screen
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 bg-background p-6 text-center">
      <p role="alert">تعذّر التحقق من حالة قفل التطبيق. لن تُعرض البيانات حتى يكتمل التحقق.</p>
      <p className="max-w-xs text-xs leading-6 text-muted">{hint ?? 'حدث خطأ غير متوقع. أغلق التطبيق ثم افتحه مرة أخرى، ولا تحذف بيانات التطبيق.'}</p>
      {/* The door out: the app's own pre-migration safety copies, listed, chosen by him, never applied on its own. */}
      <SafetyCopyDoor />
      <Button onClick={onRetry} disabled={retrying} aria-busy={retrying}>
        {retrying
          ? <span className="inline-flex items-center gap-2"><span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" />جارٍ إعادة المحاولة…</span>
          : 'إعادة المحاولة'}
      </Button>
    </div>
  );
}


/** An actively progressing incomplete transfer gets a clear banner; waiting for an
 *  offline computer is silent (no banner) and resumes by itself when it returns. */
function BootstrapPendingBanner() {
  const syncLocked = useFeatureLocked('sync');
  const status = useQuery({
    queryKey: ['sync', 'status'] as const, queryFn: syncApi.status,
    enabled: isPhoneBuild() && !syncLocked, refetchInterval: 2_000,
  });
  const b = status.data?.bootstrap;
  if (!b || !shouldShowBootstrapBanner(b)) return null;
  const pct = b.chunksTotal > 0 ? Math.min(100, Math.round((b.chunksDone / b.chunksTotal) * 100)) : null;
  const stage = /^(applying|verifying):(\d+)\/(\d+)$/.exec(b.detail ?? '');
  const stageText = b.state === 'verifying'
    ? stage?.[1] === 'applying'
      ? `جارٍ تطبيق البيانات دفعة واحدة: ${Number(stage[2]).toLocaleString('en-US')} من ${Number(stage[3]).toLocaleString('en-US')} سجل…`
      : 'جارٍ التحقق من البيانات سجلًا بسجل…'
    : null;
  return (
    <div role="alert" className="mb-3 rounded-xl border border-warning/50 p-3">
      <p className="flex items-center gap-2 text-sm font-bold text-warning"><span className="inline-block h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-warning/40 border-t-warning" aria-hidden="true" />النقل الأول من الكمبيوتر لم يكتمل بعد{stageText ? ` — ${stageText}` : pct !== null ? ` — اكتمل ${pct}%` : ''}</p>
      <p className="mt-1 text-xs leading-6 text-muted">البيانات المعروضة غير مكتملة، والهاتف للقراءة فقط حتى يكتمل النقل ويتم التحقق منه. اترك الجهازين مفتوحين، وسيكتمل كل شيء تلقائيًا دون أي إجراء.</p>
    </div>
  );
}

export function AppLayout() {
  const shop = useSettings();
  // Only when the app opens straight into the shell (no PIN): the lock screen has its own screen and must not wait.
  const bootReady = useBootData(!!shop.data);
  // A child query can re-subscribe to settings during navigation. After a failed
  // first boot, never unmount the entire shell again for that background retry.
  const startupSettled = useRef(false);
  if (shop.data || shop.isError) startupSettled.current = true;
  // The splash must never be the whole story: if the first answer from the local backend does not arrive in time, say so
  // with a way forward. A startup that throws already lands on StartupBlocked; a startup that HANGS used to sit here for
  // ever (28 Dec 2026: a phone stuck on the branded splash with no way out and nothing to report).
  const [startupTimedOut, setStartupTimedOut] = useState(false);
  useEffect(() => {
    if (startupSettled.current || startupTimedOut) return;
    const t = setTimeout(() => setStartupTimedOut(true), STARTUP_WATCHDOG_MS);
    return () => clearTimeout(t);
  }, [startupTimedOut]);
  const shopName = shop.data?.shopName || (PERSONAL_ANDROID ? '' : DEFAULT_SHOP_NAME);
  const { pathname } = useLocation();
  const [helpOpen, setHelpOpen] = useState(false);
  const [alertsPhase, setAlertsPhase] = useState<'closed' | 'open' | 'closing'>('closed');
  // the daily copy's four-digit number: asked once, by itself, when a backup is first due without one
  const [pinPromptOpen, setPinPromptOpen] = useState(false);
  const pinEnabled = shop.data?.pinEnabled ?? false;
  const { actor, alert, setAlert, summaryOpen, setSummaryOpen, role, doLock, requestLock, unlock } = useSession(pinEnabled, shop.data?.autoLockMinutes ?? 0);
  useEffect(() => installRewardSounds(), []);
  // once per opening: exchange changes with the computer. Silent on purpose: when Drive is not linked there is nothing
  // to tell him, and anything that needs his decision shows up in Settings as a question.
  const syncedOnce = useRef(false);
  // Never a dead end: while the startup read is blocked, keep retrying by itself.
  useEffect(() => {
    if (shop.data || !shop.isError) return;
    const t = setInterval(() => { void shop.refetch(); }, 5_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!shop.data, shop.isError]);
  useEffect(() => {
    // The exchange (and interrupted-transfer recovery) must run even if the settings
    // read is momentarily blocked — it is what unblocks the phone. Live v86.
    if (syncedOnce.current || !isPhoneBuild()) return; // launch: sync starts at app open, any page, before settings settle
    syncedOnce.current = true;
    // the injected config first (on the phone it is the only way it exists), then the launch exchange and the watch
    void primeFirebaseConfig().then(() => runSyncOnOpen());
    // the daily copy asks for its four-digit number once, here, the first time it is due with none stored
    void maybeAutoBackup().then(() => { if (backupPinNeeded()) setPinPromptOpen(true); });
  }, []);
  // Device photos go 30 days after DELIVERY (his rule): once when the app opens, and again every day while it stays open —
  // a shop that never closes the app must not keep a picture forever because day 30 fell on a day nobody restarted.
  // The sweep is idempotent and compares dates, so an app opened on day 40 cleans exactly like one opened on day 31.
  const photosSwept = useRef(false);
  useEffect(() => {
    if (!shop.data || !isPhoneBuild()) return;
    // sweep first (day-30 rule), then adopt any picture file that never got its index row (a save that failed its index step),
    // then the one-time quality pass — in that order, so a file adopted now is not recompressed twice in the same open.
    if (!photosSwept.current) { photosSwept.current = true; void sweepExpiredPhotos().then(() => reindexOrphanPhotos()).then(() => recompressOldPhotos()); }
    const daily = setInterval(() => { void sweepExpiredPhotos(); }, 24 * 60 * 60 * 1000);
    return () => clearInterval(daily);
  }, [shop.data]);
  useEffect(() => { document.title = shopName || 'FIX MANAGER'; }, [shopName]);        // Electron shows the page title in the window's title bar

  // The strip behind the status bar follows the screen: the app's own page surface in the shell (the banner is gone, so
  // the top of every screen is the page background), and the light surface on the splash and the start-up error screen.
  // The first-run intro owns the strip itself (OnboardingFlow), so it gets null.
  const splashScreen = (!startupSettled.current && !shop.data && !shop.isError) || (!!shop.data && !bootReady && (!(shop.data.pinEnabled ?? false) || role !== null));
  const barTone = splashScreen ? TONE_LIGHT
    : !shop.data && shop.error instanceof ApiError && shop.error.code === 'LICENSE_REQUIRED' ? null
    : !shop.data ? TONE_LIGHT
    : TONE_SHELL;
  useStatusBarTone('app', barTone);

  // Slow is not failed. This used to render StartupBlocked — «لن تُعرض البيانات» — for work that was still running.
  if (!shop.data && !shop.isError && startupTimedOut) return <StartupWaiting />;
  if (!startupSettled.current && !shop.data && !shop.isError) return <StartupSplash />;
  // Numbers of the first screen are already fetched: keep the branded splash one beat longer instead of painting empty tiles first.
  if (!shop.data && shop.error instanceof ApiError && shop.error.code === 'LICENSE_REQUIRED') return <OnboardingFlow />;
  if (!shop.data) return <StartupBlocked error={shop.error} retrying={shop.isFetching} onRetry={() => void shop.refetch()} />;
  if (pinEnabled && role === null) return <LockScreen shopName={shopName} onUnlock={unlock} allowGuest />;
  if (!bootReady) return <StartupSplash />;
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
      <main className="relative mt-[calc(var(--status-bar-inset,0px)+1rem)] min-w-0 flex-1 overflow-y-auto p-3 pb-36 md:mt-0 md:p-6">{alert && current === 'manager' && <SecurityAlert alert={alert} onClose={() => setAlert(null)} />}<LicenseBanner /><BootstrapPendingBanner /><CacheFreshness /><ConflictBanner /><Outlet /></main>
      {/* No top banner: each screen starts with its own heading right below the status bar, and the sidebar (above md)
          carries the branding. The bell moved into the bottom bar, where it stays one tap away. */}
      {alertsPhase !== 'closed' && (
        <NotificationsOverlay phase={alertsPhase}
          onRequestClose={() => setAlertsPhase((phase) => phase === 'open' ? 'closing' : phase)}
          onClosed={() => setAlertsPhase('closed')} />
      )}
      <AlertsBell open={alertsPhase !== 'closed'} closing={alertsPhase === 'closing'}
        onToggle={() => setAlertsPhase((phase) => phase === 'closed' ? 'open' : phase === 'open' ? 'closing' : phase)} />
      <MobileNav nav={nav} pathname={pathname} />
      <GlobalHotkeys paths={nav.map((n) => n.to)} canLock={pinEnabled} onLock={requestLock} onHelp={() => setHelpOpen(true)} />
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <ShiftSummaryDialog open={summaryOpen} onLock={() => void doLock()} onCancel={() => setSummaryOpen(false)} />
      <FundShortfallHost />
      {(isPhoneBuild()) && current === 'manager' && <DriveNudge />}
      {/* Mounted on every screen, not only the manager one: this is what installs the auto-copy timers and finishes a
          backup upload that a killed process left owed. On another screen it renders nothing while it is idle. */}
      {isPhoneBuild() && <DriveJobBar />}
      {isPhoneBuild() && pinPromptOpen ? <BackupPinPrompt onDone={() => setPinPromptOpen(false)} /> : null}
    </div>
    </QuickActionsProvider>
    </ActorContext.Provider>
    </RoleContext.Provider>
  );
}
