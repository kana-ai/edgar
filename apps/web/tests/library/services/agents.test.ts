import type { OutputOf, Refusal } from '@edgar/contracts';
import { describe, expect, test } from 'bun:test';
import {
  agentPageOf,
  agentsOf,
  captureMemory,
  loadAgents,
  readMemory,
  searchedOf,
  withPage,
} from '#web/library/services/agents';
import { accepted, refused, routedClient } from '#tests/fixtures/runs';

const now = new Date('2026-01-02T12:00:00Z');
const hash = '0123456789abcdef'.repeat(4);
const week = {
  sessions: 4,
  finished: 3,
  completed: 2,
  costCents: 1000,
  lastAt: '2026-01-02T09:30:00Z',
};
const summary = {
  name: 'reviewer',
  description: 'Reviews each change.',
  file: 'agents/reviewer/AGENT.md',
  runtime: 'codex',
  model: 'gpt-5',
  memory: { project: 'recall', agent: 'none' },
  tools: ['fs.read', 'fs.search'],
  definitionSha256: hash,
  week,
} satisfies OutputOf<'agentsList'>['agents'][number];
const quiet = {
  ...summary,
  name: 'planner',
  week: { sessions: 0, finished: 0, completed: 0, costCents: 0, lastAt: null },
};

describe('agentsOf', () => {
  test('lists each agent as a standing row with its week, success share and last session', () => {
    expect(agentsOf({ agents: [quiet, summary], nextCursor: null }, now, 'UTC')).toEqual({
      agents: [
        {
          id: 'planner',
          name: 'planner',
          icon: 'plan',
          group: 'standing',
          role: 'Reviews each change.',
          runsOn: 'codex · gpt-5',
          runsThisWeek: 0,
          success: '—',
          costCents: 0,
          lastRun: '—',
        },
        {
          id: 'reviewer',
          name: 'reviewer',
          icon: 'review',
          group: 'standing',
          role: 'Reviews each change.',
          runsOn: 'codex · gpt-5',
          runsThisWeek: 4,
          success: '67%',
          costCents: 1000,
          lastRun: '09:30',
        },
      ],
    });
  });
});

const runPage = {
  runs: [],
  nextCursor: null,
  total: 0,
  counts: { all: 0, queued: 0, running: 0, waiting: 0, failed: 0 },
  projects: ['acme', 'web'],
};

describe('loadAgents', () => {
  test('reads every page of agents, and the projects the run list names', async () => {
    const { client, asked } = routedClient((path) => {
      if (path.startsWith('/v1/runs')) return accepted(runPage);
      return path.includes('cursor=')
        ? accepted({ agents: [quiet], nextCursor: null })
        : accepted({ agents: [summary], nextCursor: 'reviewer' });
    });
    const load = await loadAgents(client, now, 'UTC');
    expect([asked.filter((path) => path.startsWith('/v1/agents')), load]).toMatchObject([
      ['/v1/agents?limit=200', '/v1/agents?cursor=reviewer&limit=200'],
      {
        agents: {
          state: 'loaded',
          result: { ok: true, value: { agents: [{ id: 'reviewer' }, { id: 'planner' }] } },
        },
        projects: ['acme', 'web'],
      },
    ]);
  });

  test('says the agents did not load when a later page is refused', async () => {
    const { client } = routedClient((path) => {
      if (path.startsWith('/v1/runs')) return accepted(runPage);
      return path.includes('cursor=')
        ? refused
        : accepted({ agents: [summary], nextCursor: 'reviewer' });
    });
    const load = await loadAgents(client, now, 'UTC');
    expect(load.agents).toMatchObject({ state: 'loaded', result: { ok: false } });
  });

  test('offers no project to propose in when the run list is refused', async () => {
    const { client } = routedClient((path) =>
      path.startsWith('/v1/runs') ? refused : accepted({ agents: [summary], nextCursor: null }),
    );
    const load = await loadAgents(client, now, 'UTC');
    expect(load.projects).toEqual([]);
  });
});

const found = {
  memoryId: '0195f0a0-0000-7000-8000-0000000000e1',
  scope: 'acme',
  kind: 'fact',
  content: 'Use staging-eu-2 for the dry run.',
  status: 'active',
  score: 0.03,
};

describe('readMemory', () => {
  test('maps each found memory onto an entry, best first, with the next cursor', async () => {
    const { client, asked } = routedClient(() =>
      accepted({ memories: [found], nextCursor: '20', degraded: null }),
    );
    const page = await readMemory(client, 'staging', undefined);
    expect([asked, page]).toEqual([
      ['/v1/memories?q=staging&limit=20'],
      {
        ok: true,
        value: {
          results: {
            query: 'staging',
            entries: [
              {
                id: found.memoryId,
                content: found.content,
                kind: 'fact',
                project: 'acme',
                score: 0.03,
              },
            ],
            degraded: null,
          },
          nextCursor: '20',
        },
      },
    ]);
  });

  test('asks for the page after a cursor and keeps the words-only note', async () => {
    const { client, asked } = routedClient(() =>
      accepted({ memories: [], nextCursor: null, degraded: 'embedding_unavailable: error_x' }),
    );
    const page = await readMemory(client, 'staging', '20');
    expect([asked, page]).toMatchObject([
      ['/v1/memories?q=staging&cursor=20&limit=20'],
      { ok: true, value: { results: { degraded: 'embedding_unavailable: error_x' } } },
    ]);
  });

  test('passes the refusal on with its code', async () => {
    const { client } = routedClient(() => refused);
    const page = await readMemory(client, 'staging', undefined);
    expect(page).toMatchObject({ ok: false, error: { code: 'not_permitted' } });
  });
});

