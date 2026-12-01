import { describe, expect, test } from 'bun:test';
import { RunPage, type RunListItem } from '@edgar/contracts';
import {
  choicesOf,
  historyOf,
  runNameOf,
  starterOf,
  statusOf,
  ticketOf,
  type TicketFacts,
  whenOf,
  homeOf,
  labelsOf,
  listItemOf,
  queryOf,
  rowOf,
  queryOfTab,
  runsOf,
  tabOf,
} from '#web/library/rules/runs';
import { listItem, now, runId } from '#tests/fixtures/runs';

const zone = 'Europe/Paris';

/**
 * Builds a run list page as edgard sends it, counting its runs as All.
 * @param runs The page's runs.
 * @param nextCursor The cursor of the page after it.
 * @param total How many runs the query matches.
 * @returns The parsed page.
 */
function pageOf(
  runs: readonly RunListItem[],
  nextCursor: string | null = null,
  total = runs.length,
) {
  return RunPage.parse({
    runs,
    nextCursor,
    total,
    counts: { all: total, queued: 0, running: total, waiting: 0, failed: 0 },
    projects: [],
  });
}

describe('listItemOf', () => {
  const at = (more: Parameters<typeof listItem>[0]) => listItemOf(listItem(more), now, zone);

  test('a merged run waiting for its deploy reads as merged, not as a wait on a person', () => {
    expect(
      at({ state: 'waiting', outcome: 'deploying', createdAt: '2026-11-28T09:00:00Z' }),
    ).toMatchObject({ what: 'Merged · waiting for the deploy', whatState: 'succeeded' });
  });

  test('a question asks for an answer, with how long it has waited', () => {
    expect(
      at({ state: 'waiting', needs: 'question', waitingSince: '2026-11-28T09:56:00Z' }),
    ).toMatchObject({
      key: runId,
      what: 'Answer a question',
      sub: 'asked 4 min ago',
      action: 'Answer',
    });
  });

  test('an approval names who it is for; a pull request waits for its review', () => {
    expect([
      at({
        state: 'waiting',
        needs: 'approval',
        onBehalf: 'Ada Park',
        waitingSince: '2026-11-28T09:48:00Z',
      }),
      at({
        state: 'waiting',
        outcome: 'review',
        pullUrl: 'https://github.com/acme/web/pull/482',
        waitingSince: '2026-11-28T09:30:00Z',
      }),
    ]).toMatchObject([
      { what: 'Approve', sub: 'for Ada Park · waiting 12 min', action: 'Open' },
      { what: 'Review the pull request', sub: 'PR #482 · 30 min', action: 'Open' },
    ]);
  });

  test('a running run says its step and stage, fills a bar, and ends on its time and cost', () => {
    expect(at({ detail: 'implement' })).toMatchObject({
      what: 'Implement · stage 2 of 4',
      progress: 0.5,
      end: '12 min · $4.12',
    });
    expect(at({ state: 'pending' })).toMatchObject({ what: 'Waits for a worker', end: '20 min' });
  });

  test('a finished run shows its outcome, where it stopped, its pull request and its clock', () => {
    const finishedAt = '2026-11-28T08:12:00Z';
    expect([
      at({ state: 'failed', stoppedAt: 'checks', detail: 'unit tests failed', finishedAt }),
      at({
        state: 'cancelled',
        outcome: 'declined',
        stoppedAt: 'triage',
        detail: 'fixed',
        finishedAt,
      }),
      at({
        state: 'succeeded',
        outcome: 'merged',
        revision: 2,
        pullUrl: 'https://github.com/acme/web/pull/479',
        finishedAt,
      }),
    ]).toMatchObject([
      { what: 'Failed at Checks', whatState: 'failed', sub: 'unit tests failed', end: '09:12' },
      { what: 'Declined at Triage', whatState: 'declined', sub: 'fixed' },
      { what: 'Merged', whatState: 'succeeded', sub: 'PR #479 · revision 2' },
    ]);
  });
});

