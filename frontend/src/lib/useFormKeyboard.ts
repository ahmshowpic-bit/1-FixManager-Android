import { useCallback, useRef, type FocusEvent, type KeyboardEvent } from 'react';

const FIELDS = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([disabled]):not([readonly]),textarea:not([disabled]):not([readonly])';
const visible = (el: HTMLElement): boolean => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);

/**
 * Keyboard behaviour for the short single-screen forms (customer, supplier), same rules as the wizards:
 * Enter moves to the next field and on the last field saves, the Enter key says «next» / «done», and the
 * field being typed in is scrolled into view above the on-screen keyboard. Put `ref`, `onFocus`, `onKeyDown` on the element wrapping the fields.
 */
export function useFormKeyboard(onDone: () => void) {
  const node = useRef<HTMLDivElement | null>(null);
  const done = useRef(onDone); done.current = onDone;
  const label = useCallback(() => {
    const fields = [...(node.current?.querySelectorAll<HTMLElement>(FIELDS) ?? [])].filter(visible);
    fields.forEach((f, i) => f.setAttribute('enterkeyhint', i < fields.length - 1 ? 'next' : 'done'));
  }, []);
  // a callback ref: the form lives inside a dialog portal, so it mounts after this component first renders
  const ref = useCallback((el: HTMLDivElement | null) => { node.current = el; if (el) label(); }, [label]);
  const onFocus = useCallback((e: FocusEvent) => {
    label();
    const el = e.target as HTMLElement;
    if (!el.matches('input,textarea,select')) return;
    window.setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 250);   // after the keyboard finished opening
  }, [label]);
  const onKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const t = e.target as HTMLElement;
    if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) || (t instanceof HTMLInputElement && ['checkbox', 'radio', 'file'].includes(t.type))) return;
    e.preventDefault();
    const fields = [...(node.current?.querySelectorAll<HTMLElement>(FIELDS) ?? [])].filter(visible);
    const i = fields.indexOf(t);
    if (i >= 0 && i < fields.length - 1) fields[i + 1]!.focus(); else done.current();
  }, []);
  return { ref, onFocus, onKeyDown };
}
