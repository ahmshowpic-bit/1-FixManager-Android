/**
 * Which .msbak container the Android app WRITES. v2 is the only format every build in the field can restore,
 * so it stays the default until the Windows app ships a v3 reader.
 *
 * v3 = gzip the plaintext image, then AES-256-GCM it (about 27% of the v2 size on real shop data). A v1/v2
 * reader cannot open a v3 file: flipping this switch while the PC build still writes/reads only v1/v2 breaks
 * cross-restore for every customer. Flip it in the SAME release that ships the PC reader, never before.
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
