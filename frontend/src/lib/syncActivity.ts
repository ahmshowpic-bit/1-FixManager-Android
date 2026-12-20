export interface SyncActivityBootstrap {
  state: string;
  detail?: string | null;
  peerOnline?: boolean | null;
  transferPaused?: boolean;
  reconciling?: boolean;
  /** Section progress of the first transfer, so the shade can carry a real percentage. */
  chunksDone?: number;
  chunksTotal?: number;
}

export interface SyncActivityStatus {
  pending?: number;
  signedIn?: boolean;
  bootstrap?: SyncActivityBootstrap | null;
}

const WAITING_DETAILS = new Set([
  'awaiting-approval',
  'waiting-manifest',
  'waiting-chunk',
  'retry-requested',
]);

/**
 * An exchange is active only while data is actually moving or being applied.
 * Pairing, a paused transfer, reconciliation waiting for an offline peer, and
 * queued changes with nobody to exchange with are silent waiting states: no
 * green dot, no banner, and no background notification. They resume by
 * themselves when the other device returns.
 */
export function isSyncExchangeActive(status: SyncActivityStatus | null | undefined): boolean {
  const boot = status?.bootstrap;
  if (!boot || status?.signedIn === false || boot.transferPaused) return false;
  if (boot.detail && WAITING_DETAILS.has(boot.detail)) return false;

  if (boot.state === 'verifying') return true;
  if (boot.state === 'bootstrapping') {
    // Chunks already in the cloud can still arrive and a staged batch can
    // still apply while the computer is closed; transferPaused above is the
    // state that genuinely needs it. A reconcile generation waiting for the
    // offline computer is not an active exchange.
    return !(boot.peerOnline === false && (boot.reconciling || boot.detail === 'owing-reconcile'));
  }
  if (boot.reconciling) return boot.peerOnline !== false;
  if (boot.detail === 'waiting-phone-changes') return boot.peerOnline === true;
  return boot.state === 'verified' && (status?.pending ?? 0) > 0 && boot.peerOnline === true;
}

/** The Android foreground-service notification exists only in the background. */
export function shouldShowSyncNotification(
  status: SyncActivityStatus | null | undefined,
  visibilityState: string,
): boolean {
  return visibilityState === 'hidden'
    && status?.signedIn === true
    && isSyncExchangeActive(status);
}

/**
 * Background-first: routine sync/reconcile/transfer progress is silent. The
 * home banner surfaces only a problem or a decision the owner must make
 * (failed verification, fenced device); conflict and duplicate decisions
 * have their own home popup/banner.
 */
export function shouldShowBootstrapBanner(
  boot: SyncActivityBootstrap | null | undefined,
): boolean {
  return boot?.state === 'verify-failed' || boot?.state === 'fenced';
}

/** What the shade should say, or null for nothing at all. */
export interface SyncNotification { title: string; text: string; progress: number }

/**
 * The notification, decided in one place so it can never lie.
 *
 * He reported a banner «جار المزامنة مع الكمبيوتر — تستكمل المزامنة في الخلفية» sitting there from 18:39 with nothing
 * happening. The rule now: it exists only while an exchange is genuinely running, it is gone the moment the exchange
 * ends — success, failure or timeout alike — and a state that really does persist (a transfer stopped because the
 * computer is off) says so in its own words instead of borrowing «جارٍ المزامنة».
 */
export function syncNotificationFor(
  status: SyncActivityStatus | null | undefined,
  visibilityState: string,
): SyncNotification | null {
  if (visibilityState !== 'hidden' || status?.signedIn !== true) return null;
  const boot = status.bootstrap;
  // A transfer that stopped mid-flight is a NAMED state, not an endless "syncing": it resumes by itself when the
  // computer comes back, and the sentence says exactly that.
  if (boot && (boot.transferPaused === true || boot.detail === 'retry-requested')) {
    return { title: 'نقل البيانات متوقف مؤقتًا', text: 'سيكمل تلقائيًا عند عودة الكمبيوتر.', progress: -1 };
  }
  if (!isSyncExchangeActive(status)) return null;
  const done = boot?.chunksDone ?? 0;
  const total = boot?.chunksTotal ?? 0;
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : -1;
  const title = boot?.state === 'bootstrapping' || boot?.state === 'verifying'
    ? 'جارٍ نقل بيانات المحل من الكمبيوتر'
    : 'جارٍ المزامنة مع الكمبيوتر';
  const text = pct >= 0 ? `اكتمل ${pct}٪.` : 'تبادل التغييرات مع الكمبيوتر الآن.';
  return { title, text, progress: pct };
}
