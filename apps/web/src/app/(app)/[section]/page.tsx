import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { NotYetActive } from '@/components/states/not-yet-active';
import { PageHeader } from '@/components/states/page-header';
import { findUpcomingSection } from '@/lib/navigation';

// Rendered per request: an unknown slug calls notFound() and gets the app's own not-found page inside the shell
// (Phase 4 ux §2: no upcoming section is left today, so this route serves nothing else).
export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ section: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: findUpcomingSection((await params).section)?.label ?? 'Not found' };
}

export default async function UpcomingSectionPage({ params }: Props) {
  const section = findUpcomingSection((await params).section);
  if (!section || section.availableInPhase === null) notFound();
  return (
    <>
      <PageHeader title={section.label} description={section.summary} />
      <NotYetActive
        title={`${section.label} is not built yet`}
        phase={section.availableInPhase}
        description="This section will show real data once the features behind it exist. Nothing here is simulated."
      />
    </>
  );
}
