import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPrismaClient } from '@aico/database';
import { hashPassword } from '../src/modules/auth/password.ts';
import { provisionOrganization } from '../src/modules/auth/signup-service.ts';
import { createAgent } from '../src/modules/agents/service.ts';

const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const DEV_EMAIL = 'owner@example.com';
const DEV_PASSWORD = 'dev-password-change-me';
const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54329/ai_company';
const prisma = createPrismaClient(databaseUrl);

try {
  if (await prisma.user.findUnique({ where: { email: DEV_EMAIL } })) {
    console.log(`Seed skipped: ${DEV_EMAIL} already exists.`);
  } else {
    const passwordHash = await hashPassword(DEV_PASSWORD);
    const { userId, organizationId } = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email: DEV_EMAIL, name: 'Dev Owner', passwordHash } });
      const organization = await provisionOrganization(tx, { name: 'Acme AI Studio', ownerUserId: user.id, ip: null });
      return { userId: user.id, organizationId: organization.id };
    });
    const ctx = { userId, organizationId, role: 'OWNER' as const, sessionId: 'seed' };
    const departments = await prisma.department.findMany({ where: { organizationId } });
    const departmentId = (name: string) => {
      const department = departments.find((d) => d.name === name);
      if (!department) throw new Error(`Seed department missing: ${name}`);
      return department.id;
    };
    const baseConfig = { provider: 'anthropic' as const, capabilities: [], maxTokensPerRun: null, dailyCostLimitUsd: null };
    await createAgent(prisma, ctx, {
      name: 'CEO',
      role: 'CEO',
      departmentId: departmentId('Executive Office'),
      enabled: true,
      config: {
        ...baseConfig,
        model: 'claude-opus-5-5',
        systemInstructions: 'Interpret owner requests, set goals and delegate discovery to the Business Analyst.',
      },
    }, null);
    await createAgent(prisma, ctx, {
      name: 'Business Analyst',
      role: 'BUSINESS_ANALYST',
      departmentId: departmentId('Business Analysis'),
      enabled: true,
      config: {
        ...baseConfig,
        model: 'claude-sonnet-5-5',
        systemInstructions: 'Turn project briefs into requirements, user stories and acceptance criteria.',
      },
    }, null);
    console.log(`Seeded ${DEV_EMAIL} / ${DEV_PASSWORD} (organization "Acme AI Studio", 2 agents).`);
  }
} finally {
  await prisma.$disconnect();
}
