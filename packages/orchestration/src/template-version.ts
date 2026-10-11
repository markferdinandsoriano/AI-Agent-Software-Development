/**
 * The template version that drives the lint and smoke gates. `null` is a linked repository (ADR 0018): it has no
 * template, so until its checks follow `checkCapabilities` (checkSupport) it is treated as template v0 (optional steps
 * skipped). Until the worker handles link jobs (slice 2), no linked repository becomes ready, so no run reaches one here.
 */
export function templateVersionOf(templateVersion: number | null): number {
  return templateVersion ?? 0;
}
