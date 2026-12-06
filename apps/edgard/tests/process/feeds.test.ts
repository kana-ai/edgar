import { ProjectFile, type Project } from '@edgar/configuration';
import {
  defineExtension,
  err,
  type Channel,
  feedPosition,
  ok,
  runId,
  upstreamId,
  type Feeder,
  type Forge,
  type MountContext,
  type Notifier,
  type Tracker,
} from '@edgar/core';
import { mapDatabaseFailure } from '@edgar/database';
import type { OwedWrite, PollTally, PullTally, WatchFailure } from '@edgar/engine';
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  ownFailures,
  owedTarget,
  pollLoop,
  sourcesOf,
  unservedFeeders,
  unservedWindows,
  watchLoop,
} from '../../src/process/feeds';
import { createLogger } from '../../src/process/logger';

const signal = new AbortController().signal;

const calls: string[] = [];

const feeder: Feeder = {
  poll: async () => ok({ items: [], next: feedPosition.parse('p-1'), complete: true }),
};

/**
 * Builds a tracker that records each call with the mount it belongs to.
 * @param mount The mount id.
 * @returns The tracker.
 */
function trackerOf(mount: string): Tracker {
  return {
    keyPrefixes: async () => ok([]),
    write: async () => {
      calls.push(`write ${mount}`);
      return ok({ remoteId: 'comment-1' });
    },
    find: async () => {
      calls.push(`find ${mount}`);
      return ok('absent');
    },
  };
}

const board = defineExtension({
  name: 'board',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({ BOARD_TOKEN: z.string().min(1).max(200) }),
  feeder: () => feeder,
  tracker: (built) => trackerOf(built.mountId),
});

const watcher = defineExtension({
  name: 'watcher',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  feeder: () => feeder,
  logs: () => ({
    read: async () => ok({ entries: [], cursor: null, gaps: [], bytes: 0, complete: true }),
  }),
});

const context: MountContext = {
  environment: { BOARD_TOKEN: 'token' },
  fetch: async () => new Response(null),
};

/**
 * Builds a project with feeders.
 * @param feeders The `[[feeders]]` entries, as written.
 * @returns The loaded project.
 */
function projectWith(feeders: readonly Record<string, unknown>[]): Project {
  const file = ProjectFile.parse({
    project: { name: 'qa' },
    repositories: [{ url: 'https://example.com/qa' }],
    feeders,
  });
  return { folder: '/w/projects/qa', file };
}

/**
 * Builds a claimed owed write.
 * @param extension The mount it goes to.
 * @param slot The slot it writes.
 * @returns The write.
 */
function owed(extension: string, slot = 'status'): OwedWrite {
  return {
    id: '019ac8a0-0000-7000-8000-000000000001',
    extension,
    target: 'card-1',
    slot,
    desired: 'Done',
    version: 1,
    runId: runId.parse('019ac8a0-0000-7000-8000-000000000002'),
    attempts: 1,
    possiblySent: false,
    lease: { epoch: 1, tokenHash: Buffer.alloc(32) },
  };
}

const mounts = [board({}, { id: 'cards' }), board({}, { id: 'notes' }), board({}, { id: 'spare' })];

describe('unservedFeeders', () => {
  test('names each feeder whose workflow this worker does not run, with its project and workflow, and none it runs', () => {
    const qa = projectWith([
      { mount: 'github', workflow: 'card.to-pr' },
      { mount: 'linear', name: 'tickets', workflow: 'card.to-pr' },
      { mount: 'uptime', workflow: 'edgar.demo' },
    ]);
    expect(unservedFeeders([qa], ['edgar.demo'])).toEqual([
      'qa/github: card.to-pr',
      'qa/tickets: card.to-pr',
    ]);
    expect(unservedFeeders([qa], ['edgar.demo', 'card.to-pr'])).toEqual([]);
  });
});

describe('unservedWindows', () => {
  test('names each [[investigate]] entry while this worker does not run window.investigate, and none once it does', () => {
    const file = ProjectFile.parse({
      project: { name: 'qa' },
      repositories: [{ url: 'https://example.com/qa' }],
      investigate: [{ source: 'cloud-logs', tracker: 'linear', every_minutes: 15 }],
    });
    const qa = { folder: '/w/projects/qa', file };
    expect(unservedWindows([qa], ['card.to-pr'])).toEqual(['qa/investigate: cloud-logs']);
    expect(unservedWindows([qa], ['window.investigate'])).toEqual([]);
  });
});

