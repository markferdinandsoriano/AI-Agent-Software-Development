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

export const MODEL_PROVIDERS = ['anthropic'] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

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
];

export function isKnownModel(provider: string, model: string): boolean {
  return MODEL_CATALOG.some((entry) => entry.provider === provider && entry.id === model);
}
