/**
 * Vitest config of the fixture client, the way a project sets it up. The reporter writes
 * tests/skuld-effects only when SKULD_TEST_REPORT=1.
 * (SKULD_FIXTURE_OUT lets the package's own tests send the reports somewhere else.)
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');

export default defineConfig({
  root: here,
  resolve: { alias: { '@skuldai/test': path.join(repo, 'src/index.ts') } },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    reporters: [
      'default',
      [path.join(repo, 'dist/esm/vitest-reporter.js'), process.env.SKULD_FIXTURE_OUT ? { outDir: process.env.SKULD_FIXTURE_OUT } : {}],
    ],
  },
});
