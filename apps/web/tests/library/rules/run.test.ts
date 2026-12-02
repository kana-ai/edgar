import { describe, expect, test } from 'bun:test';
import { Changes, Checks, Screenshots, StepDetail, Timeline, Transcript } from '@edgar/contracts';
import {
  allTurns,
  logClockOf,
  logStagesOf,
  outputBlocksOf,
  pageOf,
  readOnly,
  readFrom,
  readPages,
  requestsOf,
  rootTrimmer,
  tookOf,
  type TurnsRead,
  withPage,
} from '#web/library/rules/run';
import {
  cardTimeline,
  changes,
  checks,
  detail,
  diff,
  runId,
  timeline,
  transcript,
} from '#tests/fixtures/runs';

const parts = {
  detail: detail(),
  timeline: timeline(),
  checks,
  changes,
  diffs: [diff],
  transcript,
};

describe('pageOf', () => {
  test('a running run can be stopped and draws the now line', () => {
    const page = pageOf(parts, 'UTC');
    expect(page.id).toBe(runId);
    expect(page.actions).toEqual(['stop', 'share']);
    expect(page.now).toBe(300);
    expect(page.stages.map((stage) => stage.id)).toEqual(['plan', 'implement', 'review']);
    expect(page.queue).toBeUndefined();
  });

  test('a failed run offers a retry from the stage that failed first, and says why in its panel', () => {
    const page = pageOf(
      {
        ...parts,
        detail: detail({ state: 'failed', failure: 'The unit tests failed.' }),
        timeline: timeline('failed'),
      },
      'UTC',
    );
    expect(page.actions).toEqual(['retry', 'share']);
    expect(page.now).toBeUndefined();
    expect(page.retry?.[0]).toMatchObject({ stage: 2, recommended: true });
    expect(page.retry?.map((choice) => choice.stage)).toEqual([2, 1, 3]);
    expect(page.steps['implement']?.blocks).toEqual([
      { kind: 'text', lead: 'Why it failed:', text: 'The unit tests failed.' },
    ]);
  });

  test('a failed run with no failed stage says why on the last stage', () => {
    const page = pageOf(
      {
        ...parts,
        detail: detail({ state: 'failed', failure: 'The stored input did not match.' }),
        timeline: timeline('done'),
      },
      'UTC',
    );
    expect(page.steps['review']?.blocks).toEqual([
      { kind: 'text', lead: 'Why it failed:', text: 'The stored input did not match.' },
    ]);
    expect(page.steps['review']?.status).toEqual({ state: 'failed' });
  });

  test('a run Edgar declined reads declined, and says why in amber', () => {
    const page = pageOf(
      {
        ...parts,
        detail: detail({
          state: 'cancelled',
          failure: 'Edgar declined the card at triage: it repeats OCT-11.',
          failureCode: 'error_flow_declined',
        }),
        timeline: timeline('done'),
      },
      'UTC',
    );
    expect([page.status, page.steps['review']]).toMatchObject([
      { state: 'declined' },
      {
        tile: { tone: 'wait' },
        status: { state: 'declined' },
        blocks: [
          {
            kind: 'text',
            lead: 'Why it was declined:',
            text: 'Edgar declined the card at triage: it repeats OCT-11.',
          },
        ],
      },
    ]);
  });

  test('a run a person decided needs no change reads stopped, never declined or failed, and says why', () => {
    const failure = 'Nothing to change, as a person decided: the alert is dismissed.';
    const page = pageOf(
      {
        ...parts,
        detail: detail({ state: 'cancelled', failure, failureCode: 'error_flow_decided' }),
        timeline: timeline('done'),
      },
      'UTC',
    );
    expect([page.status, page.steps['review']]).toMatchObject([
      { state: 'cancelled' },
      {
        tile: { tone: 'wait' },
        status: { state: 'cancelled' },
        blocks: [{ kind: 'text', lead: 'Why it stopped:', text: failure }],
      },
    ]);
  });

  test('a run declined early opens on the stage it stopped in and counts its stage there', () => {
    const page = pageOf(
      {
        ...parts,
        detail: detail({
          state: 'cancelled',
          failure: 'Edgar declined the card: it repeats OCT-11.',
          failureCode: 'error_flow_declined',
          stoppedAt: 'plan',
          stage: { current: 3, total: 3 },
        }),
        timeline: timeline('done'),
      },
      'UTC',
    );
    expect([
      Object.keys(page.steps),
      page.metrics.find((metric) => metric.label === 'Stage'),
    ]).toMatchObject([['plan'], { value: '1 of 3' }]);
  });

  test('a queued run shows its place in line instead of tabs', () => {
    const page = pageOf({ ...parts, detail: detail({ state: 'pending' }) }, 'UTC');
    expect(page.actions).toEqual(['cancel', 'share']);
    expect(page.queue?.stages.names).toEqual(['Plan', 'Implement', 'Review']);
  });

  test('metrics carry cost against the budget, changes, and failed checks in the bad tone', () => {
    const page = pageOf({ ...parts, detail: detail({ budgetCents: 1000 }) }, 'UTC');
    expect(page.metrics).toContainEqual({
      label: 'Est. cost',
      value: '$4.12',
      suffix: 'of $10.00',
    });
    expect(page.metrics).toContainEqual({
      label: 'Changes',
      changes: { added: 42, removed: 4, files: 2 },
    });
    expect(page.metrics).toContainEqual({ label: 'Checks', value: '2 of 3 passed', tone: 'bad' });
    expect(pageOf(parts, 'UTC').metrics).toContainEqual({ label: 'Est. cost', value: '$4.12' });
  });

  test('metrics carry no cost for a person who may not see costs', () => {
    const page = pageOf(
      { ...parts, detail: detail({ costCents: null, budgetCents: null }) },
      'UTC',
    );
    expect(page.metrics.map((metric) => metric.label)).not.toContain('Est. cost');
  });

  test('changes keep the lines of each fetched diff; a file without a diff loads its lines when opened', () => {
    const page = pageOf(parts, 'UTC');
    expect(page.counts.changes).toBe('2');
    expect(page.counts.checks).toBe('1 failed');
    expect(page.changes?.lines['src/export.ts']).toHaveLength(2);
    expect(page.changes?.lines['src/button.tsx']).toBeUndefined();
    expect(page.changes?.note).toBeUndefined();
  });

  test('transcript times are clocks with seconds in the zone', () => {
    const page = pageOf(parts, 'Europe/Paris');
    expect(page.transcript?.turns[0]).toMatchObject({
      id: 'turn-1',
      time: '10:45:00',
      who: 'Claude Code',
    });
  });

  test("transcript paths read from the repository's root, not the run's checkout folder", () => {
    const tool = {
      truncated: false,
      id: 'turn-3',
      kind: 'tool',
      who: 'read_file',
      stage: 'Implement',
      text: `/srv/edgar/slots/${runId}/src/export.ts:12 ok`,
      at: '2026-11-28T09:46:07Z',
      summary: `/srv/edgar/slots/${runId}/src/export.ts`,
    };
    const page = pageOf(
      { ...parts, transcript: Transcript.parse({ ...transcript, turns: [tool] }) },
      'UTC',
    );
    expect(page.transcript?.turns[0]).toMatchObject({
      text: 'src/export.ts:12 ok',
      summary: 'src/export.ts',
      time: '09:46:07',
    });
  });

  test('a tool turn says it failed, how long it ran and what it worked on; a model turn says none of it', () => {
    const tool = {
      truncated: false,
      id: 'turn-2',
      kind: 'tool',
      who: 'bash',
      stage: 'Implement',
      text: 'bun test · 1 failed',
      at: '2026-11-28T09:46:00Z',
      outcome: 'error',
      durationMs: 1420,
      summary: 'bun test',
    };
    const withTool = Transcript.parse({ ...transcript, turns: [...transcript.turns, tool] });
    const turns = pageOf({ ...parts, transcript: withTool }, 'UTC').transcript?.turns ?? [];
    expect(turns.map(({ outcome, took, summary }) => ({ outcome, took, summary }))).toEqual([
      { outcome: undefined, took: undefined, summary: undefined },
      { outcome: 'failed', took: '1.4s', summary: 'bun test' },
    ]);
  });

  test('a tool call reads in milliseconds, then tenths of a second, then the run clock', () => {
    expect([320, 1420, 12_000, 125_000].map(tookOf)).toEqual(['320ms', '1.4s', '12s', '2m 05s']);
  });

  test('a transcript with later turns leaves them to Load more, with no note', () => {
    const later = Transcript.parse({ ...transcript, nextCursor: '7' });
    expect(pageOf({ ...parts, transcript: later }, 'UTC').transcript?.note).toBeUndefined();
  });

  test('card.to-pr names its stages and steps in plain words, opened and ended among them', () => {
    const page = pageOf(
      {
        ...parts,
        detail: detail({ workflow: 'card.to-pr', state: 'succeeded' }),
        timeline: cardTimeline,
      },
      'UTC',
    );
    expect(page.stages.map((stage) => stage.label)).toEqual(['Pull request', 'Merge']);
    expect(page.stages.map((stage) => stage.steps.map((step) => step.label))).toEqual([
      ['Opened a draft pull request', 'Told the card the pull request is open'],
      ['Told the card how the pull request closed', 'Ended the run and told the card why'],
    ]);
    expect(page.retry?.map((choice) => choice.title)).toEqual(['From Pull request', 'From Merge']);
  });

  test('another workflow keeps the names the server sent', () => {
    const page = pageOf({ ...parts, timeline: cardTimeline }, 'UTC');
    expect(page.stages.map((stage) => stage.label)).toEqual(['Pull request', 'Merge']);
    expect(page.stages[0]?.steps.map((step) => step.label)).toEqual(['draft', 'opened']);
  });

  test('the header links the ticket and the pull request the run opened, each in a new tab', () => {
    const card = 'https://linear.app/acme/issue/OCT-12';
    const pull = 'https://github.com/acme/web/pull/7';
    const page = pageOf({ ...parts, detail: detail({ ticketUrl: card, pullUrl: pull }) }, 'UTC');
    expect(page.ticketHref).toBe(card);
    expect(page.meta.at(-1)).toEqual({ text: 'pull request #7', href: pull, external: true });
  });

  test('meta names who started it, when, and the run it retries', () => {
    const retried = '00000000-0000-4000-8000-0000000000ff';
    const page = pageOf({ ...parts, detail: detail({ retryOf: retried }) }, 'UTC');
    expect(page.meta).toEqual([
      'example',
      'started by Lena Roy at 09:40',
      { text: 'retry of an earlier run', href: `/runs/${retried}` },
    ]);
  });

  test("the Checks tab lists the project's checks not run, and says when the project lists none", () => {
    const notRun = [{ id: 'listed-1', name: 'lint' }];
    const listed = pageOf(
      { ...parts, checks: Checks.parse({ failed: [], passed: [], notRun }) },
      'UTC',
    );
    const none = pageOf(
      { ...parts, checks: Checks.parse({ failed: [], passed: [], listed: false }) },
      'UTC',
    );
    expect(listed.checks?.notRun).toEqual([{ id: 'listed-1', name: 'lint', durationSeconds: 0 }]);
    expect(none.checks?.listed).toBe(false);
  });

  test('lists the images a run kept by file name, served from /pub/, and counts them on the tab', () => {
    const home = `${'a'.repeat(32)}.png`;
    const page = pageOf(
      {
        ...parts,
        screenshots: Screenshots.parse({ images: [{ name: 'home.png', publicName: home }] }),
      },
      'UTC',
    );
    expect(page.screenshots).toEqual([{ name: 'home.png', src: `/pub/${home}` }]);
    expect(page.counts.screenshots).toBe('1');
    const none = pageOf({ ...parts, screenshots: Screenshots.parse({ images: [] }) }, 'UTC');
    expect(none.screenshots).toBeUndefined();
    expect(none.screenshotNotes).toBeUndefined();
    expect(none.counts.screenshots).toBeUndefined();
    const noted = Screenshots.parse({ images: [], notes: ['Its build failed.'] });
    expect(pageOf({ ...parts, screenshots: noted }, 'UTC').screenshotNotes).toEqual([
      'Its build failed.',
    ]);
  });

  test('parts that did not load, or are empty, leave their tabs out', () => {
    const page = pageOf(
      {
        detail: detail(),
        timeline: Timeline.parse({ now: 0, stages: [] }),
        checks: Checks.parse({ failed: [], passed: [] }),
        changes: Changes.parse({ truncated: false, files: [] }),
        diffs: [],
        transcript: Transcript.parse({ turns: [], nextCursor: null }),
      },
      'UTC',
    );
    expect(page.stages).toEqual([]);
    expect(page.changes).toBeUndefined();
    expect(page.checks).toBeUndefined();
    expect(page.transcript).toBeUndefined();
    expect(page.counts).toEqual({});
    const missing = pageOf(
      {
        detail: detail({ state: 'failed' }),
        timeline: undefined,
        checks: undefined,
        changes: undefined,
        diffs: [],
        transcript: undefined,
      },
      'UTC',
    );
    expect(missing.stages).toEqual([]);
    expect(missing.retry).toEqual([]);
  });
});

