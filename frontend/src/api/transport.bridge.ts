/**
 * Bridge transport (Android only; swapped in by the Vite alias for transport.ts).
 * Calls the in-process backend dispatcher directly — no HTTP, no server, fully offline.
 * Query params are serialized exactly like axios's paramsSerializer (brackets-free, URL-encoded).
 */
import type { AxiosRequestConfig } from 'axios';
import type { ApiOk } from '@shared/types/common';
import '@bridge/bufferPolyfill'; // must evaluate before any backend module (module-level Buffer usage)
import { handleApi, handleApiDownload, handleApiUpload, BridgeError } from '@bridge/runtime';
import { initAndroidBridge } from '@bridge/platform';

// Android bundle entry side effect: wire the Capacitor platform (SQLCipher db, SSAID, assets) into the bridge.
initAndroidBridge();
import type { TransportReply } from './transport';

function serializeParams(params: unknown): string {
  if (!params || typeof params !== 'object') return '';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (v === undefined || v === null) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

export async function transportCall<T>(config: AxiosRequestConfig, actorToken: string): Promise<TransportReply<ApiOk<T>>> {
  const method = (config.method ?? 'GET').toUpperCase();
  const path = (config.url ?? '/') + serializeParams(config.params);
  const headers: Record<string, string> = {};
  if (actorToken) headers['x-actor'] = actorToken;
  const r = await handleApi(method, path, config.data, headers).catch(rethrow);
  return { status: r.status, body: r.body as ApiOk<T> };
}

/** Backup export: the bridge returns the file bytes; the Android shell hands them to the share sheet. */
/**
 * AxiosError-compatible wrapper so client.ts's error handling works unchanged in the bridge:
 * the dispatcher's BridgeError is rethrown with the axios response shape ({status, data}).
 */
export class AxiosError extends Error {
  response?: { status: number; data: unknown };
  constructor(readonly causeErr: BridgeError) {
    super(causeErr.message);
    this.response = { status: causeErr.status, data: causeErr.body };
  }
}
const rethrow = (e: unknown): never => { throw e instanceof BridgeError ? new AxiosError(e) : e; };

export async function transportDownload(url: string, actorToken: string): Promise<Blob> {
  const headers: Record<string, string> = {};
  if (actorToken) headers['x-actor'] = actorToken;
  try {
    const r = await handleApiDownload(url, headers);
    if (r.status >= 400) throw new BridgeError(r.status, r.body);
    return new Blob([r.bytes as unknown as BlobPart], { type: 'application/octet-stream' });
  } catch (e) { return rethrow(e); }
}

/** Backup import: raw bytes straight into the dispatcher. */
export async function transportUpload<T>(url: string, file: Blob, actorToken: string): Promise<T> {
  const headers: Record<string, string> = {};
  if (actorToken) headers['x-actor'] = actorToken;
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    const r = await handleApiUpload(url, bytes, headers);
    if (r.status >= 400) throw new BridgeError(r.status, r.body);
    return (r.body as { data: T }).data;
  } catch (e) { return rethrow(e); }
}
