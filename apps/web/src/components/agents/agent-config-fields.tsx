'use client';

import { useState } from 'react';
import { AGENT_ROLE_LABELS, AGENT_ROLES, type AgentConfigVersion, type AgentRole, MODEL_CATALOG, MODEL_PROVIDER_LABELS, MODEL_PROVIDERS } from '@aico/shared';
import { Alert } from '@aico/ui';
import { SelectField, TextareaField, TextField } from '@/components/forms/field';
import { type ActionState, nestedErrorsFor, valueFor } from '@/lib/actions/state';
import { CODEX_REASON, MODEL_HINTS, providerOfModel, providerRestriction } from '@/lib/agents/codex';

const ITEM_LABELS: Record<string, string> = { capabilities: 'Capability', skills: 'Skill' };

const MAX_TOKENS_HINT =
  'Input, output and cache tokens for one run, checked after each model call. A run that goes over is stopped, its output isn’t used, and the agent is suspended until an owner or admin re-enables it. Leave empty for no limit.';

const isRole = (value: string): value is AgentRole => (AGENT_ROLES as readonly string[]).includes(value);

/**
 * The note under the model field when the chosen provider restricts the role (Phase 7 ux §4.2). Static text that
 * appears and disappears with the selection; not a live region, and it never moves focus.
 */
function CodexNote({ model, role }: { model: string; role: string }) {
  const provider = providerOfModel(model);
  if (!provider || !isRole(role)) return null;
  const restriction = providerRestriction(provider, role);
  if (restriction === 'refused') {
    return (
      <Alert variant="warning" role="note" title={`${AGENT_ROLE_LABELS[role]} agents can’t work on Codex yet`}>
        {CODEX_REASON} Choose a Claude model to save this agent.
      </Alert>
    );
  }
  if (restriction === 'test_plans_only') {
    return (
      <Alert variant="warning" role="note" title="A QA agent on Codex can only write test plans">
        {CODEX_REASON} Its reviews and QA coding tasks will fail. Choose a Claude model to keep them working.
      </Alert>
    );
  }
  return null;
}

export function AgentConfigFields({
  state,
  errorPrefix,
  defaults,
  agentRole,
}: {
  state: ActionState;
  /** "config." when the config is nested in the request body (agent creation), "" for a new version. */
  errorPrefix: '' | 'config.';
  defaults?: AgentConfigVersion;
  /** The agent's role (the create form's selection, or the agent's own role): it decides the Codex note. */
  agentRole: string;
}) {
  const errors = (field: string) => {
    const messages = nestedErrorsFor(state, `${errorPrefix}${field}`).map(({ path, message }) => {
      const item = /\.(\d+)$/.exec(path)?.[1];
      return item === undefined ? message : `${ITEM_LABELS[field] ?? 'Item'} ${Number(item) + 1}: ${message}`;
    });
    return messages.length > 0 ? messages : undefined;
  };
  // The fields remount for each action state (ActionForm), so this starts from the submitted or saved value.
  const [model, setModel] = useState(valueFor(state, 'model', defaults?.model ?? 'claude-sonnet-5-5'));
  const provider = providerOfModel(model);
  return (
    <>
      <div className="grid gap-2">
        <SelectField
          name="model"
          label="Model"
          value={model}
          onChange={(event) => setModel(event.target.value)}
          hint={provider ? MODEL_HINTS[provider] : undefined}
          errors={errors('model')}
        >
          {MODEL_PROVIDERS.map((group) => (
            <optgroup key={group} label={MODEL_PROVIDER_LABELS[group]}>
              {MODEL_CATALOG.filter((entry) => entry.provider === group).map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label} ({entry.id})
                </option>
              ))}
            </optgroup>
          ))}
        </SelectField>
        <CodexNote model={model} role={agentRole} />
      </div>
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
      <TextField
        name="maxTokensPerRun"
        label="Max tokens per run"
        inputMode="numeric"
        hint={MAX_TOKENS_HINT}
        defaultValue={valueFor(state, 'maxTokensPerRun', defaults?.maxTokensPerRun?.toString() ?? '')}
        errors={errors('maxTokensPerRun')}
      />
    </>
  );
}
