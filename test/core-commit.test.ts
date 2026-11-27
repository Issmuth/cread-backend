import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import { CORE_COMMIT } from '../src/shared/coreCommit';

describe('the recorded Shared_Core commit (Requirement 2.4)', () => {
  it('is the commit vendor/cread is pinned to (run `npm run core:pin` after moving the pin)', () => {
    const pinned = execFileSync('git', ['-C', 'vendor/cread', 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    expect(CORE_COMMIT).toBe(pinned);
  });
});
