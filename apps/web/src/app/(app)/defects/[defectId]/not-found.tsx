import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/states/page-header';

export const metadata: Metadata = { title: 'Defect not found' };

export default function DefectNotFound() {
  return (
    <>
      <PageHeader title="Defect not found" description="This defect doesn’t exist, or it belongs to another organization." />
      <Link href="/defects" className="inline-block py-1 text-sm underline underline-offset-4">
        Back to defects
      </Link>
    </>
  );
}
