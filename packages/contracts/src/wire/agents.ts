import { agentName } from '@edgar/core';
import { z } from 'zod';
import { Cursor, Identifier, Instant, Limit } from './fields';
import { RunState } from './runs';

const MemoryAccess = z.enum(['none', 'recall', 'recall+capture']);

/** One skill an agent loads: built in to Edgar or the workspace's own, and whether edgar.toml forces it on every agent. */
export const AgentSkill = z.strictObject({
  name: z.string().max(63),
  description: z.string().max(1024),
  builtIn: z.boolean(),
  forced: z.boolean(),
});

/** An agent's sessions over the last seven days in projects the caller sees: how many, how many ended, how many completed, their cost estimated at API list prices, null unless the reader is an Admin, and the newest. */
export const AgentWeek = z.strictObject({
  sessions: z.number().int().min(0),
  finished: z.number().int().min(0),
  completed: z.number().int().min(0),
  costCents: z.number().int().min(0).nullable(),
  lastAt: Instant.nullable(),
});

/** One agent defined in the workspace's agents folder, with its definition hash and its week. */
export const AgentSummary = z.strictObject({
  name: z.string().max(40),
  description: z.string().max(300),
  file: z.string().max(300),
  runtime: z.string().max(40),
  model: z.string().max(64),
  memory: z.strictObject({ project: MemoryAccess, agent: MemoryAccess }),
  tools: z.array(z.string().max(113)).max(32),
  definitionSha256: z.string().regex(/^[0-9a-f]{64}$/),
  week: AgentWeek,
});

/** A page of the agents, by name; the cursor is the last name of the page before. */
export const AgentsQuery = z.strictObject({ cursor: agentName.optional(), limit: Limit });

/** A page of the workspace's agents, sorted by name; `nextCursor` is the last name shown, null on the last page. */
export const Agents = z.strictObject({
  agents: z.array(AgentSummary).max(200),
  nextCursor: agentName.nullable(),
});

/** One agent to read, by its name, with a page of its sessions, newest first. */
export const AgentQuery = z.strictObject({
  name: agentName,
  cursor: Cursor.optional(),
  limit: Limit,
});

/** A session the agent ran in a run the caller sees; `ticketKey` is the card's short key, such as ENG-412, when the run kept one, `source` what started the run, the first word of its trigger key, `origin` for a retry the source of its ticket's first run, `sourceName` and `originName` what people call those sources when their extension declares a title, `costCents` its cost estimated at API list prices, null unless the reader is an Admin, and the outcome is null while it is open. */
export const AgentSession = z.strictObject({
  sessionId: Identifier,
  runId: Identifier,
  ticket: z.string().max(40),
  ticketKey: z.string().min(1).max(40).optional(),
  source: z.string().max(40),
  origin: z.string().min(1).max(40).optional(),
  sourceName: z.string().min(1).max(60).optional(),
  originName: z.string().min(1).max(60).optional(),
  title: z.string().max(200),
  runState: RunState,
  model: z.string().max(64),
  outcome: z
    .enum([
      'completed',
      'budget_stopped',
      'cancelled',
      'deadline',
      'failed',
      'output_incomplete',
      'lost',
    ])
    .nullable(),
  costCents: z.number().int().min(0).nullable(),
  openedAt: Instant,
});

/** One agent with its skills, its instruction text and a page of its sessions, newest first; `nextCursor` is null on the last page. */
export const AgentDetail = z.strictObject({
  ...AgentSummary.shape,
  skills: z.array(AgentSkill).max(32),
  instructions: z.string().max(32768),
  sessions: z.array(AgentSession).max(200),
  nextCursor: Cursor.nullable(),
});
