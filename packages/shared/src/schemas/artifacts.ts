import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import { ARTIFACT_KINDS, type ArtifactKind, RUN_STATUSES, TASK_BLOCKED_REASONS, TASK_STATUSES } from '../orchestration.ts';
import { AGENT_OUTPUT_SCHEMA_IDS } from './agent-outputs.ts';
import { artifactRefSchema } from './artifact-ref.ts';
import { isoDateTimeSchema, paginationQuerySchema } from './common.ts';
import { projectAgentRefSchema } from './projects.ts';

export { artifactRefSchema, type ArtifactRefDto } from './artifact-ref.ts';

/** `?flag=true|false` (also accepts a JSON boolean). */
const booleanQueryParam = z.union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')]);

/**
 * GET /artifacts. Newest first (A-23). By default only the latest version of each task's artifact; `allVersions=true`
 * lists every version. Cross-organization filter ids yield an empty page.
 */
export const artifactListQuerySchema = paginationQuerySchema.extend({
  projectId: z.uuid().optional(),
  kind: z.enum(ARTIFACT_KINDS).optional(),
  allVersions: booleanQueryParam.default(false),
});
export type ArtifactListQuery = z.infer<typeof artifactListQuerySchema>;

/** Artifact metadata (no content). Agent-authored text (title) renders as plain text. */
export const artifactSummarySchema = artifactRefSchema.extend({
  /** Parse `content` with `parseAgentOutput(schemaId, content)`. */
  schemaId: z.enum(AGENT_OUTPUT_SCHEMA_IDS),
  schemaVersion: z.number().int().positive(),
  project: z.object({ id: z.uuid(), name: z.string() }),
  /** The task that produced it. */
  task: z.object({ id: z.uuid(), title: z.string(), status: z.enum(TASK_STATUSES) }),
  createdByAgent: projectAgentRefSchema,
  sizeBytes: z.number().int().nonnegative(),
  /** Hex sha256 of the stored content; verified on every read. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: isoDateTimeSchema,
});
export type ArtifactSummary = z.infer<typeof artifactSummarySchema>;

export const artifactListResponseSchema = z.object({ items: z.array(artifactSummarySchema), nextCursor: z.uuid().nullable() });
export type ArtifactListResponse = z.infer<typeof artifactListResponseSchema>;

/**
 * GET /artifacts/:id: metadata plus the verified content. A stored object that is missing or fails its sha256 check
 * is never served: 500 ARTIFACT_UNAVAILABLE.
 */
export const artifactDetailSchema = artifactSummarySchema.extend({
  /** The validated structured output (canonical JSON). Model-authored: render as text only. */
  content: z.unknown(),
  /** Every version of the same task's artifact, oldest first (show a version switcher only when there are more than one). */
  versions: z.array(z.object({ id: z.uuid(), version: z.number().int().positive(), createdAt: isoDateTimeSchema })),
  /** The upstream artifacts the producing task was given (its latest attempt). */
  inputArtifacts: z.array(artifactRefSchema),
  /** `code_change` artifacts (Phase 4): the merged pull request and its repository. Null for other kinds. */
  pullRequest: z.object({ id: z.uuid(), number: z.number().int().positive(), repositoryId: z.uuid(), repositoryName: z.string() }).nullable(),
});
export type ArtifactDetail = z.infer<typeof artifactDetailSchema>;

/** GET /artifacts/:id/markdown: `text/markdown; charset=utf-8`, attachment, with this server-generated file name. */
export const ARTIFACT_MARKDOWN_CONTENT_TYPE = 'text/markdown; charset=utf-8';
export function artifactMarkdownFilename(kind: ArtifactKind, version: number): string {
  return `${kind}-v${version}.md`;
}

/** Who handed the work over: the owner (root task, from the brief) or the agent whose output proposed the task. */
export const handoffPartySchema = z.object({
  kind: z.enum(['owner', 'agent']),
  /** The agent's role; null for the owner. */
  role: z.enum(AGENT_ROLES).nullable(),
  agent: projectAgentRefSchema.nullable(),
  /** The project creator, for the owner entry; null for agents. */
  user: z.object({ id: z.uuid(), name: z.string() }).nullable(),
});
export type HandoffParty = z.infer<typeof handoffPartySchema>;

/** One delegation edge from → to with what it carried (REQ-24). Model-authored text (title, objective): plain text. */
export const handoffSchema = z.object({
  task: z.object({
    id: z.uuid(),
    parentTaskId: z.uuid().nullable(),
    title: z.string(),
    status: z.enum(TASK_STATUSES),
    blockedReason: z.enum(TASK_BLOCKED_REASONS).nullable(),
    delegationKey: z.string().nullable(),
    createdAt: isoDateTimeSchema,
  }),
  from: handoffPartySchema,
  /** The role the task is for; `agent` is null when none is assigned (later-phase role, no eligible agent). */
  to: z.object({ role: z.enum(AGENT_ROLES), agent: projectAgentRefSchema.nullable() }),
  objective: z.string(),
  artifactsIn: z.array(artifactRefSchema),
  latestRun: z.object({ id: z.uuid(), attempt: z.number().int().positive(), status: z.enum(RUN_STATUSES) }).nullable(),
  artifactsOut: z.array(artifactRefSchema),
});
export type Handoff = z.infer<typeof handoffSchema>;

/** At most this many handoffs are returned (A-11); REQ-6 bounds a project to 51 tasks. */
export const HANDOFFS_LIMIT = 200;

/** GET /projects/:id/handoffs: ordered by task creation (root first). */
export const handoffListResponseSchema = z.object({
  projectId: z.uuid(),
  items: z.array(handoffSchema),
  /** True when the project has more than HANDOFFS_LIMIT tasks (the first ones are returned). */
  truncated: z.boolean(),
});
export type HandoffListResponse = z.infer<typeof handoffListResponseSchema>;
