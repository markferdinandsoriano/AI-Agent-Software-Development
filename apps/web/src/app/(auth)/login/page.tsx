import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader } from '@aico/ui';
import { safeNextPath } from '@/lib/paths';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <Card>
      <CardHeader>
        <h1 className="text-xl font-semibold">Sign in</h1>
        <CardDescription>Manage your AI organization.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <LoginForm next={safeNextPath(next)} />
        <p className="text-sm text-muted-foreground">
          New here?{' '}
          <Link className="font-medium text-foreground underline underline-offset-4" href="/signup">
            Create a company
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
