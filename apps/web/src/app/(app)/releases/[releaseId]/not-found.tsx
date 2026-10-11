import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/states/page-header';

export const metadata: Metadata = { title: 'Release not found' };

export default function ReleaseNotFound() {
  return (
    <>
      <PageHeader title="Release not found" description="This release doesn’t exist, or it belongs to another organization." />
      <Link href="/releases" className="inline-block py-1 text-sm underline underline-offset-4">
        Back to releases
      </Link>
    </>
  );
}
