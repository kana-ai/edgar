import { parseAgent, type AgentDefinition } from '@edgar/agents';
import { routes } from '@edgar/contracts';
import { ok } from '@edgar/core';
import { jsonb } from '@edgar/database';
import { freshDatabase } from '@edgar/database/harness';
import { afterAll, describe, expect, test } from 'bun:test';
import { createAgentsGet, createAgentsList } from '../../src/handlers/agents';
import { contextOf, seedProject, seedRun, seedStep } from './seed';

const fresh = await freshDatabase();
const database = fresh.database;

afterAll(async () => {
  await fresh.drop();
});

/**
 * Parses an AGENT.md the way the registry does.
 * @param name The agent's name and folder.
 * @returns The definition.
 */
function agentOf(name: string): AgentDefinition {
  const text = [
    '---',
    `name: ${name}`,
    'description: Works.',
    'runtime: codex',
    'model: gpt-5',
    'memory: {}',
    '---',
    '',
  ].join('\n');
  const parsed = parseAgent(`agents/${name}/AGENT.md`, name, text);
  if (!parsed.ok) throw new Error(`the ${name} fixture does not parse`);
  return parsed.value;
}

const price = await database.selectFrom('prices').select('id').executeTakeFirstOrThrow();
const reviewerSha256 = Buffer.alloc(32, 7);
const reviewerRow = {
  name: 'reviewer',
  kind: 'permanent',
  definition_path: 'agents/reviewer/AGENT.md',
  definition: jsonb({}),
  definition_sha256: reviewerSha256,
} as const;
await database
  .insertInto('agents')
  .values([
    { ...reviewerRow, status: 'retired', retired_at: new Date() },
    reviewerRow,
    { ...reviewerRow, name: 'planner', definition_sha256: Buffer.alloc(32, 9) },
  ])
  .execute();

/**
 * Seeds a run of a project with one reviewer session costing the given micro-dollars, written as the engine writes it: no agent id, and the hash of the AGENT.md it ran.
 * @param slug The project's slug.
 * @param outcome How the session ended, or null while open.
 * @param cost Its cost in micro-dollars.
 * @param openedAt When it opened.
 * @param retried The source of the ticket's first run, when the session's run retries it with no card.
 * @returns The run and session ids.
 */
