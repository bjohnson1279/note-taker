import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolveTestDatabaseUrl } from './testDatabase.js';

/** Create the test database if it is missing, and apply any pending migrations. */
export default function setup() {
  const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: resolveTestDatabaseUrl(process.env) },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}
