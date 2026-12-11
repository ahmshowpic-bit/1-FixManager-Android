import { AppLauncher } from '@capacitor/app-launcher';
import { isAndroidApp } from './isAndroid';

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/** A stored phone → the digits to dial ("+" kept at the start), or null when it cannot be a phone number. Nothing is saved or changed. */
export function dialNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const ascii = phone.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
  const plus = ascii.trim().startsWith('+');
  const d = ascii.replace(/\D/g, '');
  if (d.length < 7 || d.length > 15) return null;
  return plus ? `+${d}` : d;
}

/** Call buttons exist only inside the phone app. */
export const canDial = (phone: string | null | undefined): boolean => isAndroidApp() && dialNumber(phone) !== null;

/** Opens the phone's dialer with the number typed in. It never starts the call and never saves a contact. */
export async function openDialer(phone: string | null | undefined): Promise<void> {
  const n = dialNumber(phone);
  if (!n) throw new Error('رقم هاتف غير صالح');
  const r = await AppLauncher.openUrl({ url: `tel:${n}` });
  if (!r.completed) throw new Error('لا يوجد تطبيق اتصال على هذا الجهاز');
}
