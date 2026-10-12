'use client';

import { useActionState } from 'react';
import type { Agent } from '@aico/shared';
import { ActionForm } from '@/components/forms/action-form';
import { SubmitButton } from '@/components/forms/submit-button';
import { createConfigVersionAction } from '@/lib/actions/agents';
import { idleState } from '@/lib/actions/state';
import { AgentConfigFields } from './agent-config-fields';

export function AgentConfigForm({ agent }: { agent: Agent }) {
  const [state, formAction, pending] = useActionState(createConfigVersionAction, idleState);
  return (
    <ActionForm action={formAction} state={state}>
      <p className="text-xs text-muted-foreground">Fields marked * are required.</p>
      <input type="hidden" name="agentId" value={agent.id} />
      <AgentConfigFields state={state} errorPrefix="" defaults={agent.currentConfig} agentRole={agent.role} />
      <div>
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save as version {agent.currentConfig.version + 1}
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
