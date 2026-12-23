/**
 * base64 in slices, handing the thread back between them.
 *
 * The phone's backup reads and writes its whole database image through the Capacitor Filesystem plugin, which
 * speaks base64. On a 77.6 MB shop database one `btoa`/`atob` pass is seconds of unbroken work on the WebView's
 * ONLY JS thread: nothing repaints, so a copy in progress looks like a dead button (his «زر النسخ حاسه معلق» on
 * 1.0.124). These helpers do the same conversion in 3-byte-aligned slices with a turn of the event loop between
 * them, so the card can draw and the button can move while the copy is built.
 *
 * Pure (btoa/atob/setTimeout only): tests-android/backup-progress-proof.ts measures it without a phone.
 */
import { yieldToMacrotask } from './backupYield';

export type ByteProgress = (done: number, total: number) => void;

/** Raw bytes per slice. A multiple of 3, so each slice's base64 has no '=' padding in the middle of the stream. */
export const B64_SLICE = 3 * 1024 * 1024;
/** base64 characters per slice. A multiple of 4, so every slice decodes on its own. */
export const B64_CHARS = 4 * 1024 * 1024;

/** The byte ranges a file is written in: every byte once, in order, no gaps and no overlaps. */
export function* sliceRanges(total: number, size: number = B64_SLICE): Generator<[number, number]> {
  for (let at = 0; at < total; at += size) yield [at, Math.min(at + size, total)];
}

export async function b64Async(bytes: Uint8Array, onProgress?: ByteProgress): Promise<string> {
  const parts: string[] = [];
  const total = bytes.length;
  for (let at = 0; at < total; at += B64_SLICE) {
    const end = Math.min(at + B64_SLICE, total);
    let s = '';
    for (let i = at; i < end; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + 0x8000, end)) as unknown as number[]);
    }
    parts.push(btoa(s));
    onProgress?.(end, total);
    if (end < total) await yieldToMacrotask();
  }
  return parts.join('');
}

export async function unb64Async(text: string, onProgress?: ByteProgress): Promise<Uint8Array> {
  const pieces: Uint8Array[] = []; let size = 0;
  for (let at = 0; at < text.length; at += B64_CHARS) {
    const end = Math.min(at + B64_CHARS, text.length);
    const bin = atob(text.slice(at, end));
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    pieces.push(u); size += u.length;
    onProgress?.(end, text.length);
    if (end < text.length) await yieldToMacrotask();
  }
  const out = new Uint8Array(size); let o = 0;
  for (const piece of pieces) { out.set(piece, o); o += piece.length; }
  return out;
}