describe('homeOf', () => {
  const page = pageOf;

  test('maps the first page of each group; a group with more runs than its page says so', () => {
    const home = homeOf(
      {
        waiting: page(
          [
            listItem({
              runId: '00000000-0000-4000-8000-00000000000a',
              state: 'waiting',
              needs: 'question',
            }),
          ],
          '9',
        ),
        running: page([
          listItem({ runId: '00000000-0000-4000-8000-00000000000c', state: 'claimed' }),
        ]),
        queued: page([
          listItem({ runId: '00000000-0000-4000-8000-00000000000d', state: 'pending' }),
        ]),
        finished: page(
          [
            listItem({
              runId: '00000000-0000-4000-8000-00000000000e',
              state: 'succeeded',
              finishedAt: '2026-11-28T09:00:00Z',
            }),
          ],
          '9',
        ),
      },
      '$12.50 spent today',
      { now, zone },
    );
    expect(home.waiting.map((item) => item.key.at(-1))).toEqual(['a']);
    expect(home.running.map((item) => item.key.at(-1))).toEqual(['c']);
    expect(home.queued.items.map((item) => item.key.at(-1))).toEqual(['d']);
    expect(home.queued.note).toBe('1 queued');
    expect(home.more).toEqual({ waiting: true, running: false, queued: false, finished: true });
    expect(home.counts).toEqual({ waiting: 1, running: 1, queued: 1, finished: 1 });
    expect([home.finished.items.map((item) => item.key.at(-1)), home.finished.cost]).toEqual([
      ['e'],
      '$12.50 spent today',
    ]);
  });

  test('a queue with more runs than its page counts every queued run', () => {
    const queued = page([listItem({ state: 'pending' })], '5', 12);
    expect(
      homeOf({ waiting: page([]), running: page([]), queued, finished: page([]) }, '', {
        now,
        zone,
      }).queued.note,
    ).toBe('12 queued');
  });

  test('no runs gives every group empty', () => {
    const home = homeOf(
      { waiting: page([]), running: page([]), queued: page([]), finished: page([]) },
      '',
      { now, zone },
    );
    expect(home.waiting).toEqual([]);
    expect(home.running).toEqual([]);
    expect(home.queued).toEqual({ items: [], note: '' });
    expect(home.more).toEqual({ waiting: false, running: false, queued: false, finished: false });
  });
});

