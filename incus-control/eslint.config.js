import js from '@eslint/js';
import globals from 'globals';

export default [
  {
    ignores: ['public/vendor/**', 'data/**', 'coverage/**'],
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
    files: ['server.js', 'bin/**/*.js', 'lib/**/*.js', 'routes/**/*.js', 'auth/**/*.js', 'test/**/*.js', 'browser-tests/**/*.mjs', 'playwright.config.js'],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
  {
    files: ['public/**/*.js'],
    languageOptions: {
      // Terminal/FitAddon come from the xterm <script> tags loaded before app.js.
      globals: { ...globals.browser, Terminal: 'readonly', FitAddon: 'readonly' },
    },
  },
];
