/**
 * The repositories the Contract_Suite runs in `npm test` and so in the pre-commit gate (decision I28): all
 * 22, in four groups that Vitest runs side by side.
 */
import type { RepoName } from '@core/data/repositories';

export const CONTRACT_GROUPS: readonly (readonly RepoName[])[] = [
  ['auth', 'profile', 'settings', 'seal', 'inbox', 'league'],
  ['catalogue', 'shelf', 'reading', 'streak', 'quest', 'word'],
  ['race', 'checkpoint', 'note', 'club', 'feed'],
  ['friend', 'exchange', 'swap', 'chat', 'place'],
];
