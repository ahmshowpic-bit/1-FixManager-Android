/**
 * The last line of defence between a library error and the customer's screen.
 *
 * The app's own messages are already short, formal Arabic and pass through unchanged.
 * Anything else — an English library message, a machine code, a stack fragment — is
 * logged for diagnosis and replaced with one clear sentence the customer can act on.
 * Technical detail belongs in the log, never in a toast, banner or dialog.
 */
const ARABIC = /[\u0600-\u06FF]/;

/** Words and shapes that mark a message as written for a programmer, not a customer. */
const TECHNICAL = /fetch_failed|failed to fetch|networkerror|network request failed|econn|enotfound|etimedout|err_[a-z_]+|listener|generation|chunk|firestore|firebase|permission[-_]denied|unauthenticated|unauthorized|\bhttp\s*\d{3}\b|\b\d{3}\b\s*(?:error|forbidden|unauthorized)|stack|undefined|is not a function|cannot read propert|sql|sqlite|json|token|uid\b|[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+|\.(?:ts|tsx|js|mjs)\b/i;

const OFFLINE = /fetch|network|offline|enotfound|econn|etimedout|timed?\s*out|timeout|unavailable|internet|connection/i;
const SESSION = /auth\/|unauthenticated|unauthorized|\b401\b|id[_ -]?token|session/i;
const NOT_ALLOWED = /permission[-_]denied|\b403\b|forbidden/i;
const CANCELLED = /^cancelled$|canceled|user[-_ ]?cancel/i;
const QUOTA = /quota|resource[-_]exhausted|rate[-_ ]?limit|\b429\b/i;

export const GENERIC_ERROR = 'حدث خطأ غير متوقع. حاول مرة أخرى.';
export const OFFLINE_ERROR = 'تعذّر الاتصال بالإنترنت. تحقق من الاتصال ثم حاول مرة أخرى.';

/**
 * Turns any thrown value into a sentence fit for the screen.
 * `fallback` is the caller's own formal sentence for this action; it is used whenever
 * the original message is not already customer language.
 */
export function customerError(error: unknown, fallback: string = GENERIC_ERROR): string {
  const raw = typeof error === 'string'
    ? error
    : String((error as { message?: unknown } | null)?.message ?? '');
  const code = String((error as { code?: unknown } | null)?.code ?? '');
  const text = `${code} ${raw}`.trim();
  const message = raw.replace(/\s+/g, ' ').trim();

  if (message && ARABIC.test(message) && !TECHNICAL.test(message)) return message;

  // Keep the technical detail where it belongs: the log.
  if (text) console.warn('[FixManager]', text.slice(0, 300));

  if (CANCELLED.test(text)) return 'تم إلغاء العملية.';
  if (OFFLINE.test(text)) return OFFLINE_ERROR;
  if (SESSION.test(text)) return 'انتهت جلسة الحساب. أعد ربط حساب Google ثم حاول مرة أخرى.';
  if (NOT_ALLOWED.test(text)) return 'لا يملك هذا الجهاز صلاحية تنفيذ العملية. تحقق من ربط الحساب ثم حاول مرة أخرى.';
  if (QUOTA.test(text)) return 'تم بلوغ حد الاستخدام مؤقتًا. حاول مرة أخرى بعد قليل.';
  return fallback;
}

/** True when a stored/shown line is already fit for the customer (used for sync status lines). */
export function isCustomerText(text: string | null | undefined): boolean {
  return !!text && ARABIC.test(text) && !TECHNICAL.test(text);
}
