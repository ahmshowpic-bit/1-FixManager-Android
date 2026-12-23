import { registerPlugin } from '@capacitor/core';
import { customerError } from './customerMessage';
import { Directory, Filesystem } from '@capacitor/filesystem';

/** name = the Drive file name (platform prefix, e.g. android-backup-DATE.msbak); localName = the .msbak name the app uses locally. */
export interface DriveFile { id: string; name: string; localName: string; platform: 'android' | 'pc' | string; format: string; size: number; createdTime: string }
export interface DriveBackupPlugin {
  status(): Promise<{ connected: boolean; grantLinked?: boolean; driveTokenOk?: boolean; needsConsent?: boolean; lastError?: string | null }>;
  /** the same consent also signs the queue in: the access token covers the Drive scope AND the identity scopes */
  connect(): Promise<{ connected: boolean; cancelled?: boolean; accessToken?: string }>;
  /** One Google screen for identity and Drive: an id_token (what the queue signs in with) plus a Drive access token. */
  signInWithGoogle?(data: { webClientId: string }): Promise<{ connected: boolean; cancelled?: boolean; idToken?: string; accessToken?: string; email?: string }>;
  disconnect(): Promise<{ connected: boolean }>;
  list(): Promise<{ files: DriveFile[] }>;
  backup(data: { name: string; notifyFail?: boolean }): Promise<DriveFile>;
  remove?(data: { id: string }): Promise<{ removed: boolean }>;
  reconcile?(data: { name: string }): Promise<{ local: boolean; found: boolean; id?: string }>;
  clearNotification?(): Promise<void>;
  keepAlive?(): Promise<{ started: boolean }>;
  /** The stage of the copy that is running, shown in the system notification while the app is in the background. */
  backupProgress?(data: { title: string; text: string; percent: number }): Promise<void>;
  /** Hand this copy's upload to WorkManager, so it still finishes after a process death or a reboot. */
  scheduleUpload?(data: { name: string }): Promise<void>;
  /** The upload is verified: cancel the queued work and clear the pending marker. */
  cancelUpload?(): Promise<void>;
  releaseKeepAlive?(): Promise<void>;
  addListener(event: 'progress', fn: (p: { name: string; sent: number; total: number; percent: number }) => void): Promise<{ remove: () => Promise<void> }>;
  addListener(event: 'downloadProgress', fn: (p: { id: string; received: number; total: number }) => void): Promise<{ remove: () => Promise<void> }>;
  download(data: { id: string }): Promise<DriveFile & { cachePath: string }>;
  /** Asks for the notification permission when this device lacks it (Android 13+); never blocks the backup. */
  ensureNotifications?(): Promise<{ granted: boolean }>;
}
const native = registerPlugin<DriveBackupPlugin>('DriveBackup');
/** Test hook only: browser proofs may install a stand-in before the app loads. Never set in the shipped app. */
const impl = (): DriveBackupPlugin => (typeof window !== 'undefined' && (window as unknown as { __FM_DRIVE__?: DriveBackupPlugin }).__FM_DRIVE__) || native;
export const DriveBackup: DriveBackupPlugin = {
  status: () => impl().status(), connect: () => impl().connect(), disconnect: () => impl().disconnect(),
  signInWithGoogle: async (d) => (impl().signInWithGoogle ? impl().signInWithGoogle!(d) : { connected: false, cancelled: true }),
  addListener: (async (e: string, fn: unknown) => (impl().addListener ? (impl().addListener as (e: string, fn: unknown) => Promise<{ remove: () => Promise<void> }>)(e, fn) : { remove: async () => undefined })) as DriveBackupPlugin['addListener'],
  list: () => impl().list(), backup: (d) => impl().backup(d), download: (d) => impl().download(d),
  remove: async (d) => (impl().remove ? impl().remove!(d) : { removed: false }),
  reconcile: async (d) => (impl().reconcile ? impl().reconcile!(d) : { local: true, found: false }),
  clearNotification: async () => { await impl().clearNotification?.(); },
  keepAlive: async () => (impl().keepAlive ? impl().keepAlive!() : { started: false }),
  releaseKeepAlive: async () => { await impl().releaseKeepAlive?.(); },
  backupProgress: async (d) => { await impl().backupProgress?.(d); },
  scheduleUpload: async (d) => { await impl().scheduleUpload?.(d); },
  cancelUpload: async () => { await impl().cancelUpload?.(); },
  ensureNotifications: async () => (impl().ensureNotifications ? impl().ensureNotifications!() : { granted: false }),
};

/**
 * The reason in customer language. A native error already carries a formal Arabic
 * sentence and passes through; anything technical is logged and replaced with one
 * clear sentence — machine detail never reaches the screen.
 */
export function driveErrorMessage(e: unknown): string {
  return customerError(e, 'تعذّرت العملية مع Google Drive. بياناتك على الجهاز لم تتغير.');
}
/** Linked, but Google wants the owner to confirm the permission again (the link itself is never erased by this). */
export const driveNeedsReconnect = (e: unknown): boolean => { const c = (e as { code?: string } | null)?.code; return c === 'NOT_CONNECTED' || c === 'NEEDS_CONSENT'; };

/** Reads the downloaded Drive file from the private cache and removes it. */
export async function readDownloaded(cachePath: string): Promise<Uint8Array> {
  const r = await Filesystem.readFile({ path: cachePath, directory: Directory.Cache });
  const s = typeof r.data === 'string' ? r.data : await (r.data as Blob).text();
  const bin = atob(s); const b = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  await Filesystem.deleteFile({ path: cachePath, directory: Directory.Cache }).catch(() => undefined);
  return b;
}
