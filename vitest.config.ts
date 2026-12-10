import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // PGlite (Postgres en mémoire) + migrations : un peu plus lent qu'un test classique.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
