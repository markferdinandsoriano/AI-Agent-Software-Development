import { Button } from '@aico/ui';
import { AddServerDialog } from './add-server-dialog';
import { PRESETS, presetUnsupported } from './presets';

const PRESET_NAMES: Record<string, string> = {
  clickup: 'Add a ClickUp server',
  linear: 'Add a Linear server',
  jira: 'Add an Atlassian (Jira) server',
  github_issues: 'Add a GitHub Issues server',
  custom: 'Add another server',
};

/**
 * No servers yet (§3.3): MCP in one sentence, then the four presets plus Another server. Owners and admins get buttons
 * that open the dialog with the preset chosen; Viewers get the same names as text.
 */
export function McpEmptyState({ manage, canAdd }: { manage: boolean; canAdd: boolean }) {
  return (
    <div className="grid justify-items-center gap-3 rounded-lg border border-dashed border-border px-6 py-10 text-center">
      <h2 className="text-base font-semibold">No MCP servers yet</h2>
      <p className="max-w-md text-sm text-muted-foreground">
        An MCP server lets this platform read another tool on your behalf. Connect your task board to import its tasks as a project:
      </p>
      <ul className="grid w-full gap-2 sm:flex sm:w-auto sm:flex-wrap sm:justify-center">
        {PRESETS.map((preset) => {
          const suffix = presetUnsupported(preset) ? <span className="text-muted-foreground"> — import not yet supported</span> : null;
          if (!manage || !canAdd) {
            return (
              <li key={preset.key} className="text-sm">
                {preset.label}
                {suffix}
              </li>
            );
          }
          return (
            <li key={preset.key}>
              <AddServerDialog
                initialPreset={preset.key}
                trigger={
                  <Button variant="outline" className="h-auto min-h-9 w-full whitespace-normal py-1.5 sm:w-auto" aria-label={PRESET_NAMES[preset.key]}>
                    {preset.label}
                    {suffix}
                  </Button>
                }
              />
            </li>
          );
        })}
      </ul>
      {!manage ? <p className="text-sm text-muted-foreground">Owners and admins can add one.</p> : null}
    </div>
  );
}
