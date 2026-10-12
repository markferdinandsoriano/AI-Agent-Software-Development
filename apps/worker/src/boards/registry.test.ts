import { readFileSync } from 'node:fs';
import { BOARD_PROVIDER_REQUIRED_TOOLS } from '@aico/shared';
import { describe, expect, it } from 'vitest';
import { createBoardAdapterRegistry } from './registry.ts';

const names = (list: readonly string[]) => list.map((name) => ({ name }));

describe('board adapter registry', () => {
  it('detects ClickUp from its recorded tool names', () => {
    const registry = createBoardAdapterRegistry();
    const readme = readFileSync(new URL('./__fixtures__/clickup/README.md', import.meta.url), 'utf8');
    for (const tool of BOARD_PROVIDER_REQUIRED_TOOLS.clickup) expect(readme).toContain(tool);
    expect(registry.detect(names([...BOARD_PROVIDER_REQUIRED_TOOLS.clickup, 'clickup_create_task']))).toBe('clickup');
    expect(registry.get('clickup')?.provider).toBe('clickup');
  });

  it('never detects or serves a provider without recorded responses (REQ-21, AC-28)', () => {
    const registry = createBoardAdapterRegistry();
    expect(registry.detect(names(BOARD_PROVIDER_REQUIRED_TOOLS.linear))).toBe('none');
    expect(registry.detect(names(BOARD_PROVIDER_REQUIRED_TOOLS.jira))).toBe('none');
    expect(registry.detect(names(BOARD_PROVIDER_REQUIRED_TOOLS.github_issues))).toBe('none');
    expect(registry.get('linear')).toBeNull();
    expect(registry.get('jira')).toBeNull();
    expect(registry.get('github_issues')).toBeNull();
    expect(registry.get('none')).toBeNull();
  });

  it('unrelated or partial tool lists are Tools only', () => {
    const registry = createBoardAdapterRegistry();
    expect(registry.detect(names(['echo', 'search']))).toBe('none');
    expect(registry.detect(names(['clickup_get_workspace_hierarchy', 'clickup_filter_tasks']))).toBe('none');
  });

  it('with unrecorded adapters included, detection follows the documented order', () => {
    const registry = createBoardAdapterRegistry({ includeUnrecorded: true });
    expect(registry.detect(names(BOARD_PROVIDER_REQUIRED_TOOLS.linear))).toBe('linear');
    expect(registry.detect(names(BOARD_PROVIDER_REQUIRED_TOOLS.jira))).toBe('jira');
    expect(registry.detect(names(BOARD_PROVIDER_REQUIRED_TOOLS.github_issues))).toBe('github_issues');
    // GitHub's list_issues alone does not make a Linear server (list_teams is required).
    expect(registry.detect(names([...BOARD_PROVIDER_REQUIRED_TOOLS.github_issues]))).toBe('github_issues');
  });
});
