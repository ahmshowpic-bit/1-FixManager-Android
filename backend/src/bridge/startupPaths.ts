/** Reads the shell needs before it can paint anything: lock state, licence, sync status.
 *  These touch only local settings/sync bookkeeping — never the half-applied shop tables —
 *  so they bypass both the bootstrap apply gate and the serialized request chain.
 *  Live v86: after an update mid-transfer the lock-status read queued behind the gate
 *  and the app dead-ended on the lock-check screen with a retry that never answered. */
export function isStartupPath(method: string, path: string): boolean {
  const p = path.split('?')[0]!;
  if (method === 'GET' && (p === '/sync' || p === '/settings' || p.startsWith('/license'))) return true;
  if (method === 'POST' && /^\/settings\/(pin\/verify|auth\/(login|logout))$/.test(p)) return true;
  return false;
}
