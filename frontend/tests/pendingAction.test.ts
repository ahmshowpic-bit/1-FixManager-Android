import { describe, expect, it } from 'vitest';
import { runPending } from '../src/lib/pendingAction';

// «جارٍ الربط…» stayed on the button after a link that had already succeeded (the toast with the uid was on screen), because
// the handler was still awaiting `invalidateQueries` — a refresh that had not settled. The pending flag belongs to the action.
describe('a button\'s pending state', () => {
  it('comes down when the action returns, even though the refresh never settles', async () => {
    const seen: boolean[] = [];
    const setPending = (on: boolean): void => { seen.push(on); };
    let refreshStarted = false;
    const never = new Promise<void>(() => { /* never settles, like a bridge request with no answer */ });
    const done = runPending(setPending, async () => { /* the link itself */ }, () => { refreshStarted = true; return never; });
    await done;
    expect(seen).toEqual([true, false]);
    expect(refreshStarted).toBe(true);
  });

  it('comes down when the action throws, and the refresh still starts', async () => {
    const seen: boolean[] = [];
    let refreshed = false;
    await runPending((on) => seen.push(on), async () => { throw new Error('cancelled'); }, () => { refreshed = true; })
      .catch(() => undefined);
    expect(seen).toEqual([true, false]);
    expect(refreshed).toBe(true);
  });

  it('waits for the action itself, so a slow copy keeps the button busy while it runs', async () => {
    const seen: boolean[] = [];
    let release: () => void = () => undefined;
    const slow = new Promise<void>((r) => { release = r; });
    const p = runPending((on) => seen.push(on), () => slow);
    expect(seen).toEqual([true]);
    release();
    await p;
    expect(seen).toEqual([true, false]);
  });
});
