import { Phone } from 'lucide-react';
import { customerError } from '@/lib/customerMessage';
import { toast } from 'sonner';
import { canDial, openDialer } from '@/lib/phoneCall';
import { cn } from '@/lib/cn';

/** Opens the dialer with the customer's number (phone app only). `who` names the person for screen readers. */
export function CallButton({ phone, who, className, label = false }: { phone: string | null | undefined; who: string; className?: string; label?: boolean }) {
  if (!canDial(phone)) return null;
  return (
    <button type="button" data-call-button title={`اتصال بـ ${who}`} aria-label={`اتصال بـ ${who}`}
      onClick={(e) => { e.stopPropagation(); openDialer(phone).catch((err: Error) => toast.error(customerError(err, 'تعذّر فتح الاتصال. تحقق من الرقم ثم حاول مرة أخرى.'))); }}
      className={cn('inline-flex shrink-0 items-center gap-1 rounded-md p-1.5 font-semibold', className)}>
      <Phone size={15} aria-hidden="true" />{label && <span className="text-sm">اتصال</span>}
    </button>
  );
}
