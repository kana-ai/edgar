import { describe, expect, test } from 'bun:test';
import { outward } from '../../src/delivery/owed';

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
