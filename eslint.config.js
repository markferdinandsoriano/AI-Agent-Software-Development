import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/.next-e2e/**',
      '**/src/generated/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/next-env.d.ts',
      // The project template agents start from: its own tooling, never linted or built with the monorepo's.
      'packages/git-provider/template/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.strict,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // A cheap syntactic hint, not the guard: an interactive transaction owns one pg connection, so statements on it
      // must not overlap (pg@8 queues them with a deprecation warning; pg@9 drops the queueing). It flags, inside a
      // Promise.all/allSettled/any/race call, a member access on a variable named `tx` (`tx.agent.findMany(...)`) and
      // `tx` passed as a call argument (`load(tx, id)`). It cannot see a transaction client under another name, held
      // in a closure, or awaited concurrently without Promise.*. The real net is the vitest setup file
      // `@aico/test-support/no-concurrent-pg-queries`, which fails any test during which pg warns; the database adapter
      // also queues a transaction's statements (packages/database/src/index.ts). A root client (`db`, `prisma`) may run
      // reads concurrently, each on its own pooled connection: use `readAll` (apps/api/src/lib/queries.ts) when the
      // client may be either.
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='Promise'][callee.property.name=/^(all|allSettled|any|race)$/] MemberExpression[object.name='tx']",
          message:
            'Transaction client `tx` used inside Promise.all/allSettled/any/race: run its queries one after another (one transaction owns one connection), or use readAll.',
        },
        {
          selector:
            "CallExpression[callee.object.name='Promise'][callee.property.name=/^(all|allSettled|any|race)$/] :matches(CallExpression, NewExpression) > Identifier.arguments[name='tx']",
          message:
            'Transaction client `tx` passed to a call inside Promise.all/allSettled/any/race: run its queries one after another (one transaction owns one connection), or use readAll.',
        },
      ],
    },
  },
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/test/**', '**/e2e/**'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    files: ['apps/web/**/*.tsx', 'packages/ui/**/*.tsx'],
    ...jsxA11y.flatConfigs.recommended,
    languageOptions: {
      ...jsxA11y.flatConfigs.recommended.languageOptions,
      globals: { ...globals.browser },
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}', 'packages/ui/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
);
