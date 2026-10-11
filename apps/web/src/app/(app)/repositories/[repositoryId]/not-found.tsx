import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/states/page-header';

export const metadata: Metadata = { title: 'Repository not found' };

export default function RepositoryNotFound() {
  return (
    <>
      <PageHeader title="Repository not found" description="This repository doesn’t exist, or it belongs to another organization." />
      <Link href="/repositories" className="inline-block py-1 text-sm underline underline-offset-4">
        Back to repositories
      </Link>
    </>
  );
}
