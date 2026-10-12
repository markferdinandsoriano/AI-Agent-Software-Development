import type { AgentConfigInput } from './schemas/agents.ts';

export const DIFFABLE_CONFIG_FIELDS = [
  'provider',
  'model',
  'systemInstructions',
  'capabilities',
  'skills',
  'maxTokensPerRun',
] as const;
export type DiffableConfigField = (typeof DIFFABLE_CONFIG_FIELDS)[number];
export type DiffableConfig = Pick<AgentConfigInput, DiffableConfigField>;

export interface ConfigFieldChange {
  field: DiffableConfigField;
  label: string;
  before: string;
  after: string;
}

const FIELD_LABELS: Record<DiffableConfigField, string> = {
  provider: 'Provider',
  model: 'Model',
  systemInstructions: 'System instructions',
  capabilities: 'Capabilities',
  skills: 'Skills',
  maxTokensPerRun: 'Max tokens per run',
};

function comparable(value: DiffableConfig[DiffableConfigField]): string {
  if (value === null) return 'null';
  return JSON.stringify(value);
}

// Quote items containing separators so ['a, b'] and ['a', 'b'] read differently.
function displayCapability(item: string): string {
  return /[,"]/.test(item) ? JSON.stringify(item) : item;
}

function display(value: DiffableConfig[DiffableConfigField]): string {
  if (value === null) return 'Not set';
  if (Array.isArray(value)) return value.length === 0 ? 'None' : value.map(displayCapability).join(', ');
  return String(value);
}

export function diffAgentConfig(before: DiffableConfig, after: DiffableConfig): ConfigFieldChange[] {
  return DIFFABLE_CONFIG_FIELDS.flatMap((field) => {
    if (comparable(before[field]) === comparable(after[field])) return [];
    return [
      {
        field,
        label: FIELD_LABELS[field],
        before: display(before[field]),
        after: display(after[field]),
      },
    ];
  });
}
