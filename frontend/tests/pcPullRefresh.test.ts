import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { refreshAllQueries, registerQueryClient } from '../src/lib/queryClient';

/**
 * Applying a pulled computer backup happens on the live connection, so the app must NOT reload: every screen re-reads
 * the replaced data in place. These two checks pin that: the refresh reaches the registered client, and the pull path
 * never touches `window.location` (in this node environment that call would throw, which is the point).
 */
describe('refreshAllQueries', () => {
  it('re-reads every query of the registered client', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(['dashboard'], { repairs: 3 });
    client.setQueryData(['settings', 'backups'], [{ name: 'backup-a.msbak' }]);
    registerQueryClient(client);
    await refreshAllQueries();
    expect(client.getQueryCache().getAll().every((q) => q.state.isInvalidated)).toBe(true);
  });
});

describe('state written by an older build', () => {
  it('does not wait out the six-hour gap, so a file held but never applied is applied on the first open', async () => {
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); }, clear: () => store.clear(), key: () => null, length: 0,
    } as Storage;
    localStorage.setItem('fm.pcPull.v1', JSON.stringify({ on: true, lastTryAt: Date.now(), lastAdded: 'backup-a.msbak', newestPcAt: 1, lastApplied: '', safetyCopy: '' }));
    vi.resetModules();
    const job = await import('../src/lib/pcPullJob');
    const s = job.loadPull();
    expect(s.on).toBe(true);
    expect(s.lastTryAt).toBe(0);          // the first check of this build is due at once
    expect(s.pulled).toEqual([]);         // nothing is claimed as applied
  });
});

describe('pullNow applies in place', () => {
  beforeEach(() => {
    vi.resetModules();
    // the switch state lives in localStorage; this node environment has none
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); }, clear: () => store.clear(), key: () => null, length: 0,
    } as Storage;
  });

  it('refreshes the screens and never reloads the app', async () => {
    const refresh = vi.fn(async () => undefined);
    const apply = vi.fn(async () => ({ name: 'backup-pulled.msbak', size: 10, createdAt: '2026-12-13T15:44:18.000Z' }));
    vi.doMock('../src/lib/queryClient', () => ({ refreshAllQueries: refresh, registerQueryClient: vi.fn() }));
    vi.doMock('../src/lib/secretStore', () => ({ SecretStore: { set: async () => undefined, get: async () => '1234', has: async () => true, clear: async () => undefined } }));
    vi.doMock('../src/lib/driveJob', () => ({ driveJobBusy: () => false }));
    vi.doMock('../src/lib/driveBackup', () => ({
      DriveBackup: {
        status: async () => ({ connected: true }),
        list: async () => ({ files: [{ id: 'pc-1', name: 'pc-backup-2026-12-13T15-50-00.msbak', localName: 'backup-2026-12-13T15-50-00.msbak', platform: 'pc', format: 'msbak-v1', size: 10, createdTime: '2026-12-13T15:50:00.000Z' }] }),
        download: async () => ({ cachePath: 'drive-restore.msbak' }),
      },
      readDownloaded: async () => new Uint8Array(10),
    }));
    vi.doMock('@capacitor/filesystem', () => ({ Directory: { Cache: 'CACHE' }, Filesystem: { deleteFile: async () => undefined } }));
    vi.doMock('../src/api/settings', () => ({
      settingsApi: {
        backups: async () => [],
        importFile: async () => ({ name: 'backup-2026-12-13T15-44-18.msbak' }),
        verify: async () => ({ createdAt: '2026-12-13T15:44:18.000Z', dbBytes: 10 }),
        same: async () => ({ same: false, tables: 3 }),
        createBackup: apply,
        restore: async () => ({ staged: true, name: 'backup-2026-12-13T15-44-18.msbak' }),
      },
    }));
    vi.doMock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

    const job = await import('../src/lib/pcPullJob');
    await job.enablePull('1234');
    const event = await job.pullNow(() => undefined);
    expect(event?.kind).toBe('applied');
    expect(apply).toHaveBeenCalledTimes(1);      // the safety copy, taken before the restore
    expect(refresh).toHaveBeenCalledTimes(1);    // screens re-read the replaced data
    expect((globalThis as { window?: unknown }).window).toBeUndefined();   // nothing could have reloaded a window
  });
});
