/** True inside the Capacitor Android shell (runtime detection; safe on desktop). */
export const isAndroidApp = (): boolean =>
  typeof window !== 'undefined' &&
  !!(window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
