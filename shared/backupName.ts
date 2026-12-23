/**
 * The one rule for "is this a backup the app made", shared so a Node proof can hold it.
 *
 * The copy is written as <name>.part and renamed only after it has been read back and verified, so a copy killed
 * mid-write never looks whole. That only works if the list cannot see a .part - hence this being one exported rule
 * rather than a literal inside the Android service.
 */
export const BACKUP_NAME = /^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.msbak$/;

/** A file the app is still writing: never a copy, never listed, cleaned on the next read of the folder. */
export const isPartialName = (name: string): boolean => name.endsWith('.part');

export const isBackupName = (name: string): boolean => BACKUP_NAME.test(name);
