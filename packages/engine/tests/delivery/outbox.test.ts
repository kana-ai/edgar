import { describe, expect, test } from 'bun:test';
import { ok, type CallFailure, type Result } from '@edgar/core';
import type { JsonValue } from '@edgar/database';
import { outwardRedactor } from '../../src/delivery/owe';
import { extraNotifierSubscriber, notifierSubscriber } from '../../src/delivery/notify';
import { outboxLane, type OutboxMessage, type OutboxSent } from '../../src/delivery/outbox';
import { fakeSecrets } from '../secrets';

/** A credential value the process holds, of no known shape, made fresh for each run. */
const credential = `workspace-${crypto.randomUUID()}`;

/**
 * Sends one message through the outbox lane and keeps the payload its sender was handed.
 * @param subscriber The subscriber, such as the Slack or the email notifier.
 * @param payload The payload as it was queued.
 * @returns The payload the sender saw.
 */
async function sentPayload(subscriber: string, payload: JsonValue): Promise<string> {
  const seen: JsonValue[] = [];
  const sender = async (message: OutboxMessage): Promise<Result<OutboxSent, CallFailure>> => {
    seen.push(message.payload);
    return ok(undefined);
  };
  const lane = outboxLane(sender, 'test-release', outwardRedactor([credential]));
  const message: OutboxMessage = {
    id: crypto.randomUUID(),
    subscriber,
    runId: null,
    dedupeKey: 'run:ended',
    payload,
    attempts: 1,
    maxAttempts: 3,
    lease: { epoch: 1, tokenHash: Buffer.from('lease') },
  };
  const sent = await lane.send(message, new AbortController().signal);
  expect(sent.ok).toBe(true);
  return JSON.stringify(seen);
}

const ports = [
  ['slack', notifierSubscriber],
  ['email', extraNotifierSubscriber('email')],
] as const;

describe('outboxLane', () => {
  for (const [port, subscriber] of ports)
    for (const [shape, secret] of fakeSecrets(credential))
      test(`hands the ${port} notifier an ended notice with its ${shape} redacted`, async () => {
        const notice = {
          kind: 'ended',
          outcome: 'stopped',
          card: { id: 'ACME-1', title: 'Fix the build' },
          text: `The run failed: the check printed ${secret} and stopped.`,
          link: 'https://edgar.example.com/runs/1',
        };
        const sent = await sentPayload(subscriber, notice);
        expect(sent).not.toContain(secret);
        expect(sent).toContain('[redacted]');
        expect(sent).toContain('Fix the build');
      });
});
