import { describe, expect, it } from 'vitest';
import {
  AGENT_EVENT_TYPES,
  artifactDetailSchema,
  artifactListQuerySchema,
  artifactListResponseSchema,
  artifactMarkdownFilename,
  ERROR_CODES,
  handoffListResponseSchema,
  LIVE_EVENT_TYPES,
  liveEventSchema,
  projectTaskSchema,
  RUN_EVENT_PREVIEW_FIELDS,
  RUN_FAILURE_CATEGORIES,
  TASK_BLOCKED_REASONS,
  taskListQuerySchema,
} from '../index.ts';

const id = '01920000-0000-7000-8000-000000000001';
const now = '2026-10-10T00:00:00.000Z';
const agent = { id, name: 'PM', role: 'PRODUCT_MANAGER', archived: false, enabled: true, suspended: false };
const ref = { id, kind: 'requirements', version: 1, title: 'Specify requirements' };
const summary = {
  ...ref,
  schemaId: 'business_analyst.requirements',
  schemaVersion: 2,
  project: { id, name: 'Todo' },
  task: { id, title: 'Specify requirements', status: 'succeeded' },
  createdByAgent: agent,
  sizeBytes: 1200,
  sha256: 'a'.repeat(64),
  createdAt: now,
};

describe('Phase 3 contract', () => {
  it('adds the vocabulary', () => {
    expect(TASK_BLOCKED_REASONS).toEqual(expect.arrayContaining(['role_not_runnable_until_phase_4', 'role_not_runnable_until_phase_5']));
    expect(RUN_FAILURE_CATEGORIES).toContain('storage_error');
    expect(AGENT_EVENT_TYPES).toContain('artifact.created');
    expect(ERROR_CODES).toContain('ARTIFACT_UNAVAILABLE');
    expect(RUN_EVENT_PREVIEW_FIELDS).toEqual(expect.arrayContaining(['artifactId', 'kind', 'version', 'sizeBytes', 'sha256']));
  });

  it('carries artifact.created live events with the artifact id (C-11)', () => {
    expect(LIVE_EVENT_TYPES).toContain('artifact.created');
    const event = liveEventSchema.parse({ v: 1, organizationId: id, type: 'artifact.created', projectId: id, taskId: id, artifactId: id, at: now });
    expect(event.artifactId).toBe(id);
  });

  it('parses the artifact list query (latest per task by default)', () => {
    expect(artifactListQuerySchema.parse({})).toMatchObject({ allVersions: false, limit: 25 });
    expect(artifactListQuerySchema.parse({ allVersions: 'true', kind: 'backlog', projectId: id })).toMatchObject({ allVersions: true, kind: 'backlog' });
    expect(artifactListQuerySchema.safeParse({ kind: 'design_spec' }).success).toBe(true);
    expect(artifactListQuerySchema.safeParse({ kind: 'architecture' }).success).toBe(false);
    expect(artifactListQuerySchema.safeParse({ allVersions: 'yes' }).success).toBe(false);
  });

  it('describes artifact list and detail responses', () => {
    expect(artifactListResponseSchema.parse({ items: [summary], nextCursor: null }).items).toHaveLength(1);
    const detail = artifactDetailSchema.parse({
      ...summary,
      content: { summary: 'x' },
      versions: [{ id, version: 1, createdAt: now }],
      inputArtifacts: [],
      pullRequest: null,
    });
    expect(detail.versions).toHaveLength(1);
  });

  it('names the Markdown download from the kind and version only (A-9)', () => {
    expect(artifactMarkdownFilename('technical_plan', 3)).toBe('technical_plan-v3.md');
  });

  it('describes the handoff timeline', () => {
    const parsed = handoffListResponseSchema.parse({
      projectId: id,
      truncated: false,
      items: [
        {
          task: { id, parentTaskId: null, title: 'Todo', status: 'succeeded', blockedReason: null, delegationKey: null, createdAt: now },
          from: { kind: 'owner', role: null, agent: null, user: { id, name: 'Owner' } },
          to: { role: 'CEO', agent: { ...agent, role: 'CEO' } },
          objective: 'Build it',
          artifactsIn: [],
          latestRun: { id, attempt: 1, status: 'succeeded' },
          artifactsOut: [],
        },
        {
          task: { id, parentTaskId: id, title: 'UI', status: 'blocked', blockedReason: 'role_not_runnable_until_phase_4', delegationKey: 'ui', createdAt: now },
          from: { kind: 'agent', role: 'ENGINEERING_LEAD', agent: { ...agent, role: 'ENGINEERING_LEAD' }, user: null },
          to: { role: 'FRONTEND', agent: null },
          objective: 'Build the UI',
          artifactsIn: [ref],
          latestRun: null,
          artifactsOut: [],
        },
      ],
    });
    expect(parsed.items).toHaveLength(2);
  });

  it('adds artifacts, trace ids and estimates to project tasks, and a role filter to the board (REQ-25)', () => {
    expect(projectTaskSchema.shape.artifacts).toBeDefined();
    expect(projectTaskSchema.shape.traceIds).toBeDefined();
    expect(projectTaskSchema.shape.estimate).toBeDefined();
    expect(taskListQuerySchema.parse({ assigneeRole: 'FRONTEND' }).assigneeRole).toEqual(['FRONTEND']);
    expect(taskListQuerySchema.parse({ assigneeRole: ['QA', 'SECURITY'] }).assigneeRole).toEqual(['QA', 'SECURITY']);
    expect(taskListQuerySchema.safeParse({ assigneeRole: 'JANITOR' }).success).toBe(false);
  });
});
