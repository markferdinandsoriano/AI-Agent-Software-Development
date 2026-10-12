import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { Alert } from '@aico/ui';
import { HashFocus } from '@/components/artifacts/anchor';
import { ArtifactDetailView } from '@/components/artifacts/artifact-detail';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { RefreshButton } from '@/components/states/refresh-button';
import { parseAgentOutput } from '@aico/shared';
import type { PlanTaskRef } from '@/components/artifacts/test-plan-document';
import { getArtifact } from '@/lib/data/artifacts';

type Props = { params: Promise<{ artifactId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const id = z.uuid().safeParse((await params).artifactId);
  const artifact = id.success ? await getArtifact(id.data) : null;
  return { title: artifact?.ok ? artifact.data.title : 'Artifact' };
}

/**
 * One artifact (ux spec §4). Not live: its content is immutable (U-1). A stored object that is missing or fails its
 * integrity check is never shown, in part or whole, and nothing is offered for download.
 */
export default async function ArtifactPage({ params }: Props) {
  const id = z.uuid().safeParse((await params).artifactId);
  if (!id.success) notFound();
  const result = await getArtifact(id.data);
  if (!result.ok) {
    if (result.error.code === 'NOT_FOUND') notFound();
    if (result.error.code === 'ARTIFACT_UNAVAILABLE') {
      return (
        <>
          <PageHeader title="This document can’t be shown" />
          <div className="grid gap-4">
            <Alert variant="destructive" role="note" className="max-w-prose">
              Its stored content didn’t match its fingerprint, or the file is missing, so it isn’t shown or offered for download. Other documents
              aren’t affected. The server log names this document so an operator can check the artifact store.
            </Alert>
            <RefreshButton />
            <Link href="/artifacts" className="w-fit py-1 text-sm underline underline-offset-4">
              Back to artifacts
            </Link>
          </div>
        </>
      );
    }
    return <ApiErrorState as="h1" error={result.error} />;
  }
  return (
    <>
      <HashFocus />
      <ArtifactDetailView artifact={result.data} planTasks={await planTasksFor(result.data)} />
    </>
  );
}

/**
 * A test plan's groups follow the technical plan it was written from (Phase 5 ux §12.2): its newest technical-plan
 * input, read and verified like any artifact. Without it the groups fall back to the order of first appearance.
 */
async function planTasksFor(artifact: { kind: string; inputArtifacts: readonly { id: string; kind: string; version: number }[] }): Promise<PlanTaskRef[]> {
  if (artifact.kind !== 'test_plan') return [];
  const plan = artifact.inputArtifacts.filter((input) => input.kind === 'technical_plan').sort((a, b) => b.version - a.version)[0];
  if (!plan) return [];
  const result = await getArtifact(plan.id);
  if (!result.ok) return [];
  const parsed = parseAgentOutput(result.data.schemaId, result.data.content);
  return parsed?.schemaId === 'engineering_lead.technical_plan' ? parsed.data.engineeringTasks.map((task) => ({ key: task.key, title: task.title })) : [];
}
