/**
 * HTTP transport (desktop + dev): the UI talks to the local API server over axios.
 * On Android this file is swapped for transport.bridge.ts (Vite alias), which calls the
 * in-process dispatcher instead — every call site keeps using request() unchanged.
 */
import axios, { AxiosError, type AxiosRequestConfig } from 'axios';
import type { ApiOk } from '@shared/types/common';
import { getRuntime } from './runtime';

export interface TransportReply<T = unknown> { status: number; body: T; networkError?: boolean }

const http = axios.create({ timeout: 20_000 });

export async function transportCall<T>(config: AxiosRequestConfig, actorToken: string): Promise<TransportReply<ApiOk<T>>> {
  try {
    const rt = getRuntime();
    const res = await http.request<ApiOk<T>>({
      ...config,
      baseURL: rt.apiBaseUrl,
      headers: {
        ...(config.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${rt.apiToken}`,
        ...(actorToken ? { 'x-actor': actorToken } : {}),
      },
    });
    return { status: res.status, body: res.data };
  } catch (e) {
    if (e instanceof AxiosError) {
      const body = e.response?.data as ApiOk<T> | undefined;
      if (e.response && body) return { status: e.response.status, body };
      return { status: 0, body: undefined as never, networkError: true };
    }
    throw e;
  }
}

/** Downloads a file from the API and hands it to the browser's save dialog (backup export). */
export async function transportDownload(url: string, actorToken: string): Promise<Blob> {
  const rt = getRuntime();
  const res = await http.get<Blob>(url, { baseURL: rt.apiBaseUrl, responseType: 'blob', timeout: 0,
    headers: { Authorization: `Bearer ${rt.apiToken}`, ...(actorToken ? { 'x-actor': actorToken } : {}) } });
  return res.data;
}

/** Sends a file's raw bytes as the request body (backup import). */
export async function transportUpload<T>(url: string, file: Blob, actorToken: string): Promise<T> {
  const rt = getRuntime();
  const res = await http.post<{ success: true; data: T }>(url, file, { baseURL: rt.apiBaseUrl,
    headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${rt.apiToken}`, ...(actorToken ? { 'x-actor': actorToken } : {}) },
    timeout: 0, maxBodyLength: Infinity });
  return res.data.data;
}

export { AxiosError };
