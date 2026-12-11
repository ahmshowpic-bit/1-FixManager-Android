import { describe,expect,it } from 'vitest';
import { shopNameError,shopNameLength,shopNamePreview,singleLineShopName } from '../../shared/shopName';
describe('shop name40 Unicode point limit',()=>{
 it('accepts forty Arabic/emoji points, rejects41, blank and multiline',()=>{
  for(const c of ['ش','😀']){expect(shopNameLength(c.repeat(40))).toBe(40);expect(shopNameError(c.repeat(40))).toBeNull();expect(shopNameError(c.repeat(41))).toContain('40');expect(shopNamePreview(c.repeat(60))).toBe(c.repeat(40)+'…');}
  expect(shopNameError('   ')).toBeTruthy();for(const s of ['أ\nب','أ\rب','أ\u2028ب'])expect(shopNameError(s)).toContain('سطر');
 });
 it('normalizes whitespace without splitting Unicode or changing original input',()=>{
  expect(singleLineShopName('  المتخصص\t شوب  ')).toBe('المتخصص شوب');const old='ش'.repeat(100);shopNamePreview(old);expect(old.length).toBe(100);
 });
});
