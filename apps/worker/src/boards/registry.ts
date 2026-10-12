import { BOARD_PROVIDER_META, type BoardProvider } from '@aico/shared';
import { clickupAdapter } from './clickup.ts';
import { githubIssuesAdapter } from './github-issues.ts';
import { jiraAdapter } from './jira.ts';
import { linearAdapter } from './linear.ts';
import type { BoardAdapter, BoardAdapterRegistry } from './types.ts';

/** Detection order when several match (ADR 0019): ClickUp, Linear, Jira, GitHub Issues. */
export const BOARD_ADAPTERS: readonly BoardAdapter[] = [clickupAdapter, linearAdapter, jiraAdapter, githubIssuesAdapter];

/**
 * Adapters whose provider has no recorded responses (`BOARD_PROVIDER_META[p].importSupported` false) are left out of
 * detection and lookup, so such servers connect as "Tools only" (REQ-21). Tests may include them explicitly.
 */
export function createBoardAdapterRegistry(options: { adapters?: readonly BoardAdapter[]; includeUnrecorded?: boolean } = {}): BoardAdapterRegistry {
  const enabled = (options.adapters ?? BOARD_ADAPTERS).filter((adapter) => options.includeUnrecorded === true || BOARD_PROVIDER_META[adapter.provider].importSupported);
  return {
    detect(tools) {
      const names = new Set(tools.map((tool) => tool.name));
      return enabled.find((adapter) => adapter.requiredTools.every((name) => names.has(name)))?.provider ?? 'none';
    },
    get(provider: BoardProvider) {
      return enabled.find((adapter) => adapter.provider === provider) ?? null;
    },
  };
}
