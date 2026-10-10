import { z } from 'zod';
import { MEMBER_ROLES } from '../roles.ts';
import { isoDateTimeSchema, paginatedSchema } from './common.ts';

export const memberSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  role: z.enum(MEMBER_ROLES),
  joinedAt: isoDateTimeSchema,
});
export type Member = z.infer<typeof memberSchema>;

export const memberListResponseSchema = paginatedSchema(memberSchema);
export const updateMemberBodySchema = z.object({ role: z.enum(MEMBER_ROLES) });
export type UpdateMemberBody = z.infer<typeof updateMemberBodySchema>;
