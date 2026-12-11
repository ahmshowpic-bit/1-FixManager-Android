import { useEffect, useState } from 'react';

export interface ViewportInfo { height: number; offsetTop: number; keyboardOpen: boolean }
const read = (base: number): ViewportInfo => {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  const height = Math.round(vv?.height ?? window.innerHeight);
  const offsetTop = Math.round(vv?.offsetTop ?? 0);
  return { height, offsetTop, keyboardOpen: base - height > 120 };
};

/**
 * The area that is really visible. On the phone the shell already shrinks the web view when the keyboard opens
 * (window.innerHeight changes), and visualViewport covers the case where it does not. Either way `height` is what a
 * full-screen sheet must use, and `keyboardOpen` says the screen lost a big part of its height to the keyboard.
 */
export function useKeyboardViewport(): ViewportInfo {
  const [base, setBase] = useState(() => (typeof window === 'undefined' ? 0 : Math.max(window.innerHeight, window.visualViewport?.height ?? 0)));
  const [info, setInfo] = useState<ViewportInfo>(() => read(base));
  useEffect(() => {
    let b = base;
    const update = () => {
      const h = Math.max(window.innerHeight, window.visualViewport?.height ?? 0);
      // a taller screen than ever seen = new baseline (rotation, no keyboard)
      if (h > b) { b = h; setBase(h); }
      setInfo(read(b));
    };
    const vv = window.visualViewport;
    window.addEventListener('resize', update); vv?.addEventListener('resize', update); vv?.addEventListener('scroll', update);
    update();
    return () => { window.removeEventListener('resize', update); vv?.removeEventListener('resize', update); vv?.removeEventListener('scroll', update); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return info;
}
