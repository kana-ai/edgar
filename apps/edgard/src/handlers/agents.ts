import { sql } from 'kysely';
import type { OutputOf } from '@edgar/contracts';
import type { AgentDefinition, Registry, SkillCatalog } from '@edgar/agents';
import { err, ok, problem, type Problem, type Problems, type Result } from '@edgar/core';
import { read, type Database, type Tables } from '@edgar/database';
import type { ExpressionBuilder } from 'kysely';
import { errors } from '../error';
import type { Handler, ParsedOf } from '../http/pipeline';
import { decodeCursor, encodeCursor, type Position } from './cursor';
import { seesCosts, visibleProjects, type Visible } from './projects';
import { cents, named, originKey, startOf, type NamingDependencies } from './format';

/** What the agent handlers read: the database, the workspace's agent registry loaded anew on each call, and the skills edgar.toml forces on every agent. */
export interface AgentsDependencies {
  readonly database: Database;
  readonly loadAgents: () => Promise<Result<Registry, Problems>>;
  readonly forcedSkills: readonly string[];
}

/** One agent as the agents route lists it. */
export type AgentSummary = OutputOf<'agentsList'>['agents'][number];

/** An agent's last seven days. */
export type AgentWeek = AgentSummary['week'];

/** One agent's session as the agent route answers it. */
type AgentSession = OutputOf<'agentsGet'>['sessions'][number];

/** The week of an agent that ran no session. */
export const quietWeek: AgentWeek = {
  sessions: 0,
  finished: 0,
  completed: 0,
  costCents: 0,
  lastAt: null,
};

const weekMilliseconds = 7 * 86_400_000;

/**
 * Lists each definition a permanent agent ever had, once, as the table a session joins to find its agent. A session pins the hash of the AGENT.md it ran, and the engine leaves `sessions.agent_id` empty, so the hash is what names a session's agent.
 * @param builder The expression builder of the query that joins it.
 * @returns The definitions, aliased `agent`.
 */
export function definitionsOf(builder: ExpressionBuilder<Tables, 'sessions'>) {
  return builder
    .selectFrom('agents')
    .select(['agents.name', 'agents.definition_sha256'])
    .where('agents.kind', '=', 'permanent')
    .distinct()
    .as('agent');
}

/**
 * Describes an agent from its AGENT.md: front matter, file and definition hash, with its week; the week's cost is null for a reader who may not see costs.
 * @param agent The definition.
 * @param week Its last seven days.
 * @param costs Whether the reader may see costs.
 * @returns The summary.
 */
export function agentSummaryOf(
  agent: AgentDefinition,
  week: AgentWeek,
  costs: boolean,
): AgentSummary {
  const { name, description, runtime, model, memory, tools } = agent.frontmatter;
  return {
    name,
    description,
    file: agent.file,
    runtime,
    model,
    memory,
    tools: [...tools],
    definitionSha256: agent.definitionSha256,
    week: costs ? week : { ...week, costCents: null },
  };
}

/**
 * Blanks the cost of each session for a reader who may not see costs.
 * @param sessions The agent's sessions.
 * @param costs Whether the reader may see costs.
 * @returns The sessions as the reader sees them.
 */
export function sessionsSeen(sessions: readonly AgentSession[], costs: boolean): AgentSession[] {
  return sessions.map((session) => (costs ? session : { ...session, costCents: null }));
}

/**
 * Lists the skills an agent loads, forced ones first as the registry merged them; Edgar reserves edgar and edgar-* for its built-in skills, so those names are the built-in ones.
 * @param agent The definition.
 * @param catalog The workspace's skills with Edgar's own.
 * @param forced The skills edgar.toml forces on every agent.
 * @returns The skills, each marked built in and forced or not.
 */
export function agentSkillsOf(
  agent: AgentDefinition,
  catalog: SkillCatalog,
  forced: readonly string[],
): OutputOf<'agentsGet'>['skills'] {
  return agent.frontmatter.skills.map((name) => ({
    name,
    description: catalog.find((skill) => skill.name === name)?.description ?? '',
    builtIn: name === 'edgar' || name.startsWith('edgar-'),
    forced: forced.includes(name),
  }));
}

/**
 * Keeps one page of the agents, sorted by name, after the last name of the page before.
 * @param agents The agents, sorted by name.
 * @param page How many, and after which name.
 * @returns The page and the name to continue from, null on the last page.
 */
export function agentsPageOf(
  agents: readonly AgentDefinition[],
  page: { readonly limit: number; readonly cursor?: string | undefined },
) {
  const after = agents.filter(
    (agent) => page.cursor === undefined || agent.frontmatter.name > page.cursor,
  );
  const shown = after.slice(0, page.limit);
  const last = shown.at(-1);
  const more = after.length > page.limit && last !== undefined;
  return { shown, nextCursor: more ? last.frontmatter.name : null };
}

