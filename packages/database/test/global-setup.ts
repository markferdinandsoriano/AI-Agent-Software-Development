import { resetDatabase, TEST_DATABASE_URL } from '../src/testing.ts';

export default async function setup(): Promise<void> {
  await resetDatabase(TEST_DATABASE_URL);
}
