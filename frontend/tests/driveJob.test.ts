import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  backup: vi.fn(), reconcile: vi.fn(), clear: vi.fn(), list: vi.fn(), remove: vi.fn(), status: vi.fn(), create: vi.fn(),
  store: new Map<string, string>(), features: null as string[] | null,
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/api/settings', () => ({ settingsApi: { createBackup: h.create } }));
vi.mock('@/api/license', () => ({ licenseApi: { status: async () => ({ state: 'active', features: h.features }) } }));
vi.mock('@/lib/driveBackup', () => ({
  DriveBackup: { backup: h.backup, reconcile: h.reconcile, clearNotification: h.clear, list: h.list, remove: h.remove, status: h.status, addListener: async () => ({ remove: () => {} }) },
  driveErrorMessage: () => 'لا يوجد اتصال.',
}));
(globalThis as any).localStorage = {
  getItem: (k: string) => h.store.get(k) ?? null, setItem: (k: string, v: string) => void h.store.set(k, v), removeItem: (k: string) => void h.store.delete(k),
};

import { dismissDriveJob, getDriveJob, resumeDriveBackup, startDriveBackup } from '@/lib/driveJob';
const tick = () => new Promise((r) => setTimeout(r, 10));

describe('driveJob', () => {
  beforeEach(() => { h.features = null; h.store.clear(); h.backup.mockReset(); h.create.mockReset(); h.status.mockReset(); h.reconcile.mockReset(); h.clear.mockReset(); h.clear.mockResolvedValue(undefined); h.list.mockReset(); h.remove.mockReset(); h.list.mockResolvedValue({ files: [] }); h.reconcile.mockResolvedValue({ local: true, found: false }); dismissDriveJob(); });
  it('succeeds and clears the pending marker', async () => {
    h.create.mockResolvedValue({ name: 'a.msbak' }); h.backup.mockResolvedValue({});
    const done = vi.fn();
    expect(startDriveBackup('1234', done)).toBe(true);
    await tick();
    expect(getDriveJob().phase).toBe('idle');
    expect(h.store.has('fm-drive-pending')).toBe(false);
    expect(done).toHaveBeenCalled();
  });
  it('reports the reason on failure', async () => {
    h.create.mockResolvedValue({ name: 'a.msbak' }); h.backup.mockRejectedValue(new Error('x'));
    startDriveBackup('1234', () => {});
    await tick();
    const s = getDriveJob();
    expect(s.phase).toBe('error');
    expect((s as any).message).toContain('لا يوجد اتصال.');
  });
  it('resumes an interrupted upload once', async () => {
    h.store.set('fm-drive-pending', 'b.msbak'); h.status.mockResolvedValue({ connected: true }); h.backup.mockResolvedValue({});
    await resumeDriveBackup(() => {});
    expect(h.backup).toHaveBeenCalledWith(expect.objectContaining({ name: 'b.msbak' }));
    expect(h.store.has('fm-drive-pending')).toBe(false);
    await resumeDriveBackup(() => {});
    expect(h.backup).toHaveBeenCalledTimes(1);
  });
  it('finishes without re-uploading when the cut-off upload already landed on Drive', async () => {
    h.store.set('fm-drive-pending', 'c.msbak'); h.status.mockResolvedValue({ connected: true }); h.reconcile.mockResolvedValue({ local: true, found: true, id: 'x' });
    const done = vi.fn();
    await resumeDriveBackup(done);
    expect(h.backup).not.toHaveBeenCalled();
    expect(h.clear).toHaveBeenCalled();
    expect(getDriveJob().phase).toBe('idle');
    expect(h.store.has('fm-drive-pending')).toBe(false);
    expect(done).toHaveBeenCalled();
  });
  it('does nothing when the backup feature is locked', async () => {
    h.features = ['sync'];
    h.store.set('fm-drive-pending', 'd.msbak'); h.status.mockResolvedValue({ connected: true });
    await resumeDriveBackup(() => {});
    startDriveBackup('1234', () => {});
    await tick();
    expect(h.backup).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
    expect(getDriveJob().phase).toBe('idle');
  });
  it('clears a stale progress notification when no job is pending', async () => {
    await resumeDriveBackup(() => {});
    expect(h.clear).toHaveBeenCalled();
    expect(h.backup).not.toHaveBeenCalled();
  });
});
