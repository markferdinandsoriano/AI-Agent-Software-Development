import { type AgentConfigVersion, MODEL_CATALOG } from '@aico/shared';
import { SelectField, TextareaField, TextField } from '@/components/forms/field';
import { type ActionState, nestedErrorsFor, valueFor } from '@/lib/actions/state';

const BUDGET_HINT =
  'Enforced on every run. When a run takes an agent over a limit, its output is not used and the agent is suspended until an owner or admin re-enables it. Daily limits reset at 00:00 UTC.';

const ITEM_LABELS: Record<string, string> = { capabilities: 'Capability', skills: 'Skill' };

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
      return item === undefined ? message : `${ITEM_LABELS[field] ?? 'Item'} ${Number(item) + 1}: ${message}`;
    });
    return messages.length > 0 ? messages : undefined;
  };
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
      <TextareaField
        name="skills"
        label="Skills"
        rows={2}
        hint="One link per line, for example https://github.com/anthropics/skills/tree/main/skills/pdf"
        defaultValue={valueFor(state, 'skills', defaults?.skills.join('\n') ?? '')}
        errors={errors('skills')}
      />
      <fieldset className="grid gap-4 rounded-md border border-border p-4 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium">Execution limits</legend>
        <p className="text-xs text-muted-foreground sm:col-span-2">{BUDGET_HINT}</p>
        <TextField
          name="maxTokensPerRun"
          label="Max tokens per run"
          inputMode="numeric"
          hint="Input plus output tokens for one run, checked after each model call; the run that goes over is still paid for. Leave empty for no limit."
          defaultValue={valueFor(state, 'maxTokensPerRun', defaults?.maxTokensPerRun?.toString() ?? '')}
          errors={errors('maxTokensPerRun')}
        />
        <TextField
          name="dailyCostLimitUsd"
          label="Daily cost limit (USD)"
          inputMode="decimal"
          hint="For example 25 or 25.50. Leave empty to use the worker’s default daily limit."
          defaultValue={valueFor(state, 'dailyCostLimitUsd', defaults?.dailyCostLimitUsd ?? '')}
          errors={errors('dailyCostLimitUsd')}
        />
      </fieldset>
    </>
  );
}
