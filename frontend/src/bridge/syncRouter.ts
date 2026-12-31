/**
 * The phone's side of the exchange with the computer, for the Settings screen and the app's own start.
 * Protocol 2: the computer is the reference, this phone pairs with a code from its screen, receives the
 * whole shop as a verified snapshot while read-only, and only then exchanges changes. Sync is Firestore
 * only — Google Drive is backup, never a sync fallback.
 */
import { MiniRouter, type MiniRequest, type MiniResponse } from '../../../backend/src/bridge/miniexpress';
import { AppError } from '../../../backend/src/core/errors';
import type { ADb } from '../../../backend/src/core/database/adb';
import { pendingCount } from '../../../backend/src/core/database/changeLog';
import { dedupeLedger, owingCustomers, tableCounts } from '../../../backend/src/core/sync/compare';
import { recentChanges } from '../../../backend/src/core/sync/recent';
import { detectDuplicates, openDuplicates } from '../../../backend/src/core/sync/duplicates';
import { dismissSuspect, droppedCount, markReportsSeen, openConflictCount, openConflicts, openDropped, openNoticeCount, openNotices, openReportCount, openReports, openSuspects, resolveConflict, resolveNotice, restoreDropped, suspectCount, waitingCount } from '../../../backend/src/core/sync/conflicts';
import { ensureLinked, exchangeOverQueue, hasQueueSession, refreshPeerPresenceOverQueue, setSyncListenerLive, isExplicitlyDisconnected, retryBootstrapOverQueue, submitPairing, type SyncPlatform } from '../lib/syncExchange';
import { clearSessionNeedsReauth, queueApp, sessionReauthState, validateQueueSession } from '../lib/firebaseAuth';
import { createInstantSync, registerInstantSync } from '../../../backend/src/core/sync/instantSync';
import { createPeerFeedHealthGuard, createSyncSupervisor, shouldTouchFirebase, SUPERVISOR_INTERVAL_MS, PEER_FEED_REBUILD_COOLDOWN_MS, listenerRecovery, feedMayStart } from '../../../backend/src/core/sync/supervisor';
import { listenQueue, type QueueListener } from '../../../backend/src/core/sync/firestoreListen';
import { quotaSupervisorState } from '../../../backend/src/core/sync/firestore';
import { compareRulesRefusal, type HeadlineFigures } from '../../../backend/src/core/sync/firestoreClient';
import { storedFigureMismatches } from '../../../backend/src/core/sync/presence';
import { bootstrapStatus, linkedShopId, localBootstrap, replacePhoneDataWithPcSnapshot } from '../../../backend/src/core/sync/protocol';
import { recordBackupClaim, recordBackupDone } from '../../../backend/src/core/sync/presence';
import { markReviewSeen, openReview, resolveReviewChoice, reviewCount } from '../../../backend/src/core/sync/merge';
import { sessionActionNeeded, syncTruth } from '../../../backend/src/core/sync/sessionState';
import { clearSyncDiagBuffer, maskDiag, recordSyncDiag, setSyncDiagEnabled, syncDiagOn, syncDiagTail, syncDiagReport } from '../../../backend/src/core/sync/diagnostics';
import { lastSyncAttemptAt, lastSyncError, lastSyncErrorAt, syncInFlight } from '../lib/syncAutoRun';
import { failureText } from '../../../backend/src/core/sync/failureText';
import { startRestFeed, type RestFeed } from '../lib/restFeed';
import { bindReconcileNudge, startReconcileTimer, type ReconcileTimer } from '../lib/reconcileTimer';
import { requestBatteryExemption, syncBackgroundPersistent } from '../lib/syncBackground';
import { pruneQueue } from '../../../backend/src/core/sync/prune';
import { loadFirestoreConfig } from '../../../backend/src/core/sync/firestoreConfig';
import { withDeviceClient } from '../../../backend/src/core/sync/deviceAuth';
import { autoReconcile, lastPassAt, unresolvedFromStore, PASS_INTERVAL_MS } from '../../../backend/src/core/sync/autoReconcile';
import { isQuotaRefusal, noteQuotaRefusal, quotaQuiet } from '../../../backend/src/core/sync/quotaGuard';
import { createCompareSession, publishCompareResponse, readCompareSession, reJournalOwnedRows } from '../../../backend/src/core/sync/compareResend';
import { displayDeviceCode } from '../../../shared/deviceCode';

