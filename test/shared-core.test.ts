import { describe, expect, it } from 'vitest';

import { REPO_METHODS, REPO_NAMES } from '@core/data/repositories/contract/methods';
import type { StreakState } from '@core/domain';
import { computeStreak } from '@core/engines/streak';

describe('Shared_Core bridge', () => {
  it('runs an engine from the app', () => {
    const state: StreakState = { lit: ['2027-04-11', '2027-04-12', '2027-04-13'], frozen: [], freezes: 0, longest: 3, xpBalance: 0 };
    expect(computeStreak(state, new Date(2027, 3, 13, 9, 41).getTime()).current).toBe(3);
  });

  it('reads the repository contract: 22 repositories', () => {
    expect(REPO_NAMES).toHaveLength(22);
    expect(Object.keys(REPO_METHODS.streak)).toEqual(['getStreak', 'spendFreeze', 'buyFreeze', 'friendStreak']);
  });
});
