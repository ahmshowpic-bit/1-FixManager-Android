import { registerPlugin } from '@capacitor/core';

/**
 * Background sync keep-alive: a dataSync foreground service with a formal Arabic progress
 * notification, started only while the app is backgrounded and an exchange is actually
 * running, and released the moment it ends or waits for an offline computer.
 * Reuses the already-registered DriveBackup plugin and its existing permissions.
 */
interface SyncBackgroundPlugin {
  syncKeepAlive(opts: { progress: number; text: string; title: string; persistent?: boolean }): Promise<{ started: boolean }>;
  syncReleaseKeepAlive(): Promise<void>;
  requestBatteryExemption(): Promise<{ asked: boolean; already?: boolean }>;
}

const native = registerPlugin<SyncBackgroundPlugin>('DriveBackup');

export async function syncBackgroundStart(progress: number, text: string, title: string): Promise<void> {
  await native.syncKeepAlive({ progress, text, title }).catch(() => undefined);
}

export async function syncBackgroundStop(): Promise<void> {
  await native.syncReleaseKeepAlive().catch(() => undefined);
}

/**
 * «شغالة في الخلفية»: the persistent banner, not a progress one. Android freezes the app's network once the screen is off
 * unless a dataSync foreground service is up, and then the exchange and the pass both stop and the computer reports the
 * phone offline. This keeps the process alive with the notification Android requires, for as long as the device is verified
 * and a shop is linked.
 */
export async function syncBackgroundPersistent(on: boolean): Promise<void> {
  if (!on) { await native.syncReleaseKeepAlive().catch(() => undefined); return; }
  await native.syncKeepAlive({ progress: -1, text: '', title: '', persistent: true }).catch(() => undefined);
}

/** The one system dialog that lets the background sync survive doze. Asked once, and a no is respected. */
export async function requestBatteryExemption(): Promise<void> {
  await native.requestBatteryExemption?.().catch(() => undefined);
}
