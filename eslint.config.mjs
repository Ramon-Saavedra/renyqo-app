// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'eslint.config.mjs',
      'prisma.config.ts',
      'src/generated/**',
      '.tmp/**',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        project: [
          './tsconfig.json',
          './tsconfig.spec.json',
          './tsconfig.evals.json',
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      '@typescript-eslint/no-empty-object-type': [
        'error',
        { allowInterfaces: 'with-single-extends' },
      ],
    },
  },
  {
    files: ['**/*.spec.ts', '**/*.test.ts'],
    rules: {
      '@typescript-eslint/unbound-method': 'off',
    },
  },
  {
    files: ['scripts/cross-stack/**/*.cjs', 'test/cross-stack/**/*.cjs'],
    languageOptions: { globals: { test: 'off', expect: 'off' } },
  },
  {
    files: [
      'scripts/e2e-shards.cjs',
      'scripts/e2e-shards.test.cjs',
      'scripts/e2e-database.cjs',
      'scripts/e2e-database.test.cjs',
      'scripts/e2e-database.integration.test.cjs',
      'scripts/e2e-database-disposable.cjs',
      'scripts/fixtures/e2e-database-prisma.cjs',
      'scripts/provision-failure.cjs',
      'scripts/provision-failure.test.cjs',
      'scripts/backend-source-provenance.cjs',
      'scripts/backend-source-provenance.test.cjs',
      'scripts/local-runtime/**/*.cjs',
      'scripts/cross-stack/**/*.cjs',
      'infra/cross-stack/*.cjs',
      'test/cross-stack/**/*.cjs',
    ],
    extends: [tseslint.configs.disableTypeChecked],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
);
