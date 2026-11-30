import {
  Changes,
  Checks,
  Diff,
  RunDetail,
  RunListItem,
  Timeline,
  Transcript,
} from '@edgar/contracts';
import { createClient } from '@edgar/contracts';
import type { z } from 'zod';

/**
 * A client on a fake edgard that answers each call by its path and query, and records each one asked for.
 * @param answer The body and status for a path and query.
 * @returns The client and the paths it asked for, in order.
 */
export function routedClient(
  answer: (path: string) => { readonly body: unknown; readonly status: number },
) {
  const asked: string[] = [];
  const send = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const path = `${url.pathname}${url.search}`;
    asked.push(path);
    const { body, status } = answer(path);
    return Response.json(body, { status });
  };
  const client = createClient({
    origin: 'http://edgard.test',
    fetch: Object.assign(send, { preconnect: fetch.preconnect }),
  });
  return { client, asked };
}

/**
 * Wraps a value as edgard's answer to a call it accepted.
 * @param value The value.
 * @returns The body and status.
 */
export function accepted(value: unknown) {
  return { body: { ok: true, value }, status: 200 };
}

/** Edgard's answer to a call it refused. */
export const refused = {
  body: { ok: false, error: { code: 'not_permitted', message: 'You may not read this.' } },
  status: 403,
};

/** The run every fixture belongs to. */
export const runId = '00000000-0000-4000-8000-000000000001';

/** The question and approval ids of the fixtures. */
export const questionId = '00000000-0000-4000-8000-000000000002';

/** The approval id of the fixtures. */
export const approvalId = '00000000-0000-4000-8000-000000000003';

/** A fixed moment the tests read clocks against. */
export const now = new Date('2026-11-28T10:00:00Z');

/**
 * Builds one run list row as edgard sends it.
 * @param overrides The fields that differ from a running run.
 * @returns The parsed row.
 */
export function listItem(overrides: Partial<z.input<typeof RunListItem>> = {}) {
  return RunListItem.parse({
    runId,
    version: 3,
    state: 'running',
    ticket: 'OCT-12',
    ...(overrides.ticket === undefined ? { ticketKey: 'OCT-12' } : {}),
    source: 'linear',
    title: 'Add the export button',
    detail: 'Working in Implement',
    needs: null,
    who: 'Lena Roy',
    project: 'example',
    stage: { current: 2, total: 4 },
    costCents: 412,
    budgetCents: null,
    elapsedSeconds: 754,
    createdAt: '2026-11-28T09:40:00Z',
    startedAt: '2026-11-28T09:41:00Z',
    finishedAt: null,
    ...overrides,
  });
}

/** The counts of a run list page that leaves them at nothing. */
const noCounts = { all: 0, queued: 0, running: 0, waiting: 0, failed: 0 } as const;

/**
 * Builds the body of one run list page as edgard sends it, its runs counted as the total.
 * @param runs The page's runs.
 * @param nextCursor The cursor of the page after it.
 * @returns The page's value.
 */
export function runPage(runs: readonly unknown[], nextCursor: string | null = null) {
  return { runs, nextCursor, total: runs.length, counts: noCounts, projects: [] };
}

/**
 * Builds one run with its header fields.
 * @param overrides The fields that differ from a running run.
 * @returns The parsed run.
 */
export function detail(overrides: Partial<z.input<typeof RunDetail>> = {}) {
  return RunDetail.parse({
    ...listItem(overrides.ticket === undefined ? {} : { ticket: overrides.ticket }),
    workflow: 'feature',
    createdAt: '2026-11-28T09:40:00Z',
    startedAt: '2026-11-28T09:41:00Z',
    finishedAt: null,
    failure: null,
    retryOf: null,
    question: null,
    approval: null,
    ...overrides,
  });
}

/**
 * Builds a timeline of three stages: done, the given state, and not started.
 * @param state The second stage's state.
 * @returns The parsed timeline.
 */
export function timeline(state: 'live' | 'failed' | 'waiting' | 'done' = 'live') {
  return Timeline.parse({
    now: 300,
    stages: [
      {
        id: 'plan',
        label: 'Plan',
        state: 'done',
        number: 1,
        span: { start: 0, end: 60 },
        steps: [
          {
            id: 'plan-model',
            label: 'Read the ticket',
            state: 'done',
            kind: 'model',
            span: { start: 0, end: 60 },
          },
        ],
      },
      {
        id: 'implement',
        label: 'Implement',
        state,
        number: 2,
        span: { start: 60, end: 300 },
        steps: [
          {
            id: 'implement-tool',
            label: 'Run the tests',
            state,
            kind: 'tool',
            span: { start: 60, end: 300 },
          },
        ],
      },
      { id: 'review', label: 'Review', state: 'todo', number: 3, steps: [] },
    ],
  });
}

/** The last two stages of a card.to-pr run that opened its pull request, was merged and ended, as the server labels them. */
export const cardTimeline = Timeline.parse({
  now: 120,
  stages: [
    {
      id: 'stage-7',
      label: 'Pull request',
      state: 'done',
      number: 7,
      span: { start: 0, end: 70 },
      steps: [
        { id: 'draft', label: 'draft', state: 'done', kind: 'tool', span: { start: 0, end: 60 } },
        {
          id: 'opened',
          label: 'opened',
          state: 'done',
          kind: 'tool',
          span: { start: 60, end: 70 },
        },
      ],
    },
    {
      id: 'stage-9',
      label: 'Merge',
      state: 'done',
      number: 9,
      span: { start: 100, end: 120 },
      steps: [
        {
          id: 'merged',
          label: 'merged',
          state: 'done',
          kind: 'tool',
          span: { start: 100, end: 110 },
        },
        {
          id: 'ended',
          label: 'ended',
          state: 'done',
          kind: 'tool',
          span: { start: 110, end: 120 },
        },
      ],
    },
  ],
});

/** Checks with one failure and two passes. */
export const checks = Checks.parse({
  failed: [{ id: 'unit', name: 'Unit tests', durationSeconds: 41, error: 'expected 2, got 3' }],
  passed: [
    { id: 'lint', name: 'Lint', durationSeconds: 9 },
    { id: 'types', name: 'Types', durationSeconds: 12 },
  ],
});

/** Two changed files. */
export const changes = Changes.parse({
  truncated: false,
  files: [
    { path: 'src/export.ts', added: 30, removed: 4 },
    { path: 'src/button.tsx', added: 12, removed: 0 },
  ],
});

/** The diff of the first changed file. */
export const diff = Diff.parse({
  path: 'src/export.ts',
  truncated: false,
  lines: [
    { kind: 'context', number: 1, text: 'import { a } from "./a";' },
    { kind: 'add', number: 2, text: 'export const b = 2;' },
  ],
});

/** One model turn. */
export const transcript = Transcript.parse({
  turns: [
    {
      truncated: false,
      id: 'turn-1',
      kind: 'model',
      who: 'Claude Code',
      stage: 'Implement',
      text: 'I added the button.',
      at: '2026-11-28T09:45:00Z',
    },
  ],
  nextCursor: null,
});
