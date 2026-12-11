import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

const SIZES = { md: 'max-w-lg', lg: 'max-w-3xl', xl: 'max-w-5xl' } as const;

/** Modal with a fixed header/footer and a scrolling body (long forms never push the buttons off-screen). RTL-aware. */
export function DialogShell({ open, onOpenChange, title, description, size = 'md', footer, children, className, foreground = false }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: ReactNode; description?: string;
  size?: keyof typeof SIZES; footer?: ReactNode; children: ReactNode; className?: string; foreground?: boolean;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className={foreground ? 'fixed inset-0 z-[60] bg-slate-950/65' : 'fixed inset-0 z-40 bg-black/45'} />
        <D.Content
          data-foreground-dialog={foreground || undefined}
          {...(description ? {} : { 'aria-describedby': undefined })}
          className={cn(
            'fixed left-1/2 top-1/2 z-50 flex max-h-[92dvh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl bg-card shadow-2xl outline-none',
            SIZES[size], foreground && 'z-[70]', className,
          )}
        >
          <header className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-4 py-4 sm:px-6">
            <div>
              <D.Title className="text-lg font-bold">{title}</D.Title>
              {description && <D.Description className="mt-0.5 text-sm text-muted">{description}</D.Description>}
            </div>
            <D.Close aria-label="إغلاق" className="rounded-md p-1.5 text-muted hover:bg-background hover:text-foreground"><X size={18} /></D.Close>
          </header>
          <div
            onFocus={(e) => {
              // the on-screen keyboard shrinks the window: bring the field being typed in back to the middle of what is visible
              const el = e.target as HTMLElement;
              if (!el.matches('input,textarea,select')) return;
              window.setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 250);
            }}
            className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">{children}</div>
          {footer && <footer className="flex shrink-0 flex-wrap items-center justify-start gap-2 border-t border-border bg-background/60 px-4 py-3 sm:px-6 rounded-b-2xl">{footer}</footer>}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
