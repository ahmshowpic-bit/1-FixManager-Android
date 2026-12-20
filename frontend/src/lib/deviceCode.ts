/**
 * The number written on the sticker is the device code without the zeros: «25» means MB-0025 on the phone and
 * PC-0025 on the computer. Repairs recorded before the platform prefixes keep their DV- code, and typing «25» still
 * finds them: the rules themselves live in shared/deviceCode.ts so both apps resolve the same text the same way.
 */
import { isAndroidApp } from './isAndroid';
import {
  deviceCodeNumber, formatDeviceCode as formatWithPrefix, PREFIX_ANDROID, PREFIX_DESKTOP, type DeviceCodePrefix,
} from '../../../shared/deviceCode';

export { latinDigits, deviceCodeCandidates } from '../../../shared/deviceCode';

/** The prefix this build stamps on new repairs. */
export const localDeviceCodePrefix = (): DeviceCodePrefix => (isAndroidApp() ? PREFIX_ANDROID : PREFIX_DESKTOP);

export const formatDeviceCode = (n: number): string => formatWithPrefix(n, localDeviceCodePrefix());

/** "25", "mb25", "PC-25", "DV-0025", "٢٥" → { number: 25, code: "MB-0025" }. Anything else (empty, letters, 0) → null. */
export function parseDeviceNumber(raw: string): { number: number; code: string } | null {
  const number = deviceCodeNumber(raw);
  return number === null ? null : { number, code: formatDeviceCode(number) };
}
