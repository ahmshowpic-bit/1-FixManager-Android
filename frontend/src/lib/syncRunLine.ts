/**
 * What the last exchange did, in the same words the Windows app uses: what left for the computer, what arrived from it, and
 * when. It is a separate function so the sentence can be checked without a screen.
 *
 * A failure still wins and says why — silence was what cost him an afternoon when nothing arrived and the card said nothing.
 */
import { customerError } from './customerMessage';

export interface LastRunNumbers { sent: number; received: number; failed?: number }
export const syncRunLine = (s: { last: LastRunNumbers | null; at: string | null; error: string | null; errorAt?: string | null }, when: (iso: string) => string): { tone: 'muted' | 'warning'; text: string } | null => {
  if (s.error && !(s.at && s.errorAt && s.at > s.errorAt)) return { tone: 'warning', text: `لم تكتمل آخر محاولة مزامنة: ${customerError(s.error, 'حدث خطأ غير متوقع.')}` };
  if (!s.at) return null; // no successful actual exchange yet: peer-activity line tells the truth
  return { tone: 'muted', text: `آخر مزامنة: ${when(s.at)}.` };
};
