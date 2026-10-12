import { type Severity, SEVERITIES } from '@aico/shared';
import { z } from 'zod';

/**
 * `npm audit --json` (v2 report) parsing (Phase 5, ADR 0012). The report is tool output from the registry: parsed with
 * Zod, size-capped, and reduced to at most 200 advisories `{ id, package, severity, title, url, range, fixAvailable }`.
 */

export interface Advisory {
  id: string;
  package: string;
  severity: Severity;
  title: string;
  url: string | null;
  range: string;
  fixAvailable: boolean;
}

export const MAX_ADVISORIES = 200;

const viaSchema = z.object({
  source: z.union([z.number(), z.string()]),
  name: z.string().max(214),
  title: z.string().max(1000).optional(),
  url: z.string().max(2000).optional(),
  severity: z.string(),
  range: z.string().max(500).optional(),
});

const reportSchema = z.object({
  auditReportVersion: z.literal(2),
  vulnerabilities: z.record(
    z.string(),
    z.object({
      name: z.string(),
      severity: z.string(),
      via: z.array(z.unknown()).max(500),
      range: z.string().optional(),
      fixAvailable: z.unknown().optional(),
    }),
  ),
});

/** npm's levels (info, low, moderate, high, critical) onto the defect severities. */
export function npmSeverity(value: string): Severity {
  switch (value) {
    case 'critical':
      return 'critical';
    case 'high':
      return 'high';
    case 'moderate':
      return 'medium';
    default:
      return 'low';
  }
}

/** The advisories of a report, deduplicated by (id, package), most severe first; null when it is not a v2 report. */
export function parseAuditReport(text: string): Advisory[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = reportSchema.safeParse(raw);
  if (!parsed.success) return null;
  const seen = new Map<string, Advisory>();
  for (const vulnerability of Object.values(parsed.data.vulnerabilities)) {
    for (const entry of vulnerability.via) {
      const via = viaSchema.safeParse(entry);
      if (!via.success) continue;
      const id = String(via.data.source).slice(0, 64);
      const key = `${id}|${via.data.name}`;
      if (seen.has(key)) continue;
      seen.set(key, {
        id,
        package: via.data.name,
        severity: npmSeverity(via.data.severity),
        title: (via.data.title ?? `Advisory ${id}`).slice(0, 200) || `Advisory ${id}`,
        url: via.data.url && /^https:\/\//.test(via.data.url) ? via.data.url : null,
        range: (via.data.range ?? vulnerability.range ?? '').slice(0, 200),
        fixAvailable: vulnerability.fixAvailable !== false && vulnerability.fixAvailable !== undefined,
      });
    }
  }
  return [...seen.values()].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)).slice(0, MAX_ADVISORIES);
}
