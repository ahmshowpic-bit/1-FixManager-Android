/**
 * Which Drive backups to delete: this app keeps only the newest KEEP_PER_PLATFORM (2) phone backups ('android') on Drive.
 * PC files are never considered. Nothing is deleted unless the file just uploaded (keepId) is present in the list: it is the
 * verified one (the upload checked its size) and always counts as one of the kept copies. Pure, so it is testable.
 */
export interface RetentionFile { id: string; createdTime: string; platform?: string }
export const KEEP_PER_PLATFORM = 2;

export function selectToDelete(files: RetentionFile[], _now: number, keepId?: string): string[] {
  if (!keepId) return [];
  const mine = files.filter((f) => (f.platform ?? 'android') === 'android' && Number.isFinite(Date.parse(f.createdTime)))
    .sort((a, b) => Date.parse(b.createdTime) - Date.parse(a.createdTime));
  if (!mine.some((f) => f.id === keepId)) return [];
  const keep = new Set<string>([keepId]);
  for (const f of mine) { if (keep.size >= KEEP_PER_PLATFORM) break; keep.add(f.id); }
  return mine.filter((f) => !keep.has(f.id)).map((f) => f.id);
}
