'use client';

import { useId, useState } from 'react';
import { AGENT_ROLE_LABELS, AGENT_ROLES, type AgentConfigVersion, type AgentRole, MODEL_CATALOG, MODEL_PROVIDER_LABELS, MODEL_PROVIDERS } from '@aico/shared';
import { Alert } from '@aico/ui';
import { SelectField, TextareaField, TextField } from '@/components/forms/field';
import { type ActionState, nestedErrorsFor, valueFor } from '@/lib/actions/state';
import { CODEX_REASON, type CodexRestriction, MODEL_HINTS, providerOfModel, providerRestriction } from '@/lib/agents/codex';

const ITEM_LABELS: Record<string, string> = { capabilities: 'Capability', skills: 'Skill' };

const MAX_TOKENS_HINT =
  'Input, output and cache tokens for one run, checked after each model call. A run that goes over is stopped, its output isn’t used, and the agent is suspended until an owner or admin re-enables it. Leave empty for no limit.';

const isRole = (value: string): value is AgentRole => (AGENT_ROLES as readonly string[]).includes(value);

/**
 * The note under the model field when the chosen provider restricts the role (Phase 7 ux §4.2). It sits in an
 * always-mounted polite status container, so choosing a Codex model (or a restricted role) announces it without moving
 * focus, and the model select references it in `aria-describedby` while it is shown (WCAG 1.3.1, 4.1.3).
 */
function CodexNote({ id, role, restriction }: { id: string; role: AgentRole | null; restriction: CodexRestriction }) {
  let note = null;
  if (role && restriction === 'refused') {
    note = (
      <Alert id={id} className="mt-2" variant="warning" role="note" title={`${AGENT_ROLE_LABELS[role]} agents can’t work on Codex yet`}>
        {CODEX_REASON} Choose a Claude model to save this agent.
      </Alert>
    );
  } else if (restriction === 'test_plans_only') {
    note = (
      <Alert id={id} className="mt-2" variant="warning" role="note" title="A QA agent on Codex can only write test plans">
        {CODEX_REASON} Its reviews and QA coding tasks will fail. Choose a Claude model to keep them working.
      </Alert>
    );
  }
  return <div role="status">{note}</div>;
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
  const role = isRole(agentRole) ? agentRole : null;
  const restriction = provider && role ? providerRestriction(provider, role) : null;
  const noteId = `${useId()}-codex-note`;
  const noted = restriction !== null;
  return (
    <>
      {/* No gap: the note's own margin spaces it, so the empty status container adds no space. */}
      <div className="grid">
        <SelectField
          name="model"
          label="Model"
          value={model}
          onChange={(event) => setModel(event.target.value)}
          hint={provider ? MODEL_HINTS[provider] : undefined}
          describedBy={noted ? noteId : undefined}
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
        <CodexNote id={noteId} role={role} restriction={restriction} />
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
