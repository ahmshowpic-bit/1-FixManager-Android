/**
 * Android: hand an HTML document (report/shortages list) to the system share sheet as a file.
 * The owner picks where it goes: WhatsApp (as a document), Gmail, Drive, or Chrome (which prints
 * to PDF). Returns once the sheet closes; the cache copy is removed.
 */
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

const b64 = (b: Uint8Array): string => { let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!); return btoa(s); };

/** True when the share-sheet promise rejected because the user cancelled (not a failure). */
export const isShareCancel = (e: unknown): boolean =>
  e instanceof Error && /cancel/i.test(e.message);

export async function shareHtmlFile(html: string, filename: string): Promise<void> {
  const path = `report-${Date.now()}-${filename.replace(/[^\w.؀-ۿ-]/g, '_')}`;
  await Filesystem.writeFile({ path, directory: Directory.Cache, data: b64(new TextEncoder().encode(html)) });
  try {
    const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
    await Share.share({ title: filename, url: uri });
  } finally {
    await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => undefined);
  }
}
