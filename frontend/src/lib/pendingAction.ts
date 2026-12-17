/**
 * A button's pending state belongs to the ACTION, never to the refresh that follows it.
 *
 * «ربط حساب Google» was left showing «جارٍ الربط…» after a link that had plainly succeeded: the success toast had already
 * appeared with the uid, and the code was still awaiting `qc.invalidateQueries(...)` — a refetch that had not settled. A
 * refresh that never answers (a bridge request the native side has not replied to, a query whose fetch is stuck behind the
 * listener starting up) therefore pinned the button forever, and the card read as a hang.
 *
 * So: the flag goes down the moment the action itself returns, and the refresh is started and forgotten. The card has its
 * own polling for the numbers, and the invalidated queries land whenever they land.
 */
export async function runPending<T>(
  setPending: (on: boolean) => void,
  action: () => Promise<T>,
  refresh?: () => unknown,
): Promise<T | undefined> {
  setPending(true);
  try {
    return await action();
  } finally {
    setPending(false);
    // Started, never awaited: `void` on a promise that may never settle cannot hold the button.
    void refresh?.();
  }
}
