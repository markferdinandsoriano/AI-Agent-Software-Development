import { Badge } from '@aico/ui';
import { defectStatusBadge, gateResult, severityBadge, verdictBadge, type GateResult } from '@/lib/quality/format';

/**
 * Small Phase 5 building blocks (ux spec §0, §1): every severity, status and verdict is a word first; paths, CWE ids
 * and finding ids are monospace text that wraps anywhere and is never linkified.
 */

export const MONO = 'font-mono text-xs [overflow-wrap:anywhere]';
export const PROSE = 'max-w-prose whitespace-pre-wrap text-sm [overflow-wrap:anywhere]';
export const LINK = 'inline-block py-1 underline underline-offset-4 [overflow-wrap:anywhere]';
export const SUMMARY_ROW = 'cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

export function SeverityBadge({ severity }: { severity: string }) {
  const badge = severityBadge(severity);
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

export function DefectStatusBadge({ status }: { status: string }) {
  const badge = defectStatusBadge(status);
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

export function VerdictBadge({ verdict }: { verdict: string }) {
  const badge = verdictBadge(verdict);
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

export function GateResultBadge({ result }: { result: GateResult }) {
  return <Badge variant={result.variant}>{result.label}</Badge>;
}

export function GateStatusBadge({ status, prStatus = 'open' }: { status: string; prStatus?: string }) {
  return <GateResultBadge result={gateResult({ status }, { prStatus })} />;
}

/** "Blocking" (destructive badge) or muted "Not blocking" (§1.2); fixed when the defect was created, never recomputed. */
export function BlockingWord({ blocking }: { blocking: boolean }) {
  return blocking ? <Badge variant="destructive">Blocking</Badge> : <span className="text-xs text-muted-foreground">Not blocking</span>;
}

/** `{path}:{line}` or `{path}:{line}–{endLine}` in monospace, the line part tabular (§0.2). */
export function Location({ path, line, endLine }: { path: string; line?: number | null | undefined; endLine?: number | null | undefined }) {
  return (
    <code className={MONO}>
      {path}
      {line ? (
        <span className="tabular-nums">
          :{line}
          {endLine && endLine !== line ? `–${endLine}` : null}
        </span>
      ) : null}
    </code>
  );
}

/** `CWE-89` as monospace text with the accessible text "CWE 89" (U-4: never an external link). */
export function Cwe({ cwe }: { cwe: string }) {
  const number = /^CWE-(\d+)$/.exec(cwe)?.[1];
  return (
    <code className={MONO}>
      {number ? (
        <>
          <span aria-hidden="true">{cwe}</span>
          <span className="sr-only">CWE {number}</span>
        </>
      ) : (
        cwe
      )}
    </code>
  );
}

/** A middle dot between wrapping meta parts, hidden from screen readers. */
export const Dot = () => <span aria-hidden="true">·</span>;
