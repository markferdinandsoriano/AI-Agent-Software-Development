import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { completedProject, project, run, task } from '../../../test/project-fixtures';
import { ProjectTotals } from './project-totals';

describe('ProjectTotals', () => {
  it('shows usage first and the API-equivalent cost as a muted figure, with the test-transport label (Phase 7 ux §8.26)', () => {
    const { container } = render(<ProjectTotals project={completedProject()} />);
    const card = screen.getByRole('region', { name: 'Usage' });
    const total = within(card).getByText('API-equivalent cost').nextElementSibling;
    expect(total).toHaveTextContent('$0.013200');
    expect(total).toHaveTextContent('Test transport');
    expect(total).toHaveClass('text-muted-foreground');
    expect(container.querySelector('.text-2xl')).toBeNull();
    expect(within(card).getAllByRole('term').map((term) => term.textContent)).toEqual(['Runs', 'Input tokens', 'Output tokens', 'API-equivalent cost']);
    expect(within(card).getByText('Runs').nextElementSibling).toHaveTextContent('2');
    expect(within(card).getByText('Input tokens').nextElementSibling).toHaveTextContent('3,000');
    expect(within(card).getByText('Output tokens').nextElementSibling).toHaveTextContent('1,250');
    expect(within(card).queryByText('Cache read tokens')).not.toBeInTheDocument();
    expect(card).toHaveTextContent(
      'Includes every run, including failed, retried and deferred ones. API-equivalent cost is reported by the Claude CLI for each call; a subscription doesn’t charge it. Codex doesn’t report one.',
    );
  });

  it('shows zero cost verbatim and cache tokens when present, without a test label for real runs', () => {
    const root = task();
    render(
      <ProjectTotals
        project={project({
          runs: [run(root.id)],
          totals: { runCount: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 12, cacheWriteTokens: 0, costUsd: '0.000000', costPartial: false },
        })}
      />,
    );
    expect(screen.getByText('$0.000000')).toBeInTheDocument();
    expect(screen.getByText('Cache read tokens').nextElementSibling).toHaveTextContent('12');
    expect(screen.getByText('Cache write tokens').nextElementSibling).toHaveTextContent('0');
    expect(screen.queryByText('Test transport')).not.toBeInTheDocument();
  });

  it('reads a cost no call reported as “Not reported”, and a partial one as partial', () => {
    const { rerender } = render(<ProjectTotals project={project({ totals: { runCount: 1, inputTokens: 5, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: null, costPartial: false } })} />);
    expect(screen.getByText('API-equivalent cost').nextElementSibling).toHaveTextContent('Not reported');
    rerender(<ProjectTotals project={project({ totals: { runCount: 2, inputTokens: 5, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: '0.010000', costPartial: true } })} />);
    expect(screen.getByText('API-equivalent cost').nextElementSibling).toHaveTextContent('$0.010000 partial (some runs didn’t report a cost)');
  });
});
