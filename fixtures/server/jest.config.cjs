/**
 * Jest config of the fixture server, the way a project sets it up. The reporter writes
 * tests/skuld-effects only when SKULD_TEST_REPORT=1.
 * (SKULD_FIXTURE_OUT lets the package's own tests send the reports somewhere else.)
 */
const path = require('node:path');

const repo = path.resolve(__dirname, '../..');

module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  extensionsToTreatAsEsm: ['.ts'],
  moduleNameMapper: {
    '^@skuldai/test$': path.join(repo, 'src/index.ts'),
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: {
    '^.+\\.ts$': ['ts-jest', { useESM: true, tsconfig: path.join(repo, 'tsconfig.json'), diagnostics: false }],
  },
  reporters: [
    'default',
    [path.join(repo, 'dist/cjs/jest-reporter.js'), process.env.SKULD_FIXTURE_OUT ? { outDir: process.env.SKULD_FIXTURE_OUT } : {}],
  ],
};
