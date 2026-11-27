/**
 * Records the vendored Shared_Core commit in src/shared/coreCommit.ts (Requirement 2.4), so the
 * built image can report it without git. Run after moving the vendor/cread pin:
 *
 *   git -C vendor/cread checkout <commit> && npm run core:pin
 *
 * test/core-commit.test.ts fails while the file and the submodule disagree.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const commit = execFileSync('git', ['-C', 'vendor/cread', 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`Not a commit: ${commit}`);

writeFileSync(
  'src/shared/coreCommit.ts',
  `/** The Shared_Core commit vendor/cread is pinned to. Written by \`npm run core:pin\`; do not edit. */
export const CORE_COMMIT = '${commit}';
`,
);
process.stdout.write(`src/shared/coreCommit.ts -> ${commit}\n`);
