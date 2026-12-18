/**
 * Safe startup diagnostic the owner can copy and send: a short code plus a
 * sanitised technical summary. Never secrets or customer data — quoted text,
 * Arabic runs, e-mails, URLs and long tokens/numbers are stripped, and the
 * message is truncated. The hash lets support match the exact failure.
 */
export interface StartupDiagnostic { code: string; summary: string; copyText: string }

const sanitise = (raw: string): string => raw
  .replace(/https?:\/\/\S+/gi, '<url>')
  .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>')
  .replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '<text>')
  .replace(/[\u0600-\u06FF]+(?:\s+[\u0600-\u06FF]+)*/g, '<text>')
  .replace(/[A-Za-z0-9+/=_-]{24,}/g, '<token>')
  .replace(/\d{6,}/g, '<number>')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, 140);

const hash = (s: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36).toUpperCase().padStart(6, '0').slice(-6);
};

export function startupDiagnostic(error: unknown): StartupDiagnostic {
  const name = error instanceof Error ? error.name : 'Error';
  const message = sanitise(error instanceof Error ? error.message : String(error ?? 'unknown'));
  const rawFrame = error instanceof Error && error.stack
    ? (error.stack.split('\n').find((l) => l.includes('at ')) ?? '')
    : '';
  const frameMatch = /([\w.-]+\.(?:tsx?|jsx?)):(\d+):(\d+)/.exec(rawFrame);
  const frame = frameMatch ? `${frameMatch[1]}:${frameMatch[2]}` : '';
  const summary = [name, message, frame].filter(Boolean).join(' — ');
  const code = `FM-${hash(summary)}`;
  return { code, summary, copyText: `${code}\n${summary}` };
}