/** EDG-2899's retry as the server sent it: merged at 01:22:48, now waiting on its deploy. */
const deploying = {
  ...parts,
  detail: detail({
    workflow: 'card.to-pr',
    state: 'waiting',
    outcome: 'merged',
    startedAt: '2026-11-30T01:12:00Z',
  }),
  timeline: Timeline.parse({
    now: 700,
    stages: [
      {
        id: 'stage-9',
        label: 'Merge',
        state: 'waiting',
        number: 9,
        span: { start: 600, end: 700 },
        steps: [
          {
            id: 'watch',
            label: 'watch',
            state: 'done',
            kind: 'tool',
            span: { start: 600, end: 600 },
          },
          {
            id: 'merge',
            label: 'merge',
            state: 'done',
            kind: 'tool',
            span: { start: 600, end: 648 },
          },
          {
            id: 'merged',
            label: 'merged',
            state: 'done',
            kind: 'tool',
            span: { start: 648, end: 648 },
          },
          {
            id: 'deploy',
            label: 'deploy',
            state: 'waiting',
            kind: 'tool',
            span: { start: 648, end: 700 },
          },
        ],
      },
    ],
  }),
};

describe('pageOf for a run that waits on no person', () => {
  test('names the wait by the step that waits, not as waiting on you', () => {
    expect(pageOf(deploying, 'UTC').status).toEqual({
      state: 'running',
      label: 'Waiting for the deploy',
    });
  });

  test('a run that asks a question still waits on you', () => {
    const asking = {
      ...deploying,
      detail: {
        ...deploying.detail,
        approval: {
          approvalId: runId,
          version: 1,
          action: 'Push the branch',
          reason: 'It writes.',
        },
      },
    };
    expect(pageOf(asking, 'UTC').status).toEqual({ state: 'waiting' });
  });

  test('a finished merge wait says when the pull request merged, and the deploy wait has a name', () => {
    const steps = pageOf(deploying, 'UTC').stages[0]?.steps.map((step) => step.label);
    expect(steps).toEqual([
      'Watching the pull request',
      'Merged at 01:22',
      'Told the card how the pull request closed',
      'Waiting for the deploy',
    ]);
  });
});

