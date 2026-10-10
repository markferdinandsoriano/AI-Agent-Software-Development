'use client';

import { useTheme } from 'next-themes';
import { Toaster } from 'sonner';

/** Sonner ignores the `.dark` class, so hand it the resolved theme. */
export function ThemedToaster() {
  const { resolvedTheme } = useTheme();
  return <Toaster closeButton position="bottom-right" theme={resolvedTheme === 'dark' ? 'dark' : 'light'} />;
}
