import { routes } from '@edgar/contracts';
import { microUsd } from '@edgar/core';
import { deploySignal } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { cents, currentStep, failureText, secondsBetween } from '../../src/handlers/format';
import { listItem, outcomeOf, pullUrlOf, runDetail } from '../../src/handlers/view';
import { runRecord } from './seed';

const now = new Date('2026-01-01T10:05:10Z');

const steps = [
  { stage: 0, name: 'plan', status: 'succeeded' },
  { stage: 1, name: 'build', status: 'running' },
  { stage: 2, name: 'review', status: 'pending' },
] as const;

describe('listItem', () => {
  test('maps a running run to a row the route accepts', () => {
    const item = listItem({ run: runRecord(), project: 'web', requester: null, steps }, now, true);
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
      source: 'feeder',
    });
  });

  test('shows no budget for a run whose money is not capped', () => {
    const run = runRecord({ budget_micro_usd: microUsd.parse(Number.MAX_SAFE_INTEGER) });
    expect(
      listItem({ run, project: 'web', requester: null, steps }, now, true).budgetCents,
    ).toBeNull();
  });

  test('shows a reader who may not see costs no spend and no cap, and an Admin both', () => {
    const facts = { run: runRecord(), project: 'web', requester: null, steps };
    const hidden = listItem(facts, now, false);
    const shown = listItem(facts, now, true);
    expect([hidden.costCents, hidden.budgetCents, shown.costCents, shown.budgetCents]).toEqual([
      null,
      null,
      123,
      1200,
    ]);
  });

  test('says a person wait needs a question and names the requester', () => {
    const run = runRecord({
      status: 'waiting',
      waiting_on: 'person',
      wake_at: now,
      ticket: null,
    });
    const item = listItem({ run, project: 'web', requester: 'Ada', steps: [] }, now, true);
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
      listItem({ run: parked, project: 'web', requester: null, steps }, now, true).detail,
      listItem({ run: failed, project: 'web', requester: null, steps }, now, true).detail,
    ]).toEqual(['Budget spent', 'Checks failed']);
  });

  test('links the ticket to the page its tracker stored, over https only', () => {
    const linked = runRecord({ input: { item: { url: 'https://linear.app/acme/issue/WEB-1' } } });
    const scripted = runRecord({ input: { item: { url: 'javascript:alert(1)' } } });
    expect(
      [linked, scripted, runRecord()].map(
        (run) => listItem({ run, project: 'web', requester: null, steps }, now, true).ticketUrl,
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
      listItem({ run, project: 'web', requester: null, steps }, now, true),
    );
    expect([first?.ticket, first?.ticketKey]).toEqual([
      '00000000-0000-4000-8000-000000000412',
      'ENG-412',
    ]);
    expect(second).not.toHaveProperty('ticketKey');
  });

  test("takes the card's key and page from another run of the ticket when the run kept none, and keeps its own first", () => {
    const card = { key: 'ENG-7', url: 'https://linear.app/acme/issue/ENG-7' };
    const revision = listItem(
      { run: runRecord(), project: 'web', requester: null, steps, card, revision: 2 },
      now,
      true,
    );
    const own = listItem(
      {
        run: runRecord({
          input: { item: { key: 'ENG-412', url: 'https://linear.app/acme/issue/ENG-412' } },
        }),
        project: 'web',
        requester: null,
        steps,
        card,
      },
      now,
      true,
    );
    expect([revision.ticketKey, revision.ticketUrl, revision.revision]).toEqual([
      'ENG-7',
      card.url,
      2,
    ]);
    expect([own.ticketKey, own.ticketUrl, own.revision]).toEqual([
      'ENG-412',
      'https://linear.app/acme/issue/ENG-412',
      undefined,
    ]);
  });

  test('names and links the ticket by the card Edgar filed for a machine-written item, over https only', () => {
    const item = { key: 'prod:05d61afc65ba', url: 'https://logs.example.com/day' };
    const [filed, scripted] = ['https://linear.app/acme/issue/EDG-12', 'javascript:alert(1)'].map(
      (url) =>
        listItem(
          {
            run: runRecord({ input: { item }, settings: { filed: { key: 'EDG-12', url } } }),
            project: 'web',
            requester: null,
            steps,
          },
          now,
          true,
        ),
    );
    expect([filed?.ticketKey, filed?.ticketUrl]).toEqual([
      'EDG-12',
      'https://linear.app/acme/issue/EDG-12',
    ]);
    expect([scripted?.ticketKey, scripted?.ticketUrl]).toEqual(['EDG-12', undefined]);
  });

  test("never links a machine-written item's own page before its card is filed, and names it by its key", () => {
    const item = { key: 'prod:05d61afc65ba', url: 'https://logs.example.com/day' };
    const row = listItem(
      {
        run: runRecord({ input: { item }, settings: { source: 'logs' } }),
        project: 'web',
        requester: null,
        steps,
      },
      now,
      true,
    );
    expect([row.ticketKey, row.ticketUrl]).toEqual([item.key, undefined]);
  });

  test('names what started the run by the first word of its trigger key, else nothing', () => {
    const [retry, bare] = ['retry:run-1:4:0', 'no-prefix'].map(
      (trigger_key) =>
        listItem(
          { run: runRecord({ trigger_key }), project: 'web', requester: null, steps },
          now,
          true,
        ).source,
    );
    expect([retry, bare]).toEqual(['retry', '']);
  });

  test('counts elapsed time to the finish of a finished run', () => {
    const run = runRecord({ status: 'succeeded', finished_at: new Date('2026-01-01T10:01:10Z') });
    expect(
      listItem({ run, project: 'web', requester: null, steps }, now, true).elapsedSeconds,
    ).toBe(60);
  });
});

