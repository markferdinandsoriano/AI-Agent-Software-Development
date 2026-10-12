'use client';

import { useActionState, useId, useState } from 'react';
import type { QualityPolicyDto } from '@aico/shared';
import { Label, Select, Switch } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { Field } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { withSuccessToast } from '@/components/org/toast-action';
import { updateQualityPolicyAction } from '@/lib/actions/organization-settings';
import { errorsFor, idleState } from '@/lib/actions/state';

const action = withSuccessToast(updateQualityPolicyAction);

type SwitchKey = 'lint' | 'audit' | 'securityReview' | 'qaReview';

const SWITCHES: { key: SwitchKey; label: string; hint: string; off: string }[] = [
  {
    key: 'lint',
    label: 'Lint',
    hint: 'Runs ESLint with the security rules in an isolated container without network. Repositories created from template version 1 skip it.',
    off: 'Pull requests merge without lint.',
  },
  {
    key: 'audit',
    label: 'Dependency audit',
    hint: 'Checks the project’s dependencies against the npm advisory database. Results are shared by every pull request of a repository for 24 hours.',
    off: 'Known vulnerable dependencies won’t block merges.',
  },
  {
    key: 'securityReview',
    label: 'Security review',
    hint: 'A Security agent reads each change and reports vulnerabilities. Each review is a model run on your AI subscription.',
    off: 'Pull requests merge without a security review.',
  },
  {
    key: 'qaReview',
    label: 'QA review',
    hint: 'A QA agent checks each change against its acceptance criteria and test plan. Each review is a model run on your AI subscription.',
    off: 'Pull requests merge without a QA review.',
  },
];

export const BLOCK_OPTIONS = [
  { value: 'critical', label: 'Critical only' },
  { value: 'high', label: 'High and above (recommended)' },
  { value: 'medium', label: 'Medium and above' },
  { value: 'low', label: 'Every finding' },
] as const;

export const ROUND_OPTIONS = [
  { value: '0', label: '0 — send blocking findings straight to you' },
  { value: '1', label: '1' },
  { value: '2', label: '2 (recommended)' },
  { value: '3', label: '3' },
] as const;

function PolicySwitch({ item, on, onToggle }: { item: (typeof SWITCHES)[number]; on: boolean; onToggle: () => void }) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center gap-3">
        {/* The value is an explicit field: Radix resets a switch on the form's reset event (limits-form pattern). */}
        <input type="hidden" name={item.key} value={on ? 'on' : 'off'} />
        <Switch id={id} checked={on} onClick={onToggle} aria-describedby={`${id}-hint`} />
        <Label htmlFor={id}>{item.label}</Label>
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {item.hint}
      </p>
      {on ? null : <p className="text-xs text-foreground">{item.off}</p>}
    </div>
  );
}

/**
 * The owner's quality policy form (Phase 5 ux §11.3): four switches and two native selects, always sent as one policy
 * object (A-23). The off-lines are static text recalculated as the owner toggles (not live regions). No confirmation:
 * the policy only affects runs that start later.
 */
export function QualityPolicyForm({ policy }: { policy: QualityPolicyDto }) {
  const [state, formAction, pending] = useActionState(action, idleState);
  const [switches, setSwitches] = useState<Record<SwitchKey, boolean>>({
    lint: policy.lint,
    audit: policy.audit,
    securityReview: policy.securityReview,
    qaReview: policy.qaReview,
  });
  const [block, setBlock] = useState<string>(policy.blockSeverity);
  const [rounds, setRounds] = useState<string>(String(policy.maxRemediationRounds));
  return (
    <ActionForm action={formAction} state={state}>
      <fieldset className="grid gap-4">
        <legend className="mb-2 text-base font-semibold">Checks and reviews</legend>
        {SWITCHES.map((item) => (
          <PolicySwitch key={item.key} item={item} on={switches[item.key]} onToggle={() => setSwitches((current) => ({ ...current, [item.key]: !current[item.key] }))} />
        ))}
      </fieldset>
      <fieldset className="grid gap-4">
        <legend className="mb-2 text-base font-semibold">Blocking and fixes</legend>
        <Field
          name="blockSeverity"
          label="Block merging at"
          hint="Findings at or above this severity block the pull request and become blocking defects. Lower ones are tracked as defects but don’t block. Existing defects keep the blocking state they were created with."
          errors={errorsFor(state, 'blockSeverity')}
        >
          {(control) => (
            <Select {...control} value={block} onChange={(event) => setBlock(event.target.value)} className="w-full sm:w-64">
              {BLOCK_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          name="maxRemediationRounds"
          label="Fix rounds"
          hint="How many times the coding agent may try to fix blocking defects before an owner or admin decides. Each round costs a coding run and a review run per reviewer."
          errors={errorsFor(state, 'maxRemediationRounds')}
        >
          {(control) => (
            <Select {...control} value={rounds} onChange={(event) => setRounds(event.target.value)} className="w-full sm:w-64">
              {ROUND_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </fieldset>
      <div>
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save quality policy
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
