import { describe, expect, it } from 'vitest';
import { driveNeedsReconnect } from '../src/lib/driveBackup';

describe('Drive link state', () => {
  it('asks to confirm the permission (link kept) for needs-consent and not-connected, but not for network errors', () => {
    expect(driveNeedsReconnect({ code: 'NEEDS_CONSENT' })).toBe(true);
    expect(driveNeedsReconnect({ code: 'NOT_CONNECTED' })).toBe(true);
    expect(driveNeedsReconnect({ code: 'NETWORK' })).toBe(false);
    expect(driveNeedsReconnect(new Error('x'))).toBe(false);
  });
});
