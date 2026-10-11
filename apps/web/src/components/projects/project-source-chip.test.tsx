import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { ProjectSource } from '@aico/shared';
import { ImportedIcon, ProjectSourceChip, ProjectSourcePanel, ProjectSourceProvider } from './project-source-chip';

const source = (over: Partial<ProjectSource> = {}): ProjectSource => ({
  provider: 'clickup',
  connectionName: 'Work ClickUp',
  boardName: 'Sprint 12',
  importedAt: '2026-10-11T10:00:00.000Z',
  importedBy: { id: '0190a000-0000-7000-8000-000000000001', name: 'Olive Owner' },
  connectionRemoved: false,
  items: [
    { key: 'ENG-1', title: 'Login page', url: 'https://app.clickup.com/t/1' },
    { key: null, title: 'Logout', url: 'http://app.clickup.com/t/2' },
    { key: 'ENG-3', title: 'Signup', url: null },
  ],
  ...over,
});

function renderChip(value: ProjectSource) {
  return render(
    <ProjectSourceProvider>
      <ProjectSourceChip source={value} />
      <ProjectSourcePanel source={value} />
    </ProjectSourceProvider>,
  );
}

describe('ProjectSourceChip', () => {
  it('toggles the source list, keeping focus on the chip', async () => {
    const user = userEvent.setup();
    renderChip(source());
    const chip = screen.getByRole('button', { name: 'Imported from ClickUp · 3 tasks' });
    expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect(chip).toHaveAttribute('aria-controls', 'import-source');
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    await user.click(chip);
    expect(chip).toHaveAttribute('aria-expanded', 'true');
    expect(chip).toHaveFocus();
    expect(document.getElementById('import-source')).toHaveTextContent(/From the board “Sprint 12” on Work ClickUp\. Imported by Olive Owner on Oct 11, 2026/);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('links only https tasks, in a new tab with noopener', async () => {
    const user = userEvent.setup();
    renderChip(source());
    await user.click(screen.getByRole('button', { name: /Imported from ClickUp/ }));
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('Login page (opens in a new tab)');
    expect(links[0]).toHaveAttribute('href', 'https://app.clickup.com/t/1');
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('Logout')).toBeInTheDocument();
    expect(screen.getByText('Signup')).toBeInTheDocument();
  });

  it('says when the server was deleted later', async () => {
    const user = userEvent.setup();
    renderChip(source({ connectionRemoved: true, items: [{ key: null, title: 'Only', url: null }] }));
    await user.click(screen.getByRole('button', { name: 'Imported from ClickUp · 1 task' }));
    expect(screen.getByText('The server connection was deleted later. This list is kept.')).toBeInTheDocument();
  });
});

describe('ImportedIcon', () => {
  it('names the provider and renders nothing for hand-written or unknown projects', () => {
    const { rerender, container } = render(<ImportedIcon provider="clickup" />);
    const icon = screen.getByRole('img', { name: 'Imported from ClickUp' });
    expect(icon).toHaveAttribute('title', 'Imported from ClickUp');
    expect(icon).not.toHaveAttribute('tabindex');
    rerender(<ImportedIcon provider={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ImportedIcon provider="weird" />);
    expect(container).toBeEmptyDOMElement();
  });
});