describe('rowOf', () => {
  test('a run that stopped says the stage it stopped at, not its stage count', () => {
    expect(
      rowOf(listItem({ state: 'cancelled', outcome: 'declined', stoppedAt: 'triage' }), now, zone)
        .stage,
    ).toBe('Stopped at Triage');
  });

  test('a started run shows its stage, time and cost', () => {
    expect(rowOf(listItem(), now, zone)).toMatchObject({
      id: runId,
      stage: 'Stage 2 of 4',
      startedBy: 'Lena Roy',
      status: { state: 'running' },
      tookSeconds: 754,
      costCents: 412,
    });
  });

  test('carries the branch a run works on to its footer, and none before it makes one', () => {
    expect([
      rowOf(listItem({ branch: 'api-27-webhook-retry' }), now, zone).branch,
      rowOf(listItem(), now, zone).branch,
    ]).toEqual(['api-27-webhook-retry', undefined]);
  });

  test('carries the pull request a run opened to its footer, and none when it opened none', () => {
    const pull = 'https://github.com/acme/web/pull/7';
    expect([
      rowOf(listItem({ pullUrl: pull }), now, zone).pullUrl,
      rowOf(listItem(), now, zone).pullUrl,
    ]).toEqual([pull, undefined]);
  });

  test("carries whom the run's card belongs to, and nobody when edgard names nobody", () => {
    const owner = { name: 'Mei Chen', role: 'assignee' } as const;
    expect([
      rowOf(listItem({ ticketOwner: owner }), now, zone).ticketOwner,
      rowOf(listItem(), now, zone).ticketOwner,
    ]).toEqual([owner, undefined]);
  });

  test('carries the version Stop and Retry are bound to, and what a waiting run needs', () => {
    expect(rowOf(listItem({ version: 7, needs: 'question' }), now, zone)).toMatchObject({
      version: 7,
      needs: 'question',
    });
    expect(rowOf(listItem({ needs: null }), now, zone).needs).toBeUndefined();
  });

  test('every run shows when it started, never a dash', () => {
    expect(rowOf(listItem(), now, zone).started).toBe('10:40');
    expect(rowOf(listItem({ state: 'pending', startedAt: null }), now, zone).started).toBe('10:40');
  });

  test('a queued run has no time or cost yet, and a run without stages says so', () => {
    const row = rowOf(listItem({ state: 'pending', stage: { current: 0, total: 0 } }), now, zone);
    expect(row.stage).toBe('No stages yet');
    expect(row.tookSeconds).toBeUndefined();
    expect(row.costCents).toBeUndefined();
    expect(
      rowOf(listItem({ state: 'pending', stage: { current: 0, total: 3 } }), now, zone).stage,
    ).toBe('Not started');
  });

  test('a forge ticket shows without its owner and links to its issue; a feed run names its source', () => {
    const row = rowOf(
      listItem({
        ticket: 'acme/widget-service#13',
        who: 'github:acme/widget-service#13',
        sourceName: 'GitHub',
      }),
      now,
      zone,
    );
    expect(row.ticket).toEqual({
      label: 'widget-service#13',
      href: 'https://github.com/acme/widget-service/issues/13',
    });
    expect(row.startedBy).toBe('GitHub');
  });
});

describe('statusOf', () => {
  test('says what a run came to when the server knows more than its state, else shows the state', () => {
    expect([
      statusOf({ state: 'waiting', outcome: 'review' }),
      statusOf({ state: 'waiting', outcome: 'deploying' }),
      statusOf({ state: 'succeeded', outcome: 'merged' }),
      statusOf({ state: 'waiting', outcome: 'closed' }),
      statusOf({ state: 'cancelled', outcome: 'declined' }),
      statusOf({ state: 'succeeded', outcome: 'replaced' }),
      statusOf({ state: 'failed' }),
    ]).toEqual([
      { state: 'waiting', label: 'Ready for review' },
      { state: 'succeeded', label: 'Merged · waiting for the deploy' },
      { state: 'succeeded', label: 'Merged' },
      { state: 'cancelled', label: 'Closed unmerged' },
      { state: 'declined', label: 'Declined' },
      { state: 'cancelled', label: 'Replaced' },
      { state: 'failed' },
    ]);
  });

  test('a Runs table row shows a merged run as merged', () => {
    expect(rowOf(listItem({ state: 'succeeded', outcome: 'merged' }), now, 'UTC').status).toEqual({
      state: 'succeeded',
      label: 'Merged',
    });
  });
});

describe('starterOf', () => {
  test("keeps a person and names the source of a run no person started by the title the server sent, else by EDGAR's own word", () => {
    expect(starterOf({ who: 'lena@example.com' })).toBe('lena@example.com');
    expect(starterOf({ who: 'Lena Roy' })).toBe('Lena Roy');
    expect(starterOf({ who: 'github:acme/web#13', sourceName: 'GitHub' })).toBe('GitHub');
    expect(starterOf({ who: 'linear:OCT-12', sourceName: 'Linear' })).toBe('Linear');
    expect(starterOf({ who: 'revise:c-1' })).toBe('Issue comment');
    expect(starterOf({ who: 'investigate:logs:2026-11-28' })).toBe('Scheduled check');
    expect(starterOf({ who: 'feeder:card-1' })).toBe('Feed');
    expect(starterOf({ who: 'linear:OCT-12' })).toBe('Feed');
  });

  test('never shows a bare id as who started a run', () => {
    expect(starterOf({ who: 'c7d21081-d778-4218-b7e2-f7a8677deb7f' })).toBe('EDGAR');
  });
});

