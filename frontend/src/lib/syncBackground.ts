import { registerPlugin } from '@capacitor/core';

/**
 * Background sync keep-alive: a dataSync foreground service with a formal Arabic progress
 * notification, so the first transfer and ordinary sync continue while the app is
 * backgrounded and the customer keeps working instead of waiting in the foreground.
 * Reuses the already-registered DriveBackup plugin and its existing permissions.
 */
interface SyncBackgroundPlugin {
  syncKeepAlive(opts: { progress: number; text: string }): Promise<{ started: boolean }>;
  syncReleaseKeepAlive(): Promise<void>;
}

const native = registerPlugin<SyncBackgroundPlugin>('DriveBackup');

export async function syncBackgroundStart(progress: number, text: string): Promise<void> {
  await native.syncKeepAlive({ progress, text }).catch(() => undefined);
}

export async function syncBackgroundStop(): Promise<void> {
  await native.syncReleaseKeepAlive().catch(() => undefined);
}
