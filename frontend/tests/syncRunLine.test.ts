import { describe, expect, it } from 'vitest';
import { syncRunLine } from '../src/lib/syncRunLine';

// «أعرف إزاي إنه رفع»: the phone's card had no answer — only a line when something failed. Same wording family as Windows.
const when = (iso: string) => `T(${iso})`;

describe('the last exchange, on the phone', () => {
  it('shows only the last sync time', () => {
    const line = syncRunLine({ last: { sent: 4, received: 7 }, at: '2026-12-17T12:40:00.000Z', error: null }, when);
    expect(line).toEqual({ tone: 'muted', text: 'آخر مزامنة: T(2026-12-17T12:40:00.000Z).' });
  });

  it('keeps the same concise line when nothing moved', () => {
    const line = syncRunLine({ last: { sent: 0, received: 0 }, at: '2026-12-17T12:40:00.000Z', error: null }, when);
    expect(line?.text).toContain('آخر مزامنة:');
    expect(line?.text).not.toContain('أُرسل');
  });

  it('a failure wins and says why', () => {
    const line = syncRunLine({ last: { sent: 4, received: 7 }, at: '2026-12-17T12:40:00.000Z', error: 'الجهاز غير مرتبط بحساب Google.' }, when);
    expect(line).toEqual({ tone: 'warning', text: 'لم تكتمل آخر محاولة مزامنة: الجهاز غير مرتبط بحساب Google.' });
  });

  it('later successful exchange beats stale launch error', () => {
    expect(syncRunLine({ last: null, at: '2026-12-19T19:20:00.000Z', error: 'x', errorAt: '2026-12-19T19:10:00.000Z' }, when)?.tone).toBe('muted');
  });
  it('offline attempt never advances last sync: no actual exchange, no line', () => {
    expect(syncRunLine({ last: { sent: 0, received: 0 }, at: null, error: null }, when)).toBeNull();
  });

  it('says nothing before the first exchange', () => {
    expect(syncRunLine({ last: null, at: null, error: null }, when)).toBeNull();
  });
});
