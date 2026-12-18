/**
 * What the last exchange did, in the same words the Windows app uses: what left for the computer, what arrived from it, and
 * when. It is a separate function so the sentence can be checked without a screen.
 *
 * A failure still wins and says why — silence was what cost him an afternoon when nothing arrived and the card said nothing.
 */
import { customerError } from './customerMessage';

export interface LastRunNumbers { sent: number; received: number; failed?: number }
export const syncRunLine = (s: { last: LastRunNumbers | null; at: string | null; error: string | null }, when: (iso: string) => string): { tone: 'muted' | 'warning'; text: string } | null => {
  if (s.error) return { tone: 'warning', text: `لم تكتمل آخر مزامنة: ${customerError(s.error, 'حدث خطأ غير متوقع. ستتم المحاولة تلقائيًا مرة أخرى.')}` };
  if (!s.last) return null;
  const time = s.at ? when(s.at) : '';
  return { tone: 'muted', text: `آخر مزامنة: أُرسل ${s.last.sent} إلى الكمبيوتر، ووصل ${s.last.received} من الكمبيوتر${time ? ` — ${time}` : ''}.` };
};
