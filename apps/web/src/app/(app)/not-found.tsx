import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/states/page-header';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <>
      <PageHeader title="Page not found" description="This page does not exist, or it has moved." />
      <Link href="/" className="text-sm underline underline-offset-4">
        Back to Company Overview
      </Link>
    </>
  );
}
