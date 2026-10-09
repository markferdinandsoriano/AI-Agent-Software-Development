import type { AgentConfigInput } from './schemas/agents.ts';

export const DIFFABLE_CONFIG_FIELDS = [
  'provider',
  'model',
  'systemInstructions',
  'capabilities',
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
  maxTokensPerRun: 'Max tokens per run',
  dailyCostLimitUsd: 'Daily cost limit (USD)',
};

function comparable(field: DiffableConfigField, value: DiffableConfig[DiffableConfigField]): string {
  if (value === null) return 'null';
  if (field === 'dailyCostLimitUsd') return JSON.stringify(Number(value).toFixed(2));
  return JSON.stringify(value);
}

function display(field: DiffableConfigField, value: DiffableConfig[DiffableConfigField]): string {
  if (value === null) return 'Not set';
  if (Array.isArray(value)) return value.length === 0 ? 'None' : value.join(', ');
  // "25" and "25.00" are the same limit; the API stores and returns two decimals.
  if (field === 'dailyCostLimitUsd') return Number(value).toFixed(2);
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
