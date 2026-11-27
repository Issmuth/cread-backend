// @ts-check
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

/** Files that are entry points or tool configs, where a default export is the convention. */
const DEFAULT_EXPORT_OK = ['*.config.{js,ts}', 'src/main.ts', 'src/server.ts', 'src/worker.ts'];

export default defineConfig(
  globalIgnores(['dist/', 'node_modules/', 'vendor/', 'coverage/', 'src/db/migrations/']),
  js.configs.recommended,
  tseslint.configs.strict,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': ['error', { 'ts-ignore': true, 'ts-expect-error': 'allow-with-description' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      'no-restricted-syntax': [
        'error',
        { selector: 'ExportDefaultDeclaration', message: 'Use named exports; default exports are for entry points and tool configs only.' },
      ],
    },
  },
  { files: DEFAULT_EXPORT_OK, rules: { 'no-restricted-syntax': 'off' } },
);
