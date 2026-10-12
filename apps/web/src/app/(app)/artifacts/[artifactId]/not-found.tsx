import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/states/page-header';

export const metadata: Metadata = { title: 'Artifact not found' };

export default function ArtifactNotFound() {
  return (
    <>
      <PageHeader title="Artifact not found" description="This artifact doesn’t exist, or it belongs to another organization." />
      <Link href="/artifacts" className="inline-block py-1 text-sm underline underline-offset-4">
        Back to artifacts
      </Link>
    </>
  );
}
