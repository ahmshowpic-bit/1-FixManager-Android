/**
 * First-launch flag for the intro flow. It only decides whether the intro is shown;
 * the real gate stays the license state (the flow is only mounted when the app is not activated).
 * Same defensive style as the other remembered preferences: if storage is blocked, the intro may repeat.
 */
const KEY = 'fixmanager.onboarding.seen.v1';

export function onboardingSeen(): boolean {
  try { return window.localStorage.getItem(KEY) === '1'; } catch { return false; }
}

export function markOnboardingSeen(): void {
  try { window.localStorage.setItem(KEY, '1'); } catch { /* storage blocked: the intro may show again on the next launch */ }
}
