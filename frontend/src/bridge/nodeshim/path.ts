/** POSIX-only subset of node:path for the Android bundle. */
const norm = (p: string): string => {
  const abs = p.startsWith('/');
  const parts = p.split('/').filter((x) => x && x !== '.');
  const out: string[] = [];
  for (const part of parts) { if (part === '..') out.pop(); else out.push(part); }
  return (abs ? '/' : '') + out.join('/') || (abs ? '/' : '.');
};
export const sep = '/';
export const join = (...ps: string[]): string => norm(ps.filter(Boolean).join('/'));
export const resolve = (...ps: string[]): string => { const j = join(...ps); return j.startsWith('/') ? j : '/' + j; };
export const dirname = (p: string): string => { const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); };
export const basename = (p: string, ext = ''): string => { const b = p.slice(p.lastIndexOf('/') + 1); return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; };
export const extname = (p: string): string => { const b = basename(p); const i = b.lastIndexOf('.'); return i > 0 ? b.slice(i) : ''; };
export const isAbsolute = (p: string): boolean => p.startsWith('/');
export default { sep, join, resolve, dirname, basename, extname, isAbsolute, normalize: norm };
