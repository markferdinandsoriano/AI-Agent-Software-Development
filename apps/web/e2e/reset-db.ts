import { E2E_DATABASE_URL, resetDatabase } from '@aico/database/testing';

await resetDatabase(E2E_DATABASE_URL);
console.log('E2E database reset and migrated.');
