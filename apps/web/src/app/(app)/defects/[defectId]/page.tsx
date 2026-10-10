import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { DefectAbout, DefectResolution, DefectText, StatusSentence } from '@/components/defects/defect-detail';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { BlockingWord, DefectStatusBadge, Dot, SeverityBadge } from '@/components/quality/parts';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getDefect } from '@/lib/data/defects';
import { formatDateTime } from '@/lib/format';
import { canManage, getActiveRole } from '@/lib/permissions';
import { defectSourceWord } from '@/lib/quality/format';
import { safeDefectsReturn } from '@/lib/quality/defects';
import { getMe } from '@/lib/session';

type Props = { params: Promise<{ defectId: string }>; searchParams: Promise<{ from?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const id = z.uuid().safeParse((await params).defectId);
  const defect = id.success ? await getDefect(id.data) : null;
  return { title: defect?.ok ? defect.data.title.slice(0, 80) : 'Defect' };
}

/**
 * One defect (Phase 5 ux §6.4–6.6): what it is, where it was found, the agent's or tool's text with its caveat, and the
 * resolution. Owners and Admins resolve open non-blocking defects here; blocking ones are decided with the quality gate.
 */
export default async function DefectPage({ params, searchParams }: Props) {
  const id = z.uuid().safeParse((await params).defectId);
  if (!id.success) notFound();
  const [me, result, query] = await Promise.all([getMe(), getDefect(id.data), searchParams]);
  if (!result.ok) {
    if (result.error.code === 'NOT_FOUND') notFound();
    return (
      <>
        <LiveRegion scope="defect" defectId={id.data} projectId={undefined} snapshot={null} />
        <ApiErrorState as="h1" error={result.error} />
      </>
    );
  }
  const defect = result.data;
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const back = safeDefectsReturn(query.from);
  return (
    <>
      <LiveRegion scope="defect" defectId={defect.id} projectId={defect.project.id} snapshot={{ status: defect.status }} />
      <PageHeader
        wrapTitle
        title={defect.title}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <SeverityBadge severity={defect.severity} />
            <Dot />
            <DefectStatusBadge status={defect.status} />
            <Dot />
            <BlockingWord blocking={defect.blocking} />
            <Dot />
            <span>{defectSourceWord(defect.source)}</span>
            <Dot />
            <span>
              Found <time dateTime={defect.createdAt}>{formatDateTime(defect.createdAt)}</time>
            </span>
          </span>
        }
      />
      <div className="grid min-w-0 gap-8">
        <LiveLine className="-mt-6" />
        <p className="max-w-prose text-sm">
          <StatusSentence defect={defect} />
        </p>
        <DefectAbout defect={defect} />
        <DefectText defect={defect} />
        <DefectResolution defect={defect} manage={manage} />
        <p className="flex flex-wrap gap-x-4 text-sm">
          <Link href={back} className="inline-block py-1 underline underline-offset-4">
            Back to defects
          </Link>
          {defect.pullRequest ? (
            <Link href={`/pull-requests/${defect.pullRequest.id}`} className="inline-block py-1 underline underline-offset-4">
              View pull request #{defect.pullRequest.number}
            </Link>
          ) : null}
        </p>
      </div>
    </>
  );
}