describe('readOnly', () => {
  test('leaves a viewer only Share, since every other action would be refused', () => {
    const page = pageOf(
      { ...parts, detail: detail({ state: 'failed' }), timeline: timeline('failed') },
      'UTC',
    );
    expect(readOnly(page)).toMatchObject({ actions: ['share'], retry: [] });
  });
});

describe('rootTrimmer', () => {
  const id = '0195f0a0-0000-7000-8000-00000000abcd';
  const trim = rootTrimmer(id);

  test('drops the checkout folder from every path, wherever the slots folder lives', () => {
    expect(trim(`cat /srv/edgar/slots/${id}/src/a.ts /data/slots/${id}/README.md`)).toBe(
      'cat src/a.ts README.md',
    );
    expect(trim(`"/home/edgar/slots/${id}/package.json",`)).toBe('"package.json",');
  });

  test('the checkout folder itself reads as the current folder', () => {
    expect(trim(`cd /srv/edgar/slots/${id} && bun test`)).toBe('cd . && bun test');
    expect(trim(`cwd: /srv/edgar/slots/${id}`)).toBe('cwd: .');
  });

  test("leaves links, other runs' folders and the id inside a longer name alone", () => {
    const link = `https://edgar.example.com/runs/${id}/answer`;
    expect(trim(link)).toBe(link);
    expect(trim(`/srv/edgar/slots/${id}-proof/x.ts`)).toBe(`/srv/edgar/slots/${id}-proof/x.ts`);
    expect(trim('/srv/edgar/slots/0195f0a0-0000-7000-8000-000000000001/x.ts')).toBe(
      '/srv/edgar/slots/0195f0a0-0000-7000-8000-000000000001/x.ts',
    );
  });
});

