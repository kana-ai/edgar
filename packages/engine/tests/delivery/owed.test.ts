import { describe, expect, test } from 'bun:test';
import { ok } from '@edgar/core';
import type { JsonValue } from '@edgar/database';
import { outward, outwardRedactor } from '../../src/delivery/owe';
import { owedLane, type OwedTarget, type OwedWrite } from '../../src/delivery/owed';
import { fakeSecrets } from '../secrets';

describe('outward', () => {
  test('redacts every key shape in a text, and in the texts and keys of nested JSON', () => {
    const github = `ghp_${'a'.repeat(36)}`;
    const slack = `xoxb-${'1'.repeat(12)}-abcdef`;
    expect(outward(`I stopped: the log shows ${github}.`)).toBe(
      'I stopped: the log shows [redacted].',
    );
    expect(
      outward({
        kind: 'question',
        question: `Token ${slack} expired?`,
        card: { title: 'ENG-412' },
      }),
    ).toEqual({
      kind: 'question',
      question: 'Token [redacted] expired?',
      card: { title: 'ENG-412' },
    });
  });

  test('leaves text with no key shape as it is', () => {
    expect(
      outward({ text: 'A plain sentence with ghp_short and sk-nope.', count: 3, done: false }),
    ).toEqual({
      text: 'A plain sentence with ghp_short and sk-nope.',
      count: 3,
      done: false,
    });
  });
});

/** A credential value the process holds, of no known shape, made fresh for each run. */
const credential = `workspace-${crypto.randomUUID()}`;

/**
 * Sends one owed write through the lane, as a write that may have landed, and keeps the desired state its target saw.
 * @param desired The desired state as it was owed.
 * @returns What the target was asked to find and to write.
 */
async function sentDesired(desired: JsonValue): Promise<string> {
  const seen: JsonValue[] = [];
  const target: OwedTarget = {
    find: async (write) => {
      seen.push(write.desired);
      return ok('absent');
    },
    write: async (write) => {
      seen.push(write.desired);
      return ok(undefined);
    },
  };
  const lane = owedLane(target, 'test-release', outwardRedactor([credential]));
  const write: OwedWrite = {
    id: crypto.randomUUID(),
    extension: 'tracker',
    target: 'ACME-1',
    slot: 'comment:ended',
    desired,
    version: 1,
    runId: null,
    attempts: 2,
    possiblySent: true,
    lease: { epoch: 1, tokenHash: Buffer.from('lease') },
  };
  const sent = await lane.send(write, new AbortController().signal);
  expect(sent.ok).toBe(true);
  expect(seen).toHaveLength(2);
  return JSON.stringify(seen);
}

describe('owedLane', () => {
  for (const [shape, secret] of fakeSecrets(credential))
    test(`finds and writes a card comment with its ${shape} redacted`, async () => {
      const sent = await sentDesired(`The run failed: the check printed ${secret} and stopped.`);
      expect(sent).not.toContain(secret);
      expect(sent).toContain('[redacted]');
      expect(sent).toContain('The run failed');
    });
});

describe('outwardRedactor', () => {
  test('redacts a held credential value wherever it appears in nested JSON', () => {
    const redact = outwardRedactor([credential]);
    expect(redact({ text: `token ${credential}`, lines: [credential] })).toEqual({
      text: 'token [redacted]',
      lines: ['[redacted]'],
    });
  });

  test('leaves a held value shorter than eight characters alone, so a short value does not shred text', () => {
    const redact = outwardRedactor(['on', 'true', '1234567']);
    expect(redact('The check is on: true, run 1234567.')).toBe(
      'The check is on: true, run 1234567.',
    );
  });

  test('redacts a held value of eight characters or more', () => {
    expect(outwardRedactor(['12345678'])('pin 12345678')).toBe('pin [redacted]');
  });
});
