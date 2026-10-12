'use client';

import { Button } from '@aico/ui';

/** "Reload" after a write whose outcome is unknown (GitHub ux §0.8): a full reload shows the current state. */
export function ReloadButton() {
  return (
    <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => window.location.reload()}>
      Reload
    </Button>
  );
}
