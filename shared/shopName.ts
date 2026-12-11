/** Unicode code points, not UTF-16 halves: Arabic and emoji are never split. */
export const SHOP_NAME_LIMIT = 40;
export const shopNameLength = (value: string): number => Array.from(value).length;
export const singleLineShopName = (value: string): string => value.replace(/\s+/gu, ' ').trim();
export function shopNameError(value: string): string | null {
  if (!singleLineShopName(value)) return 'اسم المحل مطلوب';
  if (/[\r\n\u2028\u2029]/u.test(value)) return 'اسم المحل يجب أن يكون في سطر واحد';
  if (shopNameLength(singleLineShopName(value)) > SHOP_NAME_LIMIT) return 'اسم المحل طويل جدًا، الحد 40 حرفًا';
  return null;
}
export function shopNamePreview(value: string): string {
  const clean=singleLineShopName(value), chars=Array.from(clean);
  return chars.length>SHOP_NAME_LIMIT ? chars.slice(0,SHOP_NAME_LIMIT).join('')+'…' : clean;
}

export const SHOP_NAME_REQUIRED = 'اكتب اسم محلك في الإعدادات أولًا ليظهر على التقرير';
export function requireShopIdentity(value: string): void {
  if(!value.trim() || value.trim()==='اكتب اسم محلك') throw new Error(SHOP_NAME_REQUIRED);
}
