import { routes, type RouteName } from './table';
import { z } from 'zod';

/** One tool as `tools/list` shows it. */
export interface ToolListing {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly annotations: { readonly readOnlyHint: boolean };
}

const names = new Set<string>(Object.keys(routes));

/**
 * Tells whether a string names a route.
 * @param name The candidate.
 * @returns True for a route name.
 */
function isRouteName(name: string): name is RouteName {
  return names.has(name);
}

const entries = Object.entries(routes).flatMap(([name, route]) =>
  route.mcp === false || !isRouteName(name) ? [] : [{ name, route, mcp: route.mcp }],
);

/** Every route the tools expose, as `tools/list` shows them; built once from the route table. */
export const toolListings: readonly ToolListing[] = entries.map(({ route, mcp }) => ({
  name: mcp.name,
  description: mcp.description,
  inputSchema: z.toJSONSchema(route.input, { io: 'input', unrepresentable: 'any' }),
  annotations: { readOnlyHint: route.method === 'GET' },
}));

const byTool = new Map<string, RouteName>(entries.map(({ name, mcp }) => [mcp.name, name]));

/**
 * Finds the route a tool name stands for.
 * @param tool The tool name.
 * @returns The route name, or undefined for a tool that does not exist.
 */
export function routeOfTool(tool: string): RouteName | undefined {
  return byTool.get(tool);
}
