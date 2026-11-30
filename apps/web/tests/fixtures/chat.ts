import type { OutputOf } from '@edgar/contracts';

type Message = OutputOf<'chatMessages'>['messages'][number];
type Thread = OutputOf<'chatThreads'>['threads'][number];

/** The moment the page is drawn in these tests. */
export const now = new Date('2026-11-28T12:00:00Z');
/** The zone these tests show times in. */
export const zone = 'UTC';
/** The run most tests talk about. */
export const runId = '0195f0a0-0000-7000-8000-0000000000a1';
/** A second run. */
export const other = '0195f0a0-0000-7000-8000-0000000000a2';
/** A third run. */
export const third = '0195f0a0-0000-7000-8000-0000000000a3';

/**
 * Builds one stored message.
 * @param more The fields that differ from a question answered for 12 cents in 23 seconds and three tool calls.
 * @returns The message.
 */
export function message(more: Partial<Message> = {}): Message {
  return {
    messageId: '6a1f7f2c-58a4-4f8e-9d6e-3c0f1b2a9e10',
    who: 'Ada',
    text: 'What failed today?',
    project: 'web',
    createdAt: '2026-11-28T09:05:00.000Z',
    runId,
    state: 'succeeded',
    answer: {
      text: 'Two runs failed.',
      sources: ['runs/WEB-7'],
      sure: true,
      tookMs: 23_400,
      tools: [
        { tool: 'fs.read', summary: 'src/login.ts', outcome: 'ok', durationMs: 1200 },
        { tool: 'shell.readonly', summary: 'bun test', outcome: 'error', durationMs: 2000 },
        { tool: 'fs.search', summary: null, outcome: null, durationMs: null },
      ],
    },
    failure: null,
    costCents: 12,
    ...more,
  };
}

/**
 * Builds one thread row.
 * @param more The fields that differ from the workspace thread.
 * @returns The thread.
 */
export function thread(more: Partial<Thread> = {}): Thread {
  return {
    threadId: '0195f0a0-0000-7000-8000-0000000000d1',
    run: null,
    last: 'What failed today?',
    updatedAt: '2026-11-28T09:05:00.000Z',
    ...more,
  };
}

/**
 * Builds a run thread.
 * @param id The thread's id.
 * @param run The run's id.
 * @param ticket The run's ticket, kept as its card's short key.
 * @param state The run's state.
 * @returns The thread.
 */
export function runThread(
  id: string,
  run: string,
  ticket: string,
  state: 'running' | 'succeeded',
): Thread {
  return thread({
    threadId: id,
    run: {
      runId: run,
      ticket,
      ticketKey: ticket,
      source: 'linear',
      title: 'Fix the login page',
      state,
      project: 'web',
    },
    last: 'Why?',
  });
}