async function seedSession(
  slug: string,
  outcome: 'completed' | 'failed' | null,
  cost: number,
  openedAt: Date,
  retried?: string,
) {
  const project = await seedProject(database, slug);
  const ticket = slug.toUpperCase();
  if (retried !== undefined)
    await seedRun(database, project, { ticket, trigger_key: `${retried}:${crypto.randomUUID()}` });
  const run = await seedRun(database, project, {
    ticket,
    title: `Run in ${slug}`,
    ...(retried === undefined
      ? { trigger_key: `linear:${crypto.randomUUID()}`, input: { item: { key: `KEY-${slug}` } } }
      : { trigger_key: `retry:${crypto.randomUUID()}` }),
  });
  const step = await seedStep(database, run, { name: 'review', seq: 1, stage: 0 });
  const session = await database
    .insertInto('sessions')
    .values({
      run_id: run,
      step_id: step,
      runtime: 'codex',
      model: 'gpt-5',
      prefix_sha256: Buffer.alloc(32),
      definition_sha256: reviewerSha256,
      outcome,
      opened_at: openedAt,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await database
    .insertInto('usage')
    .values({
      session_id: session.id,
      request_key: crypto.randomUUID(),
      run_id: run,
      project_id: project,
      model: 'gpt-5',
      input_tokens: 10,
      output_tokens: 1,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      price_id: price.id,
      cost_micro_usd: cost,
      complete: true,
    })
    .execute();
  return { run, session: session.id };
}

const now = Date.now();
const newest = await seedSession('alpha', null, 30_000, new Date(now - 60_000));
const middle = await seedSession('bravo', 'completed', 20_000, new Date(now - 120_000));
const oldest = await seedSession(
  'charlie',
  'failed',
  10_000,
  new Date(now - 180_000),
  'google-cloud-logging',
);
await seedSession('hidden', 'completed', 90_000, new Date(now - 30_000));

const viewer = await contextOf('viewer@example.com', {
  default_role: 'none',
  grants: [
    { email: 'viewer@example.com', role: 'viewer', project: 'alpha' },
    { email: 'viewer@example.com', role: 'viewer', project: 'bravo' },
    { email: 'viewer@example.com', role: 'viewer', project: 'charlie' },
  ],
});
const admin = await contextOf('admin@example.com', {
  default_role: 'none',
  grants: [
    { email: 'admin@example.com', role: 'admin' },
    { email: 'admin@example.com', role: 'none', project: 'hidden' },
  ],
});
const dependencies = {
  database,
  forcedSkills: [],
  loadAgents: async () => ok({ agents: [agentOf('planner'), agentOf('reviewer')], skills: [] }),
  titles: new Map([
    ['linear', 'Linear'],
    ['google-cloud-logging', 'Cloud Logging'],
  ]),
};

describe('agents', () => {
  test('lists each agent with its week in the projects the caller sees', async () => {
    const answer = await createAgentsList(dependencies)({ limit: 50 }, viewer);
    const list = answer.ok ? routes.agentsList.output.parse(answer.value) : answer;
    expect('agents' in list ? list.agents.map((agent) => [agent.name, agent.week]) : list).toEqual([
      ['planner', { sessions: 0, finished: 0, completed: 0, costCents: null, lastAt: null }],
      [
        'reviewer',
        {
          sessions: 3,
          finished: 2,
          completed: 1,
          costCents: null,
          lastAt: new Date(now - 60_000).toISOString(),
        },
      ],
    ]);
  });

  test("pages an agent's sessions newest first, each with what started its run and the name its extension gives it: the second page starts after the first and ends the list", async () => {
    const get = createAgentsGet(dependencies);
    const first = await get(routes.agentsGet.input.parse({ name: 'reviewer', limit: 2 }), viewer);
    if (!first.ok) throw new Error(`the first page failed: ${first.error.code}`);
    const second = await get(
      routes.agentsGet.input.parse({ name: 'reviewer', limit: 2, cursor: first.value.nextCursor }),
      viewer,
    );
    if (!second.ok) throw new Error(`the second page failed: ${second.error.code}`);
    const pick = (page: typeof first.value) =>
      page.sessions.map((session) => [
        session.sessionId,
        session.ticket,
        session.ticketKey,
        session.source,
        session.origin,
        session.sourceName,
        session.originName,
        session.outcome,
        session.costCents,
      ]);
    expect([pick(first.value), pick(second.value), second.value.nextCursor]).toEqual([
      [
        [
          newest.session,
          'ALPHA',
          'KEY-alpha',
          'linear',
          undefined,
          'Linear',
          undefined,
          null,
          null,
        ],
        [
          middle.session,
          'BRAVO',
          'KEY-bravo',
          'linear',
          undefined,
          'Linear',
          undefined,
          'completed',
          null,
        ],
      ],
      [
        [
          oldest.session,
          'CHARLIE',
          undefined,
          'retry',
          'google-cloud-logging',
          undefined,
          'Cloud Logging',
          'failed',
          null,
        ],
      ],
      null,
    ]);
    expect(routes.agentsGet.output.parse(first.value).sessions[0]?.runId).toBe(newest.run);
  });

  test("shows an Admin the week's cost and each session's cost", async () => {
    const list = await createAgentsList(dependencies)({ limit: 50 }, admin);
    const agent = await createAgentsGet(dependencies)(
      routes.agentsGet.input.parse({ name: 'reviewer' }),
      admin,
    );
    expect([
      list.ok ? list.value.agents.map((summary) => summary.week.costCents) : list.error.code,
      agent.ok ? agent.value.sessions.map((session) => session.costCents) : agent.error.code,
    ]).toEqual([
      [0, 6],
      [3, 2, 1],
    ]);
  });
});
