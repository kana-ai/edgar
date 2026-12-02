import { isOwnTool, type RunMode, type ToolName } from '@edgar/agents';
import { problem, type MountedTool, type Problems } from '@edgar/core';
import { deskLimits, openDesk, type Desk, type Redact } from '@edgar/runtime';
import { errors } from '../error';
import type { Logger } from '../process/logger';

/** What a session's desk is opened from: the tools the mounts offer, the tools the session holds, the redactor of its secrets, and where its calls are logged. */
interface DeskSession {
  readonly offered: readonly MountedTool[];
  readonly held: readonly ToolName[];
  readonly redact: Redact;
  readonly logger: Logger;
  readonly sessionId: string;
}

/**
 * Opens the desk of a session that holds tools the mounts offer, logging each call without its input or its answer; a tool's bug is logged as an error.
 * @param session The session.
 * @returns The desk, or undefined for a session that holds none.
 */
export function deskOf(session: DeskSession): Desk | undefined {
  const { logger, redact, sessionId } = session;
  const tools = session.offered.filter((tool) => session.held.some((name) => name === tool.name));
  if (tools.length === 0) return undefined;
  return openDesk({
    tools,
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
