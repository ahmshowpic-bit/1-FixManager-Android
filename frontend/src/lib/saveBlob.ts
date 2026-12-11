/** Desktop anchor downloads have no cancel path; the Android variant (.android.ts) detects sheet dismissal. */
export const isShareCancel = (_e: unknown): boolean => false;

/** Desktop/browser: hand a Blob to the browser's save dialog. */
export async function saveBlob(blob: Blob, filename: string): Promise<boolean> {
  const href = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href, download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 2000);return true;
}