describe('sourcesOf', () => {
  test('reads from the feeder mounts and writes back only to a private tracker mount', async () => {
    const projects = [projectWith([{ mount: 'cards', workflow: 'card.to-pr', tracker: 'notes' }])];
    const sources = sourcesOf(mounts, context, projects);
    if (!sources.ok) throw new Error('the sources did not build');
    calls.length = 0;
    expect([...sources.value.feeders.keys()]).toEqual(['cards']);
    expect(sources.value.feeders.get('cards')?.kind).toBe(board.definition.name);
    expect(sources.value.refused).toEqual([]);
    expect(await sources.value.owed.write(owed('notes'), signal)).toEqual(ok(undefined));
    expect(await sources.value.owed.write(owed('spare'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_owed_unroutable', kind: 'not_found', retry: 'temporary' },
    });
    expect(calls).toEqual(['write notes']);
  });

  test('refuses a tracker that is also a feeder mount, a team tracker Edgar only reads', async () => {
    const projects = [
      projectWith([
        { mount: 'cards', workflow: 'card.to-pr', tracker: 'cards', name: 'first' },
        { mount: 'notes', workflow: 'card.to-pr', name: 'second' },
      ]),
    ];
    const sources = sourcesOf(mounts, context, projects);
    if (!sources.ok) throw new Error('the sources did not build');
    calls.length = 0;
    expect([...sources.value.feeders.keys()].toSorted()).toEqual(['cards', 'notes']);
    expect(sources.value.refused).toEqual(['cards']);
    expect(await sources.value.owed.find(owed('cards'), signal)).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  test('lets a team tracker take comments and the seen reaction on its items, never status or labels', async () => {
    const projects = [projectWith([{ mount: 'cards', workflow: 'card.to-pr', tracker: 'cards' }])];
    const sources = sourcesOf(mounts, context, projects);
    if (!sources.ok) throw new Error('the sources did not build');
    calls.length = 0;
    const denied = {
      ok: false,
      error: { code: 'error_owed_team_tracker', kind: 'denied', retry: 'permanent' },
    };
    expect(await sources.value.owed.write(owed('cards', 'comment:question'), signal)).toEqual(
      ok({ comment: 'comment-1', tracker: 'board' }),
    );
    expect(await sources.value.owed.find(owed('cards', 'reaction:seen'), signal)).toEqual(
      ok('absent'),
    );
    expect(await sources.value.owed.write(owed('cards', 'status'), signal)).toMatchObject(denied);
    expect(await sources.value.owed.write(owed('cards', 'labels'), signal)).toMatchObject(denied);
    expect(calls).toEqual(['write cards', 'find cards']);
  });

  test('lets a feeder that sets statuses move its own cards, never relabel them, and keeps every other feeder mount comments only', async () => {
    const projects = [
      projectWith([
        {
          mount: 'cards',
          workflow: 'card.to-pr',
          tracker: 'cards',
          name: 'first',
          statuses: { working: 'Doing' },
        },
        { mount: 'notes', workflow: 'card.to-pr', tracker: 'notes', name: 'second' },
      ]),
    ];
    const sources = sourcesOf(mounts, context, projects);
    if (!sources.ok) throw new Error('the sources did not build');
    calls.length = 0;
    const denied = { ok: false, error: { code: 'error_owed_team_tracker' } };
    expect(sources.value.refused).toEqual(['notes']);
    expect(await sources.value.owed.write(owed('cards', 'status'), signal)).toEqual(ok(undefined));
    expect(await sources.value.owed.find(owed('cards', 'status'), signal)).toEqual(ok('absent'));
    expect(await sources.value.owed.write(owed('cards', 'labels'), signal)).toMatchObject(denied);
    expect(await sources.value.owed.write(owed('notes', 'status'), signal)).toMatchObject(denied);
    expect(calls).toEqual(['write cards', 'find cards']);
  });

  test("lets a feeder that sets statuses move the cards it files on a team tracker whose own feeder sets none, and gives every mount's kind", async () => {
    const projects = [
      projectWith([
        {
          mount: 'notes',
          workflow: 'card.to-pr',
          tracker: 'cards',
          name: 'findings',
          statuses: { working: 'Doing' },
        },
        { mount: 'cards', workflow: 'card.to-pr', tracker: 'cards', name: 'team' },
      ]),
    ];
    const sources = sourcesOf(mounts, context, projects);
    if (!sources.ok) throw new Error('the sources did not build');
    calls.length = 0;
    expect(sources.value.refused).toEqual(['cards']);
    expect(sources.value.kinds.get('cards')).toBe(board.definition.name);
    expect(await sources.value.owed.write(owed('cards', 'status'), signal)).toEqual(ok(undefined));
    expect(await sources.value.owed.write(owed('cards', 'labels'), signal)).toMatchObject({
      ok: false,
      error: { code: 'error_owed_team_tracker' },
    });
    expect(calls).toEqual(['write cards']);
  });

  test("lets a team tracker take a group of Edgar's own labels, which never touches the team's labels", async () => {
    const projects = [projectWith([{ mount: 'cards', workflow: 'card.to-pr', tracker: 'cards' }])];
    const sources = sourcesOf(mounts, context, projects);
    if (!sources.ok) throw new Error('the sources did not build');
    calls.length = 0;
    expect(await sources.value.owed.write(owed('cards', 'labels:stage'), signal)).toEqual(
      ok(undefined),
    );
    expect(await sources.value.owed.find(owed('cards', 'labels:owner'), signal)).toEqual(
      ok('absent'),
    );
    expect(calls).toEqual(['write cards', 'find cards']);
  });

  test('lets a team tracker take Edgar as the assignee of a card a team member asked it to take', async () => {
    const projects = [projectWith([{ mount: 'cards', workflow: 'card.to-pr', tracker: 'cards' }])];
    const sources = sourcesOf(mounts, context, projects);
    if (!sources.ok) throw new Error('the sources did not build');
    calls.length = 0;
    expect(await sources.value.owed.write(owed('cards', 'assignee'), signal)).toEqual(
      ok(undefined),
    );
    expect(calls).toEqual(['write cards']);
  });

  test('posts a question or a reply on a feeder mount whose tracker is none', async () => {
    const projects = [projectWith([{ mount: 'cards', workflow: 'card.to-pr' }])];
    const sources = sourcesOf(mounts, context, projects);
    if (!sources.ok) throw new Error('the sources did not build');
    calls.length = 0;
    expect(await sources.value.owed.write(owed('cards', 'comment:reply-1'), signal)).toEqual(
      ok({ comment: 'comment-1', tracker: 'board' }),
    );
    expect(calls).toEqual(['write cards']);
  });

  test('refuses a status write on a feeder mount whose tracker is none', async () => {
    const projects = [projectWith([{ mount: 'cards', workflow: 'card.to-pr' }])];
    const sources = sourcesOf(mounts, context, projects);
    if (!sources.ok) throw new Error('the sources did not build');
    calls.length = 0;
    expect(await sources.value.owed.write(owed('cards'), signal)).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  test('fails with every capability that cannot be built', () => {
    const projects = [projectWith([{ mount: 'cards', workflow: 'card.to-pr', tracker: 'notes' }])];
    const bare: MountContext = { environment: {}, fetch: async () => new Response(null) };
    expect(sourcesOf(mounts, bare, projects)).toMatchObject({
      ok: false,
      error: [{ code: 'error_extension_setup_invalid' }, { code: 'error_extension_setup_invalid' }],
    });
  });

  test('refuses a feeder that trusts its incidents when its mount reads no logs', () => {
    const projects = [projectWith([{ mount: 'cards', workflow: 'card.to-pr', trust: 'team' }])];
    expect(sourcesOf(mounts, context, projects)).toMatchObject({
      ok: false,
      error: [{ code: 'error_feeder_trust_needs_logs' }],
    });
  });

  test('lets a machine-written feeder trust its items without a logs slot', () => {
    const alerts = defineExtension({
      name: 'alerts',
      version: '1.0.0',
      options: z.strictObject({}).default({}),
      environment: z.object({}),
      feeder: () => ({ ...feeder, machine: true }),
    });
    const projects = [projectWith([{ mount: 'alerts', workflow: 'card.to-pr', trust: 'team' }])];
    const sources = sourcesOf([...mounts, alerts()], context, projects);
    expect(sources.ok && [...sources.value.feeders.keys()]).toEqual(['alerts']);
  });

  test('builds the log source of each mount an [[investigate]] entry reads, and of no other mount', () => {
    const file = ProjectFile.parse({
      project: { name: 'qa' },
      repositories: [{ url: 'https://example.com/qa' }],
      investigate: [{ source: 'logs', tracker: 'cards', every_minutes: 15 }],
    });
    const projects = [{ folder: '/w/projects/qa', file }];
    const watched = [...mounts, watcher({}, { id: 'logs' }), watcher({}, { id: 'quiet' })];
    const sources = sourcesOf(watched, context, projects);
    expect(sources.ok && [...sources.value.logs.keys()]).toEqual(['logs']);
  });

  test('fails the sources when the log source an [[investigate]] entry reads cannot be built', () => {
    const locked = defineExtension({
      name: 'locked',
      version: '1.0.0',
      options: z.strictObject({}).default({}),
      environment: z.object({ LOCKED_TOKEN: z.string().min(1).max(200) }),
      logs: () => ({
        read: async () => ok({ entries: [], cursor: null, gaps: [], bytes: 0, complete: true }),
      }),
    });
    const file = ProjectFile.parse({
      project: { name: 'qa' },
      repositories: [{ url: 'https://example.com/qa' }],
      investigate: [{ source: 'locked', tracker: 'cards', every_minutes: 15 }],
    });
    const sources = sourcesOf([...mounts, locked()], context, [{ folder: '/w/projects/qa', file }]);
    expect(sources.ok ? [] : sources.error.map((found) => found.code)).toEqual([
      'error_extension_setup_invalid',
    ]);
  });

  test('lets a team tracker take a new card an [[investigate]] entry files', async () => {
    const opened: string[] = [];
    const team = {
      ...trackerOf('cards'),
      file: async () => {
        opened.push('file cards');
        return ok({ key: 'card-9', url: 'https://example.com/card-9' });
      },
    };
    const target = owedTarget(new Map(), new Map([['cards', team]]));
    const card = JSON.stringify({ title: 'Timeouts', body: 'Seen.', labels: ['incident'] });
    const write = { ...owed('cards', 'file'), target: 'run-1:0123456789abcdef', desired: card };
    expect(await target.write(write, signal)).toEqual(
      ok({ key: 'card-9', url: 'https://example.com/card-9' }),
    );
    expect(opened).toEqual(['file cards']);
  });

  test('lets the feeder of a log mount trust its incidents', () => {
    const projects = [projectWith([{ mount: 'logs', workflow: 'card.to-pr', trust: 'team' }])];
    const sources = sourcesOf([...mounts, watcher({}, { id: 'logs' })], context, projects);
    expect(sources.ok && [...sources.value.feeders.keys()]).toEqual(['logs']);
  });
});

describe('ownFailures', () => {
  test('gives the failure source only to an edgar-self mount, under any id', () => {
    const self = defineExtension({
      name: 'edgar-self',
      version: '1.0.0',
      options: z.strictObject({}).default({}),
      environment: z.object({}),
    });
    const source = {
      read: async () => ok({ entries: [], cursor: null, gaps: [], bytes: 0, complete: true }),
    };
    const port = ownFailures([...mounts, self({}, { id: 'own' })], () => source);
    expect([port('own'), port('cards'), port('missing')]).toEqual([source, undefined, undefined]);
  });
});

describe('owedTarget', () => {
  test('sends a write of an unknown mount to the built-in target, which routes nothing', async () => {
    calls.length = 0;
    const target = owedTarget(new Map([['notes', trackerOf('notes')]]));
    expect(await target.find(owed('elsewhere'), signal)).toMatchObject({ ok: false });
    expect(await target.find(owed('notes'), signal)).toEqual(ok('absent'));
    expect(calls).toEqual(['find notes']);
  });

  test("names the comment a tracker that chooses comment ids will create, scoped by its mount's extension, on a private tracker and on a feeder mount alike", () => {
    const chooser = { ...trackerOf('notes'), commentId: () => 'chosen-1' };
    const kinds = new Map([
      ['notes', 'board'],
      ['cards', 'board'],
    ]);
    const target = owedTarget(
      new Map([['notes', chooser]]),
      new Map([['cards', chooser]]),
      new Set(),
      undefined,
      kinds,
    );
    const named = { comment: 'chosen-1', tracker: 'board' };
    expect(target.own?.(owed('notes', 'comment:question'))).toEqual(named);
    expect(target.own?.(owed('cards', 'comment:question'))).toEqual(named);
    expect(target.own?.(owed('cards', 'status'))).toBeUndefined();
    expect(target.own?.(owed('elsewhere', 'comment:question'))).toBeUndefined();
  });
});

describe('pollLoop', () => {
  test('warns once about the items of a shared mount its routes did not decide, apart from the tally', async () => {
    const controller = new AbortController();
    const lines: unknown[] = [];
    const logger = createLogger((line) => {
      lines.push(JSON.parse(line));
    });
    const tally: PollTally = {
      feed: 'cards',
      pages: 1,
      stored: 1,
      started: 0,
      outcome: 'caught_up',
      routing: [{ item: 'c-1', project: undefined, rule: 'nowhere' }],
    };
    const answers = [ok(tally)];
    const tick = async () => {
      const answer = answers.shift();
      if (answer === undefined) controller.abort();
      return answer ?? ok(undefined);
    };
    await pollLoop(tick, controller.signal, logger, 1);
    expect(lines).toMatchObject([
      { level: 'info', message: 'feed polled', feed: 'cards', started: 0 },
      {
        level: 'warn',
        message: 'items not routed by name',
        feed: 'cards',
        items: [{ item: 'c-1', rule: 'nowhere' }],
      },
    ]);
    expect(lines[0]).not.toHaveProperty('routing');
  });

  test('warns about a mount held back for a forge, with when and why, apart from the tally', async () => {
    const controller = new AbortController();
    const lines: unknown[] = [];
    const logger = createLogger((line) => {
      lines.push(JSON.parse(line));
    });
    const held = { mount: 'logs', since: '2026-12-04T04:00:00.000Z', reason: 'a forge is paused' };
    const tally: PollTally = {
      feed: 'logs',
      pages: 0,
      stored: 0,
      started: 0,
      outcome: 'more',
      held,
    };
    const answers = [ok(tally)];
    const tick = async () => {
      const answer = answers.shift();
      if (answer === undefined) controller.abort();
      return answer ?? ok(undefined);
    };
    await pollLoop(tick, controller.signal, logger, 1);
    expect(lines).toMatchObject([
      { level: 'info', message: 'feed polled', feed: 'logs', outcome: 'more' },
      { level: 'warn', message: 'feed held for commit lookup', feed: 'logs', ...held },
    ]);
    expect(lines[0]).not.toHaveProperty('held');
  });

  test('warns about the sightings that started no run and were told to no card, apart from the tally', async () => {
    const controller = new AbortController();
    const lines: unknown[] = [];
    const logger = createLogger((line) => {
      lines.push(JSON.parse(line));
    });
    const run = runId.parse('0198c3a0-0000-7000-8000-000000000001');
    const untold = [{ item: 'k-2', run, reason: 'the build seen does not hold the fix yet' }];
    const tally: PollTally = {
      feed: 'incidents',
      pages: 1,
      stored: 1,
      started: 0,
      outcome: 'caught_up',
      untold,
    };
    const answers = [ok(tally)];
    const tick = async () => {
      const answer = answers.shift();
      if (answer === undefined) controller.abort();
      return answer ?? ok(undefined);
    };
    await pollLoop(tick, controller.signal, logger, 1);
    expect(lines).toMatchObject([
      { level: 'info', message: 'feed polled', feed: 'incidents' },
      { level: 'warn', message: 'sightings told to no card', feed: 'incidents', sightings: untold },
    ]);
    expect(lines[0]).not.toHaveProperty('untold');
  });

  test('polls again at once after a tick that read a feed, sleeps when none is due or a tick failed, and stops on abort', async () => {
    const controller = new AbortController();
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    const tally: PollTally = { feed: 'cards', pages: 1, stored: 1, started: 1, outcome: 'more' };
    const lost = mapDatabaseFailure(new Error('Connection terminated unexpectedly'), 'statement');
    if (lost === undefined) throw new Error('the driver failure did not map');
    const answers = [ok(tally), ok(undefined), err(lost)];
    const ticks: number[] = [];
    const tick = async () => {
      ticks.push(Date.now());
      const answer = answers.shift();
      if (answer === undefined) controller.abort();
      return answer ?? ok(undefined);
    };
    await pollLoop(tick, controller.signal, logger, 20);
    const messages = lines.map((line) => z.object({ message: z.string() }).parse(JSON.parse(line)));
    expect(ticks).toHaveLength(4);
    expect((ticks[1] ?? 0) - (ticks[0] ?? 0)).toBeLessThan(15);
    expect((ticks[2] ?? 0) - (ticks[1] ?? 0)).toBeGreaterThanOrEqual(15);
    expect((ticks[3] ?? 0) - (ticks[2] ?? 0)).toBeGreaterThanOrEqual(15);
    expect(messages.map((entry) => entry.message)).toEqual(['feed polled', 'feed poll failed']);
  });
});

const forge: Forge = {
  head: async () => ok(undefined),
  branch: async () => ok(undefined),
  commit: async () => ok({ sha: 'a'.repeat(40) }),
  pull: async () =>
    ok({
      number: 1,
      url: 'https://example.com/1',
      head: 'h',
      headSha: 's',
      draft: false,
      state: 'open',
    }),
  findPull: async () => ok(undefined),
  openDraft: async () =>
    ok({
      number: 1,
      url: 'https://example.com/1',
      head: 'h',
      headSha: 's',
      draft: true,
      state: 'open',
    }),
  checks: async () => ok([]),
  rerun: async () => ok(undefined),
  ready: async () => ok(undefined),
};

const forgeOnly = defineExtension({
  name: 'forgery',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  forge: () => forge,
});

describe('the forges of a worker', () => {
  test('builds the forge of every mount that declares one, whatever the projects feed from', () => {
    const sources = sourcesOf([...mounts, forgeOnly({}, { id: 'code' })], context, []);
    if (!sources.ok) throw new Error('the sources did not build');
    expect([...sources.value.forges.keys()]).toEqual(['code']);
  });

  test('refuses two forges when a repository names neither, and takes the one it names', () => {
    const two = [...mounts, forgeOnly({}, { id: 'code' }), forgeOnly({}, { id: 'public' })];
    expect(sourcesOf(two, context, [projectWith([])])).toMatchObject({
      ok: false,
      error: [{ code: 'error_repository_forge_unnamed' }],
    });
    const file = ProjectFile.parse({
      project: { name: 'qa' },
      repositories: [{ url: 'https://example.com/qa', forge: 'public' }],
    });
    const named = { folder: '/w/projects/qa', file };
    expect(sourcesOf(two, context, [named]).ok).toBe(true);
  });
});

/** Every text the public mounts below were asked to post, in order. */
const posted: string[] = [];

/** Agent text that names a card of the private tracker by key and link, and the public forge's own issue by reference and link. */
const named =
  'Fixed as ABC-123 asked, see https://board.example.com/acme/issue/ABC-123 and acme/app#7 at https://code.example.com/acme/app/issues/7';

const kept = 'Fixed as  asked, see  and acme/app#7 at https://code.example.com/acme/app/issues/7';

/**
 * Builds a tracker that records the text of each write.
 * @returns The tracker.
 */
function postingTracker(): Tracker {
  return {
    keyPrefixes: async () => ok([]),
    write: async (write) => {
      posted.push(write.desired);
      return ok({ remoteId: 'comment-1' });
    },
    find: async () => ok('absent'),
  };
}

const privateBoard = defineExtension({
  name: 'private-board',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  links: ['board.example.com'],
  tracker: () => ({ ...postingTracker(), keyPrefixes: async () => ok(['ABC']) }),
});

const publicCode = defineExtension({
  name: 'public-code',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  links: ['code.example.com'],
  feeder: () => ({
    ...feeder,
    silence: async (closing) => {
      posted.push(closing.note);
      return ok(undefined);
    },
  }),
  tracker: postingTracker,
  forge: () => ({
    ...forge,
    openDraft: async (request) => {
      posted.push(request.title, request.body);
      return forge.openDraft(request, signal);
    },
  }),
});

describe('what a forge mount posts', () => {
  const mounted = [privateBoard({}, { id: 'board' }), publicCode({}, { id: 'code' })];
  const projects = [projectWith([{ mount: 'code', workflow: 'card.to-pr', tracker: 'board' }])];

  test("drops another mount's keys and links from a pull request, a comment on its own issue and a closed finding's note, in a repository the forge cannot tell is private", async () => {
    const sources = sourcesOf(mounted, context, projects);
    if (!sources.ok) throw new Error('the sources did not build');
    posted.length = 0;
    const draft = {
      repository: 'acme/app',
      head: 'b',
      base: 'main',
      title: named,
      body: named,
    } as const;
    await sources.value.forges.get('code')?.openDraft(draft, signal);
    const comment = { ...owed('code', 'comment:question'), desired: named };
    await sources.value.owed.write(comment, signal);
    const closing = { upstreamId: upstreamId.parse('acme/app#3'), note: named } as const;
    const alert = { ...closing, reason: 'accepted', decidedAt: '2026-12-06T00:00:00Z' } as const;
    await sources.value.feeders.get('code')?.feeder.silence?.(alert, signal);
    expect(posted).toEqual([kept, kept, kept, kept]);
  });

  test('keeps the keys and links of a comment posted on the private tracker the card lives on', async () => {
    const sources = sourcesOf(mounted, context, projects);
    if (!sources.ok) throw new Error('the sources did not build');
    posted.length = 0;
    await sources.value.owed.write(
      { ...owed('board', 'comment:question'), desired: named },
      signal,
    );
    expect(posted).toEqual([named]);
  });
});

const notifier: Notifier = {
  post: async () => ok({ thread: 'thread-1' }),
  find: async () => ok('absent'),
};

const notices = defineExtension({
  name: 'notices',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  notifier: () => notifier,
});

describe('the notifiers of a worker', () => {
  test('takes the notifier of the mount that declares one, and has none without such a mount', () => {
    const sources = sourcesOf([...mounts, notices({}, { id: 'chat' })], context, []);
    const bare = sourcesOf(mounts, context, []);
    expect(sources.ok ? [...sources.value.notifiers] : []).toEqual([['chat', notifier]]);
    expect(bare.ok ? bare.value.notifiers.size : 1).toBe(0);
  });

  test('takes the notifier of every mount that declares one, in mount order', () => {
    const sources = sourcesOf(
      [notices({}, { id: 'chat' }), ...mounts, notices({}, { id: 'mail' })],
      context,
      [],
    );
    expect(sources.ok ? [...sources.value.notifiers.keys()] : []).toEqual(['chat', 'mail']);
  });
});

describe('the settings of a project for an extension', () => {
  test('start no worker when no mounted extension takes them', () => {
    const file = ProjectFile.parse({
      project: { name: 'qa' },
      repositories: [{ url: 'https://example.com/qa' }],
      extensions: { cards: { folder: 'app' } },
    });
    expect(sourcesOf(mounts, context, [{ folder: '/w/projects/qa', file }])).toMatchObject({
      ok: false,
      error: [{ code: 'error_project_extension_unknown' }],
    });
  });
});

describe('releases', () => {
  const ledger = defineExtension({
    name: 'ledger',
    version: '1.0.0',
    options: z.strictObject({}).default({}),
    environment: z.object({}),
    releases: () => ({ running: async () => ok({ kind: 'empty' as const }) }),
  });

  /**
   * Builds a project whose merged fixes wait on a releases mount.
   * @param mount The `[releases]` mount.
   * @returns The loaded project.
   */
  function releasing(mount: string): Project {
    const file = ProjectFile.parse({
      project: { name: 'qa' },
      repositories: [{ url: 'https://example.com/qa' }],
      releases: { mount, service: 'web' },
    });
    return { folder: '/w/projects/qa', file };
  }

  test('builds the releases of each mount a project names, and no other', () => {
    const sources = sourcesOf(
      [...mounts, ledger({}, { id: 'ledger' }), ledger({}, { id: 'spare-ledger' })],
      context,
      [releasing('ledger')],
    );
    expect(sources.ok && [...sources.value.releases.keys()]).toEqual(['ledger']);
  });

  test('refuses a project whose releases mount has no releases capability', () => {
    expect(sourcesOf(mounts, context, [releasing('cards')])).toMatchObject({
      ok: false,
      error: [{ code: 'error_releases_unmounted' }],
    });
    expect(sourcesOf(mounts, context, [releasing('nowhere')])).toMatchObject({
      ok: false,
      error: [{ code: 'error_releases_unmounted' }],
    });
  });
});

describe('evidence', () => {
  const screens = defineExtension({
    name: 'screens',
    version: '1.0.0',
    options: z.strictObject({}).default({}),
    environment: z.object({ SCREENS_TOKEN: z.string().min(1) }),
    evidence: () => ({ collect: async () => ok({ section: '', files: [] }) }),
  });

  test('builds every mounted evidence provider in mount order, needing no project to name it', () => {
    const sources = sourcesOf(
      [screens({}, { id: 'phone' }), ...mounts, screens({}, { id: 'desktop' })],
      { ...context, environment: { ...context.environment, SCREENS_TOKEN: 'token' } },
      [],
    );
    expect(sources.ok && [...sources.value.evidence.keys()]).toEqual(['phone', 'desktop']);
  });

  test('refuses an evidence provider that cannot be built', () => {
    expect(sourcesOf([screens()], context, [])).toMatchObject({
      ok: false,
      error: [{ code: 'error_extension_setup_invalid' }],
    });
  });
});

describe('agent tools', () => {
  const vendor = defineExtension({
    name: 'vendor',
    version: '1.0.0',
    options: z.strictObject({}).default({}),
    environment: z.object({ VENDOR_TOKEN: z.string().min(1) }),
    tools: [
      {
        name: 'look',
        description: 'Looks one thing up.',
        reads: true,
        input: z.strictObject({}),
        run: () => Promise.resolve(ok('found')),
      },
    ],
  });

  test('builds the tools of every mount, each named after its mount', () => {
    const sources = sourcesOf(
      [vendor({}, { id: 'one' }), ...mounts, vendor({}, { id: 'two' })],
      { ...context, environment: { ...context.environment, VENDOR_TOKEN: 'token' } },
      [],
    );
    expect(sources.ok && sources.value.tools.map((tool) => tool.name)).toEqual([
      'one__look',
      'two__look',
    ]);
  });

  test('refuses a tool whose input has no JSON schema, as the worker starts', () => {
    const twin = defineExtension({
      ...vendor.definition,
      name: 'twin',
      environment: z.object({}),
      tools: [
        {
          name: 'look',
          description: 'Looks one thing up.',
          reads: true,
          input: z.strictObject({
            left: z.string().meta({ id: 'side' }),
            right: z.number().meta({ id: 'side' }),
          }),
          run: () => Promise.resolve(ok('found')),
        },
      ],
    });
    expect(sourcesOf([twin()], context, [])).toMatchObject({
      ok: false,
      error: [{ code: 'error_capability_invalid' }],
    });
  });

  test('refuses the tools of a mount that cannot be built', () => {
    expect(sourcesOf([vendor()], context, [])).toMatchObject({
      ok: false,
      error: [{ code: 'error_extension_setup_invalid' }],
    });
  });
});

describe('slot environments', () => {
  const stack = defineExtension({
    name: 'stack',
    version: '1.0.0',
    options: z.strictObject({}).default({}),
    environment: z.object({}),
    slotEnvironment: () => ({
      acquire: async () => ok({ variables: {}, release: async () => ok(undefined) }),
    }),
  });

  /**
   * Builds a project whose runs get a slot environment from a mount.
   * @param name The project's name.
   * @param mount The `[slot_environment]` mount.
   * @returns The loaded project.
   */
  function stacked(name: string, mount: string): Project {
    const file = ProjectFile.parse({
      project: { name },
      repositories: [{ url: `https://example.com/${name}` }],
      slot_environment: { mount },
    });
    return { folder: `/w/projects/${name}`, file };
  }

  const plain: Project = {
    folder: '/w/projects/qa',
    file: ProjectFile.parse({
      project: { name: 'qa' },
      repositories: [{ url: 'https://example.com/qa' }],
    }),
  };

  test('builds the slot environment of each project that names a mount, by project', () => {
    const sources = sourcesOf([...mounts, stack({}, { id: 'acme-stack' })], context, [
      stacked('web', 'acme-stack'),
      stacked('api', 'acme-stack'),
      plain,
    ]);
    expect(sources.ok && [...sources.value.environments.keys()]).toEqual(['web', 'api']);
  });

  test('refuses a project whose slot environment mount has no slot environment', () => {
    expect(sourcesOf(mounts, context, [stacked('web', 'cards')])).toMatchObject({
      ok: false,
      error: [{ code: 'error_slot_environment_unmounted' }],
    });
    expect(sourcesOf(mounts, context, [stacked('web', 'nowhere')])).toMatchObject({
      ok: false,
      error: [{ code: 'error_slot_environment_unmounted' }],
    });
  });
});

describe('watchLoop', () => {
  test('logs a pass under the name of what it watches', async () => {
    const controller = new AbortController();
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    await watchLoop(
      'deploy',
      async () => {
        controller.abort();
        return ok({ checked: 1, live: 1, overdue: 0, failed: 0 });
      },
      controller.signal,
      logger,
      1,
    );
    expect(lines.filter((line) => line.includes('deploys watched'))).toHaveLength(1);
  });

  test('warns once for each run a pass could not judge, with its run, stage and code', async () => {
    const controller = new AbortController();
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    const failure: WatchFailure = {
      kind: 'failed',
      stage: 'placement',
      code: 'error_example_unauthenticated',
      retry: 'permanent',
      operation: 'releases.running',
      runId: '01a20000-0000-7000-8000-000000000001',
    };
    await watchLoop(
      'deploy',
      async () => {
        controller.abort();
        return ok({ checked: 1, live: 0, overdue: 0, failed: 1, failures: [failure] });
      },
      controller.signal,
      logger,
      1,
    );
    const warned = lines.filter((line) => line.includes('deploy watch failed for a run'));
    expect(warned.map((line): unknown => JSON.parse(line))).toMatchObject([
      { level: 'warn', ...failure },
    ]);
    expect(lines.find((line) => line.includes('deploys watched'))).not.toContain('failures');
  });

  test('warns again for a run only when its failure is new or its code changed', async () => {
    const controller = new AbortController();
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    const failure = (runId: string, code: string): WatchFailure => ({
      kind: 'failed',
      stage: 'placement',
      code,
      retry: 'permanent',
      operation: 'releases.running',
      runId,
    });
    const first = '01a20000-0000-7000-8000-000000000001';
    const second = '01a20000-0000-7000-8000-000000000002';
    const passes: (readonly WatchFailure[])[] = [
      [failure(first, 'error_example_unauthenticated')],
      [
        failure(first, 'error_example_unauthenticated'),
        failure(second, 'error_example_unauthenticated'),
      ],
      [
        failure(first, 'error_example_unavailable'),
        failure(second, 'error_example_unauthenticated'),
      ],
      [],
      [failure(first, 'error_example_unavailable')],
    ];
    let pass = 0;
    await watchLoop(
      'deploy',
      async () => {
        const failures = passes[pass] ?? [];
        pass += 1;
        if (pass === passes.length) controller.abort();
        return ok({ checked: 2, live: 0, overdue: 0, failed: failures.length, failures });
      },
      controller.signal,
      logger,
      1,
    );
    const warned = lines
      .filter((line) => line.includes('deploy watch failed for a run'))
      .map((line): unknown => JSON.parse(line));
    expect(warned).toMatchObject([
      { runId: first, code: 'error_example_unauthenticated' },
      { runId: second, code: 'error_example_unauthenticated' },
      { runId: first, code: 'error_example_unavailable' },
      { runId: first, code: 'error_example_unavailable' },
    ]);
  });

  test('runs a watch pass, logs what it signalled or failed, sleeps, and stops when the signal aborts', async () => {
    const controller = new AbortController();
    const lines: string[] = [];
    const logger = createLogger((line) => {
      lines.push(line);
    });
    const tallies: PullTally[] = [
      { checked: 2, closed: 1, failed: 0, failures: [] },
      { checked: 0, closed: 0, failed: 0, failures: [] },
    ];
    let passes = 0;
    await watchLoop(
      'pull',
      async () => {
        const tally = tallies[passes] ?? { checked: 0, closed: 0, failed: 0, failures: [] };
        passes += 1;
        if (passes === 2) controller.abort();
        return ok(tally);
      },
      controller.signal,
      logger,
      1,
    );
    expect(passes).toBe(2);
    expect(lines.filter((line) => line.includes('pulls watched'))).toHaveLength(1);
  });
});

const heard: Channel = {
  service: 'Slack',
  listen: async () => ok(undefined),
  reply: async () => ok(undefined),
};

const later: Channel = {
  service: 'Slack',
  listen: async () => ok(undefined),
  reply: async () => ok(undefined),
};

const chat = defineExtension({
  name: 'chat',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  channel: () => heard,
});

const other = defineExtension({
  name: 'other',
  version: '1.0.0',
  options: z.strictObject({}).default({}),
  environment: z.object({}),
  channel: () => later,
});

describe('the channel of a worker', () => {
  test('takes the channel of the first mount that offers one, passing over a mount that offers none', () => {
    const silent = defineExtension({
      name: 'silent',
      version: '1.0.0',
      options: z.strictObject({}).default({}),
      environment: z.object({}),
      channel: () => undefined,
    });
    const offered = [
      silent({}, { id: 'silent' }),
      chat({}, { id: 'chat' }),
      other({}, { id: 'other' }),
    ];
    const sources = sourcesOf(offered, context, []);
    expect(sources.ok && sources.value.channel).toBe(heard);
    const none = sourcesOf([silent({}, { id: 'silent' })], context, []);
    expect(none.ok && none.value.channel).toBeUndefined();
  });
});