describe('ticketOf', () => {
  const facts = (overrides: Partial<TicketFacts> = {}): TicketFacts => ({
    ticket: '00000000-0000-4000-8000-000000000412',
    source: 'linear',
    ...overrides,
  });

  test("names a run with no card by what started it, never by the tracker's id", () => {
    expect(ticketOf(facts({ sourceName: 'Linear' }))).toEqual({ label: 'Linear' });
    expect(
      ticketOf(facts({ ticket: 'finding-9', source: 'aikido', sourceName: 'Aikido' })),
    ).toEqual({ label: 'Aikido' });
    expect(ticketOf(facts({ ticket: 'finding-9', source: 'aikido' }))).toEqual({ label: 'Feed' });
    expect(ticketOf(facts({ ticket: 'x', source: 'unknown-feed' }))).toEqual({ label: 'Feed' });
    expect(ticketOf(facts({ ticket: '', source: '' }))).toEqual({ label: '' });
    expect(ticketOf(facts({ ticket: '', source: 'investigate' }))).toEqual({
      label: 'Scheduled check',
    });
  });

  test('opens the address the tracker stored, else the GitHub issue the ticket names', () => {
    const card = 'https://linear.app/acme/issue/OCT-12';
    const issue = 'https://github.com/acme/web/issues/13';
    expect(ticketOf(facts({ ticketKey: 'OCT-12', ticketUrl: card }))).toEqual({
      label: 'OCT-12',
      href: card,
    });
    expect(ticketOf(facts({ ticket: 'acme/web#13', source: 'github' }))).toEqual({
      label: 'web#13',
      href: issue,
    });
    expect(ticketOf(facts({ ticket: 'acme/web#13', ticketKey: 'acme/web#13' }))).toEqual({
      label: 'web#13',
      href: issue,
    });
    expect(
      ticketOf(facts({ ticket: 'acme/web#13', ticketUrl: issue.replace('issues', 'pull') })),
    ).toEqual({
      label: 'web#13',
      href: 'https://github.com/acme/web/pull/13',
    });
  });

  test('notes a revision by its number and a retry, beside the card', () => {
    expect(ticketOf(facts({ ticketKey: 'ENG-7', source: 'revise', revision: 2 }))).toEqual({
      label: 'ENG-7',
      meta: 'revision 2',
    });
    expect(ticketOf(facts({ ticketKey: 'ENG-7', source: 'retry' }))).toEqual({
      label: 'ENG-7',
      meta: 'retry',
    });
    expect(ticketOf(facts({ source: 'retry' }))).toEqual({ label: 'Retry' });
    expect(
      ticketOf(
        facts({ source: 'retry', origin: 'google-cloud-logging', originName: 'Cloud Logging' }),
      ),
    ).toEqual({
      label: 'Cloud Logging',
      meta: 'retry',
    });
  });

  test("Home and Runs rows show the card's short key, not the tracker's internal id", () => {
    const card = 'https://linear.app/acme/issue/ENG-412';
    const row = listItem({
      ticket: '00000000-0000-4000-8000-000000000412',
      ticketKey: 'ENG-412',
      ticketUrl: card,
    });
    expect(listItemOf(row, now, zone).ticket).toBe('ENG-412');
    expect(rowOf(row, now, zone).ticket).toEqual({ label: 'ENG-412', href: card });
  });

  test('Home and Runs rows link the ticket to the address the tracker stored', () => {
    const card = 'https://linear.app/acme/issue/OCT-12';
    expect(listItemOf(listItem({ ticketUrl: card }), now, zone).ticketHref).toBe(card);
    expect(rowOf(listItem({ ticketUrl: card }), now, zone).ticket.href).toBe(card);
  });
});

