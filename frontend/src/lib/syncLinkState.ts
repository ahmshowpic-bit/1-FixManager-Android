/**
 * Whether the card may say «مرتبط بحساب Google» — one answer, from the live session.
 *
 * The contradiction this ends: the card showed «مرتبط» with «فصل الحساب» from a stale linked flag while the
 * session underneath was dead, so pairing answered «اربط حساب Google أولًا» and the link button that could fix
 * it was not on screen. The status route now validates the live Firebase session before answering, so a dead
 * session arrives here as listenerWhy 'no-session'/'no-token' — and that always wins over any remembered flag.
 *
 * The one exception is freshness: in the moment after he links (or disconnects) by hand, the last status answer
 * predates his action and must not flip the card back. `statusFresh` is false for that one stale answer; the
 * next poll is fresh and rules again.
 */
export type ListenerWhy = 'no-config' | 'no-session' | 'no-token' | 'unpaired' | 'sdk' | null | undefined;

/**
 * Which reasons the feed gives are facts about the Google session. Only these may overrule a live one.
 *
 * The rest say nothing about whether an account is linked: 'no-config' is this build, 'sdk' is the SDK refusing to
 * attach, and 'unpaired' is the pairing gate — the feed deliberately does not start before the computer authorises
 * this phone (core/sync/supervisor feedMayStart). Reading that gate as a session fact is what made a successful link
 * flip straight back to «ربط حساب Google» and kept the pairing-code entry off the card, so a phone that had never
 * been paired could not pair at all: the card needs linked=true to render the code, and the gate kept saying it was
 * not linked.
 */
export const listenerReasonIsSessionFact = (why: ListenerWhy): boolean => why === 'no-session' || why === 'no-token';

export function effectiveLinked(a: {
  /** What this screen last knew: from the status route, or set by the link/disconnect he just pressed. */
  linkedKnown: boolean | null;
  listenerWhy: ListenerWhy;
  /** False only when the status answer predates his own link/disconnect press. */
  statusFresh: boolean;
}): boolean | null {
  if (a.statusFresh && listenerReasonIsSessionFact(a.listenerWhy)) return false;
  return a.linkedKnown;
}

/** The pairing code entry belongs on screen exactly when he is linked and the phone still needs the computer. */
export function needsPairingCode(
  boot: { state: string; detail?: string | null; generation?: number } | null | undefined,
  linked: boolean | null,
): boolean {
  if (!boot || linked !== true) return false;
  // A generation already authorised by the computer completes by itself: asking for the
  // code again after it was entered once (and replace confirmed once) was the live loop.
  if ((boot.generation ?? 0) > 0 && ['bootstrapping', 'verifying', 'verify-failed'].includes(boot.state)) return false;
  // After the one replace confirmation the phone adopts the authorised bootstrap by
  // itself; asking for a code there restarted the loop the owner saw live.
  if (boot.state === 'unpaired' && boot.detail === 'replaced') return false;
  if (['unpaired', 'pairing', 'fenced'].includes(boot.state)) return true;
  // phone-has-data has ONE action — replace — and showing the code beside it looped code → refusal → code.
  return boot.state === 'verify-failed' && boot.detail !== 'phone-has-data';
}
