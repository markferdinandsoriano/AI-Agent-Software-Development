import { afterAll } from 'vitest';
import { testPrisma } from './helpers.ts';

// Runs in every test file's worker so the shared pool never keeps the process alive.
afterAll(async () => {
  await testPrisma.$disconnect();
});
