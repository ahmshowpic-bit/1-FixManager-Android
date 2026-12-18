import { describe, expect, it } from 'vitest';
import { syncRunLine } from '../src/lib/syncRunLine';

// «أعرف إزاي إنه رفع»: the phone's card had no answer — only a line when something failed. Same wording family as Windows.
const when = (iso: string) => `T(${iso})`;

describe('the last exchange, on the phone', () => {
  it('says what left and what arrived, with the time', () => {
    const line = syncRunLine({ last: { sent: 4, received: 7 }, at: '2026-12-17T12:40:00.000Z', error: null }, when);
    expect(line).toEqual({ tone: 'muted', text: 'آخر مزامنة: أُرسل 4 إلى الكمبيوتر، ووصل 7 من الكمبيوتر — T(2026-12-17T12:40:00.000Z).' });
  });

  it('says zero plainly instead of hiding it', () => {
    const line = syncRunLine({ last: { sent: 0, received: 0 }, at: '2026-12-17T12:40:00.000Z', error: null }, when);
    expect(line?.text).toContain('أُرسل 0 إلى الكمبيوتر');
    expect(line?.text).toContain('وصل 0 من الكمبيوتر');
  });

  it('a failure wins and says why', () => {
    const line = syncRunLine({ last: { sent: 4, received: 7 }, at: '2026-12-17T12:40:00.000Z', error: 'الجهاز غير مرتبط بحساب Google.' }, when);
    expect(line).toEqual({ tone: 'warning', text: 'لم تكتمل آخر مزامنة: الجهاز غير مرتبط بحساب Google.' });
  });

  it('says nothing before the first exchange', () => {
    expect(syncRunLine({ last: null, at: null, error: null }, when)).toBeNull();
  });
});
