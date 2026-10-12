'use client';

import { Menu } from 'lucide-react';
import { useState } from 'react';
import { Button, Dialog, DialogTrigger, DrawerContent } from '@aico/ui';
import { SidebarNav } from './sidebar-nav';

export function MobileNav({ pendingApprovals = null }: { pendingApprovals?: number | null }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open navigation">
          <Menu aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DrawerContent title="Navigation">
        <SidebarNav onNavigate={() => setOpen(false)} pendingApprovals={pendingApprovals} />
      </DrawerContent>
    </Dialog>
  );
}
