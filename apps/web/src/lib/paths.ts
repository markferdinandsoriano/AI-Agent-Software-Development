function hasUnsafeChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f || char === '\\') return true;
  }
  return false;
}

/**
 * Only allow same-origin relative paths as post-login redirect targets. Control characters, spaces and
 * backslashes are rejected outright because browsers strip or rewrite them (e.g. "/\t/evil.example" becomes
 * "//evil.example"); the survivor is re-serialised through URL so only a normalised path is ever returned.
 */
export function safeNextPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || hasUnsafeChar(value)) {
    return '/';
  }
  try {
    const url = new URL(value, 'http://n');
    if (url.origin !== 'http://n' || url.pathname.startsWith('//')) return '/';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}
