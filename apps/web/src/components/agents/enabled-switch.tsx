'use client';

import { useId } from 'react';
import { Label, Switch } from '@aico/ui';
import type { ActionState } from '@/lib/actions/state';

/**
 * Submits `enabled=on` only when checked. After a failed submit the entered choice wins; otherwise `defaultChecked`.
 * A suspended agent was disabled by its token limit; turning it on clears the suspension (the API does it).
 */
export function EnabledSwitch({ state, defaultChecked, suspended = false }: { state: ActionState; defaultChecked: boolean; suspended?: boolean }) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center gap-3">
        <Switch
          id={id}
          name="enabled"
          aria-describedby={suspended ? hintId : undefined}
          defaultChecked={state.status === 'error' ? state.values.enabled === 'on' : defaultChecked}
        />
        <Label htmlFor={id}>Enabled</Label>
      </div>
      {suspended ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          Suspended: a run went over its token limit. Turning this on clears the suspension.
        </p>
      ) : null}
    </div>
  );
}
