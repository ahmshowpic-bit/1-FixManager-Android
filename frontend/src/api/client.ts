import type { AxiosRequestConfig } from 'axios';
import type { ApiMeta } from '@shared/types/common';
import { transportCall, transportDownload, transportUpload, AxiosError } from './transport';
import { isShareCancel, saveBlob } from '@/lib/saveBlob';
import type { ApiErr } from '@shared/types/common';

/** Every failure the UI sees is an ApiError: the server's {code,message,details}, or NETWORK_ERROR when it can't be reached. */
export class ApiError extends Error {
  constructor(public readonly code: string, message: string, public readonly status: number, public readonly details?: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Who is using the program (set at the lock screen). The server checks it on every request: the lock, the technician limits, the activity log. */
let actorToken = '';
export const setActorToken = (t: string): void => { actorToken = t; };
const sessionLostListeners = new Set<() => void>();
/** Called when the server says the session is gone (program restarted, PIN changed, technician switched off): show the lock screen. */
export function onSessionLost(fn: () => void): () => void {
  sessionLostListeners.add(fn);
  return () => { sessionLostListeners.delete(fn); };
}

export interface ApiResult<T> { data: T; meta: ApiMeta }

/** Lets other parts of the app react to a successful save (e.g. the reward sounds) without touching any call site. */
export type WriteListener = (method: string, url: string, body: unknown) => void;
const writeListeners = new Set<WriteListener>();
export function onWriteSuccess(fn: WriteListener): () => void {
  writeListeners.add(fn);
  return () => { writeListeners.delete(fn); };
}

/** Unwraps the { success, data, meta } envelope; throws ApiError otherwise. */
export async function request<T>(config: AxiosRequestConfig): Promise<ApiResult<T>> {
  const res = await transportCall<T>(config, actorToken);
  if (res.networkError) throw new ApiError('NETWORK_ERROR', 'تعذّر الاتصال بخدمة البرنامج المحلية. أعد تشغيل البرنامج.', 0);
  const body = res.body as { success?: boolean; data?: T; meta?: ApiMeta; error?: { code: string; message: string; details?: unknown } } | undefined;
  if (body?.success === true) {
    const method = (config.method ?? 'GET').toUpperCase();
    if (method !== 'GET') for (const fn of writeListeners) { try { fn(method, config.url ?? '', config.data); } catch { /* a listener must never break a save */ } }
    return { data: body.data as T, meta: body.meta ?? {} };
  }
  if (body?.error) {
    const err = new ApiError(body.error.code, body.error.message, res.status, body.error.details);
    if (err.status === 401 && (err.details as { reason?: string } | undefined)?.reason === 'session') { actorToken = ''; for (const fn of sessionLostListeners) fn(); }
    throw err;
  }
  throw new ApiError('NETWORK_ERROR', 'تعذّر الاتصال بخدمة البرنامج المحلية. أعد تشغيل البرنامج.', 0);
}

/** Error body of a failed blob/raw request (the server still answers with the JSON envelope). */
async function toApiError(e: unknown): Promise<never> {
  if (e instanceof AxiosError) {
    let body = e.response?.data as unknown;
    if (body instanceof Blob) { try { body = JSON.parse(await body.text()); } catch { body = undefined; } }
    const err = (body as Partial<ApiErr> | undefined)?.error;
    if (err) throw new ApiError(err.code, err.message, e.response!.status, err.details);
    throw new ApiError('NETWORK_ERROR', 'تعذّر الاتصال بخدمة البرنامج المحلية. أعد تشغيل البرنامج.', 0);
  }
  throw e;
}

/** Downloads a file from the API (the session token is sent) and saves/shares it (platform-specific). */
export async function downloadFile(url: string, filename: string): Promise<boolean> {
  try {
    const blob = await transportDownload(url, actorToken);
    try { return await saveBlob(blob, filename); }
    catch (e) { if (!isShareCancel(e)) throw e; return false; } // cancellation is not saved
  } catch (e) { return toApiError(e); }
}

/** Sends a file's raw bytes as the request body (used to import a backup). */
export async function uploadRaw<T>(url: string, file: Blob): Promise<T> {
  try {
    return await transportUpload<T>(url, file, actorToken);
  } catch (e) { return toApiError(e); }
}
