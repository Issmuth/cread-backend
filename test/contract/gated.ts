/**
 * The repositories whose contract cases run in `npm test` and so in the pre-commit gate (decision I28):
 * each joins when its service is served and its Demo_Seed rows exist. Task 12 checks that all 22 are here.
 */
import type { RepoName } from '@core/data/repositories';

export const GATED_REPOS: readonly RepoName[] = [];
