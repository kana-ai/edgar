import { z } from 'zod';

export {
  agentId,
  agentName,
  memoryId,
  modelAlias,
  skillName,
  type AgentId,
  type AgentName,
  type MemoryId,
  type ModelAlias,
  type SkillName,
} from '@edgar/core';

/** Every tool of EDGAR's own an agent can name; an agent holds none unless it names them. `logs.read` reads a mounted logs slot within that slot's byte caps, reporting the gaps. */
export const toolNames = [
  'fs.read',
  'fs.search',
  'fs.edit',
  'shell',
  'shell.readonly',
  'shell.scratch',
  'memory.recall',
  'memory.capture',
  'logs.read',
] as const;

/** One of EDGAR's own tools. */
export type OwnTool = (typeof toolNames)[number];

/** Parses the name of a tool a mount offers: the mount id, two underscores, and the tool's own name. */
const MountedToolName = z.templateLiteral([
  z.string().regex(/[a-z0-9][a-z0-9-]{0,62}/),
  '__',
  z.string().regex(/[a-z][a-z0-9]*(_[a-z0-9]+)*/),
]);

/** Parses a tool name: one of EDGAR's own, or one a mount offers. */
export const ToolName = z.union([z.enum(toolNames), MountedToolName]);
/** One tool name. */
export type ToolName = z.infer<typeof ToolName>;

/**
 * Tells one of EDGAR's own tools from a tool a mount offers.
 * @param tool The tool.
 * @returns Whether it is EDGAR's own.
 */
export function isOwnTool(tool: ToolName): tool is OwnTool {
  return toolNames.some((own) => own === tool);
}

/** Parses the name of the runtime an agent runs on, which a mounted extension provides, or `edgar`, the built-in one. */
export const runtimeName = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,39}$/, 'use a runtime name, such as claude-code');

/** How hard an agent's model may reason, lowest first; each runtime passes it to its vendor's own setting. */
export const effortLevels = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** Name prefixes kept for Edgar's own agents. */
export const reservedPrefixes = ['edgar-', 'system-'] as const;

/**
 * Finds the reserved prefix a name starts with.
 * @param name The agent name.
 * @returns The prefix, or undefined when the name is free.
 */
export function reservedPrefix(name: string): string | undefined {
  return reservedPrefixes.find((prefix) => name.startsWith(prefix));
}
