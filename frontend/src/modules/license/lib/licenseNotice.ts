import type { LicenseStatus } from '@shared/types/license';

export const EXPIRY_WARNING_DAYS = 7;

/** Final week before expiry: a renewal warning, shown at the top of the page like the other license notices. */
export function licenseExpiringSoon(s: LicenseStatus | undefined): boolean {
  return !!s && s.state === 'active' && s.plan !== 'lifetime' && s.daysLeft !== null && s.daysLeft <= EXPIRY_WARNING_DAYS;
}
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const arNum = (n: number) => String(n).replace(/\d/g, (d) => AR_DIGITS.charAt(Number(d)));
/** The license stops at the device's local midnight that starts the expiry date, so with daysLeft = N the remaining time is
 *  more than N-1 full days and at most N days. The chip counts only the full days (N-1), so it never overstates;
 *  on the last day (N = 1) it says the license ends tonight. */
export function expiryChipText(daysLeft: number): string {
  const full = daysLeft - 1;
  if (full <= 0) return 'ينتهي اشتراكك الليلة. جدّد الآن.';
  if (full === 1) return 'تبقّى يوم واحد على انتهاء اشتراكك. جدّد الآن.';
  if (full === 2) return 'تبقّى يومان على انتهاء اشتراكك. جدّد الآن.';
  return `تبقّى ${arNum(full)} أيام على انتهاء اشتراكك. جدّد الآن.`;
}
export interface LicenseNotice { level: 'danger' | 'warning'; text: string }

/** The banner shown at the top of every page; null = nothing to say. */
export function licenseNotice(s: LicenseStatus | undefined): LicenseNotice | null {
  if (!s) return null;
  if (s.state === 'expired') return { level: 'danger', text: 'انتهى ترخيص التطبيق، وهو الآن في وضع العرض فقط. أدخل كود التجديد من الإعدادات.' };
  if (s.state === 'clock') return { level: 'danger', text: 'تاريخ الجهاز غير صحيح. صحّح التاريخ والوقت في إعدادات الجهاز. التطبيق الآن في وضع العرض فقط.' };
  // The final week used to ride in the app's top banner, which is gone; the renewal reminder now heads the page instead.
  if (licenseExpiringSoon(s) && s.daysLeft !== null) return { level: 'warning', text: expiryChipText(s.daysLeft) };
  return null;
}

export const stateLabel: Record<LicenseStatus['state'], { text: string; tone: 'ok' | 'warn' | 'bad' }> = {
  active: { text: 'سارٍ', tone: 'ok' },
  expired: { text: 'منتهٍ', tone: 'bad' },
  clock: { text: 'تاريخ الجهاز غير صحيح', tone: 'bad' },
  none: { text: 'غير مفعّل', tone: 'bad' },
  invalid: { text: 'كود غير صالح', tone: 'bad' },
  mismatch: { text: 'مخصص لجهاز آخر', tone: 'bad' },
};
