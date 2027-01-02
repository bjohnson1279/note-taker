import { describe, it, expect } from 'vitest';
import { resolveTestDatabaseUrl } from './support/testDatabase.js';

const REAL_URL = 'postgresql://postgres:s3cret@127.0.0.1:5432/notes_db?schema=public';
const TEST_URL = 'postgresql://postgres:s3cret@127.0.0.1:5432/notes_test?schema=public';

describe('Test database guard', () => {
  it('should use TEST_DATABASE_URL, never DATABASE_URL', () => {
    expect(
      resolveTestDatabaseUrl({ DATABASE_URL: REAL_URL, TEST_DATABASE_URL: TEST_URL }),
    ).toBe(TEST_URL);
  });

  it('should refuse to run when only DATABASE_URL is set', () => {
    expect(() => resolveTestDatabaseUrl({ DATABASE_URL: REAL_URL })).toThrow(
      /TEST_DATABASE_URL is not set/,
    );
  });

  it('should treat an empty TEST_DATABASE_URL as not set', () => {
    expect(() => resolveTestDatabaseUrl({ TEST_DATABASE_URL: '' })).toThrow(
      /TEST_DATABASE_URL is not set/,
    );
  });

  it('should refuse a database whose name does not end in _test', () => {
    expect(() => resolveTestDatabaseUrl({ TEST_DATABASE_URL: REAL_URL })).toThrow(
      /"notes_db".*must end in "_test"/,
    );
  });

  it('should check the database name, not the rest of the URL', () => {
    const url = 'postgresql://u:p@db_test:5432/notes_db?application_name=x_test';
    expect(() => resolveTestDatabaseUrl({ TEST_DATABASE_URL: url })).toThrow(/"notes_db"/);
  });

  it('should refuse a URL it cannot read, without showing the password', () => {
    const resolve = () => resolveTestDatabaseUrl({ TEST_DATABASE_URL: 's3cret not a url' });
    expect(resolve).toThrow(/not a valid database URL/);
    expect(resolve).not.toThrow(/s3cret/);
  });
});
