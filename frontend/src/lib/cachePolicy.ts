/** Domain dependencies of successful writes. Security checks are deliberately not cached longer. */
export function affectedCacheRoots(url: string): string[] {
  if (/^\/(inventory|repairs|suppliers|customers|treasury)(\/|$)/.test(url)) {
    const root = url.split('/')[1] === 'customers' ? 'customers' : url.split('/')[1]!;
    const roots = new Set([root, 'dashboard', 'reports']);
    if (['inventory', 'repairs', 'suppliers'].includes(root)) { roots.add('inventory'); roots.add('treasury'); }
    if (root === 'repairs') roots.add('customers');
    return [...roots];
  }
  if (url === '/settings') return ['settings', 'dashboard', 'reports'];
  return [];
}
export const isPrivateCache = (key: readonly unknown[]): boolean => !(key.length === 1 && key[0] === 'settings');
