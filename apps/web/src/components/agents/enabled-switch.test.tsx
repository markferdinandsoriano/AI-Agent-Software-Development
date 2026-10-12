import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { EnabledSwitch } from './enabled-switch';

describe('EnabledSwitch', () => {
  it('has no hint for an agent that is not suspended', () => {
    render(<EnabledSwitch state={{ status: 'idle' }} defaultChecked />);
    expect(screen.getByRole('switch', { name: 'Enabled' })).not.toHaveAccessibleDescription();
  });

  it('explains that turning a suspended agent on clears the suspension', () => {
    render(<EnabledSwitch state={{ status: 'idle' }} defaultChecked={false} suspended />);
    expect(screen.getByRole('switch', { name: 'Enabled' })).toHaveAccessibleDescription(
      'Suspended: a run went over its token limit. Turning this on clears the suspension.',
    );
  });
});
