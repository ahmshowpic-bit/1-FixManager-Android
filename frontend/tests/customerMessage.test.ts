import { describe, expect, it, vi } from 'vitest';
import { customerError, isCustomerText } from '../src/lib/customerMessage';

describe('customerError', () => {
  it('passes the app’s own formal Arabic through unchanged', () => {
    expect(customerError(new Error('اسم العميل مطلوب.'))).toBe('اسم العميل مطلوب.');
    expect(customerError(new Error('تعذّر حفظ النسخة في Google Drive.'))).toBe('تعذّر حفظ النسخة في Google Drive.');
  });

  it('never shows library or machine language', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const raw of ['fetch_failed', 'Failed to fetch', 'listener generation 4 chunk 12', 'HTTP 500', 'INTERNAL_ERROR', 'Cannot read properties of undefined']) {
      const shown = customerError(new Error(raw), 'تعذّر إتمام العملية. حاول مرة أخرى.');
      expect(shown).not.toContain(raw);
      expect(/[\u0600-\u06FF]/.test(shown)).toBe(true);
    }
  });

  it('gives an actionable sentence for a lost connection', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(customerError(new Error('Failed to fetch'))).toContain('الاتصال بالإنترنت');
    expect(customerError(Object.assign(new Error('x'), { code: 'auth/user-token-expired' }))).toContain('أعد ربط حساب Google');
    expect(customerError(new Error('cancelled'))).toBe('تم إلغاء العملية.');
  });

  it('uses the caller fallback for anything unrecognised', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(customerError(new Error('boom'), 'تعذّر الحفظ.')).toBe('تعذّر الحفظ.');
    expect(customerError(null, 'تعذّر الحفظ.')).toBe('تعذّر الحفظ.');
  });
});

describe('isCustomerText', () => {
  it('accepts formal Arabic and rejects technical lines', () => {
    expect(isCustomerText('اكتملت المزامنة.')).toBe(true);
    expect(isCustomerText('listener error: fetch_failed')).toBe(false);
    expect(isCustomerText(null)).toBe(false);
  });
});
