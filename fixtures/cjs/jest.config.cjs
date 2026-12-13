/**
 * A CommonJS project: Jest 30 with ts-jest in its default (CommonJS) mode, no ESM flags.
 * `@skuldai/test` and `@skuldai/test/jest-reporter` are resolved by name, through the package's
 * "require" exports, as in a project that installed the package.
 * (SKULD_FIXTURE_OUT lets the package's own tests send the reports somewhere else.)
 */
module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.json' }],
  },
  reporters: [
    'default',
    ['@skuldai/test/jest-reporter', process.env.SKULD_FIXTURE_OUT ? { root: '<rootDir>', outDir: process.env.SKULD_FIXTURE_OUT } : { root: '<rootDir>' }],
  ],
};
