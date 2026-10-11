import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/states/page-header';

export const metadata: Metadata = { title: 'Project not found' };

export default function ProjectNotFound() {
  return (
    <>
      <PageHeader title="Project not found" description="This project doesn’t exist, or it belongs to another organization." />
      <Link href="/projects" className="inline-block py-1 text-sm underline underline-offset-4">
        Back to projects
      </Link>
    </>
  );
}
