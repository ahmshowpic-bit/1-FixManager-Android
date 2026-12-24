/**
 * Which .msbak container the Android app WRITES. v3 since 22 Dec 2026, the release that shipped the PC's v3
 * reader (728eeab); before that the app wrote v2, which is the only format the older builds in the field can
 * restore.
 *
 * v3 = gzip the plaintext image, then AES-256-GCM it (about 27% of the v2 size on real shop data). A v1/v2
 * reader cannot open a v3 file, so this switch is the one lever that takes a release back to v2, and it moves
 * only together with the PC side: flipping it while the PC build still reads only v1/v2 breaks cross-restore
 * for every customer.
 *
 * Reading v3 is always allowed (openBackupV3); only writing is gated here.
 */
export const ANDROID_BACKUP_WRITER: 'v2' | 'v3' = 'v3';

/** v3 also needs gzip in this runtime (Android WebView has it; the check keeps an old WebView on v2). */
export function canWriteV3(): boolean {
  if (ANDROID_BACKUP_WRITER !== 'v3') return false;
  const g = globalThis as unknown as { CompressionStream?: unknown; DecompressionStream?: unknown };
  return typeof g.CompressionStream === 'function' && typeof g.DecompressionStream === 'function' && !!globalThis.crypto?.subtle;
}
