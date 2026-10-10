import { Download } from 'lucide-react';
import Link from 'next/link';
import { AGENT_ROLE_LABELS, type ArtifactDetail, type ArtifactKind, artifactMarkdownFilename } from '@aico/shared';
import { Alert, Badge, Button, cn } from '@aico/ui';
import { PageHeader } from '@/components/states/page-header';
import { artifactRefLabel } from '@/lib/artifacts/format';
import { formatDateTime } from '@/lib/format';
import { taskAnchorId } from '@/lib/projects/format';
import { ArtifactContent } from './artifact-content';
import type { PlanTaskRef } from './test-plan-document';
import { KindBadge } from './kind-badge';

const LINK = 'inline-block py-0.5 underline underline-offset-4 [overflow-wrap:anywhere]';

function Header({ artifact }: { artifact: ArtifactDetail }) {
  const file = artifactMarkdownFilename(artifact.kind as ArtifactKind, artifact.version);
  return (
    <PageHeader
      wrapTitle
      title={artifact.title}
      description={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <KindBadge kind={artifact.kind} />
          <span aria-hidden="true">·</span>
          <span>Version {artifact.version}</span>
          <span aria-hidden="true">·</span>
          <Link href={`/projects/${artifact.project.id}`} className={LINK}>
            {artifact.project.name}
          </Link>
          <span aria-hidden="true">·</span>
          <span>
            Created <time dateTime={artifact.createdAt}>{formatDateTime(artifact.createdAt)}</time>
          </span>
        </span>
      }
      actions={
        <div className="grid w-full gap-1 sm:w-auto sm:justify-items-end">
          {/* A plain link to the route handler: its attachment response saves the file and the page stays. */}
          <Button variant="outline" asChild className="w-full sm:w-auto">
            <a href={`/api/artifacts/${artifact.id}/markdown`} aria-label={`Download Markdown: ${artifactRefLabel(artifact)}`}>
              <Download aria-hidden="true" className="size-4" />
              Download Markdown
            </a>
          </Button>
          <p className="text-xs text-muted-foreground">File: {file}</p>
        </div>
      }
    />
  );
}

