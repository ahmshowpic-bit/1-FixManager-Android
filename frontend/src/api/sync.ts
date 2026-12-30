import { request } from './client';
import type { BackupCoordinationState } from '../../../shared/backupCoordination';

export interface SyncAttention { rejected: number; filtered: number; dropped: number }
export interface SyncHeadlineMismatch { key: 'profit' | 'drawer' | 'stockValue' | 'customerRemaining' | 'supplierDue'; label: string; own: number; peer: number }
export interface SyncSkipped { tbl: string; remoteId: number; why: string }
export interface SyncRunResult {
  sent: number; acknowledged: number; received: number; updated: number;
  questions: number; pending: number; conflicts: number; notices: number;
  /** pairing/bootstrap state after the tick, and why it is waiting when it is */
  state?: BootstrapState; detail?: string | null; failed?: number;
  /** rows the other device reported and this device did not apply (deleted there, or gone here) */
  skipped: SyncSkipped[];
}
export interface LedgerDuplicateGroup { tbl: string; ids: number[]; copies: number; total: number; createdAt: string }
export interface LedgerDuplicateReport { groups: LedgerDuplicateGroup[]; rowsBefore: number; rowsAfter: number; totalBefore: number; totalAfter: number }

export interface SyncCompareTable { tbl: string; rows: number; deleted: number; duplicates: number }
export interface SyncCompareRow { rowUid: string; tuple: Record<string, string | number | null>; displayName?: string }
export type SyncCompareLists = Record<'capital_transactions' | 'profit_transactions' | 'repair_payments' | 'stock_movements', SyncCompareRow[]>;
export interface SyncCompareSession { sessionId: string; generation: number; device: 'pc' | 'android'; own: SyncCompareLists; peer: SyncCompareLists | null; peerReady: boolean; excludedWithoutUid: number; peerExcludedWithoutUid?: number }
export interface SyncCompareSelection { tbl: keyof SyncCompareLists; rowUid: string }
export interface SyncCompareOwing { uid: string | null; name: string; repairs: number; billed: number; paid: number; owed: number }
export interface SyncDuplicate {
  id: number; tbl: 'repairs'; aId: number; bId: number; aLabel: string; bLabel: string; customer: string;
  score: 'exact' | 'close'; at: string;
}
export interface MergeDuplicateResult {
  survivorId: number; survivorCode: string; removedId: number; removedCode: string;
  movedParts: number; movedPayments: number; movedHistory: number; droppedParts: number; droppedPayments: number;
  copied: string[]; reversed: { capital: number; profit: number } | null;
}
export interface SyncListenerHealth { state: 'attaching' | 'live' | 'error'; delivered: number; lastAt: string | null; reason: string | null }
/** Where this phone stands with the computer: unpaired, pairing, receiving the first transfer, or verified. */
export type BootstrapState = 'unpaired' | 'pairing' | 'bootstrapping' | 'verifying' | 'verified' | 'verify-failed' | 'fenced';
export interface BootstrapStatus {
  state: BootstrapState; generation: number; detail: string | null;
  chunksDone: number; chunksTotal: number;
  pairingCode: string | null; pairingExpiresAt: string | null; recoveryCodeOnce: string | null;
  /** this phone holds shop data of its own, so a first transfer would refuse (phone-has-data) */
  phoneHasData?: boolean; everVerified?: boolean;
  /** the owner may confirm replacing this phone's shop data with the computer's snapshot */
  canReplace?: boolean;
  /** visible-first transfer sections: done / current / pending, named for the progress card */
  sections?: Array<{ key: string; label: string; state: 'done' | 'current' | 'pending' }>;
  /** transfer in flight but no progress for over 90s: card says so and offers retry */
  stalled?: boolean;
  peerLastSeenAt?: string | null;
  lastExchangeAt?: string | null;
  /** the one time both devices show: the later of this device's last exchange and the other device's */
  sharedLastExchangeAt?: string | null;
  /** true = computer heartbeat fresh, false = expired (closed/offline), null = never seen */
  peerOnline?: boolean | null;
  /** transfer waiting on the offline computer: paused, resumes by itself when it reopens */
  transferPaused?: boolean;
  reconciling?: boolean;
  reconcileState?: string | null;
  backup?: BackupCoordinationState;
}

