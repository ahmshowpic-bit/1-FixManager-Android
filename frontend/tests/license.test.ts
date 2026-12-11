import { describe, expect, it } from 'vitest';
import type { LicenseStatus } from '../../shared/types/license';
import { licenseNotice } from '../src/modules/license/lib/licenseNotice';

const base: LicenseStatus = { state: 'active', message: '', deviceId: 'AAAA-BBBB-CCCC-DDDD-EEEE', owner: 'محل الأمل', expiresAt: '2027-10-14', daysLeft: 200, activations: 1 };

describe('license banner', () => {
  it('says nothing while there is plenty of time', () => {
    expect(licenseNotice(undefined)).toBeNull();
    expect(licenseNotice(base)).toBeNull();
    expect(licenseNotice({ ...base, daysLeft: 15 })).toBeNull();
  });
  it('warns through the final week, not before it', () => {
    expect(licenseNotice({ ...base, daysLeft: 14 })).toBeNull();
    expect(licenseNotice({ ...base, daysLeft: 8 })).toBeNull();
    expect(licenseNotice({ ...base, daysLeft: 7 })).toMatchObject({ level: 'warning' });
    // The reminder counts only whole days left, so it never overstates: 5 left reads as 4 days.
    expect(licenseNotice({ ...base, daysLeft: 5 })?.text).toContain('٤ أيام');
    expect(licenseNotice({ ...base, daysLeft: 1 })?.text).toContain('الليلة');
  });
  it('turns red when expired or when the PC date is wrong', () => {
    expect(licenseNotice({ ...base, state: 'expired', daysLeft: 0 })).toMatchObject({ level: 'danger' });
    expect(licenseNotice({ ...base, state: 'clock' })?.text).toContain('تاريخ الجهاز');
  });
});
