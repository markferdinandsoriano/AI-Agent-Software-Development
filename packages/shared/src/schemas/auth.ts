import { z } from 'zod';
import { MEMBER_ROLES } from '../roles.ts';
import { nameSchema } from './common.ts';

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Enter a valid email address' }).max(254));

export const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128, 'Password must be at most 128 characters');

export const signupBodySchema = z.object({
  name: nameSchema(100),
  email: emailSchema,
  password: passwordSchema,
  organizationName: nameSchema(100),
});
export type SignupBody = z.infer<typeof signupBodySchema>;

export const loginBodySchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Required').max(128),
});
export type LoginBody = z.infer<typeof loginBodySchema>;

export const switchOrganizationBodySchema = z.object({ organizationId: z.uuid() });

export const sessionUserSchema = z.object({ id: z.uuid(), email: z.string(), name: z.string() });

export const membershipSummarySchema = z.object({
  organizationId: z.uuid(),
  organizationName: z.string(),
  organizationSlug: z.string(),
  role: z.enum(MEMBER_ROLES),
});
export type MembershipSummary = z.infer<typeof membershipSummarySchema>;

export const meResponseSchema = z.object({
  user: sessionUserSchema,
  activeOrganization: membershipSummarySchema.nullable(),
  memberships: z.array(membershipSummarySchema),
});
export type Me = z.infer<typeof meResponseSchema>;
