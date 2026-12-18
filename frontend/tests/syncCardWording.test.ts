import { describe, expect, it } from 'vitest';
import { columnLabel, shownValue } from '../src/modules/settings/components/SyncCard';

// What the questions card is allowed to put in front of him: an Arabic label and a value he can read. Never a column
// name and never a stored timestamp — the live screenshot showed `deleted_at` and a raw ISO string on the phone.
describe('the wording on the sync card', () => {
  it('labels a column in his words, and an unknown one never shows its own name', () => {
    expect(columnLabel('notes')).toBe('ملاحظات');
    expect(columnLabel('amount')).toBe('المبلغ');
    expect(columnLabel('some_internal_column')).toBe('قيمة');
    expect(columnLabel('deleted_at')).not.toBe('deleted_at');
  });

  it('shows a delete as a word, not a timestamp', () => {
    expect(shownValue('deleted_at', '2026-12-15T19:17:00.210Z')).toBe('محذوف');
    expect(shownValue('deleted_at', null)).toBe('موجود');
  });

  it('formats a stored timestamp instead of printing it', () => {
    const shown = shownValue('received_at', '2026-12-15T19:17:00.210Z');
    expect(shown).not.toContain('T19:17');
    expect(shown).not.toContain('2026-12-15T');
  });

  it('says «فارغ» for nothing, and Arabic for a boolean', () => {
    expect(shownValue('notes', null)).toBe('فارغ');
    expect(shownValue('notes', '')).toBe('فارغ');
    expect(shownValue('is_quick', true)).toBe('نعم');
    expect(shownValue('is_quick', false)).toBe('لا');
  });

  it('keeps money as money and a status as its name', () => {
    expect(shownValue('amount', 20000)).toMatch(/200/);
    expect(shownValue('status', 'in_repair')).not.toBe('in_repair');
  });
});
