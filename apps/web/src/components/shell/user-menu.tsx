import { LogOut } from 'lucide-react';
import { type Me, MEMBER_ROLE_LABELS } from '@aico/shared';
import { Badge, Button } from '@aico/ui';
import { logoutAction } from '@/lib/actions/auth';

export function UserMenu({ me }: { me: Me }) {
  return (
    <div className="flex items-center gap-2">
      <div className="hidden min-w-0 text-right sm:block">
        <p className="truncate text-sm font-medium">{me.user.name}</p>
        <p className="truncate text-xs text-muted-foreground">{me.user.email}</p>
      </div>
      {me.activeOrganization ? <Badge variant="outline">{MEMBER_ROLE_LABELS[me.activeOrganization.role]}</Badge> : null}
      <form action={logoutAction}>
        <Button type="submit" variant="ghost" size="icon" aria-label="Sign out">
          <LogOut aria-hidden="true" />
        </Button>
      </form>
    </div>
  );
}
