import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    '**/build/',
    '**/coverage/',
    '**/test-results/',
    '**/playwright-report/',
    '**/blob-report/',
    '**/.next/',
    'docs/',
    '**/routeTree.gen.ts',
  ]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: [
      'apps/spreadsheet/**/*.{ts,tsx}',
      'apps/doc/**/*.{ts,tsx}',
      'apps/suite/**/*.{ts,tsx}',
      'packages/ui/**/*.{ts,tsx}',
    ],
    extends: [reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
  },
  {
    // Route files must export a `Route` object; the TanStack Router Vite plugin handles their HMR.
    files: [
      'apps/spreadsheet/src/routes/**/*.tsx',
      'apps/doc/src/routes/**/*.tsx',
      'apps/suite/src/routes/**/*.tsx',
    ],
    rules: {
      'react-refresh/only-export-components': 'off',
    },
  },
  prettier,
);
