import { type ReactNode, Suspense } from 'react';
import { RouteFocus } from '@/components/shell/route-focus';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      >
        Skip to main content
      </a>
      <main id="main-content" tabIndex={-1} className="flex min-h-dvh items-center justify-center px-4 py-12 outline-none">
        <div className="w-full max-w-sm">
          <p className="mb-6 text-center text-sm font-semibold tracking-tight">AI Company</p>
          <Suspense>
            <RouteFocus />
          </Suspense>
          {children}
        </div>
      </main>
    </>
  );
}
