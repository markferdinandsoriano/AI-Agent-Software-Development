import { z } from 'zod';
import {
  hasDefinedValue,
  hasNoNullCharacters,
  isoDateTimeSchema,
  NULL_CHARACTER_MESSAGE,
  nameSchema,
} from './common.ts';

export const departmentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  parentDepartmentId: z.uuid().nullable(),
  /** Active (non-archived) agents. */
  agentCount: z.number().int().nonnegative(),
  /** Archived agents still belong to the department and block deleting it. */
  archivedAgentCount: z.number().int().nonnegative(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type Department = z.infer<typeof departmentSchema>;

export const departmentListResponseSchema = z.object({ items: z.array(departmentSchema) });

const descriptionSchema = z
  .string()
  .trim()
  .max(500, 'Must be at most 500 characters')
  .refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE })
  .transform((value) => (value.length === 0 ? null : value))
  .nullable();

export const createDepartmentBodySchema = z.object({
  name: nameSchema(80),
  description: descriptionSchema.optional(),
  parentDepartmentId: z.uuid().nullable().optional(),
});
export type CreateDepartmentBody = z.infer<typeof createDepartmentBodySchema>;

export const updateDepartmentBodySchema = createDepartmentBodySchema
  .partial()
  .refine(hasDefinedValue, { message: 'Provide at least one field' });
export type UpdateDepartmentBody = z.infer<typeof updateDepartmentBodySchema>;
