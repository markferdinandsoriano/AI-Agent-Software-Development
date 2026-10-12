import { AGENT_ROLE_LABELS, type AgentRole, catalogEntry, isProviderSupportedForRole, type ModelProvider, providerSupportsWorkspace } from '@aico/shared';

/**
 * Phase 7 ux §4 (ADR 0018 amendment, A-1): Codex agents plan only until Codex is confined to the project. The plain
 * reason is the same wherever it is explained.
 */
export const CODEX_REASON =
  'On this computer, Codex’s sandbox can still read files outside the project, including other projects and login files. Until Codex is confined to the project, code work stays on Claude.';

export const MODEL_HINTS: Record<ModelProvider, string> = {
  anthropic: 'Runs through the Claude CLI on this computer and uses its Claude subscription.',
  openai: 'Runs through the Codex CLI on this computer and uses its Codex subscription. Codex agents can plan, but can’t read or change code yet.',
};

export const UNKNOWN_MODEL_MESSAGE = 'Choose a model from the list.';

/**
 * What a role can do on a provider: `refused` when the API refuses the pair (Codex for Frontend, Backend and Security,
 * 422 PROVIDER_ROLE_UNSUPPORTED; master decision on Q-1), `test_plans_only` for QA on a provider that can't open a
 * workspace (it writes test plans; its reviews and QA coding tasks fail), otherwise null.
 */
export type CodexRestriction = 'refused' | 'test_plans_only' | null;

export function providerRestriction(provider: ModelProvider, role: AgentRole): CodexRestriction {
  if (!isProviderSupportedForRole(provider, role)) return 'refused';
  if (role === 'QA' && !providerSupportsWorkspace(provider, 'read')) return 'test_plans_only';
  return null;
}

/** The provider of a catalog model id, or null for an id outside the catalog. */
export function providerOfModel(model: string): ModelProvider | null {
  return catalogEntry(model)?.provider ?? null;
}

/** The field error when the chosen model's provider refuses the role (shown before the API is asked, and for its 422). */
export function refusedModelMessage(role: AgentRole): string {
  return `${AGENT_ROLE_LABELS[role]} agents can’t work on Codex yet. Choose a Claude model.`;
}