export interface SyncReviewEntry { id: number; at: string; tbl: string; uid: string | null; localId: number | null; column: string | null; reason: string; kept: string | null; lost: string | null; keptAuthor: string | null; lostAuthor: string | null }
export interface SyncStatus {
  pending: number; conflicts: number; notices: number;
  /** duplicate-payment notes awaiting his answer (already sent by the status route) */
  dropped?: number;
  /** rows held here because the row they point at has not arrived: they apply by themselves, nothing to answer */
  waiting?: number;
  /** rows the automatic pass still cannot place on the peer: the only reconciliation state a person may need */
  reconcileUnresolved?: Array<{ tbl: string; count: number }>;
  /** the feed that makes sync instant; null when it is not running at all */
  listener?: SyncListenerHealth | null;
  listenerWhy?: 'no-config' | 'no-session' | 'no-token' | 'unpaired' | 'sdk' | null;
  /** what the silent duplicate cleanup removed on this device, if it removed anything */
  deduped?: { removed: number; at: string; groups: number } | null;
  listenerError?: string | null;
  signedIn?: boolean;
  sessionActionNeeded?: boolean;
  grantLinked?: boolean;
  needsReauth?: boolean; needsReauthAt?: string | null; needsReauthEvidence?: string | null; tokenRenewedAt?: string | null;
  /** pairing/bootstrap state and transfer progress; null on a build from before protocol 2 */
  bootstrap?: BootstrapStatus | null;
}
export interface SyncNotice { id: number; tbl: string; remoteId: number; localId: number | null; at: string; label: string }
export interface SyncReport { id: number; tbl: string; remoteId: number; peer: string | null; detail: string; at: string }
/** A payment the exchange did not count twice: shown next to the questions, one action puts it back. */
export interface SyncDropped {
  id: number; tbl: string; at: string; amount: number; label: string; note: string | null;
  /** folded = counted once (he can record it again) | suspect = both counted, it might be the same payment */
  kind?: 'folded' | 'suspect';
  /** for a suspect note: the two times */
  aAt?: string; bAt?: string;
}
export interface SyncConflictField { column: string; local: unknown; remote: unknown }
export interface SyncConflict {
  id: number; tbl: string; remoteId: number; localId: number; reason: 'changed-here' | 'missing-reference'; at: string;
  fields: SyncConflictField[];
  /** the row in his words («PC-0001», «محمد»), worked out where the row is read */
  label: string;
  /** which device the change came from, when the record carries it: the conflict row has a peer column, and the banner
   *  names the device only when this is present rather than showing a value nothing produced. */
  peer?: string | null;
}

/** The exchange with the computer (phone build only: the router lives in the Android bridge). */
/** One line of the sync diagnostic recorder (core/sync/diagnostics). Counts and gate names, never personal data. */
export interface SyncDiagLine {
  at: string; gate: string; outcome: 'ok' | 'blocked' | 'failed' | 'slow' | 'idle';
  sent?: number; received?: number; bytes?: number; ms?: number; error?: string;
  bootstrap?: string; detail?: string | null; shopId?: boolean; session?: boolean; listener?: string;
}

