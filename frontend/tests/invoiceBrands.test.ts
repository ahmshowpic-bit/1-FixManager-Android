import { describe, it, expect } from 'vitest';
import { invoiceBrandOptions, filterInvoiceBrands } from '../src/modules/suppliers/lib/invoiceBrands';
describe('invoice brand choices',()=>{
 it('starts ready even when no brands are recorded',()=>{expect(invoiceBrandOptions([])).toContain('SAMSUNG');expect(invoiceBrandOptions([])).toContain('HONOR');});
 it('preserves stored spellings, custom names and current line',()=>{const stored=['Samsung','شركة خاصة',' SAMSUNG '];expect(invoiceBrandOptions(stored,'ماركة السطر')).toContain('Samsung');expect(invoiceBrandOptions(stored)).not.toContain('SAMSUNG');expect(invoiceBrandOptions(stored)).toContain('شركة خاصة');expect(invoiceBrandOptions(stored,'ماركة السطر')).toContain('ماركة السطر');expect(stored).toEqual(['Samsung','شركة خاصة',' SAMSUNG ']);});
 it('searches ready companies by Arabic aliases and custom names',()=>{expect(filterInvoiceBrands(invoiceBrandOptions([]),'سامسونج')).toContain('SAMSUNG');expect(filterInvoiceBrands(invoiceBrandOptions(['شركة خاصة']),'خاصة')).toEqual(['شركة خاصة']);});
});
