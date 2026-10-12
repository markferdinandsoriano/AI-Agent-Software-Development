import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_QUALITY_POLICY } from '@aico/shared';
import { updateQualityPolicyAction } from '@/lib/actions/organization-settings';
import { QualityPolicyForm } from './quality-policy';
import { QualityPolicyView } from './quality-policy-view';

vi.mock('@/lib/actions/organization-settings', () => ({ updateQualityPolicyAction: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

const policy = { ...DEFAULT_QUALITY_POLICY, v: 1 as const };

beforeEach(() => vi.mocked(updateQualityPolicyAction).mockReset());

describe('QualityPolicyForm (Phase 5 ux §11.3)', () => {
  it('labels four switches and two selects, with recommended defaults and static off-lines', async () => {
    render(<QualityPolicyForm policy={policy} />);
    expect(screen.getByRole('group', { name: 'Checks and reviews' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Blocking and fixes' })).toBeInTheDocument();
    const review = screen.getByRole('switch', { name: 'Security review' });
    expect(review).toHaveAccessibleDescription('A Security agent reads each change and reports vulnerabilities. Each review is a model run on your AI subscription.');
    expect(screen.getByLabelText('Block merging at')).toHaveDisplayValue('High and above (recommended)');
    expect(screen.getByLabelText('Fix rounds')).toHaveDisplayValue('2 (recommended)');
    expect(screen.queryByText('Pull requests merge without a security review.')).not.toBeInTheDocument();
    await userEvent.setup().click(review);
    expect(screen.getByText('Pull requests merge without a security review.')).toBeInTheDocument();
  });

  it('submits every field as one policy', async () => {
    vi.mocked(updateQualityPolicyAction).mockResolvedValue({ status: 'success', message: 'Quality policy saved.' });
    render(<QualityPolicyForm policy={policy} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('switch', { name: 'Lint' }));
    await user.selectOptions(screen.getByLabelText('Fix rounds'), '0');
    await user.click(screen.getByRole('button', { name: 'Save quality policy' }));
    await waitFor(() => expect(updateQualityPolicyAction).toHaveBeenCalled());
    const data = vi.mocked(updateQualityPolicyAction).mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(data.entries())).toEqual({ lint: 'off', audit: 'on', securityReview: 'on', qaReview: 'on', blockSeverity: 'high', maxRemediationRounds: '0' });
  });
});

describe('QualityPolicyView (Phase 5 ux §11.4)', () => {
  it('shows the policy as text and who can change it', () => {
    render(<QualityPolicyView policy={{ ...policy, audit: false, blockSeverity: 'critical' }} />);
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText('Dependency audit').nextElementSibling).toHaveTextContent('Off');
    expect(screen.getByText('Block merging at').nextElementSibling).toHaveTextContent('Critical only');
    expect(screen.getByText('Only the owner can change the quality policy.')).toBeInTheDocument();
  });
});