describe('whenOf', () => {
  test('writes the clock today, else the day and the clock', () => {
    expect(whenOf('2026-11-28T08:44:00Z', now, zone)).toBe('09:44');
    expect(whenOf('2026-11-27T13:02:00Z', now, zone)).toBe('Yesterday 14:02');
    expect(whenOf('2026-11-03T07:30:00Z', now, zone)).toBe('Nov 3 08:30');
  });
});

describe('runsOf', () => {
  test('counts every run the query matches, carries the tab counts, and keeps the page asked for', () => {
    const page = pageOf([listItem()], '51', 312);
    expect(runsOf(page, { page: 2, size: 50 }, now, zone)).toMatchObject({
      summary: '312 runs',
      counts: { all: 312, running: 312 },
      page: { index: 2, size: 50, total: 312 },
    });
    expect(runsOf(pageOf([]), { page: 1, size: 20 }, now, zone)).toMatchObject({
      rows: [],
      summary: 'No runs',
      page: { index: 1, size: 20, total: 0 },
    });
    expect(runsOf(pageOf([listItem()]), { page: 1, size: 20 }, now, zone).summary).toBe('1 run');
  });
});

describe('tabs', () => {
  test('Queued and Failed filter by engine state, Running and Waiting by Home group, All by none', () => {
    expect(queryOfTab).toEqual({
      all: {},
      queued: { state: 'pending' },
      running: { phase: 'running' },
      waiting: { phase: 'waiting' },
      failed: { state: 'failed' },
    });
  });

  test('an unknown or missing tab reads as All', () => {
    expect(tabOf('waiting')).toBe('waiting');
    expect(tabOf('everything')).toBe('all');
    expect(tabOf(undefined)).toBe('all');
  });
});

describe('filters', () => {
  test('the tab and the filters build one query; the time window counts back from now', () => {
    expect(
      queryOf(
        {
          tab: 'failed',
          ticket: '',
          project: 'payments',
          startedBy: 'lena@example.com',
          ticketOwner: 'Mei Chen',
          stage: 'running',
          repository: 'acme/web',
          when: '24h',
          page: 3,
          size: 20,
        },
        new Date('2026-11-28T10:00:00Z'),
      ),
    ).toEqual({
      state: 'failed',
      phase: 'running',
      startedBy: 'lena@example.com',
      ticketOwner: 'Mei Chen',
      project: 'payments',
      repository: 'acme/web',
      since: '2026-11-27T10:00:00.000Z',
      ticket: undefined,
      offset: 40,
      limit: 20,
    });
  });

  test('a tab and a stage that ask for different groups match nothing; the same group is kept', () => {
    const now = new Date();
    const first = { page: 1, size: 50 } as const;
    expect(queryOf({ tab: 'running', ticket: '', stage: 'queued', ...first }, now)).toBeNull();
    expect(queryOf({ tab: 'running', ticket: '', stage: 'running', ...first }, now)).toMatchObject({
      phase: 'running',
    });
  });

  test('each set filter shows its words in its chip, and an unset one stays out', () => {
    expect(labelsOf({ startedBy: 'me', stage: 'waiting', when: '7d' })).toEqual({
      startedBy: 'Me',
      stage: 'Waiting on a person',
      when: 'Last 7 days',
    });
    expect(labelsOf({ startedBy: 'lena@example.com', project: 'payments' })).toEqual({
      startedBy: 'lena@example.com',
      project: 'payments',
    });
    expect(labelsOf({ ticketOwner: 'Mei Chen' })).toEqual({ ticketOwner: 'Mei Chen' });
  });

  test('pickers offer the visible projects, the members, the repositories of forge tickets, the ticket owners and the values set', () => {
    const page = RunPage.parse({
      ...pageOf([
        listItem({ ticket: 'acme/web#12', ticketOwner: { name: 'Mei Chen', role: 'assignee' } }),
        listItem({ ticket: 'OCT-12', ticketOwner: { name: 'Mei Chen', role: 'creator' } }),
      ]),
      projects: ['payments'],
    });
    const choices = choicesOf(page, ['lena@example.com'], {
      project: 'archive',
      repository: 'acme/api',
      ticketOwner: 'Hana Sato',
    });
    expect(choices.project.map((choice) => choice.value)).toEqual(['payments', 'archive']);
    expect(choices.startedBy).toEqual([
      { value: 'me', label: 'Me' },
      { value: 'lena@example.com', label: 'lena@example.com' },
    ]);
    expect(choices.repository.map((choice) => choice.value)).toEqual(['acme/web', 'acme/api']);
    expect(choices.ticketOwner).toEqual([
      { value: 'Mei Chen', label: 'Mei Chen' },
      { value: 'Hana Sato', label: 'Hana Sato' },
    ]);
    expect(choices.stage).toHaveLength(4);
    expect(choices.when.map((choice) => choice.label)).toEqual([
      'Last 24 hours',
      'Last 7 days',
      'Last 30 days',
    ]);
  });
});

