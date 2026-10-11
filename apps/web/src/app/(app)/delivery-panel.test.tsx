import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DeliveryPanel } from './delivery-panel';

describe('DeliveryPanel (Phase 6 ux §17)', () => {
  it('shows the three delivery figures with links, and the unhealthy word when any is unhealthy', () => {
    render(<DeliveryPanel delivery={{ releasesInProduction: 2, environmentsUnhealthy: 1, productionApprovalsWaiting: 0 }} releasesEnabled />);
    expect(screen.getByRole('heading', { name: 'Delivery' })).toBeInTheDocument();
    expect(screen.getByText('Releases in production').nextElementSibling).toHaveTextContent('2');
    expect(screen.getByText('Unhealthy')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Releases' })).toHaveAttribute('href', '/releases');
    expect(screen.getByRole('link', { name: 'Environments' })).toHaveAttribute('href', '/environments');
    expect(screen.getByRole('link', { name: 'Approvals' })).toHaveAttribute('href', '/approvals');
    expect(screen.queryByText('Releases are turned off in the release policy.')).not.toBeInTheDocument();
  });

  it('invents no zeros when delivery is unavailable, and says when releases are off', () => {
    render(<DeliveryPanel delivery={null} releasesEnabled={false} />);
    expect(screen.getAllByText('Not available right now.')).toHaveLength(3);
    expect(screen.queryByText('Unhealthy')).not.toBeInTheDocument();
    expect(screen.getByText('Releases are turned off in the release policy.')).toBeInTheDocument();
  });
});
