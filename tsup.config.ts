import { defineConfig } from 'tsup';

/**
 * One ESM bundle for both roles. esbuild resolves the `@core/*` and `@/*` aliases from tsconfig.json,
 * so the Shared_Core is compiled in; npm dependencies stay external and come from node_modules.
 */
export default defineConfig({
  entry: ['src/main.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  tsconfig: 'tsconfig.json',
  sourcemap: true,
  clean: true,
  splitting: false,
});
