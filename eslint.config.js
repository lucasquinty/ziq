// the goal is catching unused variables and undefined names, not imposing a style.
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  js.configs.recommended,
  { rules: { 'no-empty': ['error', { allowEmptyCatch: true }], 'no-unused-vars': ['error', { ignoreRestSiblings: true }] } },
  {
    files: ['server.js', 'lib/**/*.js', 'scripts/**/*.js', 'test/**/*.js', 'eslint.config.js'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
  },
  {
    // the front scripts share one global scope across files, without modules: names defined in one file
    // and used in another cannot be checked file by file, so only local leftovers are reported.
    files: ['public/js/**/*.js'],
    languageOptions: { sourceType: 'script', globals: globals.browser },
    rules: { 'no-undef': 'off', 'no-unused-vars': ['error', { vars: 'local', ignoreRestSiblings: true }] },
  },
  {
    files: ['public/sw.js'],
    languageOptions: { sourceType: 'script', globals: globals.serviceworker },
  },
];
