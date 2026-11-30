import { describe, expect, test } from 'bun:test';
import { follow, type News } from '#web/components/shell/feed';
import { message, thread, now, zone, runId, other } from '#tests/fixtures/chat';
import { answersChanged, bannerOf, threadFeed, withSending } from '#web/library/services/chat/live';
import { threadOf } from '#web/library/services/chat/messages';

describe('answersChanged', () => {
  test('draws Chat again only for a change to a run the thread waits on or is about', () => {
    const run = (id: string) => ({ kind: 'run', runId: id, version: 2 }) as const;
    expect(answersChanged([run(other), run(runId)], [runId])).toBe(true);
    expect(answersChanged([run(other)], [runId])).toBe(false);
    expect(
      answersChanged([{ kind: 'members' }, { kind: 'config', generationHash: 'a' }], [runId]),
    ).toBe(false);
    expect(answersChanged([run(runId)], [])).toBe(false);
    expect(answersChanged([], [runId])).toBe(false);
  });
});

describe('threadFeed', () => {
  /**
   * Follows a scripted feed until the script runs out, and counts the redraws it asked for.
   * @param script The news each read returns, in order.
   * @param watched What the thread waits on.
   * @returns The cursors read after, and how many redraws were asked for.
   */
  async function followed(
    script: readonly News[],
    watched: { pending: readonly string[]; watched: readonly string[] },
  ) {
    const controller = new AbortController();
    const reads: (string | undefined)[] = [];
    let redraws = 0;
    const io = {
      read: async (after: string | undefined) => {
        reads.push(after);
        const news = script[reads.length - 1];
        if (news === undefined) controller.abort();
        return news;
      },
      visible: () => true,
      untilVisible: async () => undefined,
      sleep: async () => undefined,
    };
    const feed = threadFeed(
      io,
      () => watched,
      () => {
        redraws += 1;
      },
    );
    await follow(feed, controller.signal);
    return { reads, redraws };
  }

  const move = (cursor: string, ...runIds: string[]): News => ({
    cursor,
    events: runIds.map((id) => ({ kind: 'run', runId: id, version: 1 })),
  });

  test('keeps drawing Chat again for each move of an answering run, not only the first', async () => {
    const seen = await followed(
      [move('1'), move('2', runId), move('3', other), move('4', runId), move('5', runId)],
      { pending: [runId], watched: [runId] },
    );
    expect(seen).toEqual({ reads: [undefined, '1', '2', '3', '4', '5'], redraws: 4 });
  });

  test('reads the head without a redraw when nothing is pending, and still follows the run the thread is about', async () => {
    const seen = await followed([move('1'), move('2', other)], { pending: [], watched: [other] });
    expect(seen.redraws).toBe(1);
  });
});

describe('bannerOf', () => {
  const run = (state: 'running' | 'waiting' | 'succeeded') => ({
    runId,
    ticket: 'WEB-7',
    source: 'linear',
    title: 'Fix the login page',
    state,
    project: 'web',
  });

  test('says what a live run is doing over the composer', () => {
    const text = 'Edgar answers from what it has done so far.';
    expect(bannerOf(run('running'), 'WEB-7')).toEqual({
      tone: 'run',
      lead: 'WEB-7 is running.',
      text,
    });
    expect(bannerOf(run('waiting'), 'WEB-7')).toEqual({
      tone: 'wait',
      lead: 'WEB-7 waits for a person.',
      text,
    });
  });

  test('draws no line for the workspace thread or a run that ended', () => {
    expect(bannerOf(null, 'workspace')).toBeUndefined();
    expect(bannerOf(run('succeeded'), 'WEB-7')).toBeUndefined();
  });
});

describe('withSending', () => {
  const page = { threadId: thread().threadId, run: null, messages: [message()], nextCursor: null };
  const loaded = {
    state: 'loaded',
    result: { ok: true, value: threadOf(page, now, zone) },
  } as const;

  test('shows a message being sent at the end, with Edgar thinking, until the page holds it', () => {
    const sending = [
      { id: message().messageId, text: 'What failed today?', threadId: thread().threadId },
      { id: 'next', text: 'And yesterday?', threadId: thread().threadId },
    ];
    const shown = withSending(loaded, sending);
    const tail = shown.state === 'loaded' && shown.result.ok ? shown.result.value : undefined;
    expect(tail?.kind === 'workspace' ? tail.messages.slice(3) : []).toEqual([
      {
        kind: 'mine',
        id: 'next',
        text: 'And yesterday?',
        time: '',
        receipt: { kind: 'sending', text: 'Sending' },
      },
      { kind: 'agent', id: 'next:answer', name: 'Edgar', meta: '', state: 'working', blocks: [] },
    ]);
    expect(withSending(loaded, sending.slice(0, 1))).toBe(loaded);
  });
});
