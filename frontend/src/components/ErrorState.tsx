import { Button } from '@/components/ui/button';
import { customerError } from '@/lib/customerMessage';

/**
 * One error shape for every list page: what failed, in customer language, with the
 * way to try again. The raw error is logged by customerError, never shown.
 */
export function ErrorState({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="p-10 text-center">
      <p className="font-semibold text-danger">{title}</p>
      <p className="mt-1 text-sm text-muted">{customerError(error, 'حدث خطأ غير متوقع. حاول مرة أخرى.')}</p>
      <Button variant="outline" className="mt-4" onClick={onRetry}>إعادة المحاولة</Button>
    </div>
  );
}
