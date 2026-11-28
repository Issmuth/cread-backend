// @ts-check
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

/** Files that are entry points or tool configs, where a default export is the convention. */
// the uploads edge Worker is a Cloudflare entry point, which the platform reads as the default export
const DEFAULT_EXPORT_OK = ['*.config.{js,ts}', 'src/main.ts', 'src/server.ts', 'src/worker.ts', 'tools/cdn/uploadsWorker.ts'];

export default defineConfig(
  globalIgnores(['dist/', 'dist-tools/', 'node_modules/', 'vendor/', 'coverage/', 'src/db/migrations/']),
  js.configs.recommended,
  tseslint.configs.strict,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': ['error', { 'ts-ignore': true, 'ts-expect-error': 'allow-with-description' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      // a leading underscore marks a deliberately unused name (a parameter, or a field left out of a rest copy)
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
      'no-restricted-syntax': [
        'error',
        { selector: 'ExportDefaultDeclaration', message: 'Use named exports; default exports are for entry points and tool configs only.' },
      ],
      // The Shared_Core is reached only through `@core/domain`, `@core/engines/*` and the repository
      // contract (Requirement 2.2); `@/` is the app's alias for its own files, never for backend code.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@core/(?!domain(/|$)|engines/|data/repositories(/|$))',
              message: 'Import the Shared_Core only from @core/domain, @core/engines/* or @core/data/repositories.',
            },
            { regex: '^@/', message: '`@/` is the app alias inside vendor/cread; backend code uses @core/* or relative paths.' },
            { regex: '(^|/)vendor/', message: 'Reach the Shared_Core through the @core alias, not a path into vendor/.' },
          ],
        },
      ],
    },
  },
  { files: DEFAULT_EXPORT_OK, rules: { 'no-restricted-syntax': 'off' } },
  // The contract runner alone drives the app's Client_Adapter (task 5.3); it is test code, never served
  {
    files: ['test/contract/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@core/(?!domain(/|$)|engines/|data/repositories(/|$)|data/http$)',
              message: 'The contract runner may also import @core/data/http, the Client_Adapter.',
            },
            { regex: '^@/', message: '`@/` is the app alias inside vendor/cread.' },
            { regex: '(^|/)vendor/', message: 'Reach the Shared_Core through the @core alias.' },
          ],
        },
      ],
    },
  },
);
