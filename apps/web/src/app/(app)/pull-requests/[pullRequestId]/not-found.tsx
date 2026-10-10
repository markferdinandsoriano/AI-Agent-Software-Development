import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/states/page-header';

export const metadata: Metadata = { title: 'Pull request not found' };

export default function PullRequestNotFound() {
  return (
    <>
      <PageHeader title="Pull request not found" description="This pull request doesn’t exist, or it belongs to another organization." />
      <Link href="/repositories" className="inline-block py-1 text-sm underline underline-offset-4">
        Back to repositories
      </Link>
    </>
  );
}
