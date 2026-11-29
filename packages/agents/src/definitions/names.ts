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

/** Every tool an agent can name; an agent holds none unless it names them. `logs.read` reads a mounted logs slot within that slot's byte caps, reporting the gaps. */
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

/** Parses a tool name. */
export const ToolName = z.enum(toolNames);
/** One tool name. */
export type ToolName = z.infer<typeof ToolName>;

/** The runtimes an agent can run on; each is also the name of the extension that provides it. */
export const runtimeNames = ['claude-code', 'claude-sdk', 'codex', 'edgar'] as const;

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

/** The model id each alias names. */
const modelIds: ReadonlyMap<string, string> = new Map([
  ['opus', 'claude-opus-5-5'],
  ['sonnet', 'claude-sonnet-5-5'],
  ['fable', 'claude-fable-5-2'],
  ['haiku', 'claude-haiku-5-5'],
]);

/**
 * Turns an agent's model alias into the model id the vendor's CLI sends, so the proxy's exact model check and the price lookup see the same name the call carries.
 * shortcut: only the Anthropic aliases agents use today; move this to a model catalog beside the prices when another vendor needs aliases.
 * @param alias The agent's model, an alias or already an id.
 * @returns The model id.
 */
export function modelOf(alias: string): string {
  return modelIds.get(alias) ?? alias;
}
