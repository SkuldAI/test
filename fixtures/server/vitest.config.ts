/**
 * The fixture server's tests also run on vitest (with globals), to show that the same test
 * file gives the same effects report on both runners.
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
    globals: true,
    include: ['tests/**/*.test.ts'],
    reporters: [
      'default',
      [path.join(repo, 'dist/esm/vitest-reporter.js'), process.env.SKULD_FIXTURE_OUT ? { outDir: process.env.SKULD_FIXTURE_OUT } : {}],
    ],
  },
});
