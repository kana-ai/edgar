import { isOwnTool, type RunMode, type ToolName } from '@edgar/agents';
import {
  mountVariables,
  problem,
  Secret,
  type Environment,
  type ExtensionMount,
  type MountedTool,
  type Problems,
} from '@edgar/core';
import { deskLimits, openDesk, type Desk, type Redact } from '@edgar/runtime';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { errors } from '../error';
import type { Logger } from '../process/logger';

/** What a session's desk is opened from: the tools the mounts offer, the tools the session holds, the session's proxy tokens, added to as its runtime starts, each of which its desk admits, the redactor of the workspace's secrets and the session's, and where its calls are logged. */
interface DeskSession {
  readonly offered: readonly MountedTool[];
  readonly held: readonly ToolName[];
  readonly tokens: readonly string[];
  readonly redact: Redact;
  readonly logger: Logger;
  readonly sessionId: string;
}

/** The shortest secret a tool call is checked for; a shorter value, such as `on`, would refuse ordinary text. */
const shortestSecret = 8;

/**
 * Lists the values no tool call may carry out or answer: the held credentials, and the variables each mount declares as secrets, each of at least eight characters.
 * @param held The values of the workspace's credential variables.
 * @param mounts The mounts.
 * @param environment The workspace's variables.
 * @returns The values, each once, never logged.
 */
export function deskSecrets(
  held: readonly string[],
  mounts: readonly Pick<ExtensionMount, 'definition' | 'environment'>[],
  environment: Environment,
): readonly string[] {
  const declared = mounts.flatMap(({ definition, environment: map }) =>
    Object.entries(mountVariables(definition, map ?? {}, environment)).flatMap(([name, value]) => {
      const field: unknown = definition.environment.shape[name];
      const parsed = field instanceof z.ZodType ? field.safeParse(value).data : undefined;
      return parsed instanceof Secret ? [parsed.reveal()] : [];
    }),
  );
  return [...new Set([...held, ...declared])].filter((value) => value.length >= shortestSecret);
}

/**
 * Tells whether a key is one of the session's tokens, in a time that tells nothing of them.
 * @param tokens The tokens.
 * @param key The key.
 * @returns Whether it is.
 */
function admits(tokens: readonly string[], key: string): boolean {
  const digest = (text: string) => createHash('sha256').update(text).digest();
  const given = digest(key);
  return tokens.some((token) => timingSafeEqual(digest(token), given));
}

/**
 * Opens the desk of a session that holds tools the mounts offer, logging each call without its input or its answer; a tool's bug is logged as an error.
 * @param session The session.
 * @returns The desk, or undefined for a session that holds none.
 */
export function deskOf(session: DeskSession): Desk | undefined {
  const { logger, redact, sessionId, tokens } = session;
  const held = session.offered.filter((tool) => session.held.some((name) => name === tool.name));
  if (held.length === 0) return undefined;
  return openDesk({
    tools: held,
    admits: (key) => admits(tokens, key),
    redact,
    limits: deskLimits,
    record: ({ reason, ...call }) => {
      const why = reason === undefined ? {} : { reason: redact(reason) };
      const level = call.outcome === 'crashed' ? 'error' : 'info';
      logger.log(level, 'tool call ended', { session: sessionId, ...call, ...why });
    },
  });
}

/**
 * Finds the tools the agents and the modes name that are neither EDGAR's own nor offered by a mount.
 * @param agents The loaded agents.
 * @param modes The tools of each mode.
 * @param offered The tools the mounts offer.
 * @returns One problem per agent or mode that names such tools.
 */
export function unofferedTools(
  agents: readonly {
    readonly frontmatter: { readonly name: string; readonly tools: readonly ToolName[] };
  }[],
  modes: Readonly<Partial<Record<RunMode, readonly ToolName[]>>>,
  offered: readonly Pick<MountedTool, 'name'>[],
): Problems {
  const named = [
    ...agents.map(({ frontmatter: { name, tools } }) => ({ where: `the agent ${name}`, tools })),
    ...Object.entries(modes).map(([mode, tools]) => ({ where: `the mode ${mode}`, tools })),
  ];
  return named.flatMap(({ where, tools }) => {
    const unknown = tools.filter(
      (tool) => !isOwnTool(tool) && !offered.some((mounted) => mounted.name === tool),
    );
    return unknown.length === 0
      ? []
      : [problem(errors, 'error_session_tool_unmounted', { where, tools: unknown.join(', ') })];
  });
}
