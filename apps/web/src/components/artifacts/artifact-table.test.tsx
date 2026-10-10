import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ArtifactSummary } from '@aico/shared';
import { formatDateTime } from '@/lib/format';
import { ArtifactTable } from './artifact-table';

const row = (overrides: Partial<ArtifactSummary> = {}): ArtifactSummary => ({
  id: '0190a000-0000-7000-8000-0000000000a1',
  kind: 'technical_plan',
  version: 1,
  title: 'Write the technical plan <script>',
  schemaId: 'engineering_lead.technical_plan',
  schemaVersion: 1,
  project: { id: '0190a000-0000-7000-8000-0000000000b1', name: 'Spring launch' },
  task: { id: '0190a000-0000-7000-8000-0000000000c1', title: 'Write the technical plan', status: 'succeeded' },
  createdByAgent: { id: '0190a000-0000-7000-8000-0000000000d1', name: 'Eli Lead', role: 'ENGINEERING_LEAD', archived: false, enabled: true, suspended: false },
  sizeBytes: 100,
  sha256: 'b'.repeat(64),
  createdAt: '2026-10-10T09:00:00.000Z',
  ...overrides,
});

describe('ArtifactTable', () => {
  it('lists each artifact with one link, its kind, project, version, author and date', () => {
    render(<ArtifactTable items={[row()]} />);
    const table = screen.getByRole('region', { name: 'Artifacts' });
    const [, bodyRow] = within(table).getAllByRole('row');
    expect(within(bodyRow!).getAllByRole('link')).toHaveLength(1);
    const link = within(bodyRow!).getByRole('link', { name: 'Write the technical plan <script>' });
    expect(link).toHaveAttribute('href', '/artifacts/0190a000-0000-7000-8000-0000000000a1');
    expect(within(bodyRow!).getByText('Technical plan')).toBeInTheDocument();
    expect(within(bodyRow!).getByText('Spring launch · Version 1')).toBeInTheDocument();
    expect(within(bodyRow!).getByText('Eli Lead')).toBeInTheDocument();
    expect(within(bodyRow!).getByText('· Engineering Team Lead')).toBeInTheDocument();
    expect(within(bodyRow!).getByText(formatDateTime('2026-10-10T09:00:00.000Z'))).toBeInTheDocument();
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Document', 'Kind', 'Project', 'Version', 'Written by', 'Created']);
  });
});
