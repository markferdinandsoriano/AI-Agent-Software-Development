import { type AgentConfigVersion, MODEL_CATALOG } from '@aico/shared';
import { SelectField, TextareaField, TextField } from '@/components/forms/field';
import { type ActionState, nestedErrorsFor, valueFor } from '@/lib/actions/state';
import { optionalInteger } from '@/lib/forms/agent-config';

const BUDGET_HINT = 'Stored with this version. Enforced when agent execution is enabled (Phase 2).';

export function AgentConfigFields({
  state,
  errorPrefix,
  defaults,
}: {
  state: ActionState;
  /** "config." when the config is nested in the request body (agent creation), "" for a new version. */
  errorPrefix: '' | 'config.';
  defaults?: AgentConfigVersion;
}) {
  const errors = (field: string) => {
    const messages = nestedErrorsFor(state, `${errorPrefix}${field}`).map(({ path, message }) => {
      const item = /\.(\d+)$/.exec(path)?.[1];
      return item === undefined ? message : `Capability ${Number(item) + 1}: ${message}`;
    });
    return messages.length > 0 ? messages : undefined;
  };
  const tokenErrors =
    state.status === 'error' && Number.isNaN(optionalInteger(state.values.maxTokensPerRun ?? ''))
      ? ['Enter a whole number, for example 5000.']
      : errors('maxTokensPerRun');
  return (
    <>
      <SelectField name="model" label="Model" defaultValue={valueFor(state, 'model', defaults?.model ?? 'claude-sonnet-5-5')} errors={errors('model')}>
        {MODEL_CATALOG.map((model) => (
          <option key={model.id} value={model.id}>
            {model.label} ({model.id})
          </option>
        ))}
      </SelectField>
      <TextareaField
        name="systemInstructions"
        label="System instructions"
        rows={8}
        required
        defaultValue={valueFor(state, 'systemInstructions', defaults?.systemInstructions ?? '')}
        errors={errors('systemInstructions')}
      />
      <TextareaField
        name="capabilities"
        label="Capabilities"
        rows={2}
        hint="One per line, for example: requirements analysis"
        defaultValue={valueFor(state, 'capabilities', defaults?.capabilities.join('\n') ?? '')}
        errors={errors('capabilities')}
      />
      <fieldset className="grid gap-4 rounded-md border border-border p-4 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium">Execution limits</legend>
        <p className="text-xs text-muted-foreground sm:col-span-2">{BUDGET_HINT}</p>
        <TextField
          name="maxTokensPerRun"
          label="Max tokens per run"
          inputMode="numeric"
          hint="Leave empty for no limit."
          defaultValue={valueFor(state, 'maxTokensPerRun', defaults?.maxTokensPerRun?.toString() ?? '')}
          errors={tokenErrors}
        />
        <TextField
          name="dailyCostLimitUsd"
          label="Daily cost limit (USD)"
          inputMode="decimal"
          hint="For example 25 or 25.50. Leave empty for no limit."
          defaultValue={valueFor(state, 'dailyCostLimitUsd', defaults?.dailyCostLimitUsd ?? '')}
          errors={errors('dailyCostLimitUsd')}
        />
      </fieldset>
    </>
  );
}
