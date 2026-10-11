import { z } from 'zod';
import { ARTIFACT_KINDS } from '../orchestration.ts';

/** A stored planning document as referenced from a task, a handoff or another artifact. Title = task title (A-10). */
export const artifactRefSchema = z.object({
  id: z.uuid(),
  kind: z.enum(ARTIFACT_KINDS),
  /** Per task, starting at 1. */
  version: z.number().int().positive(),
  title: z.string(),
});
export type ArtifactRefDto = z.infer<typeof artifactRefSchema>;
