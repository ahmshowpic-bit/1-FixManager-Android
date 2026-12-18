import { registerPlugin } from '@capacitor/core';

/**
 * Background sync keep-alive: a dataSync foreground service with a formal Arabic progress
 * notification, started only while the app is backgrounded and an exchange is actually
 * running, and released the moment it ends or waits for an offline computer.
 * Reuses the already-registered DriveBackup plugin and its existing permissions.
 */
interface SyncBackgroundPlugin {
  syncKeepAlive(opts: { progress: number; text: string; title: string }): Promise<{ started: boolean }>;
  syncReleaseKeepAlive(): Promise<void>;
}

const native = registerPlugin<SyncBackgroundPlugin>('DriveBackup');

export async function syncBackgroundStart(progress: number, text: string, title: string): Promise<void> {
  await native.syncKeepAlive({ progress, text, title }).catch(() => undefined);
}

export async function syncBackgroundStop(): Promise<void> {
  await native.syncReleaseKeepAlive().catch(() => undefined);
}
