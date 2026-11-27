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

export function isRetryableConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && RETRYABLE_SQL_STATES.has(code);
}
