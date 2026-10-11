import { z } from 'zod';

export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'CSRF_REJECTED',
  'NO_ORGANIZATION',
  'LOGIN_REQUIRED',
  'INVITE_EMAIL_MISMATCH',
  'INVITATION_INVALID',
  'BAD_REQUEST',
  'NO_CEO_AGENT',
  'TOO_MANY_ACTIVE_PROJECTS',
  'TASK_NOT_RETRYABLE',
  'AGENT_UNAVAILABLE',
  'AGENT_BUDGET_EXCEEDED',
  'ORG_BUDGET_EXCEEDED',
  'PROJECT_CANCELLED',
  'APPROVAL_ALREADY_DECIDED',
  /** 409: a blocking defect is decided only through its pull request's quality-gate approval (REQ-59). */
  'DEFECT_DECIDED_BY_APPROVAL',
  /** 500: a stored artifact is missing or failed its integrity check; its content is never served (REQ-22). */
  'ARTIFACT_UNAVAILABLE',
  'SERVICE_UNAVAILABLE',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

export const uuidSchema = z.uuid();
export const isoDateTimeSchema = z.iso.datetime();

export const NULL_CHARACTER_MESSAGE = 'Contains an invalid character';

/** PostgreSQL text cannot store U+0000, so reject it at the boundary. */
export function hasNoNullCharacters(value: string): boolean {
  return !value.includes('\u0000');
}

export function nameSchema(max: number) {
  return z
    .string()
    .trim()
    .normalize('NFC')
    .max(max, `Must be at most ${max} characters`)
    .refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE })
    .refine((value) => /[^\s\p{Cf}]/u.test(value), { message: 'Required' });
}

export function hasDefinedValue(value: object): boolean {
  return Object.values(value).some((entry) => entry !== undefined);
}

export const idParamsSchema = z.object({ id: z.uuid() });

export const paginationQuerySchema = z.object({
  cursor: z.uuid().optional(),
  limit: z
    .union([z.number(), z.string().regex(/^\d+$/, 'Must be a whole number').transform(Number)])
    .pipe(z.number().int().min(1).max(100))
    .default(25),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

/**
 * A repeatable query parameter (`?status=a&status=b`): accepts one value or many and always yields an array.
 */
export function repeatableQueryParam<T extends z.ZodType>(item: T) {
  return z.union([item, z.array(item).max(20)]).transform((value) => (Array.isArray(value) ? value : [value]) as z.output<T>[]);
}

export function paginatedSchema<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), nextCursor: z.uuid().nullable() });
}

/** Every mutating request from the web app carries this header; the API rejects mutations without it. */
export const CLIENT_HEADER_NAME = 'x-requested-with';
export const CLIENT_HEADER_VALUE = 'ai-company-web';
