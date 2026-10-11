import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPrismaClient } from '@aico/database';
import { hashPassword } from '../src/modules/auth/password.ts';
import { provisionOrganization } from '../src/modules/auth/signup-service.ts';
import { createAgent } from '../src/modules/agents/service.ts';
import { assertSeedAllowed } from './seed-guard.ts';

const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const DEV_EMAIL = 'owner@example.com';
const DEV_PASSWORD = 'dev-password-change-me';
const ORG_NAME = 'Acme AI Studio';
const SEED_REQUIRE_PLAN_APPROVAL = true;

try {
  assertSeedAllowed(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54329/ai_company';
const prisma = createPrismaClient(databaseUrl);

// Cheap and capped: with the claude-cli transport a dev run bills the owner's Claude login (A-12).
const baseConfig = {
  provider: 'anthropic' as const,
  model: 'claude-haiku-5-5',
  capabilities: [],
  skills: [],
  maxTokensPerRun: null,
  dailyCostLimitUsd: '1.00',
};
const AGENTS = [
  {
    name: 'CEO',
    role: 'CEO' as const,
    department: 'Executive Office',
    systemInstructions: 'Interpret owner requests, set goals and delegate planning to the Business Analyst, Product Manager and Engineering Lead.',
  },
  {
    name: 'Business Analyst',
    role: 'BUSINESS_ANALYST' as const,
    department: 'Business Analysis',
    systemInstructions: 'Turn project briefs into requirements, user stories and acceptance criteria.',
  },
  {
    name: 'Product Manager',
    role: 'PRODUCT_MANAGER' as const,
    department: 'Product Management',
    systemInstructions: 'Turn requirements into a prioritized backlog of epics and stories with a release plan.',
  },
  {
    name: 'Engineering Lead',
    role: 'ENGINEERING_LEAD' as const,
    department: 'Engineering',
    systemInstructions: 'Turn requirements and the backlog into a technical plan and engineering tasks.',
  },
];

try {
  const created: string[] = [];
  let user = await prisma.user.findUnique({ where: { email: DEV_EMAIL } });
  let organizationId: string | undefined = (
    user
      ? await prisma.membership.findFirst({
          where: { userId: user.id, role: 'OWNER', organization: { name: ORG_NAME } },
          select: { organizationId: true },
        })
      : null
  )?.organizationId;

  if (!user || !organizationId) {
    // Create whatever is missing together, so a failure cannot leave a half-built account.
    const existingUser = user;
    const passwordHash = existingUser ? '' : await hashPassword(DEV_PASSWORD);
    const result = await prisma.$transaction(async (tx) => {
      const owner = existingUser ?? (await tx.user.create({ data: { email: DEV_EMAIL, name: 'Dev Owner', passwordHash } }));
      const organization = await provisionOrganization(tx, { name: ORG_NAME, ownerUserId: owner.id, ip: null });
      return { owner, organizationId: organization.id };
    });
    if (!user) created.push('user');
    created.push('organization');
    user = result.owner;
    organizationId = result.organizationId;
  }

  if (created.includes('organization')) {
    // Explicit (A-21): CEO plans wait for approval before paid delegated work runs. The owner can turn this off on
    // the Budget page. Only set on creation, so a re-run never overrides the owner's choice.
    await prisma.organization.update({ where: { id: organizationId }, data: { requirePlanApproval: SEED_REQUIRE_PLAN_APPROVAL } });
  }

  const ctx = { userId: user.id, organizationId, role: 'OWNER' as const, sessionId: 'seed' };
  const departments = await prisma.department.findMany({ where: { organizationId } });
  for (const agent of AGENTS) {
    if (await prisma.agent.findFirst({ where: { organizationId, role: agent.role }, select: { id: true } })) continue;
    const department = departments.find((d) => d.name === agent.department);
    if (!department) throw new Error(`Seed department missing: ${agent.department}`);
    await createAgent(
      prisma,
      ctx,
      {
        name: agent.name,
        role: agent.role,
        departmentId: department.id,
        enabled: true,
        config: { ...baseConfig, systemInstructions: agent.systemInstructions },
      },
      null,
    );
    created.push(`${agent.name} agent`);
  }

  if (created.length === 0) console.log(`Seed skipped: ${DEV_EMAIL} already exists.`);
  else console.log(`Seeded ${DEV_EMAIL} / ${DEV_PASSWORD} (organization "${ORG_NAME}"). Created: ${created.join(', ')}.`);
} finally {
  await prisma.$disconnect();
}
