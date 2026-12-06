import { describe, expect, test } from 'bun:test';
import {
  ok,
  operationId,
  runId,
  type CardRequest,
  type OwedWrite as TrackerWrite,
  type Tracker,
} from '@edgar/core';
import type { OwedWrite } from '../../src/delivery/owed';
import { settlementOf } from '../../src/delivery/drain';
import { trackerMounts, trackerTarget } from '../../src/feeds/lanes';

const signal = new AbortController().signal;

/**
 * Builds a claimed owed write.
 * @param overrides The fields that differ from a good comment.
 * @returns The write.
 */
function owed(overrides: Partial<OwedWrite> = {}): OwedWrite {
  return {
    id: '019ac8a0-0000-7000-8000-000000000001',
    extension: 'cards',
    target: 'card-1',
    slot: 'comment:summary',
    desired: 'Done.',
    version: 1,
    runId: runId.parse('019ac8a0-0000-7000-8000-000000000002'),
    attempts: 1,
    possiblySent: false,
    lease: { epoch: 1, tokenHash: Buffer.alloc(32) },
    ...overrides,
  };
}

const calls: string[] = [];

const tracker: Tracker = {
  keyPrefixes: async () => ok([]),
  write: async (write) => {
    calls.push(`write ${write.slot}`);
    return ok({ remoteId: 'comment-1' });
  },
  find: async (write) => {
    calls.push(`find ${write.slot}`);
    return ok('absent');
  },
};

const target = trackerTarget(new Map([['cards', tracker]]));

describe('trackerTarget', () => {
  test('retries a write no tracker serves, never sent, naming its mount and slot, as a worker with newer settings may serve it', async () => {
    const refused = await target.write(owed({ extension: 'team-cards' }), signal);
    expect(refused).toMatchObject({
      ok: false,
      error: {
        code: 'error_owed_unroutable',
        kind: 'not_found',
        retry: 'temporary',
        progress: 'not_sent',
      },
    });
    expect(!refused.ok && 'message' in refused.error && refused.error.message).toContain(
      'team-cards',
    );
    expect(await target.find(owed({ extension: 'team-cards' }), signal)).toMatchObject({
      ok: false,
      error: { kind: 'not_found' },
    });
  });

  test.each([
    ['a slot this release does not know', { slot: 'title' }],
    ['a comment slot without an id', { slot: 'comment:' }],
  ] as const)(
    'retries %s before any call, as a worker on a newer release may know it',
    async (_case, overrides) => {
      calls.length = 0;
      const retried = {
        ok: false,
        error: {
          code: 'error_owed_slot_unknown',
          kind: 'conflict',
          retry: 'temporary',
          progress: 'not_sent',
        },
      };
      expect([
        await target.write(owed(overrides), signal),
        await target.find(owed(overrides), signal),
      ]).toMatchObject([retried, retried]);
      expect(calls).toEqual([]);
    },
  );

  test('keeps a row with an unknown slot until its attempts run out, and writes it once a worker knows the slot', async () => {
    calls.length = 0;
    const older = await target.write(owed({ slot: 'pin:top' }), signal);
    expect([settlementOf(older, 1, 10), settlementOf(older, 10, 10)]).toEqual(['retrying', 'dead']);
    const newer = await target.write(owed({ slot: 'labels:stage' }), signal);
    expect(settlementOf(newer, 2, 10)).toBe('delivered');
    expect(calls).toEqual(['write labels:stage']);
  });

  test.each([
    ['a value that is not text', { desired: { state: 'done' } }],
    ['an empty card id', { target: '' }],
  ] as const)('refuses %s as invalid before any call', async (_case, overrides) => {
    calls.length = 0;
    const refused = {
      ok: false,
      error: {
        code: 'error_owed_unwritable',
        kind: 'invalid',
        retry: 'permanent',
        progress: 'not_sent',
      },
    };
    expect([
      await target.write(owed(overrides), signal),
      await target.find(owed(overrides), signal),
    ]).toMatchObject([refused, refused]);
    expect(calls).toEqual([]);
  });

  test('reads back from five minutes before the row was first owed, so a clock ahead of the tracker misses nothing', async () => {
    const seen: Date[] = [];
    const recording = trackerTarget(
      new Map([
        [
          'cards',
          {
            ...tracker,
            find: async (write) => {
              seen.push(write.queuedAt);
              return ok('absent' as const);
            },
          },
        ],
      ]),
    );
    await recording.find(owed(), signal);
    expect(seen.map((at) => at.getTime())).toEqual([0x019ac8a00000 - 5 * 60 * 1000]);
  });

  test('passes the comment a reply answers, under a reply slot keyed by the comment id', async () => {
    const seen: TrackerWrite[] = [];
    const recording = trackerTarget(
      new Map([
        [
          'cards',
          {
            ...tracker,
            write: async (write) => {
              seen.push(write);
              return ok({ remoteId: 'comment-2' });
            },
          },
        ],
      ]),
    );
    const reply = owed({
      slot: 'comment:reply:5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01',
      parentId: 'c-1',
    });
    expect(await recording.write(reply, signal)).toEqual(
      ok({ comment: 'comment-2', tracker: 'cards' }),
    );
    await recording.write(owed(), signal);
    expect(seen.map((write) => [write.slot, write.parentId, 'parentId' in write])).toEqual([
      ['comment:reply:5b1f7c2e-8d3a-4f6b-9c21-0a7e4d9b1c01', 'c-1', true],
      ['comment:summary', undefined, false],
    ]);
  });

  test("tells the run's own journal why a write was skipped, and settles the write; a write of no run tells nobody", async () => {
    const skips: [string, string | null, string][] = [];
    const skipping = trackerTarget(
      new Map([
        [
          'cards',
          {
            ...tracker,
            write: async () =>
              ok({ remoteId: 'card-1', skipped: 'no active user has the address' }),
          },
        ],
      ]),
      async (write, reason) => {
        skips.push([write.slot, write.runId, reason]);
        return ok(undefined);
      },
    );
    const move = owed({ slot: 'status', desired: '{}' });
    expect(await skipping.write(move, signal)).toEqual(ok(undefined));
    expect(await skipping.write({ ...move, runId: null }, signal)).toEqual(ok(undefined));
    expect(skips).toEqual([['status', move.runId, 'no active user has the address']]);
  });

  test('routes nothing to a tracker under the "none" mount', async () => {
    const routed = trackerTarget(new Map([['none', tracker]]));
    expect(await routed.write(owed({ extension: 'none' }), signal)).toMatchObject({
      ok: false,
      error: { kind: 'not_found' },
    });
  });

  test('passes an assignee write to the tracker of its mount', async () => {
    calls.length = 0;
    expect(await target.write(owed({ slot: 'assignee', desired: 'self' }), signal)).toEqual(
      ok(undefined),
    );
    expect(calls).toEqual(['write assignee']);
  });

  test('passes the write when the tracker took it, with its remote id dropped', async () => {
    calls.length = 0;
    expect(await target.write(owed({ slot: 'status' }), signal)).toEqual(ok(undefined));
    expect(calls).toEqual(['write status']);
  });

  test("answers a comment with the id the tracker gave it, so feeds know it as Edgar's own, and keeps no id of any other slot", async () => {
    expect(await target.write(owed(), signal)).toEqual(
      ok({ comment: 'comment-1', tracker: 'cards' }),
    );
    expect(await target.write(owed({ slot: 'reaction:seen' }), signal)).toEqual(ok(undefined));
  });

  test("scopes a comment's id by its mount's extension, never the mount, whether it was written, read back or chosen before the send", async () => {
    const chooser: Tracker = {
      ...tracker,
      find: async () => ok({ comment: 'comment-found' }),
      commentId: (write) => `chosen-${write.operationId}`,
    };
    const scoped = trackerTarget(
      new Map([
        ['cards', chooser],
        ['plain', tracker],
      ]),
      undefined,
      new Map([['cards', 'board']]),
    );
    const write = owed();
    expect(await scoped.write(write, signal)).toEqual(
      ok({ comment: 'comment-1', tracker: 'board' }),
    );
    expect(await scoped.find(write, signal)).toEqual(
      ok({ comment: 'comment-found', tracker: 'board' }),
    );
    expect(scoped.own?.(write)).toEqual({
      comment: `chosen-${operationId(write.id, write.version)}`,
      tracker: 'board',
    });
    expect(scoped.own?.(owed({ slot: 'status' }))).toBeUndefined();
    expect(scoped.own?.(owed({ extension: 'plain' }))).toBeUndefined();
  });
});

