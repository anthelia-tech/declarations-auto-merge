import js from '@eslint/js';
import importPlugin from 'eslint-plugin-import';

// The rules of the other repositories of Anthelia, without those of TypeScript and React, which this repository does not use
export default [
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        Buffer: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        process: 'readonly',
        Response: 'readonly',
        setTimeout: 'readonly',
        TextDecoder: 'readonly',
        URL: 'readonly',
      },
    },
    plugins: { import: importPlugin },
    rules: {
      'no-unused-vars': [ 'error', { argsIgnorePattern: '^_' } ],

      // Import rules
      'import/extensions': 'off',
      'import/prefer-default-export': 'off',
      'import/order': [
        'error',
        {
          groups: [ 'builtin', 'external', 'internal', 'parent', 'sibling', 'index' ],
          'newlines-between': 'always',
          alphabetize: {
            order: 'asc',
            caseInsensitive: true,
          },
        },
      ],
      'import/namespace': [ 'error', { allowComputed: true } ],

      // General JavaScript rules
      'no-console': 'off',
      'no-debugger': 'error',
      'prefer-const': 'error',
      'no-var': 'error',
      'object-shorthand': 'error',
      'prefer-template': 'error',
      'arrow-parens': [ 'error', 'as-needed' ],
      'comma-dangle': [ 'error', 'always-multiline' ],
      'function-paren-newline': [ 'error', 'multiline' ],
      'implicit-arrow-linebreak': 'off',
      indent: [ 'error', 2 ],
      'max-len': 'off',
      'object-curly-newline': [ 'error', { multiline: true }],
      'no-continue': 'off',
      'no-param-reassign': 'off',
      'no-plusplus': 'off',
      'no-restricted-syntax': 'off',
      'no-shadow': 'off',
      'no-tabs': 'off',
      'no-underscore-dangle': 'off',
      'no-unused-expressions': 'off',
      'no-use-before-define': 'off',
      'lines-between-class-members': [ 'error', 'always', { exceptAfterSingleLine: false }],
      'padding-line-between-statements': [
        'error',
        { blankLine: 'always', prev: '*', next: 'return' },
        { blankLine: 'always', prev: [ 'const', 'let', 'var' ], next: '*' },
        { blankLine: 'any', prev: [ 'const', 'let', 'var' ], next: [ 'const', 'let', 'var' ] },
      ],
      'multiline-comment-style': [ 'error', 'separate-lines' ],
      'eol-last': [ 'error', 'always' ],
      'new-cap': [ 'error', { properties: false }],
      'require-await': 'warn',
      'no-await-in-loop': 'off',
      semi: [ 'error', 'always' ],
    },
  },
  {
    files: ['**/*.test.js'],
    rules: {
      // The fakes of the GitHub API are async like the functions they replace, without awaiting anything
      'require-await': 'off',
    },
  },
  { ignores: ['node_modules/**'] },
];
