/** Android backup PIN policy (4 digits): create, verify and restore all use it. */
export function backupPinDigits(value: string): string {
  return value.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 0x6f0)).replace(/[^0-9]/g, '').slice(0, 4);
}
export const isBackupPin = (value: string): boolean => /^[0-9]{4}$/.test(value);
