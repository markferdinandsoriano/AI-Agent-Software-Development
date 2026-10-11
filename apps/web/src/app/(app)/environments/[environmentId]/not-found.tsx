import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/states/page-header';

export const metadata: Metadata = { title: 'Environment not found' };

export default function EnvironmentNotFound() {
  return (
    <>
      <PageHeader title="Environment not found" description="This environment doesn’t exist, or it belongs to another organization." />
      <Link href="/environments" className="inline-block py-1 text-sm underline underline-offset-4">
        Back to environments
      </Link>
    </>
  );
}
