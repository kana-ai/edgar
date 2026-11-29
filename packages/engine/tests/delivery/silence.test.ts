import { describe, expect, test } from 'bun:test';
import { err, ok, upstreamId, type Feeder, type Silence } from '@edgar/core';
import type { JsonValue } from '@edgar/database';
import type { OutboxMessage } from '../../src/delivery/outbox';
import { deliverSilence, silenceSubscriber } from '../../src/delivery/silence';

const signal = new AbortController().signal;

const owed = {
  mount: 'github-alerts',
  upstreamId: 'acme/api/dependabot/7',
  note: 'We accept this: the tool only runs in tests.',
  reason: 'accepted',
  decidedAt: '2026-11-20T10:00:00.000Z',
};

/**
 * Builds a claimed outbox message for the silence subscriber.
 * @param payload The payload.
 * @returns The message.
 */
function messageOf(payload: JsonValue): OutboxMessage {
  return {
    id: 'row-1',
    subscriber: silenceSubscriber,
    runId: null,
    dedupeKey: 'silence:c-1',
    payload,
    attempts: 1,
    maxAttempts: 10,
    lease: { epoch: 1, tokenHash: Buffer.from('hash') },
  };
}

/**
 * Builds a feeder whose silence records what it was asked.
 * @param asked Where each request goes.
 * @returns The feeder.
 */
function silencing(asked: Silence[]): Feeder {
  return {
    poll: async () => err(unreachable),
    silence: async (silence) => {
      asked.push(silence);
      return ok(undefined);
    },
  };
}

const unreachable = {
  code: 'error_test_unreachable',
  kind: 'internal',
  message: 'not polled',
  fix: 'none',
  retry: 'permanent',
  progress: 'not_sent',
  provider: 'test',
  operation: 'poll',
  target: undefined,
  vendorCode: undefined,
  cause: undefined,
} as const;

describe('deliverSilence', () => {
  test("hands the owed finding to its mount's feeder, exactly as it was owed", async () => {
    const asked: Silence[] = [];
    const feeders = new Map([['github-alerts', silencing(asked)]]);
    const sent = await deliverSilence(feeders, messageOf(owed), signal);
    expect(sent).toEqual({ ok: true, value: undefined });
    expect(asked).toEqual([
      {
        upstreamId: upstreamId.parse('acme/api/dependabot/7'),
        note: owed.note,
        reason: 'accepted',
        decidedAt: owed.decidedAt,
      },
    ]);
  });

  test('hands over a finding owed with the stable keys of what it holds, without them', async () => {
    const asked: Silence[] = [];
    const feeders = new Map([['github-alerts', silencing(asked)]]);
    const findings = ['acme/api|GHSA-aaaa-bbbb-cccc|package.json'];
    const sent = await deliverSilence(feeders, messageOf({ ...owed, findings }), signal);
    expect(sent).toEqual({ ok: true, value: undefined });
    expect(asked).toEqual([
      {
        upstreamId: upstreamId.parse('acme/api/dependabot/7'),
        note: owed.note,
        reason: 'accepted',
        decidedAt: owed.decidedAt,
      },
    ]);
  });

  test('passes on what the feeder refused, so the outbox retries or gives up as the failure says', async () => {
    const refusing: Feeder = {
      poll: async () => err(unreachable),
      silence: async () => err(unreachable),
    };
    const sent = await deliverSilence(
      new Map([['github-alerts', refusing]]),
      messageOf(owed),
      signal,
    );
    expect(sent).toMatchObject({ ok: false, error: { code: 'error_test_unreachable' } });
  });

  test.each([
    ['no feeder', new Map<string, Feeder>()],
    [
      'a feeder that cannot close findings',
      new Map([['github-alerts', { poll: async () => err(unreachable) }]]),
    ],
  ] as const)(
    'retries a mount with %s, as a worker with a newer release or settings may close it',
    async (_name, feeders) => {
      const sent = await deliverSilence(feeders, messageOf(owed), signal);
      expect(sent).toMatchObject({
        ok: false,
        error: { code: 'error_silence_unsupported', retry: 'temporary', progress: 'not_sent' },
      });
    },
  );

  const { mount: _mount, ...unmounted } = owed;
  const malformed: readonly JsonValue[] = [
    { ...owed, reason: 'because' },
    { ...owed, note: '' },
    unmounted,
    'not an object',
  ];

  test.each(malformed)('refuses for good a payload of the wrong shape', async (payload) => {
    const asked: Silence[] = [];
    const feeders = new Map([['github-alerts', silencing(asked)]]);
    const sent = await deliverSilence(feeders, messageOf(payload), signal);
    expect(sent).toMatchObject({
      ok: false,
      error: { code: 'error_silence_invalid', retry: 'permanent' },
    });
    expect(asked).toEqual([]);
  });
});
