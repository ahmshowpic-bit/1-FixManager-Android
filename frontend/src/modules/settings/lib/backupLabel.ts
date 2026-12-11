/** Which app made a backup, in the words the shop owner uses. Older files: v2 = phone, v1 = computer. */
export type BackupPlatform = 'android' | 'pc' | string | undefined;
export const platformLabel = (p: BackupPlatform): string | null => (p === 'android' ? 'نسخة موبايل' : p === 'pc' ? 'نسخة كمبيوتر' : null);
