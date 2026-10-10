import { Button } from '@aico/ui';
import { logoutAction } from '@/lib/actions/auth';

export function NoOrganization({ name }: { name: string }) {
  return (
    <main id="main-content" tabIndex={-1} className="mx-auto grid max-w-md gap-4 px-4 py-24 text-center outline-none">
      <h1 className="text-xl font-semibold">You’re not part of an organization</h1>
      <p className="text-sm text-muted-foreground">
        {name}, your account is no longer a member of any organization. Ask an owner for a new invitation link.
      </p>
      <form action={logoutAction}>
        <Button type="submit" variant="outline">
          Sign out
        </Button>
      </form>
    </main>
  );
}
