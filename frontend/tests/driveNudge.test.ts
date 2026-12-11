import { describe, it, expect } from 'vitest';
import { DAY, afterLinkDismissed, afterNever, afterWeekly, autoBackupDue, decideNudge, gapDays, initialNudge } from '../src/lib/driveNudge';

describe('Drive link reminders', () => {
  it('asks on first launch', () => expect(decideNudge(initialNudge(), 1000, false, null)).toBe('link'));
  it('gaps are 3, 10, 30 days then 90', () => expect([0, 1, 2, 3, 4, 9].map(gapDays)).toEqual([3, 10, 30, 90, 90, 90]));
  it('after a dismissal waits for the gap', () => {
    let s = afterLinkDismissed(initialNudge(), 0);
    expect(decideNudge(s, 2 * DAY, false, null)).toBeNull();
    expect(decideNudge(s, 3 * DAY, false, null)).toBe('link');
    s = afterLinkDismissed(s, 3 * DAY);
    expect(decideNudge(s, 12 * DAY, false, null)).toBeNull();
    expect(decideNudge(s, 13 * DAY, false, null)).toBe('link');
  });
  it('«don\'t remind me» stops it for good', () => expect(decideNudge(afterNever(initialNudge()), 999 * DAY, false, null)).toBeNull());
  it('stops once linked (no link prompt, only the weekly one)', () => expect(decideNudge(initialNudge(), 1000 * DAY, true, 1000 * DAY - DAY)).toBeNull());
});
describe('weekly last-backup reminder', () => {
  const now = 100 * DAY;
  it('fires when the last backup is 7+ days old or missing, once a week', () => {
    expect(decideNudge(initialNudge(), now, true, now - 8 * DAY)).toBe('weekly');
    expect(decideNudge(initialNudge(), now, true, null)).toBe('weekly');
    expect(decideNudge(initialNudge(), now, true, now - 6 * DAY)).toBeNull();
    expect(decideNudge(afterWeekly(initialNudge(), now - 2 * DAY), now, true, now - 20 * DAY)).toBeNull();
    expect(decideNudge(afterWeekly(initialNudge(), now - 7 * DAY), now, true, now - 20 * DAY)).toBe('weekly');
  });
});
describe('automatic backup is opt-in and weekly', () => {
  const now = 100 * DAY;
  it('never runs while off', () => expect(autoBackupDue(initialNudge(), now, null)).toBe(false));
  it('runs only when on and 7 days passed', () => {
    const on = { ...initialNudge(), autoOn: true };
    expect(autoBackupDue(on, now, now - 3 * DAY)).toBe(false);
    expect(autoBackupDue(on, now, now - 7 * DAY)).toBe(true);
    expect(autoBackupDue(on, now, null)).toBe(true);
    expect(autoBackupDue({ ...on, lastAutoTry: now - 3_600_000 }, now, null)).toBe(false);
  });
  it('replaces the weekly reminder when on', () => expect(decideNudge({ ...initialNudge(), autoOn: true }, now, true, null)).toBeNull());
});
