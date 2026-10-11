import { type AgentConfigVersion, MODEL_CATALOG } from '@aico/shared';
import { Badge } from '@aico/ui';

/** Stored links are validated as https on write; this guards legacy or hand-edited rows. */
function isHttpsLink(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/** All user-supplied strings (capabilities, skills, system instructions) are rendered as text. */
export function ConfigSummary({ config }: { config: AgentConfigVersion }) {
  const model = MODEL_CATALOG.find((m) => m.id === config.model)?.label ?? config.model;
  const rows: [string, string][] = [
    ['Model', model],
    ['Max tokens per run', config.maxTokensPerRun?.toLocaleString('en-US') ?? 'Not set'],
    ['Daily cost limit', config.dailyCostLimitUsd ? `$${config.dailyCostLimitUsd}` : 'Not set (the worker’s default daily limit applies)'],
  ];
  return (
    <div className="grid gap-4">
      <dl className="grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="grid min-w-0 gap-0.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="[overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
        <div className="grid min-w-0 gap-1 sm:col-span-2">
          <dt className="text-muted-foreground">Capabilities</dt>
          <dd>
            {config.capabilities.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5">
                {config.capabilities.map((capability, index) => (
                  <li key={`${index}-${capability}`}>
                    <Badge variant="outline" className="break-all">
                      {capability}
                    </Badge>
                  </li>
                ))}
              </ul>
            ) : (
              'None'
            )}
          </dd>
        </div>
        <div className="grid min-w-0 gap-1 sm:col-span-2">
          <dt className="text-muted-foreground">Skills</dt>
          <dd>
            {config.skills.length > 0 ? (
              <ul className="grid gap-1">
                {config.skills.map((skill, index) => (
                  <li key={`${index}-${skill}`} className="[overflow-wrap:anywhere]">
                    {isHttpsLink(skill) ? (
                      <a
                        href={skill}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="text-primary underline underline-offset-2"
                      >
                        {skill}
                      </a>
                    ) : (
                      skill
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              'None'
            )}
          </dd>
        </div>
        <div className="grid min-w-0 gap-1 sm:col-span-2">
          <dt className="text-muted-foreground">System instructions</dt>
          <dd>
            <pre
              role="region"
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable region must be keyboard reachable
              tabIndex={0}
              aria-label="System instructions"
              className="max-h-64 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md bg-muted p-3 font-sans focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {config.systemInstructions}
            </pre>
          </dd>
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">Limits are enforced on every run. Daily cost resets at 00:00 UTC.</p>
    </div>
  );
}
