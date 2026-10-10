'use client';

import { ChevronsUpDown } from 'lucide-react';
import { useRef } from 'react';
import type { Me } from '@aico/shared';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@aico/ui';
import { switchOrganizationAction } from '@/lib/actions/auth';

export function OrgSwitcher({ me }: { me: Me }) {
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const active = me.activeOrganization;
  if (!active) return null;
  if (me.memberships.length < 2) return <span className="truncate text-sm font-medium">{active.organizationName}</span>;
  return (
    <form ref={formRef} action={switchOrganizationAction} className="min-w-0 max-w-full">
      <input ref={inputRef} type="hidden" name="organizationId" defaultValue={active.organizationId} />
      {/* Non-modal: Radix hideOthers would aria-hide the shell root that contains the focused trigger, which trips axe aria-hidden-focus. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="w-full min-w-0 max-w-full justify-between sm:max-w-56" aria-label={`Organization: ${active.organizationName}. Switch organization`}>
            <span className="truncate">{active.organizationName}</span>
            <ChevronsUpDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Organizations</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={active.organizationId}
            onValueChange={(organizationId) => {
              if (!inputRef.current || organizationId === active.organizationId) return;
              inputRef.current.value = organizationId;
              formRef.current?.requestSubmit();
            }}
          >
            {me.memberships.map((m) => (
              <DropdownMenuRadioItem key={m.organizationId} value={m.organizationId}>
                <span className="truncate">{m.organizationName}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </form>
  );
}
