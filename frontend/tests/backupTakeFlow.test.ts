import { describe, expect, it } from 'vitest';
import { takeOnce } from '../src/modules/settings/components/backupTake';

/** One press of «اعمل نسخة» must leave exactly one copy behind — including the very first press on a fresh install. */
const ports = (over: Partial<Parameters<typeof takeOnce>[0]> = {}) => {
  const calls: string[] = [];
  const base: Parameters<typeof takeOnce>[0] = {
    storedPin: async () => null,
    askPin: async () => { calls.push('ask'); return '1234'; },
    savePin: async (pin) => { calls.push(`save:${pin}`); },
    create: async (pin) => { calls.push(`create:${pin}`); return { name: 'backup-2026-12-16T21-05-33.msbak' }; },
    saveOut: async (created) => { calls.push(`saveOut:${created.name}`); return true; },
  };
  return { calls, p: { ...base, ...over } };
};

describe('one press, one copy', () => {
  it('a first-ever press asks for the number, saves it, and still writes the copy', async () => {
    const { calls, p } = ports();
    const r = await takeOnce(p);
    expect(r).toEqual({ made: true, name: 'backup-2026-12-16T21-05-33.msbak', saved: true });
    expect(calls).toEqual(['ask', 'save:1234', 'create:1234', 'saveOut:backup-2026-12-16T21-05-33.msbak']);
    expect(calls.filter((c) => c.startsWith('create:')).length).toBe(1);   // never two copies from one press
  });

  it('with the number already saved it writes the copy without asking again', async () => {
    const { calls, p } = ports({ storedPin: async () => '9876' });
    const r = await takeOnce(p);
    expect(r.made).toBe(true);
    expect(calls).toEqual(['create:9876', 'saveOut:backup-2026-12-16T21-05-33.msbak']);
  });

  it('backing out of the number leaves nothing behind and says so', async () => {
    const { calls, p } = ports({ askPin: async () => null });
    const r = await takeOnce(p);
    expect(r).toEqual({ made: false, reason: 'cancelled' });
    expect(calls).toEqual([]);                                            // no create, no save, no saveOut
  });

  it('a refused copy is reported, and the save is not attempted', async () => {
    const { calls, p } = ports({ create: async () => { calls.push('create'); throw new Error('تعذر إنشاء النسخة: نسخ السجلات (D2-1).'); } });
    const r = await takeOnce(p);
    expect(r.made).toBe(false);
    expect(r.made === false && r.reason).toBe('failed');
    expect(r.made === false && r.error?.message).toContain('D2-1');
    expect(calls).not.toContain('saveOut');
  });

  it('cancelling the Save-to-Files picker keeps the copy that was already written', async () => {
    const { p } = ports({ saveOut: async () => false });
    expect(await takeOnce(p)).toEqual({ made: true, name: 'backup-2026-12-16T21-05-33.msbak', saved: false });
  });

  it('a broken picker is not a failed copy either', async () => {
    const { p } = ports({ saveOut: async () => { throw new Error('no picker'); } });
    expect(await takeOnce(p)).toEqual({ made: true, name: 'backup-2026-12-16T21-05-33.msbak', saved: false });
  });
});