/**
 * Loads the registry, folding its problems into one refusal.
 * @param dependencies The registry loader.
 * @returns The registry, or `error_agents_unloadable`.
 */
async function registryOf(
  dependencies: Pick<AgentsDependencies, 'loadAgents'>,
): Promise<Result<Registry, Problem>> {
  const registry = await dependencies.loadAgents();
  if (registry.ok) return registry;
  const reason = registry.error
    .map((entry) => entry.message)
    .join(' ')
    .slice(0, 1000);
  return err(problem(errors, 'error_agents_unloadable', { reason }));
}

/**
 * Reads the last seven days of named agents in visible projects: sessions, ended ones, completed ones, their cost and the newest.
 * @param database The typed database.
 * @param visible The visible projects, at least one.
 * @param names The agents' names.
 * @returns Each agent's week by name, or the database failure.
 */
async function weeksOf(database: Database, visible: Visible, names: readonly string[]) {
  const since = new Date(Date.now() - weekMilliseconds);
  const rows = await read(database, (reader) =>
    reader
      .selectFrom('sessions')
      .innerJoin(definitionsOf, (join) =>
        join.onRef('agent.definition_sha256', '=', 'sessions.definition_sha256'),
      )
      .innerJoin('runs', 'runs.id', 'sessions.run_id')
      .leftJoin('usage', 'usage.session_id', 'sessions.id')
      .where('agent.name', 'in', [...names])
      .where('runs.project_id', 'in', [...visible.keys()])
      .where('sessions.opened_at', '>=', since)
      .select((select) => [
        'agent.name',
        select.fn.count<number>('sessions.id').distinct().as('sessions'),
        select.fn
          .count<number>('sessions.id')
          .distinct()
          .filterWhere('sessions.outcome', 'is not', null)
          .as('finished'),
        select.fn
          .count<number>('sessions.id')
          .distinct()
          .filterWhere('sessions.outcome', '=', 'completed')
          .as('completed'),
        select
          .cast<number>(
            select.fn.coalesce(select.fn.sum('usage.cost_micro_usd'), select.lit(0)),
            'bigint',
          )
          .as('micro'),
        select.fn.max('sessions.opened_at').as('last'),
      ])
      .groupBy('agent.name')
      .execute(),
  );
  if (!rows.ok) return rows;
  return ok(new Map(rows.value.map((row) => [row.name, weekOf(row)])));
}

/**
 * Turns one agent's counted week into what the list sends.
 * @param row The counts, the spend in micro-dollars and the newest session.
 * @returns The week.
 */
function weekOf(row: {
  readonly sessions: number;
  readonly finished: number;
  readonly completed: number;
  readonly micro: number;
  readonly last: Date;
}) {
  return {
    sessions: Number(row.sessions),
    finished: Number(row.finished),
    completed: Number(row.completed),
    costCents: cents(row.micro),
    lastAt: row.last.toISOString(),
  };
}

/**
 * Builds the handler that lists one page of the workspace's agents by name, each with its definition and its last seven days in projects the caller sees.
 * @param dependencies The database and the registry.
 * @returns The handler.
 */
export function createAgentsList(dependencies: AgentsDependencies): Handler<'agentsList'> {
  return async (input, context) => {
    const registry = await registryOf(dependencies);
    if (!registry.ok) return registry;
    const { shown, nextCursor } = agentsPageOf(registry.value.agents, input);
    const visible = await visibleProjects(dependencies.database, context.scope);
    if (!visible.ok) return visible;
    const names = shown.map((agent) => agent.frontmatter.name);
    const weeks =
      visible.value.size === 0 || names.length === 0
        ? ok(new Map<string, AgentWeek>())
        : await weeksOf(dependencies.database, visible.value, names);
    if (!weeks.ok) return weeks;
    const costs = seesCosts(context.scope);
    const agents = shown.map((agent) =>
      agentSummaryOf(agent, weeks.value.get(agent.frontmatter.name) ?? quietWeek, costs),
    );
    return ok({ agents, nextCursor });
  };
}

/** A page of sessions asked for: how many, and after which one. */
interface SessionPage {
  readonly limit: number;
  readonly after: Position | undefined;
}

/**
 * Queries one page of an agent's sessions in visible projects, one more than the limit, newest first by opening time then id, each with its run and its summed cost.
 * @param database The typed database.
 * @param visible The visible projects, at least one.
 * @param name The agent's name.
 * @param page How many, and after which session.
 * @returns The rows, or the database failure.
 */
