import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SignInFailedBanner } from './banners';
import { CredentialKeyBanner } from './credential-key-banner';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }), usePathname: () => '/mcp' }));

describe('SignInFailedBanner', () => {
  it('takes focus on arrival, explains without detail, and dismisses to the heading', async () => {
    const user = userEvent.setup();
    render(
      <main id="main-content">
        <h1>MCP Servers</h1>
        <SignInFailedBanner />
      </main>,
    );
    const banner = screen.getByRole('alert');
    expect(banner).toHaveFocus();
    expect(banner).toHaveTextContent('Sign-in didn’t finish');
    expect(banner).toHaveTextContent('Nothing was connected.');
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(replace).toHaveBeenCalledWith('/mcp');
    expect(screen.getByRole('heading', { name: 'MCP Servers' })).toHaveFocus();
  });
});

describe('CredentialKeyBanner', () => {
  it('tells whoever runs the platform which key to set and how to generate it', () => {
    render(<CredentialKeyBanner />);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Servers can’t be added yet');
    expect(note).toHaveTextContent('INTEGRATION_CREDENTIALS_KEY');
    expect(note).toHaveTextContent('openssl rand -base64 32');
  });
});
