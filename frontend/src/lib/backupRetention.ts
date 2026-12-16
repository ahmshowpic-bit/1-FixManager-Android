/**
 * Which Drive backups to delete: this app keeps exactly one phone backup ('android') on Drive — the one just uploaded,
 * because his instruction is a daily copy that replaces the previous one. PC files are never considered. Nothing is
 * deleted unless the file just uploaded (keepId) is present in the list: it is the verified one (the upload checked its
 * size), so an interrupted upload can never cost the copy that is already there. Pure, so it is testable.
 */
export interface RetentionFile { id: string; createdTime: string; platform?: string }
export const KEEP_PER_PLATFORM = 1;

/**
 * Which of the app's OWN copies (the .msbak files in its backups folder) to delete once a new one is written: everything
 * older, so one copy stays — his rule. A copy written in the last couple of minutes is never deleted: it may be the file
 * he is saving through the system picker at this moment, and deleting it would break that save.
 */
export interface LocalCopy { name: string; createdAt: string }
export const LOCAL_COPY_GRACE_MS = 120_000;
export function selectLocalCopiesToDelete(copies: LocalCopy[], keepName: string, now: number): string[] {
  if (!copies.some((c) => c.name === keepName)) return [];          // nothing to replace unless the new copy is really there
  return copies.filter((c) => {
    if (c.name === keepName) return false;
    const t = Date.parse(c.createdAt);
    return !(Number.isFinite(t) && now - t < LOCAL_COPY_GRACE_MS);
  }).map((c) => c.name);
}

export function selectToDelete(files: RetentionFile[], _now: number, keepId?: string): string[] {
  if (!keepId) return [];
  const mine = files.filter((f) => (f.platform ?? 'android') === 'android' && Number.isFinite(Date.parse(f.createdTime)))
    .sort((a, b) => Date.parse(b.createdTime) - Date.parse(a.createdTime));
  if (!mine.some((f) => f.id === keepId)) return [];
  const keep = new Set<string>([keepId]);
  for (const f of mine) { if (keep.size >= KEEP_PER_PLATFORM) break; keep.add(f.id); }
  return mine.filter((f) => !keep.has(f.id)).map((f) => f.id);
}
