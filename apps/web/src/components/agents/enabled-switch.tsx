'use client';

import { useId } from 'react';
import { Label, Switch } from '@aico/ui';
import type { ActionState } from '@/lib/actions/state';

/** Submits `enabled=on` only when checked. After a failed submit the entered choice wins; otherwise `defaultChecked`. */
export function EnabledSwitch({ state, defaultChecked }: { state: ActionState; defaultChecked: boolean }) {
  const id = useId();
  return (
    <div className="flex items-center gap-3">
      <Switch id={id} name="enabled" defaultChecked={state.status === 'error' ? state.values.enabled === 'on' : defaultChecked} />
      <Label htmlFor={id}>Enabled</Label>
    </div>
  );
}
