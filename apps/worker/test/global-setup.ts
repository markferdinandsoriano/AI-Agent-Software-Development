import { resetDatabase, TEST_DATABASE_URL } from '@aico/database/testing';
import { startTempRoot } from '@aico/test-support/temp-root';

/** Resets the test database, and runs every test under a per-run temp root removed (and checked for leaks) at teardown. */
export default async function setup(): Promise<() => Promise<void>> {
  await resetDatabase(TEST_DATABASE_URL);
  return startTempRoot().teardown;
}
