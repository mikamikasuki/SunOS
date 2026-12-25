import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/server/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 60000,
    pool: 'forks',
    // Every test file creates its own database. With one worker per core the shared local Postgres went into
    // recovery mode twice on 2026-11-16 (「the database system is in recovery mode」, 81 of 134 files failing), which
    // also drops the connections of the real app on the same server. Six at a time has not triggered it.
    maxWorkers: 6,
  },
});
