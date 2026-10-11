'use client';

import { useCallback, useState } from 'react';
import { type ActionState, errorsFor } from '@/lib/actions/state';

const NONE: ReadonlySet<string> = new Set();

/**
 * A form's field errors that clear as the user edits the field (GitHub ux §4.5: "then on change for fields already in
 * error"): `clear(key)` drops that field's message and `aria-invalid` until the next submit's state. Cleared keys belong
 * to one action state, so a new result shows its errors again.
 */
export function useFieldErrors(state: ActionState) {
  const [cleared, setCleared] = useState<{ state: ActionState; keys: ReadonlySet<string> }>({ state, keys: NONE });
  const keys = cleared.state === state ? cleared.keys : NONE;
  const clear = useCallback(
    (key: string) =>
      setCleared((previous) => {
        const base = previous.state === state ? previous.keys : NONE;
        return base.has(key) ? previous : { state, keys: new Set([...base, key]) };
      }),
    [state],
  );
  const errors = (key: string): string[] | undefined => (keys.has(key) ? undefined : errorsFor(state, key));
  return { errors, clear, isCleared: (key: string) => keys.has(key) };
}
