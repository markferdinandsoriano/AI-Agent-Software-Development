import { ARTIFACT_KINDS, ARTIFACT_MARKDOWN_CONTENT_TYPE } from '@aico/shared';
import { z } from 'zod';
import { proxyAttachment, redirect } from '../downloads/attachment-proxy';

/** The only Content-Disposition the API sends: a server-generated `<kind>-v<version>.md` (A-9). */
const DISPOSITION = new RegExp(`^attachment; filename="(${ARTIFACT_KINDS.join('|')})-v[1-9][0-9]*\\.md"$`);
/** Far above any export of a 256 KB document; anything larger is refused rather than relayed (defence in depth). */
export const MAX_MARKDOWN_BYTES = 512 * 1024;

/**
 * GET /api/artifacts/:id/markdown on the web origin (ux spec §4.7): streams GET /api/v1/artifacts/:id/markdown with
 * its type, attachment name and nosniff (each checked against what the API is documented to send), forwarding only
 * the session cookie and the client header. The link is a navigation, so every failure answers with a redirect the
 * browser can follow: sign in (401), the artifact page (404, which renders not found), or the artifact page with the
 * `download-failed` notice (anything else). Locations are built from the validated id only.
 */
export async function proxyArtifactMarkdown(input: {
  request: Request;
  id: string;
  apiUrl: string;
  cookieName: string;
  trustProxy?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<Response> {
  const id = z.uuid().safeParse(input.id);
  if (!id.success) return redirect('/artifacts');
  const page = `/artifacts/${id.data}`;
  return proxyAttachment({
    ...input,
    apiPath: `/api/v1/artifacts/${id.data}/markdown`,
    accept: 'text/markdown',
    contentType: ARTIFACT_MARKDOWN_CONTENT_TYPE,
    disposition: DISPOSITION,
    maxBytes: MAX_MARKDOWN_BYTES,
    page,
    failedLocation: `${page}?notice=download-failed`,
  });
}
