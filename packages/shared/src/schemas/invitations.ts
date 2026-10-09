import { z } from 'zod';
import { MEMBER_ROLES } from '../roles.ts';
import { emailSchema, passwordSchema } from './auth.ts';
import { isoDateTimeSchema, nameSchema } from './common.ts';

export const INVITATION_STATUSES = ['PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const invitationSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  role: z.enum(MEMBER_ROLES),
  status: z.enum(INVITATION_STATUSES),
  expiresAt: isoDateTimeSchema,
  createdAt: isoDateTimeSchema,
  invitedBy: z.object({ id: z.uuid(), name: z.string() }),
});
export type Invitation = z.infer<typeof invitationSchema>;

export const invitationListResponseSchema = z.object({ items: z.array(invitationSchema) });

export const createInvitationBodySchema = z.object({ email: emailSchema, role: z.enum(MEMBER_ROLES) });
export type CreateInvitationBody = z.infer<typeof createInvitationBodySchema>;

export const createInvitationResponseSchema = z.object({
  invitation: invitationSchema,
  acceptPath: z.string(),
});

export const invitationTokenSchema = z.string().min(20).max(200);
export const tokenParamsSchema = z.object({ token: invitationTokenSchema });

export const invitationLookupResponseSchema = z.object({
  organizationName: z.string(),
  email: z.string(),
  role: z.enum(MEMBER_ROLES),
  status: z.enum(INVITATION_STATUSES),
  accountExists: z.boolean(),
});
export type InvitationLookup = z.infer<typeof invitationLookupResponseSchema>;

export const acceptInvitationBodySchema = z.object({
  token: invitationTokenSchema,
  name: nameSchema(100).optional(),
  password: passwordSchema.optional(),
});
export type AcceptInvitationBody = z.infer<typeof acceptInvitationBodySchema>;

export const acceptInvitationResponseSchema = z.object({ organizationId: z.uuid() });
