/**
 * One phone backup, told as the five stages it really runs, so the card can show ONE moving number from the
 * press to the finished file instead of a disabled button that looks stuck.
 *
 * Why it exists: on 1.0.124 a 77.6 MB shop database is exported, gzipped, sealed and then verified — tens of
 * seconds on a phone — while the settings card showed nothing at all. He pressed «إنشاء نسخة» and read the
 * silence as a hang («زر النسخ حاسه معلق»). The copy was fine; the feedback was missing.
 *
 * The shares below are the measured cost of each stage on a database of his size
 * (tests-android/backup-progress-proof.ts prints the numbers they come from). They only decide how fast the bar
 * moves; a wrong share makes the bar optimistic or pessimistic, never wrong about finishing.
 *
 * Pure: no DOM, no React, no Capacitor — so the weights and the label rule are provable without a phone.
 */
export type BackupPhase = 'export' | 'pack' | 'seal' | 'save' | 'verify';

export interface BackupPhaseShare { phase: BackupPhase; weight: number }

/** Order = the order the stages run. Weights sum to 1. */
export const BACKUP_PHASES: readonly BackupPhaseShare[] = [
  { phase: 'export', weight: 0.30 },   // SQL copy of every shop table + reading the image out of the app's cache
  { phase: 'pack', weight: 0.38 },     // gzip of the plaintext image (the slowest single stage)
  { phase: 'seal', weight: 0.04 },     // AES-256-GCM over the compressed bytes
  { phase: 'save', weight: 0.06 },     // writing the .msbak into app storage
  { phase: 'verify', weight: 0.22 },   // re-open the stored file, inflate it, ATTACH + integrity checks
];

/** What the card says while each stage runs. A stage name alone never tells him the copy is alive. */
export const BACKUP_PHASE_LABEL: Record<BackupPhase, string> = {
  export: 'جارٍ تجهيز بيانات النسخة…',
  pack: 'جارٍ ضغط النسخة…',
  seal: 'جارٍ تشفير النسخة…',
  save: 'جارٍ حفظ ملف النسخة…',
  verify: 'جارٍ التحقق من النسخة…',
};

const clamp01 = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

export function isBackupPhase(value: unknown): value is BackupPhase {
  return typeof value === 'string' && BACKUP_PHASES.some((p) => p.phase === value);
}

/** Where a stage begins, as a fraction of the whole (0..1). */
export function phaseStart(phase: BackupPhase): number {
  let at = 0;
  for (const p of BACKUP_PHASES) { if (p.phase === phase) return at; at += p.weight; }
  return 0;
}

/**
 * The overall fraction for a fraction inside one stage. Monotonic across a stage change: the end of one stage and
 * the start of the next land on the same number, so the bar never jumps backwards when a stage reports late.
 */
export function overallFraction(phase: BackupPhase, fraction: number): number {
  return clamp01(phaseStart(phase) + clamp01(fraction) * (BACKUP_PHASES.find((p) => p.phase === phase)?.weight ?? 0));
}

/** 0..100 for display. Only a finished 'verify' stage reaches 100. */
export function overallPercent(phase: BackupPhase, fraction: number): number {
  const pct = Math.round(overallFraction(phase, fraction) * 100);
  return phase === 'verify' && clamp01(fraction) >= 1 ? 100 : Math.min(pct, 99);
}

export function phaseLabel(phase: BackupPhase): string {
  return BACKUP_PHASE_LABEL[phase];
}