describe('logClockOf', () => {
  test('writes a 24-hour clock with seconds in the zone', () => {
    expect(logClockOf('2026-11-28T21:05:07Z', 'UTC')).toBe('21:05:07');
    expect(logClockOf('2026-11-28T21:05:07Z', 'Europe/Paris')).toBe('22:05:07');
  });
});

describe('requestsOf', () => {
  const step = StepDetail.parse({
    stepId: '0195f0a0-0000-7000-8000-0000000000c1',
    name: 'review',
    kind: 'agent',
    state: 'running',
    attempt: 1,
    ranOn: 'claude-code',
    startedAt: '2026-01-01T09:00:00.000Z',
    tookSeconds: null,
    tokens: { input: 100, output: 10 },
    costCents: 0,
    requests: [
      {
        at: '2026-01-01T09:05:00.000Z',
        model: 'claude-sonnet-5-5',
        tokens: { input: 100, output: 10, cacheRead: 5, cacheWrite: 1 },
        costMicroUsd: 1_000,
        complete: false,
        paidBy: { kind: 'lent', owner: 'grace@example.com' },
      },
    ],
  });

  test("puts the open step's requests under its id, each time a clock in the zone", () => {
    expect(requestsOf(step, 'Europe/Paris')).toEqual({
      [step.stepId]: [
        {
          time: '10:05',
          model: 'claude-sonnet-5-5',
          tokens: { input: 100, output: 10, cacheRead: 5, cacheWrite: 1 },
          costMicroUsd: 1_000,
          complete: false,
          paidBy: { kind: 'lent', owner: 'grace@example.com' },
        },
      ],
    });
  });

  test('an agent step with no request shows the empty section, any other step none', () => {
    expect(requestsOf({ ...step, requests: [] }, 'UTC')).toEqual({ [step.stepId]: [] });
    expect(requestsOf({ ...step, kind: 'local', requests: [] }, 'UTC')).toBeUndefined();
    expect(requestsOf(undefined, 'UTC')).toBeUndefined();
  });

  test('a failed run with no failed stage says why on the last stage', () => {
    const page = pageOf(
      {
        ...parts,
        detail: detail({ state: 'failed', failure: 'The stored input did not match.' }),
        timeline: timeline('done'),
      },
      'UTC',
    );
    expect(page.steps['review']?.blocks).toEqual([
      { kind: 'text', lead: 'Why it failed:', text: 'The stored input did not match.' },
    ]);
    expect(page.steps['review']?.status).toEqual({ state: 'failed' });
  });

  test("the open step's panel shows what it produced: its lines as text, its items as a list", () => {
    const said = {
      ...step,
      summary: {
        lines: ['Wrote the plan.', 'Risk: low.'],
        items: [{ text: 'Changes src/a.ts' }, { text: 'F1 upheld', tone: 'bad' as const }],
      },
    };
    expect(pageOf({ ...parts, step: said }, 'UTC').blocks).toEqual({
      [step.stepId]: [
        { kind: 'text', text: 'Wrote the plan.' },
        { kind: 'text', text: 'Risk: low.' },
        {
          kind: 'list',
          items: [{ text: 'Changes src/a.ts' }, { text: 'F1 upheld', tone: 'bad' }],
        },
      ],
    });
    const lines = { ...step, summary: { lines: ['Named no test.'] } };
    expect(pageOf({ ...parts, step: lines }, 'UTC').blocks).toEqual({
      [step.stepId]: [{ kind: 'text', text: 'Named no test.' }],
    });
    expect(pageOf({ ...parts, step }, 'UTC').blocks).toBeUndefined();
  });

  test("the run page carries the open step's requests", () => {
    expect(pageOf({ ...parts, step }, 'UTC').requests?.[step.stepId]).toHaveLength(1);
    expect(pageOf(parts, 'UTC').requests).toBeUndefined();
  });
});

