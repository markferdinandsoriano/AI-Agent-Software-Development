'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { type ReactNode, useId } from 'react';
import { Label, Select } from '@aico/ui';

/**
 * A labelled native select that applies itself on change by replacing one query parameter (scroll kept, focus stays
 * on the select, so there is no change of context). Paging cursors are dropped because the result set changed.
 */
export function FilterSelect({ param, label, value, children }: { param: string; label: string; value: string; children: ReactNode }) {
  const id = useId();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select
        id={id}
        name={param}
        value={value}
        onChange={(event) => {
          const next = new URLSearchParams(searchParams.toString());
          if (event.target.value) next.set(param, event.target.value);
          else next.delete(param);
          next.delete('cursor');
          const query = next.toString();
          router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
        }}
        className="w-full sm:w-56"
      >
        {children}
      </Select>
    </div>
  );
}
