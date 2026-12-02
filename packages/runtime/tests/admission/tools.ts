import {
  defineExtension,
  type MountedTool,
  type Problem,
  type Result,
  type ToolCallContext,
} from '@edgar/core';
import { z } from 'zod';

/**
 * Mounts an extension's one tool, `vendor__look`.
 * @param run What the tool does.
 * @returns The mounted tool.
 */
export function toolOf(
  run: (q: string, call: ToolCallContext) => Promise<Result<unknown, Problem>>,
): MountedTool {
  const vendor = defineExtension({
    name: 'vendor',
    version: '1.0.0',
    options: z.strictObject({}).default({}),
    environment: z.object({}),
    tools: [
      {
        name: 'look',
        description: 'Looks one thing up.',
        reads: true,
        input: z.strictObject({ q: z.string() }),
        run: (input: { readonly q: string }, _context, call) => run(input.q, call),
      },
    ],
  });
  const tools = vendor().tools?.({ environment: {}, fetch: async () => new Response(null) });
  const tool = tools?.ok ? tools.value[0] : undefined;
  if (tool === undefined) throw new Error('the vendor mounts one tool');
  return tool;
}
