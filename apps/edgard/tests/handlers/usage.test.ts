import { routes } from '@edgar/contracts';
import { describe, expect, test } from 'bun:test';
import { usageOf, type UsageCell } from '../../src/handlers/usage';

const first = '0195f0a0-0000-7000-8000-0000000000a1';
const second = '0195f0a0-0000-7000-8000-0000000000a2';

const page = { limit: 50 };

const cells: readonly UsageCell[] = [
  {
    day: '2026-01-01',
    project: 'web',
    agent: 'coder',
    runtime: 'claude-code',
    run: first,
    step: 'plan',
    model: 'sonnet',
    microUsd: 15_000,
    inputTokens: 100,
    outputTokens: 10,
  },
  {
    day: '2026-01-02',
    project: 'api',
    agent: null,
    runtime: 'codex',
    run: second,
    step: 'implement',
    model: 'gpt-5',
    microUsd: 7_000,
    inputTokens: 40,
    outputTokens: 4,
  },
  {
    day: '2026-01-02',
    project: 'web',
    agent: 'coder',
    runtime: 'codex',
    run: first,
    step: 'implement',
    model: 'gpt-5',
    microUsd: 9_000,
    inputTokens: 60,
    outputTokens: 6,
  },
];

describe('usageOf', () => {
  test('groups by day without a project, counts its runs, runtimes and steps, and rounds the total once', () => {
    expect(routes.usage.output.parse(usageOf(cells, 'day', page))).toEqual({
      rows: [
        {
          key: '2026-01-01',
          project: null,
          cents: 1,
          inputTokens: 100,
          outputTokens: 10,
          runs: 1,
          runtimes: ['claude-code'],
          steps: ['plan'],
          costliestStep: { name: 'plan', cents: 1 },
        },
        {
          key: '2026-01-02',
          project: null,
          cents: 1,
          inputTokens: 100,
          outputTokens: 10,
          runs: 2,
          runtimes: ['codex'],
          steps: ['implement'],
          costliestStep: { name: 'implement', cents: 1 },
        },
      ],
      count: 2,
      totalCents: 3,
      nextCursor: null,
    });
  });

  test('groups by project with the project set', () => {
    expect(
      usageOf(cells, 'project', page).rows.map((row) => [row.key, row.project, row.cents]),
    ).toEqual([
      ['api', 'api', 0],
      ['web', 'web', 2],
    ]);
  });

  test('groups by agent within each project, spend without one apart', () => {
    expect(usageOf(cells, 'agent', page).rows.map((row) => [row.key, row.project])).toEqual([
      ['(no agent)', 'api'],
      ['coder', 'web'],
    ]);
  });

  test('groups by runtime', () => {
    expect(usageOf(cells, 'runtime', page).rows.map((row) => [row.key, row.inputTokens])).toEqual([
      ['claude-code', 100],
      ['codex', 100],
    ]);
  });

  test('groups by run with its project, the costliest first', () => {
    expect(
      usageOf(cells, 'run', page).rows.map((row) => [row.key, row.project, row.cents, row.steps]),
    ).toEqual([
      [first, 'web', 2, ['implement', 'plan']],
      [second, 'api', 0, ['implement']],
    ]);
  });

  test("names each run's costliest step, and of two that spent the same, the first by name", () => {
    const even = cells.map((cell) => ({ ...cell, microUsd: 5_000 }));
    expect([
      usageOf(cells, 'run', page).rows.map((row) => row.costliestStep),
      usageOf(even, 'run', page).rows.map((row) => row.costliestStep?.name),
    ]).toEqual([
      [
        { name: 'plan', cents: 1 },
        { name: 'implement', cents: 0 },
      ],
      ['implement', 'implement'],
    ]);
  });

  test('groups by step and by model, each with the runs and runtimes that spent in it', () => {
    const pick = (by: 'step' | 'model') =>
      usageOf(cells, by, page).rows.map((row) => [row.key, row.runs, row.runtimes, row.steps]);
    expect([pick('step'), pick('model')]).toEqual([
      [
        ['implement', 2, ['codex'], ['implement']],
        ['plan', 1, ['claude-code'], ['plan']],
      ],
      [
        ['gpt-5', 2, ['codex'], ['implement']],
        ['sonnet', 1, ['claude-code'], ['plan']],
      ],
    ]);
  });

  test('answers an empty window with no rows', () => {
    expect(usageOf([], 'day', page)).toEqual({
      rows: [],
      count: 0,
      totalCents: 0,
      nextCursor: null,
    });
  });

  test('pages by name: the second page starts after the first and ends the list', () => {
    const one = usageOf(cells, 'step', { limit: 1 });
    const two = usageOf(cells, 'step', { limit: 1, cursor: one.nextCursor ?? '' });
    expect([
      one.rows.map((row) => row.key),
      one.nextCursor,
      two.rows.map((row) => row.key),
      two.nextCursor,
      two.count,
    ]).toEqual([['implement'], 'implement ', ['plan'], null, 2]);
  });

  test('pages runs by spend, the costliest first, with the window total on every page', () => {
    const one = usageOf(cells, 'run', { limit: 1 });
    const two = usageOf(cells, 'run', { limit: 1, cursor: one.nextCursor ?? '' });
    expect([
      one.rows.map((row) => row.key),
      two.rows.map((row) => row.key),
      two.nextCursor,
      two.totalCents,
    ]).toEqual([[first], [second], null, 3]);
  });
});
