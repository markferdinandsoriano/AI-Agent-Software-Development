import { redirect } from 'next/navigation';
import { getMe } from '@/lib/session';

export default async function HomePage() {
  const me = await getMe();
  if (!me.ok) redirect('/login');
  return (
    <main id="main-content" tabIndex={-1} className="p-8 outline-none">
      <h1 className="text-xl font-semibold">Signed in as {me.data.user.name}</h1>
    </main>
  );
}
