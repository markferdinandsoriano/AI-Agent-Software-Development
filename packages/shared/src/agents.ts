export const AGENT_ROLES = [
  'CEO',
  'BUSINESS_ANALYST',
  'PRODUCT_MANAGER',
  'UI_UX',
  'ENGINEERING_LEAD',
  'FRONTEND',
  'BACKEND',
  'SECURITY',
  'QA',
] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export const AGENT_ROLE_LABELS: Record<AgentRole, string> = {
  CEO: 'CEO',
  BUSINESS_ANALYST: 'Business Analyst',
  PRODUCT_MANAGER: 'Product Manager',
  UI_UX: 'UI/UX Designer',
  ENGINEERING_LEAD: 'Engineering Team Lead',
  FRONTEND: 'Frontend Developer',
  BACKEND: 'Backend Developer',
  SECURITY: 'Security Engineer',
  QA: 'QA Engineer',
};

/** Phase 7 (ADR 0018): `openai` runs through the local `codex` CLI login, `anthropic` through the `claude` CLI login. */
export const MODEL_PROVIDERS = ['anthropic', 'openai'] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

/** Display names (UX §0.1): headings and pickers. Raw values never appear in the UI. */
export const MODEL_PROVIDER_LABELS: Record<ModelProvider, string> = { anthropic: 'Claude', openai: 'OpenAI Codex' };

export interface ModelCatalogEntry {
  provider: ModelProvider;
  id: string;
  label: string;
}

export const MODEL_CATALOG: readonly ModelCatalogEntry[] = [
  { provider: 'anthropic', id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { provider: 'anthropic', id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { provider: 'anthropic', id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  { provider: 'anthropic', id: 'claude-fable-5-1', label: 'Claude Fable 5.1' },
  // Phase 7 (Q2 default): the Codex CLI's models with its display names, `gpt-5.6-terra` (the configured default) first.
  { provider: 'openai', id: 'gpt-5.6-terra', label: 'GPT-5.6-Terra' },
  { provider: 'openai', id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
  { provider: 'openai', id: 'gpt-6-astra', label: 'GPT-6-Astra' },
  { provider: 'openai', id: 'gpt-6-sol', label: 'GPT-6-Sol' },
  { provider: 'openai', id: 'gpt-6-luna', label: 'GPT-6-Luna' },
  { provider: 'openai', id: 'gpt-5.6-sol', label: 'GPT-5.6-Sol' },
  { provider: 'openai', id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna' },
  { provider: 'openai', id: 'gpt-5.5', label: 'GPT-5.5' },
];

export function isKnownModel(provider: string, model: string): boolean {
  return MODEL_CATALOG.some((entry) => entry.provider === provider && entry.id === model);
}

/** The catalog entry of a model id, or undefined (the provider of a model is derived from it, REQ-15). */
export function catalogEntry(model: string): ModelCatalogEntry | undefined {
  return MODEL_CATALOG.find((entry) => entry.id === model);
}

/**
 * Which workspace modes a provider's transport may give the model (ADR 0018 amendment, A-1). Codex's sandboxes are not
 * proven confined to the workspace on this host, so Codex calls get no tools: planning only. A run that needs a
 * workspace on a provider without that mode fails `policy_violation` / `provider_unsupported_for_purpose` with no
 * model call. Lifting the gate is a reviewed change of this constant (after the analysis's P2–P4 proofs).
 */
export const PROVIDER_WORKSPACE_MODES: Record<ModelProvider, readonly ('read' | 'edit')[]> = {
  anthropic: ['read', 'edit'],
  openai: [],
};

export function providerSupportsWorkspace(provider: ModelProvider, mode: 'read' | 'edit'): boolean {
  return PROVIDER_WORKSPACE_MODES[provider].includes(mode);
}

/**
 * Roles whose every task needs a workspace, so an agent of that role cannot be registered on a provider without
 * workspace modes (master decision on UX Q-1): 422 PROVIDER_ROLE_UNSUPPORTED on create and on a new config version.
 * QA on Codex is allowed (it writes test plans; its reviews and QA coding tasks fail with
 * `provider_unsupported_for_purpose`).
 */
export const PROVIDER_UNSUPPORTED_ROLES: Record<ModelProvider, readonly AgentRole[]> = {
  anthropic: [],
  openai: ['FRONTEND', 'BACKEND', 'SECURITY'],
};

export function isProviderSupportedForRole(provider: ModelProvider, role: AgentRole): boolean {
  return !PROVIDER_UNSUPPORTED_ROLES[provider].includes(role);
}
