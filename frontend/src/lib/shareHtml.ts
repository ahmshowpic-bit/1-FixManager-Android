/**
 * Android: what the share sheet's rejection means. The dialogs that hand an HTML document
 * (report/shortages list) to the system sheet ask this so a cancel is not reported as a failure.
 */
export const isShareCancel = (e: unknown): boolean =>
  e instanceof Error && /cancel/i.test(e.message);
