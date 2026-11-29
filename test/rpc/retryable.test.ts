import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, it } from 'vitest';

import { isRetryableConflict } from '../../src/rpc/errors';

const pgError = (code: string) => Object.assign(new Error('pg'), { code });

describe('isRetryableConflict (Requirement 12.3)', () => {
  it('retries a deadlock or serialization failure, bare or wrapped by Drizzle', () => {
    expect(isRetryableConflict(pgError('40P01'))).toBe(true);
    expect(isRetryableConflict(pgError('40001'))).toBe(true);
    // what a real deadlock looks like through Drizzle: the SQL state is on the cause
    expect(isRetryableConflict(new DrizzleQueryError('update "reading_states" …', [], pgError('40P01')))).toBe(true);
  });

  it('does not retry other failures', () => {
    expect(isRetryableConflict(pgError('23505'))).toBe(false);
    expect(isRetryableConflict(new DrizzleQueryError('insert …', [], pgError('23505')))).toBe(false);
    expect(isRetryableConflict(new Error('plain'))).toBe(false);
    expect(isRetryableConflict(null)).toBe(false);
  });
});
