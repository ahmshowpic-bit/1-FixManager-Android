/**
 * The way back, decided without a panel.
 *
 * He asked for no backup screen: the app takes its own daily copy and the previous one is replaced, with nothing to watch or
 * configure. What must not disappear with the panel is the last way back when the database is missing, corrupt or refuses to
 * open — so the app decides by itself, at the only moment it matters, and shows one screen with one action.
 *
 * Order: the pre-update safety copy first (it is on the device and needs no code), then the newest backup file (which needs
 * the four-digit code he set when it was written), and only then an honest "there is nothing to go back to".
 */
export interface RecoveryCandidate {
  /** newest pre-update copy on the device, absolute path, when there is one */
  safetyCopyPath: string | null;
  /** backup files the app wrote */
  backups: { name: string; at: string }[];
}

export type RecoveryPlan =
  | { kind: 'safety'; path: string }
  | { kind: 'backup'; name: string; needsCode: true }
  | { kind: 'none' };

export function planRecovery(c: RecoveryCandidate): RecoveryPlan {
  if (c.safetyCopyPath) return { kind: 'safety', path: c.safetyCopyPath };
  const newest = [...c.backups].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))[0];
  if (newest) return { kind: 'backup', name: newest.name, needsCode: true };
  return { kind: 'none' };
}

/** The four-digit code the backups are protected with: the only thing the recovery screen ever asks for. */
export const codeLooksRight = (code: string): boolean => /^\d{4}$/.test(code.trim());
