import { defineConfig } from 'vitest/config';

// Tests run on Node against an in-memory Postgres (test/env.ts); each file gets its own database.
export default defineConfig({
  test: {
    environment: 'node',
  },
});
