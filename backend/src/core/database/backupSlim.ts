/**
 * What a backup must NOT carry: the bookkeeping that only exists to keep the two devices in step.
 *
 * A backup is a copy of the shop. The sync machinery — the change journal above all — is what the exchange needs,
 * it is rebuilt from Firestore and from the rows themselves, and it has no business in a file the owner keeps on
 * Drive. On the computer the journal alone had grown to about two thirds of the whole file.
 *
 * The rule for this list is narrow: losing these rows cannot change what either device believes about shop data,
 * cannot create a duplicate and cannot lose a movement. So the tables that hold IDENTITY (sync_uid, sync_uid_peer),
 * the AGREED BASELINE (sync_row), PROVENANCE (sync_field_state), the POSITION (sync_cursor, sync_peer) and the
 * EXACTLY-ONCE ledger (sync_applied_change) all stay: without them a restore either re-publishes the whole shop as
 * new rows or cannot tell one row from another.
 *
 * A backup written with this list is still a complete database: the tables exist and are empty, so every code path
 * sees what a fresh install sees, migrations do not re-run, and an older build restores it unchanged.
 */

/** Emptied completely: journals, display logs and transfer scratch. */
export const BACKUP_EXCLUDED_TABLES = [
  'change_log',            // 021/031/053/055/057 — this device's outbound journal (the bulk of the file)
  'sync_recent',           // 035 — "what moved lately", a display list capped at 14 days
  'sync_review',           // 053 — the clear log of values that lost a field decision
  'sync_bootstrap_stage',  // 053 — the computer's staged snapshot rows (scratch for one transfer)
  'sync_bootstrap_chunk',  // 053 — chunks already applied (resume position of one transfer)
] as const;

/** Which tables a backup image leaves out. */
export const isBackupExcludedTable = (name: string): boolean =>
  (BACKUP_EXCLUDED_TABLES as readonly string[]).includes(name);
