/**
 * What the card says when an exchange or the feed fails.
 *
 * A network drop is not a terminal state and «fetch failed» is a developer message, not an answer: he read it on the card
 * and could not tell whether his work had been lost. So a failure is classified once, here, and the card gets a sentence in
 * Arabic that says what happened and what the app is doing about it. The raw text is kept for the log only.
 *
 * The rule for the raw text: it never reaches the screen, whatever the library decided to call the error.
 */
export type FailureKind = 'offline' | 'session' | 'not-authorised' | 'quota' | 'other';

const OFFLINE = /fetch failed|failed to fetch|networkerror|network request failed|network error|enotfound|econnrefused|econnreset|econnaborted|etimedout|err_internet_disconnected|err_network|err_name_not_resolved|offline|unavailable|timed out|timeout/i;
// A rules 403 is the computer not (or no longer) authorising this installation — the device
// token refreshes itself and the shop session only names the shop, so demanding a Google
// re-link for it sent the owner in circles. Only a real auth failure (401 / auth/*) is a session.
const NOT_AUTHORISED = /permission-denied|permission_denied|unauthenticated|unauthorized|\b40[13]\b/i;
// Google's own refusal — 429 RESOURCE_EXHAUSTED — when too much is asked for at once, or when a day's allowance is spent.
// It used to fall into «other» and reach the card as a generic sentence that hid the one fact that mattered: nothing is
// wrong with his data or his account, and the program is waiting, not failing.
const QUOTA = /429|resource[_ ]exhausted|quota exceeded|quota_exceeded|too many requests/i;
const SESSION = /invalid_grant|auth\/(?:user-token-expired|invalid-user-token|user-disabled|user-not-found|requires-recent-login|invalid-credential)/i;
const ARABIC = /[\u0600-\u06FF]/;
const TECHNICAL = /fetch|listener|generation|chunk|firestore|firebase|token|stack|undefined|[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+/i;

/** Which kind of failure this is. A dropped connection and a lost session need different sentences. */
export const failureKind = (e: unknown): FailureKind => {
  const raw = typeof e === 'string'
    ? e
    : `${(e as { code?: unknown })?.code ?? ''} ${(e as Error)?.message ?? ''} ${(e as { name?: unknown })?.name ?? ''}`;
  if (QUOTA.test(raw)) return 'quota';
  if (OFFLINE.test(raw)) return 'offline';
  if (NOT_AUTHORISED.test(raw)) return 'not-authorised';
  if (SESSION.test(raw)) return 'session';
  return 'other';
};

/** The developer text, for a log line. Never the card. */
export const failureDetail = (e: unknown): string =>
  String((e as { code?: string })?.code ? `${(e as { code?: string }).code}: ${(e as Error)?.message ?? ''}` : (e as Error)?.message ?? e).slice(0, 200);

/**
 * The sentence the card shows. Anything already written in his words is passed through unchanged: the app's own errors
 * (the Drive link, the missing config) are Arabic and more specific than a generic line.
 */
export const failureText = (e: unknown): string => {
  switch (failureKind(e)) {
    case 'offline':
      return 'انقطع الاتصال بالإنترنت. عملك محفوظ، وستكتمل المزامنة تلقائيًا عند عودة الاتصال.';
    case 'session':
      return 'انتهت جلسة الحساب. أعد ربط حساب Google من بطاقة المزامنة.';
    case 'not-authorised':
      return 'لم يوافق الكمبيوتر على هذا الهاتف بعد. اترك الكمبيوتر مفتوحًا، وأدخل كود الربط الظاهر على شاشته في بطاقة المزامنة.';
    case 'quota':
      return 'خدمة المزامنة مشغولة دلوقتي، فالبرنامج بيهدي شوية ويرجع لوحده. شغلك محفوظ على الجهاز زي ما هو — مش محتاج تعمل حاجة.';
    default: {
      const raw = String((e as Error)?.message ?? e ?? '').trim();
      return raw && ARABIC.test(raw) && !TECHNICAL.test(raw) ? raw : 'لم تكتمل المزامنة. عملك محفوظ، وستتم المحاولة تلقائيًا مرة أخرى.';
    }
  }
};

/**
 * How long to wait before the next attempt. A dropped connection is retried soon and then backs off so a long outage does
 * not hammer the network: 5s, 10s, 20s, 40s, then every 60s. A success resets it to the base.
 */
export const retryDelayMs = (failures: number, baseMs = 5_000, capMs = 60_000): number =>
  failures <= 0 ? baseMs : Math.min(baseMs * 2 ** Math.min(failures - 1, 5), capMs);