describe('runDetail', () => {
  test('adds the header facts and passes the route schema', () => {
    const run = runRecord({ status: 'failed', failure: { message: 'Tests failed' } });
    const detail = routes.runsGet.output.parse(
      runDetail({ run, project: 'web', requester: null, steps }, now, true),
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
    expect(detail.failureCode).toBeUndefined();
  });

  test('shows a reader who may not see costs no spend and no cap on the run page', () => {
    const facts = { run: runRecord(), project: 'web', requester: null, steps };
    const hidden = routes.runsGet.output.parse(runDetail(facts, now, false));
    const shown = routes.runsGet.output.parse(runDetail(facts, now, true));
    expect([hidden.costCents, hidden.budgetCents, shown.costCents, shown.budgetCents]).toEqual([
      null,
      null,
      123,
      1200,
    ]);
  });

  test('carries the code of the problem that ended the run, when it is a problem code', () => {
    const declined = runRecord({
      status: 'cancelled',
      failure: {
        code: 'error_flow_declined',
        message: 'Edgar declined the card at triage: a duplicate',
      },
    });
    const odd = runRecord({ status: 'failed', failure: { code: 'Checks Failed' } });
    expect(
      [declined, odd].map(
        (run) =>
          routes.runsGet.output.parse(
            runDetail({ run, project: 'web', requester: null, steps }, now, true),
          ).failureCode,
      ),
    ).toEqual(['error_flow_declined', undefined]);
  });
});

describe('pull request', () => {
  test('carries the pull request the run opened onto its row and the run page header', () => {
    const pullUrl = 'https://github.com/acme/web/pull/7';
    const facts = { run: runRecord(), project: 'web', requester: null, steps, pullUrl };
    expect([
      routes.runsGet.output.parse(runDetail(facts, now, true)).pullUrl,
      listItem(facts, now, true).pullUrl,
    ]).toEqual([pullUrl, pullUrl]);
  });

  test('reads the pull request address a draft step stored, or a run that only asked for a review handed on, over https only', () => {
    expect([
      pullUrlOf({ pull: { url: 'https://github.com/acme/web/pull/7', number: 7 } }),
      pullUrlOf({ handed: { link: 'https://github.com/acme/web/pull/9' } }),
      pullUrlOf({ pull: { url: 'javascript:alert(1)' } }),
      pullUrlOf({ handed: { link: 'javascript:alert(1)' } }),
      pullUrlOf({ branch: 'edgar/web-1' }),
      pullUrlOf(null),
    ]).toEqual([
      'https://github.com/acme/web/pull/7',
      'https://github.com/acme/web/pull/9',
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe('outcome', () => {
  const base = { project: 'web', requester: null, steps };
  const finished = new Date('2026-01-01T10:04:00Z');

  test('says what became of the pull request first, then a declined card, an open pull request and a newer revision', () => {
    const reviewing = runRecord({
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: 'pull.closed',
    });
    const declined = runRecord({
      status: 'cancelled',
      finished_at: finished,
      failure: { code: 'error_flow_declined', message: 'a duplicate' },
    });
    const answered = runRecord({
      status: 'cancelled',
      finished_at: finished,
      failure: { code: 'error_flow_read_only', message: 'answered without pushing' },
    });
    const refused = runRecord({
      status: 'failed',
      finished_at: finished,
      failure: { code: 'error_flow_read_only', message: 'refused for an outside author' },
    });
    const done = runRecord({ status: 'succeeded', finished_at: finished });
    const deploying = runRecord({
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: deploySignal,
    });
    expect(outcomeOf({ ...base, run: deploying, pullEnd: 'merged' })).toBe('deploying');
    expect([outcomeOf({ ...base, run: answered }), outcomeOf({ ...base, run: refused })]).toEqual([
      'declined',
      undefined,
    ]);
    expect([
      outcomeOf({ ...base, run: reviewing, pullEnd: 'merged', replaced: true }),
      outcomeOf({ ...base, run: reviewing, pullEnd: 'closed' }),
      outcomeOf({ ...base, run: declined, replaced: true }),
      outcomeOf({ ...base, run: reviewing, replaced: true }),
      outcomeOf({ ...base, run: done, replaced: true }),
      outcomeOf({ ...base, run: done, replaced: false }),
      outcomeOf({ ...base, run: runRecord(), replaced: true }),
    ]).toEqual(['merged', 'closed', 'declined', 'review', 'replaced', undefined, undefined]);
  });

  test('names the step a failed or declined run stopped at, and no step for a run that goes on', () => {
    const failed = runRecord({ status: 'failed', finished_at: finished });
    const declined = runRecord({
      status: 'cancelled',
      finished_at: finished,
      failure: { code: 'error_flow_declined' },
    });
    expect(
      [failed, declined, runRecord()].map((run) => listItem({ ...base, run }, now, true).stoppedAt),
    ).toEqual(['build', 'build', undefined]);
  });

  test('names the step a declined card jumped from to its end, and the stage of that step, not the end', () => {
    const declined = runRecord({
      status: 'cancelled',
      finished_at: finished,
      failure: { code: 'error_flow_declined' },
    });
    const jumped = [
      { stage: 0, name: 'triage', status: 'succeeded' },
      { stage: 4, name: 'ended', status: 'succeeded' },
    ] as const;
    const done = runRecord({ status: 'succeeded', finished_at: finished });
    const declinedItem = listItem({ ...base, steps: jumped, run: declined }, now, true);
    const doneItem = listItem({ ...base, steps: jumped, run: done }, now, true);
    expect([declinedItem.stoppedAt, declinedItem.stage.current, doneItem.stage.current]).toEqual([
      'triage',
      1,
      5,
    ]);
  });

  test('says since when a run waits on a person or on its merge, and not for other waits', () => {
    const since = new Date('2026-01-01T10:02:00Z');
    const waiting = [
      { stage: 0, name: 'plan', status: 'succeeded', started_at: null },
      { stage: 1, name: 'ask', status: 'waiting', started_at: since },
    ] as const;
    const person = runRecord({ status: 'waiting', waiting_on: 'person' });
    const merge = runRecord({
      status: 'waiting',
      waiting_on: 'signal',
      wait_signal: 'pull.closed',
    });
    const timer = runRecord({ status: 'waiting', waiting_on: 'time' });
    expect(
      [person, merge, timer].map(
        (run) => listItem({ ...base, run, steps: waiting }, now, true).waitingSince,
      ),
    ).toEqual(['2026-01-01T10:02:00.000Z', '2026-01-01T10:02:00.000Z', undefined]);
  });

  test('names whose request the card is, when the run kept a name', () => {
    const asked = runRecord({ input: { item: { requestedBy: { name: 'Lena Ortiz' } } } });
    const blank = runRecord({ input: { item: { requestedBy: { name: '  ' } } } });
    expect(
      [asked, blank, runRecord()].map((run) => listItem({ ...base, run }, now, true).onBehalf),
    ).toEqual(['Lena Ortiz', undefined, undefined]);
  });

  test('names the person the card belongs to, when the run kept a name', () => {
    const held = runRecord({ input: { item: { owner: { name: 'Ana Ruiz', role: 'assignee' } } } });
    const blank = runRecord({ input: { item: { owner: { name: ' ', role: 'creator' } } } });
    expect(
      [held, blank, runRecord()].map((run) => listItem({ ...base, run }, now, true).ticketOwner),
    ).toEqual([{ name: 'Ana Ruiz', role: 'assignee' }, undefined, undefined]);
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
