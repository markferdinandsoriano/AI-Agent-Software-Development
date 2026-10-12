import { z } from 'zod';
import { AGENT_ROLES, isKnownModel, MODEL_PROVIDERS } from '../agents.ts';
import { AGENT_SUSPENDED_REASONS } from '../orchestration.ts';
import {
  hasDefinedValue,
  hasNoNullCharacters,
  isoDateTimeSchema,
  NULL_CHARACTER_MESSAGE,
  nameSchema,
  paginatedSchema,
  paginationQuerySchema,
} from './common.ts';

const capabilitySchema = z
  .string()
  .trim()
  .min(1, 'Required')
  .max(60, 'Must be at most 60 characters')
  .refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE });

const SKILL_LINK_MESSAGE = 'Enter an https:// link';

// The WHATWG URL parser silently strips tab/CR/LF, so reject them (and any other whitespace or control character) up front.
const hasWhitespaceOrControl = (value: string): boolean =>
  /\s/.test(value) || [...value].some((char) => char.charCodeAt(0) <= 0x1f || char.charCodeAt(0) === 0x7f);

const skillLinkSchema = z
  .string()
  .trim()
  .max(2_048, 'Must be at most 2048 characters')
  .refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE })
  .refine((value) => !hasWhitespaceOrControl(value), { message: SKILL_LINK_MESSAGE })
  .superRefine((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: 'custom', message: SKILL_LINK_MESSAGE });
      return;
    }
    if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: SKILL_LINK_MESSAGE });
    else if (url.username !== '' || url.password !== '')
      ctx.addIssue({ code: 'custom', message: 'Links must not contain credentials' });
  });

const skillsSchema = z
  .array(skillLinkSchema)
  .max(20, 'At most 20 skills')
  .refine((items) => new Set(items).size === items.length, { message: 'Skills must be unique' });

const agentConfigFields = {
  provider: z.enum(MODEL_PROVIDERS),
  model: z.string(),
  systemInstructions: z
    .string()
    .trim()
    .min(1, 'Required')
    .max(20_000, 'Must be at most 20000 characters')
    .refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE }),
  capabilities: z
    .array(capabilitySchema)
    .max(30, 'At most 30 capabilities')
    .refine((items) => new Set(items.map((c) => c.toLowerCase())).size === items.length, {
      message: 'Capabilities must be unique',
    }),
  /** A per-run size guard (not money): input, output and cache tokens of one run, checked after each model call. */
  maxTokensPerRun: z.number().int().min(1).max(2_000_000).nullable(),
};

const knownModel = (config: { provider: (typeof MODEL_PROVIDERS)[number]; model: string }) => isKnownModel(config.provider, config.model);
const UNKNOWN_MODEL = { message: 'Unknown model for provider', path: ['model'] };

/**
 * An agent's configuration at creation (`POST /agents`, `config`): omitted `skills` means none. Unknown keys (such as
 * the removed `dailyCostLimitUsd`) are stripped, never stored. `provider` must match the model's catalog entry; a role
 * the provider cannot run is refused by the API with 422 PROVIDER_ROLE_UNSUPPORTED (see PROVIDER_UNSUPPORTED_ROLES).
 */
export const agentConfigInputSchema = z
  .object({ ...agentConfigFields, skills: skillsSchema.default([]) })
  .refine(knownModel, UNKNOWN_MODEL);
export type AgentConfigInput = z.infer<typeof agentConfigInputSchema>;

/**
 * A new configuration version (`POST /agents/:id/config-versions`). `skills` omitted keeps the previous version's
 * skills; `skills: []` clears them (API-1).
 */
export const configVersionInputSchema = z
  .object({ ...agentConfigFields, skills: skillsSchema.optional() })
  .refine(knownModel, UNKNOWN_MODEL);
export type ConfigVersionInput = z.infer<typeof configVersionInputSchema>;

const actorSchema = z.object({ id: z.uuid(), name: z.string() });

export const agentConfigVersionSchema = z.object({
  id: z.uuid(),
  agentId: z.uuid(),
  version: z.number().int().positive(),
  provider: z.enum(MODEL_PROVIDERS),
  model: z.string(),
  systemInstructions: z.string(),
  capabilities: z.array(z.string()),
  skills: z.array(z.string()),
  maxTokensPerRun: z.number().int().nullable(),
  createdAt: isoDateTimeSchema,
  createdBy: actorSchema,
});
export type AgentConfigVersion = z.infer<typeof agentConfigVersionSchema>;

export const agentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: z.enum(AGENT_ROLES),
  enabled: z.boolean(),
  /** Set when the agent was archived (DELETE /agents/:id). Archived agents are read-only and receive no tasks. */
  archivedAt: isoDateTimeSchema.nullable(),
  /** Set when a run went over the agent's tokens-per-run limit (which also sets enabled=false); cleared by PATCH { enabled: true }. */
  suspendedAt: isoDateTimeSchema.nullable(),
  suspendedReason: z.enum(AGENT_SUSPENDED_REASONS).nullable(),
  department: z.object({ id: z.uuid(), name: z.string() }),
  currentConfig: agentConfigVersionSchema,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type Agent = z.infer<typeof agentSchema>;

export const agentListQuerySchema = paginationQuerySchema.extend({ departmentId: z.uuid().optional() });
export type AgentListQuery = z.infer<typeof agentListQuerySchema>;
export const agentListResponseSchema = paginatedSchema(agentSchema);

export const createAgentBodySchema = z.object({
  name: nameSchema(80),
  role: z.enum(AGENT_ROLES),
  departmentId: z.uuid(),
  enabled: z.boolean().default(true),
  config: agentConfigInputSchema,
});
export type CreateAgentBody = z.infer<typeof createAgentBodySchema>;

export const updateAgentBodySchema = z
  .object({
    name: nameSchema(80).optional(),
    departmentId: z.uuid().optional(),
    enabled: z.boolean().optional(),
  })
  .refine(hasDefinedValue, { message: 'Provide at least one field' });
export type UpdateAgentBody = z.infer<typeof updateAgentBodySchema>;

export const configVersionListResponseSchema = z.object({ items: z.array(agentConfigVersionSchema) });
