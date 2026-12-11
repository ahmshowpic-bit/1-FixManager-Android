import { PhoneFeatures, phoneAvailable } from './phoneFeatures';
export type HapticKind = 'notice' | 'error';
let enabled = true;
export function setHapticsEnabled(value: boolean): void { enabled = value; }
export function appHaptic(kind: HapticKind): void {
  if (phoneAvailable && enabled && document.visibilityState === 'visible') void PhoneFeatures.haptic({kind}).catch(() => {});
}
/** Event-only feedback. No field values, key text or error text goes to the native plugin. */
export function installAppHaptics(root: Document = document, emit: (kind:HapticKind)=>void = appHaptic): () => void {
  const last = {notice: -Infinity, error: -Infinity};
  const pulse = (kind:HapticKind) => {const now=performance.now();if(now-last[kind]<500)return;last[kind]=now;emit(kind);};
  const seen=new WeakMap<Element,string>();
  const scan=(initial=false)=>{
    root.querySelectorAll('[data-sonner-toast], [role="alert"]').forEach(el=>{
      const text=el.textContent?.trim()??'';const signature=`${el.getAttribute('data-type')??''}:${text}`;const before=seen.get(el);seen.set(el,signature);
      if(initial||!text||before===signature||el.closest('[aria-hidden="true"]')||getComputedStyle(el).visibility==='hidden')return;
      const type=el.getAttribute('data-type');
      if(type==='loading')return;
      pulse(type==='error'||(!el.hasAttribute('data-sonner-toast')&&!el.closest('[data-sonner-toast]'))?'error':'notice');
    });
  };
  scan(true);let queued=false;
  const observer=new MutationObserver(()=>{if(queued)return;queued=true;queueMicrotask(()=>{queued=false;scan();});});
  observer.observe(root.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['data-type']});
  return ()=>{observer.disconnect();};
}
