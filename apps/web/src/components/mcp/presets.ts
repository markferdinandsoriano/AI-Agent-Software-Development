import { BOARD_PROVIDER_META, type BoardProvider } from '@aico/shared';
import { importSupported } from '@/lib/integrations/format';

/*
 * The Add server presets, in a plain module: the empty state (a Server Component) reads them, and values exported from
 * a 'use client' module reach Server Components only as client references, not as the array.
 */

export type PresetKey = 'clickup' | 'linear' | 'jira' | 'github_issues' | 'custom';

interface Preset {
  key: PresetKey;
  /** Radio and empty-state text. */
  label: string;
  provider: BoardProvider | null;
  name: string;
  hint: string;
}

/** §4.2 (M-3): names and hints; URLs come from the shared provider metadata. */
export const PRESETS: readonly Preset[] = [
  { key: 'clickup', label: 'ClickUp', provider: 'clickup', name: 'ClickUp', hint: 'ClickUp’s hosted MCP server.' },
  { key: 'linear', label: 'Linear', provider: 'linear', name: 'Linear', hint: 'Linear’s hosted MCP server.' },
  { key: 'jira', label: 'Atlassian (Jira)', provider: 'jira', name: 'Jira', hint: 'Atlassian’s hosted MCP server, for Jira projects.' },
  {
    key: 'github_issues',
    label: 'GitHub Issues',
    provider: 'github_issues',
    name: 'GitHub Issues',
    hint: 'GitHub’s hosted MCP server. It needs its own token or sign-in. The repository connection’s token isn’t reused.',
  },
  {
    key: 'custom',
    label: 'Another server',
    provider: null,
    name: '',
    hint: 'Any remote MCP server over https. Its tools are listed; importing works only for the four boards above.',
  },
];

export const presetUrl = (preset: Preset) => (preset.provider ? (BOARD_PROVIDER_META[preset.provider].presetUrl ?? '') : '');
export const presetUnsupported = (preset: Preset) => preset.provider !== null && !importSupported(preset.provider);
