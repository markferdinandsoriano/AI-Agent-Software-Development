/**
 * The npm compatibility check of a linked repository (ADR 0018, C-11): read at the target branch head from the root
 * tree (lockfile existence only, so a large package-lock.json is fine) and `package.json` (at most 1 MB). `build` and
 * `test` scripts are required; `lint` and `smoke` are optional and recorded as capabilities.
 */
export const INCOMPATIBLE_REASONS = ['no_package_json', 'package_json_invalid', 'no_lockfile', 'not_npm', 'missing_script_build', 'missing_script_test'] as const;
export type IncompatibleReason = (typeof INCOMPATIBLE_REASONS)[number];

export interface CheckCapabilities {
  lint: boolean;
  smoke: boolean;
}

export type CompatibilityResult = { ok: true; capabilities: CheckCapabilities; scripts: Record<string, string> } | { ok: false; reason: IncompatibleReason };

export const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;

export interface CompatibilityInput {
  /** The root package.json text, or null when the file does not exist. */
  packageJson: string | null;
  hasPackageLock: boolean;
  hasPnpmLock: boolean;
  hasYarnLock: boolean;
}

function scriptsOf(manifest: unknown): Record<string, string> | null {
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) return null;
  const scripts = (manifest as { scripts?: unknown }).scripts;
  if (scripts === undefined) return {};
  if (typeof scripts !== 'object' || scripts === null || Array.isArray(scripts)) return null;
  return Object.fromEntries(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== ''));
}

export function checkCompatibility(input: CompatibilityInput): CompatibilityResult {
  if (input.packageJson === null) return { ok: false, reason: 'no_package_json' };
  if (Buffer.byteLength(input.packageJson, 'utf8') > MAX_PACKAGE_JSON_BYTES) return { ok: false, reason: 'package_json_invalid' };
  let manifest: unknown;
  try {
    manifest = JSON.parse(input.packageJson);
  } catch {
    return { ok: false, reason: 'package_json_invalid' };
  }
  const scripts = scriptsOf(manifest);
  if (scripts === null) return { ok: false, reason: 'package_json_invalid' };
  if (!input.hasPackageLock) return { ok: false, reason: input.hasPnpmLock || input.hasYarnLock ? 'not_npm' : 'no_lockfile' };
  if (!scripts.build) return { ok: false, reason: 'missing_script_build' };
  if (!scripts.test) return { ok: false, reason: 'missing_script_test' };
  return { ok: true, capabilities: { lint: Boolean(scripts.lint), smoke: Boolean(scripts.smoke) }, scripts };
}