export const syncApi = {
  status: async () => (await request<SyncStatus>({ method: 'GET', url: '/sync' })).data,
  /** «تشخيص المزامنة»: the recorder's last lines, and its switch */
  diag: async () => (await request<{ enabled: boolean; lines: SyncDiagLine[] }>({ method: 'GET', url: '/sync/diag' })).data,
  /** Full export includes the facts snapshot even when the attempt ring buffer is empty. */
  diagReport: async () => (await request<{ text: string }>({ method: 'GET', url: '/sync/diag/report' })).data.text,
  diagFlag: async (on: boolean) => (await request<{ enabled: boolean }>({ method: 'POST', url: '/sync/diag/flag', data: { on } })).data,
  diagClear: async () => (await request<{ cleared: true; enabled: boolean }>({ method: 'POST', url: '/sync/diag/clear', data: {} })).data,  /** identical money rows, reported only — financial history is never erased, so there is no delete call */
  ledgerDuplicates: async () => (await request<LedgerDuplicateReport>({ method: 'GET', url: '/sync/duplicates/ledger' })).data,
  /** present the code shown on the computer; the phone stays read-only until the first transfer verifies */
  submitPairing: async (code: string) =>
    (await request<{ bootstrap: BootstrapStatus }>({ method: 'POST', url: '/sync/pairing/submit', data: { code }, timeout: 30_000 })).data,
  /** «استبدال بيانات الموبايل ببيانات الكومبيوتر»: confirmed erase of this phone's shop data, back to empty-phone pairing */
  replaceData: async () =>
    (await request<{ bootstrap: BootstrapStatus }>({ method: 'POST', url: '/sync/replace-data', data: { confirm: true }, timeout: 30_000 })).data,  backupState: async (done: boolean, day: string) =>
    (await request<{ ok: boolean }>({ method: 'POST', url: '/sync/backup-state', data: { done, day, at: new Date().toISOString() } })).data,
  attention: async () => (await request<SyncAttention>({ method: 'GET', url: '/sync/attention', timeout: 30_000 })).data,
  headlineMismatches: async () => (await request<SyncHeadlineMismatch[]>({ method: 'GET', url: '/sync/headline-mismatches', timeout: 30_000 })).data,
  compareResendCreate: async () => (await request<SyncCompareSession>({ method: 'POST', url: '/sync/compare-resend/session', data: {} })).data,
  /** the shop's current session: joins the one the computer opened, no id to copy */
  compareResendRead: async (sessionId: string) => (await request<SyncCompareSession>({ method: 'GET', url: '/sync/compare-resend', params: { session: sessionId } })).data,
  compareResendPublish: async (sessionId: string) => (await request<SyncCompareSession>({ method: 'POST', url: `/sync/compare-resend/${encodeURIComponent(sessionId)}/publish`, data: {} })).data,
  compareResendRows: async (rows: SyncCompareSelection[]) => (await request<{ reJournaled: number }>({ method: 'POST', url: '/sync/compare-resend/resend', data: { rows } })).data,
  run: async () => (await request<SyncRunResult>({ method: 'POST', url: '/sync/run', data: {}, timeout: 60_000 })).data,
  /** cancel completed/partial transfer work and request a fresh snapshot from the computer */
  retry: async () => (await request<SyncRunResult>({ method: 'POST', url: '/sync/run', data: { retry: true }, timeout: 60_000 })).data,
  /** the app came to the front (watch the queue, catch up) or went to the background (stop) */
  watch: async (on: boolean) => (await request<{ watching: boolean }>({ method: 'POST', url: '/sync/watch', data: { on } })).data,  review: async () => (await request<SyncReviewEntry[]>({ method: 'GET', url: '/sync/review' })).data,
  reviewResolve: async (id: number, choice: 'kept' | 'lost') => (await request<{ resolved: true }>({ method: 'POST', url: `/sync/review/${id}/resolve`, data: { choice } })).data,
  conflicts: async () => (await request<SyncConflict[]>({ method: 'GET', url: '/sync/conflicts' })).data,
  reports: async () => (await request<SyncReport[]>({ method: 'GET', url: '/sync/reports' })).data,
  reportsSeen: async () => (await request<{ seen: number }>({ method: 'POST', url: '/sync/reports/seen', data: {} })).data,
  notices: async () => (await request<SyncNotice[]>({ method: 'GET', url: '/sync/notices' })).data,
  dropped: async () => (await request<SyncDropped[]>({ method: 'GET', url: '/sync/dropped' })).data,
  duplicates: async () => (await request<SyncDuplicate[]>({ method: 'GET', url: '/sync/duplicates' })).data,
  /** «ادمجهم»: the two copies become one, and the answer says exactly what moved and what was reversed. */
  mergeDuplicate: async (id: number) =>
    (await request<MergeDuplicateResult>({ method: 'POST', url: `/repairs/duplicates/${id}/merge` })).data,
  /** «سيبهم»: the pair is answered and never raised again; nothing is changed. */
  leaveDuplicate: async (id: number) =>
    (await request<{ left: true }>({ method: 'POST', url: `/repairs/duplicates/${id}/leave` })).data,
  dismissSuspect: async (id: number) =>
    (await request<{ dismissed: true }>({ method: 'POST', url: '/sync/dropped/dismiss', data: { id } })).data,
  restoreDropped: async (id: number) =>
    (await request<{ createdId: number }>({ method: 'POST', url: '/sync/dropped/restore', data: { id } })).data,
  resolveNotice: async (id: number, choice: 'deleted-here' | 'kept') =>
    (await request<{ resolved: true }>({ method: 'POST', url: '/sync/notices/resolve', data: { id, choice } })).data,
  resolve: async (id: number, choice: 'local' | 'remote' | 'dropped') =>
    (await request<{ resolved: true }>({ method: 'POST', url: '/sync/conflicts/resolve', data: { id, choice } })).data,
};
