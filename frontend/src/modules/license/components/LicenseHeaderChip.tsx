import { AppLink as Link } from '@/components/AppLink';
import { useLicense } from '../hooks/useLicense';
import { expiryChipText, licenseExpiringSoon } from '../lib/licenseNotice';

/** Small amber chip beside the app name, shown only in the final week before the license ends. */
export function LicenseHeaderChip() {
  const { data } = useLicense();
  if (!licenseExpiringSoon(data) || data?.daysLeft == null) return null;
  const text = expiryChipText(data.daysLeft);
  return (
    <Link to="/settings" data-license-chip aria-label={`${text}. افتح الإعدادات للتجديد`} className="inline-flex max-w-full items-start gap-1 rounded-lg bg-amber-400/20 px-2 py-0.5 text-[10px] font-bold leading-4 text-amber-200">
      <span aria-hidden className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300" /><span>{text}</span>
    </Link>
  );
}
