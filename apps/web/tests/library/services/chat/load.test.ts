import { describe, expect, test } from 'bun:test';
import { accepted, refused, routedClient } from '#tests/fixtures/runs';
import { message, thread, runThread, now, zone, runId } from '#tests/fixtures/chat';
import { loadChat } from '#web/library/services/chat/load';
import { threadOf } from '#web/library/services/chat/messages';

describe('loadChat', () => {
  test('shows a new person the first visit without reading any thread', async () => {
    const { client, asked } = routedClient((path) =>
      path.startsWith('/v1/chat/threads') ? accepted({ threads: [], nextCursor: null }) : refused,
    );
    const chat = await loadChat(client, { thread: undefined }, now, zone);
    expect(asked.toSorted()).toEqual(['/v1/chat/threads?limit=50', '/v1/runs?limit=50']);
    expect([chat.selected, chat.threadId, chat.thread]).toEqual([
      'workspace',
      undefined,
      { state: 'loaded', result: { ok: true, value: threadOf(undefined, now, zone) } },
    ]);
  });

  test('opens the thread the address names, with its run and the runs it waits on', async () => {
    const open = runThread('0195f0a0-0000-7000-8000-0000000000d2', runId, 'WEB-7', 'running');
    const messages = {
      threadId: open.threadId,
      run: open.run,
      messages: [message({ state: 'running', answer: null })],
      nextCursor: null,
    };
    const { client, asked } = routedClient((path) => {
      if (path === '/v1/chat/threads?limit=50')
        return accepted({ threads: [thread(), open], nextCursor: null });
      return path.startsWith('/v1/chat/threads/') ? accepted(messages) : refused;
    });
    const chat = await loadChat(client, { thread: open.threadId }, now, zone);
    expect(asked).toContain(`/v1/chat/threads/${open.threadId}/messages?limit=50`);
    expect([chat.selected, chat.threadId, chat.runId, chat.pending]).toEqual([
      'WEB-7',
      open.threadId,
      runId,
      [runId],
    ]);
  });

  test('a refused thread list leaves the list and the thread unavailable', async () => {
    const { client } = routedClient(() => refused);
    const chat = await loadChat(client, { thread: undefined }, now, zone);
    const unavailable = { state: 'loaded', result: { ok: false, error: 'unavailable' } } as const;
    expect([chat.threads, chat.thread]).toEqual([unavailable, unavailable]);
  });
});
