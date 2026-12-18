import { MutationCache, QueryClient } from '@tanstack/react-query';
import { customerError } from '@/lib/customerMessage';
import { toast } from 'sonner';
import { ApiError, onWriteSuccess, onSessionLost } from '@/api/client';
import { PERSONAL_ANDROID } from '@/lib/personalEdition';
import { affectedCacheRoots, isPrivateCache } from './cachePolicy';

/**
 * The app talks only to its own local server (127.0.0.1), never to the internet, so "no internet" must change nothing.
 * React Query's default `networkMode: 'online'` PAUSES every query and every save while the browser engine says it is offline
 * (no Wi-Fi, a cable out, a router without internet): nothing is requested, no error is shown, the screen just waits forever.
 * `'always'` turns that off: requests go out regardless, and a real failure still shows its real error.
 */
/** The one live client, so work that happens outside React (a pulled backup being applied) can refresh every screen. */
let active: QueryClient | null = null;
export const registerQueryClient = (c: QueryClient): void => { active = c; };
/** Re-reads everything on screen from the (just replaced) database, without reloading the app. */
export const refreshAllQueries = async (): Promise<void> => { if (active) await active.invalidateQueries(); };

export function createQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        networkMode: 'always',
        // never retry a request the server understood and refused (4xx); one retry for a hiccup
        retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 1,
        refetchOnWindowFocus: false, staleTime: PERSONAL_ANDROID ? 60_000 : 5_000,
        gcTime: PERSONAL_ANDROID ? 30 * 60_000 : 5 * 60_000,
      },
      mutations: { networkMode: 'always' },
    },
    // One place shows every failed write — unless the mutation already shows its own error.
    // React Query calls BOTH handlers, which used to stack two identical toasts for one failure.
    // The toast id also collapses repeats of the same message into a single notice.
    mutationCache: new MutationCache({
      onError: (e, _variables, _context, mutation) => {
        if (mutation.options.onError) return;
        const message = customerError(e, 'حدث خطأ غير متوقع. حاول مرة أخرى.');
        toast.error(message, { id: `error:${message}` });
      },
    }),
  });
  if (PERSONAL_ANDROID) {
    const forgetPrivate = () => { void client.cancelQueries({predicate: q => isPrivateCache(q.queryKey)}); client.removeQueries({predicate: q => isPrivateCache(q.queryKey)}); };
    onSessionLost(forgetPrivate);
    onWriteSuccess((_method, url) => {
      if (/^\/settings\/auth\/(login|logout|guest)$/.test(url) || /\/restore$/.test(url)) forgetPrivate();
      for (const root of affectedCacheRoots(url)) void client.invalidateQueries({queryKey:[root]});
    });
  }
  return client;
}
