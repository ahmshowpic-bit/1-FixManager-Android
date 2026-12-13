import { request } from './client';

export interface SyncRunResult { sent: number; acknowledged: number; received: number; updated: number; questions: number; pending: number; conflicts: number }
export interface SyncStatus { pending: number; conflicts: number }
export interface SyncConflictField { column: string; local: unknown; remote: unknown }
export interface SyncConflict {
  id: number; tbl: string; remoteId: number; localId: number; reason: 'changed-here' | 'missing-reference'; at: string;
  fields: SyncConflictField[];
  /** the row in his words («PC-0001», «محمد»), worked out where the row is read */
  label: string;
}

/** The exchange with the computer (phone build only: the router lives in the Android bridge). */
export const syncApi = {
  status: async () => (await request<SyncStatus>({ method: 'GET', url: '/sync' })).data,
  run: async () => (await request<SyncRunResult>({ method: 'POST', url: '/sync/run', data: {}, timeout: 0 })).data,
  conflicts: async () => (await request<SyncConflict[]>({ method: 'GET', url: '/sync/conflicts' })).data,
  resolve: async (id: number, choice: 'local' | 'remote' | 'dropped') =>
    (await request<{ resolved: true }>({ method: 'POST', url: '/sync/conflicts/resolve', data: { id, choice } })).data,
};
