import { Alert } from '@aico/ui';

/** §3.4: Owner/Admin only, when INTEGRATION_CREDENTIALS_KEY isn't set (REQ-41). */
export function CredentialKeyBanner() {
  return (
    <Alert variant="warning" role="note" title="Servers can’t be added yet">
      This platform has no credential key, so it can’t store tokens. Whoever runs it sets <code className="font-mono">INTEGRATION_CREDENTIALS_KEY</code> on the API
      and the worker (generate one with <code className="font-mono">openssl rand -base64 32</code>), then restarts both.
    </Alert>
  );
}
