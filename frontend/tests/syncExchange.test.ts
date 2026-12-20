import { describe, expect, it } from 'vitest';
import { otherPlatform } from '../src/lib/syncExchange';

// Kept from the removed driveSync test: the Drive packet store it tested no longer
// exists (Drive is backup only), but the peer-naming rule is still live code.
describe('otherPlatform', () => {
  it('names the other device correctly from either side', () => {
    expect(otherPlatform('android')).toBe('pc');
    expect(otherPlatform('pc')).toBe('android');
  });
});