describe('searchedOf', () => {
  const results = { query: 'staging', entries: [], degraded: null };

  test('shows the results and keeps the next cursor', () => {
    expect(searchedOf({ ok: true, value: { results, nextCursor: '50' } })).toEqual({
      memory: { state: 'loaded', result: { ok: true, value: results } },
      next: '50',
    });
  });

  test('turns a refusal into its sentence with no next page', () => {
    const error: Refusal = { code: 'not_permitted', message: 'No.', fix: 'Ask an admin.' };
    expect(searchedOf({ ok: false, error })).toEqual({
      memory: { state: 'loaded', result: { ok: false, error: 'No. Ask an admin.' } },
      next: null,
    });
  });
});

describe('withPage', () => {
  const entry = { id: 'a', content: 'A', kind: 'fact', project: 'acme', score: 0.2 };
  const later = { ...entry, id: 'b', score: 0.1 };

  test('adds the next rows under the shown ones and keeps the first query', () => {
    expect(
      withPage(
        { query: 'staging', entries: [entry], degraded: 'lost' },
        { query: 'other', entries: [later], degraded: null },
      ),
    ).toEqual({ query: 'staging', entries: [entry, later], degraded: 'lost' });
  });

  test('takes the newest words-only note', () => {
    expect(
      withPage(
        { query: 'staging', entries: [], degraded: null },
        { query: 'staging', entries: [], degraded: 'lost' },
      ).degraded,
    ).toBe('lost');
  });
});

describe('captureMemory', () => {
  test('sends the capture and confirms', async () => {
    const { client, asked } = routedClient(() =>
      accepted({ memoryId: found.memoryId, status: 'proposed' }),
    );
    const outcome = await captureMemory(client, { project: 'acme', content: 'Use eu-2.' });
    expect([asked, outcome]).toEqual([['/v1/memories'], { ok: true }]);
  });

  test('shows the server sentence when the capture is refused', async () => {
    const { client } = routedClient(() => refused);
    const outcome = await captureMemory(client, { project: 'acme', content: 'Use eu-2.' });
    expect(outcome).toEqual({ ok: false, message: refused.body.error.message });
  });
});

describe('agentPageOf', () => {
  test('shows the definition, its skills marked built in or forced, and each session as a round named and linked by its run, never a piece of its id', () => {
    const detail: OutputOf<'agentsGet'> = {
      ...summary,
      skills: [
        { name: 'edgar', description: 'How Edgar works.', builtIn: true, forced: true },
        { name: 'house-rules', description: 'The house rules.', builtIn: false, forced: false },
      ],
      instructions: '# Reviewer\n\nRead the change.',
      sessions: [
        {
          sessionId: '0195f0a0-0000-7000-8000-0000000000d1',
          runId: '0195f0a0-0000-7000-8000-0000000000a1',
          ticket: '00000000-0000-4000-8000-000000000001',
          ticketKey: 'WEB-1',
          title: 'Fix the login page',
          runState: 'running',
          model: 'gpt-5',
          outcome: null,
          costCents: 71,
          openedAt: '2026-01-02T09:30:00Z',
        },
        {
          sessionId: '0195f0a0-0000-7000-8000-0000000000d2',
          runId: '0195f0a0-0000-7000-8000-0000000000a2',
          ticket: '',
          title: 'Move the billing job',
          runState: 'failed',
          model: 'gpt-5',
          outcome: 'budget_stopped',
          costCents: 62,
          openedAt: '2026-01-01T16:40:00Z',
        },
      ],
      nextCursor: null,
    };
    expect(agentPageOf(detail, now, 'UTC')).toEqual({
      kind: 'standing',
      id: 'reviewer',
      name: 'reviewer',
      file: 'agents/reviewer/AGENT.md',
      meta: [
        { text: 'agents/reviewer/AGENT.md', strong: true },
        { text: ' · runs on codex, gpt-5' },
        { text: ' · tools fs.read, fs.search' },
        { text: ' · memory: project recall, agent none' },
        { text: ' · sha256 0123456789ab' },
      ],
      description: 'Reviews each change.',
      metrics: [
        { label: 'Sessions, last 7 days', value: '4' },
        { label: 'Completed', value: '67%', suffix: '· of 3 ended' },
        { label: 'Cost, last 7 days', value: '$10.00' },
        { label: 'Per session', value: '$2.50', suffix: 'average' },
      ],
      instructions: '# Reviewer\n\nRead the change.',
      skills: [
        { name: 'edgar', description: 'How Edgar works.', used: 'Built in · forced' },
        { name: 'house-rules', description: 'The house rules.', used: 'Workspace' },
      ],
      skillsNote: '2, 1 forced by edgar.toml',
      rounds: [
        {
          key: '0195f0a0-0000-7000-8000-0000000000d1',
          state: 'running',
          ticket: 'WEB-1',
          href: '/runs/0195f0a0-0000-7000-8000-0000000000a1',
          title: 'Fix the login page',
          costCents: 71,
          approximate: true,
          detail: '09:30 · working',
        },
        {
          key: '0195f0a0-0000-7000-8000-0000000000d2',
          state: 'failed',
          ticket: 'Run',
          href: '/runs/0195f0a0-0000-7000-8000-0000000000a2',
          title: 'Move the billing job',
          costCents: 62,
          approximate: false,
          detail: 'Yesterday · stopped at its budget',
        },
      ],
    });
  });
});
