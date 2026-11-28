import { defineConfig } from 'tsup';

/**
 * The operator's tools, bundled like the service (tsup.config.ts) before they run. Run straight with tsx,
 * a tool reaching the Shared_Core would load `vendor/cread` as CommonJS (its package.json has no
 * `"type": "module"`) and fail on its re-exports; bundled, the aliases resolve and the code is ESM.
 */
export default defineConfig({
  entry: { ingest: 'tools/ingest/main.ts', 'seed-demo': 'tools/seed/demo.ts', loadtest: 'tools/loadtest/main.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist-tools',
  tsconfig: 'tsconfig.json',
  sourcemap: true,
  clean: true,
  splitting: false,
});
