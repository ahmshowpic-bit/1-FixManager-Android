/**
 * A turn of the event loop that a HIDDEN WebView still honours.
 *
 * The backup work yields between slices so the card can paint (shared/backupBase64.ts, backupFormat.async.ts). That
 * yield was `setTimeout(0)`, which is a timer: Chromium throttles timers in a page the user cannot see — after a few
 * minutes hidden, to about once a minute — so a copy that carried on in the background would crawl instead of
 * finishing. Message events are not timers and are not throttled, which is what the background copy needs.
 *
 * The counters are the proof's eyes (tests-android/backup-progress-proof.ts): a pack must show timer === 0.
 */
export const yieldStats = { macrotask: 0, timer: 0 };

let channel: MessageChannel | null = null;
const waiting: Array<() => void> = [];

function ensureChannel(): MessageChannel | null {
  if (channel) return channel;
  const Ctor = (globalThis as unknown as { MessageChannel?: new () => MessageChannel }).MessageChannel;
  if (!Ctor) return null;
  channel = new Ctor();
  channel.port1.onmessage = () => { const next = waiting.shift(); if (next) next(); };
  // Node keeps a process alive for an open port; a browser has nothing to keep. Both are safe here.
  const p1 = channel.port1 as unknown as { unref?: () => void };
  const p2 = channel.port2 as unknown as { unref?: () => void };
  p1.unref?.(); p2.unref?.();
  return channel;
}

/** Resolves on the next macrotask, without a timer wherever the runtime has MessageChannel. */
export function yieldToMacrotask(): Promise<void> {
  const c = ensureChannel();
  if (!c) { yieldStats.timer++; return new Promise<void>((resolve) => { setTimeout(resolve, 0); }); }
  yieldStats.macrotask++;
  return new Promise<void>((resolve) => { waiting.push(resolve); c.port2.postMessage(0); });
}
