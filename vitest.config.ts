import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const core = fileURLToPath(new URL('./vendor/cread/src/', import.meta.url));

export default defineConfig({
  // one tsconfig for every file, vendored ones included: theirs extends Expo's base, which is not installed here
  tsconfig: './tsconfig.json',
  resolve: {
    // the same aliases as tsconfig.json: `@core/*` for backend code, `@/*` inside the vendored app files
    alias: [
      { find: /^@core\//, replacement: core },
      { find: /^@\//, replacement: core },
    ],
  },
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    // each file opens its own in-process PostgreSQL; PGlite starts in about a second
    testTimeout: 20_000,
    hookTimeout: 60_000,
    environment: 'node',
  },
});
