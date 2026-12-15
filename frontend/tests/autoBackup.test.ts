import { describe, expect, it } from 'vitest';
import { selectToDelete } from '../src/lib/backupRetention';
import { afterBackupFail, afterBackupOk, autoDue, DAY_MS, failNoticeAllowed, retryGap } from '../src/lib/autoBackup';

const iso = (d: Date) => d.toISOString();
const NOW = new Date(2026, 10, 28, 15, 0, 0).getTime();
const at = (daysAgo: number, hour = 10) => iso(new Date(2026, 10, 28 - daysAgo, hour, 0, 0));

describe('retention: one phone copy, replaced every day', () => {
  it('keeps only the copy just uploaded and deletes every older android copy', () => {
    const files = [{ id: 'a', createdTime: at(0, 14) }, { id: 'b', createdTime: at(0, 9) }, { id: 'c', createdTime: at(1) }, { id: 'd', createdTime: at(6) }];
    expect(selectToDelete(files, NOW, 'a').sort()).toEqual(['b', 'c', 'd']);
  });
  it('never touches PC files and always keeps the file just uploaded', () => {
    const files = [{ id: 'pc1', createdTime: at(30), platform: 'pc' }, { id: 'pc2', createdTime: at(31), platform: 'pc' }, { id: 'x', createdTime: at(0, 9) }, { id: 'y', createdTime: at(1) }, { id: 'new', createdTime: at(5) }];
    const del = selectToDelete(files, NOW, 'new');
    expect(del).toEqual(['x', 'y']); expect(del).not.toContain('pc1'); expect(del).not.toContain('pc2');
  });
  it('deletes nothing when the uploaded file is not confirmed in the list', () => {
    const files = [{ id: 'x', createdTime: at(0, 9) }, { id: 'y', createdTime: at(1) }, { id: 'z', createdTime: at(2) }];
    expect(selectToDelete(files, NOW)).toEqual([]); expect(selectToDelete(files, NOW, 'missing')).toEqual([]);
  });
});

describe('daily-if-changed rule', () => {
  const base = { dirtyAt: 0, lastOkStart: 0, lastOkAt: 0, failures: 0, nextTryAt: 0, failNoticeDay: '' };
  it('is due the first time and after a day with changes; not without changes or before a day', () => {
    expect(autoDue(base, NOW)).toBe(true);
    const ok = afterBackupOk({ ...base, dirtyAt: NOW - 1000 }, NOW - 500, NOW);
    expect(autoDue(ok, NOW + 2 * DAY_MS)).toBe(false);                               // no change since: no upload
    expect(autoDue({ ...ok, dirtyAt: NOW + 10 }, NOW + 3600_000)).toBe(false);       // changed, but not a day yet
    expect(autoDue({ ...ok, dirtyAt: NOW + 10 }, NOW + DAY_MS + 1)).toBe(true);
  });
  it('backs off after failures and says so once per day for automatic runs', () => {
    expect(retryGap(1)).toBe(15 * 60_000); expect(retryGap(2)).toBe(30 * 60_000); expect(retryGap(5)).toBe(3600_000);
    const f = afterBackupFail(base, NOW); expect(autoDue(f, NOW + 60_000)).toBe(false); expect(autoDue(f, NOW + 16 * 60_000)).toBe(true);
    const g1 = failNoticeAllowed(base, NOW, true); expect(g1.allowed).toBe(true);
    expect(failNoticeAllowed(g1.next, NOW + 3600_000, true).allowed).toBe(false);
    expect(failNoticeAllowed(g1.next, NOW + 3600_000, false).allowed).toBe(true);
  });
});
