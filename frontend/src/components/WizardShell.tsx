import * as D from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useKeyboardViewport } from '@/lib/useKeyboardViewport';

export interface WizardStep {
  id: string;
  /** short name in the header line, e.g. «رقم الهاتف» */
  label: string;
  /** the big question of the step */
  heading: string;
  hint?: string;
  body: ReactNode;
  /** Needed while typing (totals, warnings, ready-made buttons): sits in a fixed bar right above Back/Next, never under the keyboard. */
  pinned?: ReactNode;
  /** false = Next stays disabled (nothing can be done to pass this step yet) */
  canNext?: boolean;
  /** shown under the disabled Next so the owner knows why */
  blockedNote?: string;
  /** Runs when Next is pressed; return false to stay on the step (the parent shows its errors). */
  validate?: () => boolean;
  /** an optional step the owner may pass without filling anything */
  skip?: { label: string; run?: () => void };
  /** the label of the keyboard's Enter key on this step's last field: «التالي» (default) or «تم» */
  enterHint?: 'next' | 'done';
  /** The last step's main button text (the step itself is the review). */
  finishLabel?: string;
  /** Instead of Next: this step finishes the wizard. */
  finish?: boolean;
}

const FIELDS = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([disabled]):not([readonly]),textarea:not([disabled]):not([readonly])';
const visible = (el: HTMLElement): boolean => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);

/**
 * Full-screen step-by-step sheet built for the on-screen keyboard:
 *  - sized to the VISIBLE area, so Back/Next ride on top of the keyboard;
 *  - header shrinks to one line while the keyboard is open;
 *  - the next field gets the focus, Enter goes to the next field and then the next step;
 *  - the focused field is scrolled into view; things needed while typing go in `pinned`;
 *  - the phone's Back button goes one step back (history entries), and closes on the first step.
 */