describe('outputBlocksOf', () => {
  const verify = StepDetail.parse({
    stepId: '0195f0a0-0000-7000-8000-0000000000c4',
    name: 'verify',
    kind: 'remote',
    state: 'succeeded',
    attempt: 1,
    ranOn: null,
    startedAt: '2026-01-01T09:00:00.000Z',
    tookSeconds: 12,
    tokens: null,
    costCents: 0,
    requests: [],
    outputs: [{ check: 'unit', tail: 'FAIL tests/a.test.ts\nexpected 1, got 2' }],
  });

  test("shows each failed check's output as a well in the open step's panel, and nothing for a step with none", () => {
    expect(pageOf({ ...parts, step: verify }, 'UTC').blocks).toEqual({
      [verify.stepId]: [
        {
          kind: 'well',
          label: 'Last lines of unit',
          lines: [{ text: 'FAIL tests/a.test.ts' }, { text: 'expected 1, got 2' }],
          copy: true,
          end: true,
        },
      ],
    });
    expect(outputBlocksOf({ ...verify, outputs: [] })).toBeUndefined();
    expect(outputBlocksOf(undefined)).toBeUndefined();
  });
});

describe('the run log', () => {
  const turn = (id: string) => ({
    id,
    kind: 'model' as const,
    who: 'Claude Code',
    stage: 'Implement',
    text: id,
    time: '09:00',
  });
  const page = (cursor: string, ids: readonly string[], next: string | null): TurnsRead => ({
    cursor,
    turns: ids.map(turn),
    next,
  });

  test('each step the turns name carries its plain name, state and time', () => {
    const sent = timeline('failed');
    const plain = {
      ...sent,
      stages: sent.stages.map((stage) => ({
        ...stage,
        steps: stage.steps.map((step) => ({ ...step, label: step.label.toUpperCase() })),
      })),
    };
    expect(logStagesOf(sent, plain)).toEqual({
      'Read the ticket': { label: 'READ THE TICKET', state: 'succeeded', took: '1m' },
      'Run the tests': { label: 'RUN THE TESTS', state: 'failed', took: '4m' },
    });
    expect(pageOf(parts, 'UTC').transcript?.stages?.['Run the tests']?.state).toBe('running');
  });

  test('reads after the first page, then on to each next page, then the last page again for a live run', () => {
    expect([
      readFrom([], '7'),
      readFrom([], null),
      readFrom([page('7', ['a'], '8')], '7'),
      readFrom([page('7', ['a'], '8'), page('8', ['b'], null)], '7'),
    ]).toEqual(['7', null, '8', '8']);
  });

  test('a page read again replaces itself and what came after, and every turn shows once in order', () => {
    const pages = withPage(
      [page('7', ['b'], '8'), page('8', ['c'], null)],
      page('8', ['c', 'd'], null),
    );
    expect(pages.map((read) => read.cursor)).toEqual(['7', '8']);
    expect(allTurns([turn('a'), turn('b')], pages).map((read) => read.id)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  test('loads every page in order until the transcript is complete', async () => {
    const book: Record<
      string,
      { readonly turns: readonly string[]; readonly next: string | null }
    > = {
      '7': { turns: ['b'], next: '8' },
      '8': { turns: ['c'], next: '9' },
      '9': { turns: ['d'], next: null },
    };
    const asked: string[] = [];
    let pages: readonly TurnsRead[] = [];
    const refusal = await readPages(
      async (cursor) => {
        asked.push(cursor);
        const found = book[cursor];
        return found === undefined
          ? { ok: false, message: 'gone' }
          : { ok: true, turns: found.turns.map(turn), nextCursor: found.next };
      },
      '7',
      (read) => {
        pages = withPage(pages, read);
      },
      () => false,
    );
    expect([refusal, asked, allTurns([turn('a')], pages).map((read) => read.id)]).toEqual([
      undefined,
      ['7', '8', '9'],
      ['a', 'b', 'c', 'd'],
    ]);
  });

  test('a refused page stops the reading with its sentence, and a stopped reader hands nothing more', async () => {
    const refused = await readPages(
      async () => Promise.resolve({ ok: false as const, message: 'The server is busy.' }),
      '7',
      () => undefined,
      () => false,
    );
    let handed = 0;
    let stop = false;
    await readPages(
      async () => {
        stop = true;
        return Promise.resolve({ ok: true as const, turns: [turn('b')], nextCursor: '8' });
      },
      '7',
      () => {
        handed += 1;
      },
      () => stop,
    );
    expect([refused, handed]).toEqual(['The server is busy.', 0]);
  });
});
