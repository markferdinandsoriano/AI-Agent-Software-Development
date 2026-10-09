'use client';

import { useEffect, useState } from 'react';
import { Button, Input, Label } from '@aico/ui';

/** The API returns the token only once (only its hash is stored), so the link cannot be shown again later. */
export function InviteLink({ path }: { path: string }) {
  const [url, setUrl] = useState('');
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    setUrl(`${window.location.origin}${path}`);
    setStatus('idle');
  }, [path]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
  }

  return (
    <div className="grid gap-1.5">
      <Label htmlFor="invite-link">Invitation link</Label>
      <div className="flex gap-2">
        <Input id="invite-link" readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
        <Button type="button" variant="outline" onClick={copy} disabled={url === ''} aria-label="Copy invitation link">
          Copy
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        This link will not be shown again, so copy it now. It is single use and expires in 72 hours.
      </p>
      <p
        role="status"
        aria-live="polite"
        className={status === 'failed' ? 'min-h-4 text-xs font-medium text-destructive' : 'min-h-4 text-xs font-medium text-success'}
      >
        {status === 'copied' ? 'Copied' : null}
        {status === 'failed' ? 'Could not copy. Select the link and copy it manually.' : null}
      </p>
    </div>
  );
}
