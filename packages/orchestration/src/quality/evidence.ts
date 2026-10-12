import { type TestCase } from '@aico/shared';
import { z } from 'zod';
import { ARTIFACT_INPUT_MAX_BYTES } from '@aico/shared';

/**
 * Inputs Phase 5 gives coding runs and reviewers: the test cases of the task's key (REQ-12, A-31), the parsed test
 * results (untrusted, size-capped, Zod-validated) and the review diff cap (REQ-38).
 */

/** The cases whose taskKeys include `key`, capped at 48 KB (emitted JSON) with a truncation flag. */
export function testCasesFor(cases: readonly TestCase[], key: string | null): { testCases: TestCase[]; truncated: boolean } {
  if (!key) return { testCases: [], truncated: false };
  const out: TestCase[] = [];
  let bytes = 2;
  for (const testCase of cases.filter((c) => c.taskKeys.includes(key))) {
    const size = Buffer.byteLength(JSON.stringify(testCase), 'utf8') + 1;
    if (bytes + size > ARTIFACT_INPUT_MAX_BYTES) return { testCases: out, truncated: true };
    out.push(testCase);
    bytes += size;
  }
  return { testCases: out, truncated: false };
}

export const TEST_RESULTS_MAX_BYTES = 64 * 1024;
export const REVIEW_DIFF_MAX_BYTES = 128 * 1024;
export const LOG_TAIL_FOR_QA_BYTES = 8 * 1024;

const vitestSchema = z.object({
  numTotalTests: z.number().int().nonnegative(),
  numPassedTests: z.number().int().nonnegative(),
  numFailedTests: z.number().int().nonnegative(),
  numPendingTests: z.number().int().nonnegative().optional(),
  success: z.boolean(),
  testResults: z
    .array(
      z.object({
        name: z.string().max(1000),
        status: z.string().max(40),
        assertionResults: z.array(z.object({ fullName: z.string().max(500).optional(), title: z.string().max(500).optional(), status: z.string().max(40) })).max(500),
      }),
    )
    .max(500),
});

export interface TestEvidence {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  success: boolean;
  files: { file: string; status: string; tests: { name: string; status: string }[] }[];
}

/**
 * The Vitest JSON report as QA review evidence; null when missing, over 64 KB or malformed (the log tail is used then).
 * File names are made repository-relative (the container path is `/workspace`).
 */
export function parseTestResults(bytes: Buffer | null): TestEvidence | null {
  if (!bytes || bytes.length > TEST_RESULTS_MAX_BYTES) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  const parsed = vitestSchema.safeParse(raw);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    total: r.numTotalTests,
    passed: r.numPassedTests,
    failed: r.numFailedTests,
    skipped: r.numPendingTests ?? 0,
    success: r.success,
    files: r.testResults.slice(0, 100).map((file) => ({
      file: file.name.replace(/^\/workspace\//, '').slice(0, 300),
      status: file.status,
      tests: file.assertionResults.slice(0, 50).map((a) => ({ name: (a.fullName ?? a.title ?? '').slice(0, 300), status: a.status })),
    })),
  };
}

/** A UTF-8-safe prefix of `text` of at most `maxBytes`, with a marker when cut. */
export function capText(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return { text, truncated: false };
  let end = maxBytes;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return { text: `${bytes.subarray(0, end).toString('utf8')}\n…[truncated: ${end} of ${bytes.length} bytes; read the files for the rest]`, truncated: true };
}
