import { McpError } from '@aico/mcp-client';
import type { BoardSession } from './types.ts';

/** Test-only: a session whose tools answer from a map (a function per tool) and that records its calls. */
export function stubSession(tools: Record<string, (args: Record<string, unknown>) => unknown>): BoardSession & { calls: { name: string; args: Record<string, unknown> }[] } {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  return {
    calls,
    async callTool(name, args) {
      calls.push({ name, args });
      const tool = tools[name];
      if (!tool) throw new McpError('tool', 'The tool returned an error');
      return structuredClone(tool(args));
    },
  };
}
