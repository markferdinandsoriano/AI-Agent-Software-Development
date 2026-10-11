import type { AgentConfigInput } from './schemas/agents.ts';

export const DIFFABLE_CONFIG_FIELDS = [
  'provider',
  'model',
  'systemInstructions',
  'capabilities',
  'skills',
  'maxTokensPerRun',
  'dailyCostLimitUsd',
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
  dailyCostLimitUsd: 'Daily cost limit (USD)',
};

// "25" and "25.00" are the same limit; the API stores and returns two decimals.
function formatUsd(value: string): string {
  return Number(value).toFixed(2);
}

function comparable(field: DiffableConfigField, value: DiffableConfig[DiffableConfigField]): string {
  if (value === null) return 'null';
  if (field === 'dailyCostLimitUsd' && typeof value === 'string') return JSON.stringify(formatUsd(value));
  return JSON.stringify(value);
}

// Quote items containing separators so ['a, b'] and ['a', 'b'] read differently.
function displayCapability(item: string): string {
  return /[,"]/.test(item) ? JSON.stringify(item) : item;
}

function display(field: DiffableConfigField, value: DiffableConfig[DiffableConfigField]): string {
  if (value === null) return 'Not set';
  if (Array.isArray(value)) return value.length === 0 ? 'None' : value.map(displayCapability).join(', ');
  if (field === 'dailyCostLimitUsd' && typeof value === 'string') return formatUsd(value);
  return String(value);
}

export function diffAgentConfig(before: DiffableConfig, after: DiffableConfig): ConfigFieldChange[] {
  return DIFFABLE_CONFIG_FIELDS.flatMap((field) => {
    if (comparable(field, before[field]) === comparable(field, after[field])) return [];
    return [
      {
        field,
        label: FIELD_LABELS[field],
        before: display(field, before[field]),
        after: display(field, after[field]),
      },
    ];
  });
}
