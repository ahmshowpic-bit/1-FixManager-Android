import type { LoginResult } from '@shared/types/staff';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { onSessionLost } from '@/api/client';
import { settingsApi } from '@/api/settings';
import { MANAGER_ACTOR, type Actor, type Role } from '@/modules/auth/role';
import { useIdleLock } from '@/modules/auth/useIdleLock';
import { PERSONAL_ANDROID } from '@/lib/personalEdition';

/**
 * Who is using the app right now, and how the session ends.
 * role null = locked. 'manager' enters with the PIN, 'technician' enters without it (restricted). While the lock is
 * off everyone is a manager, so turning it on in Settings does not lock you out mid-work.
 * `summaryOpen` is the short «today» summary shown before the lock.
 */
export function useSession(pinEnabled: boolean, autoLockMinutes: number) {
  const qc = useQueryClient();
  const [actor, setActor] = useState<Actor | null>(null);
  const [alert, setAlert] = useState<LoginResult['alert']>(null);   // wrong-PIN attempts since the manager's last login, shown once
  const [summaryOpen, setSummaryOpen] = useState(false);
  const role: Role | null = actor?.role ?? null;

  useEffect(() => { if (!pinEnabled) setActor((a) => a ?? MANAGER_ACTOR); }, [pinEnabled]);

  /** Ends the session on the server, forgets what the last person saw, and shows the lock screen. */
  const doLock = useCallback(async () => {
    if (!pinEnabled) return;
    setSummaryOpen(false);
    try { await settingsApi.logout(); } catch { /* locking must work even if the local service is unreachable */ }
    setActor(null); setAlert(null);
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'settings' });
  }, [qc, pinEnabled]);
  const requestLock = useCallback(() => setSummaryOpen(true), []);   // a short «today» summary first, then the lock
  // program restarted / PIN changed / technician switched off
  useEffect(() => onSessionLost(() => { setActor(null); setAlert(null); void qc.invalidateQueries({ queryKey: ['settings'] }); }), [qc]);
  useIdleLock(autoLockMinutes, !PERSONAL_ANDROID && pinEnabled && actor !== null, () => { void doLock(); });

  const unlock = useCallback((a: Actor, al: LoginResult['alert']) => { setActor(a); setAlert(al); }, []);

  return { actor, alert, setAlert, summaryOpen, setSummaryOpen, role, doLock, requestLock, unlock };
}
