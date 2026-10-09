import type { PrismaClient } from '@aico/database';
import { AUDIT_ACTIONS, type LoginBody } from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { burnPasswordCheck, verifyPassword } from './password.ts';
import { createSession } from './session-service.ts';

export async function logIn(prisma: PrismaClient, body: LoginBody, ip: string | null): Promise<{ token: string } | null> {
  const user = await prisma.user.findUnique({
    where: { email: body.email },
    include: { memberships: { orderBy: { createdAt: 'asc' }, take: 1 } },
  });
  if (!user) {
    await burnPasswordCheck(body.password);
    return null;
  }
  if (!(await verifyPassword(user.passwordHash, body.password))) return null;

  const organizationId = user.memberships[0]?.organizationId ?? null;
  return prisma.$transaction(async (tx) => {
    const session = await createSession(tx, user.id, organizationId);
    if (organizationId !== null) {
      await recordAudit(tx, {
        organizationId,
        actorUserId: user.id,
        action: AUDIT_ACTIONS.USER_LOGGED_IN,
        targetType: 'session',
        targetId: session.sessionId,
        ip,
      });
    }
    return { token: session.token };
  });
}
