import { resetDatabase, TEST_DATABASE_URL } from '@aico/database/testing';

export default async function setup(): Promise<void> {
  await resetDatabase(TEST_DATABASE_URL);
}
