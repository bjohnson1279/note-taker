import { config } from 'dotenv';
import { defineConfig } from 'vitest/config';
import { resolveTestDatabaseUrl } from './tests/support/testDatabase.js';

config({ quiet: true });

export default defineConfig({
  test: {
    // The tests wipe their database, so they only ever see the test one.
    // This throws, and no test runs, if that isn't set up safely.
    env: { DATABASE_URL: resolveTestDatabaseUrl(process.env) },
    globalSetup: './tests/support/globalSetup.ts',
    // Run test files sequentially so they don't compete for the shared
    // database.  Individual tests within a file still run in order by default.
    fileParallelism: false,
    testTimeout: 15_000,
  },
});