describe('costs hidden from a person who is no Admin', () => {
  test('a run row, Home row and history show no cost when edgard sent none', () => {
    const hidden = listItem({ costCents: null, budgetCents: null });
    const history = historyOf('OCT-12', [hidden], now, zone);
    expect([
      rowOf(hidden, now, zone).costCents,
      listItemOf(hidden, now, zone).end,
      history.title,
      history.runs.map((run) => run.costCents),
    ]).toEqual([undefined, '12 min', '1 run', [undefined]]);
  });
});

describe('historyOf', () => {
  test('chains every run of a ticket with its cost; a working run is approximate', () => {
    const history = historyOf(
      'OCT-12',
      [listItem(), listItem({ state: 'failed', costCents: 88 })],
      now,
      zone,
    );
    expect(history.title).toBe('2 runs · $5.00 in all');
    expect(history.runs.map((run) => run.approximate)).toEqual([true, false]);
  });

  test('names each run by its revision, else when it started, and links it to its page, never by its id', () => {
    const history = historyOf(
      'OCT-12',
      [listItem({ ticket: 'OCT-12', ticketKey: 'OCT-12', revision: 2 }), listItem()],
      now,
      zone,
    );
    expect(history.runs.map(({ key, id, href }) => ({ key, id, href }))).toEqual([
      { key: runId, id: 'revision 2', href: `/runs/${runId}` },
      { key: runId, id: '10:40', href: `/runs/${runId}` },
    ]);
  });

  test('no runs says so', () => {
    expect(historyOf('OCT-12', [], now, zone).note).toBe(
      'No runs of this ticket are left to show.',
    );
  });
});

describe('runNameOf', () => {
  test.each([
    [{ ticket: '00000000-0000-4000-8000-000000000412', ticketKey: 'ENG-412' }, 'ENG-412'],
    [{ ticket: 'acme/web#13', source: 'github' }, 'web#13'],
    [
      { ticket: '', source: 'google-cloud-logging', sourceName: 'Cloud Logging' },
      'Cloud Logging run',
    ],
    [
      { ticket: '00000000-0000-4000-8000-000000000412', source: 'linear', sourceName: 'Linear' },
      'Linear run',
    ],
    [{ ticket: '00000000-0000-4000-8000-000000000412', source: 'linear' }, 'Feed run'],
    [{ ticket: '' }, 'Run'],
    [
      {
        ticket: 'retry:x',
        source: 'retry',
        origin: 'google-cloud-logging',
        originName: 'Cloud Logging',
      },
      'Cloud Logging run',
    ],
  ])('names %o as %s, never by a piece of an id', (run, expected) => {
    expect(runNameOf(run)).toBe(expected);
  });
});
