/**
 * What to do about a copy that was made but whose upload never happened.
 *
 * The app keeps a pending marker from the moment a copy exists until its upload is verified. On the next open (and on
 * every return to the app) this decides what that marker means, so the rule can be read in one place and proved
 * without a phone. The upload itself is native and resumable, so "upload" here means "start it again from the file
 * that is already on the device".
 */
export type DriveResumeAction =
  | 'nothing'        // no marker: there is nothing owed
  | 'busy'           // an upload is already running in this process
  | 'wait-for-drive' // the marker is real but Drive is not linked (any more): keep it, do not lose the debt
  | 'finish'         // the upload actually landed before the process died: close it out
  | 'upload';        // the file is still only on the device: send it

export interface DriveResumeState {
  /** the name the marker remembers, or null */
  pending: string | null;
  /** an upload is running in this process right now */
  busy: boolean;
  /** Drive is linked and the token works */
  connected: boolean;
  /** Drive already holds this file (the upload landed before the process died) */
  found: boolean;
}

export function planDriveResume(s: DriveResumeState): DriveResumeAction {
  if (!s.pending) return s.busy ? 'busy' : 'nothing';
  if (s.busy) return 'busy';
  if (!s.connected) return 'wait-for-drive';
  return s.found ? 'finish' : 'upload';
}
