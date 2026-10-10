import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ArtifactDetail } from '@aico/shared';
import { ArtifactDetailView } from './artifact-detail';

const at = '2026-10-10T09:00:00.000Z';
const id = '0190a000-0000-7000-8000-0000000000a1';
const detail = (overrides: Partial<ArtifactDetail> = {}): ArtifactDetail => ({
  id,
  kind: 'requirements',
  version: 1,
  title: 'Specify requirements',
  schemaId: 'business_analyst.requirements',
  schemaVersion: 2,
  project: { id: '0190a000-0000-7000-8000-0000000000b1', name: 'Spring launch' },
  task: { id: '0190a000-0000-7000-8000-0000000000c1', title: 'Specify requirements', status: 'succeeded' },
  createdByAgent: { id: '0190a000-0000-7000-8000-0000000000d1', name: 'Bea Analyst', role: 'BUSINESS_ANALYST', archived: false, enabled: true, suspended: false },
  sizeBytes: 900,
  sha256: 'a'.repeat(64),
  createdAt: at,
  content: { summary: 'S', userStories: [], functionalRequirements: [], nonFunctionalRequirements: [], assumptions: [], openQuestions: [] },
  versions: [{ id, version: 1, createdAt: at }],
  inputArtifacts: [],
  pullRequest: null,
  ...overrides,
});

describe('ArtifactDetailView: Phase 4 kinds', () => {
  it('links a code change to its merged pull request, with its own caveat', () => {
    const pr = { id: '0190a000-0000-7000-8000-0000000000e1', number: 2, repositoryId: '0190a000-0000-7000-8000-0000000000e2', repositoryName: 'launch-plan' };
    render(
      <ArtifactDetailView
        artifact={detail({
          kind: 'code_change',
          schemaId: 'engineer.code_change',
          title: 'Build the briefs API',
          content: { summary: 'S', approach: 'A', testsAdded: [], followUps: [] },
          pullRequest: pr,
        })}
      />,
    );
    expect(screen.getByRole('link', { name: '#2 in launch-plan' })).toHaveAttribute('href', `/pull-requests/${pr.id}`);
    expect(screen.getByText('Result').nextElementSibling).toHaveTextContent('Merged');
    expect(screen.getByText(/^Written by an AI agent\. The files changed come from the commit, not from the agent;/)).toBeInTheDocument();
    expect(screen.getByText('File: code_change-v1.md')).toBeInTheDocument();
  });
  it('words the design spec caveat', () => {
    render(<ArtifactDetailView artifact={detail({ kind: 'design_spec', schemaId: 'ui_ux.design_spec', content: {} })} />);
    expect(
      screen.getByText('Written by an AI agent and checked only for format and for story ids that exist in the backlog. Review it before acting on it.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Pull request')).not.toBeInTheDocument();
  });
});

describe('ArtifactDetailView', () => {
  it('renders the header, the download link with its kind and version, and the file name', () => {
    render(<ArtifactDetailView artifact={detail()} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Specify requirements' })).toBeInTheDocument();
    const download = screen.getByRole('link', { name: 'Download Markdown: Requirements, version 1' });
    expect(download).toHaveAttribute('href', `/api/artifacts/${id}/markdown`);
    expect(download).not.toHaveAttribute('download');
    expect(screen.getByText('File: requirements-v1.md')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Spring launch' })).toHaveAttribute('href', '/projects/0190a000-0000-7000-8000-0000000000b1');
    expect(screen.getByText('Version 1')).toBeInTheDocument();
  });

  it('shows provenance: who wrote it, from which task, what it was based on, and the integrity result', () => {
    render(<ArtifactDetailView artifact={detail({ createdByAgent: { ...detail().createdByAgent, archived: true } })} />);
    const about = screen.getByRole('region', { name: 'About this document' });
    expect(within(about).getByRole('link', { name: 'Bea Analyst' })).toHaveAttribute('href', '/organization/agents/0190a000-0000-7000-8000-0000000000d1');
    expect(within(about).getByText('Archived')).toBeInTheDocument();
    expect(within(about).getByRole('link', { name: '“Specify requirements”' })).toHaveAttribute(
      'href',
      '/projects/0190a000-0000-7000-8000-0000000000b1#task-0190a000-0000-7000-8000-0000000000c1',
    );
    expect(within(about).getByText('The project brief and the CEO’s plan.')).toBeInTheDocument();
    expect(within(about).getByText('Content matched its stored fingerprint when this page loaded.')).toBeInTheDocument();
    expect(screen.getByText('Written by an AI agent and checked only for format and for references to ids that exist. Review it before acting on it.')).toBeInTheDocument();
    expect(screen.queryByText('a'.repeat(64))).not.toBeInTheDocument();
  });

  it('links each input artifact it was based on', () => {
    const input = { id: '0190a000-0000-7000-8000-0000000000e1', kind: 'requirements' as const, version: 1, title: 'Specify requirements' };
    render(<ArtifactDetailView artifact={detail({ kind: 'backlog', schemaId: 'product_manager.backlog', inputArtifacts: [input] })} />);
    expect(screen.getByRole('link', { name: 'Requirements, version 1' })).toHaveAttribute('href', `/artifacts/${input.id}`);
  });

  it('hides the version switcher when there is one version', () => {
    render(<ArtifactDetailView artifact={detail()} />);
    expect(screen.queryByRole('navigation', { name: 'Versions' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Version 1 of 1/)).not.toBeInTheDocument();
  });

  it('shows a version switcher with the current version and an older-version note', () => {
    const v2 = '0190a000-0000-7000-8000-0000000000a2';
    const versions = [
      { id, version: 1, createdAt: at },
      { id: v2, version: 2, createdAt: '2026-10-11T09:00:00.000Z' },
    ];
    const { unmount } = render(<ArtifactDetailView artifact={detail({ versions })} />);
    const nav = screen.getByRole('navigation', { name: 'Versions' });
    expect(within(nav).getByRole('link', { name: 'Version 1' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Version 2 (latest)' })).toHaveAttribute('href', `/artifacts/${v2}`);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Older version');
    expect(note).toHaveTextContent('You’re viewing version 1. Version 2 is the latest, and later planning steps use the latest.');
    expect(within(note).getByRole('link', { name: 'Go to version 2' })).toHaveAttribute('href', `/artifacts/${v2}`);
    unmount();

    render(<ArtifactDetailView artifact={detail({ id: v2, version: 2, versions })} />);
    expect(screen.getByRole('link', { name: 'Version 2 (latest)' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });
});
