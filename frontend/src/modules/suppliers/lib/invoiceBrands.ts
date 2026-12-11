import { brandKey, MAJOR_BRANDS } from '@/modules/inventory/lib/brands';

/** Stored names win, without rewriting spellings already present in the shop. */
export function invoiceBrandOptions(stored: string[], current = ''): string[] {
  const seen = new Set<string>();
  return [...stored, current, ...MAJOR_BRANDS.map(b => b.name)].filter(name => {
    const key = brandKey(name);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
export function filterInvoiceBrands(options: string[], query: string): string[] {
  const key = brandKey(query);
  return options.filter(name => brandKey(name).includes(key) || MAJOR_BRANDS.some(b =>
    brandKey(b.name) === brandKey(name) && b.aliases.some(alias => brandKey(alias).includes(key))));
}
