import js from '@eslint/js';
import lexical from '@lexical/eslint-plugin';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist/',
      '.wrangler/',
      'node_modules/',
      'playwright-report/',
      'test-results/',
      'src/worker/worker-configuration.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/client/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['scripts/**/*.mjs', '*.config.{js,ts}', 'e2e/**/*.ts'],
    languageOptions: { globals: globals.node },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // configExtension(YCollabExtension, {doc, ...}) without onYStatus compiles
    // (an extension's config is partial) and throws when the editor is built.
    plugins: { '@lexical': lexical },
    rules: { '@lexical/y-collab-status': 'error' },
  },
  {
    files: ['src/**/*.{ts,tsx}', 'scripts/**/*.{ts,mjs}'],
    ignores: [
      '**/*.test.ts',
      // Test support: a raw client that turns the format cleanup off itself.
      'src/worker/test-client.ts',
      // Shown in the docs as plain Yjs: plain text, no Lexical content to lose.
      'src/docs/snippets/merge.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'NewExpression:matches([callee.name="Doc"], [callee.property.name="Doc"])',
          message:
            "Use createYDoc() from @lexical/y (in the Worker, from ./library): a plain Y.Doc runs Yjs's format cleanup on the updates it applies, which deletes format items the note needs.",
        },
      ],
    },
  },
  prettier,
);
