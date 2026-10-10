import { ARTIFACT_INPUT_MAX_BYTES, ARTIFACT_INPUTS_TOTAL_MAX_BYTES, type ArtifactKind } from '@aico/shared';

/**
 * An upstream artifact as a downstream agent receives it (REQ-9), inside `requiredInputs.artifacts`. `ids` is the
 * full stable-id index (never truncated); `content` is the canonical JSON text, possibly cut with a marker. Storage
 * keys and organization ids never reach the prompt.
 */
export interface ArtifactInput {
  artifactId: string;
  kind: ArtifactKind;
  version: number;
  title: string;
  sha256: string;
  ids: string[];
  truncated: boolean;
  content: string;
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

/**
 * Caps each artifact's content at 48 KB and all of them at 128 KB, in the order given (the planning precedence,
 * A-13). A cut ends with `…[truncated: <shown> of <total> bytes, sha256 <hex>]`.
 */
export function buildArtifactInputs(artifacts: readonly (Omit<ArtifactInput, 'truncated'>)[]): ArtifactInput[] {
  let remaining = ARTIFACT_INPUTS_TOTAL_MAX_BYTES;
  return artifacts.map((artifact) => {
    const total = Buffer.byteLength(artifact.content, 'utf8');
    const allowance = Math.max(0, Math.min(ARTIFACT_INPUT_MAX_BYTES, remaining));
    if (total <= allowance) {
      remaining -= total;
      return { ...artifact, ids: [...artifact.ids], truncated: false };
    }
    const shownText = truncateUtf8(artifact.content, allowance);
    const shown = Buffer.byteLength(shownText, 'utf8');
    remaining -= shown;
    return {
      ...artifact,
      ids: [...artifact.ids],
      truncated: true,
      content: `${shownText}…[truncated: ${shown} of ${total} bytes, sha256 ${artifact.sha256}]`,
    };
  });
}
