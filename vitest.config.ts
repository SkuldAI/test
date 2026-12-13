/** The package's own vitest run: the same unit tests as jest, plus both fixtures. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: { alias: { '@skuldai/test': path.join(here, 'src/index.ts') } },
  test: {
    environment: 'node',
    globals: true,
    include: ['tests/**/*.test.ts', 'fixtures/server/tests/**/*.test.ts', 'fixtures/client/tests/**/*.test.ts'],
    testTimeout: 120000,
  },
});