async function sessionRows(database: Database, visible: Visible, name: string, page: SessionPage) {
  const { after } = page;
  return read(database, (reader) =>
    reader
      .selectFrom('sessions')
      .innerJoin(definitionsOf, (join) =>
        join.onRef('agent.definition_sha256', '=', 'sessions.definition_sha256'),
      )
      .innerJoin('runs', 'runs.id', 'sessions.run_id')
      .leftJoin('usage', 'usage.session_id', 'sessions.id')
      .where('agent.name', '=', name)
      .where('runs.project_id', 'in', [...visible.keys()])
      .where((where) =>
        where.and(
          after === undefined
            ? []
            : [
                where(
                  where.refTuple('sessions.opened_at', 'sessions.id'),
                  '<',
                  where.tuple(after.createdAt, after.id),
                ),
              ],
        ),
      )
      .select((select) => [
        'sessions.id',
        'sessions.run_id',
        'sessions.model',
        'sessions.outcome',
        'sessions.opened_at',
        'runs.ticket',
        'runs.title',
        'runs.status',
        'runs.trigger_key',
        originKey,
        sql<string | null>`runs.input #>> '{item,key}'`.as('ticket_key'),
        select
          .cast<number>(
            select.fn.coalesce(select.fn.sum('usage.cost_micro_usd'), select.lit(0)),
            'bigint',
          )
          .as('micro'),
      ])
      .groupBy(['sessions.id', 'runs.id'])
      .orderBy('sessions.opened_at', 'desc')
      .orderBy('sessions.id', 'desc')
      .limit(page.limit + 1)
      .execute(),
  );
}

/**
 * Reads one page of an agent's sessions in visible projects, newest first, each with its run and its cost.
 * @param database The typed database.
 * @param visible The visible projects, at least one.
 * @param name The agent's name.
 * @param page How many, and after which session.
 * @returns The sessions and the cursor to continue from, or the database failure.
 */
async function sessionsOf(database: Database, visible: Visible, name: string, page: SessionPage) {
  const rows = await sessionRows(database, visible, name, page);
  if (!rows.ok) return rows;
  const shown = rows.value.slice(0, page.limit);
  const last = shown.at(-1);
  const more = rows.value.length > page.limit && last !== undefined;
  const sessions: AgentSession[] = shown.map((row) => ({
    sessionId: row.id,
    runId: row.run_id,
    ticket: (row.ticket ?? '').slice(0, 40),
    ...(row.ticket_key === null ? {} : { ticketKey: row.ticket_key.slice(0, 40) }),
    ...startOf(row.trigger_key, row.origin_key),
    title: row.title.slice(0, 200),
    runState: row.status,
    model: row.model.slice(0, 64),
    outcome: row.outcome,
    costCents: cents(row.micro),
    openedAt: row.opened_at.toISOString(),
  }));
  return ok({
    sessions,
    nextCursor: more ? encodeCursor({ createdAt: last.opened_at, id: last.id }) : null,
  });
}

/**
 * Reads what the agent page shows of the agent's work in visible projects: its week and one page of its sessions.
 * @param database The typed database.
 * @param input The agent's name and the page.
 * @param visible The visible projects.
 * @returns The week, the sessions and the next cursor, or the problem.
 */
async function workOf(database: Database, input: ParsedOf<'agentsGet'>, visible: Visible) {
  const after = input.cursor === undefined ? ok(undefined) : decodeCursor(input.cursor);
  if (!after.ok) return after;
  if (visible.size === 0) return ok({ week: quietWeek, sessions: [], nextCursor: null });
  const [weeks, page] = await Promise.all([
    weeksOf(database, visible, [input.name]),
    sessionsOf(database, visible, input.name, { limit: input.limit, after: after.value }),
  ]);
  if (!weeks.ok) return weeks;
  if (!page.ok) return page;
  return ok({ week: weeks.value.get(input.name) ?? quietWeek, ...page.value });
}

/**
 * Builds the handler that reads one agent: its definition, skills marked built in or forced, its instruction text, its week and one page of its sessions in projects the caller sees.
 * @param dependencies The database, the registry and the titles of the mounted extensions.
 * @returns The handler.
 */
export function createAgentsGet(
  dependencies: AgentsDependencies & NamingDependencies,
): Handler<'agentsGet'> {
  return async (input, context) => {
    const registry = await registryOf(dependencies);
    if (!registry.ok) return registry;
    const agent = registry.value.agents.find((entry) => entry.frontmatter.name === input.name);
    if (agent === undefined) {
      return err(problem(errors, 'error_agent_not_found', { agent: input.name }));
    }
    const visible = await visibleProjects(dependencies.database, context.scope);
    if (!visible.ok) return visible;
    const work = await workOf(dependencies.database, input, visible.value);
    if (!work.ok) return work;
    const costs = seesCosts(context.scope);
    return ok({
      ...agentSummaryOf(agent, work.value.week, costs),
      skills: agentSkillsOf(agent, registry.value.skills, dependencies.forcedSkills),
      instructions: agent.instructions,
      sessions: sessionsSeen(work.value.sessions, costs).map((session) =>
        named(session, dependencies.titles),
      ),
      nextCursor: work.value.nextCursor,
    });
  };
}
