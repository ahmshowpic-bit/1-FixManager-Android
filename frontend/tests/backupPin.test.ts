import { describe,it,expect } from 'vitest';
import { backupPinDigits,validateNewPassword } from '../src/modules/settings/lib/backupForm';
import { isBackupPin } from '../../shared/backupPin';
describe('Android backup PIN creation only',()=>{
 it('accepts exactly four ASCII digits with leading zero',()=>{expect(isBackupPin('0123')).toBe(true);for(const s of ['123','12345','abcd','١٢٣٤'])expect(isBackupPin(s)).toBe(false);expect(validateNewPassword('0123','0123',true)).toEqual({});});
 it('normalizes Arabic and Persian digits without number conversion',()=>{expect(backupPinDigits('٠١٢٣')).toBe('0123');expect(backupPinDigits('۰۱۲۳')).toBe('0123');expect(backupPinDigits('012345')).toBe('0123');expect(backupPinDigits('01a2')).toBe('012');});
 it('rejects mismatch and keeps desktop policy independent',()=>{expect(validateNewPassword('0123','0124',true).confirm).toBeTruthy();expect(validateNewPassword('0123','0123').password).toBeTruthy();expect(validateNewPassword('old-password','old-password')).toEqual({});});
});
