import { licenseApi } from '@/api/license';
import type { LicenseFeature } from '@shared/types/license';

export const FEATURE_LOCKED_MESSAGE = 'هذه الميزة غير متاحة في خطتك الحالية. تواصل معنا لترقية خطتك وتفعيلها على هذا الجهاز.';

/** One-shot entitlement check for non-React choke points (WhatsApp open, PDF
 *  export, automatic backup). Legacy / no-list licences include everything;
 *  only an active licence with a signed list can lock a feature. On any read
 *  failure the action is refused rather than silently allowed. */
export async function featureEntitledNow(feature: LicenseFeature, strict = false): Promise<boolean> {
  try {
    const s = await licenseApi.status();
    if (s.state !== 'active') return !strict; // expired/view-only keeps its existing rules; strict = active licence only (sync)
    return s.features === null || s.features === undefined || s.features.includes(feature);
  } catch {
    return false;
  }
}

export async function requireFeature(feature: LicenseFeature): Promise<void> {
  if (!(await featureEntitledNow(feature))) throw new Error(FEATURE_LOCKED_MESSAGE);
}
