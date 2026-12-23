/**
 * What a failed Drive upload means for the copy's pending marker.
 *
 * The marker is a debt: "a copy exists that Drive does not have yet". The rule is the same in the app and in the
 * background worker, and it exists so nothing retries forever and nothing is silently dropped:
 *
 *   transient  - the debt is kept, in both places, and retried (no network, Google asleep, a dropped connection)
 *   consent    - parked: kept, but not retried in the background; the app finishes it when it is opened
 *   permanent  - cleared, with the reason left where the app can show it (quota, API disabled, denied)
 *
 * The Java worker mirrors this table (BackupUploadWorker). If one changes, both change.
 */
export type DriveFailureClass = 'transient' | 'consent' | 'permanent';

/** Codes the native side uses (DriveBackupPlugin.DriveError and the Capacitor rejections). */
export function classifyDriveFailure(code?: string | null): DriveFailureClass {
  switch ((code ?? '').toUpperCase()) {
    case 'NEEDS_CONSENT':
    case 'NOT_CONNECTED':        // the link is gone: only the app can re-link it
    case 'AUTH':
    case 'AUTH_TIMEOUT':
    case 'NO_ACTIVITY':
      return 'consent';
    case 'QUOTA':
    case 'API_DISABLED':
    case 'DENIED':
      return 'permanent';
    default:
      return 'transient';       // FAILED, NETWORK, an unknown code: worth another try
  }
}

/** True when the debt should be dropped rather than retried. */
export const clearsPending = (code?: string | null): boolean => classifyDriveFailure(code) === 'permanent';
