import { z } from 'zod';
import { isoDateTimeSchema } from './common.ts';

/**
 * ADR 0019: board providers and an imported project's provenance. A leaf module so that `projects.ts` and `tasks.ts`
 * (project detail `source`, task card `projectSource`) and `../integrations.ts` (which re-exports everything here)
 * share these without an import cycle.
 */

export const BOARD_PROVIDERS = ['clickup', 'linear', 'jira', 'github_issues', 'none'] as const;
export type BoardProvider = (typeof BOARD_PROVIDERS)[number];

/** An imported project's provenance (REQ-31): snapshots that survive the connection's deletion and resyncs. */
export const projectSourceItemSchema = z.object({
  key: z.string().nullable(),
  title: z.string(),
  /** https only, else null. */
  url: z.string().nullable(),
});
export const projectSourceSchema = z.object({
  provider: z.enum(BOARD_PROVIDERS),
  connectionName: z.string(),
  boardName: z.string(),
  importedAt: isoDateTimeSchema,
  importedBy: z.object({ id: z.uuid(), name: z.string() }),
  /** The connection was deleted since the import (the snapshot stays). */
  connectionRemoved: z.boolean(),
  /** In selection order. */
  items: z.array(projectSourceItemSchema),
});
export type ProjectSource = z.infer<typeof projectSourceSchema>;
