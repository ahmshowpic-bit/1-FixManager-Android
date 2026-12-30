/** What stopped the app from opening its data, if anything did. Kept apart from the bridge itself so the app's root can read
 *  it without pulling the whole database stack into the UI bundle. */
let bootError: { stage: string; message: string } | null = null;
export const bootFailure = (): { stage: string; message: string } | null => bootError;
export const setBootFailure = (e: { stage: string; message: string } | null): void => { bootError = e; };