export function WizardShell({ open, onClose, title, steps, onFinish, pending = false, step: stepProp, onStepChange }: {
  open: boolean; onClose: () => void; title: string; steps: WizardStep[]; onFinish: () => void; pending?: boolean;
  step?: number; onStepChange?: (n: number) => void;
}) {
  const [stepState, setStepState] = useState(0);
  const step = stepProp ?? stepState;
  const setStep = useCallback((n: number) => { setStepState(n); onStepChange?.(n); }, [onStepChange]);
  const vp = useKeyboardViewport();
  const body = useRef<HTMLDivElement>(null);
  const depth = useRef(0);
  const closing = useRef(false);
  const stepRef = useRef(step); stepRef.current = step;
  const cur = steps[Math.min(step, steps.length - 1)]!;
  const last = step >= steps.length - 1;

  // ---- phone Back button = previous step. One history entry per step reached.
  useEffect(() => {
    if (!open) return;
    closing.current = false; depth.current = 0;
    // pushed one tick later so a re-mount (development double effect) never leaves a stray entry
    const t = window.setTimeout(() => { try { window.history.pushState({ fmWizard: true }, ''); depth.current = 1; } catch { /* no history: Back keeps its normal behaviour */ } }, 0);
    const onPop = () => {
      if (closing.current || depth.current === 0) return;
      depth.current -= 1;
      if (depth.current <= 0) { closing.current = true; onClose(); return; }
      setStep(Math.max(0, stepRef.current - 1));
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('popstate', onPop);
      // closed by X / finish: drop the entries we added without triggering the handler
      if (depth.current > 0 && !closing.current) { closing.current = true; try { window.history.go(-depth.current); } catch { /* ignore */ } }
      depth.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const go = useCallback((n: number) => {
    if (n > step) { try { window.history.pushState({ fmWizard: true }, ''); depth.current += 1; } catch { /* ignore */ } setStep(n); }
    else if (n < step) { if (depth.current > 1) window.history.back(); else setStep(n); }
  }, [step, setStep]);
  const next = () => {
    if (pending) return;
    if (cur.canNext === false) return;
    if (cur.validate && !cur.validate()) return;
    if (last || cur.finish) onFinish(); else go(step + 1);
  };
  const back = () => { if (step === 0) onClose(); else go(step - 1); };

  // ---- focus the first (or best) field of a step, label the Enter key
  useLayoutEffect(() => {
    if (!open) return;
    const root = body.current; if (!root) return;
    const fields = [...root.querySelectorAll<HTMLElement>(FIELDS)].filter(visible);
    fields.forEach((f, i) => f.setAttribute('enterkeyhint', i < fields.length - 1 ? 'next' : cur.enterHint === 'done' ? 'done' : 'next'));
  });
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      const root = body.current; if (!root) return;
      const target = root.querySelector<HTMLElement>('[data-autofocus]') ?? [...root.querySelectorAll<HTMLElement>(FIELDS)].filter(visible)[0];
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'center' });
    }, 120);
    return () => window.clearTimeout(t);
  }, [open, step]);

  const onFocusIn = (e: React.FocusEvent) => {
    const el = e.target as HTMLElement;
    if (!el.matches('input,textarea,select')) return;
    window.setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 250);   // after the keyboard finished opening
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const t = e.target as HTMLElement;
    if (!(t instanceof HTMLInputElement) || t.type === 'checkbox' || t.type === 'radio' || t.type === 'file') return;
    e.preventDefault();
    const fields = [...(body.current?.querySelectorAll<HTMLElement>(FIELDS) ?? [])].filter(visible);
    const i = fields.indexOf(t);
    if (i >= 0 && i < fields.length - 1) fields[i + 1]!.focus(); else next();
  };

  const compact = vp.keyboardOpen;
  return (
    <D.Root open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-black/45" />
        <D.Content
          data-wizard
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => e.preventDefault()}
          style={{ top: vp.offsetTop, height: vp.height }}
          className="fixed inset-x-0 z-50 mx-auto flex w-full max-w-lg flex-col overflow-hidden bg-card outline-none sm:rounded-2xl"
        >
          <header className={cn('shrink-0 border-b border-border px-4', compact ? 'py-1.5' : 'pb-2 pt-3')}>
            <div className="flex items-center gap-2">
              <D.Close aria-label="إغلاق" className="rounded-md p-1 text-muted hover:bg-background"><X size={18} /></D.Close>
              <D.Title className={cn('min-w-0 flex-1 truncate font-bold', compact ? 'text-sm' : 'text-base')}>
                {title}{compact && <span className="font-semibold text-muted"> · {cur.label}</span>}
              </D.Title>
              <span data-wizard-count className="shrink-0 text-xs font-semibold text-muted">{step + 1} من {steps.length}</span>
            </div>
            {!compact && <div className="mt-1 text-xs font-semibold text-muted">{cur.label}</div>}
            <div className="mt-1.5 flex gap-1" aria-hidden>
              {steps.map((s, i) => <span key={s.id} className={cn('h-1 flex-1 rounded-full', i <= step ? 'bg-primary' : 'bg-border')} />)}
            </div>
          </header>

          <div ref={body} data-wizard-body onFocus={onFocusIn} onKeyDown={onKeyDown} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
            <div>
              <h2 className={cn('font-extrabold', compact ? 'text-base' : 'text-xl')}>{cur.heading}</h2>
              {cur.hint && !compact && <p className="mt-0.5 text-xs leading-6 text-muted">{cur.hint}</p>}
            </div>
            {cur.body}
            {cur.skip && (
              <button type="button" className="text-sm font-semibold text-primary" onClick={() => { cur.skip?.run?.(); if (last) onFinish(); else go(step + 1); }}>{cur.skip.label}</button>
            )}
          </div>

          {cur.pinned && <div data-wizard-pinned className="shrink-0 border-t border-border bg-background px-4 py-2">{cur.pinned}</div>}
          {cur.canNext === false && cur.blockedNote && <p role="status" className="shrink-0 bg-background px-4 pt-1 text-xs font-semibold text-danger">{cur.blockedNote}</p>}
          <footer className="flex shrink-0 gap-2 border-t border-border bg-background/60 px-4 py-2.5">
            <Button className="h-11 flex-1" variant="outline" disabled={pending} onClick={back}>
              {step === 0 ? 'إلغاء' : <><ChevronRight size={16} />رجوع</>}
            </Button>
            <Button className="h-11 flex-1" variant={last || cur.finish ? 'success' : 'primary'} disabled={pending || cur.canNext === false} onClick={next}>
              {pending ? 'جارٍ الحفظ…' : last || cur.finish ? `${cur.finishLabel ?? 'حفظ'} ✓` : <>التالي<ChevronLeft size={16} /></>}
            </Button>
          </footer>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
