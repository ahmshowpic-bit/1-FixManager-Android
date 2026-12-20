import { describe, expect, it } from 'vitest';
import { LOADING_CAP, nextLoadingProgress } from '../src/lib/loadingProgress';

describe('loading progress', () => {
  it('fills monotonically once, never oscillates or goes backwards', () => {
    let progress = 4;
    const seen: number[] = [progress];
    for (let elapsed = 0; elapsed <= 10000; elapsed += 100) {
      progress = nextLoadingProgress(progress, elapsed);
      seen.push(progress);
    }
    for (let i = 1; i < seen.length; i++) expect(seen[i] ?? 0).toBeGreaterThanOrEqual(seen[i - 1] ?? 0);
    expect(progress).toBeLessThanOrEqual(LOADING_CAP);
    expect(progress).toBeGreaterThan(90);
  });

  it('never decreases even if elapsed resets', () => {
    expect(nextLoadingProgress(80, 0)).toBe(80);
  });
});
