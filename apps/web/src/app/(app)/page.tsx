import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Button } from '@aico/ui';
import { logoutAction } from '@/lib/actions/auth';
import { homeGate, unavailableHeading } from '@/lib/home-gate';
import { getMe } from '@/lib/session';

export default async function HomePage() {
  const me = await getMe();
  const gate = homeGate(me);
  if (gate === 'sign-in') redirect('/login');
  if (!me.ok) {
    return (
      <main id="main-content" tabIndex={-1} className="p-8 outline-none">
        <h1 className="text-xl font-semibold">{unavailableHeading(me.error.code)}</h1>
        <p role="alert" className="mt-2 text-sm text-muted-foreground">
          {me.error.message}
        </p>
        <Link className="mt-4 inline-block text-sm font-medium underline underline-offset-4" href="/">
          Try again
        </Link>
      </main>
    );
  }
  return (
    <main id="main-content" tabIndex={-1} className="p-8 outline-none">
      <h1 className="text-xl font-semibold">Signed in as {me.data.user.name}</h1>
      <form action={logoutAction} className="mt-4">
        <Button type="submit" variant="outline">
          Sign out
        </Button>
      </form>
    </main>
  );
}
