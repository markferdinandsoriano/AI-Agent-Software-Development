import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { NotYetActive } from '@/components/states/not-yet-active';
import { PageHeader } from '@/components/states/page-header';
import { findUpcomingSection, UPCOMING_SECTIONS } from '@/lib/navigation';

export const dynamicParams = false;

export function generateStaticParams() {
  return UPCOMING_SECTIONS.map((section) => ({ section: section.slug }));
}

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
