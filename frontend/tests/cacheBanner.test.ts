import { describe, expect, it } from 'vitest';
import { visibleBanner } from '../src/components/CacheFreshness';

// His screenshot: a yellow «جارٍ تحديث البيانات…» strip on the home screen, and «شيل البانر الاصفر».
describe('the yellow banner', () => {
  it('says nothing while the data is simply being refreshed', () => {
    expect(visibleBanner('refresh')).toBeNull();
    expect(visibleBanner('')).toBeNull();
  });
  it('still speaks up when a read actually failed, and offers the retry', () => {
    const b = visibleBanner('error');
    expect(b?.retry).toBe(true);
    expect(b?.message).toContain('تعذّر تحديث');
    expect(b?.message).not.toContain('جارٍ تحديث');
  });
});
