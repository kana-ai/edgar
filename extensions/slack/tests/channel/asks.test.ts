import { describe, expect, test } from 'bun:test';
import type { Notice } from '@edgar/core';
import { openAskOf } from '../../src/channel/asks';

const ask: Notice = {
  kind: 'ask',
  card: { id: 'ENG-7', url: undefined, title: 'Fix the login', source: undefined },
  question: 'Ship it?',
  ask: { kind: 'question', questionId: 'q-1', options: [], recommended: undefined },
  people: [
    { name: 'Ada', email: 'ada@example.com', chatUser: 'U0ADA00009' },
    { name: 'Grace', email: undefined },
  ],
  thread: undefined,
};

describe('openAskOf', () => {
  test('keeps each person with the chat account they had linked, for a host that cannot say who linked what later', () => {
    expect(openAskOf(ask, 'C0QUESTION1:1795701157.992089', 5)).toEqual({
      thread: 'C0QUESTION1:1795701157.992089',
      kind: 'question',
      id: 'q-1',
      people: [
        { name: 'Ada', email: 'ada@example.com', chatUser: 'U0ADA00009' },
        { name: 'Grace', email: null },
      ],
      at: 5,
    });
  });

  test('remembers nothing of any other notice', () => {
    const health: Notice = { kind: 'health', state: 'daily', summary: 'Two runs finished.' };
    expect(openAskOf(health, 'C0QUESTION1:1795701157.992089', 5)).toBeUndefined();
  });
});
