import { describe, expect, test } from 'bun:test';
import { builtInDelivery, builtInOwedTarget } from '../../src/workflows/builtin';
import type { OutboxMessage } from '../../src/delivery/outbox';
import { demoSubscriber } from '../../src/workflows/demo';
import type { OwedWrite } from '../../src/delivery/owed';

const write: OwedWrite = {
  id: '01900000-0000-7000-8000-000000000002',
  extension: 'github',
  target: 'octo/example#12',
  slot: 'comment:opened',
  desired: 'Opened.',
  version: 1,
  runId: null,
  attempts: 1,
  possiblySent: false,
  lease: { epoch: 1, tokenHash: Buffer.from('hash') },
};

describe('builtInOwedTarget', () => {
  test('retries a write for a mount no tracker serves, with a code and a message naming the mount and slot', async () => {
    const sent = await builtInOwedTarget.write(write, new AbortController().signal);
    expect(sent).toMatchObject({
      ok: false,
      error: {
        code: 'error_owed_unroutable',
        kind: 'not_found',
        retry: 'temporary',
        progress: 'not_sent',
        message:
          'No mounted tracker takes writes for github, so the comment:opened write had nowhere to go.',
      },
    });
    expect(await builtInOwedTarget.find(write, new AbortController().signal)).toMatchObject({
      ok: false,
      error: { code: 'error_owed_unroutable' },
    });
  });
});

describe('builtInDelivery', () => {
  const message: OutboxMessage = {
    id: '01900000-0000-7000-8000-000000000003',
    subscriber: 'board',
    runId: null,
    dedupeKey: 'board:1',
    payload: {},
    attempts: 1,
    maxAttempts: 10,
    lease: { epoch: 1, tokenHash: Buffer.from('hash') },
  };

  test('delivers the demo marker', async () => {
    expect(await builtInDelivery({ ...message, subscriber: demoSubscriber })).toEqual({
      ok: true,
      value: undefined,
    });
  });

  test('retries a message for a subscriber this release does not serve, naming it, as a worker on a newer release may serve it', async () => {
    const sent = await builtInDelivery(message);
    expect(sent).toMatchObject({
      ok: false,
      error: {
        code: 'error_outbox_unroutable',
        kind: 'conflict',
        retry: 'temporary',
        progress: 'not_sent',
      },
    });
    expect(!sent.ok && 'message' in sent.error && sent.error.message).toContain('board');
  });
});
