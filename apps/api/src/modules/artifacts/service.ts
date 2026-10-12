import { type ArtifactReader, ArtifactStoreError } from '@aico/artifact-store';
import { Prisma, type PrismaClient } from '@aico/database';
import type {
  AgentOutputSchemaId,
  ArtifactDetail,
  ArtifactListQuery,
  ArtifactListResponse,
  ArtifactRefDto,
  ArtifactSummary,
} from '@aico/shared';
import type { FastifyBaseLogger } from 'fastify';
import { AppError, notFound } from '../../lib/errors.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { agentRefSelect, toAgentRef } from '../projects/mappers.ts';
import { renderArtifactMarkdown } from './markdown.ts';

const summaryInclude = {
  project: { select: { id: true, name: true } },
  task: { select: { id: true, title: true, status: true, artifactInputIds: true } },
  createdByAgent: { select: agentRefSelect },
} as const;
type SummaryRow = Prisma.ArtifactGetPayload<{ include: typeof summaryInclude }>;

export const artifactRefSelect = { id: true, kind: true, version: true, title: true } as const;

function toSummary(row: SummaryRow): ArtifactSummary {
  return {
    id: row.id,
    kind: row.kind,
    version: row.version,
    title: row.title,
    schemaId: row.schemaId as AgentOutputSchemaId,
    schemaVersion: row.schemaVersion,
    project: row.project,
    task: { id: row.task.id, title: row.task.title, status: row.task.status },
    createdByAgent: toAgentRef(row.createdByAgent),
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * GET /artifacts (REQ-20): metadata only, no store reads. Newest first by id (UUIDv7); by default only the latest
 * version of each task's artifact. One indexed id query, then one query for the page's rows.
 */
export async function listArtifacts(prisma: PrismaClient, ctx: OrgContext, query: ArtifactListQuery): Promise<ArtifactListResponse> {
  const conditions = [Prisma.sql`a."organizationId" = ${ctx.organizationId}::uuid`];
  if (query.projectId) conditions.push(Prisma.sql`a."projectId" = ${query.projectId}::uuid`);
  if (query.kind) conditions.push(Prisma.sql`a.kind = ${query.kind}::"ArtifactKind"`);
  if (query.cursor) conditions.push(Prisma.sql`a.id < ${query.cursor}::uuid`);
  if (!query.allVersions) {
    conditions.push(Prisma.sql`NOT EXISTS (SELECT 1 FROM "Artifact" b WHERE b."taskId" = a."taskId" AND b.version > a.version)`);
  }
  const ids = await prisma.$queryRaw<{ id: string }[]>`
    SELECT a.id FROM "Artifact" a WHERE ${Prisma.join(conditions, ' AND ')} ORDER BY a.id DESC LIMIT ${query.limit + 1}`;
  const rows =
    ids.length === 0
      ? []
      : await prisma.artifact.findMany({
          where: { id: { in: ids.map((row) => row.id) }, organizationId: ctx.organizationId },
          include: summaryInclude,
          orderBy: { id: 'desc' },
        });
  const page = toPage(rows, query.limit);
  return { items: page.items.map(toSummary), nextCursor: page.nextCursor };
}

/** Thrown for a missing or tampered object: the content is never served (REQ-22). */
function unavailable(): AppError {
  return new AppError(500, 'ARTIFACT_UNAVAILABLE', 'This document cannot be shown: its stored content is missing or failed its integrity check.');
}

async function loadVerified(
  prisma: PrismaClient,
  store: ArtifactReader,
  log: FastifyBaseLogger,
  ctx: OrgContext,
  id: string,
): Promise<{ row: SummaryRow; content: unknown }> {
  const row = await prisma.artifact.findFirst({ where: { id, organizationId: ctx.organizationId }, include: summaryInclude });
  if (!row) throw notFound('Artifact');
  try {
    const bytes = await store.get(row.storageKey, row.sha256, { expectedSize: row.sizeBytes });
    return { row, content: JSON.parse(bytes.toString('utf8')) as unknown };
  } catch (error) {
    // Operator log: ids and the failure kind only (no paths, no content).
    log.error(
      { artifactId: row.id, organizationId: ctx.organizationId, code: error instanceof ArtifactStoreError ? error.code : 'parse' },
      'Artifact content unavailable',
    );
    throw unavailable();
  }
}

/** GET /artifacts/:id (REQ-21): metadata, verified content, the task's versions and the task's input artifacts. */
export async function getArtifact(
  prisma: PrismaClient,
  store: ArtifactReader,
  log: FastifyBaseLogger,
  ctx: OrgContext,
  id: string,
): Promise<ArtifactDetail> {
  const { row, content } = await loadVerified(prisma, store, log, ctx, id);
  const [versions, inputs, pullRequest] = await Promise.all([
    prisma.artifact.findMany({
      where: { taskId: row.taskId, organizationId: ctx.organizationId },
      select: { id: true, version: true, createdAt: true },
      orderBy: { version: 'asc' },
    }),
    row.task.artifactInputIds.length === 0
      ? Promise.resolve([] as ArtifactRefDto[])
      : prisma.artifact.findMany({ where: { id: { in: row.task.artifactInputIds }, organizationId: ctx.organizationId }, select: artifactRefSelect }),
    // A code change's merged pull request (Phase 4); its diff stats are in the content.
    row.kind === 'code_change'
      ? prisma.pullRequest.findFirst({
          where: { organizationId: ctx.organizationId, taskId: row.taskId, status: 'merged' },
          select: { id: true, number: true, repositoryId: true, repository: { select: { name: true } } },
        })
      : Promise.resolve(null),
  ]);
  const inputOrder = new Map(row.task.artifactInputIds.map((inputId, i) => [inputId, i]));
  return {
    ...toSummary(row),
    content,
    versions: versions.map((v) => ({ id: v.id, version: v.version, createdAt: v.createdAt.toISOString() })),
    inputArtifacts: [...inputs].sort((a, b) => (inputOrder.get(a.id) ?? 0) - (inputOrder.get(b.id) ?? 0)),
    pullRequest: pullRequest
      ? { id: pullRequest.id, number: pullRequest.number, repositoryId: pullRequest.repositoryId, repositoryName: pullRequest.repository.name }
      : null,
  };
}

/** GET /artifacts/:id/markdown (REQ-23): rendered from the verified JSON, never stored. */
export async function getArtifactMarkdown(
  prisma: PrismaClient,
  store: ArtifactReader,
  log: FastifyBaseLogger,
  ctx: OrgContext,
  id: string,
): Promise<{ markdown: string; kind: ArtifactSummary['kind']; version: number }> {
  const { row, content } = await loadVerified(prisma, store, log, ctx, id);
  const markdown = renderArtifactMarkdown(
    {
      kind: row.kind,
      version: row.version,
      title: row.title,
      projectName: row.project.name,
      schemaId: row.schemaId as AgentOutputSchemaId,
      createdAt: row.createdAt.toISOString(),
      sha256: row.sha256,
    },
    content,
  );
  return { markdown, kind: row.kind, version: row.version };
}
