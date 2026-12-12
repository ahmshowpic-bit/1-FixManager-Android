import { isAndroidApp } from './isAndroid';

/** Android build is a personal phone edition. Desktop keeps its existing staff features. */
export const PERSONAL_ANDROID = import.meta.env.VITE_ANDROID_PERSONAL === 'true';

/** The app is running as the phone app: the personal Android build, or the same bundle inside the Android shell.
 *  Every screen that behaves differently on the phone asks this one question. */
export const isPhoneBuild = (): boolean => PERSONAL_ANDROID || isAndroidApp();
