import { describe, expect, it } from 'bun:test';
import type { z } from 'zod';
import { ChatMessages, ChatSendInput, ChatThreads, ChatThreadsQuery } from '../../src/wire/chat';

const threadId = '0195f0a0-0000-7000-8000-0000000000d1';
const runId = '0195f0a0-0000-7000-8000-0000000000a1';
const messageId = '6a1f7f2c-58a4-4f8e-9d6e-3c0f1b2a9e10';

const message = {
  messageId,
  who: 'Ada',
  text: '@edgar what did last week cost?',
  project: 'web',
  createdAt: '2026-11-28T09:00:00.000Z',
  runId,
  state: 'succeeded',
  answer: {
    text: 'Twelve dollars.',
    sources: ['usage'],
    sure: true,
    tookMs: 23_000,
    tools: [{ tool: 'fs.read', summary: 'usage.csv', outcome: 'ok', durationMs: 40 }],
  },
  failure: null,
  costCents: 4,
};

describe('chat wire types', () => {
  it('takes a send with a message id the sender chose, trimmed text, and an optional project and run', () => {
    expect(ChatSendInput.parse({ messageId, text: '  @edgar hi  ' })).toEqual({
      messageId,
      text: '@edgar hi',
    });
    expect(ChatSendInput.safeParse({ messageId, text: 'hi', project: 'web', runId }).success).toBe(
      true,
    );
  });

  it('refuses a send with empty text, text over 4000 characters, a bad id or an extra key', () => {
    const refused = [
      { messageId, text: '   ' },
      { messageId, text: 'a'.repeat(4001) },
      { messageId: 'm-1', text: 'hi' },
      { messageId, text: 'hi', thread: threadId },
    ].map((input) => ChatSendInput.safeParse(input).success);
    expect(refused).toEqual([false, false, false, false]);
  });

  it('pages threads by 50 by default and 200 at most', () => {
    expect(ChatThreadsQuery.parse({}).limit).toBe(50);
    expect(ChatThreadsQuery.safeParse({ limit: '201' }).success).toBe(false);
  });

  it('accepts a page of threads, the workspace one with no run', () => {
    const page = {
      threads: [
        { threadId, run: null, last: 'hi', updatedAt: '2026-11-28T09:00:00.000Z' },
        {
          threadId: runId,
          run: {
            runId,
            ticket: 'WEB-1',
            source: 'linear',
            title: 'Fix login',
            state: 'running',
            project: 'web',
          },
          last: 'why?',
          updatedAt: '2026-11-28T08:00:00.000Z',
        },
      ],
      nextCursor: null,
    } satisfies z.input<typeof ChatThreads>;
    expect(ChatThreads.parse(page)).toEqual(page);
  });

  it('accepts a message still waiting for its answer, and refuses one with an extra key', () => {
    const waiting = { ...message, state: 'pending', answer: null, costCents: 0 };
    const page = { threadId, run: null, messages: [waiting], nextCursor: null };
    expect(ChatMessages.safeParse(page).success).toBe(true);
    const extra = { ...page, messages: [{ ...message, secret: 'x' }] };
    expect(ChatMessages.safeParse(extra).success).toBe(false);
  });

  it('accepts an answer whose time and tool results are unknown, and refuses a negative duration', () => {
    const call = { tool: 'shell.readonly', summary: null, outcome: null, durationMs: null };
    const unknown = { ...message.answer, tookMs: null, tools: [call] };
    const negative = { ...message.answer, tookMs: -1 };
    const parsed = [unknown, negative].map(
      (answer) =>
        ChatMessages.safeParse({
          threadId,
          run: null,
          messages: [{ ...message, answer }],
          nextCursor: null,
        }).success,
    );
    expect(parsed).toEqual([true, false]);
  });

  it('accepts an answer of up to 3000 characters, the most an answer is cut to, and refuses a longer one', () => {
    const parsed = [3000, 3001].map(
      (length) =>
        ChatMessages.safeParse({
          threadId,
          run: null,
          messages: [{ ...message, answer: { ...message.answer, text: 'a'.repeat(length) } }],
          nextCursor: null,
        }).success,
    );
    expect(parsed).toEqual([true, false]);
  });
});
