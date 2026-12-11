import { useEffect } from 'react';
import { PhoneFeatures, phoneAvailable } from './phoneFeatures';

/** What the strip behind the status bar is painted with, and whether its clock/battery icons must be dark. */
export type StatusBarTone = { color: string; darkIcons: boolean };

/**
 * Android draws the app edge to edge and ignores statusBarColor, so the strip behind the battery/network bar is the
 * window background itself. Native keeps it in step with the colour the current screen paints at its very top, so the
 * app runs into the bar instead of sitting under a band of another colour.
 */
export const TONE_SHELL: StatusBarTone = { color: '#FAFBFE', darkIcons: true };   // the app's own page surface (top of body gradient)
export const TONE_LIGHT: StatusBarTone = { color: '#F4F6FA', darkIcons: true };    // splash, activation, error screens
export const TONE_INTRO: StatusBarTone = { color: '#6F68EA', darkIcons: false };   // first-run intro: top of its indigo header

const owners = new Map<string, StatusBarTone>();
let applied = '';

function flush(): void {
  const list = [...owners.values()];
  const tone = list[list.length - 1] ?? TONE_SHELL;
  // The attributes are how the screenshot proofs check the strip against the colour the page really paints.
  document.documentElement.dataset.statusBarTone = tone.color;
  document.documentElement.dataset.statusBarIcons = tone.darkIcons ? 'dark' : 'light';
  const key = `${tone.color}|${tone.darkIcons}`;
  if (key === applied) return;
  applied = key;
  if (phoneAvailable) void PhoneFeatures.setStatusBarTone({ color: tone.color, darkIcons: tone.darkIcons }).catch(() => {});
}

/** Claims the strip for a screen. The newest claim wins; dropping one hands the strip back to the screen below it. */
export function useStatusBarTone(owner: string, tone: StatusBarTone | null): void {
  const color = tone?.color ?? '';
  const darkIcons = tone?.darkIcons ?? false;
  useEffect(() => {
    if (!color) return;
    owners.set(owner, { color, darkIcons });
    flush();
    return () => { owners.delete(owner); flush(); };
  }, [owner, color, darkIcons]);
}
