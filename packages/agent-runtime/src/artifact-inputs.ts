import { ARTIFACT_INPUT_MAX_BYTES, ARTIFACT_INPUTS_TOTAL_MAX_BYTES, type ArtifactKind } from '@aico/shared';
import { inertJson } from './prompt.ts';

/**
 * An upstream artifact as a downstream agent receives it (REQ-9), inside `requiredInputs.artifacts`. `ids` is the
 * full stable-id index (never truncated). `content` is the parsed document (an object) when it fits, so the prompt
 * serializes it once (P1); when it does not fit it is the canonical JSON text cut to fit, ending with
 * `…[truncated: <shown> of <total> bytes, sha256 <hex>]` (`truncated: true`). Storage keys and organization ids never
 * reach the prompt.
 */
export interface ArtifactInput {
  artifactId: string;
  kind: ArtifactKind;
  version: number;
  title: string;
  sha256: string;
  ids: string[];
  truncated: boolean;
  content: unknown;
}

/** One loaded artifact: its metadata and its canonical JSON text (the verified store bytes). */
export interface ArtifactSource extends Omit<ArtifactInput, 'truncated' | 'content'> {
  text: string;
}

/** Bytes a value occupies in the prompt (inert compact JSON, as assemblePrompt writes it). */
export function emittedBytes(value: unknown): number {
  return Buffer.byteLength(inertJson(value), 'utf8');
}

/** The longest prefix of `text` that is at most `maxBytes` in UTF-8, never splitting a character. */
export function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  let end = Math.max(0, maxBytes);
  // Step back over continuation bytes (10xxxxxx) so the cut lands on a character boundary.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}

/** The longest prefix of `text` whose emitted form (a JSON string, escapes included) fits in `allowance` bytes. */
function fitText(text: string, allowance: number): string {
  let lo = 0;
  let hi = Math.min(allowance, Buffer.byteLength(text, 'utf8'));
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (emittedBytes(truncateUtf8(text, mid)) <= allowance) lo = mid;
    else hi = mid - 1;
  }
  return truncateUtf8(text, lo);
}

/**
 * Caps what each artifact adds to the prompt at 48 KB and all of them at 128 KB, in the order given (the planning
 * precedence, A-13). Sizes are measured on the emitted JSON of `content`; the truncation marker (about 110 bytes) is
 * not counted.
 */
export function buildArtifactInputs(sources: readonly ArtifactSource[]): ArtifactInput[] {
  let remaining = ARTIFACT_INPUTS_TOTAL_MAX_BYTES;
  return sources.map(({ text, ...meta }) => {
    const allowance = Math.max(0, Math.min(ARTIFACT_INPUT_MAX_BYTES, remaining));
    const parsed: unknown = JSON.parse(text);
    const size = emittedBytes(parsed);
    if (size <= allowance) {
      remaining -= size;
      return { ...meta, ids: [...meta.ids], truncated: false, content: parsed };
    }
    const cut = fitText(text, allowance);
    remaining = Math.max(0, remaining - emittedBytes(cut));
    const shown = Buffer.byteLength(cut, 'utf8');
    return {
      ...meta,
      ids: [...meta.ids],
      truncated: true,
      content: `${cut}…[truncated: ${shown} of ${Buffer.byteLength(text, 'utf8')} bytes, sha256 ${meta.sha256}]`,
    };
  });
}
