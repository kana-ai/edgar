import { routes } from '@edgar/contracts';
import { microUsd } from '@edgar/core';
import { describe, expect, test } from 'bun:test';
import {
  cents,
  currentStep,
  failureText,
  listItem,
  pullUrlOf,
  runDetail,
  secondsBetween,
} from '../../src/handlers/runs';
import { runRecord } from './seed';

const now = new Date('2026-01-01T10:05:10Z');

const steps = [
  { stage: 0, name: 'plan', status: 'succeeded' },
  { stage: 1, name: 'build', status: 'running' },
  { stage: 2, name: 'review', status: 'pending' },
] as const;

describe('listItem', () => {
  test('maps a running run to a row the route accepts', () => {
    const item = listItem({ run: runRecord(), project: 'web', requester: null, steps }, now);
    expect(
      routes.runsList.output.parse({
        runs: [item],
        nextCursor: null,
        total: 1,
        counts: { all: 1, queued: 0, running: 1, waiting: 0, failed: 0 },
        projects: ['web'],
      }).runs[0],
    ).toEqual({
      runId: '0195f0a0-0000-7000-8000-0000000000a1',
      version: 7,
      state: 'running',
      ticket: 'WEB-1',
      title: 'Fix the login page',
      detail: 'build',
      needs: null,
      who: 'feeder:card-1',
      project: 'web',
      stage: { current: 2, total: 3 },
      costCents: 123,
      budgetCents: 1200,
      elapsedSeconds: 300,
      createdAt: '2026-01-01T10:00:00.000Z',
      startedAt: '2026-01-01T10:00:10.000Z',
      finishedAt: null,
    });
  });

  test('shows no budget for a run whose money is not capped', () => {
    const run = runRecord({ budget_micro_usd: microUsd.parse(Number.MAX_SAFE_INTEGER) });
    expect(listItem({ run, project: 'web', requester: null, steps }, now).budgetCents).toBeNull();
  });

  test('says a person wait needs a question and names the requester', () => {
    const run = runRecord({
      status: 'waiting',
      waiting_on: 'person',
      wake_at: now,
      ticket: null,
    });
    const item = listItem({ run, project: 'web', requester: 'Ada', steps: [] }, now);
    expect([item.needs, item.who, item.ticket, item.stage]).toEqual([
      'question',
      'Ada',
      '',
      { current: 0, total: 0 },
    ]);
  });

  test('prefers the park reason, then the failure, as the detail', () => {
    const parked = runRecord({ status: 'parked', park_reason: 'Budget spent' });
    const failed = runRecord({ failure: { code: 'error_x', message: 'Checks failed' } });
    expect([
      listItem({ run: parked, project: 'web', requester: null, steps }, now).detail,
      listItem({ run: failed, project: 'web', requester: null, steps }, now).detail,
    ]).toEqual(['Budget spent', 'Checks failed']);
  });

  test('links the ticket to the page its tracker stored, over https only', () => {
    const linked = runRecord({ input: { item: { url: 'https://linear.app/acme/issue/WEB-1' } } });
    const scripted = runRecord({ input: { item: { url: 'javascript:alert(1)' } } });
    expect(
      [linked, scripted, runRecord()].map(
        (run) => listItem({ run, project: 'web', requester: null, steps }, now).ticketUrl,
      ),
    ).toEqual(['https://linear.app/acme/issue/WEB-1', undefined, undefined]);
  });

  test("names the ticket by the card's short key, such as ENG-412, when the run kept one", () => {
    const keyed = runRecord({
      ticket: '00000000-0000-4000-8000-000000000412',
      input: { item: { key: 'ENG-412', url: 'https://linear.app/acme/issue/ENG-412' } },
    });
    const unkeyed = runRecord({
      input: { item: { url: 'https://linear.app/acme/issue/ENG-412' } },
    });
    const [first, second] = [keyed, unkeyed].map((run) =>
      listItem({ run, project: 'web', requester: null, steps }, now),
    );
    expect([first?.ticket, first?.ticketKey]).toEqual([
      '00000000-0000-4000-8000-000000000412',
      'ENG-412',
    ]);
    expect(second).not.toHaveProperty('ticketKey');
  });

  test('counts elapsed time to the finish of a finished run', () => {
    const run = runRecord({ status: 'succeeded', finished_at: new Date('2026-01-01T10:01:10Z') });
    expect(listItem({ run, project: 'web', requester: null, steps }, now).elapsedSeconds).toBe(60);
  });
});

describe('runDetail', () => {
  test('adds the header facts and passes the route schema', () => {
    const run = runRecord({ status: 'failed', failure: { message: 'Tests failed' } });
    const detail = routes.runsGet.output.parse(
      runDetail({ run, project: 'web', requester: null, steps }, now),
    );
    expect(detail).toMatchObject({
      workflow: 'card.flow',
      createdAt: '2026-01-01T10:00:00.000Z',
      startedAt: '2026-01-01T10:00:10.000Z',
      finishedAt: null,
      failure: 'Tests failed',
      retryOf: null,
      question: null,
      approval: null,
    });
  });
});

describe('pull request', () => {
  test('carries the pull request the run opened onto the run page header', () => {
    const url = 'https://github.com/acme/web/pull/7';
    const facts = { run: runRecord(), project: 'web', requester: null, steps };
    expect(routes.runsGet.output.parse(runDetail(facts, now, null, url)).pullUrl).toBe(url);
  });

  test('reads the pull request address a draft step stored, over https only', () => {
    expect([
      pullUrlOf({ pull: { url: 'https://github.com/acme/web/pull/7', number: 7 } }),
      pullUrlOf({ pull: { url: 'javascript:alert(1)' } }),
      pullUrlOf({ branch: 'edgar/web-1' }),
      pullUrlOf(null),
    ]).toEqual(['https://github.com/acme/web/pull/7', undefined, undefined, undefined]);
  });
});

describe('helpers', () => {
  test('rounds micro-dollars down to cents', () => {
    expect([cents(9_999), cents(10_000), cents(0)]).toEqual([0, 1, 0]);
  });

  test('counts no seconds without a start and never below zero', () => {
    expect([secondsBetween(null, now), secondsBetween(now, new Date(0))]).toEqual([0, 0]);
  });

  test('reads a failure message, else its code, else nothing', () => {
    expect([
      failureText({ message: 'boom', code: 'error_x' }),
      failureText({ code: 'error_x' }),
      failureText(['message']),
      failureText('message'),
      failureText(null),
    ]).toEqual(['boom', 'error_x', null, null, null]);
  });

  test('finds the first step not done, else the last', () => {
    expect([
      currentStep(steps)?.name,
      currentStep([{ stage: 0, name: 'done', status: 'succeeded' }])?.name,
      currentStep([]),
    ]).toEqual(['build', 'done', undefined]);
  });
});