/** Links, not a select: changing version is navigation (ux spec §4.6). Only rendered with more than one version. */
function VersionNav({ artifact }: { artifact: ArtifactDetail }) {
  const latest = artifact.versions.reduce((a, b) => (b.version > a.version ? b : a));
  const current = artifact.versions.find((v) => v.id === artifact.id);
  return (
    <div className="grid gap-2">
      <nav aria-label="Versions" className="border-b border-border">
        <ul className="-mb-px flex gap-4 overflow-x-auto">
          {artifact.versions.map((version) => {
            const active = version.id === artifact.id;
            return (
              <li key={version.id}>
                <Link
                  href={`/artifacts/${version.id}`}
                  aria-current={active ? 'page' : undefined}
                  title={`Version ${version.version} was created ${formatDateTime(version.createdAt)}.`}
                  className={cn(
                    'inline-block whitespace-nowrap border-b-2 px-1 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    active ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                  )}
                >
                  Version {version.version}
                  {version.id === latest.id ? ' (latest)' : ''}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      {current ? (
        <p className="text-xs text-muted-foreground">
          Version {current.version} was created <time dateTime={current.createdAt}>{formatDateTime(current.createdAt)}</time>.
        </p>
      ) : null}
      {latest.id !== artifact.id ? (
        <Alert variant="info" role="note" title="Older version">
          You’re viewing version {artifact.version}. Version {latest.version} is the latest, and later planning steps use the latest.{' '}
          <Link href={`/artifacts/${latest.id}`} className={LINK}>
            Go to version {latest.version}
          </Link>
        </Alert>
      ) : null}
    </div>
  );
}

/** A SECURITY or QA result with no change (ADR 0014): `delivery` null and `noChange` set. */
function hasNoChange(content: unknown): boolean {
  return typeof content === 'object' && content !== null && 'noChange' in content && (content as { noChange?: unknown }).noChange != null;
}

function About({ artifact }: { artifact: ArtifactDetail }) {
  const agent = artifact.createdByAgent;
  return (
    <section aria-label="About this document">
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-foreground">Written by</dt>
        <dd className="flex flex-wrap items-center gap-x-1.5">
          <Link href={`/organization/agents/${agent.id}`} className={LINK}>
            {agent.name}
          </Link>
          <span>· {AGENT_ROLE_LABELS[agent.role]}</span>
          {agent.archived ? <Badge variant="neutral">Archived</Badge> : null}
        </dd>
        <dt className="text-muted-foreground">From task</dt>
        <dd>
          <Link href={`/projects/${artifact.project.id}#${taskAnchorId(artifact.task.id)}`} className={LINK}>
            “{artifact.task.title}”
          </Link>
        </dd>
        <dt className="text-muted-foreground">Based on</dt>
        <dd>
          {artifact.inputArtifacts.length === 0 ? (
            'The project brief and the CEO’s plan.'
          ) : (
            <ul className="flex flex-wrap gap-x-3">
              {artifact.inputArtifacts.map((input) => (
                <li key={input.id}>
                  <Link href={`/artifacts/${input.id}`} className={LINK}>
                    {artifactRefLabel(input)}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </dd>
        {artifact.kind === 'code_change' && !artifact.pullRequest && hasNoChange(artifact.content) ? (
          <>
            <dt className="text-muted-foreground">Result</dt>
            <dd>No change needed</dd>
          </>
        ) : null}
        {artifact.pullRequest ? (
          <>
            <dt className="text-muted-foreground">Pull request</dt>
            <dd>
              <Link href={`/pull-requests/${artifact.pullRequest.id}`} className={LINK}>
                #{artifact.pullRequest.number} in {artifact.pullRequest.repositoryName}
              </Link>
            </dd>
            <dt className="text-muted-foreground">Result</dt>
            {/* A code change is stored once its pull request merged (ADR 0009, Phase 4). */}
            <dd>Merged</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Integrity</dt>
        <dd>Content matched its stored fingerprint when this page loaded.</dd>
      </dl>
    </section>
  );
}

/** The AI caveat at the point of reading, worded per kind (Phase 3 ux §4.1; Phase 4 ux §11.2–11.3). */
export function caveatFor(kind: string): string {
  if (kind === 'design_spec') {
    return 'Written by an AI agent and checked only for format and for story ids that exist in the backlog. Review it before acting on it.';
  }
  if (kind === 'test_plan') {
    return 'Written by the QA agent and checked only for format and for requirement, story and task ids that exist. It describes tests to write; it doesn’t prove they exist. Review it before relying on it.';
  }
  if (kind === 'code_change') {
    return 'Written by an AI agent. The files changed come from the commit, not from the agent; the summary, approach and test list are the agent’s own account. Review them before relying on them.';
  }
  return 'Written by an AI agent and checked only for format and for references to ids that exist. Review it before acting on it.';
}

/** One verified artifact (ux spec §4.1): header, versions, provenance, caveat, then the document. */
export function ArtifactDetailView({ artifact, planTasks = [] }: { artifact: ArtifactDetail; planTasks?: readonly PlanTaskRef[] }) {
  return (
    <>
      <Header artifact={artifact} />
      <div className="grid min-w-0 gap-6">
        {artifact.versions.length > 1 ? <VersionNav artifact={artifact} /> : null}
        <About artifact={artifact} />
        <p className="max-w-prose text-sm text-muted-foreground">{caveatFor(artifact.kind)}</p>
        <ArtifactContent
          schemaId={artifact.schemaId}
          content={artifact.content}
          selfKind={artifact.kind}
          inputs={artifact.inputArtifacts}
          planTasks={planTasks}
          pullRequestId={artifact.pullRequest?.id ?? null}
        />
        <Link href="/artifacts" className="w-fit py-1 text-sm underline underline-offset-4">
          Back to artifacts
        </Link>
      </div>
    </>
  );
}
