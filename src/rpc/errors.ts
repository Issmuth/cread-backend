/**
 * The error model of the RPC_Routes (Requirement 5): the five Repository_Contract codes and their HTTP
 * statuses. Services throw the Shared_Core's `RepoError`; anything else is an unexpected failure, logged
 * with its stack and answered as `unavailable` with status 500 (5.2).
 */
import { RepoError, isRepoError } from '@core/data/repositories/errors';
import type { RepoErrorCode } from '@core/domain';

export { RepoError, isRepoError };

export const STATUS_OF: Readonly<Record<RepoErrorCode, 400 | 404 | 409 | 429 | 503>> = {
  invalid_input: 400,
  not_found: 404,
  conflict: 409,
  limit_reached: 429,
  unavailable: 503,
};

export interface ErrorBody {
  readonly ok: false;
  readonly error: { readonly code: RepoErrorCode; readonly message: string; readonly path?: string };
}

export function errorBody(code: RepoErrorCode, message: string, path?: string): ErrorBody {
  return { ok: false, error: { code, message, ...(path === undefined ? {} : { path }) } };
}

/** PostgreSQL's codes for a transaction that lost a race and can be retried. */
const RETRYABLE_SQL_STATES = new Set(['40001', '40P01']);

/**
 * True for a deadlock or serialization failure, found on the error or along its `cause` chain: Drizzle
 * throws a `DrizzleQueryError` whose `cause` is the driver's error carrying the SQL state, so checking
 * only the outer error let real deadlocks through as 500s (found on a device: markFinished racing
 * savePosition on the book's last page).
 */
export function isRetryableConflict(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && RETRYABLE_SQL_STATES.has(code)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
