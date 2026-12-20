import { registerPlugin } from '@capacitor/core';
import { useSyncExternalStore } from 'react';
import { isAndroidApp } from './isAndroid';
import { driveJobBusy } from './driveJob';

/**
 * Mandatory in-app update from the owner's own site (version.json next to the signed APK). The native side only talks HTTPS to the fixed
 * folder, checks sha256, size, package, versionCode and signing certificate, and then opens Android's own installer (never silent).
 * No network or a bad manifest never blocks the app: only a valid newer versionCode does.
 */
export interface UpdateManifest { versionCode: number; versionName: string; apkUrl: string; sha256: string; sizeBytes: number; notes: string[] }

interface AppUpdatePlugin {
  current(): Promise<{ versionCode: number; versionName: string }>;
  manifest(): Promise<{ text: string }>;
  download(d: { url: string; sha256: string; sizeBytes: number; versionCode: number }): Promise<{ ok: boolean }>;
  cancel(): Promise<void>;
  canInstall(): Promise<{ allowed: boolean }>;
  openInstallSettings(): Promise<void>;
  install(): Promise<{ started?: boolean; needsPermission?: boolean }>;
  addListener(event: 'progress', fn: (p: { percent: number; sent: number; total: number }) => void): Promise<{ remove: () => Promise<void> }>;
}
const native = registerPlugin<AppUpdatePlugin>('AppUpdate');
const impl = (): AppUpdatePlugin => (typeof window !== 'undefined' && (window as unknown as { __FM_UPDATE__?: AppUpdatePlugin }).__FM_UPDATE__) || native;

export const SITE_BASE = 'https://ahmshowpic-bit.github.io/store/';
export const RELEASES_BASE = 'https://github.com/ahmshowpic-bit/store/releases/download/';   // fallback for a file too big for the web upload

/** Returns a clean manifest or null for anything malformed (a broken file must never block the app). */
export function parseManifest(text: string): UpdateManifest | null {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const vc = Number(j.versionCode);
    const url = typeof j.apkUrl === 'string' ? j.apkUrl : '';
    const sha = typeof j.sha256 === 'string' ? j.sha256.toLowerCase() : '';
    if (!Number.isInteger(vc) || vc <= 0) return null;
    if (!(url.startsWith(SITE_BASE) || url.startsWith(RELEASES_BASE)) || !url.endsWith('.apk') || url.includes('..') || url.includes('?')) return null;
    if (!/^[0-9a-f]{64}$/.test(sha)) return null;
    const size = Number(j.sizeBytes);
    const notes = Array.isArray(j.notes) ? j.notes.filter((n): n is string => typeof n === 'string' && /[\u0600-\u06FF]/.test(n) && !/sync2|trial|debug|bootstrap|firestore|firebase|queue|listener|supervisor|reconcile|protocol|versionCode|تجريبي|داخلي|طابور|مستمع|بروتوكول/i.test(n)).slice(0, 5) : [];
    return { versionCode: vc, versionName: typeof j.versionName === 'string' ? j.versionName.slice(0, 40) : '', apkUrl: url, sha256: sha, sizeBytes: Number.isFinite(size) && size > 0 ? size : 0, notes };
  } catch { return null; }
}
export const updateAvailable = (installed: number, m: UpdateManifest | null): m is UpdateManifest => !!m && m.versionCode > installed;

export type UpdateState =
  | { phase: 'idle' }
  | { phase: 'prompt'; m: UpdateManifest; installedName: string; error?: string }
  | { phase: 'downloading'; m: UpdateManifest; installedName: string; percent: number }
  | { phase: 'permission'; m: UpdateManifest; installedName: string }
  | { phase: 'installing'; m: UpdateManifest; installedName: string };

let state: UpdateState = { phase: 'idle' };
const subs = new Set<() => void>();
const set = (s: UpdateState) => { state = s; subs.forEach((f) => f()); };
export const getUpdateState = (): UpdateState => state;
export const useUpdateState = (): UpdateState => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, getUpdateState, getUpdateState);

let lastCheck = 0;
const CHECK_GAP_MS = 30 * 60_000;

export async function checkForUpdate(force = false): Promise<void> {
  if (!isAndroidApp() || state.phase !== 'idle') return;
  if (!force && Date.now() - lastCheck < CHECK_GAP_MS) return;
  if (driveJobBusy()) return;   // never interrupt a running backup; the next check (on resume) catches up
  lastCheck = Date.now();
  try {
    const [cur, man] = await Promise.all([impl().current(), impl().manifest()]);
    const m = parseManifest(man.text);
    if (updateAvailable(cur.versionCode, m)) set({ phase: 'prompt', m, installedName: cur.versionName });
  } catch { /* offline or site down: stay silent and never block */ }
}

const reasonOf = (e: unknown): string => {
  const m = (e as { message?: string } | null)?.message;
  return m && /[\u0600-\u06FF]/.test(m) ? m : 'تعذّر تنزيل التحديث. تأكد من الإنترنت وأعد المحاولة.';
};

async function launchInstaller(m: UpdateManifest, installedName: string): Promise<void> {
  try {
    const r = await impl().install();
    if (r.needsPermission) { set({ phase: 'permission', m, installedName }); return; }
    set({ phase: 'installing', m, installedName });
  } catch (e) { set({ phase: 'prompt', m, installedName, error: reasonOf(e) }); }
}

export async function startUpdate(): Promise<void> {
  if (state.phase !== 'prompt') return;
  const { m, installedName } = state;
  set({ phase: 'downloading', m, installedName, percent: 0 });
  const sub = await impl().addListener('progress', (p) => { if (state.phase === 'downloading') set({ phase: 'downloading', m, installedName, percent: Math.max(0, Math.min(100, Math.round(p.percent))) }); }).catch(() => null);
  try {
    await impl().download({ url: m.apkUrl, sha256: m.sha256, sizeBytes: m.sizeBytes, versionCode: m.versionCode });
  } catch (e) {
    const code = (e as { code?: string } | null)?.code;
    set({ phase: 'prompt', m, installedName, ...(code === 'CANCELLED' ? {} : { error: reasonOf(e) }) });
    return;
  } finally { void sub?.remove(); }
  await launchInstaller(m, installedName);
}

export const cancelUpdate = async (): Promise<void> => { await impl().cancel().catch(() => undefined); };

/** "Allow installs" screen first time, then back to the app: continue by itself. */
export async function openInstallSettings(): Promise<void> { await impl().openInstallSettings().catch(() => undefined); }
export async function resumeAfterPermission(): Promise<void> {
  if (state.phase !== 'permission') return;
  const { m, installedName } = state;
  try { if ((await impl().canInstall()).allowed) await launchInstaller(m, installedName); } catch { /* stay on the permission step */ }
}
export async function retryInstall(): Promise<void> {
  if (state.phase !== 'installing' && state.phase !== 'permission') return;
  await launchInstaller(state.m, state.installedName);
}

/** Checks on open and every time the app comes back to the front. */
export function installUpdateChecks(): () => void {
  if (!isAndroidApp()) return () => {};
  void checkForUpdate(true);
  const onVis = () => { if (document.visibilityState === 'visible') { void resumeAfterPermission(); void checkForUpdate(); } };
  document.addEventListener('visibilitychange', onVis);
  return () => document.removeEventListener('visibilitychange', onVis);
}
