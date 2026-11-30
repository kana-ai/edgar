import type { OutputOf } from '@edgar/contracts';
import { describe, expect, test } from 'bun:test';
import { message, thread, now, zone, runId, other } from '#tests/fixtures/chat';
import { pendingOf, threadOf } from '#web/library/services/chat/messages';

describe('threadOf', () => {
  test('shows a new person the first visit: an empty workspace thread with questions to start', () => {
    expect(threadOf(undefined, now, zone)).toEqual({
      kind: 'workspace',
      spend: undefined,
      messages: [],
      examples: [
        'What is running right now?',
        'Why did the last failed run fail?',
        'What did runs cost this week?',
      ],
    });
  });

  test('shows no cost and no thread spend when edgard sent none, as to a person who is no Admin', () => {
    const page = {
      threadId: thread().threadId,
      run: null,
      messages: [message({ costCents: null })],
      nextCursor: null,
    };
    const shown = threadOf(page, now, zone);
    expect(
      shown.kind === 'workspace'
        ? [
            shown.spend,
            shown.messages.flatMap((entry) => (entry.kind === 'agent' ? [entry.meta] : [])),
          ]
        : shown.kind,
    ).toEqual([undefined, ['']]);
  });

  test("shows each question as the person's message, then Edgar's answer with how long it worked, each tool call, what it read and its cost", () => {
    const page = {
      threadId: thread().threadId,
      run: null,
      messages: [message()],
      nextCursor: null,
    };
    expect(threadOf(page, now, zone)).toEqual({
      kind: 'workspace',
      spend: 'This thread, est. **$0.12**',
      examples: [
        'What is running right now?',
        'Why did the last failed run fail?',
        'What did runs cost this week?',
      ],
      messages: [
        { kind: 'divider', id: 'day:Today', text: 'Today' },
        { kind: 'mine', id: message().messageId, text: 'What failed today?', time: '09:05' },
        {
          kind: 'agent',
          id: `${message().messageId}:answer`,
          name: 'Edgar',
          meta: 'Est. $0.12',
          blocks: [
            {
              kind: 'tool',
              id: `${message().messageId}:worked`,
              summary: 'Worked for 23s',
              took: '',
              groups: [
                {
                  title: '3 tool calls',
                  took: '',
                  calls: [
                    { kind: 'file', name: 'src/login.ts', meta: '1s' },
                    { kind: 'command', name: 'bun test', meta: 'failed' },
                    { kind: 'file', name: 'fs.search', meta: 'no result' },
                  ],
                },
                {
                  title: 'Read 1 source',
                  took: '',
                  calls: [{ kind: 'file', name: 'runs/WEB-7', meta: '' }],
                },
              ],
            },
            { kind: 'text', text: 'Two runs failed.' },
          ],
        },
      ],
    });
  });

  test('says Edgar is working while its run goes, and what stopped it when it ends without an answer', () => {
    const page = {
      threadId: thread().threadId,
      run: {
        runId: other,
        ticket: 'WEB-7',
        source: 'linear',
        title: 'Fix the login page',
        state: 'running',
        project: 'web',
      },
      messages: [
        message({ state: 'pending', answer: null, costCents: 0 }),
        message({
          state: 'succeeded',
          answer: { text: 'Maybe.', sources: [], sure: false, tookMs: null, tools: [] },
          costCents: 250_000,
        }),
        message({ state: 'failed', answer: null, failure: 'The model refused.' }),
        message({ state: 'cancelled', answer: null }),
        message({ runId: null, state: null, answer: null, costCents: 0 }),
      ],
      nextCursor: null,
    } satisfies OutputOf<'chatMessages'>;
    const shown = threadOf(page, now, zone);
    const replies =
      shown.kind === 'run'
        ? shown.messages.flatMap((entry) =>
            entry.kind === 'agent' ? [[entry.meta, entry.state, entry.blocks]] : [],
          )
        : [];
    expect([shown.kind === 'run' ? shown.line : undefined, replies]).toEqual([
      'in **web**',
      [
        ['', 'working', []],
        [
          'Est. $2.5K',
          undefined,
          [
            { kind: 'text', text: 'Maybe.' },
            { kind: 'note', text: 'Not sure: check this before you rely on it.' },
          ],
        ],
        [
          'Est. $0.12',
          undefined,
          [{ kind: 'state', tone: 'failed', lead: 'No answer.', text: 'The model refused.' }],
        ],
        [
          'Est. $0.12',
          undefined,
          [
            {
              kind: 'state',
              tone: 'stopped',
              lead: 'Stopped.',
              text: 'The run was cancelled before it answered.',
            },
          ],
        ],
        ['', undefined, [{ kind: 'note', text: 'This answer is past retention.' }]],
      ],
    ]);
  });
});

describe('threadOf worked', () => {
  test('names the step by what it opens to when the run recorded no time', () => {
    const answer = { text: 'Yes.', sources: ['runs'], sure: true, tookMs: null, tools: [] };
    const page = { threadId: thread().threadId, run: null, messages: [message({ answer })] };
    const shown = threadOf({ ...page, nextCursor: null }, now, zone);
    const steps =
      shown.kind === 'workspace'
        ? shown.messages.flatMap((entry) =>
            entry.kind === 'agent'
              ? entry.blocks.flatMap((block) => (block.kind === 'tool' ? [block.summary] : []))
              : [],
          )
        : [];
    expect(steps).toEqual(['Read 1 source']);
  });
});

describe('threadOf days', () => {
  test('starts each day of a thread with its label, oldest first', () => {
    const page = {
      threadId: thread().threadId,
      run: null,
      messages: [
        message({
          messageId: '6a1f7f2c-58a4-4f8e-9d6e-3c0f1b2a9e01',
          createdAt: '2026-11-26T09:00:00.000Z',
        }),
        message({
          messageId: '6a1f7f2c-58a4-4f8e-9d6e-3c0f1b2a9e02',
          createdAt: '2026-11-27T23:59:00.000Z',
        }),
        message({
          messageId: '6a1f7f2c-58a4-4f8e-9d6e-3c0f1b2a9e03',
          createdAt: '2026-11-28T00:01:00.000Z',
        }),
        message({
          messageId: '6a1f7f2c-58a4-4f8e-9d6e-3c0f1b2a9e04',
          createdAt: '2026-11-28T09:05:00.000Z',
        }),
      ],
      nextCursor: null,
    };
    const shown = threadOf(page, now, zone);
    const lines =
      shown.kind === 'workspace'
        ? shown.messages.flatMap((entry) =>
            entry.kind === 'divider' ? [entry.text] : entry.kind === 'mine' ? [entry.time] : [],
          )
        : [];
    expect(lines).toEqual(['Thursday', '09:00', 'Yesterday', '23:59', 'Today', '00:01', '09:05']);
  });
});

describe('pendingOf', () => {
  test('lists the runs still answering, so the page waits for them', () => {
    const page = {
      threadId: thread().threadId,
      run: null,
      messages: [
        message({ state: 'running' }),
        message({ runId: other, state: 'succeeded' }),
        message({ runId: null, state: null }),
      ],
      nextCursor: null,
    };
    expect(pendingOf(page)).toEqual([runId]);
  });
});
