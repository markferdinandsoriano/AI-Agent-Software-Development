'use client';

import { type ReactNode, useActionState, useEffect, useId, useRef, useState } from 'react';
import { BOARD_PROVIDER_META, type BoardProvider, INTEGRATION_LIMITS } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger, Input, Label } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { Field } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { addMcpServerAction } from '@/lib/actions/integrations';
import { type ActionState, errorsFor, idleState } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';
import { importSupported } from '@/lib/integrations/format';
import { serverLinkId } from './connection-table';

export type PresetKey = 'clickup' | 'linear' | 'jira' | 'github_issues' | 'custom';

interface Preset {
  key: PresetKey;
  /** Radio and empty-state text. */
  label: string;
  provider: BoardProvider | null;
  name: string;
  hint: string;
}

/** §4.2 (M-3): names and hints; URLs come from the shared provider metadata. */
export const PRESETS: readonly Preset[] = [
  { key: 'clickup', label: 'ClickUp', provider: 'clickup', name: 'ClickUp', hint: 'ClickUp’s hosted MCP server.' },
  { key: 'linear', label: 'Linear', provider: 'linear', name: 'Linear', hint: 'Linear’s hosted MCP server.' },
  { key: 'jira', label: 'Atlassian (Jira)', provider: 'jira', name: 'Jira', hint: 'Atlassian’s hosted MCP server, for Jira projects.' },
  {
    key: 'github_issues',
    label: 'GitHub Issues',
    provider: 'github_issues',
    name: 'GitHub Issues',
    hint: 'GitHub’s hosted MCP server. It needs its own token or sign-in. The repository connection’s token isn’t reused.',
  },
  {
    key: 'custom',
    label: 'Another server',
    provider: null,
    name: '',
    hint: 'Any remote MCP server over https. Its tools are listed; importing works only for the four boards above.',
  },
];

export const presetUrl = (preset: Preset) => (preset.provider ? (BOARD_PROVIDER_META[preset.provider].presetUrl ?? '') : '');
export const presetUnsupported = (preset: Preset) => preset.provider !== null && !importSupported(preset.provider);

const presetOf = (key: string) => PRESETS.find((preset) => preset.key === key);
const filledByPreset = (value: string, field: 'name' | 'url') =>
  value === '' || PRESETS.some((preset) => preset.provider !== null && (field === 'name' ? preset.name : presetUrl(preset)) === value);

const RADIO = 'mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

/**
 * Add an MCP server (§4). Choosing a preset fills Name and URL only when they are empty or still hold another preset's
 * values, and moves no focus. Typed values live here, above the form's remount, so an error keeps them; the token and
 * client secret are cleared after any error and when the dialog closes. Bearer success closes the dialog and focuses the
 * new row; OAuth success navigates to the server page (the action redirects).
 */
