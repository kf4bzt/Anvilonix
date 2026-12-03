import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: ['data/**', 'coverage/**'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
    },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      'no-new-func': 'warn',
    },
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
  },
  {
    files: ['server.js', 'bin/**/*.js', 'lib/**/*.js', 'routes/**/*.js', 'shared/**/*.js', 'auth/**/*.js', 'test/**/*.js'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
];
