/**
 * Pick the database the tests run against.
 *
 * The tests delete every user, team and note, so they never fall back to
 * DATABASE_URL, and they refuse any database not named as a test database.
 */
export function resolveTestDatabaseUrl(env: Record<string, string | undefined>): string {
  const url = env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. The tests delete all data in their database, ' +
        'so they need one of their own. See TEST_DATABASE_URL in .env.example.',
    );
  }

  let name: string;
  try {
    name = decodeURIComponent(new URL(url).pathname.slice(1));
  } catch {
    // Leave the value out of the message: it may contain a password
    throw new Error('TEST_DATABASE_URL is not a valid database URL.');
  }

  if (!name.endsWith('_test')) {
    throw new Error(
      `Refusing to run the tests against database "${name}": they delete all its data. ` +
        'The name of the database in TEST_DATABASE_URL must end in "_test".',
    );
  }

  return url;
}