export function AddServerDialog({ trigger, initialPreset = '' }: { trigger: ReactNode; initialPreset?: PresetKey | '' }) {
  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState<string>(initialPreset);
  const startPreset = presetOf(initialPreset);
  const [name, setName] = useState(startPreset?.name ?? '');
  const [url, setUrl] = useState(startPreset ? presetUrl(startPreset) : '');
  const [authType, setAuthType] = useState<'bearer' | 'oauth'>(startPreset?.provider ? 'oauth' : 'bearer');
  const [authTouched, setAuthTouched] = useState(false);
  const [token, setToken] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [state, formAction, pending] = useActionState(addMcpServerAction, idleState);
  const [seen, setSeen] = useState<ActionState>(state);
  const succeeded = useRef(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const ids = useId();

  function reset() {
    setPreset(initialPreset);
    setName(startPreset?.name ?? '');
    setUrl(startPreset ? presetUrl(startPreset) : '');
    setAuthType(startPreset?.provider ? 'oauth' : 'bearer');
    setAuthTouched(false);
    setToken('');
    setClientId('');
    setClientSecret('');
  }

  if (seen !== state) {
    setSeen(state);
    if (state.status === 'error') {
      setToken('');
      setClientSecret('');
    }
    if (state.status === 'success') {
      succeeded.current = true;
      setOpen(false);
      reset();
    }
  }

  // The server group is the first field: an error there takes focus from the form alert (radios can't carry aria-invalid).
  useEffect(() => {
    if (state.status !== 'error' || !state.fieldErrors.preset) return;
    const radios = contentRef.current?.querySelectorAll<HTMLInputElement>('input[name="preset"]');
    radios?.[0]?.focus();
  }, [state]);

  useEffect(() => {
    if (state.status !== 'success') return;
    announcePolite(state.message);
    const id = state.data?.connectionId;
    if (id) return focusWhenReady(serverLinkId(id));
  }, [state]);

  function choosePreset(key: string) {
    const next = presetOf(key);
    setPreset(key);
    if (!next) return;
    // M-4: OAuth is the default for the hosted presets and API token for another server, until the person chooses.
    if (!authTouched) setAuthType(next.provider ? 'oauth' : 'bearer');
    if (next.provider === null) return;
    if (filledByPreset(name, 'name')) setName(next.name);
    if (filledByPreset(url, 'url')) setUrl(presetUrl(next));
  }

  const presetErrors = errorsFor(state, 'preset');
  const tokenErrors = errorsFor(state, 'token');
  const legendId = `${ids}-server-legend`;
  const presetErrorId = `${ids}-preset-error`;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        ref={contentRef}
        title="Add an MCP server"
        description="Only the platform’s worker contacts this server. Tokens are stored encrypted and are never shown again."
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const radios = contentRef.current?.querySelectorAll<HTMLInputElement>('input[name="preset"]');
          const checked = [...(radios ?? [])].find((radio) => radio.checked);
          (checked ?? radios?.[0])?.focus();
        }}
        onCloseAutoFocus={(event) => {
          // After a bearer add, focus goes to the new row (focusWhenReady), not back to the trigger.
          if (succeeded.current) {
            succeeded.current = false;
            event.preventDefault();
          }
        }}
      >
        <ActionForm action={formAction} state={state}>
          <p className="text-xs text-muted-foreground">Fields marked * are required.</p>
          <fieldset className="grid gap-2" aria-describedby={presetErrors ? presetErrorId : undefined}>
            <legend id={legendId} className="mb-1 text-sm font-medium">
              Server<span aria-hidden="true"> *</span>
            </legend>
            {presetErrors ? (
              <p id={presetErrorId} className="text-xs text-destructive">
                {presetErrors.join(' ')}
              </p>
            ) : null}
            {PRESETS.map((option) => {
              const id = `${ids}-preset-${option.key}`;
              return (
                <div key={option.key} className="flex items-start gap-2">
                  <input
                    type="radio"
                    id={id}
                    name="preset"
                    value={option.key}
                    checked={preset === option.key}
                    onChange={() => choosePreset(option.key)}
                    aria-describedby={`${id}-hint`}
                    className={RADIO}
                  />
                  <div className="grid">
                    <Label htmlFor={id} className="py-0.5">
                      {option.label}
                    </Label>
                    <span id={`${id}-hint`} className="text-xs text-muted-foreground">
                      {option.hint}
                      {presetUnsupported(option) ? ' Import not yet supported.' : ''}
                    </span>
                  </div>
                </div>
              );
            })}
          </fieldset>
          <Field
            name="name"
            label="Name"
            required
            errors={errorsFor(state, 'name')}
            hint="Shown in the sidebar pages and on imported projects. Up to 60 characters, unique in this organization."
          >
            {(control) => (
              <Input {...control} value={name} onChange={(event) => setName(event.target.value)} maxLength={INTEGRATION_LIMITS.connectionNameMax} autoComplete="off" />
            )}
          </Field>
          <Field name="url" label="Server URL" required errors={errorsFor(state, 'url')} hint="The https address of the MCP server.">
            {(control) => (
              <Input
                {...control}
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            )}
          </Field>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">
              Sign in with<span aria-hidden="true"> *</span>
            </legend>
            {(
              [
                ['bearer', 'API token', 'Paste a personal or workspace token from the provider’s settings.'],
                ['oauth', 'OAuth sign-in', 'You sign in on the provider’s page; this platform stores the resulting access, not your password.'],
              ] as const
            ).map(([value, label, hint]) => {
              const id = `${ids}-auth-${value}`;
              return (
                <div key={value} className="flex items-start gap-2">
                  <input
                    type="radio"
                    id={id}
                    name="authType"
                    value={value}
                    checked={authType === value}
                    onChange={() => {
                      setAuthType(value);
                      setAuthTouched(true);
                    }}
                    aria-describedby={`${id}-hint`}
                    className={RADIO}
                  />
                  <div className="grid">
                    <Label htmlFor={id} className="py-0.5">
                      {label}
                    </Label>
                    <span id={`${id}-hint`} className="text-xs text-muted-foreground">
                      {hint}
                    </span>
                  </div>
                </div>
              );
            })}
          </fieldset>
          {authType === 'bearer' ? (
            <Field name="token" label="API token" required errors={tokenErrors} hint="Stored encrypted. After saving, only its last 4 characters are shown.">
              {(control) => (
                <Input
                  {...control}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  minLength={INTEGRATION_LIMITS.tokenMin}
                  maxLength={INTEGRATION_LIMITS.tokenMax}
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                />
              )}
            </Field>
          ) : (
            <details className="rounded-md border border-border px-3">
              <summary className="cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                Use my own OAuth app (optional)
              </summary>
              <div className="grid gap-4 pb-3">
                <p className="text-xs text-muted-foreground">
                  Most servers register this platform automatically. Fill these only if the provider asks you to register an app.
                </p>
                <Field name="clientId" label="Client ID" errors={errorsFor(state, 'clientId')}>
                  {(control) => (
                    <Input {...control} autoComplete="off" maxLength={INTEGRATION_LIMITS.oauthClientIdMax} value={clientId} onChange={(event) => setClientId(event.target.value)} />
                  )}
                </Field>
                <Field name="clientSecret" label="Client secret" errors={errorsFor(state, 'clientSecret')} hint="Stored encrypted.">
                  {(control) => (
                    <Input
                      {...control}
                      type="password"
                      autoComplete="off"
                      maxLength={INTEGRATION_LIMITS.oauthClientSecretMax}
                      value={clientSecret}
                      onChange={(event) => setClientSecret(event.target.value)}
                    />
                  )}
                </Field>
              </div>
            </details>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <SubmitButton pending={pending} pendingLabel={authType === 'oauth' ? 'Preparing sign-in…' : 'Adding…'}>
              {authType === 'oauth' ? 'Add and sign in' : 'Add server'}
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
