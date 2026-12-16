import { beforeEach, describe, expect, it } from 'vitest';
import { afterBackupOk, autoDue, DAY_MS, loadLocal, runLocalCopy, saveLocal, type AutoState } from '../src/lib/autoBackup';
import { selectLocalCopiesToDelete, LOCAL_COPY_GRACE_MS } from '../src/lib/backupRetention';

/**
 * The card tells him the copy is taken every day by itself. On the phone that used to be true only when Drive was linked,
 * because the only automatic copy was a Drive upload. These are the checks that the phone now takes its own copy, in the
 * folder Restore reads, one copy, with no Drive anywhere in the path.
 */

const NOW = new Date(2026, 11, 16, 21, 0, 0).getTime();
const base = (): AutoState => ({ dirtyAt: 0, lastOkStart: 0, lastOkAt: 0, failures: 0, nextTryAt: 0, failNoticeDay: '' });
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

function harness(over: Partial<Parameters<typeof runLocalCopy>[0]> = {}) {
  const calls: string[] = [];
  let state = base();
  const files: Array<{ name: string; createdAt: string }> = [];
  const deps: Parameters<typeof runLocalCopy>[0] = {
    now: NOW,
    load: () => state,
    save: (s) => { state = s; },
    pin: async () => { calls.push('pin'); return '1234'; },
    create: async (pin) => { calls.push(`create:${pin}`); const name = `backup-${new Date(NOW).toISOString().slice(0, 19).replace(/:/g, '-')}.msbak`; files.push({ name, createdAt: new Date(NOW).toISOString() }); return { name }; },
    list: async () => { calls.push('list'); return [...files]; },
    remove: async (name) => { calls.push(`remove:${name}`); },
    ...over,
  };
  return { calls, files, deps, state: () => state, setState: (s: AutoState) => { state = s; } };
}

describe('the phone takes its own daily copy', () => {
  it('makes one copy on a fresh device, and deletes the older ones so one copy stays', async () => {
    const h = harness();
    h.files.push({ name: 'backup-old.msbak', createdAt: iso(3 * DAY_MS) }, { name: 'backup-older.msbak', createdAt: iso(9 * DAY_MS) });
    expect(await runLocalCopy(h.deps)).toBe('made');
    expect(h.calls).toEqual(['pin', expect.stringMatching(/^create:1234$/), 'list', 'remove:backup-old.msbak', 'remove:backup-older.msbak']);
    expect(autoDue(h.state(), NOW + 60_000)).toBe(false);                 // the schedule moved
  });

  it('never asks whether Drive is linked: the copy is made with nothing connected', async () => {
    const h = harness();
    // no Drive dependency exists in this path at all; the only thing read besides the folder is the number
    expect(Object.keys(h.deps)).toEqual(['now', 'load', 'save', 'pin', 'create', 'list', 'remove']);
    expect(await runLocalCopy(h.deps)).toBe('made');
  });

  it('does nothing when a copy was already taken today', async () => {
    const h = harness();
    h.setState(afterBackupOk(base(), NOW - 3600_000, NOW - 3600_000));
    expect(await runLocalCopy(h.deps)).toBe('not-due');
    expect(h.calls).toEqual([]);
  });

  it('waits a day, and only when something changed', async () => {
    const h = harness();
    const done = afterBackupOk({ ...base(), dirtyAt: NOW - 2 * DAY_MS }, NOW - DAY_MS, NOW - DAY_MS);
    h.setState(done);
    expect(await runLocalCopy(h.deps)).toBe('not-due');                   // a day passed, nothing new
    h.setState({ ...done, dirtyAt: NOW });
    expect(await runLocalCopy({ ...h.deps, now: NOW + 1000 })).toBe('made');
  });

  it('without a number it takes nothing, and it only ever reads the number', async () => {
    const h = harness({ pin: async () => { h.calls.push('pin'); return ''; } });
    expect(await runLocalCopy(h.deps)).toBe('no-pin');
    expect(h.calls).toEqual(['pin']);                                     // no create, and no write to the number anywhere
  });

  it('a failed copy backs off instead of hammering the disk', async () => {
    const h = harness({ create: async () => { throw new Error('D2-1'); } });
    expect(await runLocalCopy(h.deps)).toBe('failed');
    expect(h.state().failures).toBe(1);
    expect(autoDue(h.state(), NOW + 60_000)).toBe(false);
    expect(autoDue(h.state(), NOW + 16 * 60_000)).toBe(true);
  });

  it('a copy written seconds ago is not deleted: it may be the one being saved right now', async () => {
    const copies = [
      { name: 'new.msbak', createdAt: new Date(NOW).toISOString() },
      { name: 'just-made.msbak', createdAt: new Date(NOW - 30_000).toISOString() },
      { name: 'yesterday.msbak', createdAt: new Date(NOW - DAY_MS).toISOString() },
    ];
    expect(selectLocalCopiesToDelete(copies, 'new.msbak', NOW)).toEqual(['yesterday.msbak']);
    expect(LOCAL_COPY_GRACE_MS).toBeGreaterThan(30_000);
  });

  it('deletes nothing when the new copy is not in the list', async () => {
    const copies = [{ name: 'a.msbak', createdAt: new Date(NOW - DAY_MS).toISOString() }];
    expect(selectLocalCopiesToDelete(copies, 'missing.msbak', NOW)).toEqual([]);
  });
});

describe('the local schedule is its own', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => store.clear(), key: () => null, length: 0,
    } as unknown as Storage;
  });

  it('a Drive upload cannot spend the phone copy schedule, and the reverse', () => {
    saveLocal({ ...base(), lastOkAt: NOW });
    expect(store.has('fm.localBackup.v1')).toBe(true);
    expect(store.has('fm.autoBackup.v1')).toBe(false);
    expect(loadLocal().lastOkAt).toBe(NOW);
  });
});
