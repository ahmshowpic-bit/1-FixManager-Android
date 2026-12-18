import { useEffect, useRef, useState } from 'react';
import { nextLoadingProgress } from '@/lib/loadingProgress';
import './loading-bar.css';

/** Normal determinate loading bar: fills once from the inline start (right in RTL),
 *  monotonically, with no back-and-forth oscillation. */
export function LoadingBar({ className = '' }: { className?: string }) {
  const [progress, setProgress] = useState(4);
  const started = useRef(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => {
      setProgress((previous) => nextLoadingProgress(previous, Date.now() - started.current));
    }, 100);
    return () => window.clearInterval(timer);
  }, []);
  return <div className={`loading-bar ${className}`} role="progressbar" aria-valuemin={0} aria-valuemax={100}
    aria-valuenow={Math.round(progress)} aria-label="جارٍ التحميل">
    <i style={{ width: `${progress}%` }} />
  </div>;
}
