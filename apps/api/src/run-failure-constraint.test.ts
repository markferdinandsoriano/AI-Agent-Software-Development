import { RUN_FAILURE_DETAILS } from '@aico/shared';
import { describe, expect, it } from 'vitest';
import { testPrisma } from '../test/helpers.ts';

/**
 * Two migrations rewrite AgentRun_phase4_check with their own failure-detail lists (ADR 0020's GitHub details, Phase 7's
 * provider_unsupported_for_purpose), so the one applied last dropped the other's values until
 * 20261012080000_github_after_phase7 restored the union. Read what the migrated database enforces, not a migration's
 * text, so a later rewrite that forgets a contract value fails here.
 */
describe('AgentRun failure details in the database', () => {
  it('allow every run failure detail of the shared contract', async () => {
    const [row] = await testPrisma.$queryRaw<{ def: string }[]>`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'AgentRun_phase4_check'`;
    expect(row).toBeDefined();
    for (const detail of RUN_FAILURE_DETAILS) expect(row?.def, detail).toContain(`'${detail}'`);
  });
});
