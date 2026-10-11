import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ExternalBoard } from '@aico/shared';
import { externalBoard, mcpId } from '../../../test/mcp-fixtures';
import type { ImportConnection } from './import-flow';
import { SourceStep } from './source-step';

const connection = (name: string): ImportConnection => ({ id: mcpId(), name, provider: 'clickup', status: 'connected', authType: 'bearer', host: 'mcp.clickup.com', boardCount: 1 });
const first = connection('Alpha');
const second = connection('Beta');
const boardsBy: Record<string, ExternalBoard[]> = {
  [first.id]: [externalBoard({ name: 'Alpha board' })],
  [second.id]: [externalBoard({ name: 'Beta board one' }), externalBoard({ name: 'Beta board two' })],
};

/** Stands in for the page: changing the server swaps the connection and its boards, as `router.replace` does. */
function Harness({ onContinue }: { onContinue: (boardId: string) => void }) {
  const [current, setCurrent] = useState(first);
  return (
    <SourceStep
      connections={[first, second]}
      hasServers
      hasBoardServers
      waiting={[]}
      connection={current}
      boards={boardsBy[current.id] ?? []}
      initialBoardId={null}
      unavailable={false}
      onConnection={(id) => setCurrent(id === second.id ? second : first)}
      onContinue={onContinue}
    />
  );
}

describe('SourceStep', () => {
  it('forgets the chosen board when the server changes, so Continue asks for a board again', async () => {
    const user = userEvent.setup();
    const onContinue = vi.fn();
    render(<Harness onContinue={onContinue} />);
    await user.click(screen.getByRole('radio', { name: 'Alpha board' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Server' }), second.id);
    expect(screen.getByRole('combobox', { name: 'Server' })).toHaveFocus();
    for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Continue to select tasks' }));
    expect(onContinue).not.toHaveBeenCalled();
    expect(screen.getByText('Choose a board.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Beta board one' })).toHaveFocus();
    await user.click(screen.getByRole('radio', { name: 'Beta board two' }));
    await user.click(screen.getByRole('button', { name: 'Continue to select tasks' }));
    expect(onContinue).toHaveBeenCalledWith(boardsBy[second.id]?.[1]?.id);
  });

  it('never submits a board that is no longer listed', async () => {
    const user = userEvent.setup();
    const onContinue = vi.fn();
    const props = { connections: [first, second], hasServers: true, hasBoardServers: true, waiting: [], initialBoardId: null, unavailable: false, onConnection: vi.fn(), onContinue };
    const { rerender } = render(<SourceStep {...props} connection={first} boards={boardsBy[first.id] ?? []} />);
    await user.click(screen.getByRole('radio', { name: 'Alpha board' }));
    // The URL changed under the step (Back, a shared link): the old board isn't in the new list.
    rerender(<SourceStep {...props} connection={second} boards={boardsBy[second.id] ?? []} />);
    await user.click(screen.getByRole('button', { name: 'Continue to select tasks' }));
    expect(onContinue).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: 'Beta board one' })).toHaveFocus();
  });

  it('clears the board error when the server changes', async () => {
    const user = userEvent.setup();
    render(<Harness onContinue={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Continue to select tasks' }));
    expect(screen.getByText('Choose a board.')).toBeInTheDocument();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Server' }), second.id);
    expect(screen.queryByText('Choose a board.')).not.toBeInTheDocument();
  });
});
