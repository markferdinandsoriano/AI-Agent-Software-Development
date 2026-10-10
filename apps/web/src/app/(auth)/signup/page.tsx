import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader } from '@aico/ui';
import { SignupForm } from './signup-form';

export const metadata: Metadata = { title: 'Create your company' };

export default function SignupPage() {
  return (
    <Card>
      <CardHeader>
        <h1 className="text-xl font-semibold">Create your company</h1>
        <CardDescription>You will be its owner. Departments are set up for you; agents are registered by you.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <SignupForm />
        <p className="text-sm text-muted-foreground">
          Already have an account?{' '}
          <Link className="font-medium text-foreground underline underline-offset-4" href="/login">
            Sign in
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
