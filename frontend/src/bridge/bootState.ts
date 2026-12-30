/** What stopped the app from opening its data, if anything did. Kept apart from the bridge itself so the app's root can read
 *  it without pulling the whole database stack into the UI bundle. */
let bootError: { stage: string; message: string } | null = null;
/** The last startup stage that finished, with what it cost. The startup-blocked screen shows it, so a photograph of that
 *  screen names the stage instead of leaving it to guesswork (1.0.153: «تعذّر التحقق من حالة قفل التطبيق» and nothing to
 *  say which of six stages had not come back). */
let lastStage: { stage: string; ms: number } | null = null;
export const bootFailure = (): { stage: string; message: string } | null => bootError;
export const setBootFailure = (e: { stage: string; message: string } | null): void => { bootError = e; };
export const setBootStage = (s: { stage: string; ms: number }): void => { lastStage = s; };
/** One short line for the screen: which stage finished last and what it cost. */
export const bootStageLine = (): string => (lastStage ? `${lastStage.stage} ${lastStage.ms}ms` : 'لا مرحلة مكتملة');
