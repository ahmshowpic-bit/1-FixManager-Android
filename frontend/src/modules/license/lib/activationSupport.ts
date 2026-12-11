import { AppLauncher } from '@capacitor/app-launcher';
import { isAndroidApp } from '@/lib/isAndroid';

// Canonical support link generated for the owner's explicitly supplied recipient.
// Only the device code is prefilled. WhatsApp still requires the customer's Send tap.
const SUPPORT_TEMPLATE = 'https://wa.me/201014013034?text=DEVICE_CODE';
export function activationSupportUrl(deviceId: string): string | null {
  if (!/^[0-9A-F]{4}(?:-[0-9A-F]{4}){4}$/.test(deviceId)) return null;
  return SUPPORT_TEMPLATE.replace('DEVICE_CODE', encodeURIComponent(deviceId));
}
export async function openActivationSupport(deviceId: string): Promise<void> {
  const url = activationSupportUrl(deviceId);
  if (!url) throw new Error('INVALID_DEVICE_CODE');
  if (isAndroidApp()) await AppLauncher.openUrl({ url });
  else window.open(url, '_blank', 'noopener,noreferrer');
}