/** The row a question is about, in his words: «جهاز PC-0001», «عميل: محمد». */
const labelOf = (tbl: string, row: Record<string, unknown> | null): string => {
  if (!row) return '';
  if (tbl === 'repairs' && typeof row.device_code === 'string') {
    return displayDeviceCode(row.device_code, (row.code_prefix as string | null) ?? null, (row.code_number as number | null) ?? null);
  }
  for (const k of ['name', 'device_model', 'code']) {
    const v = row[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
};

const bodyOf = (req: { body: unknown }): Record<string, unknown> =>
  (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;

/** Drive's own refusals already carry an Arabic sentence the owner can act on; anything else stays generic. */
const arabicOr = (e: unknown, fallback: string): string => {
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === 'string' && /[\u0600-\u06FF]/.test(m) ? m : fallback;
};

/** Records a payment exactly as one he types (ledger and journal follow it). The container's devices service provides it. */
export interface PaymentWriter {
  add(repairId: number, a: { amount: number; note: string | null; paidAt: string }): Promise<unknown> | unknown;
}

export interface CompareMoneySource {
  (month?: string): Promise<{ profit: number; drawer: number; stockValue: number; customerRemaining: number; supplierDue: number }>;
}

export function createSyncRouter(db: ADb, mine: SyncPlatform, payments?: PaymentWriter, moneySource?: CompareMoneySource,
  syncEntitled: () => Promise<boolean> = async () => true,
  logCompareError: (route: string, message: string) => void = (route, message) => console.error('[bridge] sync compare route failed', { route, message }),
  headlineSource?: () => Promise<HeadlineFigures>): MiniRouter {
  const r = new MiniRouter();
  const compareRoute = (route: string, work: (req: MiniRequest, res: MiniResponse) => Promise<void>) => async (req: MiniRequest, res: MiniResponse): Promise<void> => {
    try { await work(req, res); }
    catch (error) {
      const message = compareRulesRefusal(error) ?? (error instanceof Error ? error.message : typeof error === 'string' ? error : String(error));
      const diagnostic = maskDiag(message);
      recordSyncDiag({ gate: route, outcome: 'failed', error: diagnostic });
      try { logCompareError(route, diagnostic); } catch { /* logging never blocks the response */ }
      res.status(400).json({ success: false, error: { code: 'COMPARE_ROUTE_ERROR', message } });
    }
  };
  // Signed feature gating: without the sync entitlement the router, supervisor and instant
  // publish all stay off (the licence guard also blocks /sync; this is the second layer).
  r.use((async (_req: MiniRequest, _res: MiniResponse, next: (e?: unknown) => void) => {
    if (await syncEntitled().catch(() => false)) return next();
    next(new AppError('FEATURE_LOCKED', 'هذه الميزة غير متاحة في خطتك الحالية. تواصل معنا لترقية خطتك وتفعيلها على هذا الجهاز.', 403));
  }) as never);
  /**
   * The queue watched while the app is open. Not in the background: the screen tells this router when the app comes and
   * goes, and a resumed watch catches up from the cursor in one read.
   */
  let watch: RestFeed | null = null;
  let listener: QueueListener | null = null;
  let lastPresenceAt = 0;
  const peerFeedHealth = createPeerFeedHealthGuard();
  let peerFeedRebuildRequested = false;
  let lastPeerFeedRestartAt = 0;
  // Hidden = zero Firebase calls/arrivals. Unknown (proofs) counts as hidden
  // until the app explicitly reports itself in front via /watch on:true.
  let appVisible = typeof document !== 'undefined' && document.visibilityState !== 'hidden';
  /**
   * «شغالة في الخلفية»: Android freezes the app's network once the screen is off, so the exchange and the pass both stopped
   * and the computer reported the phone offline. A dataSync foreground service keeps the process alive; while it is up,
   * hidden is not a reason to stop syncing.
   */
  let backgroundSyncOn = false;
  const syncActive = (): boolean => appVisible || backgroundSyncOn;
  // Instant publish: a local save nudges the exchange within ~200ms (burst-coalesced),
  // and a listener-applied change nudges it too so the ack leaves at once.
  const instant = createInstantSync({ run: async () => {
    if (!appVisible) return; // queued locally; the visible catch-up sends it
    if (!(await syncEntitled().catch(() => false))) return;
    // a commit from any page (e.g. quick repair) publishes at once; if the watch
    // never started (no Settings visit), starting it is part of publishing
    if (!watch?.running()) await startWatch().catch(() => false);
    await exchangeOverQueue(db, mine, headlineSource);
  } });
  registerInstantSync(instant);
  // Supervisor close-flush: leaving/backgrounding sends the batch now.
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      appVisible = document.visibilityState !== 'hidden';
      // The pass is woken by the front of the app, not by the exchange tick: a phone that opens and sits on the home
      // screen must still publish its digest and heal. Hidden, it makes no calls at all, like the feed.
      if (!appVisible && !backgroundSyncOn) { stopWatch(); stopReconcileTimer(); } // hidden and no service: no calls
      else { ensureReconcileTimer(); void startWatch().catch(() => undefined); }
    });
  }
  /** Why there is no feed, in a word the card can turn into his language. Null when there is one. */
  let watchWhy: 'no-config' | 'no-session' | 'no-token' | 'unpaired' | 'sdk' | null = null;
  // startWatch mutex + generation: concurrent starters join one attempt, and
  // a stop during an in-flight start invalidates it — feeds/listeners are
  // never leaked by overwriting the references without stopping the old ones.
  let startWatchInFlight: Promise<boolean> | null = null;
  let watchGeneration = 0;
  const startWatch = (): Promise<boolean> => {
    startWatchInFlight ??= startWatchOnce().finally(() => { startWatchInFlight = null; });
    return startWatchInFlight;
  };
  const startWatchOnce = async (): Promise<boolean> => {
    const generation = watchGeneration;
    if (!(await syncEntitled().catch(() => false))) { stopWatch(); return false; }
    if (watch?.running() && syncActive() && listenerRecovery(null, listener?.health().state) === 'none') return true;
    if (listenerRecovery(null, listener?.health().state, { visible: appVisible }).startsWith('cleanup')) { const dead = listener!; listener = null; watch?.stop(); watch = null; setSyncListenerLive(false); await dead.stop().catch(() => undefined); }
    if (!syncActive()) { stopWatch(); return false; }
    const cfg = loadFirestoreConfig();
    if (!cfg) { watchWhy = 'no-config'; return false; }   // no config: nothing to watch
    if (isExplicitlyDisconnected()) { stopWatch(); watchWhy = 'no-session'; return false; } // explicit disconnect only; expired Google session must not strand authorised transfer
    const shopId = await ensureLinked(db);
    if (!shopId) { watchWhy = 'no-session'; return false; }
    const local = await localBootstrap(db).catch(() => null);
    // Feed starts only with pairing evidence (feedMayStart): never before
    // pairing. Unpaired WITH a recorded device identity is the post-replace
    // state and may adopt the authorised bootstrap; fenced/verify-failed with
    // generation+identity restart the listener passively (applying fenced,
    // idle exchange gated to zero quota below).
    // Not started because this phone is not paired yet — a fact about the pairing, never about the Google session.
    // It used to report 'no-session' here, and the card reads that word as «الحساب غير مرتبط»: a phone that had just
    // linked its account was told to link it again and never saw the pairing-code entry (lib/syncLinkState).
    if (!local || !feedMayStart({ state: local.state, generation: local.generation, deviceUid: local.device_uid, peerInstance: local.peer_instance, visible: syncActive() })) { stopWatch(); watchWhy = 'unpaired'; return false; }
    // The feed is the SAME exchange tick the launch runs, on a five-second timer while the app is in front: pairing
    // approval, the bootstrap download and ordinary changes all arrive through this one path, and the tick never
    // runs twice at once, so a slow one delays the next rather than piling up.
    // Peer changes are PUSHED to this open app by a Firestore listener (the server
    // does not listen; the app does) and applied at once. The REST tick remains as
    // the safety net (pairing/bootstrap/presence/publish + reconnect catch-up):
    // 15s while the listener is live (presence heartbeat/read cadence on every
    // page, not only Settings), 5s when it could not attach.
    const cfgNow = cfg;
    if (!listener?.running() && queueApp()) {
      const old = listener; listener = null;
      if (old) await old.stop().catch(() => undefined); // stop old on every path
      const created = await listenQueue({
        config: cfgNow, db, device: 'android', peers: ['pc'], app: queueApp(),
        onApplied: () => instant.nudge(),
        onHealth: (state) => setSyncListenerLive(state === 'live'),
      }).catch(() => null);
      if (generation !== watchGeneration) { await created?.stop().catch(() => undefined); return false; }
      listener = created;
    }
    setSyncListenerLive(listener?.health().state === 'live');
    watch?.stop(); watch = null; // never overwrite a live feed without stopping it
    watch = startRestFeed({
      intervalMs: listener?.running() ? 15_000 : 5_000,
      drain: async () => {
        // Event-driven idle: listener live + verified + empty queue touches
        // Firebase zero times; changes publish/apply by nudge/listener push.
        const boot = await bootstrapStatus(db, 'android').catch(() => null);
        const localNow = await localBootstrap(db).catch(() => null);
        const listenerLiveNow = listener?.health().state === 'live';
        const pairedNow = !!localNow && feedMayStart({ state: localNow.state, generation: localNow.generation, deviceUid: localNow.device_uid, peerInstance: localNow.peer_instance, visible: syncActive() });
        const now = Date.now();
        if (syncActive() && await syncEntitled().catch(() => false) && boot?.state === 'verified' && pairedNow && !listenerLiveNow
            && now - lastPresenceAt >= 60_000) {
          lastPresenceAt = now;
          await refreshPeerPresenceOverQueue(db, mine, localNow?.peer_instance ?? null, now).catch(() => undefined);
        }
        const peerPending = Number((await db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_peer_pending'").catch(() => null))?.value ?? 0);
        // One journal read a minute, whatever the listener claims: a live listener that delivers nothing must not be
        // able to freeze the pull (see shouldTouchFirebase).
        const catchupDue = Date.now() - Number((await db.get<{ value: string }>(
          "SELECT value FROM settings WHERE key = 'sync_listener_dead_catchup_at'").catch(() => null))?.value ?? 0) > 60_000;
        if (!shouldTouchFirebase({
          verified: boot?.state === 'verified', listenerLive: listenerLiveNow,
          pending: await pendingCount(db).catch(() => 1), waiting: await waitingCount(db).catch(() => 0), peerPending, peerHasWork: peerPending > 0,
          conflicts: await openConflictCount(db).catch(() => 0),
          duplicates: 0, reconcileNeeded: !!boot?.reconciling, backupDue: false,
          pairingOrTransfer: boot?.state !== 'verified', visible: syncActive(), paired: pairedNow, bootstrapState: boot?.state, peerKnown: true, listenerDeadCatchupDue: catchupDue,
        })) return 0;
        await db.run(`INSERT INTO settings (key, value) VALUES ('sync_listener_dead_catchup_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(Date.now())).catch(() => undefined);
        const r = await exchangeOverQueue(db, mine, headlineSource);
        // A contained exchange failure still backs the REST feed off; the
        // raw detail stays in the diagnostic file, never on the card.
        if (r && r.failed > 0) throw new Error('exchange-incomplete');
        return r?.received ?? 0;
      },
    });
    watchWhy = null; lastWatchError = null;
    return true;
  };
  const stopWatch = (): void => { watchGeneration += 1; watch?.stop(); watch = null; void listener?.stop(); listener = null; setSyncListenerLive(false); };
  /**
   * «المصالحة التلقائية» on its own timer (lib/reconcileTimer). It used to be called from inside the exchange tick's drain,
   * and the tick only starts from the watch, which only starts from the sync card's routes or a save publishing through the
   * instant path. A phone that opened the app and sat on the home screen therefore never ran the pass, never published its
   * digest, and the computer reported it offline for ever. The timer starts when the app comes to the front and the device
   * is verified, and the pass keeps its own five-minute gate — this only decides when to ask, never what the pass does.
   */
  let reconcileTimer: ReconcileTimer | null = null;
  const reconcilePass = async (): Promise<void> => {
    if (!syncActive()) return;
    if (!(await syncEntitled().catch(() => false))) { if (backgroundSyncOn) { backgroundSyncOn = false; void syncBackgroundPersistent(false).catch(() => undefined); } return; }
    if (isExplicitlyDisconnected()) { if (backgroundSyncOn) { backgroundSyncOn = false; void syncBackgroundPersistent(false).catch(() => undefined); } return; }
    const cfg = loadFirestoreConfig();
    if (!cfg) return;
    const boot = await bootstrapStatus(db, 'android').catch(() => null);
    if (boot?.state !== 'verified') return;
    const local = await localBootstrap(db).catch(() => null);
    if (!local || !feedMayStart({ state: local.state, generation: local.generation, deviceUid: local.device_uid, peerInstance: local.peer_instance, visible: appVisible })) return;
    const shopId = (await linkedShopId(db).catch(() => null)) ?? local.shop_id ?? null;
    if (!shopId) return;
    if (!backgroundSyncOn) {
      backgroundSyncOn = true;
      await syncBackgroundPersistent(true).catch(() => undefined);
      void requestBatteryExemption().catch(() => undefined);
    }
    const pass = await withDeviceClient(db, cfg, shopId, (client) => autoReconcile(db, client, 'android', local.generation));
    // the allowance is spent: arm the quiet window so the timer stops asking until it comes back
    if (pass && pass.gate === 'error' && isQuotaRefusal(pass.error)) await noteQuotaRefusal(db).catch(() => 0);
  };
  /** The pass's own five-minute gate, read before waking it: a pass that already ran is left alone, so the timer never
   *  re-enters it and the record keeps the reason of the last real attempt instead of saying «throttled» every minute. */
  const reconcileDue = async (): Promise<boolean> => {
    if (!syncActive()) return false;
    // Google said the allowance is spent: asking again is what turns a spent quota into a storm.
    if (await quotaQuiet(db).catch(() => false)) return false;
    const last = await lastPassAt(db).catch(() => 0);
    return !last || Date.now() - last >= PASS_INTERVAL_MS;
  };
  const ensureReconcileTimer = (): void => {
    if (!syncActive()) return;
    reconcileTimer ??= startReconcileTimer({ pass: reconcilePass, due: reconcileDue });
    // the native foreground service wakes this page when the screen is off; the same tick, its own gate
    if (reconcileTimer) bindReconcileNudge(reconcileTimer);
  };
  const stopReconcileTimer = (): void => { reconcileTimer?.stop(); reconcileTimer = null; };
  // In-app supervisor: runs from launch on every page/background, heals a dead
  // watch/session/stuck queue by itself; customer sees only action/problem.
  let pendingSince = 0; let lastPending = 0;
  const supervisor = createSyncSupervisor({
    intervalMs: SUPERVISOR_INTERVAL_MS,
    probe: async () => {
      const pending = await pendingCount(db).catch(() => 0);
      if (pending > 0 && pending === lastPending) { if (!pendingSince) pendingSince = Date.now(); }
      else { pendingSince = pending > 0 ? Date.now() : 0; lastPending = pending; }
      const boot = await bootstrapStatus(db, 'android').catch(() => null);
      const local = await localBootstrap(db).catch(() => null);
      const peerPending = Number((await db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_peer_pending'").catch(() => null))?.value ?? 0);
      const peerAt = (await db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_peer_at'").catch(() => null))?.value ?? null;
      const listenerHealth = listener?.health();
      const feedHealth = listenerHealth?.state === 'live' ? listenerHealth : watch?.health();
      const paired = !!local && feedMayStart({ state: local.state, generation: local.generation, deviceUid: local.device_uid, peerInstance: local.peer_instance, visible: true });
      const quietFeedDetected = appVisible && paired && boot?.state === 'verified' && await syncEntitled().catch(() => false)
        && !!feedHealth && feedHealth.state === 'live' && peerFeedHealth({
          peerAt, lastExchangeAt: boot?.lastExchangeAt ?? null, listenerLastAt: feedHealth.lastAt,
          delivered: feedHealth.delivered, peerPending, now: Date.now(),
        });
      const now = Date.now();
      const peerFeedQuiet = quietFeedDetected && now - lastPeerFeedRestartAt >= PEER_FEED_REBUILD_COOLDOWN_MS;
      if (peerFeedQuiet) {
        peerFeedRebuildRequested = true;
        lastPeerFeedRestartAt = now;
        recordSyncDiag({ gate: 'listener', outcome: 'blocked', bootstrap: boot?.state,
          detail: `feed quiet while peer advanced; peerAt=${new Date(Date.parse(peerAt!)).toISOString()}; lastExchangeAt=${new Date(Date.parse(boot!.lastExchangeAt!)).toISOString()}` });
      }
      return {
        visible: appVisible,
        paired,
        bootstrapState: boot?.state ?? local?.state ?? null,
        watchRunning: !!watch?.running(), listenerHealthy: peerFeedQuiet ? false : listener ? listener.health().state !== 'error' : undefined, sessionAlive: hasQueueSession() || (!!local?.device_uid && ['verified','bootstrapping','verifying'].includes(local.state)),
        explicitlyDisconnected: isExplicitlyDisconnected() || !(await syncEntitled().catch(() => false)), pending,
        pendingStuckMs: pendingSince ? Date.now() - pendingSince : 0,
        peerOnline: boot?.peerOnline ?? null,
        conflicts: await openConflictCount(db).catch(() => 0),
        duplicates: (await openDuplicates(db).catch(() => [])).length,
        reconcileNeeded: !!boot?.reconciling,
        peerPending,
        waiting: await waitingCount(db).catch(() => 0),
        ...(await quotaSupervisorState(db, 'pc').catch(() => ({ ackOutboxPending: false, frozenBatchPending: 0 }))),
      };
    },
    heal: async (actions) => {
      if (actions.includes('restore-session') && appVisible) void validateQueueSession().catch(() => undefined); // Google restore never blocks exchange
      // Listener restart first and independently: an exchange failure must never block it.
      if (actions.includes('start-watch')) {
        const forceRestart = peerFeedRebuildRequested;
        peerFeedRebuildRequested = false;
        if (forceRestart) {
          watchGeneration += 1;
          const oldWatch = watch; const oldListener = listener;
          watch = null; listener = null; setSyncListenerLive(false);
          oldWatch?.stop();
          await oldListener?.stop().catch(() => undefined);
        }
        await startWatch().catch(() => false);
      }
      if (appVisible && actions.some((a) => ['run-exchange','trigger-reconcile','flush-queue','flush-ack','recover-batch','prune-acked'].includes(a))) {
        const r = await exchangeOverQueue(db, mine, headlineSource);
        if (r && r.failed > 0) throw new Error(r.errors[0] ?? 'exchange-incomplete'); // supervisor backs off
      }
    },
  });
  void supervisor.tick().catch(() => undefined);
  // The app is already in front at this point (the shell reports visibility, and the router is built at boot): the pass
  // timer starts here, before and independently of any watch, any card poll or any save.
  ensureReconcileTimer();
  let lastWatchError: string | null = null;
  /**
   * Why the feed is not running, worked out from the state itself and not only from a failed attempt: the card asks for it
   * before anything has tried to watch, and "not started yet" is not an answer he can act on.
   */
  const whyNoListener = (): typeof watchWhy => {
    if (watch?.running()) return null;
    if (!loadFirestoreConfig()) return 'no-config';
    if (isExplicitlyDisconnected()) return 'no-session';
    // A session that died without the watcher ever trying - a dead grant, an upgrade, a session cleared by
    // validation - leaves watchWhy at null. The session itself is the fact: without it the feed cannot run, and
    // the card must hear that instead of falling back to a remembered «مرتبط». A reason the watcher did record
    // (unpaired, sdk, no-token) still wins, because only 'no-session' and 'no-token' are session facts.
    if (!watchWhy && !hasQueueSession()) return 'no-session';
    return watchWhy;
  };

  r.get('/', async (_req: MiniRequest, res: MiniResponse) => {
    // The feed starts itself the moment the pieces are there. The card polls this route, so a session restored after an
    // upgrade (or a link that completed a second ago) brings the feed up within one poll, with nothing pressed.
    // The live Firebase session is the one truth for «مرتبط»: validate it (throttled) before answering, so a
    // dead grant clears the session here and the card shows «ربط حساب Google» instead of a stale «مرتبط».
    if (appVisible) {
      await validateQueueSession().catch(() => undefined);
      await ensureLinked(db).catch(() => null);   // a Google session that just arrived stores the shop id here
      if (!watch?.running()) void startWatch().catch(() => undefined);
    }
    const boot = await bootstrapStatus(db, 'android').catch(() => null);
    // Recent successful exchange/peer activity is proof sync works: clear a stale flag instead of warning over it.
      if (boot?.state === 'verified' && boot.lastExchangeAt && Date.now() - Date.parse(boot.lastExchangeAt) <= 30 * 60_000) clearSessionNeedsReauth(); // successful exchange, not peer activity
    const signed = hasQueueSession();
    res.json({ success: true, data: {
      pending: await pendingCount(db), conflicts: await openConflictCount(db), notices: await openNoticeCount(db),
      // rows held because the row they point at has not arrived yet: they apply by themselves, nothing to answer
      waiting: await waitingCount(db),
      // rows the automatic pass could not place on the peer: the only reconciliation state a person may need
      reconcileUnresolved: await unresolvedFromStore(db).catch(() => []),
      dropped: await droppedCount(db) + await suspectCount(db),
      // the listener, so a dead feed can never look alive: state, how many changes it delivered, and why it stopped
      listener: (listener?.health().state === 'live' ? listener.health() : watch?.health().state === 'live' ? watch.health() : listener?.health() ?? watch?.health() ?? null),
      listenerWhy: whyNoListener(),
      listenerError: lastWatchError,
      signedIn: signed,
      // Paired/verified device = a stored grant exists: a refreshing token restores itself
      // (supervisor), only a dead grant (sessionReauthState) asks him to re-link.
      grantLinked: signed || ['verified', 'bootstrapping', 'verifying'].includes(boot?.state ?? '') || (boot?.generation ?? 0) > 0,
      ...sessionReauthState(),
      attempting: syncInFlight(),
      lastAttemptAt: lastSyncAttemptAt(),
      // ONE state for the card, decided from what actually happened last (core/sync/sessionState syncTruth).
      truth: syncTruth({
        attempting: syncInFlight(),
        lastSuccessAt: boot?.lastExchangeAt ?? null,
        lastAttemptAt: lastSyncAttemptAt(),
        lastFailure: lastSyncError() ? { at: lastSyncErrorAt() ?? new Date().toISOString(), message: lastSyncError()! } : null,
        signedIn: signed,
        grantLinked: signed || ['verified', 'bootstrapping', 'verifying'].includes(boot?.state ?? '') || (boot?.generation ?? 0) > 0,
        needsReauth: sessionReauthState().needsReauth,
      }),
      sessionActionNeeded: sessionActionNeeded({ signedIn: signed, bootstrapState: boot?.state, peerOnline: boot?.peerOnline, reconciling: boot?.reconciling,
        grantLinked: signed || ['verified', 'bootstrapping', 'verifying'].includes(boot?.state ?? '') || (boot?.generation ?? 0) > 0,
        ...sessionReauthState(), lastExchangeAt: boot?.lastExchangeAt }),
      // pairing/bootstrap state and progress, so the card can show the read-only transfer and when it lifts
      bootstrap: boot,
      // values that lost a same-field conflict or a delete-vs-edit, kept in the clear review log
      review: await reviewCount(db).catch(() => 0),
      // «اتشال N نسخة مكررة»: what the silent cleanup removed on this device, so the answer exists if he ever asks. It is a
      // muted line, not an announcement.
      deduped: await (async () => {
        const row = await db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'last_dedupe'");
        if (!row) return null;
        try { return JSON.parse(row.value) as { removed: number; at: string; groups: number }; } catch { return null; }
      })(),
    } });
  });

  /**
   * «مقارنة الجهازين»: this device's own numbers, table by table, next to the five figures the home screen shows.
   *
   * He read two different sets of money off his two screens and nothing could tell him which table was short. This is that
   * answer: every table the exchange carries with its row count, how many of those are tombstones, and how many rows say the
   * same thing twice — the last one being what separates «never arrived» from «arrived twice».
   */
  // The recorder he asked to be able to see, export and switch off.
  r.get('/diag', async (_req: MiniRequest, res: MiniResponse) => res.json({ success: true, data: { enabled: syncDiagOn(), lines: syncDiagTail(100) } }));
  r.post('/diag/flag', async (req: MiniRequest, res: MiniResponse) => { const on = (req.body as { on?: unknown })?.on === true; setSyncDiagEnabled(on); res.json({ success: true, data: { enabled: syncDiagOn() } }); });
  r.post('/diag/clear', async (_req: MiniRequest, res: MiniResponse) => { clearSyncDiagBuffer(); res.json({ success: true, data: { cleared: true, enabled: syncDiagOn() } }); });
  r.get('/diag/report', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: { text: await syncDiagReport(db) } });
  });
  r.get('/attention', async (_req: MiniRequest, res: MiniResponse) => res.json({ success: true, data: {
    rejected: (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL AND reason = 'rejected'"))?.n ?? 0,
    filtered: await openReportCount(db), dropped: await droppedCount(db) + await suspectCount(db),
  } }));
  r.get('/headline-mismatches', async (_req: MiniRequest, res: MiniResponse) => res.json({ success: true, data: await storedFigureMismatches(db) }));
  r.get('/compare', async (_req: MiniRequest, res: MiniResponse) => {
    const month = String((_req.query as Record<string, string> | undefined)?.month ?? '');
    const tables = await tableCounts(db);
    const queue = {
      pending: await pendingCount(db), conflicts: await openConflictCount(db), notices: await openNoticeCount(db),
      waiting: await waitingCount(db),
      dropped: await droppedCount(db) + await suspectCount(db),
      rejected: (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL AND reason = 'rejected'"))?.n ?? 0,
    };
    const figures = moneySource ? await moneySource(month || undefined).catch(() => null) : null;
    res.json({ success: true, data: {
      device: mine, at: new Date().toISOString(), month: month || 'current', tables, queue, owing: await owingCustomers(db),
      money: figures ?? { profit: 0, drawer: 0, stockValue: 0, customerRemaining: 0, supplierDue: 0 },
    } });
  });

  /** The duplicate money rows, reported only. Financial history is never erased: nothing is deleted here, ever. */
  r.get('/duplicates/ledger', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: await dedupeLedger(db, false) });
  });
  /** Older builds deleted here on confirm. Protocol 2 keeps the endpoint answering the same report — and deletes nothing. */
  r.post('/duplicates/ledger', async (req: MiniRequest, res: MiniResponse) => {
    const body = (req.body ?? {}) as { confirm?: unknown };
    if (body.confirm !== true) throw new AppError('VALIDATION_ERROR', 'يلزم التأكيد قبل الحذف.', 422);
    res.json({ success: true, data: await dedupeLedger(db, true) });
  });

  /** Daily-backup coordination: claim today's one copy / record it done (published with the heartbeat). */
  r.post('/backup-state', async (req: MiniRequest, res: MiniResponse) => {
    const body = bodyOf(req);
    const day = String(body.day ?? ''); const at = String(body.at ?? new Date().toISOString());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new AppError('VALIDATION_ERROR', 'يوم النسخة غير صالح.', 422);
    if (body.done === true) await recordBackupDone(db, day, at); else await recordBackupClaim(db, day, at);
    void startWatch().catch(() => undefined); // publish the claim/done with the next heartbeat at once
    res.json({ success: true, data: { ok: true } });
  });

  r.post('/run', async (req: MiniRequest, res: MiniResponse) => {
    await validateQueueSession(true).catch(() => undefined);
    if (bodyOf(req).retry === true) {
      // Owner rule: retry cancels any completed/partial work and starts clean.
      const requested = await retryBootstrapOverQueue(db).catch(() => false);
      if (requested) {
        void startWatch().catch(() => undefined);
        void exchangeOverQueue(db, mine, headlineSource).catch(() => null);
        const boot = await bootstrapStatus(db, 'android');
        res.json({ success: true, data: {
          sent: 0, acknowledged: 0, received: 0, updated: 0, failed: 0, questions: 0,
          state: boot.state, detail: boot.detail, pending: await pendingCount(db),
          conflicts: await openConflictCount(db), notices: await openNoticeCount(db), skipped: [],
        } });
        return;
      }
    }
    void startWatch().catch(() => undefined);
    let queued;
    try {
      queued = await exchangeOverQueue(db, mine, headlineSource);
    } catch (e) {
      throw new AppError('INTERNAL_ERROR', arabicOr(e, failureText(e)), 422);
    }
    if (!queued) {
      // No config or no shop linked: Drive is backup only, so there is no fallback to pretend with.
      throw new AppError('CONFLICT', 'لا يوجد حساب Google مرتبط بهذا الهاتف. اضغط «ربط حساب Google» في بطاقة المزامنة، ثم أدخل الكود الظاهر على الكمبيوتر.', 409);
    }
    // Unpaired/fenced is a state the card explains (with the pairing entry beside it), not an error
    // to shout on every launch: the run simply reports where the phone stands and sends nothing.
    void detectDuplicates(db).catch(() => undefined);   // L9: the scan runs once per exchange, not on every read
    void startWatch();                            // now that the exchange works, listen while the app is in front
    void pruneQueue(db).catch(() => undefined);   // history he will never read is not free on his plan
    res.json({
      success: true,
      data: {
        sent: queued.sent,
        acknowledged: queued.acknowledged,
        received: queued.received,
        updated: 0,
        failed: queued.failed,
        questions: queued.questions,
        state: queued.state,
        detail: queued.detail,
        pending: await pendingCount(db),
        conflicts: await openConflictCount(db),
        notices: await openNoticeCount(db),
        skipped: [],
      },
    });
  });

  /**
   * «اكتب الكود اللي ظاهر على الكومبيوتر»: present the pairing code. From here the phone is read-only
   * until the snapshot verifies; approval and the download then arrive through the normal exchange tick,
   * one of which runs right now so a computer that already approved answers at once.
   */
  r.post('/pairing/submit', async (req: MiniRequest, res: MiniResponse) => {
    const code = String(bodyOf(req).code ?? '').trim();
    if (!/^\d{6}$/.test(code)) throw new AppError('VALIDATION_ERROR', 'يتكون الكود من ٦ أرقام كما يظهر على الكمبيوتر.', 422);
    // Force the liveness check: a dead session must fail here as «اربط أولًا» AND flip the card to the link
    // button on its next poll — never one without the other.
    await validateQueueSession(true).catch(() => undefined);
    try {
      await submitPairing(db, code);
    } catch (e) {
      throw new AppError('INTERNAL_ERROR', arabicOr(e, failureText(e)), 422);
    }
    void startWatch();
    // Never hold the owner's request open for approval/download: the exchange runs in
    // the background and the card/banner show progress. Live v83: awaiting it here left
    // the button on «جار الاستبدال…» for minutes.
    void exchangeOverQueue(db, mine, headlineSource).catch(() => null);
    res.json({ success: true, data: { bootstrap: await bootstrapStatus(db, 'android') } });
  });

  /**
   * «استبدال بيانات الموبايل ببيانات الكومبيوتر»: the owner confirmed, in a separate step, that this
   * phone's shop data is erased and the computer's snapshot takes its place. The phone returns to
   * unpaired and seed-only; pairing with a code then proceeds as an empty phone. Refused while verified
   * or while a transfer is already applying — never a wipe under a live sync.
   */
  r.post('/replace-data', async (req: MiniRequest, res: MiniResponse) => {
    if (bodyOf(req).confirm !== true) {
      throw new AppError('VALIDATION_ERROR', 'يلزم تأكيد صريح قبل استبدال بيانات الهاتف.', 422);
    }
    try {
      await replacePhoneDataWithPcSnapshot(db);
    } catch (e) {
      const code = String((e as Error).message);
      if (code === 'REPLACE_VERIFIED') {
        throw new AppError('CONFLICT', 'الهاتف مرتبط بالكمبيوتر وبياناته مؤكدة، لذلك لا يمكن حذفها من هنا. للربط من جديد، اطلب كود ربط جديدًا من الكمبيوتر.', 409);
      }
      if (code === 'REPLACE_IN_PROGRESS') {
        throw new AppError('CONFLICT', 'النقل الأول جارٍ بالفعل. اتركه حتى يكتمل ويتم التحقق منه، ثم سيعمل كل شيء تلقائيًا.', 409);
      }
      throw new AppError('INTERNAL_ERROR', arabicOr(e, 'تعذّر استبدال بيانات الهاتف.'), 422);
    }
    // One confirmation is enough: proceed automatically into the authorised bootstrap,
    // in the background. The wipe is done; answer now so the UI never hangs on transfer.
    void startWatch();
    void exchangeOverQueue(db, mine, headlineSource).catch(() => null);
    res.json({ success: true, data: { bootstrap: await bootstrapStatus(db, 'android') } });
  });

  /** The clear log: values that lost, with both sides. A line to read, never a blocking question. */
  r.get('/review', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: await openReview(db) });
  });
  r.post('/review/:id/resolve', async (req: MiniRequest, res: MiniResponse) => {
    const choice = bodyOf(req).choice === 'lost' ? 'lost' : 'kept';
    res.json({ success: true, data: await resolveReviewChoice(db, Number((req.params as Record<string,string>).id), choice) });
    instant.nudge(); // the choice itself syncs at once
  });
  r.post('/review/seen', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: { seen: await markReviewSeen(db) } });
  });

  /** The app came to the front (start watching, and catch up from the cursor) or went to the background (stop). */
  r.post('/watch', async (req: MiniRequest, res: MiniResponse) => {
    const b = bodyOf(req);
    // Hidden: feed stops — no Firebase calls and nothing arrives; shown again
    // catches up from the cursor in one exchange.
    if (b.on === false) { appVisible = false; stopWatch(); stopReconcileTimer(); res.json({ success: true, data: { watching: false } }); return; }
    appVisible = true;
    ensureReconcileTimer();   // the pass does not wait for the feed: it is woken by the app being in front
    const started = await startWatch();
    if (started) void exchangeOverQueue(db, mine, headlineSource).catch(() => undefined);   // catch up in background, never block the UI
    res.json({ success: true, data: { watching: started } });
  });

  const withCompareClient = async <T>(work: (client: import('../../../backend/src/core/sync/firestoreClient').FirestoreClient) => Promise<T>): Promise<T> => {
    const cfg = loadFirestoreConfig();
    if (!cfg) throw new AppError('CONFLICT', 'المزامنة غير مهيأة في هذه النسخة.', 409);
    const shopId = await ensureLinked(db);
    const local = await localBootstrap(db);
    if (!shopId || !local || local.state !== 'verified') throw new AppError('CONFLICT', 'المقارنة تحتاج جهازين مربوطين ومكتملين.', 409);
    return withDeviceClient(db, cfg, shopId, (client) => work(client));
  };

  r.post('/compare-resend/session', compareRoute('compare-resend.session-create', async (_req, res) => {
    res.json({ success: true, data: await withCompareClient((client) => createCompareSession(db, client, mine)) });
  }));
  r.get('/compare-resend', compareRoute('compare-resend.read', async (req, res) => {
    const sessionId = String((req.query as Record<string, string> | undefined)?.session ?? '');
    if (!sessionId) throw new AppError('VALIDATION_ERROR', 'أدخل معرّف جلسة المقارنة.', 422);
    res.json({ success: true, data: await withCompareClient((client) => readCompareSession(db, client, mine, sessionId)) });
  }));
  r.post('/compare-resend/:session/publish', compareRoute('compare-resend.publish', async (req, res) => {
    const sessionId = String((req.params as Record<string, string>).session ?? '');
    res.json({ success: true, data: await withCompareClient((client) => publishCompareResponse(db, client, mine, sessionId)) });
  }));
  r.post('/compare-resend/resend', compareRoute('compare-resend.resend', async (req, res) => {
    const body = bodyOf(req);
    const rows = body.rows;
    if (!Array.isArray(rows) || rows.length > 500 || rows.some((row) => !row || typeof row !== 'object'
      || !['capital_transactions', 'profit_transactions', 'repair_payments', 'stock_movements'].includes(String((row as Record<string, unknown>).tbl))
      || typeof (row as Record<string, unknown>).rowUid !== 'string' || !(row as Record<string, string>).rowUid))
      throw new AppError('VALIDATION_ERROR', 'قائمة الصفوف المحددة غير صالحة.', 422);
    const local = await localBootstrap(db);
    if (local.state !== 'verified') throw new AppError('CONFLICT', 'المقارنة تحتاج جهازين مربوطين ومكتملين.', 409);
    res.json({ success: true, data: { reJournaled: await reJournalOwnedRows(db, rows as Array<{ tbl: string; rowUid: string }>) } });
  }));

  /** What moved between the phone and the computer lately, newest first: "is sync actually working?" */
  r.get('/recent', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: await recentChanges(db) });
  });

  /** The same repair entered on both devices: found on every read, answered pairs never raised again. */
  /** L9: the scan runs with the exchange now; reading the list only reads what it found (the card polls this). */
  r.get('/duplicates', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: await openDuplicates(db) });
  });

  /** Payments the exchange recognised as the same one and did not count twice: shown, never thrown away. */
  r.get('/dropped', async (_req: MiniRequest, res: MiniResponse) => {
    const rows = await openDropped(db);
    const out = [];
    for (const d of rows) {
      const parent = d.tbl === 'repair_payments'
        ? await db.get<Record<string, unknown>>('SELECT device_code, code_prefix, code_number FROM repairs WHERE id = ?', Number(d.row.repair_id ?? 0))
        : await db.get<Record<string, unknown>>('SELECT name FROM suppliers WHERE id = ?', Number(d.row.supplier_id ?? 0));
      out.push({
        id: d.id, kind: 'folded', tbl: d.tbl, at: d.at, amount: Number(d.row.amount ?? 0),
        label: labelOf(d.tbl === 'repair_payments' ? 'repairs' : 'suppliers', parent ?? null),
        note: typeof d.row.note === 'string' ? d.row.note : null,
      });
    }
    // two payments that MIGHT be one: information only, both times, nothing changed
    for (const s2 of await openSuspects(db)) {
      const parent = s2.tbl === 'repair_payments'
        ? await db.get<Record<string, unknown>>('SELECT device_code, code_prefix, code_number FROM repairs WHERE id = (SELECT repair_id FROM repair_payments WHERE id = ?)', s2.localId)
        : await db.get<Record<string, unknown>>('SELECT name FROM suppliers WHERE id = (SELECT supplier_id FROM supplier_payments WHERE id = ?)', s2.localId);
      out.push({
        id: s2.id, kind: 'suspect', tbl: s2.tbl, at: s2.at, amount: s2.amount,
        label: labelOf(s2.tbl === 'repair_payments' ? 'repairs' : 'suppliers', parent ?? null),
        note: null, aAt: s2.aAt, bAt: s2.bAt,
      });
    }
    res.json({ success: true, data: out });
  });

  /** «دي دفعتين»: the note closes and nothing else happens — no payment touched, no total moved. */
  r.post('/dropped/dismiss', async (req: MiniRequest, res: MiniResponse) => {
    const b = bodyOf(req);
    const id = Number(b.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError('VALIDATION_ERROR', 'التنبيه غير موجود.', 422);
    try {
      res.json({ success: true, data: await dismissSuspect(db, id) });
    } catch {
      throw new AppError('VALIDATION_ERROR', 'سبق إغلاق هذا التنبيه.', 422);
    }
  });

  /** «دي كانت دفعة تانية»: recorded again as its own payment, through the same path a typed payment takes. */
  r.post('/dropped/restore', async (req: MiniRequest, res: MiniResponse) => {
    const b = bodyOf(req);
    const id = Number(b.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError('VALIDATION_ERROR', 'الدفعة غير موجودة.', 422);
    if (!payments) throw new AppError('INTERNAL_ERROR', 'هذا الإجراء غير متاح في هذه النسخة.', 422);
    try {
      res.json({ success: true, data: await restoreDropped(db, id, async (a) => {
        if (a.tbl !== 'repair_payments') return null;      // a supplier payment goes through its own screen
        const paidAt = new Date().toISOString();
        await payments.add(a.repairId, { amount: a.amount, note: a.note, paidAt });
        const row = await db.get<{ id: number }>('SELECT id FROM repair_payments WHERE repair_id = ? AND paid_at = ? ORDER BY id DESC LIMIT 1', a.repairId, paidAt);
        return row?.id ?? null;
      }) });
    } catch (e) {
      const code = String((e as Error).message);
      if (code === 'ALREADY_RESTORED') throw new AppError('VALIDATION_ERROR', 'سبق تسجيل هذه الدفعة.', 422);
      if (code === 'DROPPED_NOT_FOUND') throw new AppError('VALIDATION_ERROR', 'هذه الدفعة غير موجودة.', 422);
      throw e;
    }
  });

  r.get('/reports', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: await openReports(db) });
  });
  r.post('/reports/seen', async (_req: MiniRequest, res: MiniResponse) => {
    res.json({ success: true, data: { seen: await markReportsSeen(db) } });
  });
  r.get('/conflicts', async (_req: MiniRequest, res: MiniResponse) => {
    const rows = await openConflicts(db);
    res.json({ success: true, data: rows.map((c) => ({ ...c, label: labelOf(c.tbl, c.localRow) })) });
  });

  /** What the other device deleted: reported for him to decide, never applied here. */
  r.get('/notices', async (_req: MiniRequest, res: MiniResponse) => {
    const rows = await openNotices(db);
    const out = [];
    for (const n of rows) {
      const row = n.localId === null ? null : await db.get<Record<string, unknown>>(`SELECT * FROM "${n.tbl}" WHERE id = ?`, n.localId);
      out.push({ ...n, label: labelOf(n.tbl, row ?? null) });
    }
    res.json({ success: true, data: out });
  });

  r.post('/notices/resolve', async (req: MiniRequest, res: MiniResponse) => {
    const b = bodyOf(req);
    const id = Number(b.id);
    const choice = b.choice;
    if (!Number.isInteger(id) || id <= 0) throw new AppError('VALIDATION_ERROR', 'التنبيه غير موجود', 422);
    if (choice !== 'deleted-here' && choice !== 'kept') throw new AppError('VALIDATION_ERROR', 'اختيار غير صالح', 422);
    try {
      res.json({ success: true, data: await resolveNotice(db, id, choice) });
    } catch (e) {
      const code = String((e as Error).message);
      if (code === 'ALREADY_RESOLVED') throw new AppError('VALIDATION_ERROR', 'سبق الرد على هذا التنبيه.', 422);
      if (code === 'NOTICE_NOT_FOUND') throw new AppError('VALIDATION_ERROR', 'هذا التنبيه غير موجود.', 422);
      throw e;
    }
  });

  r.post('/conflicts/resolve', async (req: MiniRequest, res: MiniResponse) => {
    const b = bodyOf(req);
    const id = Number(b.id);
    const choice = b.choice;
    if (!Number.isInteger(id) || id <= 0) throw new AppError('VALIDATION_ERROR', 'السؤال غير موجود', 422);
    if (choice !== 'local' && choice !== 'remote' && choice !== 'dropped') throw new AppError('VALIDATION_ERROR', 'اختيار غير صالح', 422);
    try {
      res.json({ success: true, data: await resolveConflict(db, id, choice) });
    } catch (e) {
      const code = String((e as Error).message);
      // «خلص» on a question that is already answered IS answered: it must leave his screen, not answer back with an error.
      if (code === 'ALREADY_RESOLVED') { res.json({ success: true, data: { resolved: true, already: true } }); return; }
      if (code === 'CONFLICT_NOT_FOUND') throw new AppError('VALIDATION_ERROR', 'هذا السؤال غير موجود.', 422);
      if (code === 'DELIVERED_ELSEWHERE') throw new AppError('CONFLICT', 'سلّم الكمبيوتر الفاتورة وسجّل المبلغ. اختر «استخدام قيمة الكمبيوتر».', 409);
      if (code === 'DELIVERY_STANDS') throw new AppError('CONFLICT', 'لا يمكن التراجع عن التسليم. الفاتورة مسلّمة على الكمبيوتر ومبلغها مسجل.', 409);
      throw e;
    }
  });

  return r;
}