describe('trackerTarget file', () => {
  const card = {
    title: 'Database timeouts',
    body: 'The api times out.',
    labels: ['incident'],
    assign: false,
  };
  const filed = ok({ key: 'ENG-9', url: 'https://example.com/ENG-9' });

  test('files the card a row owes under the row operation id, the same key on a resend, and never reads back', async () => {
    const asked: CardRequest[] = [];
    const filer: Tracker = {
      ...tracker,
      file: async (request) => {
        asked.push(request);
        return filed;
      },
    };
    const filing = trackerTarget(new Map([['cards', filer]]));
    const write = owed({
      slot: 'file',
      target: 'run-1:0123456789abcdef',
      desired: JSON.stringify(card),
    });
    expect(await filing.find({ ...write, possiblySent: true }, signal)).toEqual(ok('absent'));
    expect(await filing.write(write, signal)).toEqual(filed);
    expect(await filing.write(write, signal)).toEqual(filed);
    const key = operationId(write.id, write.version);
    expect(asked).toEqual([
      { ...card, key },
      { ...card, key },
    ]);
  });

  test('files a card under the key its row names, so its id is known before it is filed', async () => {
    const asked: CardRequest[] = [];
    const filer: Tracker = {
      ...tracker,
      file: async (request) => {
        asked.push(request);
        return filed;
      },
    };
    const filing = trackerTarget(new Map([['cards', filer]]));
    const write = owed({ slot: 'file', desired: JSON.stringify({ ...card, key: 'finding-1' }) });
    expect(await filing.write({ ...write, version: 2 }, signal)).toEqual(filed);
    expect(asked).toEqual([{ ...card, key: 'finding-1' }]);
  });

  test('refuses a file row on a tracker that files no cards, or with a value that is no card', async () => {
    const refused = { ok: false, error: { code: 'error_owed_unwritable', retry: 'permanent' } };
    const write = owed({ slot: 'file', desired: JSON.stringify(card) });
    expect(await target.write(write, signal)).toMatchObject(refused);
    const filer: Tracker = { ...tracker, file: async () => filed };
    const filing = trackerTarget(new Map([['cards', filer]]));
    expect(await filing.write({ ...write, desired: '{"title":""}' }, signal)).toMatchObject(
      refused,
    );
  });
});

describe('trackerMounts', () => {
  test('lists each mount a feed writes back to once, leaving out "none"', () => {
    expect([
      ...trackerMounts([
        { workflow: 'test.flow', tracker: 'none' },
        { workflow: 'test.flow', tracker: 'private-cards' },
        { workflow: 'other.flow', tracker: 'private-cards' },
      ]),
    ]).toEqual(['private-cards']);
  });
});
